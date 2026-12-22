// deno-lint-ignore-file no-explicit-any
import { admin, json, err, CORS, requireClientAccess, emailStatus } from '../_shared/common.ts'
import { checkCalendar, GcalError, serviceAccount } from '../_shared/actions/gcal.ts'
import { ownerCancel, previewSlots, settings } from '../_shared/actions/booking.ts'
import { saveSecret, secretsConfigured } from '../_shared/actions/secrets.ts'
import { customerMail, mailSettings, ownerMail, sampleBooking, senderFor } from '../_shared/actions/mail.ts'
import { sendEmail } from '../_shared/common.ts'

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
 *  - set_secret     { client_id, action_id, name, value }      → stores an encrypted credential (future actions)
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
        const lang = ['it', 'en', 'de', 'fr'].includes(String(client.language || '').slice(0, 2)) ? String(client.language).slice(0, 2) : 'it'
        const sample = sampleBooking(config, config.timezone || client.timezone || 'Europe/Rome')
        const cust = customerMail('booked', sample, client, config, lang)
        const notice = { subject: 'Nuova prenotazione', title: `${sample.customer_name} ha prenotato ${sample.service_name}`, lines: [`Quando: ${cust.subject.split(': ').slice(1).join(': ')}`, `Cliente: ${sample.customer_name} · ${sample.customer_contact}`, `Codice: ${sample.code}`], replyTo: sample.customer_contact }
        const own = ownerMail(notice, client, config, true)
        const ms = mailSettings(client, config)
        const sender = senderFor(client, config)
        if (b.mode === 'mail_preview') {
          return json({ from: sender.from, from_name: sender.name, address: sender.address, reply_to: ms.replyTo, notify_to: ms.notifyTo, email: emailStatus(), customer: { subject: cust.subject, html: cust.html }, owner: { subject: own.subject, html: own.html } })
        }
        const to = String(b.to || '').trim()
        if (!/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$/.test(to)) return err('Indirizzo email non valido')
        if (!emailStatus().configured) return err(emailStatus().reason || 'L’invio delle email non è configurato', 503)
        await sendEmail([to], `[Prova] ${cust.subject}`, cust.html, cust.text, cust.attachments, { from: sender.from, replyTo: ms.replyTo })
        await sendEmail([to], `[Prova] ${own.subject}`, own.html, own.text, [], { from: sender.from, replyTo: [sample.customer_contact] })
        return json({ ok: true, from: sender.from, reply_to: ms.replyTo })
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
