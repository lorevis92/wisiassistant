// deno-lint-ignore-file no-explicit-any
import { netDetail, safeFetch, showUrl } from '../net.ts'
import { readSecret, saveSecret, secretsConfigured } from './secrets.ts'

/**
 * WEBHOOK: tells other programs (Zapier, Make, n8n, the owner's own server) when something happens.
 *
 * Configuration: one wa_actions row per assistant with kind 'webhook' (migration 0036, written by the app with RLS):
 *   config.endpoints = [{ id, name?, url, events: [type…], enabled }]
 * Each endpoint has its signing key in wa_action_secrets as `sign_<id>` (encrypted, shown to the owner once, when
 * created or regenerated). The row is not in ACTIONS: webhooks give the assistant no tools and change no prompt.
 *
 * Delivery (wa_webhook_deliveries, migration 0038): every event is one row per endpoint. The first attempt starts at
 * once in the background (EdgeRuntime.waitUntil): the chat never waits for it, and a slow or broken address only fills
 * the history. A failure is tried again after 1, 5, 30 minutes, 2 and 6 hours (job wa_webhook_retries, every minute,
 * mode webhook_retry of the `actions` function); then it stays "Non consegnato", with "Invia di nuovo" in the app.
 * Prova conversations record the event as "Simulato" and send nothing.
 *
 * The message: POST, JSON, signed as Standard Webhooks (standardwebhooks.com) does it:
 *   webhook-id: evt_…   webhook-timestamp: seconds   webhook-signature: v1,<base64 HMAC-SHA256(key, id.timestamp.body)>
 * The key is "whsec_<base64>"; the HMAC uses the bytes after "whsec_".
 */

export const EVENTS: { type: string; label: string; hint: string }[] = [
  { type: 'contact.created', label: 'Nuovo contatto', hint: 'Un cliente lascia nome e recapito (modulo della chat o richiesta all’assistente).' },
  { type: 'booking.created', label: 'Prenotazione creata', hint: 'Un cliente conferma un appuntamento.' },
  { type: 'booking.rescheduled', label: 'Prenotazione spostata', hint: 'Un appuntamento cambia orario.' },
  { type: 'booking.cancelled', label: 'Prenotazione cancellata', hint: 'Il cliente o tu cancellate un appuntamento.' },
  { type: 'conversation.started', label: 'Conversazione iniziata', hint: 'Qualcuno scrive per la prima volta.' },
  { type: 'question.unanswered', label: 'Domanda senza risposta', hint: 'L’assistente non trova la risposta nelle sue conoscenze.' },
  { type: 'handoff.requested', label: 'Richiesta di parlare con una persona', hint: 'Il cliente chiede un operatore, o la conversazione passa a te.' },
]
const TYPES = new Set(EVENTS.map((e) => e.type))

const RETRY_MIN = [1, 5, 30, 120, 360] // minutes after attempts 1…5; after the 6th attempt: failed
const HOURLY_LIMIT = 1000 // deliveries per assistant per hour (above it events are recorded and not sent)
const TIMEOUT_MS = 8000

// ------------------------------------------------------------------ configuration (cached per isolate)
type Endpoint = { id: string; name?: string; url: string; events: string[]; enabled: boolean }
const cache = new Map<string, { at: number; row: any }>()
async function webhookRow(sb: any, clientId: string) {
  const hit = cache.get(clientId)
  if (hit && Date.now() - hit.at < 30_000) return hit.row
  let row: any = null
  try {
    const { data } = await sb.from('wa_actions').select('id,enabled,config').eq('client_id', clientId).eq('kind', 'webhook').maybeSingle()
    row = data || null
  } catch { /* table missing */ }
  cache.set(clientId, { at: Date.now(), row })
  if (cache.size > 500) cache.delete(cache.keys().next().value!)
  return row
}
export const endpointsOf = (row: any): Endpoint[] =>
  (Array.isArray(row?.config?.endpoints) ? row.config.endpoints : []).filter((e: any) => e && typeof e.id === 'string' && /^[a-z0-9]{4,20}$/.test(e.id) && typeof e.url === 'string')

// ------------------------------------------------------------------ the message
const evtId = () => `evt_${crypto.randomUUID().replace(/-/g, '')}`
const enc = new TextEncoder()
const b64 = (u: Uint8Array) => { let s = ''; for (const x of u) s += String.fromCharCode(x); return btoa(s) }

export function newSigningKey() { return `whsec_${b64(crypto.getRandomValues(new Uint8Array(24)))}` }
async function sign(key: string, id: string, ts: number, body: string) {
  const raw = Uint8Array.from(atob(key.replace(/^whsec_/, '')), (c) => c.charCodeAt(0))
  const k = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return `v1,${b64(new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(`${id}.${ts}.${body}`))))}`
}

export function payloadOf(type: string, client: any, data: any, opts: { test?: boolean; id?: string; at?: string } = {}) {
  return { id: opts.id || evtId(), type, created_at: opts.at || new Date().toISOString(), test: !!opts.test, assistant: { id: client.id, name: client.name }, data }
}

