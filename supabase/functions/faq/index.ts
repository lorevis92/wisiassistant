// deno-lint-ignore-file no-explicit-any
import { admin, json, err, CORS, requireClientAccess } from '../_shared/common.ts'
import { periodData } from '../_shared/report-data.ts'
import { buildFaq } from '../_shared/faq.ts'

/**
 * Frequent questions for the client's home (members with access to the client). POST { client_id, from, to, refresh? }
 * Same grouping as the report (faq.ts): by meaning, in the categories of the client's latest report Themes when there
 * is one. Result cached in wa_faq_cache for a few hours (migration 0022), so opening the home costs nothing; each group
 * carries the conversations it comes from (anonymised question, date) for the drill-down.
 */
const TTL_HOURS = 6

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  let b: any
  try { b = await req.json() } catch { return err('JSON non valido') }
  const denied = await requireClientAccess(req, b.client_id)
  if (denied) return denied
  const day = /^\d{4}-\d{2}-\d{2}$/
  if (!day.test(b.from || '') || !day.test(b.to || '') || b.from > b.to) return err('Periodo non valido')
  const sb = admin()
  const key = `${b.from}..${b.to}`
  if (!b.refresh) {
    const { data: hit, error } = await sb.from('wa_faq_cache').select('result,created_at').eq('client_id', b.client_id).eq('period_key', key).maybeSingle()
    if (!error && hit && Date.now() - new Date(hit.created_at).getTime() < TTL_HOURS * 3600_000) return json({ ...hit.result, cached_at: hit.created_at })
  }
  const { data: client } = await sb.from('wa_clients').select('*').eq('id', b.client_id).single()
  if (!client) return err('Cliente non trovato', 404)
  try {
    const { convs, msgs } = await periodData(sb, client.id, b.from, b.to)
    // categories of the latest sectioned report, for coherence with the reports
    const { data: rep } = await sb.from('wa_reports').select('content').eq('client_id', client.id).not('content', 'is', null).order('created_at', { ascending: false }).limit(1)
    const categories = ((rep?.[0]?.content?.themes?.categories) || []).map((c: any) => c.name).filter((n: string) => n && n !== 'Altro')
    const result = await buildFaq(sb, client, msgs, { categories, conversations: convs.length, withItems: true })
    const out = { ...result, conversations: convs.length, from: b.from, to: b.to }
    await sb.from('wa_faq_cache').upsert({ client_id: client.id, period_key: key, result: out, created_at: new Date().toISOString() }, { onConflict: 'client_id,period_key' })
    return json({ ...out, cached_at: null })
  } catch (e) {
    console.error('faq', e)
    return err((e as Error).message, 500)
  }
})
