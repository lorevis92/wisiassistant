// deno-lint-ignore-file no-explicit-any
import { admin, err, CORS, requireClientAccess } from '../_shared/common.ts'
import { loadOrg, pdfFileName } from '../_shared/report-pdf.ts'
import { renderReport } from '../_shared/report-render.ts'

/**
 * Report → PDF (members with access to the report's client). POST { report_id, subject?, body_md?, content? }
 * subject / body_md / content: the text being edited in the panel, for the preview (nothing is saved). The figures of
 * a sectioned report always come from the saved report: only content.text and the theme names / descriptions are taken
 * from the draft. Returns application/pdf,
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
    ...(report.content?.version === 2 && b.content && typeof b.content === 'object' ? { content: mergeDraft(report.content, b.content) } : {}),
  }
  try {
    const pdf = await renderReport(view, report.client, await loadOrg(sb, report.client))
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

/** Draft texts over the saved report: narrative texts and theme names / descriptions only, numbers untouched. */
function mergeDraft(saved: any, draft: any) {
  const text = { ...(saved.text || {}) }
  for (const k of Object.keys(text).concat(Object.keys(draft.text || {}))) if (typeof draft.text?.[k] === 'string') text[k] = draft.text[k].slice(0, 20000)
  let themes = saved.themes
  if (themes?.categories && Array.isArray(draft.themes?.categories)) {
    themes = { ...themes, categories: themes.categories.map((c: any, i: number) => {
      const d = draft.themes.categories[i] || {}
      return { ...c, name: typeof d.name === 'string' ? d.name.slice(0, 80) : c.name, description: typeof d.description === 'string' ? d.description.slice(0, 500) : c.description }
    }) }
  }
  // examples as edited in the panel (approval, summary, anonymisation): the same data the panel saves
  const examples = Array.isArray(draft.examples) ? draft.examples.slice(0, 10) : saved.examples
  return { ...saved, text, themes, examples }
}
