// deno-lint-ignore-file no-explicit-any
import { admin, json, err, CORS, requireClientAccess } from '../_shared/common.ts'
import { periodData } from '../_shared/report-data.ts'
import { buildExample, scoreConversations } from '../_shared/report-examples.ts'

/**
 * Conversation examples while approving a report (members with access to the report's client).
 *  - { mode: 'candidates', report_id }                 → every conversation of the report's period, best first, with
 *                                                         theme, channel, feedback, source, thanks, a (anonymised) first question
 *  - { mode: 'conversation', report_id, conversation_id } → the original messages (preview, and to recompute the text
 *                                                         when a replacement is changed in the panel)
 *  - { mode: 'example', report_id, conversation_id }     → a new example: anonymised messages, replacements, summary,
 *                                                         approved = false (the panel adds it to the draft; nothing saved here)
 */
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  let b: any
  try { b = await req.json() } catch { return err('JSON non valido') }
  const sb = admin()
  const { data: report } = await sb.from('wa_reports').select('id,client_id,period_start,period_end,content, client:wa_clients(*)').eq('id', b.report_id).maybeSingle()
  if (!report) return err('Report non trovato', 404)
  const denied = await requireClientAccess(req, report.client_id)
  if (denied) return denied
  const themes = report.content?.conv_themes || {}
  try {
    if (b.mode === 'candidates') {
      const { convs, msgs } = await periodData(sb, report.client_id, report.period_start, report.period_end)
      return json({ candidates: scoreConversations(convs, msgs, themes), themes: (report.content?.themes?.categories || []).map((c: any) => c.name) })
    }
    // a conversation of this client and of the report's period only
    const { data: conv } = await sb.from('wa_conversations').select('*').eq('id', b.conversation_id).maybeSingle()
    const day = String(conv?.created_at || '').slice(0, 10)
    if (!conv || conv.is_test || conv.client_id !== report.client_id || day < report.period_start || day > report.period_end) return err('Conversazione non trovata nel periodo del report', 404)
    if (b.mode === 'conversation') {
      const { data } = await sb.from('wa_messages').select('id,role,content,created_at,feedback').eq('conversation_id', conv.id).order('created_at').limit(40)
      return json({ messages: (data || []).filter((m: any) => ['user', 'assistant', 'human'].includes(m.role)) })
    }
    if (b.mode === 'example') return json({ example: await buildExample(sb, report.client, conv.id, themes[conv.id] || null, false, report.content?.lang || 'it') })
    return err('mode sconosciuto')
  } catch (e) {
    console.error('report examples', e)
    return err((e as Error).message, 500)
  }
})
