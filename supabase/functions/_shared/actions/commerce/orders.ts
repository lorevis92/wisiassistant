// deno-lint-ignore-file no-explicit-any
import { emailStatus, sendEmail } from '../../common.ts'
import { bizHtml, bizText, businessLook, mailSettings, senderFor } from '../mail.ts'
import { type Money, type Order, ShopError, type ShopConn, type ShopProvider } from './types.ts'

/**
 * STATO DEGLI ORDINI: "dov'è il mio pacco?", with the customer's identity confirmed first.
 *
 *  1. The assistant (tool <kind>_order) shows a box in the chat (block order_form). Email and order number are typed
 *     THERE and go to the chat function (mode 'order'), never into a message: the AI never sees them. The rule is on
 *     the server: this file is the only place that handles them, and rag.ts also hides emails and codes written in
 *     the chat from the model when this feature is on.
 *  2. start: if the number and the email belong to the same order, a 6-digit code goes to that email (the business's
 *     name and look, like the booking emails). The answer is ALWAYS the same ("if the details match, we sent a code"):
 *     a check is stored in both cases, one that can never be passed when nothing matched.
 *  3. verify: right code → the order is shown as a card (block order_ref: only the check id is stored in the chat;
 *     the card is read fresh from the shop, op 'card', while the check is valid). Wrong code, expired code, no such
 *     order: the same answer.
 *  4. For VERIFIED_FOR the conversation does not ask again (the assistant can show the card and say the status).
 *
 * Limits: code valid CODE_TTL; MAX_ATTEMPTS per code; codes sent: 3 per conversation in 15 minutes, 3 per email an
 * hour, 60 per assistant an hour. Nothing in clear in the database, the registry, reports or portal: email and code
 * only as hashes; the registry says "Codice inviato" / "Ordine mostrato", without number or email.
 * Telegram and WhatsApp: no box to type in safely, so the assistant sends the customer to the chat on the site.
 */

export const CODE_TTL_MIN = 10
export const VERIFIED_FOR_MIN = 30
const MAX_ATTEMPTS = 5

const enc = new TextEncoder()
async function sha(s: string) {
  const b = await crypto.subtle.digest('SHA-256', enc.encode(`${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || 'wa'}:${s}`))
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('')
}
const sixDigits = () => String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, '0')
export const isEmail = (v: string) => /^[^\s@<>"]{1,64}@[^\s@<>"]{1,190}\.[a-z]{2,24}$/i.test(v)
const since = (min: number) => new Date(Date.now() - min * 60_000).toISOString()