/** Example data of every event: "Esempio dei dati inviati" in the app and the test event. */
export function sampleData(type: string) {
  const conv = { conversation_id: '7d1c2a4e-1111-4c3b-9a55-0b0f3c2d9e10', channel: 'web' }
  const when = new Date(Date.now() + 86_400_000); when.setUTCHours(9, 0, 0, 0)
  const end = new Date(when.getTime() + 45 * 60_000)
  const booking = { code: 'AB12CD', service: 'Taglio e piega', start: when.toISOString(), end: end.toISOString(), timezone: 'Europe/Rome', customer_name: 'Maria Rossi', customer_contact: 'maria.rossi@example.com', notes: null, ...conv }
  switch (type) {
    case 'contact.created': return { name: 'Maria Rossi', email: 'maria.rossi@example.com', phone: '+39 333 123 4567', request: 'Vorrei un preventivo per un colore', source: 'assistant', ...conv }
    case 'booking.created': return booking
    case 'booking.rescheduled': return { ...booking, previous_start: new Date(when.getTime() - 86_400_000).toISOString() }
    case 'booking.cancelled': return { ...booking, cancelled_by: 'customer' }
    case 'conversation.started': return { ...conv, page_url: 'https://www.esempio.it/servizi', first_message: 'Ciao, siete aperti il sabato?' }
    case 'question.unanswered': return { ...conv, question: 'Fate anche trattamenti alla cheratina?' }
    case 'handoff.requested': return { ...conv, reason: 'Richiesta esplicita di un operatore', last_message: 'Posso parlare con una persona?' }
    default: return {}
  }
}

// ------------------------------------------------------------------ sending
const background = (p: Promise<unknown>) => {
  const w = (globalThis as any).EdgeRuntime?.waitUntil
  const safe = p.catch((e) => console.error('webhook', e))
  if (typeof w === 'function') { try { w.call((globalThis as any).EdgeRuntime, safe) } catch { /* not in a request */ } }
}

/** One attempt: POST, signed when the key exists. Updates the delivery row; returns what happened. */
async function attempt(sb: any, d: any, ep: Endpoint, actionId: string, once = false) {
  const body = JSON.stringify(d.payload)
  const ts = Math.floor(Date.now() / 1000)
  const headers: Record<string, string> = { 'content-type': 'application/json', 'user-agent': 'Webhooks/1.0', 'webhook-id': d.event_id, 'webhook-timestamp': String(ts) }
  try {
    const key = secretsConfigured() ? await readSecret(sb, actionId, `sign_${ep.id}`) : null
    if (key) headers['webhook-signature'] = await sign(key, d.event_id, ts, body)
  } catch (e) { console.error('webhook signing key', (e as Error).message) }
  const attempts = (d.attempts || 0) + 1
  let code: number | null = null, error: string | null = null, ms: number | null = null
  try {
    const r = await safeFetch(ep.url, { method: 'POST', headers, body, timeoutMs: TIMEOUT_MS, maxBytes: 16 * 1024 })
    code = r.status; ms = r.ms
    if (!r.ok) error = `HTTP ${r.status}${r.text ? `: ${r.text.replace(/\s+/g, ' ').slice(0, 200)}` : ''}`
  } catch (e) { error = netDetail(e) }
  const ok = !error
  // addresses refused by the rules (private, not https…) are not tried again: they would never work
  const permanent = !!error && /^(bad_url|not_https|private):/.test(error)
  const next = !ok && !permanent && !once && attempts <= RETRY_MIN.length ? new Date(Date.now() + RETRY_MIN[attempts - 1] * 60_000).toISOString() : null
  const status = ok ? 'delivered' : next ? 'retrying' : 'failed'
  await sb.from('wa_webhook_deliveries').update({
    status, attempts, last_code: code, last_error: error?.slice(0, 500) || null, last_ms: ms, next_attempt_at: next,
    delivered_at: ok ? new Date().toISOString() : null, updated_at: new Date().toISOString(), url: showUrl(ep.url),
  }).eq('id', d.id)
  return { ok, status, code, error, ms, attempts }
}

/**
 * An event happened: one delivery per endpoint that wants it, sent in the background. Never throws, never waits for
 * the addresses: safe to call from the chat. isTest (Prova): recorded as simulated, nothing sent.
 */
export async function emitEvent(sb: any, client: any, type: string, data: any, opts: { isTest?: boolean } = {}) {
  try {
    if (!client?.id || !TYPES.has(type)) return
    const row = await webhookRow(sb, client.id)
    if (!row?.enabled) return
    const eps = endpointsOf(row).filter((e) => e.enabled && (e.events || []).includes(type))
    if (!eps.length) return
    let limited = false
    if (!opts.isTest) {
      const { count } = await sb.from('wa_webhook_deliveries').select('id', { count: 'exact', head: true }).eq('client_id', client.id).gt('created_at', new Date(Date.now() - 3_600_000).toISOString())
      limited = (count || 0) >= HOURLY_LIMIT
    }
    const payload = payloadOf(type, client, data, { test: !!opts.isTest })
    const rows = eps.map((ep) => ({
      client_id: client.id, action_id: row.id, endpoint_id: ep.id, url: showUrl(ep.url), event: type, event_id: payload.id, payload,
      status: opts.isTest ? 'simulated' : limited ? 'failed' : 'pending', is_test: !!opts.isTest,
      last_error: limited ? 'limit: più di 1000 eventi nell’ultima ora, invio sospeso' : null,
    }))
    const { data: ins, error } = await sb.from('wa_webhook_deliveries').insert(rows).select('*')
    if (error) { console.error('webhook deliveries', error.message); return }
    if (opts.isTest || limited) return
    background(Promise.all((ins || []).map((d: any) => attempt(sb, d, eps.find((e) => e.id === d.endpoint_id)!, row.id))))
  } catch (e) { console.error('webhook emit', (e as Error).message) }
}

