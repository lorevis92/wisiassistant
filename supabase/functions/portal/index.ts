// deno-lint-ignore-file no-explicit-any
/**
 * PORTALE CLIENTE (migration 0026): white label, read only, one per assistant. Public function (verify_jwt = false):
 * it checks every request itself.
 *
 *  Client side (the portal page /p/<slug>): never touches the database directly. Everything goes through here.
 *   - info     { slug }                          → name, logo, colour, welcome text (login page); nothing else
 *   - login    { slug, username, password }      → { token, expires_at }. Password hashed (PBKDF2-SHA256), failures
 *                                                  limited per address and per portal, session with expiry
 *   - logout   { token }
 *   - data modes, with { token } (or, for the WiSiAgent preview, a WiSiAgent session with access to the client and
 *     { preview: true, client_id }): dashboard, faq, answers, conversation, reports, report_pdf, suggestions,
 *     suggest (the only write: "Suggerisci una miglioria"; refused in the preview).
 *   The session only ever reads the data of its own assistant, real conversations only (no tests), and never the
 *   assistant's configuration (instructions, pages, model, settings).
 *
 *  Language: the portal speaks the assistant's (clientLang: the fixed wa_clients.language, or the organisation owner's
 *  when it is "auto"), returned as `lang` by info and me; the messages shown in the portal are in it (portal-texts.ts).
 *  The page sends the language it knows (b.lang) so the messages written before the portal is known (expired session,
 *  wrong link) are in it too. The WiSiAgent side (admin_*) stays in Italian, like the app.
 *
 *  WiSiAgent side (users with access to the client, wa_can_access_client):
 *   - admin_get  { client_id }                    → portal settings (never the password hash)
 *   - admin_save { client_id, enabled, slug, username, settings, password? } → a new password logs every session out
 */
import { admin, json, err, CORS, requireClientAccess, SUPABASE_URL, SERVICE_KEY, ANON_KEY } from '../_shared/common.ts'
import { aggregate, periodData, realConversations } from '../_shared/report-data.ts'
import { previousPeriod } from '../_shared/periods.ts'
import { applyReplacements, detectPersonal } from '../_shared/anonymize.ts'
import { cachedFaq } from '../_shared/faq-cache.ts'
import { isSmallTalk } from '../_shared/faq.ts'
import { clientLang } from '../_shared/recipient-lang.ts'
import { portalLang, tp, tpn } from '../_shared/portal-texts.ts'
import type { Lang } from '../_shared/langs.ts'

const SESSION_HOURS = 12
const PBKDF2_ITER = 120_000
const WINDOW_MIN = 15          // failures counted in this window…
const LOCK_MIN = 15            // …then the login is blocked for this long
const MAX_FAIL_IP = 5          // per address and portal
const MAX_FAIL_PORTAL = 25     // per portal, from any address
const MAX_SUGGESTIONS_HOUR = 30
const MAX_DAYS = 400
const WEAK_MARGIN = 0.06       // "weak" answer: best relevance less than this above the client's threshold
const SLUG = /^[a-z0-9](?:[a-z0-9-]{1,58}[a-z0-9])$/
const USERNAME = /^[A-Za-z0-9._@-]{3,60}$/
const DAY = /^\d{4}-\d{2}-\d{2}$/
const RESERVED = new Set(['login', 'admin', 'api', 'app', 'portal', 'sardesk', 'wisiagent', 'wisi', 'wisiverse', 'www', 'static', 'assets'])

const enc = new TextEncoder()
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u))
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
const hexOf = (u: Uint8Array) => [...u].map((x) => x.toString(16).padStart(2, '0')).join('')
const sha256 = async (t: string) => hexOf(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(t))))

