// deno-lint-ignore-file no-explicit-any
import { admin, json, err, CORS, requireClientAccess, requireServiceRole } from '../_shared/common.ts'
import { reportEmailEnabled, reportRecipients, sendReport } from '../_shared/report.ts'
import { buildReportContent, periodVolume } from '../_shared/report-data.ts'
import { duePeriod } from '../_shared/periods.ts'
import { reportLang } from '../_shared/recipient-lang.ts'
import type { Lang } from '../_shared/langs.ts'

/**
 * Generates a report in sections (migration 0021) for a client and a period, as a draft to approve.
 *  - manual:    { client_id, period_start, period_end, kind }  (members with access to the client) → draft
 *               kind: monthly | quarterly | semiannual | annual | custom (the panel picks the period on the calendar)
 *  - volume:    { mode: 'volume', client_id, period_start, period_end } → { conversations, active_days, low }: the panel
 *               warns before generating a report on a period with little data
 *  - scheduled: { mode: 'scheduled' } (pg_cron with the service key) → for each client whose period ended yesterday
 *               (report_frequency: monthly | quarterly | semiannual | annual, plus the older weekly | biweekly) a draft,
 *               sent at once only when report_auto_send = true (approval logic unchanged).
 * The figures are counted from the period's data; the model writes the narrative and names the themes (report-data.ts).
 * Language: manual { lang } when chosen in the panel, otherwise report_settings.lang, otherwise the assistant's
 * language (the owner's when the assistant is on "auto"): recipient-lang.ts reportLang. Saved as content.lang, so a
 * report keeps its language; reports made before have none and stay in Italian.
 */
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  let b: any
  try { b = await req.json() } catch { b = {} }
  const denied = b.mode === 'scheduled' ? requireServiceRole(req) : await requireClientAccess(req, b.client_id)
  if (denied) return denied
  const sb = admin()

  if (b.mode === 'scheduled') {
    const { data: clients } = await sb.from('wa_clients').select('*').neq('report_frequency', 'none').neq('status', 'paused')
    const results: any[] = []
    const one = async (c: any) => {
      const today = todayIn(c.timezone)
      const due = duePeriod(c.report_frequency, today)
      const period = due ? { ...due, kind: c.report_frequency } : legacyDue(c, today)
      if (!period) return
      // one draft per client and period, even if the job runs twice
      const { data: exists } = await sb.from('wa_reports').select('id').eq('client_id', c.id).eq('period_start', period.start).eq('period_end', period.end).limit(1)
      if (exists?.length) return
      try {
        const report = await buildReport(sb, c, period.start, period.end, period.kind, await reportLang(sb, c))
        // automatic sending only with the email switch on (REPORT_EMAIL_ENABLED); otherwise the draft just waits in Report
        if (reportEmailEnabled() && c.report_auto_send && reportRecipients(report, c).length) await sendReport(sb, report, c)
        await sb.from('wa_clients').update({ last_report_at: new Date().toISOString() }).eq('id', c.id)
        results.push({ client: c.slug, report: report.id, sent: reportEmailEnabled() && !!c.report_auto_send })
      } catch (e) { results.push({ client: c.slug, error: (e as Error).message }) }
    }
    // three clients at a time: two model calls each, many clients can be due on the same day
    const list = clients || []
    for (let i = 0; i < list.length; i += 3) await Promise.all(list.slice(i, i + 3).map(one))
    return json({ ok: true, results })
  }

  if (b.mode === 'volume') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(b.period_start || '') || !/^\d{4}-\d{2}-\d{2}$/.test(b.period_end || '')) return err('Periodo non valido')
    try { return json(await periodVolume(sb, b.client_id, b.period_start, b.period_end)) } catch (e) { return err((e as Error).message, 500) }
  }
  const { data: client } = await sb.from('wa_clients').select('*').eq('id', b.client_id).single()
  if (!client) return err('Cliente non trovato', 404)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(b.period_start || '') || !/^\d{4}-\d{2}-\d{2}$/.test(b.period_end || '') || b.period_start > b.period_end) return err('Periodo non valido')
  try {
    const report = await buildReport(sb, client, b.period_start, b.period_end, ['monthly', 'quarterly', 'semiannual', 'annual'].includes(b.kind) ? b.kind : 'custom', await reportLang(sb, client, b.lang))
    return json({ ok: true, report_id: report.id })
  } catch (e) { return err((e as Error).message, 500) }
})

const todayIn = (tz?: string) => {
  try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()) } catch { return new Date().toISOString().slice(0, 10) }
}

/** Older cadences (weekly on Monday, every two weeks), now generated as custom periods. */
function legacyDue(c: any, today: string) {
  const d = new Date(`${today}T12:00:00Z`)
  const minus = (n: number) => new Date(d.getTime() - n * 86400000).toISOString().slice(0, 10)
  const daysSince = c.last_report_at ? (d.getTime() - new Date(c.last_report_at).getTime()) / 86400000 : 999
  if (d.getUTCDay() !== 1) return null
  if (c.report_frequency === 'weekly' && daysSince > 5) return { start: minus(7), end: minus(1), kind: 'custom' }
  if (c.report_frequency === 'biweekly' && daysSince > 12) return { start: minus(14), end: minus(1), kind: 'custom' }
  return null
}

async function buildReport(sb: any, c: any, start: string, end: string, kind: string, lang: Lang) {
  const r = await buildReportContent(sb, c, start, end, kind, lang)
  const base = { client_id: c.id, period_start: start, period_end: end, subject: r.subject, body_md: r.body_md, stats: r.stats, recipients: c.report_recipients || [], status: 'draft' }
  let ins = await sb.from('wa_reports').insert({ ...base, kind, content: r.content }).select().single()
  if (ins.error && /kind|content/.test(ins.error.message)) ins = await sb.from('wa_reports').insert(base).select().single() // 0021 not run yet
  if (ins.error) throw ins.error
  return ins.data
}
