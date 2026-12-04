// deno-lint-ignore-file no-explicit-any
import { sendEmail } from './common.ts'
import { emailHtml, figuresEmailHtml, mdToEmailHtml } from './email.ts'
import { keyFigures, pdfFileName, periodLabel, renderReportPdf, reportBrand } from './report-pdf.ts'

/**
 * Sends an approved report: the email shows the same content and look as the PDF (client's logo and colour when set in
 * wa_clients.report_brand, key figures, the report text) and carries the PDF as an attachment (report-pdf.ts, the
 * same file the panel downloads). Plain-text version = markdown.
 */
export async function sendReport(sb: any, report: any, client: any) {
  const tz = client?.timezone || 'Europe/Rome'
  const period = periodLabel(report, tz)
  const brand = await reportBrand(client)
  const custom = !!(client?.report_brand?.color || client?.report_brand?.logo_url)
  const pdf = await renderReportPdf(report, client, brand)
  const html = emailHtml({
    preheader: `Come è andato l’assistente di ${client.name}${period ? `, ${period}` : ''}. Il report completo è allegato in PDF.`,
    title: `Report dell’assistente${period ? `: ${period}` : ''}`,
    brandSuffix: client.name,
    brand: custom ? { name: client.name, logoUrl: brand.logo ? brand.logoUrl : null, color: client.report_brand?.color || null } : undefined,
    body: [],
    extra: figuresEmailHtml(keyFigures(report.stats), custom ? brand.color : null) + mdToEmailHtml(report.body_md || ''),
    width: 680,
    footer: `Report generato automaticamente da Sardesk per ${String(client.name).replace(/</g, '&lt;')}. In allegato la versione PDF. Ricevi questa email perché sei tra i destinatari dei report.`,
  })
  await sendEmail(report.recipients, report.subject, html, report.body_md, [{ filename: pdfFileName(report, client), content: pdf }])
  await sb.from('wa_reports').update({ status: 'sent', sent_at: new Date().toISOString() }).eq('id', report.id)
}