async function pbkdf2(password: string, salt: Uint8Array, iterations: number) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits'])
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256))
}
async function hashPassword(password: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  return `pbkdf2$${PBKDF2_ITER}$${b64(salt)}$${b64(await pbkdf2(password, salt, PBKDF2_ITER))}`
}
function sameBytes(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false
  let d = 0
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i]
  return d === 0
}
async function verifyPassword(password: string, stored: string | null) {
  const [kind, it, salt, hash] = String(stored || '').split('$')
  if (kind !== 'pbkdf2' || !salt || !hash) {
    await pbkdf2(password, new Uint8Array(16), PBKDF2_ITER) // same time as a real check
    return false
  }
  return sameBytes(await pbkdf2(password, unb64(salt), Number(it) || PBKDF2_ITER), unb64(hash))
}
/** comparison of two usernames that takes the same time whatever they contain */
const sameText = async (a: string, b: string) => sameBytes(unhex(await sha256(a)), unhex(await sha256(b)))
const unhex = (h: string) => Uint8Array.from(h.match(/../g) || [], (x) => parseInt(x, 16))

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const PRIVACY = ['none', 'anonymized', 'full']
function cleanSettings(s: any) {
  s = s && typeof s === 'object' ? s : {}
  return {
    name: str(s.name, 80),
    logo_url: /^https:\/\/[^\s"'<>]+$/i.test(s.logo_url || '') ? String(s.logo_url).slice(0, 600) : '',
    color: /^#[0-9a-f]{6}$/i.test(s.color || '') ? s.color : '',
    welcome: str(s.welcome, 1200),
    hide_brand: s.hide_brand === true,
    // "Contatto per assistenza": free text (email or phone) shown on the login page
    support: str(s.support, 160),
    privacy: PRIVACY.includes(s.privacy) ? s.privacy : 'anonymized',
    // migration 0039: follows the assistant's look (wa_clients.brand_kit.portal) until changed by hand; look = how the
    // logo was composed from the brand kit, for the editor
    follow: s.follow === true,
    look: cleanLook(s.look),
  }
}
function cleanLook(l: any) {
  if (!l || typeof l !== 'object' || typeof l.id !== 'string') return null
  const n = (v: unknown, a: number, b: number, d: number) => (typeof v === 'number' && isFinite(v) ? Math.max(a, Math.min(b, v)) : d)
  return {
    id: l.id.slice(0, 40), shape: ['circle', 'square', 'wide'].includes(l.shape) ? l.shape : 'wide',
    zoom: n(l.zoom, 0.5, 2.5, 1), dx: n(l.dx, -0.5, 0.5, 0), dy: n(l.dy, -0.5, 0.5, 0),
    bg: typeof l.bg === 'string' && /^(auto|color|none|#[0-9a-f]{6})$/i.test(l.bg) ? l.bg : 'auto',
  }
}
/** The look while the portal follows the assistant: brand_kit.portal, kept up to date by the app on every change of the chat. */
function kitLook(client: any) {
  const k = client?.brand_kit?.portal
  if (!k || typeof k !== 'object') return null
  return {
    logo_url: /^https:\/\/[^\s"'<>]+$/i.test(k.logo_url || '') ? String(k.logo_url).slice(0, 600) : '',
    color: /^#[0-9a-f]{6}$/i.test(k.color || '') ? k.color : '',
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  let b: any
  try { b = await req.json() } catch { return err('JSON non valido') }
  const sb = admin()
  const hint: Lang = portalLang(b?.lang) // the language the page knows, until the portal is read
  try {
    switch (b.mode) {
      case 'info': return await modeInfo(sb, b)
      case 'login': return await modeLogin(sb, req, b)
      case 'logout': {
        if (typeof b.token === 'string' && b.token.length >= 32) await sb.from('wa_portal_sessions').delete().eq('token_hash', await sha256(b.token))
        return json({ ok: true })
      }
      case 'admin_get': return await adminGet(sb, req, b)
      case 'admin_save': return await adminSave(sb, req, b)
    }
    const ctx = await context(sb, req, b)
    if (ctx instanceof Response) return ctx
    switch (b.mode) {
      case 'me': return json({ portal: publicView(ctx.portal, ctx.client, ctx.lang), preview: ctx.preview, knowledge: { last_update: ctx.client.last_crawl_at || null } })
      case 'dashboard': return await modeDashboard(sb, ctx, b)
      case 'faq': return await modeFaq(sb, ctx, b)
      case 'answers': return await modeAnswers(sb, ctx, b)
      case 'conversation': return await modeConversation(sb, ctx, b)
      case 'conversations': return await modeConversations(sb, ctx, b)
      case 'reports': return await modeReports(sb, ctx)
      case 'report_pdf': return await modeReportPdf(sb, ctx, b)
      case 'suggestions': return await modeSuggestions(sb, ctx)
      case 'suggest': return await modeSuggest(sb, ctx, b)
      default: return err(tp(ctx.lang, 'op_invalid'))
    }
  } catch (e) {
    console.error('portal', b?.mode, e)
    // messages written for the reader (with a status) pass; a technical failure is told plainly to the client and in
    // full to WiSiAgent (admin modes), so the cause can be found
    if ((e as any).status) return err((e as Error).message, (e as any).status)
    if (String(b?.mode || '').startsWith('admin')) return err(`Salvataggio non riuscito: ${(e as Error).message || 'errore del server'}`, 500)
    return err(tp(hint, 'load_later'), 500)
  }
})

// ------------------------------------------------------------------ portal, session

type Ctx = { portal: any; client: any; preview: boolean; privacy: string; lang: Lang }

/** Only what the portal shows of the client: never instructions, pages, model or other settings. */
function publicView(portal: any, client: any, lang: Lang) {
  const s = cleanSettings(portal?.settings)
  const k = s.follow ? kitLook(client) : null
  return { slug: portal?.slug || null, name: s.name || client?.name || tp(lang, 'portal'), logo_url: k ? k.logo_url : s.logo_url, color: k ? k.color : s.color, welcome: s.welcome, hide_brand: s.hide_brand, privacy: s.privacy, support: s.support, lang }
}

async function clientOf(sb: any, id: string) {
  // language + org_id: the portal's language (clientLang)
  const cols = 'id,name,last_crawl_at,timezone,confidence_threshold,language,org_id'
  const { data, error } = await sb.from('wa_clients').select(`${cols},brand_kit`).eq('id', id).maybeSingle()
  if (!error) return data
  // before migration 0039 (no brand_kit): the portal keeps its own logo and colour
  const { data: d2 } = await sb.from('wa_clients').select(cols).eq('id', id).maybeSingle()
  return d2
}

async function portalBySlug(sb: any, slug: unknown, lang: Lang = 'it') {
  if (typeof slug !== 'string' || !SLUG.test(slug)) return null
  const { data, error } = await sb.from('wa_portals').select('*').eq('slug', slug).maybeSingle()
  if (error) { console.error('wa_portals', error.message); throw Object.assign(new Error(tp(lang, 'unavailable_title')), { status: 503 }) }
  return data?.enabled ? data : null
}

async function modeInfo(sb: any, b: any) {
  const hint = portalLang(b.lang)
  const portal = await portalBySlug(sb, b.slug, hint)
  if (!portal) return err(tp(hint, 'unavailable_title'), 404)
  const client = await clientOf(sb, portal.client_id)
  if (!client) return err(tp(hint, 'unavailable_title'), 404)
  const v = publicView(portal, client, await clientLang(sb, client))
  return json({ name: v.name, logo_url: v.logo_url, color: v.color, welcome: v.welcome, hide_brand: v.hide_brand, support: v.support, lang: v.lang })
}

/** Data requests: a portal session, or the WiSiAgent preview (a member with access to the client). */
async function context(sb: any, req: Request, b: any): Promise<Ctx | Response> {
  const hint = portalLang(b.lang)
  if (b.preview === true) {
    const denied = await requireClientAccess(req, b.client_id)
    if (denied) return denied
    const client = await clientOf(sb, b.client_id)
    if (!client) return err('Cliente non trovato', 404)
    const { data: saved } = await sb.from('wa_portals').select('*').eq('client_id', client.id).maybeSingle()
    // the preview can show settings not saved yet (branding, privacy)
    const portal = { ...(saved || { slug: null }), settings: cleanSettings({ ...(saved?.settings || {}), ...(b.settings && typeof b.settings === 'object' ? b.settings : {}) }) }
    return { portal, client, preview: true, privacy: portal.settings.privacy, lang: await clientLang(sb, client) }
  }
  if (typeof b.token !== 'string' || b.token.length < 32) return err(tp(hint, 'auth_required'), 401)
  const { data: s } = await sb.from('wa_portal_sessions').select('client_id,expires_at').eq('token_hash', await sha256(b.token)).maybeSingle()
  if (!s || Date.parse(s.expires_at) < Date.now()) return err(tp(hint, 'session_expired'), 401)
  const { data: portal } = await sb.from('wa_portals').select('*').eq('client_id', s.client_id).maybeSingle()
  if (!portal?.enabled) return err(tp(hint, 'unavailable_title'), 401)
  if (b.slug && b.slug !== portal.slug) return err(tp(hint, 'session_wrong'), 401)
  const client = await clientOf(sb, portal.client_id)
  if (!client) return err(tp(hint, 'unavailable_title'), 404)
  sb.from('wa_portal_sessions').update({ last_seen_at: new Date().toISOString() }).eq('token_hash', await sha256(b.token)).then(() => {}, () => {})
  return { portal, client, preview: false, privacy: cleanSettings(portal.settings).privacy, lang: await clientLang(sb, client) }
}

function clientIp(req: Request) {
  return (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || req.headers.get('x-real-ip') || 'unknown'
}

async function lockedUntil(sb: any, keys: string[]) {
  const { data } = await sb.from('wa_portal_login_attempts').select('key,locked_until').in('key', keys)
  const until = (data || []).map((r: any) => Date.parse(r.locked_until || '') || 0).filter((t: number) => t > Date.now())
  return until.length ? Math.max(...until) : 0
}
async function recordFailure(sb: any, key: string, limit: number) {
  const now = Date.now()
  const { data: row } = await sb.from('wa_portal_login_attempts').select('*').eq('key', key).maybeSingle()
  const fresh = !row || now - Date.parse(row.window_start) > WINDOW_MIN * 60_000
  const failures = fresh ? 1 : row.failures + 1
  await sb.from('wa_portal_login_attempts').upsert({
    key, failures, window_start: fresh ? new Date(now).toISOString() : row.window_start,
    locked_until: failures >= limit ? new Date(now + LOCK_MIN * 60_000).toISOString() : null,
  }, { onConflict: 'key' })
}

async function modeLogin(sb: any, req: Request, b: any) {
  const username = str(b.username, 80), password = typeof b.password === 'string' ? b.password.slice(0, 200) : ''
  const hint = portalLang(b.lang)
  const portal = await portalBySlug(sb, b.slug, hint)
  if (!portal) { await verifyPassword(password, null); return err(tp(hint, 'unavailable_title'), 404) }
  const client = await clientOf(sb, portal.client_id)
  const lang: Lang = client ? await clientLang(sb, client) : hint
  const ipKey = `ip:${portal.client_id}:${await sha256(clientIp(req))}`, portalKey = `portal:${portal.client_id}`
  // after 5 wrong attempts the page stops accepting new ones and sends the client to us (the support contact)
  const blocked = (until: number) => {
    const min = Math.max(1, Math.ceil((until - Date.now()) / 60_000))
    const support = cleanSettings(portal.settings).support
    return json({
      error: `${tpn(lang, 'login_locked', min)} ${tp(lang, support ? 'locked_support' : 'locked_owner')}`,
      locked: true, support,
    }, 429)
  }
  const until = await lockedUntil(sb, [ipKey, portalKey])
  if (until) return blocked(until)
  const userOk = !!portal.username && await sameText(username.toLowerCase(), String(portal.username).toLowerCase())
  const passOk = await verifyPassword(password, portal.password_hash)
  if (!userOk || !passOk || !portal.password_hash) {
    await recordFailure(sb, ipKey, MAX_FAIL_IP)
    await recordFailure(sb, portalKey, MAX_FAIL_PORTAL)
    const now = await lockedUntil(sb, [ipKey, portalKey])
    if (now) return blocked(now)
    return err(tp(lang, 'login_wrong'), 401)
  }
  await sb.from('wa_portal_login_attempts').delete().eq('key', ipKey)
  const token = b64(crypto.getRandomValues(new Uint8Array(32))).replace(/[+/=]/g, (c) => ({ '+': '-', '/': '_', '=': '' }[c] as string))
  const expires = new Date(Date.now() + SESSION_HOURS * 3600_000).toISOString()
  const { error } = await sb.from('wa_portal_sessions').insert({ token_hash: await sha256(token), client_id: portal.client_id, expires_at: expires })
  if (error) throw new Error(error.message)
  // expired sessions of this portal are removed now and then
  sb.from('wa_portal_sessions').delete().eq('client_id', portal.client_id).lt('expires_at', new Date().toISOString()).then(() => {}, () => {})
  return json({ token, expires_at: expires })
}

// ------------------------------------------------------------------ WiSiAgent side

async function adminGet(sb: any, req: Request, b: any) {
  const denied = await requireClientAccess(req, b.client_id)
  if (denied) return denied
  let { data: c, error: ce } = await sb.from('wa_clients').select('id,name,slug,widget,report_brand,brand_kit').eq('id', b.client_id).maybeSingle()
  if (ce) ({ data: c } = await sb.from('wa_clients').select('id,name,slug,widget,report_brand').eq('id', b.client_id).maybeSingle())
  if (!c) return err('Cliente non trovato', 404)
  const { data: p, error } = await sb.from('wa_portals').select('*').eq('client_id', c.id).maybeSingle()
  if (error) return err('Esegui la migrazione 0026_client_portal.sql per usare il portale cliente.', 503)
  const { count: sessions } = p ? await sb.from('wa_portal_sessions').select('token_hash', { count: 'exact', head: true }).eq('client_id', c.id).gt('expires_at', new Date().toISOString()) : { count: 0 }
  return json({
    // the password is shown in clear to whoever manages the client (0029); one set before 0029 must be written again
    portal: p ? { enabled: p.enabled, slug: p.slug, username: p.username || '', has_password: !!p.password_hash, password: p.password_plain || '', password_reset: !!p.password_hash && !p.password_plain, password_set_at: p.password_set_at, settings: cleanSettings(p.settings), updated_at: p.updated_at, active_sessions: sessions || 0 } : null,
    // a portal not created yet follows the assistant's look when the brand kit has one (new assistants, migration 0039)
    defaults: { slug: String(c.slug || '').toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 60), name: c.name, color: kitLook(c)?.color || c.report_brand?.color || c.widget?.color || '', follow: !!kitLook(c) },
  })
}

async function adminSave(sb: any, req: Request, b: any) {
  const denied = await requireClientAccess(req, b.client_id)
  if (denied) return denied
  const slug = str(b.slug, 60).toLowerCase()
  if (!SLUG.test(slug)) return err('Link non valido: da 3 a 60 caratteri, solo lettere minuscole, numeri e trattini (non all’inizio o alla fine).')
  if (RESERVED.has(slug)) return err('Questo nome è riservato: scegline un altro.')
  const username = str(b.username, 60)
  if (username && !USERNAME.test(username)) return err('Nome utente non valido: da 3 a 60 caratteri tra lettere, numeri e . _ @ -')
  const password = typeof b.password === 'string' ? b.password : ''
  if (password.length > 200) return err('La password può avere al massimo 200 caratteri.')
  const { data: taken } = await sb.from('wa_portals').select('client_id').eq('slug', slug).neq('client_id', b.client_id).maybeSingle()
  if (taken) return err('Questo link è già usato da un altro portale: scegline un altro.')
  const { data: cur, error: readErr } = await sb.from('wa_portals').select('*').eq('client_id', b.client_id).maybeSingle()
  if (readErr) return err('Esegui la migrazione 0026_client_portal.sql per usare il portale cliente.', 503)
  const enabled = b.enabled === true
  if (enabled && (!username || !(password || cur?.password_hash))) return err('Per attivare il portale servono nome utente e password.')
  const now = new Date().toISOString()
  const row: any = { client_id: b.client_id, enabled, slug, username: username || null, settings: cleanSettings(b.settings), updated_at: now }
  const newPassword = !!password && password !== (cur?.password_plain || '')
  if (newPassword) { row.password_hash = await hashPassword(password); row.password_plain = password; row.password_set_at = now }
  const { error } = await sb.from('wa_portals').upsert(row, { onConflict: 'client_id' })
  if (error && /password_plain/.test(error.message)) return err('Password non salvata: nel database manca la migrazione 0029_portal_password_visible.sql. Eseguila e riprova.', 503)
  if (error) return err(/duplicate|unique/i.test(error.message) ? 'Questo link è già usato da un altro portale.' : error.message)
  // a new password also lifts the block after wrong attempts: the client can enter right away
  if (newPassword) {
    await sb.from('wa_portal_login_attempts').delete().eq('key', `portal:${b.client_id}`)
    await sb.from('wa_portal_login_attempts').delete().like('key', `ip:${b.client_id}:%`)
  }
  // a new password or a different username logs out whoever is inside
  const changedUser = cur && (cur.username || '') !== (username || '')
  if (newPassword || changedUser) await sb.from('wa_portal_sessions').delete().eq('client_id', b.client_id)
  return await adminGet(sb, req, b)
}

// ------------------------------------------------------------------ data

function period(b: any, lang: Lang) {
  if (!DAY.test(b.from || '') || !DAY.test(b.to || '') || b.from > b.to) throw Object.assign(new Error(tp(lang, 'period_invalid')), { status: 400 })
  if ((Date.parse(b.to) - Date.parse(b.from)) / 86_400_000 > MAX_DAYS) throw Object.assign(new Error(tp(lang, 'period_long', { n: MAX_DAYS })), { status: 400 })
  return { from: b.from as string, to: b.to as string }
}
const NOFEATURES = { inbox: false, leads: false } // escalations and leads are not part of the portal

async function users(sb: any, clientId: string, from: string, to: string) {
  try {
    const rows = await realConversations(sb, clientId, `${from}T00:00:00Z`, `${to}T23:59:59.999Z`, ['id,visitor_id'])
    return new Set(rows.map((r: any) => r.visitor_id || r.id)).size
  } catch { return null }
}
function figures(s: any, u: number | null) {
  return {
    conversations: s.conversations, questions: s.user_messages, users: u, messages: s.messages,
    thumbs_up: s.thumbs_up, thumbs_down: s.thumbs_down, unanswered: s.no_answer, answered_rate: s.answered_rate,
    avg_messages: s.avg_messages, by_channel: s.by_channel,
  }
}

async function modeDashboard(sb: any, ctx: Ctx, b: any) {
  const { from, to } = period(b, ctx.lang)
  const p = previousPeriod('custom', from, to)
  const [cur, prev, u, pu] = await Promise.all([
    periodData(sb, ctx.client.id, from, to), periodData(sb, ctx.client.id, p.start, p.end),
    users(sb, ctx.client.id, from, to), users(sb, ctx.client.id, p.start, p.end),
  ])
  const s = aggregate(cur.convs, cur.msgs, NOFEATURES, from, to)
  const ps = aggregate(prev.convs, prev.msgs, NOFEATURES, p.start, p.end)
  return json({
    period: { from, to }, previous_period: { from: p.start, to: p.end },
    stats: { ...figures(s, u), timeline: s.timeline }, previous: figures(ps, pu),
    knowledge: { last_update: ctx.client.last_crawl_at || null },
  })
}

async function modeFaq(sb: any, ctx: Ctx, b: any) {
  const { from, to } = period(b, ctx.lang)
  const r: any = await cachedFaq(sb, ctx.client.id, from, to, ctx.preview ? 'portal-preview' : 'portal', ctx.lang)
  const groups = (r.groups || []).slice(0, 20).map((g: any) => ({ id: g.id, title: g.title, category: g.category, count: g.count, pct: g.pct, flags: g.flags, trend: g.trend, examples: (g.examples || []).slice(0, 1) }))
  return json({ groups, categories: r.categories || [], low: !!r.low, conversations: r.conversations ?? null, total_questions: r.total_questions ?? null, considered: r.considered ?? null })
}

/** masks of a conversation: personal data written by the visitor + the names the conversation carries */
function masksFor(conv: any, msgs: any[]) {
  return detectPersonal(msgs.filter((m) => m.role === 'user').map((m) => String(m.content || '')), {
    names: [conv?.visitor_label, conv?.lead_name], emails: [conv?.lead_email], phones: [conv?.lead_phone],
  })
}
const shown = (privacy: string, text: string, masks: any[]) => (privacy === 'full' ? String(text || '') : applyReplacements(String(text || ''), masks))

async function convMeta(sb: any, ids: string[]) {
  const out: Record<string, any> = {}
  for (let i = 0; i < ids.length; i += 150) {
    const { data } = await sb.from('wa_conversations').select('id,channel,created_at,visitor_label,lead_name,lead_email,lead_phone').in('id', ids.slice(i, i + 150))
    for (const c of data || []) out[c.id] = c
  }
  return out
}
async function convMessages(sb: any, ids: string[]) {
  const out: Record<string, any[]> = {}
  for (let i = 0; i < ids.length; i += 60) {
    let r = await sb.from('wa_messages').select('id,conversation_id,role,content,created_at,feedback,input_type').in('conversation_id', ids.slice(i, i + 60)).order('created_at').limit(5000)
    if (r.error) r = await sb.from('wa_messages').select('id,conversation_id,role,content,created_at,feedback').in('conversation_id', ids.slice(i, i + 60)).order('created_at').limit(5000)
    for (const m of r.data || []) (out[m.conversation_id] ||= []).push(m)
  }
  return out
}

/** real conversation ids of the client created in the period (tests never) */
async function periodConversationIds(sb: any, clientId: string, from: string, to: string) {
  const rows = await realConversations(sb, clientId, `${from}T00:00:00Z`, `${to}T23:59:59.999Z`, ['id'])
  return rows.map((r: any) => r.id)
}

/**
 * Lists of answers: up / down (visitors' 👍 / 👎), unanswered (no content found), weak (content found, but only just
 * above the client's relevance threshold). Each item = the question and the answer, shown according to the privacy.
 */
async function modeAnswers(sb: any, ctx: Ctx, b: any) {
  const { from, to } = period(b, ctx.lang)
  const kind = ['up', 'down', 'unanswered', 'weak'].includes(b.kind) ? b.kind : 'down'
  const ids = await periodConversationIds(sb, ctx.client.id, from, to)
  if (!ids.length) return json({ kind, items: [], total: 0 })
  // candidate messages of the period's conversations
  const picks: { conv: string; id: string; role: string }[] = []
  for (let i = 0; i < ids.length && picks.length < 2000; i += 150) {
    const chunk = ids.slice(i, i + 150)
    if (kind === 'up' || kind === 'down') {
      const { data } = await sb.from('wa_messages').select('id,conversation_id').in('conversation_id', chunk).eq('role', 'assistant').eq('feedback', kind === 'up' ? 1 : -1).limit(2000)
      for (const m of data || []) picks.push({ conv: m.conversation_id, id: m.id, role: 'assistant' })
    } else if (kind === 'unanswered') {
      const { data } = await sb.from('wa_messages').select('id,conversation_id').in('conversation_id', chunk).eq('role', 'user').eq('no_answer', true).limit(2000)
      for (const m of data || []) picks.push({ conv: m.conversation_id, id: m.id, role: 'user' })
    } else {
      const { data, error } = await sb.from('wa_messages').select('id,conversation_id,best:retrieval->best_similarity,thr:retrieval->threshold,conf:retrieval->confident').in('conversation_id', chunk).eq('role', 'assistant').not('retrieval', 'is', null).limit(5000)
      if (error) break // migration 0009 not run: no relevance data
      for (const m of data || []) {
        const best = Number(m.best), thr = Number(m.thr ?? ctx.client.confidence_threshold ?? 0.35)
        if (m.conf === true && Number.isFinite(best) && best < thr + WEAK_MARGIN) picks.push({ conv: m.conversation_id, id: m.id, role: 'assistant' })
      }
    }
  }
  // "Da migliorare": greetings, thanks and off-topic questions are never listed (same rule as the frequent questions)
  const filtered = kind === 'unanswered' || kind === 'weak'
  let excluded = new Set<string>()
  if (filtered) {
    try { excluded = new Set(((await cachedFaq(sb, ctx.client.id, from, to, ctx.preview ? 'portal-preview' : 'portal', ctx.lang)) as any).excluded_ids || []) } catch (e) { console.warn('portal answers: faq exclusions', (e as Error).message) }
  }
  let total = picks.length
  const convIds = [...new Set(picks.map((p) => p.conv))]
  const meta = await convMeta(sb, convIds.slice(0, 400))
  const msgs = await convMessages(sb, Object.keys(meta).slice(0, 120))
  const items: any[] = []
  for (const p of picks) {
    const list = msgs[p.conv]
    if (!list) continue
    const i = list.findIndex((m) => m.id === p.id)
    if (i < 0) continue
    const q = p.role === 'user' ? list[i] : [...list.slice(0, i)].reverse().find((m) => m.role === 'user')
    const a = p.role === 'assistant' ? list[i] : list.slice(i + 1).find((m) => m.role === 'assistant')
    if (filtered && (!q || isSmallTalk(q.content) || excluded.has(q.id))) { total--; continue }
    const masks = ctx.privacy === 'full' ? [] : masksFor(meta[p.conv], list)
    items.push({
      message_id: a?.id || q?.id, conversation_id: ctx.privacy === 'none' ? null : p.conv,
      created_at: (a || q)?.created_at, channel: meta[p.conv]?.channel || null, feedback: a?.feedback ?? null,
      question: q ? shown(ctx.privacy, q.content, masks).slice(0, 1500) : '',
      answer: a ? shown(ctx.privacy, a.content, masks).slice(0, 4000) : '',
    })
  }
  items.sort((x, y) => (x.created_at < y.created_at ? 1 : -1))
  return json({ kind, items: items.slice(0, 100), total })
}

/**
 * "Conversazioni": every real conversation of the period (tests never), newest first, a page at a time.
 * Filters: all, up / down (a visitor's 👍 / 👎 on an answer), unanswered (a question without content found),
 * suggested (the client sent a suggestion on it). Search: words in the text as the privacy shows it (masked text
 * with "anonimizzate": a hidden name or email never makes a conversation match); none with "nascoste".
 * Each item: date, channel, messages, thumbs; the first question only when the privacy shows texts.
 */
const CONV_PAGE = 30
const SEARCH_MAX = 400 // conversations whose raw text matches, checked against the text the client sees

async function modeConversations(sb: any, ctx: Ctx, b: any) {
  const { from, to } = period(b, ctx.lang)
  const filter = ['all', 'up', 'down', 'unanswered', 'suggested'].includes(b.filter) ? b.filter : 'all'
  const offset = Math.max(0, Math.min(100_000, Number(b.offset) || 0))
  const q = ctx.privacy === 'none' ? '' : str(b.q, 80)
  const start = `${from}T00:00:00Z`, end = `${to}T23:59:59.999Z`
  const convs = await realConversations(sb, ctx.client.id, start, end, ['id,created_at,channel', 'id,created_at'])
  convs.sort((x: any, y: any) => (x.created_at < y.created_at ? 1 : -1))
  const real = new Set(convs.map((c: any) => c.id))

  // conversations of the period with a message of a kind (one request, joined on the conversation; tests dropped)
  const withMessages = async (where: (x: any) => any) => {
    const out = new Set<string>()
    for (let a = 0; a < 20_000; a += 1000) {
      const { data, error } = await where(sb.from('wa_messages').select('conversation_id, conversation:wa_conversations!inner(client_id, created_at)')
        .eq('conversation.client_id', ctx.client.id).gte('conversation.created_at', start).lte('conversation.created_at', end)).range(a, a + 999)
      if (error) { console.warn('portal conversations', error.message); break }
      for (const m of data || []) if (real.has(m.conversation_id)) out.add(m.conversation_id)
      if (!data || data.length < 1000) break
    }
    return out
  }
  const [up, down, unanswered, suggested] = await Promise.all([
    withMessages((x) => x.eq('role', 'assistant').eq('feedback', 1)),
    withMessages((x) => x.eq('role', 'assistant').eq('feedback', -1)),
    withMessages((x) => x.eq('role', 'user').eq('no_answer', true)),
    sb.from('wa_portal_suggestions').select('conversation_id').eq('client_id', ctx.client.id).not('conversation_id', 'is', null).limit(5000)
      .then(({ data }: any) => new Set<string>((data || []).map((r: any) => r.conversation_id).filter((id: string) => real.has(id)))),
  ])
  const sets: Record<string, Set<string>> = { up, down, unanswered, suggested }
  let list = filter === 'all' ? convs : convs.filter((c: any) => sets[filter].has(c.id))

  let searchCapped = false
  if (q.length >= 2) {
    const pat = `%${q.replace(/%/g, '_')}%` // a typed % is not "anything": it matches one character, like _
    const hit = await withMessages((x) => x.in('role', ['user', 'assistant']).ilike('content', pat))
    let cand = list.filter((c: any) => hit.has(c.id))
    if (cand.length > SEARCH_MAX) { cand = cand.slice(0, SEARCH_MAX); searchCapped = true }
    if (ctx.privacy !== 'full' && cand.length) {
      // the match must be in the text the client sees: masked names, emails, phones do not count
      const ids = cand.map((c: any) => c.id)
      const [meta, msgs] = await Promise.all([convMeta(sb, ids), convMessages(sb, ids)])
      const needle = q.toLocaleLowerCase(ctx.lang)
      cand = cand.filter((c: any) => {
        const ms = msgs[c.id] || []
        const masks = masksFor(meta[c.id], ms)
        return ms.some((m) => (m.role === 'user' || m.role === 'assistant') && shown(ctx.privacy, m.content, masks).toLocaleLowerCase(ctx.lang).includes(needle))
      })
    }
    list = cand
  }

  const page = list.slice(offset, offset + CONV_PAGE)
  const ids = page.map((c: any) => c.id)
  const [meta, msgs] = ids.length ? await Promise.all([convMeta(sb, ids), convMessages(sb, ids)]) : [{}, {}] as any
  const items = page.map((c: any) => {
    const ms: any[] = (msgs[c.id] || []).filter((m: any) => m.role !== 'system')
    const first = ms.find((m) => m.role === 'user')
    const masks = ctx.privacy === 'full' || ctx.privacy === 'none' ? [] : masksFor(meta[c.id], ms)
    return {
      id: ctx.privacy === 'none' ? null : c.id, // "nascoste": the conversation does not open
      created_at: c.created_at, channel: c.channel || meta[c.id]?.channel || null,
      messages: ms.length,
      up: ms.filter((m) => m.role === 'assistant' && m.feedback === 1).length,
      down: ms.filter((m) => m.role === 'assistant' && m.feedback === -1).length,
      unanswered: unanswered.has(c.id), suggested: suggested.has(c.id),
      preview: ctx.privacy === 'none' || !first ? '' : shown(ctx.privacy, first.content, masks).replace(/\s+/g, ' ').trim().slice(0, 220),
    }
  })
  return json({
    items, total: list.length, next_offset: offset + CONV_PAGE < list.length ? offset + CONV_PAGE : null,
    counts: { all: convs.length, up: up.size, down: down.size, unanswered: unanswered.size, suggested: suggested.size },
    search: q, search_capped: searchCapped, texts: ctx.privacy !== 'none',
  })
}

async function modeConversation(sb: any, ctx: Ctx, b: any) {
  if (ctx.privacy === 'none') return err(tp(ctx.lang, 'conv_hidden'), 403)
  if (typeof b.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(b.id)) return err(tp(ctx.lang, 'conv_invalid'))
  let r = await sb.from('wa_conversations').select('id,client_id,channel,created_at,is_test,visitor_label,lead_name,lead_email,lead_phone').eq('id', b.id).maybeSingle()
  if (r.error) r = await sb.from('wa_conversations').select('id,client_id,channel,created_at,visitor_label,lead_name,lead_email,lead_phone').eq('id', b.id).maybeSingle()
  const conv = r.data
  if (!conv || conv.client_id !== ctx.client.id || conv.is_test) return err(tp(ctx.lang, 'conv_not_found'), 404)
  const list = (await convMessages(sb, [conv.id]))[conv.id] || []
  const masks = ctx.privacy === 'full' ? [] : masksFor(conv, list)
  return json({
    conversation: { id: conv.id, channel: conv.channel, created_at: conv.created_at },
    messages: list.map((m) => ({ id: m.id, role: m.role, content: shown(ctx.privacy, m.content, masks), created_at: m.created_at, feedback: m.feedback ?? null, input_type: m.input_type || null })),
  })
}

async function modeReports(sb: any, ctx: Ctx) {
  // rlang: the language the report was written in (older reports: Italian); its period label is shown only when it is
  // the portal's, otherwise the page writes the dates in its own language
  const { data, error } = await sb.from('wa_portal_reports').select('published_at, report:wa_reports(id,kind,period_start,period_end,subject,stats,content->period,rlang:content->>lang)').eq('client_id', ctx.client.id).order('published_at', { ascending: false }).limit(100)
  if (error) throw new Error(error.message)
  return json({
    reports: (data || []).filter((r: any) => r.report).map((r: any) => ({
      id: r.report.id, published_at: r.published_at, kind: r.report.kind, period_start: r.report.period_start, period_end: r.report.period_end,
      label: (r.report.rlang || 'it') === ctx.lang ? r.report.period?.label || null : null, title: r.report.subject || null,
      stats: r.report.stats ? { conversations: r.report.stats.conversations ?? null, user_messages: r.report.stats.user_messages ?? null, answered_rate: r.report.stats.answered_rate ?? null } : null,
    })),
  })
}

async function modeReportPdf(sb: any, ctx: Ctx, b: any) {
  if (typeof b.report_id !== 'string' || !/^[0-9a-f-]{36}$/i.test(b.report_id)) return err(tp(ctx.lang, 'report_invalid'))
  const { data: pub } = await sb.from('wa_portal_reports').select('report_id').eq('report_id', b.report_id).eq('client_id', ctx.client.id).maybeSingle()
  if (!pub) return err(tp(ctx.lang, 'report_unavailable'), 404)
  // the same PDF as in WiSiAgent (report-pdf function, called by the system)
  const r = await fetch(`${SUPABASE_URL}/functions/v1/report-pdf`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', apikey: ANON_KEY, Authorization: `Bearer ${SERVICE_KEY}` },
    body: JSON.stringify({ report_id: b.report_id }),
  })
  if (!r.ok) return err(tp(ctx.lang, 'pdf_unavailable'), 502)
  return new Response(r.body, {
    headers: {
      ...CORS, 'Content-Type': 'application/pdf', 'Cache-Control': 'no-store',
      'Content-Disposition': r.headers.get('content-disposition') || 'attachment; filename="report.pdf"', 'Access-Control-Expose-Headers': 'Content-Disposition',
    },
  })
}

async function modeSuggestions(sb: any, ctx: Ctx) {
  const { data, error } = await sb.from('wa_portal_suggestions').select('id,created_at,question,answer,suggestion,status,resolved_at').eq('client_id', ctx.client.id).order('created_at', { ascending: false }).limit(200)
  if (error) throw new Error(error.message)
  return json({ suggestions: data || [] })
}

async function modeSuggest(sb: any, ctx: Ctx, b: any) {
  if (ctx.preview) return err(tp(ctx.lang, 'suggest_preview'), 403)
  const text = str(b.text, 2000)
  if (text.length < 3) return err(tp(ctx.lang, 'suggest_short'))
  if (typeof b.message_id !== 'string' || !/^[0-9a-f-]{36}$/i.test(b.message_id)) return err(tp(ctx.lang, 'answer_invalid'))
  const since = new Date(Date.now() - 3600_000).toISOString()
  const { count } = await sb.from('wa_portal_suggestions').select('id', { count: 'exact', head: true }).eq('client_id', ctx.client.id).gte('created_at', since)
  if ((count || 0) >= MAX_SUGGESTIONS_HOUR) return err(tp(ctx.lang, 'suggest_many'), 429)
  const { data: msg } = await sb.from('wa_messages').select('id,conversation_id,role').eq('id', b.message_id).maybeSingle()
  if (!msg) return err(tp(ctx.lang, 'answer_not_found'), 404)
  let r = await sb.from('wa_conversations').select('id,client_id,is_test,visitor_label,lead_name,lead_email,lead_phone').eq('id', msg.conversation_id).maybeSingle()
  if (r.error) r = await sb.from('wa_conversations').select('id,client_id,visitor_label,lead_name,lead_email,lead_phone').eq('id', msg.conversation_id).maybeSingle()
  const conv = r.data
  if (!conv || conv.client_id !== ctx.client.id || conv.is_test) return err(tp(ctx.lang, 'answer_not_found'), 404)
  // question and answer as the client saw them (privacy of the portal), taken from the database, never from the browser
  const list = (await convMessages(sb, [conv.id]))[conv.id] || []
  const i = list.findIndex((m) => m.id === msg.id)
  const q = msg.role === 'user' ? list[i] : [...list.slice(0, Math.max(0, i))].reverse().find((m) => m.role === 'user')
  const a = msg.role === 'assistant' ? list[i] : list.slice(i + 1).find((m) => m.role === 'assistant')
  const masks = ctx.privacy === 'full' ? [] : masksFor(conv, list)
  const row = {
    client_id: ctx.client.id, message_id: msg.id, conversation_id: conv.id, suggestion: text,
    question: q ? shown(ctx.privacy, q.content, masks).slice(0, 2000) : null,
    answer: a ? shown(ctx.privacy, a.content, masks).slice(0, 6000) : null,
  }
  const { data, error } = await sb.from('wa_portal_suggestions').insert(row).select('id,created_at,question,answer,suggestion,status,resolved_at').single()
  if (error) throw new Error(error.message)
  return json({ suggestion: data })
}