// ------------------------------------------------------------------ texts (the card and the email)
const TX: Record<string, Record<string, string>> = {
  it: {
    s_sub: 'Il tuo codice per {business}: {code}', s_title: 'Il tuo codice', s_intro: 'Ecco il codice per vedere lo stato del tuo ordine nella chat di {business}.',
    s_code: 'Codice', s_exp: 'Scade tra {min} minuti. Se non l’hai chiesto tu, ignora questa email: nessuno vedrà il tuo ordine senza questo codice.', s_foot: 'Ricevi questa email perché qualcuno ha chiesto lo stato di un ordine nella chat di {business}.',
    title: 'Ordine {name}', date: 'Ordinato il {date}', total: 'Totale', carrier: 'Corriere', eta: 'Consegna prevista', track: 'Segui il pacco', shown: 'Ecco il tuo ordine.',
    cancelled: 'Annullato', delivered: 'Consegnato', out: 'In consegna', transit: 'In viaggio', attempted: 'Tentata consegna', pickup: 'Pronto per il ritiro', picked: 'Ritirato', failure: 'Problema con la consegna', shipped: 'Spedito', partial: 'Spedito in parte', preparing: 'In preparazione', hold: 'In attesa', scheduled: 'Programmato', unpaid: 'In attesa del pagamento',
    d_cancelled: 'L’ordine è stato annullato.', d_delivered: 'Il pacco risulta consegnato.', d_out: 'Il corriere lo consegna oggi.', d_transit: 'Il pacco è in viaggio verso di te.', d_attempted: 'Il corriere ha provato a consegnarlo: controlla gli avvisi del corriere.', d_pickup: 'Puoi ritirarlo.', d_picked: 'Il pacco è stato ritirato.', d_failure: 'C’è un problema con la consegna: contatta il negozio.', d_shipped: 'Il pacco è partito.', d_partial: 'Una parte dei prodotti è partita, il resto arriva dopo.', d_preparing: 'Il negozio sta preparando il pacco.', d_hold: 'L’ordine è in attesa: il negozio ti contatterà se serve.', d_scheduled: 'L’ordine partirà alla data prevista.', d_unpaid: 'Il negozio aspetta il pagamento.',
  },
  en: {
    s_sub: 'Your code for {business}: {code}', s_title: 'Your code', s_intro: 'Here is the code to see the status of your order in the {business} chat.',
    s_code: 'Code', s_exp: 'It expires in {min} minutes. If you did not ask for it, ignore this email: nobody sees your order without this code.', s_foot: 'You receive this email because someone asked for the status of an order in the {business} chat.',
    title: 'Order {name}', date: 'Ordered on {date}', total: 'Total', carrier: 'Carrier', eta: 'Expected delivery', track: 'Track the parcel', shown: 'Here is your order.',
    cancelled: 'Cancelled', delivered: 'Delivered', out: 'Out for delivery', transit: 'In transit', attempted: 'Delivery attempted', pickup: 'Ready for pickup', picked: 'Picked up', failure: 'Delivery problem', shipped: 'Shipped', partial: 'Partly shipped', preparing: 'Being prepared', hold: 'On hold', scheduled: 'Scheduled', unpaid: 'Waiting for payment',
    d_cancelled: 'The order was cancelled.', d_delivered: 'The parcel was delivered.', d_out: 'The carrier delivers it today.', d_transit: 'The parcel is on its way to you.', d_attempted: 'The carrier tried to deliver it: check the carrier’s notices.', d_pickup: 'You can pick it up.', d_picked: 'The parcel was picked up.', d_failure: 'There is a delivery problem: contact the shop.', d_shipped: 'The parcel has left.', d_partial: 'Part of the order has left, the rest follows.', d_preparing: 'The shop is preparing the parcel.', d_hold: 'The order is on hold: the shop will contact you if needed.', d_scheduled: 'The order leaves on the planned date.', d_unpaid: 'The shop is waiting for the payment.',
  },
}
const tx = (lang: string) => TX[lang] || (lang === 'it' ? TX.it : TX.en)
const fill = (s: string, v: Record<string, unknown>) => s.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? ''))
const LOCALE: Record<string, string> = { it: 'it-IT', en: 'en-GB', de: 'de-DE', fr: 'fr-FR', es: 'es-ES' }

/** The status in plain words, from the shipment first, then the order. */
export function statusOf(o: Order): string {
  if (o.cancelled) return 'cancelled'
  const s = o.shipment?.status || ''
  const bySh: Record<string, string> = { DELIVERED: 'delivered', OUT_FOR_DELIVERY: 'out', IN_TRANSIT: 'transit', ATTEMPTED_DELIVERY: 'attempted', READY_FOR_PICKUP: 'pickup', PICKED_UP: 'picked', FAILURE: 'failure', CONFIRMED: 'shipped', LABEL_PRINTED: 'shipped', LABEL_PURCHASED: 'shipped', FULFILLED: 'shipped', MARKED_AS_FULFILLED: 'shipped', SUCCESS: 'shipped' }
  if (bySh[s]) return o.fulfillment === 'PARTIALLY_FULFILLED' && bySh[s] === 'shipped' ? 'partial' : bySh[s]
  const byOrder: Record<string, string> = { FULFILLED: 'shipped', PARTIALLY_FULFILLED: 'partial', ON_HOLD: 'hold', SCHEDULED: 'scheduled', RESTOCKED: 'cancelled' }
  if (byOrder[o.fulfillment]) return byOrder[o.fulfillment]
  if (o.financial === 'PENDING') return 'unpaid'
  return 'preparing'
}

const fmtMoney = (m: Money | null, lang: string) => {
  if (!m) return ''
  try { return new Intl.NumberFormat(LOCALE[lang] || 'it-IT', { style: 'currency', currency: m.currency || 'EUR' }).format(m.amount) } catch { return `${m.amount.toFixed(2)} ${m.currency}` }
}
const fmtDate = (iso: string | null, lang: string, tz: string) => {
  if (!iso) return ''
  try { return new Intl.DateTimeFormat(LOCALE[lang] || 'it-IT', { day: 'numeric', month: 'long', year: 'numeric', timeZone: tz }).format(new Date(iso)) } catch { return iso.slice(0, 10) }
}

