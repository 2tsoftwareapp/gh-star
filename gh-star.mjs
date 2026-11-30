#!/usr/bin/env node
// gh-star — search GitHub repositories by stars / name / time and render them as cards.
//
//   node gh-star.mjs --name agent --stars >10000 --time 1y --sort stars --limit 5

import process from 'node:process'
import { statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const API = 'https://api.github.com/search/repositories'

const HELP = `
gh-star — find GitHub repositories by stars, name and time

Usage
  gh-star [query] [options]

Filters
  -n, --name <text>     Only repositories whose name contains every word (repeatable)
  -s, --stars <range>   100 | >100 | >=100 | <5000 | 100..500 | 100..
  -t, --time <span>     Pushed within: 12h 7d 2w 6m 1y | 30 | 2025-01-01
      --field <f>       Time field: pushed (default) | created | updated
  -l, --lang <lang>     Language, e.g. typescript, rust
      --topic <topic>   Topic filter

Ordering
      --sort <key>      stars (default) | forks | updated | best-match
      --order <dir>     desc (default) | asc
      --limit <n>       Results to show, 1-100 (default 10)
      --page <n>        Result page (default 1)

Output
  -f, --format <fmt>    cli (default) | json | md
  -o, --out <file>      Write the report to a file; format is guessed from .json/.md
      --json            Shorthand for --format json
      --no-color        Disable colors
      --token <token>   GitHub token (or GITHUB_TOKEN / GH_TOKEN)
  -h, --help            Show this help

Examples
  gh-star --stars >50000
  gh-star agent --name mcp --lang typescript --stars 500.. --sort updated --limit 8
  gh-star --time 7d --sort stars --limit 20
`

// ---------------------------------------------------------------- output ---

let useColor = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR
const paint = (code, s) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : String(s))
const dim = (s) => paint('2', s)
const bold = (s) => paint('1', s)
const gold = (s) => paint('33', s)
const cyan = (s) => paint('36', s)
const mag = (s) => paint('35', s)

const ANSI_RE = /\x1b\[[0-9;]*m|\x1b\]8;;[^\x1b]*\x1b\\/g
const strip = (s) => String(s).replace(ANSI_RE, '')

const WIDE = /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u

function charWidth(ch) {
  const cp = ch.codePointAt(0)
  if (cp === 0x200d || (cp >= 0x300 && cp <= 0x36f) || cp === 0xfe0f) return 0
  return WIDE.test(ch) ? 2 : 1
}

const dw = (s) => [...strip(s)].reduce((n, ch) => n + charWidth(ch), 0)

const padEnd = (s, width) => s + ' '.repeat(Math.max(0, width - dw(s)))

function truncate(s, width) {
  if (dw(s) <= width) return s
  let out = ''
  let used = 0
  for (const ch of s) {
    const w = charWidth(ch)
    if (used + w > width - 1) break
    out += ch
    used += w
  }
  return out + '…'
}

