// deno-lint-ignore-file no-explicit-any
import { admin, json, err, CORS, requireClientAccess } from '../_shared/common.ts'
import { periodData } from '../_shared/report-data.ts'
import { buildFaq, logFaqUsage } from '../_shared/faq.ts'

/**
 * Frequent questions for the client's home (members with access to the client). POST { client_id, from, to }
 * Same grouping as the report (faq.ts): by meaning, titles from a small fixed model, in the categories of the client's
 * latest report Themes when there is one.
 * Recalculated ONLY when the period has new questions since the saved result (wa_faq_cache, migration 0022): a cheap
 * fingerprint (number of visitors' questions in the period's real conversations + the latest one) is compared with
 * the saved one; same fingerprint → the saved result, at no cost. The cost of a recalculation (titles + embeddings of
 * new questions) is logged apart from the conversations (wa_usage_log, migration 0024).
 */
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
  try {
    const print = await fingerprint(sb, b.client_id, b.from, b.to)
    const { data: hit } = await sb.from('wa_faq_cache').select('result,created_at').eq('client_id', b.client_id).eq('period_key', key).maybeSingle()
    if (hit && print && hit.result?.fingerprint === print) return json({ ...hit.result, cached_at: hit.created_at, reused: true })

    const { data: client } = await sb.from('wa_clients').select('*').eq('id', b.client_id).single()
    if (!client) return err('Cliente non trovato', 404)
    const { convs, msgs } = await periodData(sb, client.id, b.from, b.to)
    // categories of the latest sectioned report, for coherence with the reports
    const { data: rep } = await sb.from('wa_reports').select('content').eq('client_id', client.id).not('content', 'is', null).order('created_at', { ascending: false }).limit(1)
    const categories = ((rep?.[0]?.content?.themes?.categories) || []).map((c: any) => c.name).filter((n: string) => n && n !== 'Altro')
    const result: any = await buildFaq(sb, client, msgs, { categories, conversations: convs.length, withItems: true })
    await logFaqUsage(sb, client.id, result.usage, { source: 'home', period: key, questions: result.total_questions })
    const { usage: _u, ...clean } = result
    const out = { ...clean, conversations: convs.length, from: b.from, to: b.to, fingerprint: print }
    const now = new Date().toISOString()
    await sb.from('wa_faq_cache').upsert({ client_id: client.id, period_key: key, result: out, created_at: now }, { onConflict: 'client_id,period_key' })
    return json({ ...out, cached_at: now, reused: false })
  } catch (e) {
    console.error('faq', e)
    return err((e as Error).message, 500)
  }
})

/** "<number of questions>|<latest question>" of the period's real conversations; null when it cannot be read. */
async function fingerprint(sb: any, clientId: string, from: string, to: string) {
  const q = (real: boolean) => {
    let x = sb.from('wa_messages')
      .select(real ? 'created_at, conversation:wa_conversations!inner(client_id, created_at, is_test)' : 'created_at, conversation:wa_conversations!inner(client_id, created_at)', { count: 'exact' })
      .eq('role', 'user').eq('conversation.client_id', clientId)
      .gte('conversation.created_at', `${from}T00:00:00Z`).lte('conversation.created_at', `${to}T23:59:59.999Z`)
      .order('created_at', { ascending: false }).limit(1)
    if (real) x = x.eq('conversation.is_test', false)
    return x
  }
  let r = await q(true)
  if (r.error && /is_test/.test(r.error.message)) r = await q(false) // migration 0023 not run yet
  if (r.error) { console.warn('faq fingerprint', r.error.message); return null }
  return `${r.count ?? 0}|${r.data?.[0]?.created_at || ''}`
}
