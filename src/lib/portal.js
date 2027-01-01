import { supabase, FUNCTIONS_URL, SUPABASE_ANON_KEY } from './supabase'
import { tp, portalLang } from '../../supabase/functions/_shared/portal-texts.ts'

/**
 * Client portal (portal Edge Function, migration 0026). The portal page never reads the database: every request goes
 * through the function with the portal session token (or, for the WiSiAgent preview, the WiSiAgent session).
 */
const KEY = (slug) => `sardesk-portal:${slug}`

// the portal's language (the assistant's, told by the function): for the messages written here, and sent with every
// request so the function words its errors in it even before it knows the portal (expired session, wrong link)
let LANG = 'it'
export const setPortalLang = (l) => { LANG = portalLang(l) }

export class PortalAuthError extends Error {}

async function post(body, member = false) {
  let auth = SUPABASE_ANON_KEY
  if (member) { const { data: { session } } = await supabase.auth.getSession(); auth = session?.access_token || SUPABASE_ANON_KEY }
  return fetch(`${FUNCTIONS_URL}/portal`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${auth}` },
    body: JSON.stringify({ lang: LANG, ...body }),
  }).catch(() => { throw new Error(tp(LANG, 'net_error')) })
}
async function asJson(res) {
  const text = await res.text()
  let j
  try { j = JSON.parse(text) } catch { j = {} }
  if (res.status === 401) throw new PortalAuthError(j.error || tp(LANG, 'auth_required'))
  if (!res.ok) {
    // the function's own messages are already plain words in the portal's language: shown as they are.
    // Without one (function unreachable, gateway error) a plain sentence, never a status code.
    if (!j.error) {
      console.warn('portal', res.status, text.slice(0, 200))
      throw new Error(tp(LANG, 'load_later'))
    }
    // login blocked after wrong attempts: the page stops the form and shows the support contact
    throw Object.assign(new Error(j.error || tp(LANG, 'op_failed')), { locked: !!j.locked, support: j.support || '' })
  }
  return j
}
async function asFile(res) {
  if (!res.ok) return asJson(res)
  const cd = res.headers.get('content-disposition') || ''
  return { blob: await res.blob(), filename: /filename="([^"]+)"/.exec(cd)?.[1] || 'report.pdf' }
}

/** Public: branding of the login page. */
export const portalInfo = (slug) => post({ mode: 'info', slug }).then(asJson)
export const portalLogin = (slug, username, password) => post({ mode: 'login', slug, username, password }).then(asJson)
export const portalLogout = (token) => post({ mode: 'logout', token }).then(asJson).catch(() => {})

/** WiSiAgent side (signed-in member with access to the client). */
export const portalAdmin = (mode, body) => post({ mode, ...body }, true).then(asJson)

/** API of a portal session: api(mode, body) → JSON, apiFile(mode, body) → { blob, filename } */
export function sessionApi(slug, token) {
  return {
    api: (mode, body = {}) => post({ mode, slug, token, ...body }).then(asJson),
    apiFile: (mode, body = {}) => post({ mode, slug, token, ...body }).then(asFile),
  }
}
/** API of the WiSiAgent preview: same data, as the client sees it, with the settings being edited. */
export function previewApi(clientId, settings) {
  return {
    api: (mode, body = {}) => post({ mode, preview: true, client_id: clientId, settings, ...body }, true).then(asJson),
    apiFile: (mode, body = {}) => post({ mode, preview: true, client_id: clientId, settings, ...body }, true).then(asFile),
  }
}

/** Session kept in this browser until it expires (the server checks the expiry anyway). */
export function readSession(slug) {
  try {
    const s = JSON.parse(localStorage.getItem(KEY(slug)) || 'null')
    if (s?.token && Date.parse(s.expires_at) > Date.now()) return s
  } catch { /* storage unavailable */ }
  return null
}
export function saveSession(slug, s) { try { localStorage.setItem(KEY(slug), JSON.stringify(s)) } catch { /* this visit only */ } }
export function clearSession(slug) { try { localStorage.removeItem(KEY(slug)) } catch { /* nothing */ } }

// ------------------------------------------------------------------ client colour

const hexRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
const rgbHex = (c) => `#${c.map((x) => Math.round(Math.max(0, Math.min(255, x))).toString(16).padStart(2, '0')).join('')}`
const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }); return 0.2126 * r + 0.7152 * g + 0.0722 * b }
const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) }
const mix = (c, to, t) => c.map((v, i) => v + (to[i] - v) * t)
/** the colour moved towards white / black until it reads as text on that background */
function readable(c, bg) {
  const to = lum(bg) > 0.5 ? [0, 0, 0] : [255, 255, 255]
  let out = c
  for (let t = 0; t <= 1 && contrast(out, bg) < 4.5; t += 0.05) out = mix(c, to, t)
  return out
}
const rgba = (c, a) => `rgba(${c.map(Math.round).join(', ')}, ${a})`

function vars(c, bg) {
  const text = readable(c, bg)
  const end = mix(c, lum(bg) > 0.5 ? [0, 0, 0] : [255, 255, 255], 0.28)
  const on = contrast(c, [0, 0, 0]) >= contrast(c, [255, 255, 255]) ? '#04070C' : '#FFFFFF'
  return [
    `--primary:${rgbHex(text)}`, `--primaryHover:${rgbHex(text)}`, `--primaryLight:${rgba(c, 0.1)}`, `--primaryBorder:${rgba(c, 0.4)}`,
    `--grad:linear-gradient(115deg, ${rgbHex(c)} 0%, ${rgbHex(end)} 100%)`, `--grad-soft:linear-gradient(115deg, ${rgba(c, 0.14)}, ${rgba(end, 0.14)})`,
    `--grad-text:linear-gradient(100deg, ${rgbHex(text)} 0%, ${rgbHex(text)} 100%)`, `--onGrad:${on}`,
    `--chartFrom:${rgbHex(c)}`, `--chartTo:${rgbHex(end)}`, `--chart:${rgbHex(c)}`,
    `--glow:0 0 0 1px ${rgba(c, 0.35)}, 0 8px 24px -10px ${rgba(c, 0.5)}`, `--glow-soft:0 0 22px -8px ${rgba(c, 0.35)}`,
    `--focus:0 0 0 2px var(--bg), 0 0 0 4px ${rgba(text, 0.7)}`,
  ].join(';')
}
/** CSS for `selector` with the client's colour, in the dark (default) and light themes. Empty without a colour. */
export function portalColorCss(color, selector) {
  if (!/^#[0-9a-f]{6}$/i.test(color || '')) return ''
  const c = hexRgb(color)
  return `${selector}{${vars(c, [5, 7, 11])}}:root[data-theme="light"] ${selector}{${vars(c, [255, 255, 255])}}`
}
