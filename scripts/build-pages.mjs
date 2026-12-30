// Assembles the static site for GitHub Pages in dist/.

import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'

const root = new URL('../', import.meta.url)
const out = new URL('dist/', root)

await rm(out, { recursive: true, force: true })
await mkdir(new URL('lib/', out), { recursive: true })
await cp(new URL('web/public/', root), out, { recursive: true })
await cp(new URL('web/pages/static.js', root), new URL('static.js', out))
for (const file of ['engine.mjs', 'query.mjs']) await cp(new URL(`lib/${file}`, root), new URL(`lib/${file}`, out))

// The server sends this policy as a header; Pages cannot, so it goes in the page.
const csp = "default-src 'self'; img-src 'self' data: https://avatars.githubusercontent.com; style-src 'self' 'unsafe-inline'; connect-src https://api.github.com"
const index = new URL('index.html', out)
let html = await readFile(index, 'utf8')
const insert = (marker, text) => {
  if (!html.includes(marker)) throw new Error(`index.html: ${marker} not found`)
  html = html.replace(marker, () => text)
}
insert('<meta charset="utf-8">', `<meta charset="utf-8">\n  <meta http-equiv="Content-Security-Policy" content="${csp}">`)
insert('<script type="module" src="app.js">', '<script type="module" src="static.js"></script>\n  <script type="module" src="app.js">')
await writeFile(index, html)
console.log('built dist/')
