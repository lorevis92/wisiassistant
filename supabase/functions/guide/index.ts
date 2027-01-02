// deno-lint-ignore-file no-explicit-any
import { admin, json, err, CORS, requireClientAccess, SUPABASE_URL } from '../_shared/common.ts'
import { serviceAccount } from '../_shared/actions/gcal.ts'

/**
 * Integrazioni: the guides and the "Verifica collegamento" checks that need the server.
 * Public (no account: the link "Manda la guida al cliente", migration 0037, identified by its token):
 *  - public   { token }                         → which guide, the assistant's name, the values to copy
 *  - handoff  { token, data }                   → the client sends back what the guide asked (calendar ID, bot token…)
 *  - check    { token, kind: 'sito', url? }     → is the code on the site? (only the assistant's own domains)
 * Members with access to the client:
 *  - values   { client_id }                     → values to copy that live on the server (calendar address, Meta token)
 *  - check    { client_id, kind, url? }         → sito | telegram | whatsapp
 *  - telegram_connect { client_id }             → registers the webhook with Telegram (what the README's curl did)
 * Answers carry codes, never texts: the app writes what each one means (src/lib/integrations).
 * verify_jwt = false: the public modes have no session; the member modes check access themselves.
 * Deploy: supabase functions deploy guide --no-verify-jwt
 */

