// deno-lint-ignore-file no-explicit-any
import { admin, json, err, CORS, emailStatus, EmailNotConfigured, requireClientAccess, requireServiceRole } from '../_shared/common.ts'
import { reportEmailEnabled, reportRecipients, sendReport } from '../_shared/report.ts'

/**
 * Sends a report by email, with the PDF attached. Only with the internal switch REPORT_EMAIL_ENABLED on (off for now).
 *  - { report_id } (members with access to the report's client): "Invia ora" / "Approva e invia ora". A draft is
 *    approved on the way; a report already sent goes out again only with { resend: true } (the panel asks first).
 *    Recipients: the report's own when chosen for it (recipients_custom), otherwise the client's current ones.
 *  - { mode: 'due' } (pg_cron with the service key, every 5 minutes, migration 0031): sends the scheduled reports whose
 *    time has come. Each is claimed first (status scheduled → sending), so a report never goes out twice.
 *  - { mode: 'status' } → { configured, from_configured, reason }: the panel explains why sending cannot work yet.
 * Email not configured → 503 { code: 'email_not_configured', error }, and the report keeps its status.
 */
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  let b: any
  try { b = await req.json() } catch { return err('JSON non valido') }
  if (b.mode === 'status') return json({ ...emailStatus(), enabled: reportEmailEnabled() })
  // sending is behind an internal switch, off for now (REPORT_EMAIL_ENABLED): reports are downloaded as PDF
  if (!reportEmailEnabled()) {
    if (b.mode === 'due') return json({ ok: true, skipped: 'invio dei report disattivato' })
    return json({ error: 'L’invio dei report via email è disattivato: scarica il PDF.', code: 'email_disabled' }, 403)
  }
  const sb = admin()

  if (b.mode === 'due') {
    const denied = requireServiceRole(req)
    if (denied) return denied
    if (!emailStatus().configured) return json({ ok: true, skipped: 'email non configurata' })
    const { data: claimed } = await sb.from('wa_reports').update({ status: 'sending', error: null })
      .eq('status', 'scheduled').lte('scheduled_at', new Date().toISOString()).select('*, client:wa_clients(*)')
    const results: any[] = []
    for (const r of claimed || []) {
      try {
        if (!reportRecipients(r, r.client).length) throw new Error('Nessun destinatario: aggiungili nel report o in Impostazioni → Report')
        await sendReport(sb, r, r.client)
        results.push({ report: r.id, sent: true })
      } catch (e) {
        await sb.from('wa_reports').update({ status: 'error', error: `Invio programmato non riuscito: ${(e as Error).message}` }).eq('id', r.id)
        results.push({ report: r.id, error: (e as Error).message })
      }
    }
    return json({ ok: true, results })
  }

  const { data: report } = await sb.from('wa_reports').select('*, client:wa_clients(*)').eq('id', b.report_id).maybeSingle()
  if (!report) return err('Report non trovato', 404)
  const denied = await requireClientAccess(req, report.client_id)
  if (denied) return denied
  if (report.status === 'sending') return err('Il report è in invio proprio ora: aspetta qualche secondo e ricarica la pagina', 409)
  if (report.status === 'sent' && !b.resend) return err('Questo report è già stato inviato. Per rimandarlo conferma l’invio di nuovo.', 409)
  if (!reportRecipients(report, report.client).length) return json({ error: 'Mancano i destinatari: aggiungine almeno uno nel report (o in Impostazioni → Report).', code: 'no_recipients' }, 400)
  const status = emailStatus()
  if (!status.configured) return json({ error: status.reason, code: 'email_not_configured' }, 503)
  const before = report.status
  // claimed like the scheduled ones, so a scheduled send and "Invia ora" cannot both go out
  const claim = (extra: any) => sb.from('wa_reports').update({ status: 'sending', error: null, ...extra }).eq('id', report.id).eq('status', before).select('id')
  let { data: lock, error: lockErr } = await claim(report.approved_at ? {} : { approved_at: new Date().toISOString() })
  if (lockErr && /approved_at/.test(lockErr.message)) ({ data: lock } = await claim({})) // before migration 0031
  if (!lock?.length) return err('Il report è cambiato nel frattempo: ricarica la pagina e riprova', 409)
  try {
    await sendReport(sb, report, report.client)
    return json({ ok: true })
  } catch (e) {
    if (e instanceof EmailNotConfigured) {
      await sb.from('wa_reports').update({ status: before }).eq('id', report.id)
      return json({ error: (e as Error).message, code: 'email_not_configured' }, 503)
    }
    await sb.from('wa_reports').update({ status: before === 'sent' ? 'sent' : 'error', error: (e as Error).message }).eq('id', report.id)
    return err((e as Error).message, 500)
  }
})