/** The card the verified customer sees: status, products with photos, total, date, carrier, "Segui il pacco". */
export function orderCard(o: Order, lang: string, tz: string) {
  const T = tx(lang)
  const st = statusOf(o)
  return {
    title: fill(T.title, { name: o.name }), status: T[st], status_key: st, detail: T[`d_${st}`],
    date: fill(T.date, { date: fmtDate(o.created_at, lang, tz) }), total_label: T.total, total: fmtMoney(o.total, lang),
    lines: o.lines.slice(0, 12).map((l) => ({ title: l.title, variant: l.variant, qty: l.qty, image: l.image })),
    carrier_label: T.carrier, carrier: o.shipment?.carrier || '', eta_label: T.eta, eta: o.shipment?.eta ? fmtDate(o.shipment.eta, lang, tz) : '',
    track_label: T.track, track_url: st === 'cancelled' ? null : o.shipment?.url || null,
  }
}
/** What the assistant may know once the customer is verified: the status, no number, email or tracking code. */
export const orderForModel = (o: Order, lang: string, tz: string) => {
  const c = orderCard(o, lang, tz)
  return { status: c.status, detail: c.detail, ordered: c.date, products: c.lines.map((l) => `${l.qty} × ${l.title}${l.variant ? ` (${l.variant})` : ''}`), carrier: c.carrier || undefined, expected_delivery: c.eta || undefined, tracking_link: c.track_url ? 'sì, nel pulsante della scheda' : 'no' }
}
export const shownText = (lang: string) => tx(lang).shown

// ------------------------------------------------------------------ the checks
export type OrderCtx = { sb: any; client: any; row: { id: string; kind: string; config: any }; provider: ShopProvider; conn: ShopConn; convId: string; isTest: boolean }

function log(c: OrderCtx, operation: 'order_code' | 'order_view', ok: boolean, line: string, error: string | null = null) {
  if (c.isTest) return
  const now = new Date().toISOString()
  c.sb.from('wa_action_runs').insert({
    client_id: c.client.id, action_id: c.row.id, kind: c.row.kind, operation, conversation_id: c.convId, status: ok ? 'done' : 'failed',
    summary: { title: operation === 'order_code' ? 'Stato ordine: codice' : 'Stato ordine mostrato', lines: [line] }, input: {}, result: null,
    error, decided_at: now, finished_at: now,
  }).then(({ error: e }: any) => { if (e) console.error('order log', e.message) })
}

/** Background work that must not change how long the answer takes (the email is sent only when the order exists). */
const later = (p: Promise<unknown>) => {
  const rt = (globalThis as any).EdgeRuntime
  if (rt?.waitUntil) rt.waitUntil(p.catch((e) => console.error('order code mail', e?.message)))
  else p.catch((e) => console.error('order code mail', e?.message))
}

