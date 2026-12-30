import test from 'node:test'
import assert from 'node:assert/strict'
import { createApp } from '../web/server.mjs'
import { parseFilters } from '../lib/engine.mjs'
import { buildQuery } from '../lib/query.mjs'

test('buildQuery combines filters', () => {
  assert.equal(buildQuery({ name: ['cli'], stars: '100..500', lang: 'go' }), 'in:name cli stars:100..500 language:go')
  assert.throws(() => buildQuery({ stars: 'lots' }))
})

test('parseFilters drops injected qualifiers', () => {
  const f = parseFilters(new URLSearchParams({ name: 'ok user:someone', lang: 'go" repo:a/b', page: '-3' }))
  assert.deepEqual(f.name, ['ok'])
  assert.ok(!f.lang.includes('"') && !f.lang.includes(':'))
  assert.equal(f.page, 1)
})

test('stream sends a snapshot, then live star changes', async () => {
  let stars = 500
  let clock = 1e12
  const repo = () => ({ full_name: 'a/b', html_url: 'https://github.com/a/b', stargazers_count: stars, forks_count: 1 })
  const fake = async (url) => {
    const search = url.includes('/search/')
    return new Response(JSON.stringify(search ? { total_count: 1, items: [repo()] } : repo()), {
      headers: { 'x-ratelimit-limit': search ? '30' : '5000', 'x-ratelimit-remaining': '29' },
    })
  }
  const { server, tick } = createApp({ fetch: fake, token: 't', now: () => clock })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const abort = new AbortController()
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/stream`, { signal: abort.signal })
    const reader = res.body.getReader()
    let text = ''
    const until = async (needle) => {
      while (!text.includes(needle)) {
        clock += 6e3
        await tick()
        text += new TextDecoder().decode((await reader.read()).value)
      }
    }
    await until('event: snapshot')
    stars = 501
    await until('event: stars\ndata: {"full_name":"a/b","stars":501')
  } finally {
    abort.abort()
    server.closeAllConnections()
    server.close()
  }
})

test('bad range is rejected', async () => {
  const { server } = createApp({ fetch: async () => { throw new Error('unused') } })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/stream?stars=abc`)
  assert.equal(res.status, 400)
  server.close()
})
