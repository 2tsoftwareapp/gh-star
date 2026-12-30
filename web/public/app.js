const TIERS = [
  ['100..499', '100 – 499'], ['500..999', '500 – 999'], ['1000..4999', '1k – 5k'], ['5000..9999', '5k – 10k'],
  ['10000..49999', '10k – 50k'], ['50000..99999', '50k – 100k'], ['100000..', '100k +'],
]

const $ = (id) => document.getElementById(id)
const form = $('filters')
const nf = new Intl.NumberFormat('en-US')
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })

const el = (tag, className, text) => {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text != null) node.textContent = text
  return node
}
const setText = (node, text) => {
  if (node.textContent !== String(text)) node.textContent = text
}
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches
const safeUrl = (url) => (/^https:\/\//.test(url ?? '') ? url : '#')

let source = null
let page = 1
let checkedAt = 0
const rows = new Map() // full_name -> row on screen
const seen = new Map() // full_name -> { url, first, last, history } for this visit

// ----------------------------------------------------------- dropdowns ---

// Replaces the browser's own <select> and suggestion list. The named input
// inside still holds the value, so the rest of the form reads it as usual.
const dropdowns = [...document.querySelectorAll('.dropdown')].map((root) => {
  const input = root.querySelector('input')
  const trigger = root.querySelector('[role="combobox"]')
  const list = root.querySelector('[role="listbox"]')
  const options = [...list.children]
  const typed = trigger === input // free text with suggestions
  let active = null
  options.forEach((o, i) => (o.id = `${list.id}-${i}`))

  const visible = () => options.filter((o) => !o.hidden)
  const highlight = (option) => {
    active?.classList.remove('active')
    active = option ?? null
    active?.classList.add('active')
    active?.scrollIntoView({ block: 'nearest' })
    if (active) trigger.setAttribute('aria-activedescendant', active.id)
    else trigger.removeAttribute('aria-activedescendant')
  }
  const sync = () => {
    options.forEach((o) => o.setAttribute('aria-selected', String(o.dataset.value === input.value)))
    if (typed) return
    const selected = options.find((o) => o.dataset.value === input.value) ?? options[0]
    setText(trigger, selected.textContent)
  }
  const close = () => {
    list.hidden = true
    trigger.setAttribute('aria-expanded', 'false')
    highlight(null)
  }
  const open = (query = '') => {
    options.forEach((o) => (o.hidden = !o.textContent.toLowerCase().includes(query.toLowerCase())))
    list.hidden = visible().length === 0
    trigger.setAttribute('aria-expanded', String(!list.hidden))
    sync()
    highlight(typed && query ? null : visible().find((o) => o.dataset.value === input.value))
  }
  const choose = (option) => {
    const changed = input.value !== option.dataset.value
    input.value = option.dataset.value
    sync()
    close()
    if (changed) input.dispatchEvent(new Event('input', { bubbles: true }))
  }

  trigger.addEventListener('click', () => (list.hidden || typed ? open() : close()))
  if (typed) input.addEventListener('input', (e) => (e.isTrusted ? open(input.value) : null))
  trigger.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (list.hidden) open()
      const items = visible()
      const step = e.key === 'ArrowDown' ? 1 : -1
      const at = items.indexOf(active)
      highlight(items[at < 0 ? (step > 0 ? 0 : items.length - 1) : (at + step + items.length) % items.length])
    } else if (e.key === 'Enter' || (e.key === ' ' && !typed)) {
      e.preventDefault()
      if (list.hidden) open()
      else if (active) choose(active)
      else close()
    } else if (e.key === 'Escape' || e.key === 'Tab') close()
  })
  // Keep focus on the trigger while the pointer is in the list.
  list.addEventListener('mousedown', (e) => e.preventDefault())
  list.addEventListener('click', (e) => {
    const option = e.target.closest('[role="option"]')
    if (option) choose(option)
  })
  root.addEventListener('focusout', (e) => {
    if (!root.contains(e.relatedTarget)) close()
  })
  // Safari does not focus buttons on click, so focusout alone is not enough.
  document.addEventListener('pointerdown', (e) => {
    if (!root.contains(e.target)) close()
  })
  return { sync }
})

// ------------------------------------------------------------- filters ---

function readHash() {
  const p = new URLSearchParams(location.hash.slice(1))
  for (const key of ['name', 'lang', 'time', 'sort']) form.elements[key].value = p.get(key) ?? (key === 'sort' ? 'stars' : '')
  const [min, max] = (p.get('stars') ?? '100..').split('..')
  form.elements.min.value = min
  form.elements.max.value = max ?? ''
  page = Number(p.get('page')) || 1
}

