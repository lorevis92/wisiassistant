// deno-lint-ignore-file no-explicit-any
/**
 * Frequent questions of a period, recalculated ONLY when the period has new questions since the saved result
 * (wa_faq_cache, migration 0022): a cheap fingerprint (number of visitors' questions in the period's real
 * conversations + the latest one) is compared with the saved one; same fingerprint → the saved result, at no cost.
 * Used by the client's home (faq function) and by the client portal (portal function). The cost of a recalculation
 * is logged apart from the conversations (wa_usage_log, migration 0024) with its source.
 */
import { periodData } from './report-data.ts'
import { buildFaq, logFaqUsage } from './faq.ts'

export async function cachedFaq(sb: any, clientId: string, from: string, to: string, source: string) {
  const key = `${from}..${to}`
  const print = await fingerprint(sb, clientId, from, to)
  const { data: hit } = await sb.from('wa_faq_cache').select('result,created_at').eq('client_id', clientId).eq('period_key', key).maybeSingle()
  // v2: the result also lists the ids of the questions left out (excluded_ids); older results are recalculated once
  if (hit && print && hit.result?.fingerprint === print && hit.result?.v >= 2) return { ...hit.result, cached_at: hit.created_at, reused: true }
  // "last 30 days" moves every day, and so does its key. Same fingerprint for the new dates (same number of
  // questions, same latest one) = no question came in or dropped out: the saved result of the old dates is the same.
  if (print) {
    const { data: same } = await sb.from('wa_faq_cache').select('result,created_at').eq('client_id', clientId).eq('result->>fingerprint', print).order('created_at', { ascending: false }).limit(1)
    const prev = same?.[0]
    if (prev?.result?.v >= 2) {
      const moved = { ...prev.result, from, to }
      await sb.from('wa_faq_cache').upsert({ client_id: clientId, period_key: key, result: moved, created_at: prev.created_at }, { onConflict: 'client_id,period_key' })
      return { ...moved, cached_at: prev.created_at, reused: true }
    }
  }

  const { data: client } = await sb.from('wa_clients').select('*').eq('id', clientId).single()
  if (!client) throw Object.assign(new Error('Cliente non trovato'), { status: 404 })
  const { convs, msgs } = await periodData(sb, client.id, from, to)
  // categories of the latest sectioned report, for coherence with the reports
  const { data: rep } = await sb.from('wa_reports').select('content').eq('client_id', client.id).not('content', 'is', null).order('created_at', { ascending: false }).limit(1)
  const categories = ((rep?.[0]?.content?.themes?.categories) || []).map((c: any) => c.name).filter((n: string) => n && n !== 'Altro')
  const result: any = await buildFaq(sb, client, msgs, { categories, conversations: convs.length, withItems: true })
  await logFaqUsage(sb, client.id, result.usage, { source, period: key, questions: result.total_questions })
  const { usage: _u, ...clean } = result
  const out = { ...clean, conversations: convs.length, from, to, fingerprint: print, v: 2 }
  const now = new Date().toISOString()
  await sb.from('wa_faq_cache').upsert({ client_id: client.id, period_key: key, result: out, created_at: now }, { onConflict: 'client_id,period_key' })
  return { ...out, cached_at: now, reused: false }
}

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
