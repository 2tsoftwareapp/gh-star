// Search-query building shared by the CLI and the web dashboard.

export function starsQualifier(input) {
  const raw = String(input).trim()
  let m
  if ((m = /^(>=|<=|>|<)\s*(\d+)$/.exec(raw))) return `stars:${m[1]}${m[2]}`
  if ((m = /^(\d*)\.\.(\d*)$/.exec(raw))) {
    const [, lo, hi] = m
    if (lo && hi) return `stars:${lo}..${hi}`
    if (lo) return `stars:>=${lo}`
    if (hi) return `stars:<=${hi}`
  }
  if (/^\d+$/.test(raw)) return `stars:>=${raw}`
  throw new Error(`Invalid --stars value: ${input} (100, >100, 100..500, 100..)`)
}

export function timeQualifier(span) {
  const raw = String(span).trim().toLowerCase()
  const units = { h: 3600e3, d: 86400e3, w: 7 * 86400e3, m: 30 * 86400e3, y: 365 * 86400e3 }
  let m
  const ago = (ms) => {
    const date = new Date(Date.now() - ms)
    if (Number.isNaN(date.getTime())) throw new Error(`Invalid --time value: ${span}`)
    return date.toISOString().slice(0, 10)
  }
  if ((m = /^(\d+)\s*([hdwmy])$/.exec(raw))) return ago(Number(m[1]) * units[m[2]])
  if (/^\d+$/.test(raw)) return ago(Number(raw) * units.d)
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw
  throw new Error(`Invalid --time value: ${span} (12h, 7d, 2w, 6m, 1y, 2025-01-01)`)
}

export function buildQuery({ query = [], name = [], stars, time, field = 'pushed', lang, topic }) {
  const parts = []
  const freeText = query.join(' ')
  if (freeText) parts.push(freeText)
  // Without free text the name words can go to the server as `in:name`.
  // With free text they stay local: the qualifier would also restrict the
  // free-text terms, which is not what --name means.
  if (!freeText && name.length) parts.push(`in:name ${name.join(' ')}`)
  if (stars) parts.push(starsQualifier(stars))
  if (time) parts.push(`${field}:>=${timeQualifier(time)}`)
  if (lang) parts.push(/^[\w.+#-]+$/.test(lang) ? `language:${lang}` : `language:"${lang}"`)
  if (topic) parts.push(`topic:${topic}`)
  return parts.join(' ')
}
