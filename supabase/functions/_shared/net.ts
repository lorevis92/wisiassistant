// deno-lint-ignore-file no-explicit-any
/**
 * Calls to addresses chosen by the owner (webhooks, custom APIs): only public https addresses.
 *
 *  - https only, no user:password in the address, port 443 or 8443;
 *  - names like localhost, *.local, *.internal and every private, loopback, link-local, carrier-grade NAT, multicast or
 *    documentation address are refused, written as an IP or reached through DNS (every A / AAAA record is checked);
 *  - redirects are followed by hand (at most 3), each new address checked again;
 *  - a time limit for the whole call and a size limit for the answer (read as a stream, cut when too big).
 *
 * Errors are NetError with a code the app explains in words (bad_url, not_https, private, dns, timeout, too_big,
 * redirects, network); the message is the technical detail for the owner's registry, never for the visitor.
 */

export class NetError extends Error {
  constructor(public code: string, message: string) { super(message) }
}

const BLOCKED_NAMES = /(^|\.)(localhost|local|internal|intranet|lan|home|corp|arpa|localdomain|home\.arpa)$/i

function v4(ip: string): number[] | null {
  const m = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (!m) return null
  const p = m.slice(1).map(Number)
  return p.every((x) => x >= 0 && x <= 255) ? p : null
}
function privateV4([a, b, c]: number[]) {
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 0 && (c === 0 || c === 2)) || (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113) || a >= 224
}
/** IPv6 written out in 8 groups (null when not IPv6). */
function v6groups(ip: string): number[] | null {
  let s = ip.replace(/^\[|\]$/g, '').split('%')[0].toLowerCase()
  if (!s.includes(':')) return null
  const tail = s.match(/(\d+\.\d+\.\d+\.\d+)$/)
  if (tail) {
    const p = v4(tail[1])
    if (!p) return null
    s = s.slice(0, -tail[1].length) + `${((p[0] << 8) | p[1]).toString(16)}:${((p[2] << 8) | p[3]).toString(16)}`
  }
  const [head, rest] = s.split('::')
  const h = head ? head.split(':') : []
  const r = rest !== undefined ? (rest ? rest.split(':') : []) : []
  const fill = s.includes('::') ? 8 - h.length - r.length : 0
  const all = [...h, ...Array(fill).fill('0'), ...r]
  if (all.length !== 8 || all.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null
  return all.map((g) => parseInt(g, 16))
}
function privateV6(g: number[]) {
  if (g.every((x) => x === 0)) return true // ::
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true // ::1
  const embedded = [g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255]
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) return privateV4(embedded) // ::ffff:a.b.c.d
  if (g[0] === 0x64 && g[1] === 0xff9b) return privateV4(embedded) // NAT64
  if ((g[0] & 0xfe00) === 0xfc00) return true // fc00::/7 unique local
  if ((g[0] & 0xffc0) === 0xfe80) return true // fe80::/10 link local
  if ((g[0] & 0xff00) === 0xff00) return true // multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true // documentation
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true // discard
  if (g[0] === 0x2002) return privateV4([g[1] >> 8, g[1] & 255, g[2] >> 8, g[2] & 255]) // 6to4
  return false
}
/** True when an IP literal (v4 or v6) is not a public address. */
export function isPrivateIp(ip: string) {
  const a = v4(ip)
  if (a) return privateV4(a)
  const g = v6groups(ip)
  return g ? privateV6(g) : true
}

