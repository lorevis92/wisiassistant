// deno-lint-ignore-file no-explicit-any
import { admin, json, err, CORS, emailStatus, EmailNotConfigured, requireClientAccess } from '../_shared/common.ts'
import { sendReport } from '../_shared/report.ts'

/**
 * Sends an approved report by email, with the PDF attached (members with access to the report's client). { report_id }
 * { mode: 'status' } → { configured, from_configured, reason }: the panel explains why "Invia" cannot work yet
 * instead of showing a generic error. Email not configured on send → 503 { code: 'email_not_configured', error }, and
 * the report keeps its status (no "error").
 */
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  let b: any
  try { b = await req.json() } catch { return err('JSON non valido') }
  if (b.mode === 'status') return json(emailStatus())
  const sb = admin()
  const { data: report } = await sb.from('wa_reports').select('*, client:wa_clients(*)').eq('id', b.report_id).maybeSingle()
  if (!report) return err('Report non trovato', 404)
  const denied = await requireClientAccess(req, report.client_id)
  if (denied) return denied
  if (!report.recipients?.length) return err('Nessun destinatario: impostali in Impostazioni → Report')
  const status = emailStatus()
  if (!status.configured) return json({ error: status.reason, code: 'email_not_configured' }, 503)
  try {
    await sendReport(sb, report, report.client)
    return json({ ok: true })
  } catch (e) {
    if (e instanceof EmailNotConfigured) return json({ error: (e as Error).message, code: 'email_not_configured' }, 503)
    await sb.from('wa_reports').update({ status: 'error', error: (e as Error).message }).eq('id', report.id)
    return err((e as Error).message, 500)
  }
})
