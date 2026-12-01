// deno-lint-ignore-file no-explicit-any
import { sendEmail } from './common.ts'
import { emailHtml, mdToEmailHtml } from './email.ts'

const day = (d: string) => (d ? new Date(`${d}T12:00:00Z`).toLocaleDateString('it-CH', { day: 'numeric', month: 'long', year: 'numeric' }) : '')

/** Sends an approved report (Sardesk email layout, the markdown body rendered in it; plain-text version = markdown). */
export async function sendReport(sb: any, report: any, client: any) {
  const period = report.period_start && report.period_end ? `${day(report.period_start)} – ${day(report.period_end)}` : ''
  const html = emailHtml({
    preheader: `Come è andato l’assistente di ${client.name}${period ? `, ${period}` : ''}.`,
    title: `Report dell’assistente${period ? `: ${period}` : ''}`,
    brandSuffix: client.name,
    body: [],
    extra: mdToEmailHtml(report.body_md || ''),
    width: 680,
    footer: `Report generato automaticamente da Sardesk per ${String(client.name).replace(/</g, '&lt;')}. Ricevi questa email perché sei tra i destinatari dei report.`,
  })
  await sendEmail(report.recipients, report.subject, html, report.body_md)
  await sb.from('wa_reports').update({ status: 'sent', sent_at: new Date().toISOString() }).eq('id', report.id)
}