async function resolve(host: string): Promise<string[]> {
  const out: string[] = []
  const D = (globalThis as any).Deno
  if (typeof D?.resolveDns === 'function') {
    for (const t of ['A', 'AAAA']) {
      try { out.push(...(await D.resolveDns(host, t))) } catch { /* no record of this type */ }
    }
    if (out.length) return out
  }
  // DNS over HTTPS, where the runtime has no resolver
  for (const t of ['A', 'AAAA']) {
    try {
      const r = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=${t}`, { headers: { accept: 'application/dns-json' }, signal: AbortSignal.timeout(4000) })
      const j = await r.json()
      for (const a of j.Answer || []) if ((a.type === 1 || a.type === 28) && typeof a.data === 'string') out.push(a.data)
    } catch { /* try the other type */ }
  }
  return out
}

/** Checks an address before calling it. Returns the parsed URL. */
export async function checkUrl(raw: string): Promise<URL> {
  let u: URL
  try { u = new URL(String(raw || '').trim()) } catch { throw new NetError('bad_url', 'Indirizzo non valido') }
  if (u.protocol !== 'https:') throw new NetError('not_https', 'Serve un indirizzo https://')
  if (u.username || u.password) throw new NetError('bad_url', 'L’indirizzo non può contenere nome utente e password')
  if (u.port && !['443', '8443'].includes(u.port)) throw new NetError('bad_url', `Porta ${u.port} non ammessa (solo 443 o 8443)`)
  const host = u.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()
  if (!host) throw new NetError('bad_url', 'Manca il nome del sito dopo https://')
  if (BLOCKED_NAMES.test(host)) throw new NetError('private', `${host}: rete interna`)
  // a name without a dot is almost always a typo (https://https//…, https://negozio/api): say so, not "rete interna"
  if (!host.includes('.') && !host.includes(':')) throw new NetError('bad_url', `«${host}» non è un indirizzo completo: manca il dominio (es. .it, .com)`)
  if (v4(host) || host.includes(':')) {
    if (isPrivateIp(host)) throw new NetError('private', `${host}: indirizzo privato`)
    return u
  }
  const ips = await resolve(host)
  if (!ips.length) throw new NetError('dns', `${host}: nome non trovato`)
  const bad = ips.find(isPrivateIp)
  if (bad) throw new NetError('private', `${host} porta a un indirizzo privato (${bad})`)
  return u
}

export type SafeResponse = { status: number; ok: boolean; headers: Headers; text: string; bytes: Uint8Array; ms: number; url: string }

/**
 * fetch with the rules above. maxBytes cuts the answer (too_big); timeoutMs covers DNS, redirects and the body.
 */
export async function safeFetch(raw: string, init: RequestInit & { timeoutMs?: number; maxBytes?: number } = {}): Promise<SafeResponse> {
  const t0 = performance.now()
  const timeoutMs = init.timeoutMs ?? 10_000
  const maxBytes = init.maxBytes ?? 256 * 1024
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    let url = (await checkUrl(raw)).toString()
    let method = (init.method || 'GET').toUpperCase()
    let body = init.body
    for (let hop = 0; ; hop++) {
      let res: Response
      try {
        res = await fetch(url, { method, headers: init.headers, body, redirect: 'manual', signal: ctrl.signal })
      } catch (e) {
        if (ctrl.signal.aborted) throw new NetError('timeout', `Nessuna risposta entro ${Math.round(timeoutMs / 1000)} secondi`)
        throw new NetError('network', (e as Error).message || 'Connessione non riuscita')
      }
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        await res.body?.cancel().catch(() => {})
        if (hop >= 3) throw new NetError('redirects', 'Troppi reindirizzamenti')
        url = (await checkUrl(new URL(res.headers.get('location')!, url).toString())).toString()
        if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) { method = 'GET'; body = undefined }
        continue
      }
      // the answer, up to maxBytes
      const chunks: Uint8Array[] = []
      let size = 0
      if (res.body) {
        const reader = res.body.getReader()
        for (;;) {
          let r: ReadableStreamReadResult<Uint8Array>
          try { r = await reader.read() } catch (e) {
            if (ctrl.signal.aborted) throw new NetError('timeout', `Risposta non completata entro ${Math.round(timeoutMs / 1000)} secondi`)
            throw new NetError('network', (e as Error).message)
          }
          if (r.done) break
          size += r.value.length
          if (size > maxBytes) { await reader.cancel().catch(() => {}); throw new NetError('too_big', `Risposta oltre ${Math.round(maxBytes / 1024)} KB`) }
          chunks.push(r.value)
        }
      }
      const all = new Uint8Array(size)
      let o = 0
      for (const c of chunks) { all.set(c, o); o += c.length }
      return { status: res.status, ok: res.ok, headers: res.headers, text: new TextDecoder().decode(all), bytes: all, ms: Math.round(performance.now() - t0), url }
    }
  } finally {
    clearTimeout(timer)
  }
}

/** Technical detail of a failure, without credentials or query strings. */
export const netDetail = (e: unknown) => (e instanceof NetError ? `${e.code}: ${e.message}` : (e as Error)?.message || String(e))
/** An address as it can be shown in a log: no query string (it may carry a key). */
export const showUrl = (raw: string) => { try { const u = new URL(raw); return `${u.origin}${u.pathname}` } catch { return String(raw).split('?')[0] } }
