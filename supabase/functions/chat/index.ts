// deno-lint-ignore-file no-explicit-any
import { admin, json, err, CORS, requireClientAccess, Timer } from '../_shared/common.ts'
import { answerQuestion } from '../_shared/answer.ts'
import { deliverToChannel } from '../_shared/channels.ts'
import { runMessage, saveBot } from '../_shared/rag.ts'
import { decide, langOf } from '../_shared/actions/index.ts'
import { addToCart, cartBlock, checkout, findCart, logCheckout, optionGroups, refreshCart, setQty, totalOf, validKey, variantLabel } from '../_shared/actions/commerce/cart.ts'
import { connOf, fmtMoney } from '../_shared/actions/commerce/action.ts'
import { orderCard, shownText, startCheck, verifiedCheck, verifyCheck } from '../_shared/actions/commerce/orders.ts'
import { SHOP_KINDS, SHOP_PROVIDERS } from '../_shared/actions/commerce/providers.ts'
import { capabilitiesOf, type Money } from '../_shared/actions/commerce/types.ts'
import { getFeatures, withFeatures } from '../_shared/features.ts'
import { maxBytesFor, rateKey, transcribe, voiceGate, voiceSettings, VoiceError } from '../_shared/voice.ts'

/**
 * Modes (POST JSON):
 *  - config      { client_slug, channel, origin }                        → public widget config (optional domain lock, see originAllowed)
 *  - message     { client_slug, conversation_id?, content, channel, page_url, origin, lead?, external_id?, visitor_id?, stream? }
 *                 stream: true → text/event-stream: `meta` {conversation_id}, `delta` {text}…, `done` {message_id, content…}
 *                 or `error` {error}. Without stream (old widgets): one JSON reply.
 *                 Voice (migration 0019, client setting widget.voice_input): `audio` { data: base64, mime, seconds } instead
 *                 of `content`. Limits are checked first, then the audio is transcribed (never stored), a `transcript`
 *                 {text, seconds} event is sent and the text goes through the usual pipeline as the user's message.
 *  - history     { client_slug, conversation_id }                         → full transcript (user, assistant, operator) for a saved conversation
 *  - poll        { conversation_id, after_id, client_slug? }               → operator (human) replies after the cursor only;
 *                                                                            without a cursor returns no messages, just `cursor` (latest id)
 *  - feedback    { message_id, value }                                     → 👍/👎
 *  - end         { client_slug, conversation_id }                         → visitor ended the chat ("Termina chat"): open → resolved
 *  - action      { client_slug, conversation_id, run_id, decision: 'confirm' | 'cancel', label? }
 *  - cart        { client_slug, cart_key, conversation_id?, op, product_id?, variant_id?, qty?, language?, test? }
 *                 Acquisti in chat (commerce/cart.ts): op get | product (detail with photos and variants) | add | set |
 *                 checkout → { cart: cart block, product?, changes?, checkout_url? }
 *  - order       { client_slug, conversation_id, op: start {email, number} | verify {check_id, code} | card {check_id} }
 *                 Stato degli ordini (commerce/orders.ts): the secure box; these values never reach the model or a message
 *                 the visitor pressed Conferma / Annulla on a confirm block (actions, migration 0036): the button's label
 *                 is stored as the visitor's message, the request is decided (only once, see actions/index.ts decide)
 *                 and the reply comes back as { user_message_id, message: { id, role, content, blocks }, run: { id, status, after? } }
 *                 (after: the receipt the summary turns into: label, code, follow-up choices Sposta / Cancella)
 *  - test        { client_id, question }        (members with access to the client) → answer + retrieval; stored only as a
 *                 test conversation (is_test, migration 0023) so its token cost is counted apart from real usage
 *  - message + test: true  (members with access to the client, Prova tab) → same as message, stored as a test conversation;
 *                 optional test_model (compare models without changing the client) and channel (simulated, nothing sent)
 *  - human_reply { conversation_id, content }  (members with access to the conversation's client)               → operator reply, delivered to channel
 *
 * The RAG pipeline lives in _shared/rag.ts (runMessage) and is reused by the channel webhooks.
 */

// Function start: performance.now() counts from the isolate start, so on the first request of an isolate (cold start)
// it is the time spent booting the runtime and loading this code.
let served = 0

