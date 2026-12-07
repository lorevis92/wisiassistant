/**
 * Sources of a client (migration 0033): the main site (wa_clients.domain, with the client's include / exclude rules)
 * always first, then wa_clients.crawl_sources [{ id, url, label, exclude_patterns, include_patterns }]. A page belongs to
 * the source with the same host and the longest matching path; a page that matches none belongs to the main site.
 * Same rules as crawler/main.py (client_sources, source_of).
 */
const withScheme = (u) => { const s = String(u || '').trim(); return !s ? '' : /^https?:\/\//i.test(s) ? s : `https://${s}` }
const bareHost = (h) => String(h || '').toLowerCase().split(':')[0].replace(/^www\./, '')
const parse = (u) => { try { return new URL(withScheme(u)) } catch { return null } }
const srcPath = (u) => (parse(u)?.pathname || '/').replace(/\/+$/, '')

export function clientSources(client) {
  const main = {
    id: 'main', url: withScheme(client?.domain), label: 'Sito principale', main: true,
    include_patterns: client?.include_patterns || [], exclude_patterns: client?.exclude_patterns || [],
  }
  const extra = (Array.isArray(client?.crawl_sources) ? client.crawl_sources : []).filter((s) => s?.id && s?.url).map((s) => ({ ...s, url: withScheme(s.url) }))
  return [main, ...extra]
}

export function sourceOf(url, sources) {
  const p = parse(url)
  if (!p) return sources[0]
  const host = bareHost(p.hostname), path = p.pathname || '/'
  let best = sources[0], bestLen = -1
  for (const s of sources) {
    const sp = parse(s.url)
    if (!sp || bareHost(sp.hostname) !== host) continue
    const pre = srcPath(s.url)
    if ((!pre || path === pre || path.startsWith(`${pre}/`)) && pre.length > bestLen) { best = s; bestLen = pre.length }
  }
  return best
}

/** Short name of a source: its label, else its address without the scheme. */
export const sourceName = (s) => (s?.main ? 'Sito principale' : s?.label || shortUrl(s?.url))
export const shortUrl = (u) => String(u || '').replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/$/, '')

/** The same address as a source already there (same host and path). */
export function sameSource(url, sources) {
  const p = parse(url)
  if (!p) return null
  return sources.find((s) => { const q = parse(s.url); return q && bareHost(q.hostname) === bareHost(p.hostname) && srcPath(s.url) === srcPath(url) }) || null
}

export const newSourceId = () => Math.random().toString(36).slice(2, 10)