function wrap(text, width) {
  const words = String(text ?? '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean)
  const lines = []
  let line = ''
  for (const word of words) {
    const cand = line ? `${line} ${word}` : word
    if (dw(cand) <= width) {
      line = cand
      continue
    }
    if (line) lines.push(line)
    if (dw(word) <= width) {
      line = word
      continue
    }
    let rest = word
    while (dw(rest) > width) {
      let cut = 0
      let used = 0
      for (const ch of rest) {
        const w = charWidth(ch)
        if (used + w > width) break
        used += w
        cut += ch.length
      }
      lines.push(rest.slice(0, cut))
      rest = rest.slice(cut)
    }
    line = rest
  }
  if (line) lines.push(line)
  return lines.length ? lines : ['']
}

// ----------------------------------------------------------------- utils ---

function fail(message) {
  process.stderr.write(`${paint('31', 'error')} ${message}\n`)
  process.exit(1)
}

function fmtCount(n) {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M`
  if (n >= 1e3) return `${(n / 1e3).toFixed(1).replace(/\.0$/, '')}k`
  return String(n)
}

function relTime(iso) {
  const diff = Date.now() - new Date(iso).getTime()
  const units = [
    ['y', 365 * 86400e3],
    ['mo', 30 * 86400e3],
    ['d', 86400e3],
    ['h', 3600e3],
    ['m', 60e3],
  ]
  for (const [label, ms] of units) {
    if (diff >= ms) return `${Math.floor(diff / ms)}${label} ago`
  }
  return 'just now'
}

// ------------------------------------------------------------ arguments ---

function parseArgs(argv) {
  const opts = {
    query: [],
    name: [],
    sort: 'stars',
    order: 'desc',
    field: 'pushed',
    limit: 10,
    page: 1,
    json: false,
  }

  // allow --opt=value
  const args = argv.flatMap((a) => {
    if (a.startsWith('--') && a.includes('=')) {
      const at = a.indexOf('=')
      return [a.slice(0, at), a.slice(at + 1)]
    }
    return [a]
  })

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    const value = () => {
      const v = args[++i]
      if (v === undefined) fail(`Missing value for ${arg}`)
      return v
    }
    switch (arg) {
      case '-h':
      case '--help':
        opts.help = true
        break
      case '-n':
      case '--name':
        opts.name.push(...value().split(/\s+/).filter(Boolean))
        break
      case '-s':
      case '--stars':
        opts.stars = value()
        break
      case '-t':
      case '--time':
        opts.time = value()
        break
      case '--field':
        opts.field = value().toLowerCase()
        break
      case '-l':
      case '--lang':
        opts.lang = value()
        break
      case '--topic':
        opts.topic = value()
        break
      case '--sort':
        opts.sort = value().toLowerCase()
        break
      case '--order':
        opts.order = value().toLowerCase()
        break
      case '--limit':
        opts.limit = Number(value())
        break
      case '--page':
        opts.page = Number(value())
        break
      case '--token':
        opts.token = value()
        break
      case '-f':
      case '--format':
        opts.format = value().toLowerCase()
        break
      case '-o':
      case '--out':
        opts.out = value()
        break
      case '--json':
        opts.format = 'json'
        break
      case '--no-color':
        opts.noColor = true
        break
      default:
        if (arg.startsWith('-')) fail(`Unknown option: ${arg}\nRun with --help for usage.`)
        opts.query.push(arg)
    }
  }

  if (!['stars', 'forks', 'updated', 'help-wanted-issues', 'best-match'].includes(opts.sort)) {
    fail(`Invalid --sort: ${opts.sort} (stars, forks, updated, best-match)`)
  }
  if (!['asc', 'desc'].includes(opts.order)) fail(`Invalid --order: ${opts.order}`)
  if (!['pushed', 'created', 'updated'].includes(opts.field)) {
    fail(`Invalid --field: ${opts.field} (pushed, created, updated)`)
  }
  if (!Number.isInteger(opts.limit) || opts.limit < 1 || opts.limit > 100) {
    fail('--limit must be an integer between 1 and 100')
  }
  if (!Number.isInteger(opts.page) || opts.page < 1) fail('--page must be a positive integer')
  if (opts.format && !['cli', 'json', 'md'].includes(opts.format)) {
    fail(`Invalid --format: ${opts.format} (cli, json, md)`)
  }
  if (opts.out && opts.format == null) opts.format = inferFormat(opts.out)
  if (opts.noColor) useColor = false

  return opts
}

function starsQualifier(input) {
  const raw = input.trim()
  let m
  if ((m = /^(>=|<=|>|<)\s*(\d+)$/.exec(raw))) return `stars:${m[1]}${m[2]}`
  if ((m = /^(\d*)\.\.(\d*)$/.exec(raw))) {
    const [, lo, hi] = m
    if (lo && hi) return `stars:${lo}..${hi}`
    if (lo) return `stars:>=${lo}`
    if (hi) return `stars:<=${hi}`
  }
  if (/^\d+$/.test(raw)) return `stars:>=${raw}`
  fail(`Invalid --stars value: ${input} (100, >100, 100..500, 100..)`)
}

function timeQualifier(span) {
  const raw = span.trim().toLowerCase()
  const units = { h: 3600e3, d: 86400e3, w: 7 * 86400e3, m: 30 * 86400e3, y: 365 * 86400e3 }
  let m
  if ((m = /^(\d+)\s*([hdwmy])$/.exec(raw))) {
    const date = new Date(Date.now() - Number(m[1]) * units[m[2]])
    return date.toISOString().slice(0, 10)
  }
  if (/^\d+$/.test(raw)) {
    return new Date(Date.now() - Number(raw) * units.d).toISOString().slice(0, 10)
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw
  fail(`Invalid --time value: ${span} (12h, 7d, 2w, 6m, 1y, 2025-01-01)`)
}

function buildQuery(opts) {
  const parts = []
  const freeText = opts.query.join(' ')
  if (freeText) parts.push(freeText)
  // Without free text the name words can go to the server as `in:name`.
  // With free text they stay local: the qualifier would also restrict the
  // free-text terms, which is not what --name means.
  if (!freeText && opts.name.length) parts.push(`in:name ${opts.name.join(' ')}`)
  if (opts.stars) parts.push(starsQualifier(opts.stars))
  if (opts.time) parts.push(`${opts.field}:>=${timeQualifier(opts.time)}`)
  if (opts.lang) parts.push(/^[\w.+#-]+$/.test(opts.lang) ? `language:${opts.lang}` : `language:"${opts.lang}"`)
  if (opts.topic) parts.push(`topic:${opts.topic}`)
  return parts.join(' ')
}

function matchesName(repo, terms) {
  const name = repo.name.toLowerCase()
  return terms.every((t) => name.includes(t.toLowerCase()))
}

// ------------------------------------------------------------------ fetch ---

const TOKEN = () => process.env.GITHUB_TOKEN || process.env.GH_TOKEN

async function request(opts, q, page, perPage) {
  const params = new URLSearchParams({ q, per_page: String(perPage), page: String(page) })
  if (opts.sort !== 'best-match') {
    params.set('sort', opts.sort)
    params.set('order', opts.order)
  }

  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'gh-star',
    'X-GitHub-Api-Version': '2022-11-28',
  }
  const token = opts.token || TOKEN()
  if (token) headers.Authorization = `Bearer ${token}`

  let res
  try {
    res = await fetch(`${API}?${params}`, { headers })
  } catch (err) {
    fail(`Network error: ${err.message}`)
  }

  const body = await res.json().catch(() => null)

  if (!res.ok) {
    const detail = body?.message ?? res.statusText
    const hint =
      res.status === 403 || res.status === 429
        ? '\nRate limited. Wait for the reset or pass --token / set GITHUB_TOKEN.'
        : res.status === 422
          ? '\nGitHub rejected the query syntax, try a simpler filter.'
          : ''
    fail(`GitHub API ${res.status}: ${detail}${hint}`)
  }

  return {
    items: body.items ?? [],
    total: body.total_count ?? 0,
    rate: {
      remaining: res.headers.get('x-ratelimit-remaining'),
      reset: res.headers.get('x-ratelimit-reset'),
    },
  }
}

async function search(opts) {
  const q = buildQuery(opts)
  if (!q.trim()) fail('Give a query or a filter, e.g. --stars ">10000" or --name agent')

  // Name matching is done locally so it stays AND-combined with the free-text
  // query: the GitHub qualifier `in:name` would apply to every term, not just
  // the name words. Pages are walked (up to a cap) so a narrow name still
  // returns a full page of stars-sorted hits.
  if (opts.name.length === 0) {
    const { items, total, rate } = await request(opts, q, opts.page, opts.limit)
    return { q, items, total, rate }
  }

  const items = []
  let total = 0
  let rate = { remaining: null, reset: null }
  for (let page = opts.page; page < opts.page + 5; page++) {
    const res = await request(opts, q, page, 100)
    total = res.total
    rate = res.rate
    items.push(...res.items.filter((r) => matchesName(r, opts.name)))
    if (res.items.length < 100 || items.length >= opts.limit) break
  }

  return { q, items: items.slice(0, opts.limit), total, rate }
}

// ----------------------------------------------------------------- render ---

function termWidth() {
  const cols = process.stdout.columns || 88
  return Math.max(60, Math.min(cols - 2, 110))
}

function renderCard(repo, index, width) {
  const w = width
  const star = `★ ${fmtCount(repo.stargazers_count)}`
  const left = `─ ${String(index).padStart(2)} ─ `
  const right = ` ${star} ─`
  const maxName = w - 2 - dw(left) - dw(right) - 1
  const name = truncate(repo.full_name, Math.max(10, maxName))
  const fill = Math.max(1, w - 2 - dw(left) - dw(name) - 1 - dw(right))

  const top = `${cyan('╭')}${cyan(left)}${bold(name + ' ')}${cyan('─'.repeat(fill))}${gold(right)}${cyan('╮')}`

  const inner = w - 4

  const meta = []
  meta.push(gold(`★ ${fmtCount(repo.stargazers_count)}`))
  meta.push(dim(`forks ${fmtCount(repo.forks_count)}`))
  if (repo.language) meta.push(mag(repo.language))
  meta.push(dim(`updated ${relTime(repo.pushed_at ?? repo.updated_at)}`))
  if (repo.archived) meta.push(paint('31', 'archived'))
  if (repo.fork) meta.push(dim('fork'))
  if (repo.license?.spdx_id && repo.license.spdx_id !== 'NOASSERTION') meta.push(dim(repo.license.spdx_id))

  const url = repo.html_url
  const link = useColor ? `\x1b]8;;${url}\x1b\\${paint('4;34', url)}\x1b]8;;\x1b\\` : url

  const out = [top]
  const desc = repo.description?.trim()
  const descLines = desc ? wrap(desc, inner) : []
  const shown = descLines.slice(0, 2)
  if (descLines.length > 2) shown[shown.length - 1] = truncate(`${shown[shown.length - 1]} …`, inner)

  const rows = [...shown, '', meta.join(dim(' · ')), link]
  for (const row of rows) {
    out.push(`${cyan('│')} ${padEnd(row, inner)} ${cyan('│')}`)
  }
  out.push(cyan(`╰${'─'.repeat(w - 2)}╯`))

  return out.join('\n')
}

function renderCli({ q, items, total, rate }, opts) {
  const width = termWidth()
  const lines = []

  if (items.length === 0) {
    return `${bold('GitHub repositories')} ${dim('·')} ${dim('no matches')}\n${dim(`query: ${q}`)}\n`
  }

  const head = `${bold('GitHub repositories')} ${dim('·')} showing ${items.length} of ${total.toLocaleString('en-US')} matches`
  lines.push(head)
  lines.push(dim(`query: ${q}${opts.name.length ? `  name: ${opts.name.join(' ')}` : ''}${opts.sort !== 'best-match' ? `  sort: ${opts.sort} ${opts.order}` : ''}`))
  lines.push('')

  items.forEach((repo, i) => {
    lines.push(renderCard(repo, (opts.page - 1) * opts.limit + i + 1, width))
    lines.push('')
  })

  if (rate.remaining != null) {
    const reset = rate.reset ? new Date(Number(rate.reset) * 1000).toLocaleTimeString('en-GB') : '?'
    lines.push(dim(`rate limit: ${rate.remaining} left, resets ${reset}`))
  }

  return `${lines.join('\n')}\n`
}

// ------------------------------------------------------------- reports ---

const mdCell = (value) =>
  String(value ?? '')
    .replace(/\r?\n/g, ' ')
    .replace(/\|/g, '\\|')
    .trim()

function reportOf({ q, items, total }, opts, generatedAt) {
  return {
    query: q,
    filters: {
      name: opts.name,
      stars: opts.stars ?? null,
      time: opts.time ?? null,
      field: opts.field,
      language: opts.lang ?? null,
      topic: opts.topic ?? null,
    },
    sort: { key: opts.sort, order: opts.sort === 'best-match' ? null : opts.order },
    page: opts.page,
    limit: opts.limit,
    total_count: total,
    returned: items.length,
    generated_at: generatedAt,
    repos: items.map((repo) => ({
      name: repo.name,
      full_name: repo.full_name,
      url: repo.html_url,
      description: repo.description,
      stars: repo.stargazers_count,
      forks: repo.forks_count,
      language: repo.language,
      license: repo.license?.spdx_id && repo.license.spdx_id !== 'NOASSERTION' ? repo.license.spdx_id : null,
      topics: repo.topics ?? [],
      archived: repo.archived,
      fork: repo.fork,
      created_at: repo.created_at,
      updated_at: repo.updated_at,
      pushed_at: repo.pushed_at,
    })),
  }
}

function inferFormat(path) {
  const lower = path.toLowerCase()
  if (lower.endsWith('.json')) return 'json'
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'md'
  return undefined
}

function renderJson(report) {
  return `${JSON.stringify(report, null, 2)}\n`
}

function renderMarkdown(report) {
  const rows = report.repos
  const lines = [
    '# GitHub repositories',
    '',
    `- **Query:** \`${report.query}\``,
    `- **Matches:** ${report.total_count.toLocaleString('en-US')} (showing ${report.returned}, page ${report.page})`,
    `- **Sort:** ${report.sort.key}${report.sort.order ? ` ${report.sort.order}` : ''}`,
    `- **Generated:** ${report.generated_at}`,
    '',
  ]

  if (rows.length === 0) {
    lines.push('_No repositories matched._', '')
    return lines.join('\n')
  }

  lines.push('| # | Repository | ★ | Language | Updated | Description |')
  lines.push('|---:|---|---:|---|---|---|')
  rows.forEach((repo, i) => {
    const index = (report.page - 1) * report.limit + i + 1
    const stars = `★ ${repo.stars.toLocaleString('en-US')}`
    const updated = repo.pushed_at ? repo.pushed_at.slice(0, 10) : '—'
    lines.push(
      `| ${index} | [${mdCell(repo.full_name)}](${repo.url}) | ${stars} | ${mdCell(repo.language ?? '—')} | ${updated} | ${mdCell(repo.description ?? '')} |`,
    )
  })
  lines.push('')

  return lines.join('\n')
}

// ------------------------------------------------------------------- main ---

const opts = parseArgs(process.argv.slice(2))
if (opts.help) {
  process.stdout.write(`${HELP}\n`)
  process.exit(0)
}

const result = await search(opts)
const generatedAt = new Date().toISOString()
const report = reportOf(result, opts, generatedAt)

const format = opts.format ?? 'cli'
const body =
  format === 'json'
    ? renderJson(report)
    : format === 'md'
      ? renderMarkdown(report)
      : renderCli(result, opts)

if (opts.out) {
  let path = resolve(opts.out)
  // An existing directory means "put the report in there" rather than EISDIR.
  try {
    if (statSync(path).isDirectory()) {
      const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-')
      path = join(path, `github-repos-${stamp}.${format === 'json' ? 'json' : format === 'md' ? 'md' : 'txt'}`)
    }
  } catch {
    // path does not exist yet: writeFileSync creates the file or reports the error
  }
  try {
    writeFileSync(path, body)
  } catch (err) {
    fail(`Cannot write ${path}: ${err.message}`)
  }
  process.stderr.write(`wrote ${path} (${report.returned} repos, ${format})\n`)
} else {
  process.stdout.write(body)
}