Deno.serve(async (req) => {
  const t0 = performance.now()
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  const T = new Timer(t0)
  const cold = served++ === 0
  T.info.cold = cold
  if (cold) T.info.boot_ms = Math.round(t0)
  let body: any
  try { body = await T.time('request', req.json()) } catch { return err('JSON non valido') }
  const sb = admin()
  // the visitor's country only from the platform's request headers, never from the body
  if (body && typeof body === 'object') { delete body.country; delete body.country_source; Object.assign(body, countryFromHeaders(req)) }

  try {
    switch (body.mode) {
      case 'config': return await modeConfig(sb, body)
      case 'message': return await modeMessage(sb, body, T, req)
      case 'history': return await modeHistory(sb, body)
      case 'poll': return await modePoll(sb, body)
      case 'feedback': return await modeFeedback(sb, body)
      case 'end': return await modeEnd(sb, body)
      case 'action': return await modeAction(sb, body)
      case 'cart': return await modeCart(sb, body, req)
      case 'order': return await modeOrder(sb, body, req)
      case 'test': {
        // test questions (client page → Prova): same retrieval + answer as the chat, nothing stored
        const denied = await requireClientAccess(req, body.client_id)
        if (denied) return denied
        const question = String(body.question || '').trim().slice(0, 1000)
        if (!question) return err('Domanda vuota')
        const { data: client } = await T.time('setup', sb.from('wa_clients').select('*').eq('id', body.client_id).single())
        if (!client) return err('Cliente non trovato', 404)
        const r = await answerQuestion(sb, withFeatures(client, await getFeatures(sb)), question, [], { timer: T })
        await storeTestRun(sb, client, question, r).catch((e) => console.warn('test run not stored', e.message))
        return json({ answer: r.answer, confident: r.confident, retrieval: r.retrieval, timings: r.retrieval.timings, model: client.model })
      }
      case 'human_reply': {
        const { data: c } = await sb.from('wa_conversations').select('client_id').eq('id', body.conversation_id).maybeSingle()
        if (!c) return err('Conversazione non trovata', 404)
        const denied = await requireClientAccess(req, c.client_id)
        if (denied) return denied
        if (!(await getFeatures(sb)).inbox) return err('Inbox non attiva', 403)
        return await modeHumanReply(sb, body)
      }
      default: return err('mode sconosciuto')
    }
  } catch (e) {
    console.error(e)
    return err((e as Error).message || 'Errore interno', (e as any).status || 500)
  }
})

// ------------------------------------------------------------------ helpers
/** Country of the request when the hosting platform adds it (Cloudflare, Vercel, CloudFront…); nothing otherwise. */
function countryFromHeaders(req: Request): { country?: string; country_source?: string } {
  for (const h of ['cf-ipcountry', 'x-vercel-ip-country', 'cloudfront-viewer-country', 'x-country-code', 'x-geo-country']) {
    const v = (req.headers.get(h) || '').trim().toUpperCase()
    if (/^[A-Z]{2}$/.test(v) && v !== 'XX' && v !== 'T1') return { country: v, country_source: 'ip' }
  }
  return {}
}

// Client configuration cache (per isolate): config, every message and poll read the same row. Changes made in the
// panel (model, instructions, pause…) apply within CLIENT_TTL_MS.
const CLIENT_TTL_MS = 30_000
const clientCache = new Map<string, { at: number; data: any }>()

/** Client row by slug, from the cache when fresh (null if unknown). */
async function getClient(sb: any, slug: string) {
  const hit = clientCache.get(slug)
  if (hit && Date.now() - hit.at < CLIENT_TTL_MS) return hit.data
  const r = await sb.from('wa_clients').select('*').eq('slug', slug).maybeSingle()
  if (r.error) throw new Error(`Database: ${r.error.message}`)
  if (r.data) {
    clientCache.set(slug, { at: Date.now(), data: r.data })
    if (clientCache.size > 500) clientCache.delete(clientCache.keys().next().value!)
  }
  return r.data
}

async function loadClient(sb: any, slug: string) {
  if (!slug) throw Object.assign(new Error('client_slug mancante'), { status: 400 })
  const data = await getClient(sb, slug)
  if (!data) throw Object.assign(new Error('Cliente non trovato'), { status: 404 })
  if (data.status === 'paused') throw Object.assign(new Error('Assistente in pausa'), { status: 403 })
  return data
}

