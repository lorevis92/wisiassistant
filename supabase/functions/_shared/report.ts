// deno-lint-ignore-file no-explicit-any
import { sendEmail } from './common.ts'
import { emailHtml, figuresEmailHtml, mdToEmailHtml } from './email.ts'
import { brandV2, keyFigures, loadOrg, pdfFileName, periodLabel, reportBrand } from './report-pdf.ts'
import { renderReport } from './report-render.ts'
import { localeOf, validLang } from './langs.ts'
import { assistantLang, tm } from './mail-texts.ts'

/**
 * Internal switch for sending reports by email (secret REPORT_EMAIL_ENABLED = "true" on Supabase; off by default):
 * while off, reports are only downloaded as PDF; nothing is sent, neither by hand nor automatically nor when scheduled.
 * The panel has its own switch (VITE_REPORT_EMAIL on Vercel).
 */
export const reportEmailEnabled = () => ['true', '1', 'on'].includes(String(Deno.env.get('REPORT_EMAIL_ENABLED') || '').toLowerCase())

/**
 * Who receives a report: the ones chosen for this report (recipients_custom, migration 0031), otherwise the client's
 * current recipients (Impostazioni → Report). Before 0031 the list copied when the report was created was used, so a
 * report made while the client had none stayed without recipients.
 */
export function reportRecipients(report: any, client: any): string[] {
  const list = report?.recipients_custom ? report.recipients : client?.report_recipients
  return [...new Set((Array.isArray(list) ? list : []).map((s: any) => String(s || '').trim()).filter(Boolean))]
}

/**
 * Sends an approved report: the email shows the same content and look as the PDF (client's logo and colour when set in
 * wa_clients.report_brand, key figures, the report text) and carries the PDF as an attachment (report-pdf.ts, the
 * same file the panel downloads). Plain-text version = markdown.
 */
export async function sendReport(sb: any, report: any, client: any) {
  const tz = client?.timezone || 'Europe/Rome'
  // the email speaks the report's language (content.lang, the one it was generated in); reports made before the
  // languages keep the assistant's
  const lang = validLang(report?.content?.lang) ? report.content.lang : assistantLang(client)
  const period = periodLabel(report, tz, localeOf(lang))
  const org = await loadOrg(sb, client)
  const v2 = report?.content?.version === 2
  const brand = v2 ? await brandV2(client, org) : await reportBrand(client)
  const logoUrl = v2 ? (brand as any).emailLogoUrl : (brand as any).logo ? (brand as any).logoUrl : null
  const custom = !!(client?.report_brand?.color || logoUrl)
  const pdf = await renderReport(report, client, org)
  const html = emailHtml({
    lang,
    preheader: tm(lang, 'report_pre', { name: client.name, period: period ? `, ${period}` : '' }),
    title: `${tm(lang, 'report_title')}${period ? `: ${period}` : ''}`,
    brandSuffix: client.name,
    brand: custom ? { name: client.name, logoUrl, color: client.report_brand?.color || null } : undefined,
    body: [],
    extra: figuresEmailHtml(keyFigures(report.stats, lang), custom ? brand.color : null, lang) + mdToEmailHtml(report.body_md || ''),
    width: 680,
    footer: tm(lang, 'report_footer', { name: String(client.name).replace(/</g, '&lt;') }),
  })
  const to = reportRecipients(report, client)
  if (!to.length) throw new Error('Nessun destinatario')
  await sendEmail(to, report.subject, html, report.body_md, [{ filename: pdfFileName(report, client), content: pdf }])
  // the list it actually went to stays on the report; recipients_custom is untouched
  const done = { status: 'sent', sent_at: new Date().toISOString(), recipients: to, error: null }
  const { error } = await sb.from('wa_reports').update({ ...done, approved_at: report.approved_at || done.sent_at, scheduled_at: null }).eq('id', report.id)
  if (error) await sb.from('wa_reports').update(done).eq('id', report.id) // before migration 0031
  report.recipients = to
}