function params() {
  const p = new URLSearchParams()
  for (const key of ['name', 'lang', 'time', 'sort']) {
    const value = form.elements[key].value.trim()
    if (value) p.set(key, value)
  }
  let min = form.elements.min.value || (form.elements.max.value ? '0' : '100')
  let max = form.elements.max.value
  if (max && Number(min) > Number(max)) [min, max] = [max, min] // typed the wrong way round
  p.set('stars', `${min}..${max}`)
  if (page > 1) p.set('page', page)
  return p
}

function apply() {
  history.replaceState(null, '', `#${params()}`)
  dropdowns.forEach((d) => d.sync())
  rows.clear()
  $('list').replaceChildren()
  $('empty').hidden = false
  setText($('empty'), 'Fetching repositories…')
  setText($('total'), '–')
  setText($('page'), `Page ${page}`)
  $('error').hidden = true
  $('prev').disabled = page <= 1
  $('next').disabled = true
  markTier()
  connect()
}

let debounce
form.addEventListener('input', (e) => {
  if (e.target.inputMode === 'numeric') e.target.value = e.target.value.replace(/\D/g, '')
  clearTimeout(debounce)
  debounce = setTimeout(() => {
    page = 1
    apply()
  }, 450)
})
form.addEventListener('submit', (e) => e.preventDefault())
$('prev').onclick = () => { page--; apply() }
$('next').onclick = () => { page++; apply() }

// --------------------------------------------------------------- stream ---

function connection(state, label) {
  $('conn').dataset.state = state
  setText($('conn'), label)
}

function connect() {
  source?.close()
  source = null
  if (document.hidden) return
  connection('wait', 'Connecting…')
  // The GitHub Pages build has no server and provides its own stream.
  const Stream = window.GhStarStream ?? EventSource
  source = new Stream(`api/stream?${params()}`)
  const on = (event, fn) => source.addEventListener(event, (e) => fn(JSON.parse(e.data)))
  source.onopen = () => connection('live', 'Live')
  source.onerror = () => connection('wait', 'Reconnecting…')
  on('snapshot', onSnapshot)
  on('stars', (u) => {
    const row = rows.get(u.full_name)
    if (!row) return
    row.repo = { ...row.repo, ...u }
    paintRow(row)
    paintSummary()
  })
  on('checked', (d) => {
    checkedAt = d.checkedAt
    $('error').hidden = true
    tickClock()
  })
  on('tiers', (d) => paintTiers(d.counts))
  on('status', onStatus)
  on('problem', (d) => showError(d.message))
}

function showError(message) {
  $('error').hidden = false
  setText($('error'), message)
}

function onStatus(s) {
  setText($('budget'), s.remaining == null ? '–' : `${s.remaining} / ${s.limit}`)
  setText($('mode'), s.liveStars
    ? 'Star counts on screen are re-checked one by one, continuously.'
    : window.GhStarStream
      ? 'Add a GitHub token (key button, top right) for faster refresh and per-repo live stars.'
      : 'Set GITHUB_TOKEN on the server for faster refresh and per-repo live stars.')
  if (s.remaining === 0 && !rows.size) {
    setText($('empty'), `GitHub's rate limit is used up. Loading again at ${new Date(s.reset).toLocaleTimeString()}.`)
  }
  if (s.error) showError(`${s.error} — retrying automatically.`)
  else $('error').hidden = true
}

// --------------------------------------------------------------- ranges ---

const tierRows = TIERS.map(([value, label]) => {
  const button = el('button', 'tier')
  button.type = 'button'
  const track = el('span', 'track')
  const bar = el('i')
  track.append(bar)
  const count = el('b', '', '…')
  button.append(el('span', '', label), track, count)
  button.onclick = () => {
    const [min, max] = value.split('..')
    form.elements.min.value = min
    form.elements.max.value = max
    page = 1
    apply()
  }
  $('tiers').append(button)
  return { value, label, button, bar, count }
})

function paintTiers(counts) {
  const top = Math.log10(Math.max(10, ...counts.map((c) => c ?? 0)) + 1)
  tierRows.forEach((t, i) => {
    const n = counts[i]
    setText(t.count, n == null ? '…' : compact.format(n))
    t.bar.style.transform = `scaleX(${n ? Math.log10(n + 1) / top : 0})`
    t.button.title = n == null ? `${t.label} stars: counting…` : `${t.label} stars: ${nf.format(n)} repositories`
  })
}

function markTier() {
  const current = params().get('stars')
  tierRows.forEach((t) => t.button.setAttribute('aria-pressed', String(t.value === current)))
}

// ----------------------------------------------------------------- list ---