/** Step 2: the same answer whatever the details are. */
export async function startCheck(c: OrderCtx, emailIn: string, numberIn: string, lang: string): Promise<{ ok: true; check_id: string } | { ok: false; reason: 'invalid' | 'too_many' | 'email_off' | 'unavailable' }> {
  const email = String(emailIn || '').trim().toLowerCase().slice(0, 254)
  const number = String(numberIn || '').trim().slice(0, 40)
  if (!isEmail(email) || !/^#?[A-Za-z0-9-]{1,30}$/.test(number)) return { ok: false, reason: 'invalid' }
  if (!emailStatus().configured) return { ok: false, reason: 'email_off' }
  const emailHash = await sha(`${c.client.id}:${email}`)
  const count = async (col: string, val: string, min: number) => (await c.sb.from('wa_order_checks').select('id', { count: 'exact', head: true }).eq(col, val).gt('created_at', since(min))).count || 0
  if (await count('conversation_id', c.convId, 15) >= 3 || await count('email_hash', emailHash, 60) >= 3 || await count('client_id', c.client.id, 60) >= 60) return { ok: false, reason: 'too_many' }
  let ref: string | null = null
  try { ref = c.provider.findOrder ? await c.provider.findOrder(c.conn, number, email) : null }
  catch (e) {
    const err = e instanceof ShopError ? `${e.code}: ${e.message}` : (e as Error).message
    log(c, 'order_code', false, 'Negozio non raggiungibile', err)
    return { ok: false, reason: 'unavailable' }
  }
  const code = sixDigits()
  const id = crypto.randomUUID()
  // no match: a check whose code nobody has (random), so the next step fails exactly like a wrong code
  const codeHash = await sha(`${id}:${ref ? code : crypto.randomUUID()}`)
  const { error } = await c.sb.from('wa_order_checks').insert({
    id, client_id: c.client.id, action_id: c.row.id, conversation_id: c.convId, email_hash: emailHash, order_ref: ref, code_hash: codeHash,
    expires_at: new Date(Date.now() + CODE_TTL_MIN * 60_000).toISOString(),
  })
  if (error) { console.error('order check', error.message); return { ok: false, reason: 'unavailable' } }
  if (ref) later(mailCode(c.client, email, code, lang))
  // the registry says only that a code was asked for (not whether the order exists, not the email, not the number)
  log(c, 'order_code', true, 'Codice chiesto dal cliente')
  return { ok: true, check_id: id }
}

/** Step 3: the right code, in time, for this conversation. */
export async function verifyCheck(c: OrderCtx, checkId: string, codeIn: string): Promise<{ ok: true } | { ok: false; reason: 'wrong' | 'too_many' }> {
  const code = String(codeIn || '').replace(/\D/g, '').slice(0, 6)
  if (!/^[0-9a-f-]{36}$/i.test(checkId)) return { ok: false, reason: 'wrong' }
  const { data: ch } = await c.sb.from('wa_order_checks').select('*').eq('id', checkId).maybeSingle()
  if (!ch || ch.client_id !== c.client.id || ch.conversation_id !== c.convId || ch.verified_at) return { ok: false, reason: 'wrong' }
  if (ch.attempts >= MAX_ATTEMPTS) return { ok: false, reason: 'too_many' }
  await c.sb.from('wa_order_checks').update({ attempts: ch.attempts + 1 }).eq('id', ch.id)
  const good = code.length === 6 && new Date(ch.expires_at).getTime() > Date.now() && !!ch.order_ref && (await sha(`${ch.id}:${code}`)) === ch.code_hash
  if (!good) return { ok: false, reason: ch.attempts + 1 >= MAX_ATTEMPTS ? 'too_many' : 'wrong' }
  await c.sb.from('wa_order_checks').update({ verified_at: new Date().toISOString() }).eq('id', ch.id)
  log(c, 'order_view', true, 'Cliente verificato con il codice, ordine mostrato')
  return { ok: true }
}

/** The verified check of this conversation still in its window (the card, the assistant's "it is on its way"). */
export async function verifiedCheck(sb: any, clientId: string, convId: string | null, checkId?: string) {
  if (!convId) return null
  let q = sb.from('wa_order_checks').select('id,order_ref,verified_at').eq('client_id', clientId).eq('conversation_id', convId).not('verified_at', 'is', null).gt('verified_at', since(VERIFIED_FOR_MIN))
  if (checkId) q = q.eq('id', checkId)
  const { data } = await q.order('verified_at', { ascending: false }).limit(1).maybeSingle()
  return data?.order_ref ? data : null
}

async function mailCode(client: any, email: string, code: string, lang: string) {
  const T = tx(lang)
  const look = businessLook(client, {})
  const business = look.name
  const m = {
    lang, preheader: fill(T.s_intro, { business }), title: T.s_title, intro: fill(T.s_intro, { business }),
    code: { label: T.s_code, value: code }, paras: [fill(T.s_exp, { min: CODE_TTL_MIN })], footer: fill(T.s_foot, { business }),
  }
  await sendEmail([email], fill(T.s_sub, { business, code }), bizHtml(m, look), bizText(m, look), [], { from: senderFor(client, {}).from, replyTo: mailSettings(client, {}).replyTo })
}

/** Emails, order numbers and 6-digit codes written in the chat, hidden from the model when this feature is on. */
export function hidePrivate(text: string) {
  return String(text || '')
    .replace(/[^\s@<>"()]{1,64}@[^\s@<>"()]{1,190}\.[a-z]{2,24}/gi, '[email nascosta]')
    .replace(/(^|[^\w])#\s?\d{3,}\b/g, '$1[numero d’ordine nascosto]')
    .replace(/(ordine|order|bestellung|commande|pedido)(\s*(n\.?|nr\.?|numero|number|nummer|num[ée]ro|n[úu]mero|no\.?))?\s*:?\s*\d{3,}\b/gi, '$1 [numero nascosto]')
    .replace(/\b\d{6}\b/g, '[codice nascosto]')
}
