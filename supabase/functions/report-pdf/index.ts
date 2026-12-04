// deno-lint-ignore-file no-explicit-any
import { admin, err, CORS, requireClientAccess } from '../_shared/common.ts'
import { pdfFileName, renderReportPdf, reportBrand } from '../_shared/report-pdf.ts'

/**
 * Report → PDF (members with access to the report's client). POST { report_id, subject?, body_md? }
 * subject / body_md: the text being edited in the panel, for the preview (nothing is saved). Returns application/pdf,
 * the same file that send-report attaches to the email.
 */
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  let b: any
  try { b = await req.json() } catch { return err('JSON non valido') }
  const sb = admin()
  const { data: report } = await sb.from('wa_reports').select('*, client:wa_clients(*)').eq('id', b.report_id).maybeSingle()
  if (!report) return err('Report non trovato', 404)
  const denied = await requireClientAccess(req, report.client_id)
  if (denied) return denied
  const view = {
    ...report,
    ...(typeof b.subject === 'string' ? { subject: b.subject } : {}),
    ...(typeof b.body_md === 'string' ? { body_md: b.body_md } : {}),
  }
  try {
    const pdf = await renderReportPdf(view, report.client, await reportBrand(report.client))
    const name = pdfFileName(report, report.client)
    return new Response(pdf, {
      headers: {
        ...CORS, 'Content-Type': 'application/pdf', 'Cache-Control': 'no-store',
        'Content-Disposition': `inline; filename="${name}"`, 'Access-Control-Expose-Headers': 'Content-Disposition',
      },
    })
  } catch (e) {
    console.error('report pdf', e)
    return err(`PDF non generato: ${(e as Error).message}`, 500)
  }
})