/** Bare lowercase hostname from "https://www.site.it/path", "www.site.it", "site.it:8080"… ('' if unusable). */
function hostOf(v: unknown) {
  return String(v || '').trim().toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '').replace(/\.$/, '')
}

/**
 * Optional domain lock for the site widget (channel 'web').
 *  - no allowed_domains for the client → the widget works on any site (the main site alone is NOT a restriction);
 *  - allowed_domains set → only those domains (and their subdomains; www / non-www are equivalent);
 *  - always allowed, for tests: localhost (any port), 127.0.0.1, [::1], *.localhost and pages opened from file://
 *    (origin "null" or empty).
 * Other channels are never checked here: the standalone page uses channel 'standalone', Telegram / WhatsApp go
 * through their webhooks straight to runMessage.
 */
function originAllowed(client: any, channel: string, origin?: string) {
  if (channel !== 'web') return true
  const allowed = (Array.isArray(client.allowed_domains) ? client.allowed_domains : []).map(hostOf).filter(Boolean)
  if (!allowed.length) return true
  const raw = String(origin ?? '').trim().toLowerCase()
  if (!raw || raw === 'null' || raw.startsWith('file:')) return true
  const o = hostOf(raw)
  if (!o) return true
  if (o === 'localhost' || o.endsWith('.localhost') || o === '127.0.0.1' || o === '[::1]' || o === '::1') return true
  const bare = (h: string) => h.replace(/^www\./, '')
  return allowed.some((d) => o === d || o.endsWith(`.${d}`) || bare(o) === bare(d))
}

/**
 * Public widget config. `widget` is clients.widget as saved by the admin (Impostazioni → Aspetto), read by
 * widget/chat-ui.js: title, welcome, suggestions, color, position, teaser_text, teaser_delay, disclaimer, lead_capture,
 * avatar (launcher, chat closed), header_avatar (header + bot messages, chat open; null → launcher image), bot_avatar.
 * Unknown / unsafe values are sanitized client-side (widget/avatars.js), so new fields need no change here.
 */
async function modeConfig(sb: any, b: any) {
  const c = await loadClient(sb, b.client_slug)
  if (!originAllowed(c, b.channel || 'web', b.origin)) return err(`Dominio non autorizzato: ${hostOf(b.origin) || '(sconosciuto)'}`, 403)
  // hidden platform functions (Inbox / Lead flags off): no lead form, no handoff in the public config
  const features = await getFeatures(sb)
  const { widget } = withFeatures(c, features)
  // Acquisti in chat on: the widget shows the cart in the header from the start
  const { data: shops } = await sb.from('wa_actions').select('kind,config').eq('client_id', c.id).eq('enabled', true).in('kind', SHOP_KINDS)
  const cart = (shops || []).some((r: any) => capabilitiesOf(r.config).cart && r.config?.shop)
  return json({ name: c.name, widget, language: c.language, features, ...(cart ? { cart: true } : {}) })
}

/**
 * Stato degli ordini: the secure box of the chat. Email, order number and code arrive here only, are checked here and
 * are never written in a message, the registry or a log. Every failure gives the same answer.
 */