const SHARE = new Set(['sito', 'telegram', 'whatsapp', 'google-calendar', 'webhook', 'api', 'shopify'])
const HANDOFF: Record<string, Record<string, RegExp>> = {
  'google-calendar': { calendar_id: /^[^\s<>"']{3,300}$/ },
  telegram: { bot_token: /^\d{4,15}:[A-Za-z0-9_-]{20,80}$/ },
  whatsapp: { phone_id: /^\d{5,40}$/, token: /^[A-Za-z0-9_\-.|]{20,1000}$/ },
  sito: {},
  webhook: { webhook_url: /^https:\/\/[^\s<>"']{4,500}$/ },
  // the shop's address and the app's Client ID only: the Client secret is typed in the app, never sent through here
  shopify: { shop_domain: /^[A-Za-z0-9][A-Za-z0-9.-]{0,80}(\.myshopify\.com)?$/, app_client_id: /^[A-Za-z0-9_-]{8,200}$/ },
  api: { api_url: /^https:\/\/[^\s<>"']{4,500}$/, docs_url: /^https?:\/\/[^\s<>"']{4,500}$/ },
}
const verifyToken = () => Deno.env.get('META_VERIFY_TOKEN') || 'wisi-assistant'
const webhookUrl = (name: string, slug: string) => `${SUPABASE_URL}/functions/v1/${name}?client=${encodeURIComponent(slug)}`

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  let b: any
  try { b = await req.json() } catch { return err('JSON non valido') }
  const sb = admin()
  try {
    // ---- public: the link's token is the only key
    if (b?.token !== undefined) {
      const link = await linkOf(sb, b.token)
      if (!link) return json({ error: 'not_found' }, 404)
      const { data: client } = await sb.from('wa_clients').select('id, name, slug, domain, allowed_domains, widget').eq('id', link.client_id).maybeSingle()
      if (!client) return json({ error: 'not_found' }, 404)
      switch (b.mode) {
        case 'public': {
          if (!link.opened_at) await sb.from('wa_guide_links').update({ opened_at: new Date().toISOString() }).eq('id', link.id)
          return json({
            kind: link.kind,
            client: { name: client.name, slug: client.slug, domain: client.domain || '', title: client.widget?.title || client.name, color: client.widget?.color || null },
            values: valuesFor(link.kind, client),
            handoff_at: link.handoff_at,
          })
        }
        case 'handoff': {
          const rules = HANDOFF[link.kind] || {}
          const d = b.data && typeof b.data === 'object' ? b.data : {}
          const out: Record<string, unknown> = {}
          for (const [k, re] of Object.entries(rules)) {
            const v = String(d[k] ?? '').trim()
            if (!v) continue
            if (!re.test(v)) return json({ error: 'invalid', field: k }, 400)
            out[k] = v
          }
          const note = String(d.note ?? '').trim().slice(0, 1000)
          if (note) out.note = note
          if (d.done === true) out.done = true
          if (!Object.keys(out).length) return json({ error: 'empty' }, 400)
          const at = new Date().toISOString()
          const { error } = await sb.from('wa_guide_links').update({ handoff: { ...out, at }, handoff_at: at }).eq('id', link.id)
          if (error) throw error
          return json({ ok: true })
        }
        case 'check':
          if (link.kind !== 'sito') return err('Verifica non disponibile da qui', 403)
          return json(await checkSite(client, b.url))
        default: return err('Modalità sconosciuta')
      }
    }

    // ---- members
    const denied = await requireClientAccess(req, b?.client_id)
    if (denied) return denied
    const { data: client } = await sb.from('wa_clients').select('*').eq('id', b.client_id).single()
    if (!client) return err('Cliente non trovato', 404)
    switch (b.mode) {
      case 'values':
        return json({ service_account: serviceAccount()?.client_email || null, verify_token: verifyToken(), telegram_webhook: webhookUrl('telegram-webhook', client.slug), whatsapp_webhook: webhookUrl('whatsapp-webhook', client.slug) })
      case 'check':
        if (b.kind === 'sito') return json(await checkSite(client, b.url))
        if (b.kind === 'telegram') return json(await checkTelegram(client))
        if (b.kind === 'whatsapp') return json(await checkWhatsapp(client))
        return err('Verifica non disponibile per questa integrazione')
      case 'telegram_connect': {
        const token = String(client.telegram_bot_token || '').trim()
        if (!token) return json({ ok: false, code: 'no_token' })
        const p = new URLSearchParams({ url: webhookUrl('telegram-webhook', client.slug) })
        const secret = Deno.env.get('TELEGRAM_WEBHOOK_SECRET')
        if (secret) p.set('secret_token', secret)
        const r = await tg(token, `setWebhook?${p}`)
        if (!r) return json({ ok: false, code: 'unavailable' })
        if (!r.ok) return json({ ok: false, code: r.error_code === 401 || r.error_code === 404 ? 'bad_token' : 'refused', detail: r.description })
        return json({ ok: true })
      }
      default: return err('Modalità sconosciuta')
    }
  } catch (e) {
    console.error('[guide]', (e as Error).message)
    return err('Non sono riuscito a completare la richiesta: riprova tra poco', 500)
  }
})

async function linkOf(sb: any, token: unknown) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null
  const { data } = await sb.from('wa_guide_links').select('*').eq('token', token).is('revoked_at', null).maybeSingle()
  return data && SHARE.has(data.kind) ? data : null
}

/** What a guide shows to copy that only the server knows. The site code is built by the page from the slug. */
function valuesFor(kind: string, client: any) {
  if (kind === 'google-calendar') return { service_account: serviceAccount()?.client_email || null }
  if (kind === 'whatsapp') return { verify_token: verifyToken(), whatsapp_webhook: webhookUrl('whatsapp-webhook', client.slug) }
  return {}
}

// ------------------------------------------------------------------ site

const hostOf = (u: string) => {
  try { return new URL(/^https?:\/\//i.test(u) ? u : `https://${u}`).hostname.toLowerCase().replace(/^www\./, '') } catch { return '' }
}
const privateHost = (h: string) => h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') ||
  /^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || h.includes(':') || h === '[::1]'

/**
 * Is the widget code on the site? Reads the page (only on the assistant's own site or its authorised domains, never an
 * address of someone else's) and looks for the script with this assistant's slug.
 */
async function checkSite(client: any, raw?: unknown) {
  const own = [client.domain, ...(Array.isArray(client.allowed_domains) ? client.allowed_domains : [])].map((d: string) => hostOf(String(d || ''))).filter(Boolean)
  const input = String(raw || client.domain || '').trim()
  if (!input) return { ok: false, code: 'no_site' }
  let url: URL
  try { url = new URL(/^https?:\/\//i.test(input) ? input : `https://${input}`) } catch { return { ok: false, code: 'bad_url' } }
  const host = url.hostname.toLowerCase().replace(/^www\./, '')
  if (!/^https?:$/.test(url.protocol) || privateHost(host)) return { ok: false, code: 'bad_url' }
  if (!own.some((h) => host === h || host.endsWith(`.${h}`))) return { ok: false, code: 'not_own', info: { domains: own } }
  let html = ''
  try {
    const r = await fetch(url.toString(), { redirect: 'follow', signal: AbortSignal.timeout(12000), headers: { 'User-Agent': 'Mozilla/5.0 (compatible; WiSiAgentCheck/1.0)', Accept: 'text/html' } })
    if (!r.ok) return { ok: false, code: 'unreachable', detail: `HTTP ${r.status}`, info: { url: url.toString() } }
    html = (await r.text()).slice(0, 3_000_000)
  } catch (e) {
    return { ok: false, code: 'unreachable', detail: (e as Error).message, info: { url: url.toString() } }
  }
  const slug = String(client.slug)
  const esc = slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (new RegExp(`data-client\\s*=\\s*["']?${esc}["'\\s>]`).test(html)) return { ok: true, info: { url: url.toString() } }
  if (/\/widget\.js/.test(html) && /data-client/.test(html)) return { ok: false, code: 'other_slug', info: { url: url.toString() } }
  return { ok: false, code: 'not_found', info: { url: url.toString() } }
}

// ------------------------------------------------------------------ Telegram

async function tg(token: string, method: string) {
  try {
    const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, { signal: AbortSignal.timeout(10000) })
    return await r.json()
  } catch { return null }
}

async function checkTelegram(client: any) {
  const token = String(client.telegram_bot_token || '').trim()
  if (!token) return { ok: false, code: 'no_token' }
  const me = await tg(token, 'getMe')
  if (!me) return { ok: false, code: 'unavailable' }
  if (!me.ok) return { ok: false, code: 'bad_token' }
  const bot = { username: me.result?.username, name: me.result?.first_name }
  const info = await tg(token, 'getWebhookInfo')
  if (!info?.ok) return { ok: false, code: 'unavailable', info: { bot } }
  const expected = webhookUrl('telegram-webhook', client.slug)
  if (info.result?.url !== expected) return { ok: false, code: info.result?.url ? 'other_webhook' : 'no_webhook', info: { bot } }
  if (!(client.channels || []).includes('telegram')) return { ok: false, code: 'off', info: { bot } }
  const lastError = info.result?.last_error_date && Date.now() / 1000 - info.result.last_error_date < 86400 ? info.result.last_error_message : null
  if (lastError) return { ok: false, code: 'errors', detail: lastError, info: { bot } }
  return { ok: true, info: { bot } }
}

// ------------------------------------------------------------------ WhatsApp

async function checkWhatsapp(client: any) {
  const id = String(client.whatsapp_phone_id || '').trim()
  const token = String(client.whatsapp_token || '').trim()
  if (!id || !token) return { ok: false, code: 'missing' }
  let j: any
  try {
    const r = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(id)}?fields=display_phone_number,verified_name`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000) })
    j = await r.json()
  } catch { return { ok: false, code: 'unavailable' } }
  if (j?.error) {
    const c = j.error.code
    return { ok: false, code: c === 190 ? 'bad_token' : c === 100 || c === 803 ? 'bad_id' : c === 10 || c === 200 ? 'no_permission' : 'refused', detail: j.error.message }
  }
  const phone = { number: j.display_phone_number, name: j.verified_name }
  if (!(client.channels || []).includes('whatsapp')) return { ok: false, code: 'off', info: { phone } }
  return { ok: true, info: { phone } }
}
