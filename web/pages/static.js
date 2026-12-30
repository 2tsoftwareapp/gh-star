// GitHub Pages has no server, so the engine runs in the page and each visitor
// spends their own GitHub rate limit. A token is optional.

import { createEngine } from './lib/engine.mjs'

const KEY = 'gh-star-token'
// Kept for this tab only: every page on the same github.io domain shares storage.
const saved = () => sessionStorage.getItem(KEY) ?? ''

let engine = createEngine({ token: saved() })
setInterval(() => engine.tick(), 250)
setInterval(() => engine.prune(), 15e3)

// The part of EventSource that app.js uses.
window.GhStarStream = class {
  listeners = {}

  constructor(url) {
    const params = new URL(url, location.href).searchParams
    // Subscribe after the caller has attached its listeners.
    queueMicrotask(() => {
      if (this.closed) return
      try {
        this.stop = engine.subscribe(params, (event, data) => this.listeners[event]?.({ data: JSON.stringify(data) }))
        this.onopen?.()
      } catch (err) {
        this.listeners.problem?.({ data: JSON.stringify({ message: err.message }) })
      }
    })
  }

  addEventListener(event, listener) {
    this.listeners[event] = listener
  }

  close() {
    this.closed = true
    this.stop?.()
  }
}

// ----------------------------------------------------------- token panel ---

const make = (tag, props) => Object.assign(document.createElement(tag), props)

const button = make('button', { type: 'button', id: 'token', textContent: '🔑', title: 'GitHub token' })
button.setAttribute('aria-label', 'GitHub token')
button.setAttribute('aria-expanded', 'false')
document.querySelector('#theme').before(button)

const panel = make('form', { className: 'card token-panel', hidden: true })
const input = make('input', { type: 'password', placeholder: 'github_pat_…', autocomplete: 'off', value: saved() })
input.setAttribute('aria-label', 'GitHub token')
const note = make('small', {
  textContent: 'Optional. Gives faster refresh and live stars. Use a fine-grained token with public read access only. It stays in this tab and is sent only to api.github.com.',
})
const save = make('button', { textContent: 'Use token' })
const clear = make('button', { type: 'button', textContent: 'Forget' })
panel.append(input, save, clear, note)
document.querySelector('header').after(panel)

function show(open) {
  panel.hidden = !open
  button.setAttribute('aria-expanded', String(open))
  if (open) input.focus()
}

function use(token) {
  if (token) sessionStorage.setItem(KEY, token)
  else sessionStorage.removeItem(KEY)
  input.value = token
  engine = createEngine({ token })
  show(false)
  dispatchEvent(new HashChangeEvent('hashchange')) // app.js reconnects
}

button.onclick = () => show(panel.hidden)
clear.onclick = () => use('')
panel.onsubmit = (e) => {
  e.preventDefault()
  use(input.value.trim())
}