async function modeOrder(sb: any, b: any, req: Request) {
  const client = await loadClient(sb, b.client_slug)
  const isTest = b.test === true
  if (isTest) { const denied = await requireClientAccess(req, client.id); if (denied) return denied }
  else if (!originAllowed(client, b.channel || 'web', b.origin)) return err(`Dominio non autorizzato: ${hostOf(b.origin) || '(sconosciuto)'}`, 403)
  const conv = await loadConversation(sb, { ...b, client_slug: client.slug })
  if (!conv || conv.client_id !== client.id) return err('Conversazione non trovata', 404)
  const { data: rows } = await sb.from('wa_actions').select('*').eq('client_id', client.id).eq('enabled', true).in('kind', SHOP_KINDS)
  const row = (rows || []).find((r: any) => capabilitiesOf(r.config).orders && r.config?.shop)
  if (!row) return err('Stato degli ordini non attivo', 404)
  const { data: allowed } = await sb.rpc('wa_check_rate_limit', { p_key: `${client.id}:order:${conv.id}`, p_limit: 30 })
  if (allowed === false) return json({ ok: false, reason: 'too_many' })
  const provider = SHOP_PROVIDERS[row.kind]
  const lang = langOf(b.language, client)
  const c = { sb, client, row, provider, conn: connOf(sb, row), convId: conv.id, isTest }
  const op = String(b.op || '')
  if (op === 'start') return json(await startCheck(c, String(b.email || ''), String(b.number || ''), lang))
  if (op === 'verify') {
    const r = await verifyCheck(c, String(b.check_id || ''), String(b.code || ''))
    if (!r.ok) return json(r)
    // the card goes into the conversation as a reference only: the details are read again when shown
    const id = crypto.randomUUID()
    const blocks = [{ type: 'order_ref', check_id: String(b.check_id) }]
    const content = shownText(lang)
    await saveBot(sb, { id, conversation_id: conv.id, role: 'assistant', content, blocks })
    return json({ ok: true, message: { id, role: 'assistant', content, blocks } })
  }
  if (op === 'card') {
    const ok = await verifiedCheck(sb, client.id, conv.id, String(b.check_id || ''))
    if (!ok) return json({ ok: false, reason: 'expired' })
    try {
      const o = await provider.readOrder!(c.conn, ok.order_ref)
      if (!o) return json({ ok: false, reason: 'unavailable' })
      return json({ ok: true, card: orderCard(o, lang, String(client.timezone || 'Europe/Rome')) })
    } catch (e) {
      console.error('order card', (e as Error).message)
      return json({ ok: false, reason: 'unavailable' })
    }
  }
  return err('Operazione sconosciuta')
}

/**
 * Acquisti in chat, from the widget's own buttons (product detail, cart): the same cart the assistant fills in words.
 * Prices come from the shop at that moment; the checkout link only after reading everything again.
 */
async function modeCart(sb: any, b: any, req: Request) {
  const client = await loadClient(sb, b.client_slug)
  const isTest = b.test === true
  if (isTest) { const denied = await requireClientAccess(req, client.id); if (denied) return denied }
  else if (!originAllowed(client, b.channel || 'web', b.origin)) return err(`Dominio non autorizzato: ${hostOf(b.origin) || '(sconosciuto)'}`, 403)
  const key = validKey(b.cart_key)
  if (!key) return err('Carrello non valido')
  const { data: allowed } = await sb.rpc('wa_check_rate_limit', { p_key: `${client.id}:cart:${key}`, p_limit: 240 })
  if (allowed === false) return err('Troppe richieste, riprova tra poco', 429)
  const { data: rows } = await sb.from('wa_actions').select('*').eq('client_id', client.id).eq('enabled', true).in('kind', SHOP_KINDS)
  const row = (rows || []).find((r: any) => capabilitiesOf(r.config).cart && r.config?.shop)
  if (!row) return err('Acquisti in chat non attivi', 404)
  const provider = SHOP_PROVIDERS[row.kind]
  const lang = langOf(b.language, client)
  const fmt = (m: Money | null) => fmtMoney(m, lang)
  // the conversation only if it is this client's (the cart follows the visitor into it)
  let convId: string | null = null
  if (typeof b.conversation_id === 'string' && /^[0-9a-f-]{36}$/i.test(b.conversation_id)) {
    const { data: conv } = await sb.from('wa_conversations').select('id,client_id').eq('id', b.conversation_id).maybeSingle()
    if (conv?.client_id === client.id) convId = conv.id
  }
  const c = { sb, provider, conn: connOf(sb, row), row, where: { clientId: client.id, cartKey: key, convId, isTest } }
  const block = (items: any[], url?: string | null) => cartBlock(items, lang, fmt, url)
  const op = String(b.op || 'get')
  try {
    if (op === 'product') {
      const { products } = await provider.byIds(c.conn, [String(b.product_id || '')])
      const p = products[0]
      if (!p || !p.on_sale) return json({ ok: false, reason: 'not_on_sale' })
      return json({
        ok: true,
        product: {
          id: p.id, title: p.title, url: p.url, description: p.description.slice(0, 280),
          images: [...new Set([p.image, ...(p.images || [])].filter(Boolean))].slice(0, 6), alt: p.image_alt || p.title,
          options: optionGroups(p).map((g) => ({ name: g.name, values: g.values.map((x) => x.v) })),
          // every variant: the sold-out ones are shown but cannot be chosen
          variants: p.variants.map((v) => ({
            id: v.id, label: variantLabel(v), options: Object.fromEntries(v.options.map((o) => [o.name, o.value])),
            price: fmt(v.price), was: v.compare_at && v.price && v.compare_at.amount > v.price.amount ? fmt(v.compare_at) : '', available: v.available, image: v.image || null,
          })),
        },
      })
    }
    if (op === 'add') {
      const r: any = await addToCart(c, String(b.product_id || ''), { variant_id: String(b.variant_id || '') }, Number(b.qty) || 1)
      if (!r.ok) return json({ ok: false, reason: r.reason })
      return json({ ok: true, cart: block(r.cart.items) })
    }
    if (op === 'set') {
      const r: any = await setQty(c, String(b.variant_id || ''), Number(b.qty))
      if (!r.ok) return json({ ok: false, reason: r.reason, cart: block(r.cart?.items || []) })
      return json({ ok: true, cart: block(r.cart.items) })
    }
    if (op === 'checkout') {
      const r: any = await checkout(c, fmt)
      if (!r.ok) return json({ ok: false, reason: r.reason, changes: r.changes || [], cart: block(r.cart?.items || []) })
      logCheckout(sb, { clientId: client.id, actionId: row.id, kind: row.kind, convId, isTest }, r.lines, fmt(totalOf(r.lines)), 'widget')
      return json({ ok: true, checkout_url: r.url, cart: block(r.cart.items, r.url) })
    }
    // get: fresh from the shop when asked (the cart is opened), else as saved
    const cart = await findCart(sb, c.where)
    if (!cart) return json({ ok: true, cart: block([]) })
    const changes = b.fresh ? (await refreshCart(c, cart, fmt)).changes : []
    return json({ ok: true, cart: block(cart.items), changes })
  } catch (e) {
    console.error('cart', (e as Error).message)
    return json({ ok: false, reason: 'shop_unavailable' }, 200)
  }
}