/** Fire-and-forget form for the chat: the caller never awaits anything. */
export const emit = (sb: any, client: any, type: string, data: any, opts: { isTest?: boolean } = {}) => background(emitEvent(sb, client, type, data, opts))

/** "Invia un evento di prova": sends a test event to one endpoint (or all enabled ones) and waits for the answer. */
export async function sendTest(sb: any, client: any, row: any, opts: { endpointId?: string; type?: string; url?: string }) {
  const eps = endpointsOf(row).filter((e) => (opts.endpointId ? e.id === opts.endpointId : e.enabled))
  const type = TYPES.has(String(opts.type)) ? String(opts.type) : null
  const out = []
  for (const ep of eps) {
    const t = type || ep.events?.[0] || 'contact.created'
    const payload = payloadOf(t, client, sampleData(t), { test: true })
    const { data: d, error } = await sb.from('wa_webhook_deliveries').insert({
      client_id: client.id, action_id: row.id, endpoint_id: ep.id, url: showUrl(ep.url), event: t, event_id: payload.id, payload, status: 'pending', is_test: true,
    }).select('*').single()
    if (error) throw new Error(error.message)
    // a test is tried once, now: no retries in the background
    const r = await attempt(sb, d, ep, row.id, true)
    out.push({ endpoint_id: ep.id, url: showUrl(ep.url), event: t, ...r })
  }
  return out
}

/** "Invia di nuovo": the same event (same id, so the receiver can recognise a duplicate), sent now. */
export async function redeliver(sb: any, client: any, deliveryId: string) {
  const { data: d } = await sb.from('wa_webhook_deliveries').select('*').eq('id', deliveryId).eq('client_id', client.id).maybeSingle()
  if (!d) throw Object.assign(new Error('Invio non trovato'), { status: 404 })
  const { data: row } = await sb.from('wa_actions').select('id,config').eq('id', d.action_id).maybeSingle()
  const ep = endpointsOf(row).find((e) => e.id === d.endpoint_id)
  if (!ep) throw Object.assign(new Error('Questo indirizzo non c’è più'), { status: 404 })
  const { data: copy, error } = await sb.from('wa_webhook_deliveries').insert({
    client_id: d.client_id, action_id: d.action_id, endpoint_id: d.endpoint_id, url: showUrl(ep.url), event: d.event, event_id: d.event_id, payload: d.payload,
    status: 'pending', is_test: d.is_test, resent_from: d.id,
  }).select('*').single()
  if (error) throw new Error(error.message)
  return await attempt(sb, copy, ep, d.action_id, true)
}

/** The job: tries again the deliveries whose time has come (claimed one by one, so two runs never send twice). */
export async function retryDue(sb: any, limit = 40) {
  const { data: due } = await sb.from('wa_webhook_deliveries').select('id').eq('status', 'retrying').lte('next_attempt_at', new Date().toISOString()).order('next_attempt_at').limit(limit)
  let sent = 0
  const rows: any[] = []
  for (const x of due || []) {
    const { data: claimed } = await sb.from('wa_webhook_deliveries').update({ status: 'sending', updated_at: new Date().toISOString() }).eq('id', x.id).eq('status', 'retrying').select('*')
    if (claimed?.length) rows.push(claimed[0])
  }
  const actions = new Map<string, any>()
  await Promise.all(rows.map(async (d) => {
    if (!actions.has(d.action_id)) actions.set(d.action_id, (await sb.from('wa_actions').select('id,enabled,config').eq('id', d.action_id).maybeSingle()).data)
    const row = actions.get(d.action_id)
    const ep = endpointsOf(row).find((e) => e.id === d.endpoint_id)
    if (!row?.enabled || !ep?.enabled) {
      await sb.from('wa_webhook_deliveries').update({ status: 'failed', next_attempt_at: null, last_error: 'Indirizzo disattivato o rimosso: nuovi tentativi fermati', updated_at: new Date().toISOString() }).eq('id', d.id)
      return
    }
    await attempt(sb, d, ep, row.id)
    sent++
  }))
  return { due: rows.length, sent }
}

/** Creates or replaces an endpoint's signing key; returns it (the only time it is readable). */
export async function rotateKey(sb: any, actionId: string, endpointId: string) {
  const key = newSigningKey()
  await saveSecret(sb, actionId, `sign_${endpointId}`, key)
  return key
}