function createRow(repo) {
  const node = el('li', 'card repo')
  const rank = el('span', 'rank')
  const img = el('img')
  img.alt = ''
  img.width = img.height = 40
  img.loading = 'lazy'
  if (repo.avatar) img.src = `${safeUrl(repo.avatar)}&s=80`
  const info = el('div', 'info')
  const link = el('a', '', repo.full_name)
  link.href = safeUrl(repo.url)
  link.target = '_blank'
  link.rel = 'noreferrer'
  const desc = el('p')
  const meta = el('small')
  info.append(link, desc, meta)
  const spark = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  spark.setAttribute('viewBox', '0 0 100 28')
  spark.setAttribute('class', 'spark')
  const title = document.createElementNS(spark.namespaceURI, 'title')
  const line = document.createElementNS(spark.namespaceURI, 'polyline')
  spark.append(title, line)
  const score = el('div', 'score')
  const stars = el('b')
  const delta = el('span')
  score.append(stars, delta)
  node.append(rank, img, info, spark, score)
  return { node, rank, desc, meta, title, line, stars, delta, repo, shown: null }
}

const age = (iso) => {
  const s = Math.max(0, (Date.now() - new Date(iso)) / 1000)
  for (const [unit, size] of [['y', 31536000], ['mo', 2592000], ['d', 86400], ['h', 3600], ['m', 60]]) {
    if (s >= size) return `${Math.floor(s / size)}${unit} ago`
  }
  return 'just now'
}

const signed = (n) => (n > 0 ? `▲ +${nf.format(n)}` : n < 0 ? `▼ ${nf.format(n)}` : '')

function track({ full_name, url, stars }) {
  let s = seen.get(full_name)
  if (!s) seen.set(full_name, (s = { url, first: stars, last: stars, history: [stars] }))
  else if (s.last !== stars) {
    logActivity(full_name, s.url, stars - s.last, stars)
    s.last = stars
    s.history.push(stars)
    if (s.history.length > 40) s.history.shift()
  }
  return s
}

function paintRow(row) {
  const repo = row.repo
  const s = track(repo)
  setText(row.desc, repo.description ?? 'No description')
  setText(row.meta, [repo.language, `${compact.format(repo.forks)} forks`, `pushed ${age(repo.pushed_at)}`, repo.archived && 'archived'].filter(Boolean).join(' · '))
  setText(row.stars, `★ ${nf.format(repo.stars)}`)
  const change = repo.stars - s.first
  setText(row.delta, signed(change))
  row.delta.className = change < 0 ? 'down' : 'up'

  if (row.shown != null && row.shown !== repo.stars) {
    row.node.classList.remove('flash-up', 'flash-down')
    void row.node.offsetWidth // restart the animation
    row.node.classList.add(repo.stars > row.shown ? 'flash-up' : 'flash-down')
    if (repo.stars > row.shown) burst(row.stars)
  }
  row.shown = repo.stars

  const h = s.history.length > 1 ? s.history : [s.last, s.last]
  const min = Math.min(...h)
  const span = Math.max(...h) - min
  row.line.setAttribute('points', h.map((v, i) => `${(i / (h.length - 1)) * 100},${span ? 25 - ((v - min) / span) * 22 : 14}`).join(' '))
  setText(row.title, `Stars while watching: ${nf.format(s.first)} → ${nf.format(s.last)}`)
}

// A little celebration next to a star count that just went up.
const BURSTS = { crazy: ['⚡', '💥', '🔥'], beautiful: ['✦', '✧'], cute: ['💖', '🌸', '⭐'] }

function burst(anchor) {
  const icons = BURSTS[document.documentElement.dataset.style]
  if (!icons || reducedMotion()) return
  const box = anchor.getBoundingClientRect()
  if (box.bottom < 0 || box.top > innerHeight) return
  for (let i = 0; i < 4; i++) {
    const bit = el('span', 'burst', icons[i % icons.length])
    bit.style.left = `${box.left + box.width / 2}px`
    bit.style.top = `${box.top}px`
    document.body.append(bit)
    const dx = (Math.random() - .5) * 90
    bit.animate(
      [{ transform: 'scale(.4)', opacity: 1 }, { transform: `translate(${dx}px, ${-30 - Math.random() * 45}px) scale(1.2) rotate(${dx}deg)`, opacity: 0 }],
      { duration: 900, easing: 'ease-out' },
    ).onfinish = () => bit.remove()
  }
}