/** Saved conversation (widget / standalone page), checked against the client when client_slug is given. */
async function loadConversation(sb: any, b: any) {
  if (!b.conversation_id) return null
  const { data: conv } = await sb.from('wa_conversations').select('id,client_id,status').eq('id', b.conversation_id).maybeSingle()
  if (!conv) return null
  if (b.client_slug) {
    const c = await getClient(sb, b.client_slug)
    if (c?.id !== conv.client_id) return null
  }
  return conv
}

async function modeHistory(sb: any, b: any) {
  // Full transcript, in order, so a reloaded widget / standalone page can show it and set its poll cursor.
  if (!b.client_slug) return err('client_slug mancante')
  const conv = await loadConversation(sb, b)
  if (!conv) return err('Conversazione non trovata', 404)
  const q = (cols: string) => sb.from('wa_messages').select(cols).eq('conversation_id', conv.id).order('created_at')
  let r = await q('id,role,content,created_at,feedback,input_type,audio_seconds,blocks')
  if (r.error) r = await q('id,role,content,created_at,feedback,input_type,audio_seconds') // migration 0036 not run yet
  if (r.error) r = await q('id,role,content,created_at,feedback') // migration 0019 not run yet
  return json({ messages: r.data || [], status: conv.status })
}

async function modePoll(sb: any, b: any) {
  // Only operator (human) replies after the cursor: bot replies come back from `message`, older messages from `history`.
  const conv = await loadConversation(sb, b)
  if (!conv) return err('Conversazione non trovata', 404)
  let since: string | null = null
  if (b.after_id) {
    const { data: last } = await sb.from('wa_messages').select('created_at').eq('id', b.after_id).eq('conversation_id', conv.id).maybeSingle()
    since = last?.created_at || null
  }
  if (!since) {
    // no (valid) cursor: never send the whole history, just the latest message id to start from
    const { data: latest } = await sb.from('wa_messages').select('id').eq('conversation_id', conv.id).order('created_at', { ascending: false }).limit(1).maybeSingle()
    return json({ messages: [], cursor: latest?.id || null, status: conv.status })
  }
  const { data } = await sb.from('wa_messages').select('id,role,content,created_at').eq('conversation_id', conv.id).eq('role', 'human').gt('created_at', since).order('created_at')
  return json({ messages: data || [], status: conv.status })
}

