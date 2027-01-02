// deno-lint-ignore-file no-explicit-any
import { admin, json, err, CORS, requireClientAccess, emailStatus } from '../_shared/common.ts'
import { checkCalendar, GcalError, serviceAccount } from '../_shared/actions/gcal.ts'
import { ownerCancel, previewSlots, settings } from '../_shared/actions/booking.ts'
import { saveSecret, secretsConfigured } from '../_shared/actions/secrets.ts'
import { customerMail, mailSettings, nt, ownerMail, sampleBooking, senderFor } from '../_shared/actions/mail.ts'
import { sendEmail, requireServiceRole, getUser } from '../_shared/common.ts'
import { accountLang } from '../_shared/langs.ts'
import { assistantLang, tm } from '../_shared/mail-texts.ts'
import { EVENTS, endpointsOf, payloadOf, redeliver, retryDue, rotateKey, sampleData, sendTest } from '../_shared/actions/events.ts'
import { draftFromText, itemsOf, sayWith, testItem, type ApiItem } from '../_shared/actions/api.ts'
import { exchange, forgetToken, normalizeShop, ordersAccess, shopifyProvider } from '../_shared/actions/commerce/shopify.ts'
import { connOf, productsBlock } from '../_shared/actions/commerce/action.ts'
import { capabilitiesOf, sellable, ShopError } from '../_shared/actions/commerce/types.ts'

/**
 * Impostazioni › Azioni (members with access to the client). The configuration itself is saved by the app in
 * wa_actions (RLS); this function does what needs the server:
 *  - info           { client_id }                              → service account address to share the calendar with,
 *                                                                  whether emails and encrypted credentials are set up
 *  - check          { client_id, calendar_id }                 → reads the calendar and writes/deletes a test event
 *  - preview        { client_id, service_id? }                 → next 7 days of free times, as the assistant sees them
 *  - cancel_booking { client_id, booking_id }                  → the owner cancels an appointment (calendar included)
 *  - mail_preview   { client_id, mail: { from_name, reply_to } } → the booking emails as they would leave (unsaved values
 *                                                                  included): customer confirmation and owner notification
 *  - mail_test      { client_id, to, mail }                      → sends both to one address, with a sample booking
 *  - secrets        { client_id, kind }                        → which credentials are saved (name, hint, date), never values
 *  - webhook_key    { client_id, endpoint_id }                 → creates / replaces an endpoint's signing key, returned once
 *  - webhook_test   { client_id, endpoint_id?, event? }        → sends a test event now and waits for the answer
 *  - webhook_resend { client_id, delivery_id }                 → "Invia di nuovo"
 *  - webhook_samples {}                                         → example data of every event
 *  - webhook_retry  (service role, job wa_webhook_retries)     → tries again the failed deliveries whose time has come
 *  - api_test       { client_id, item, sample, secret?, confirm_write?, question? } → calls a draft API action with
 *                                                                  sample data: answer, fields, what the assistant would say
 *  - api_says       { client_id, item: { name, when, mode }, fields: { label: value }, question? } → the example answer
 *                                                                  of Prova, again at every tick (no call to the system)
 *  - api_draft      { client_id, text, goal }                  → "Incolla e ci pensiamo noi": a draft of the guided form
 *                                                                  (keys are removed before the model reads the text)
 *  - shop_connect   { client_id, shop, auth: 'client_credentials' | 'token', app_client_id?, secret? } → Shopify: tries
 *                                                                  the credentials, reads the shop and its permissions,
 *                                                                  saves them (secret encrypted) in wa_actions 'shopify'
 *                                                                  (switched on only by the app's "Salva")
 *  - shop_check     { client_id }                              → reads the shop with the saved credentials
 *  - shop_search    { client_id, keywords?, max_price? }       → a search as the assistant would do it, with its cards
 *  - shop_orders_check { client_id }                           → Stato degli ordini: read_orders, read_all_orders and the
 *                                                                order email (protected customer data) really granted
 *  - shop_disconnect { client_id }                             → switches off and deletes the credentials (registry kept)
 *  - set_secret     { client_id, action_id, name, value }      → stores an encrypted credential (API keys of the actions)
 *  - delete_secret  { client_id, action_id, name }
 * Deploy: supabase functions deploy actions
 */