function onSnapshot(data) {
  const list = $('list')
  const before = new Map([...rows].map(([name, row]) => [name, row.node.getBoundingClientRect().top]))
  const keep = new Set()

  data.repos.forEach((repo, i) => {
    let row = rows.get(repo.full_name)
    if (!row) rows.set(repo.full_name, (row = createRow(repo)))
    row.repo = repo
    keep.add(repo.full_name)
    setText(row.rank, (data.page - 1) * data.perPage + i + 1)
    paintRow(row)
    if (list.children[i] !== row.node) list.insertBefore(row.node, list.children[i] ?? null)
  })
  for (const [name, row] of rows) {
    if (keep.has(name)) continue
    row.node.remove()
    rows.delete(name)
  }

  // Slide rows that changed rank from their old position.
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
    for (const [name, top] of before) {
      const node = rows.get(name)?.node
      const dy = node ? top - node.getBoundingClientRect().top : 0
      if (dy) node.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 450, easing: 'ease-out' })
    }
  }

  checkedAt = data.checkedAt
  $('empty').hidden = data.repos.length > 0
  setText($('empty'), 'No repositories match these filters.')
  setText($('total'), nf.format(data.total))
  // GitHub search only serves the first 1,000 results.
  $('next').disabled = data.page * data.perPage >= Math.min(data.total, 1000)
  $('error').hidden = true
  paintSummary()
  tickClock()
}

function paintSummary() {
  const moved = [...seen].map(([name, s]) => [name, s.last - s.first]).filter(([, d]) => d)
  const gained = moved.reduce((sum, [, d]) => sum + Math.max(0, d), 0)
  setText($('gained'), gained ? `+${nf.format(gained)}` : '0')
  if (!moved.length) return
  moved.sort((a, b) => b[1] - a[1])
  // Rows are reused and only moved when the order changes, so a link is not
  // swapped out from under the pointer in the middle of a click.
  const list = $('movers')
  const top = moved.slice(0, 5).map(([name, d], i) => {
    let li = movers.get(name)
    if (!li) movers.set(name, (li = changeItem(name, seen.get(name).url)))
    const value = li.lastChild
    setText(value, signed(d))
    value.className = d < 0 ? 'down' : 'up'
    if (list.children[i] !== li) list.insertBefore(li, list.children[i] ?? null)
    return li
  })
  while (list.children.length > top.length) list.lastChild.remove()
}

const movers = new Map() // full_name -> list item

function changeItem(name, url) {
  const li = el('li')
  const link = el('a', '', name)
  link.href = safeUrl(url)
  link.target = '_blank'
  link.rel = 'noreferrer'
  link.title = name
  li.append(link, el('b'))
  return li
}

function logActivity(name, url, change, stars) {
  const list = $('activity')
  list.querySelector('.muted')?.remove()
  const li = changeItem(name, url)
  li.firstChild.title = `${name} is now at ${nf.format(stars)} stars`
  li.lastChild.className = change < 0 ? 'down' : 'up'
  li.lastChild.textContent = signed(change)
  list.prepend(li)
  while (list.children.length > 12) list.lastChild.remove()
}

// ---------------------------------------------------------------- chrome ---

function tickClock() {
  if (!checkedAt) return
  const s = Math.max(0, Math.round((Date.now() - checkedAt) / 1000))
  setText($('checked'), s < 2 ? 'just now' : `${s}s ago`)
}
setInterval(tickClock, 1000)

const isDark = () => (document.documentElement.dataset.theme
  ? document.documentElement.dataset.theme === 'dark'
  : matchMedia('(prefers-color-scheme: dark)').matches)

// Swaps the look of the page, opening the new one as a circle from the button.
function reveal(button, swap) {
  if (!document.startViewTransition || reducedMotion()) return swap()
  const box = button.getBoundingClientRect()
  const x = box.left + box.width / 2
  const y = box.top + box.height / 2
  const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y))
  document.startViewTransition(swap).ready.then(() => {
    document.documentElement.animate(
      { clipPath: [`circle(0 at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
      { duration: 600, easing: 'ease-in-out', pseudoElement: '::view-transition-new(root)' },
    )
  }).catch(() => {}) // a skipped transition has already swapped
}

$('theme').onclick = () => {
  const next = isDark() ? 'light' : 'dark'
  reveal($('theme'), () => (document.documentElement.dataset.theme = localStorage.theme = next))
}
if (localStorage.theme) document.documentElement.dataset.theme = localStorage.theme

const looks = [...document.querySelectorAll('[data-look]')]
function setLook(name) {
  const look = looks.some((b) => b.dataset.look === name) ? name : 'classic'
  document.documentElement.dataset.style = look
  looks.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.look === look)))
  return look
}
looks.forEach((button) => {
  button.onclick = () => reveal(button, () => (localStorage.style = setLook(button.dataset.look)))
})
setLook(localStorage.style)

// A hidden tab holds no stream, so it costs no API budget.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    source?.close()
    source = null
  } else if (!source) connect()
})
addEventListener('hashchange', () => { readHash(); apply() })

readHash()
apply()