async function modeEnd(sb: any, b: any) {
  // Only plain bot conversations are closed: escalated / operator ones stay open in the Inbox.
  const conv = await loadConversation(sb, b)
  if (!conv) return err('Conversazione non trovata', 404)
  if (conv.status === 'open') await sb.from('wa_conversations').update({ status: 'resolved' }).eq('id', conv.id)
  return json({ ok: true })
}

async function modeAction(sb: any, b: any) {
  const client = await loadClient(sb, b.client_slug)
  const conv = await loadConversation(sb, b)
  if (!conv) return err('Conversazione non trovata', 404)
  if (typeof b.run_id !== 'string' || !/^[0-9a-f-]{36}$/i.test(b.run_id)) return err('Richiesta non valida')
  const decision = b.decision === 'cancel' ? 'cancel' : 'confirm'
  const { data: allowed } = await sb.rpc('wa_check_rate_limit', { p_key: `${client.id}:${conv.id}`, p_limit: client.rate_limit_per_hour || 60 })
  if (allowed === false) return err('Troppi messaggi, riprova tra poco', 429)
  const label = String(b.label || (decision === 'cancel' ? 'Annulla' : 'Conferma')).replace(/\s+/g, ' ').trim().slice(0, 40)
  const { data: um } = await sb.from('wa_messages').insert({ conversation_id: conv.id, role: 'user', content: label }).select('id').single()
  const d = await decide(sb, client, b.run_id, decision, conv.id)
  const id = crypto.randomUUID()
  await saveBot(sb, { id, conversation_id: conv.id, role: 'assistant', content: d.text, blocks: d.blocks?.length ? d.blocks : null })
  return json({ user_message_id: um?.id || null, message: { id, role: 'assistant', content: d.text, blocks: d.blocks || [] }, run: { id: d.run_id, status: d.status, ...(d.after ? { after: d.after } : {}) } })
}

async function modeFeedback(sb: any, b: any) {
  await sb.from('wa_messages').update({ feedback: b.value === 1 ? 1 : -1 }).eq('id', b.message_id)
  return json({ ok: true })
}

async function modeHumanReply(sb: any, b: any) {
  const { data: conv } = await sb.from('wa_conversations').select('*, client:wa_clients(*)').eq('id', b.conversation_id).single()
  if (!conv) return err('Conversazione non trovata', 404)
  const { data: m } = await sb.from('wa_messages').insert({ conversation_id: conv.id, role: 'human', content: b.content }).select().single()
  if (conv.status !== 'human') await sb.from('wa_conversations').update({ status: 'human' }).eq('id', conv.id)
  await deliverToChannel(conv.client, conv, b.content)
  return json({ ok: true, message_id: m.id })
}

// ------------------------------------------------------------------ MESSAGE (RAG)
async function modeMessage(sb: any, b: any, T: Timer, req: Request) {
  // errors found before answering (unknown client, paused, domain) stay plain JSON with their status code
  const client = await T.time('client', loadClient(sb, b.client_slug))
  let test: { model: string | null } | undefined
  if (b.test) {
    // Prova tab: only members with access to the client; nothing of it ever counts as real (rag.ts, opts.test)
    const denied = await requireClientAccess(req, client.id)
    if (denied) return denied
    test = { model: typeof b.test_model === 'string' && /^(anthropic|openai|google|mistral|xai|groq)\/[\w.:-]+$/.test(b.test_model) ? b.test_model : null }
    b.channel = ['web', 'standalone', 'telegram', 'whatsapp'].includes(b.channel) ? b.channel : 'web'
    delete b.lead; delete b.country; delete b.country_source; delete b.external_id
  } else if (!originAllowed(client, b.channel || 'web', b.origin)) return err(`Dominio non autorizzato: ${hostOf(b.origin) || '(sconosciuto)'}`, 403)
  if (b.audio) return await voiceMessage(sb, client, b, T, test)
  if (!b.stream) return json(await runMessage(sb, client, b, { timer: T, test }))
  return sse((send) => runMessage(sb, client, b, { timer: T, onEvent: send, test }))
}

