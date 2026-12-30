#!/usr/bin/env node
// gh-star web — a live dashboard. One server polls GitHub within its rate limits
// and streams changes to every open tab over Server-Sent Events.

import http from 'node:http'
import process from 'node:process'
import { readFile } from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { buildQuery } from '../lib/query.mjs'

export const TIERS = ['100..499', '500..999', '1000..4999', '5000..9999', '10000..49999', '50000..99999', '100000..']

const API = 'https://api.github.com'
const FEED_EVERY = 10e3 // how stale a watched result list may get, budget permitting
const TIER_EVERY = 5 * 60e3
const LINGER = 60e3 // keep an unwatched feed warm, so switching back is instant
const LIVE_TTL = 5 * 60e3
const MAX_FEEDS = 50
const MAX_CLIENTS = 200

const STATIC = {
  '/': ['index.html', 'text/html'],
  '/app.js': ['app.js', 'text/javascript'],
  '/styles.css': ['styles.css', 'text/css'],
  '/themes.css': ['themes.css', 'text/css'],
}

export function parseFilters(params) {
  const text = (key, max = 60) => (params.get(key) ?? '').trim().slice(0, max)
  // Letters, digits and a few separators only: nothing here may add a qualifier.
  const words = text('name').split(/\s+/).filter((w) => /^[\w.-]+$/.test(w)).slice(0, 5)
  const lang = text('lang', 40).replace(/[^\w.+# -]/g, '')
  const sort = ['stars', 'forks', 'updated'].includes(params.get('sort')) ? params.get('sort') : 'stars'
  const order = params.get('order') === 'asc' ? 'asc' : 'desc'
  const page = Math.min(40, Math.max(1, Math.trunc(Number(params.get('page'))) || 1))
  const filters = { name: words, lang, time: text('time', 12), stars: text('stars', 24) || '100..', sort, order, page }
  buildQuery(filters) // throws on a bad range or time span
  return filters
}

// GitHub search is limited to public repositories so a private-scope token never
// leaks repository names into the dashboard.
const searchQuery = (f) => `${buildQuery(f)} is:public`

const slim = (r) => ({
  full_name: r.full_name,
  url: r.html_url,
  avatar: r.owner?.avatar_url ?? null,
  description: r.description,
  language: r.language,
  stars: r.stargazers_count,
  forks: r.forks_count,
  pushed_at: r.pushed_at,
  archived: r.archived,
})

export function createApp({ fetch: doFetch = fetch, token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN, perPage = 25, now = Date.now } = {}) {
  const feeds = new Map() // key -> feed
  const tiers = new Map() // key -> { filters, counts, at }
  const live = new Map() // full_name -> { stars, forks, etag, at, tried }
  const budget = {
    search: { limit: token ? 30 : 10, remaining: null, reset: 0, next: 0 },
    core: { limit: token ? 5000 : 60, remaining: null, reset: 0, next: 0 },
  }
  let problem = null
  let clients = 0
  const busy = { search: false, core: false }

  const send = (res, event, data) => {
    // A reader that stopped draining is cut off rather than buffered forever.
    if (res.writableLength > 1e6) return res.destroy()
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  }
  const broadcast = (feed, event, data) => feed.subs.forEach((res) => send(res, event, data))

  const status = () => ({
    liveStars: budget.core.limit >= 1000,
    remaining: budget.search.remaining,
    limit: budget.search.limit,
    reset: budget.search.reset,
    error: problem,
  })

  async function call(kind, path, etag) {
    const b = budget[kind]
    const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'gh-star', 'X-GitHub-Api-Version': '2022-11-28' }
    if (token) headers.Authorization = `Bearer ${token}`
    if (etag) headers['If-None-Match'] = etag
    const res = await doFetch(`${API}${path}`, { headers, signal: AbortSignal.timeout(15e3) })
    const num = (h) => (res.headers.get(h) == null ? null : Number(res.headers.get(h)))
    b.limit = num('x-ratelimit-limit') ?? b.limit
    b.remaining = num('x-ratelimit-remaining') ?? b.remaining
    b.reset = (num('x-ratelimit-reset') ?? 0) * 1000 || b.reset
    const wait = num('retry-after')
    if (wait) b.next = now() + wait * 1000
    else if (b.remaining === 0) b.next = b.reset + 1000
    if (res.status === 304) return { unchanged: true }
    const body = await res.json().catch(() => null)
    if (!res.ok) {
      if ((res.status === 403 || res.status === 429) && !wait) b.next = Math.max(b.next, now() + 60e3)
      throw Object.assign(new Error(`GitHub ${res.status}: ${body?.message ?? res.statusText}`), { status: res.status })
    }
    return { body, etag: res.headers.get('etag') }
  }

  const overlay = (repo) => {
    const l = live.get(repo.full_name)
    return l?.stars != null && now() - l.at < LIVE_TTL ? { ...repo, stars: l.stars, forks: l.forks } : repo
  }

  const snapshot = (feed) => ({
    repos: feed.repos.map(overlay),
    total: feed.total,
    query: feed.query,
    page: feed.filters.page,
    perPage,
    checkedAt: feed.at,
  })

  async function refreshFeed(feed) {
    const f = feed.filters
    const q = searchQuery(f)
    const params = new URLSearchParams({ q, sort: f.sort, order: f.order, per_page: String(perPage), page: String(f.page) })
    feed.tried = now()
    const { body } = await call('search', `/search/repositories?${params}`)
    const repos = body.items.map(slim)
    const changed = !feed.at || body.total_count !== feed.total || JSON.stringify(repos) !== JSON.stringify(feed.repos)
    Object.assign(feed, { repos, total: body.total_count, query: q, at: now(), error: null })
    broadcast(feed, changed ? 'snapshot' : 'checked', changed ? snapshot(feed) : { checkedAt: feed.at })
  }

  async function refreshTier(entry, i) {
    entry.tried[i] = now()
    const q = searchQuery({ ...entry.filters, stars: TIERS[i] })
    const { body } = await call('search', `/search/repositories?${new URLSearchParams({ q, per_page: '1' })}`)
    entry.counts[i] = body.total_count
    for (const feed of feeds.values()) {
      if (feed.tierKey === entry.key) broadcast(feed, 'tiers', { counts: entry.counts })
    }
  }

  // Watched result lists come first; spare search budget fills in range counts.
  function nextSearchJob() {
    const t = now()
    const watched = [...feeds.values()].filter((f) => f.subs.size)
    const due = watched.filter((f) => t - f.tried >= FEED_EVERY).sort((a, b) => a.tried - b.tried)
    const fresh = due.find((f) => !f.at)
    if (fresh) return () => refreshFeed(fresh).catch((err) => feedFailed(fresh, err))
    const tierJobs = []
    for (const key of new Set(watched.map((f) => f.tierKey))) {
      const entry = tiers.get(key)
      TIERS.forEach((_, i) => {
        if (t - entry.tried[i] >= TIER_EVERY) tierJobs.push({ entry, i, tried: entry.tried[i] })
      })
    }
    tierJobs.sort((a, b) => a.tried - b.tried)
    // Alternate, so counts still arrive while a feed is always due.
    nextSearchJob.turn = !nextSearchJob.turn
    if (due.length && (nextSearchJob.turn || !tierJobs.length)) return () => refreshFeed(due[0]).catch((err) => feedFailed(due[0], err))
    if (tierJobs.length) return () => refreshTier(tierJobs[0].entry, tierJobs[0].i)
    return null
  }

  function feedFailed(feed, err) {
    feed.error = err.message
    broadcast(feed, 'problem', { message: err.message })
    if (err.status !== 422) throw err
  }

  // Exact star counts for the repositories on screen. Conditional requests that
  // return 304 cost nothing against an authenticated rate limit.
  function nextStarJob() {
    if (budget.core.limit < 1000) return null
    const names = new Set()
    for (const f of feeds.values()) if (f.subs.size) f.repos.forEach((r) => names.add(r.full_name))
    let pick = null
    let oldest = now() - 5e3
    for (const n of names) {
      const tried = live.get(n)?.tried ?? 0
      if (tried <= oldest) [pick, oldest] = [n, tried]
    }
    if (!pick) return null
    return async () => {
      const entry = live.get(pick) ?? {}
      live.set(pick, entry)
      entry.tried = now()
      const res = await call('core', `/repos/${pick.split('/').map(encodeURIComponent).join('/')}`, entry.etag)
      if (res.unchanged) {
        entry.at = now()
        return
      }
      const { stargazers_count: stars, forks_count: forks } = res.body
      Object.assign(entry, { stars, forks, etag: res.etag, at: now() })
      for (const feed of feeds.values()) {
        const repo = feed.repos.find((r) => r.full_name === pick)
        if (repo && (repo.stars !== stars || repo.forks !== forks)) {
          Object.assign(repo, { stars, forks })
          broadcast(feed, 'stars', { full_name: pick, stars, forks })
        }
      }
    }
  }

  async function run(kind, job) {
    const b = budget[kind]
    const windowMs = kind === 'search' ? 60e3 : 3600e3
    busy[kind] = true
    b.next = now() + Math.ceil((windowMs / b.limit) * 1.1)
    const before = JSON.stringify(status())
    try {
      await job()
      if (kind === 'search') problem = null
    } catch (err) {
      // A repository that vanished is not a dashboard-wide problem.
      if (kind === 'search') problem = err.message
    } finally {
      busy[kind] = false
      if (JSON.stringify(status()) !== before) feeds.forEach((f) => broadcast(f, 'status', status()))
    }
  }

  function tick() {
    const jobs = []
    for (const [kind, pick] of [['search', nextSearchJob], ['core', nextStarJob]]) {
      if (busy[kind] || now() < budget[kind].next) continue
      const job = pick()
      if (job) jobs.push(run(kind, job))
    }
    return Promise.all(jobs)
  }

  function prune() {
    for (const [key, feed] of feeds) if (!feed.subs.size && now() - feed.idle > LINGER) feeds.delete(key)
    for (const [key] of tiers) if (![...feeds.values()].some((f) => f.tierKey === key)) tiers.delete(key)
    const shown = new Set([...feeds.values()].flatMap((f) => f.repos.map((r) => r.full_name)))
    for (const name of live.keys()) if (!shown.has(name)) live.delete(name)
  }

  function subscribe(req, res, params) {
    let filters
    try {
      filters = parseFilters(params)
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'text/plain' }).end(err.message)
      return
    }
    const key = JSON.stringify(filters)
    if (clients >= MAX_CLIENTS || (!feeds.has(key) && feeds.size >= MAX_FEEDS)) {
      res.writeHead(503).end('Too many live views')
      return
    }
    const tierKey = JSON.stringify([filters.name, filters.lang, filters.time])
    if (!tiers.has(tierKey)) {
      const { name, lang, time } = filters
      tiers.set(tierKey, { key: tierKey, filters: { name, lang, time }, counts: TIERS.map(() => null), tried: TIERS.map(() => 0) })
    }
    const feed = feeds.get(key) ?? { filters, tierKey, subs: new Set(), repos: [], total: 0, at: 0, tried: 0, idle: 0 }
    feeds.set(key, feed)

    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' })
    res.write('retry: 3000\n\n')
    feed.subs.add(res)
    clients++
    req.on('close', () => {
      feed.subs.delete(res)
      clients--
      feed.idle = now()
    })

    send(res, 'status', status())
    send(res, 'tiers', { counts: tiers.get(tierKey).counts })
    if (feed.at) send(res, 'snapshot', snapshot(feed))
    else if (feed.error) send(res, 'problem', { message: feed.error })
  }

  const server = http.createServer(async (req, res) => {
    // On loopback, refuse foreign Host names (DNS rebinding).
    const local = ['127.0.0.1', '::1'].includes(server.address()?.address)
    if (local && !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(req.headers.host ?? '')) {
      res.writeHead(403).end()
      return
    }
    const url = new URL(req.url, 'http://localhost')
    if (req.method !== 'GET') return void res.writeHead(405).end()
    if (url.pathname === '/api/stream') return subscribe(req, res, url.searchParams)
    const file = STATIC[url.pathname]
    if (!file) return void res.writeHead(404).end('Not found')
    const body = await readFile(new URL(`./public/${file[0]}`, import.meta.url))
    res.writeHead(200, {
      'Content-Type': `${file[1]}; charset=utf-8`,
      'Cache-Control': 'no-cache',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data: https://avatars.githubusercontent.com; style-src 'self' 'unsafe-inline'",
      'X-Content-Type-Options': 'nosniff',
    })
    res.end(body)
  })

  const timers = []
  server.on('listening', () => {
    timers.push(setInterval(tick, 250), setInterval(prune, 15e3))
    // Comment lines keep proxies from closing quiet streams.
    timers.push(setInterval(() => feeds.forEach((f) => f.subs.forEach((r) => r.write(':\n\n'))), 25e3))
  })
  server.on('close', () => timers.forEach(clearInterval))

  return { server, tick }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 4173
  const host = process.env.HOST || '127.0.0.1'
  const { server } = createApp()
  server.listen(port, host, () => {
    const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN
    console.log(`gh-star live: http://${host === '127.0.0.1' ? 'localhost' : host}:${port}`)
    if (!token) console.log('No GITHUB_TOKEN: slower refresh (10 searches/min) and no per-repo live stars.')
  })
}