const GCAL_HELP: Record<string, string> = {
  not_configured: 'Il collegamento con Google Calendar non è ancora configurato sulla piattaforma (segreto GOOGLE_SERVICE_ACCOUNT_JSON).',
  no_access: 'Non riesco ad aprire il calendario: controlla l’ID e di averlo condiviso con l’indirizzo dell’account di servizio.',
  read_only: 'Il calendario è condiviso in sola lettura: nella condivisione scegli “Apportare modifiche agli eventi”.',
  unavailable: 'Google Calendar non risponde in questo momento: riprova tra poco.',
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  let b: any
  try { b = await req.json() } catch { return err('JSON non valido') }
  // the scheduler's job, no client: webhooks to try again
  if (b?.mode === 'webhook_retry') {
    const denied = requireServiceRole(req)
    if (denied) return denied
    try { return json(await retryDue(admin())) } catch (e) { console.error(e); return err((e as Error).message, 500) }
  }
  if (b?.mode === 'webhook_samples') return json({ events: EVENTS.map((e) => ({ ...e, payload: payloadOf(e.type, { id: '00000000-0000-4000-8000-000000000000', name: 'Il tuo assistente' }, sampleData(e.type), { id: 'evt_esempio', test: false }) })) })
  const denied = await requireClientAccess(req, b?.client_id)
  if (denied) return denied
  const sb = admin()
  try {
    const { data: client } = await sb.from('wa_clients').select('*').eq('id', b.client_id).single()
    if (!client) return err('Cliente non trovato', 404)
    const action = async (kind = 'booking') => {
      const { data, error } = await sb.from('wa_actions').select('*').eq('client_id', client.id).eq('kind', kind).maybeSingle()
      if (error) throw Object.assign(new Error('Esegui la migrazione 0036_actions.sql per usare le azioni'), { status: 500 })
      return data
    }
    switch (b.mode) {
      case 'info':
        return json({ service_account: serviceAccount()?.client_email || null, email: emailStatus(), secrets: secretsConfigured() })
      case 'check': {
        const id = String(b.calendar_id || '').trim()
        if (!id) return err('Inserisci l’ID del calendario')
        try {
          const r = await checkCalendar(id)
          return json({ ok: true, ...r })
        } catch (e) {
          if (e instanceof GcalError) return json({ ok: false, code: e.code, message: GCAL_HELP[e.code], detail: e.message })
          throw e
        }
      }
      case 'preview': {
        const row = await action()
        if (!row) return err('Salva prima la configurazione')
        const cfg = settings(row, client)
        if (!cfg.calendarId) return err('Manca l’ID del calendario')
        try { return json(await previewSlots(sb, client, row, b.service_id)) }
        catch (e) { if (e instanceof GcalError) return json({ error: GCAL_HELP[e.code], code: e.code }, 200); throw e }
      }
      case 'cancel_booking': {
        const row = await action()
        if (!row) return err('Azione non trovata', 404)
        return json(await ownerCancel(sb, client, row, String(b.booking_id || '')))
      }
      case 'mail_preview':
      case 'mail_test': {
        const row = await action()
        const config = { ...(row?.config || {}), mail: { ...(row?.config?.mail || {}), from_name: String(b.mail?.from_name ?? row?.config?.mail?.from_name ?? '').slice(0, 70), reply_to: String(b.mail?.reply_to ?? row?.config?.mail?.reply_to ?? '').slice(0, 300) }, ...(b.notify_email != null ? { notify_email: String(b.notify_email).slice(0, 300) } : {}) }
        // the customer's email in the assistant's language, the owner's in the language of whoever is looking
        const lang = assistantLang(client)
        const me = await getUser(req).catch(() => null)
        const ownLang = me ? accountLang((me as any).user_metadata) : lang
        const sample = sampleBooking(config, config.timezone || client.timezone || 'Europe/Rome')
        const cust = customerMail('booked', sample, client, config, lang)
        const ownCust = customerMail('booked', sample, client, config, ownLang)
        const notice = { subject: nt('n_booked_subject'), title: nt('n_booked_title', { customer: sample.customer_name, service: sample.service_name }), lines: [nt('n_when', { when: ownCust.subject.split(': ').slice(1).join(': ') }), nt('n_who', { who: `${sample.customer_name} · ${sample.customer_contact}` }), nt('n_code', { code: sample.code })], replyTo: sample.customer_contact }
        const own = ownerMail(notice, client, config, true, ownLang)
        const ms = mailSettings(client, config)
        const sender = senderFor(client, config)
        if (b.mode === 'mail_preview') {
          return json({ from: sender.from, from_name: sender.name, address: sender.address, reply_to: ms.replyTo, notify_to: ms.notifyTo, email: emailStatus(), customer: { subject: cust.subject, html: cust.html }, owner: { subject: own.subject, html: own.html } })
        }
        const to = String(b.to || '').trim()
        if (!/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$/.test(to)) return err('Indirizzo email non valido')
        if (!emailStatus().configured) return err(emailStatus().reason || 'L’invio delle email non è configurato', 503)
        await sendEmail([to], `${tm(lang, 'n_test')} ${cust.subject}`, cust.html, cust.text, cust.attachments, { from: sender.from, replyTo: ms.replyTo })
        await sendEmail([to], `${tm(ownLang, 'n_test')} ${own.subject}`, own.html, own.text, [], { from: sender.from, replyTo: [sample.customer_contact] })
        return json({ ok: true, from: sender.from, reply_to: ms.replyTo })
      }
      case 'secrets': {
        const kind = String(b.kind || '')
        const row = await action(kind)
        if (!row) return json({ secrets: [], configured: secretsConfigured() })
        const { data } = await sb.from('wa_action_secrets').select('name,hint,updated_at').eq('action_id', row.id)
        return json({ secrets: data || [], configured: secretsConfigured() })
      }
      case 'webhook_key': {
        const row = await action('webhook')
        const ep = endpointsOf(row).find((e) => e.id === b.endpoint_id)
        if (!row || !ep) return err('Salva prima l’indirizzo', 404)
        if (!secretsConfigured()) return err('Le chiavi di firma non sono ancora attive sulla piattaforma (segreto ACTIONS_SECRET_KEY)', 503)
        return json({ key: await rotateKey(sb, row.id, ep.id) })
      }
      case 'webhook_test': {
        const row = await action('webhook')
        if (!row || !endpointsOf(row).length) return json({ ok: false, code: 'none', results: [] })
        const results = await sendTest(sb, client, row, { endpointId: b.endpoint_id, type: b.event })
        if (!results.length) return json({ ok: false, code: 'none', results })
        return json({ ok: results.every((r) => r.ok), code: results.every((r) => r.ok) ? null : 'failed', results })
      }
      case 'webhook_resend':
        return json(await redeliver(sb, client, String(b.delivery_id || '')))
      case 'api_test': {
        const row = await action('api')
        const raw = b.item && typeof b.item === 'object' ? b.item : itemsOf(row).find((i) => i.id === b.item_id)
        if (!raw) return err('Azione non trovata', 404)
        const item = { ...raw, id: /^[a-z0-9]{4,20}$/.test(String(raw.id)) ? raw.id : 'draft' } as ApiItem
        const sample = b.sample && typeof b.sample === 'object' ? b.sample : {}
        return json(await testItem(sb, client, row, item, sample, { secret: typeof b.secret === 'string' ? b.secret.slice(0, 4000) : undefined, confirmWrite: b.confirm_write === true, question: typeof b.question === 'string' ? b.question.slice(0, 300) : undefined }))
      }
      case 'api_says': {
        const it = b.item && typeof b.item === 'object' ? b.item : {}
        const fields = Object.fromEntries(Object.entries(b.fields && typeof b.fields === 'object' ? b.fields : {}).slice(0, 30)
          .map(([k, v]) => [String(k).slice(0, 60), String(v ?? '').slice(0, 300)]).filter(([, v]) => v))
        const says = await sayWith(client, { name: String(it.name || '').slice(0, 80), when: String(it.when || '').slice(0, 500), mode: it.mode === 'write' ? 'write' : 'read' }, fields, typeof b.question === 'string' ? b.question : undefined)
        return json({ says })
      }
      case 'api_draft': {
        const text = String(b.text || '').trim()
        if (text.length < 10) return err('Incolla un esempio di chiamata o un pezzo di documentazione')
        try { return json(await draftFromText(client, text, String(b.goal || ''))) }
        catch (e) { console.error('api draft', (e as Error).message); return json({ ok: false, code: 'model' }) }
      }
      case 'shop_connect': {
        const shop = normalizeShop(String(b.shop || ''))
        if (!shop) return json({ ok: false, code: 'bad_shop' })
        if (!secretsConfigured()) return json({ ok: false, code: 'secrets_off' })
        const auth = b.auth === 'token' ? 'token' : 'client_credentials'
        const appId = String(b.app_client_id || '').trim().slice(0, 200)
        const before = await action('shopify')
        const sameShop = before?.config?.shop === shop && before?.config?.auth === auth && (auth === 'token' || before?.config?.app_client_id === appId)
        // the secret typed now, or the saved one when only the shop is checked again
        let secret = String(b.secret || '').trim().slice(0, 4000)
        const secretName = auth === 'token' ? 'access_token' : 'client_secret'
        if (!secret && sameShop && before) secret = (await connOf(sb, before).secret()) || ''
        if (!secret || (auth === 'client_credentials' && !appId)) return json({ ok: false, code: 'missing' })
        if (auth === 'token' && !/^shp(at|ca|pa)_[A-Za-z0-9]{16,}$/.test(secret)) return json({ ok: false, code: 'bad_token' })
        try {
          if (auth === 'client_credentials') await exchange(shop, appId, secret) // clear words for a wrong id or secret
          const tempId = `check:${client.id}`
          forgetToken(tempId)
          const info = await shopifyProvider.info({ actionId: tempId, config: { shop, auth, app_client_id: appId }, secret: async () => secret })
          forgetToken(tempId)
          if (!info.scopes.includes('read_products') && info.scopes.length) return json({ ok: false, code: 'scope', info: { scopes: info.scopes } })
          const config = {
            ...(before?.config || {}), shop, auth, app_client_id: auth === 'token' ? null : appId,
            shop_name: info.name, shop_url: info.url, currency: info.currency, scopes: info.scopes, password: info.password === true, connected_at: new Date().toISOString(),
          }
          const { data: row, error } = await sb.from('wa_actions').upsert({ client_id: client.id, kind: 'shopify', enabled: !!before?.enabled, config, updated_at: new Date().toISOString() }, { onConflict: 'client_id,kind' }).select('*').single()
          if (error) throw new Error(error.message)
          await saveSecret(sb, row.id, secretName, secret)
          await sb.from('wa_action_secrets').delete().eq('action_id', row.id).eq('name', auth === 'token' ? 'client_secret' : 'access_token')
          forgetToken(row.id)
          const extra = info.scopes.filter((x) => x !== 'read_products')
          return json({ ok: true, info: { name: info.name, url: info.url, currency: info.currency, scopes: info.scopes, extra }, row })
        } catch (e) {
          if (e instanceof ShopError) return json({ ok: false, code: e.code, detail: e.message })
          throw e
        }
      }
      case 'shop_orders_check': {
        const row = await action('shopify')
        if (!row?.config?.shop) return json({ ok: false, code: 'none' })
        try {
          const a = await ordersAccess(connOf(sb, row))
          return json({ ok: a.read_orders && a.email !== 'missing', access: a, email_configured: emailStatus().configured })
        } catch (e) {
          if (e instanceof ShopError) return json({ ok: false, code: e.code, detail: e.message })
          throw e
        }
      }
      case 'shop_check':
      case 'shop_search': {
        const row = await action('shopify')
        if (!row?.config?.shop) return json({ ok: false, code: 'none' })
        const conn = connOf(sb, row)
        try {
          if (b.mode === 'shop_check') {
            const info = await shopifyProvider.info(conn)
            if (!info.scopes.includes('read_products') && info.scopes.length) return json({ ok: false, code: 'scope', info: { scopes: info.scopes } })
            // the same rule as the chat (commerce/types.ts sellable): published on the Online Store, with stock
            const { products } = await shopifyProvider.search(conn, { limit: 30 })
            const cap = capabilitiesOf(row.config)
            // the notice in the app follows the shop: opened (or closed again) since it was connected
            if (info.password !== undefined && (row.config?.password === true) !== info.password) {
              await sb.from('wa_actions').update({ config: { ...(row.config || {}), password: info.password } }).eq('id', row.id)
            }
            return json({ ok: true, info: { name: info.name, url: info.url, password: info.password === true, plan: info.plan || '', orders_maybe_off: !info.partner && /trial|inactive|paused|frozen|cancel|prova/i.test(info.plan || ''), scopes: info.scopes, extra: info.scopes.filter((x) => !['read_products', ...(capabilitiesOf(row.config).orders ? ['read_orders', 'read_all_orders'] : [])].includes(x)), seen: products.length, online: products.filter((p) => p.on_sale).length, available: products.filter((p) => p.on_sale && p.available).length, sellable: products.filter((p) => sellable(p, cap)).length } })
          }
          const max = Number(b.max_price)
          const { shop, products, alternatives } = await shopifyProvider.search(conn, { keywords: String(b.keywords || '').slice(0, 200), max_price: Number.isFinite(max) && max > 0 ? max : null, limit: 24 })
          const cap = capabilitiesOf(row.config)
          const out = products.filter((p) => sellable(p, cap)).slice(0, 4)
          const alt = out.length ? [] : (alternatives || []).filter((p) => sellable(p, cap)).slice(0, 4)
          return json({ ok: true, block: productsBlock(out.length ? out : alt, shop, 'it'), found: out.length, alternatives: alt.length })
        } catch (e) {
          if (e instanceof ShopError) return json({ ok: false, code: e.code, detail: e.message })
          throw e
        }
      }
      case 'shop_disconnect': {
        const row = await action('shopify')
        if (!row) return json({ ok: true })
        await sb.from('wa_action_secrets').delete().eq('action_id', row.id)
        const { shop: _s, app_client_id: _a, scopes: _sc, connected_at: _c, ...keep } = row.config || {}
        await sb.from('wa_actions').update({ enabled: false, config: keep, updated_at: new Date().toISOString() }).eq('id', row.id)
        forgetToken(row.id)
        return json({ ok: true })
      }
      case 'set_secret':
      case 'delete_secret': {
        const { data: row } = await sb.from('wa_actions').select('id,client_id').eq('id', b.action_id).eq('client_id', client.id).maybeSingle()
        if (!row) return err('Azione non trovata', 404)
        const name = String(b.name || '')
        if (!/^[a-z][a-z0-9_]{1,40}$/.test(name)) return err('Nome della credenziale non valido')
        if (b.mode === 'delete_secret') { await sb.from('wa_action_secrets').delete().eq('action_id', row.id).eq('name', name); return json({ ok: true }) }
        if (!secretsConfigured()) return err('Le credenziali cifrate non sono ancora attive sulla piattaforma (segreto ACTIONS_SECRET_KEY)', 503)
        const value = String(b.value || '')
        if (!value || value.length > 8000) return err('Valore mancante o troppo lungo')
        await saveSecret(sb, row.id, name, value)
        return json({ ok: true })
      }
      default: return err('mode sconosciuto')
    }
  } catch (e) {
    console.error(e)
    return err((e as Error).message || 'Errore interno', (e as any).status || 500)
  }
})
