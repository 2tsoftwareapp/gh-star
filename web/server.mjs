#!/usr/bin/env node
// gh-star web — a live dashboard. One server polls GitHub within its rate limits
// and streams changes to every open tab over Server-Sent Events.

import http from 'node:http'
import process from 'node:process'
import { readFile } from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createEngine } from '../lib/engine.mjs'

const STATIC = {
  '/': ['index.html', 'text/html'],
  '/app.js': ['app.js', 'text/javascript'],
  '/styles.css': ['styles.css', 'text/css'],
  '/themes.css': ['themes.css', 'text/css'],
}

export function createApp({ token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN, ...options } = {}) {
  const { subscribe, tick, prune } = createEngine({ token, userAgent: 'gh-star', ...options })
  const streams = new Set()

  function stream(req, res, params) {
    // Headers go out with the first event, so a rejected request can still get a status.
    const send = (event, data) => {
      // A reader that stopped draining is cut off rather than buffered forever.
      if (res.writableLength > 1e6) return res.destroy()
      if (!res.headersSent) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' })
        res.write('retry: 3000\n\n')
      }
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    }
    let unsubscribe
    try {
      unsubscribe = subscribe(params, send)
    } catch (err) {
      res.writeHead(err.status ?? 500, { 'Content-Type': 'text/plain' }).end(err.message)
      return
    }
    streams.add(res)
    req.on('close', () => {
      streams.delete(res)
      unsubscribe()
    })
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
    if (url.pathname === '/api/stream') return stream(req, res, url.searchParams)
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
    timers.push(setInterval(() => streams.forEach((res) => res.write(':\n\n')), 25e3))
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