/** An automatic test question, stored as a test conversation (is_test): its tokens count as "prove", never as usage. */
async function storeTestRun(sb: any, client: any, question: string, r: any) {
  const { data: conv, error } = await sb.from('wa_conversations').insert({ client_id: client.id, channel: 'web', visitor_label: 'Test automatico', is_test: true, status: 'resolved' }).select('id').single()
  if (error) throw error // migration 0023 not run yet: nothing stored (as before)
  await sb.from('wa_messages').insert({ conversation_id: conv.id, role: 'user', content: question })
  await sb.from('wa_messages').insert({ conversation_id: conv.id, role: 'assistant', content: r.answer, sources: r.sources, retrieval: r.retrieval, model: client.model, tokens_in: r.result?.tokens_in, tokens_out: r.result?.tokens_out })
}

/**
 * Voice message from the widget: checks (setting, size, duration, limits) answer as plain JSON errors before anything
 * is transcribed; then, in the stream, transcription → `transcript` event → the usual answer. The audio bytes only
 * live in this request.
 */
async function voiceMessage(sb: any, client: any, b: any, T: Timer, test?: { model: string | null }) {
  const vs = voiceSettings(client)
  if (!vs.enabled) return err('I messaggi vocali non sono attivi per questo assistente', 403)
  const data = String(b.audio?.data || '')
  const mime = String(b.audio?.mime || 'audio/webm').slice(0, 60)
  const claimed = Math.max(0, Number(b.audio?.seconds) || 0)
  if (!data) return err('Messaggio vocale vuoto')
  if (claimed > vs.maxSeconds + 1 || data.length * 0.75 > maxBytesFor(vs.maxSeconds)) return err(`Messaggio vocale troppo lungo: massimo ${vs.maxSeconds} secondi`, 413)
  let bytes: Uint8Array
  try { bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0)) } catch { return err('Audio non valido') }
  if (!test) { // visitors' limits; a test chat is only reachable by the client's members
    try {
      await voiceGate(sb, client, rateKey(client, b), claimed || bytes.length / 4000)
    } catch (e) {
      return err((e as Error).message, (e as VoiceError).status || 429)
    }
  }
  const run = async (send?: (event: string, data: unknown) => void) => {
    const t = await T.time('transcription', transcribe(bytes, mime, claimed))
    if (t.seconds > vs.maxSeconds + 2) throw new VoiceError('too_long', `Messaggio vocale troppo lungo: massimo ${vs.maxSeconds} secondi`, 413)
    send?.('transcript', { text: t.text, seconds: t.seconds, language: t.language })
    const r = await runMessage(sb, client, { ...b, audio: undefined, content: t.text, voice: { seconds: t.seconds, language: t.language } },
      { timer: T, onEvent: send, skipRateLimit: true, test })
    return { ...r, transcript: t.text, audio_seconds: t.seconds }
  }
  if (!b.stream) return json(await run())
  return sse((send) => run(send))
}

/**
 * Streamed reply (text/event-stream). If the visitor closes the chat mid-answer the stream is cancelled but the work
 * goes on (EdgeRuntime.waitUntil), so the answer is still stored and visible in the Inbox.
 */
function sse(run: (send: (event: string, data: unknown) => void) => Promise<unknown>) {
  const enc = new TextEncoder()
  let closed = false
  let ctrl: ReadableStreamDefaultController<Uint8Array>
  const send = (event: string, data: unknown) => {
    if (closed) return
    try { ctrl.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)) } catch { closed = true }
  }
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      ctrl = c
      ctrl.enqueue(enc.encode(': ok\n\n')) // headers out at once
      const work = run(send)
        .catch((e) => { console.error(e); send('error', { error: (e as Error).message || 'Errore interno', status: (e as any).status || 500 }) })
        .finally(() => { if (!closed) { closed = true; try { ctrl.close() } catch { /* already closed */ } } })
      ;(globalThis as any).EdgeRuntime?.waitUntil?.(work)
    },
    cancel() { closed = true },
  })
  return new Response(stream, { headers: { ...CORS, 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' } })
}
