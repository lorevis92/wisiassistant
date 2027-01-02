// deno-lint-ignore-file no-explicit-any
/**
 * "Domande più frequenti": the visitors' questions grouped by MEANING (not by identical text), for the report
 * (content.faq) and the client's home (faq function).
 *
 *  1. questions = the visitors' messages of the period; greetings, thanks and tests ("ciao", "grazie", "test") are
 *     left out here (they stay in the totals)
 *  2. embeddings (the same OpenAI model as the knowledge base), computed once per message and cached in
 *     wa_question_vectors (migration 0022)
 *  3. groups: each question joins the closest group when the cosine similarity is high enough, then close groups merge
 *  4. one call to a small FIXED model (FAQ_MODEL secret, default Claude Haiku 5.5: never the client's model) names the
 *     largest groups (short title), puts them in a category (the report's Themes when there are, for coherence) and
 *     marks small talk / off-topic groups, which leave the list (still counted in the totals); groups the model gives
 *     the same title are merged
 *  6. the cost of the calculation (titles + embeddings of new questions) is returned in `usage` and logged apart from
 *     the conversations (logFaqUsage → wa_usage_log, migration 0024)
 *  5. counts are counted here: share of the considered questions, unanswered / referred-to-the-offices flags,
 *     1–2 anonymised examples (same rules as the conversation examples), previous period trend when significant
 */
import { embed, llm } from './common.ts'
import { applyReplacements, detectPersonal } from './anonymize.ts'
import { LEGACY_LANG } from './langs.ts'
import { tm } from './mail-texts.ts'
import { inLanguage } from './lang-check.ts'

/** The Italian instructions name the language the titles must be written in. */
const LANG_NAME: Record<string, string> = { it: 'italiano', en: 'inglese (britannico)', de: 'tedesco', fr: 'francese', es: 'spagnolo' }

/** small and cheap, fixed: the titles are short and the client's (maybe large) model would cost more for nothing */
export const FAQ_MODEL = Deno.env.get('FAQ_MODEL') || 'anthropic/claude-haiku-5-5'
export const FAQ_SIMILARITY = 0.78 // same question in other words (text-embedding-3-small, short questions)
const MAX_QUESTIONS = 1500
const NAMED_GROUPS = 60
// one or more greetings / thanks in a row ("grazie mille, arrivederci!")
const SMALL_TALK = /^(?:(?:ciao+|salve|buon(?:giorno|asera|a sera|a giornata|a notte)|buona (?:giornata|serata)|hey|hi|hello|ok+|okay|va bene|si|sì|no|grazie(?: mille| tante| di tutto| ancora)?|ti ringrazio|thanks?(?: you)?|merci|danke|perfetto|ottimo|gentilissim[oaie]|test+|prova|prova prova|\?+|\.+|asd+|aaa+|bye|arrivederci|a presto)[\s!.,?]*)+$/i
/** Greetings, thanks, tests and empty messages: never a question (frequent questions, portal lists). */
export const isSmallTalk = (t: string) => { const c = clean(t); if (c.length > 80) return false; return SMALL_TALK.test(c) || c.replace(/[^\p{L}\p{N}]/gu, '').length < 3 }
const REFERRAL = /\b(contatt\w*|rivolg\w*|uffic\w*|sportell\w*|telefon\w*|chiam\w*|recarsi|recati)\b/i
const LINK = /\[([^\]]{1,160})\]\((https?:\/\/[^\s)]+)\)/g

export type FaqGroup = {
  id: string; title: string; category: string | null; count: number; pct: number
  examples: string[]; unanswered: number; referrals: number
  flags: { unanswered: boolean; referral: boolean }
  trend: 'up' | 'down' | null; prev_count: number | null
  items?: { conversation_id: string; created_at: string; text: string }[]
}

const norm = (v: number[]) => { let s = 0; for (const x of v) s += x * x; s = Math.sqrt(s) || 1; return v.map((x) => x / s) }
const dot = (a: number[], b: number[]) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s }
const clean = (t: string) => String(t || '').replace(/\s+/g, ' ').trim()
const anon = (t: string) => applyReplacements(t, detectPersonal([t]))

/** Questions of a set of messages: text, conversation, whether unanswered or referred to the offices. */
export function questionsOf(msgs: any[]) {
  const byConv: Record<string, any[]> = {}
  for (const m of msgs) (byConv[m.conversation_id] ||= []).push(m)
  const out: any[] = []
  for (const list of Object.values(byConv)) {
    list.sort((a, b) => (a.created_at < b.created_at ? -1 : 1))
    list.forEach((m, i) => {
      if (m.role !== 'user' || !m.id) return
      const answer = list.slice(i + 1).find((x) => x.role === 'assistant')
      const text = clean(m.content).slice(0, 500)
      out.push({ id: m.id, conversation_id: m.conversation_id, created_at: m.created_at, text, no_answer: !!m.no_answer,
        referral: !!answer && REFERRAL.test(String(answer.content || '').replace(LINK, ' ')) })
    })
  }
  return out
}

/** Embeddings of the questions, from the cache when there, computed and cached otherwise. */
async function vectors(sb: any, clientId: string, qs: any[], usage: { tokens: number } = { tokens: 0 }) {
  const map = new Map<string, number[]>()
  let cache = true
  for (let i = 0; i < qs.length && cache; i += 200) {
    const { data, error } = await sb.from('wa_question_vectors').select('message_id,embedding').in('message_id', qs.slice(i, i + 200).map((q) => q.id))
    if (error) { cache = false; console.warn('wa_question_vectors unavailable (apply migration 0022):', error.message); break }
    for (const r of data || []) map.set(r.message_id, typeof r.embedding === 'string' ? JSON.parse(r.embedding) : r.embedding)
  }
  const missing = qs.filter((q) => !map.has(q.id))
  for (let i = 0; i < missing.length; i += 256) {
    const part = missing.slice(i, i + 256)
    const vecs = await embed(part.map((q) => q.text.slice(0, 1000)), usage)
    part.forEach((q, k) => map.set(q.id, vecs[k]))
    if (cache) {
      const { error } = await sb.from('wa_question_vectors').upsert(part.map((q, k) => ({ message_id: q.id, client_id: clientId, embedding: vecs[k] })), { onConflict: 'message_id' })
      if (error) { cache = false; console.warn('wa_question_vectors write failed:', error.message) }
    }
  }
  return map
}

/** Greedy grouping on normalised vectors, then a merge pass between close groups. */
function cluster(qs: any[], vec: Map<string, number[]>, t = FAQ_SIMILARITY) {
  type G = { members: any[]; sum: number[]; c: number[] }
  const groups: G[] = []
  for (const q of qs) {
    const v = norm(vec.get(q.id)!)
    let best = -1, bi = -1
    groups.forEach((g, i) => { const s = dot(v, g.c); if (s > best) { best = s; bi = i } })
    if (bi >= 0 && best >= t) {
      const g = groups[bi]; g.members.push(q); g.sum = g.sum.map((x, k) => x + v[k]); g.c = norm(g.sum)
    } else groups.push({ members: [q], sum: [...v], c: v })
  }
  for (let i = 0; i < groups.length; i++) for (let j = i + 1; j < groups.length; j++) {
    if (!groups[i] || !groups[j]) continue
    if (dot(groups[i].c, groups[j].c) >= t) {
      groups[i].members.push(...groups[j].members); groups[i].sum = groups[i].sum.map((x, k) => x + groups[j].sum[k]); groups[i].c = norm(groups[i].sum)
      groups.splice(j, 1); j = i
    }
  }
  return groups.sort((a, b) => b.members.length - a.members.length)
}

const parse = (text: string) => { const m = /\{[\s\S]*\}/.exec(String(text || '')); if (!m) throw new Error('risposta non in JSON'); return JSON.parse(m[0]) }

/** Short title, category and kind of the largest groups (one model call). */
async function nameGroups(client: any, groups: { id: string; size: number; samples: string[] }[], categories: string[], lang: string = LEGACY_LANG) {
  const other = tm(lang, 'rp_other')
  const r = await llm(FAQ_MODEL, [{
    role: 'user',
    content: `Domande degli utenti all'assistente virtuale di "${client.name}", già raggruppate per significato. Per ogni gruppo:
- "title": titolo breve e chiaro di cosa chiedono (2-5 parole, es. "Orari di apertura", "Costi di allaccio"), senza dati personali; se due gruppi chiedono la stessa cosa dai lo STESSO titolo
- "category": ${categories.length ? `una di queste categorie, esattamente come scritta: ${categories.map((c) => `"${c}"`).join(', ')}; "${other}" se nessuna va bene` : 'una categoria tematica breve (2-4 parole); usa poche categorie in tutto (al massimo 8)'}
- "kind": "question" se è una domanda o richiesta reale sul servizio di ${client.name}; "small_talk" per saluti, ringraziamenti, prove, messaggi senza contenuto; "off_topic" per domande che non riguardano ${client.name} (meteo, curiosità, argomenti estranei)
Scrivi titoli${categories.length ? '' : ' e categorie'} in ${LANG_NAME[lang] || LANG_NAME.it}, qualunque sia la lingua delle domande.
Rispondi SOLO con JSON: {"groups":[{"id":"...","title":"...","category":"...","kind":"question"}]}

GRUPPI:
${groups.map((g) => `${g.id} (${g.size} domande): ${g.samples.map((s) => `"${s}"`).join(' | ')}`).join('\n')}`,
  }], { temperature: 0, max_tokens: 3500, fast: true })
  const j = parse(r.text)
  const out: Record<string, { title: string; category: string | null; kind: string }> = {}
  for (const g of j.groups || []) if (g?.id) out[g.id] = { title: clean(g.title).slice(0, 70), category: g.category ? clean(g.category).slice(0, 60) : null, kind: g.kind || 'question' }
  // titles (and free categories) in the requested language, translated when the model wrote them in Italian; categories
  // chosen from the report's themes are already in its language and must stay exactly as written
  const ids = Object.keys(out)
  const tr = await inLanguage(FAQ_MODEL, lang, Object.fromEntries(ids.flatMap((id) => [[`t_${id}`, out[id].title], ...(!categories.length && out[id].category ? [[`c_${id}`, out[id].category as string]] : [])])))
  for (const id of ids) { out[id].title = String(tr[`t_${id}`] || out[id].title).slice(0, 70); if (tr[`c_${id}`]) out[id].category = String(tr[`c_${id}`]).slice(0, 60) }
  return { names: out, tokens_in: Number(r.tokens_in) || 0, tokens_out: Number(r.tokens_out) || 0 }
}

export type FaqResult = Awaited<ReturnType<typeof buildFaq>>

/**
 * msgs: the period's messages (id, conversation_id, role, content, no_answer, created_at);
 * prevMsgs: the previous period's, for the trend (optional); categories: the report's theme names (optional).
 */
export async function buildFaq(sb: any, client: any, msgs: any[], opts: { prevMsgs?: any[] | null; categories?: string[]; conversations?: number; withItems?: boolean; lang?: string } = {}) {
  const lang = opts.lang || LEGACY_LANG // language of the titles and categories (the report's or the portal's)
  const all = questionsOf(msgs)
  const smallTalk = all.filter((q) => SMALL_TALK.test(q.text) || q.text.replace(/[^\p{L}\p{N}]/gu, '').length < 3)
  let qs = all.filter((q) => !smallTalk.includes(q))
  const sampled = qs.length > MAX_QUESTIONS
  if (sampled) qs = Array.from({ length: MAX_QUESTIONS }, (_, i) => qs[Math.floor((i * qs.length) / MAX_QUESTIONS)])
  const usage = { model: FAQ_MODEL, tokens_in: 0, tokens_out: 0, embedding_tokens: 0 }
  const emb = { tokens: 0 }
  const base = { total_questions: all.length, considered: 0, excluded: { small_talk: smallTalk.length, off_topic: 0 }, sampled, groups: [] as FaqGroup[], categories: [] as { name: string; count: number }[], compare: false, low: true }
  if (!qs.length) return { ...base, usage }
  const vec = await vectors(sb, client.id, qs, emb)
  const raw = cluster(qs, vec)
  const named = raw.slice(0, NAMED_GROUPS).map((g, i) => ({ id: `g${i}`, size: g.members.length, samples: [...new Set(g.members.map((m: any) => anon(m.text).slice(0, 160)))].slice(0, 3), g }))
  let names: Record<string, any> = {}
  try {
    const r = await nameGroups(client, named, opts.categories || [], lang)
    names = r.names; usage.tokens_in += r.tokens_in; usage.tokens_out += r.tokens_out
  } catch (e) { console.warn('faq names', (e as Error).message) }
  // merge the groups the model named the same way; drop small talk / off topic
  const byTitle = new Map<string, { title: string; category: string | null; members: any[]; c: number[][] }>()
  let offTopic = 0, talk = 0
  // ids of the questions left out (greetings, thanks, off topic): the portal's lists leave them out too
  const excludedIds: string[] = smallTalk.map((q) => q.id)
  for (const n of named) {
    const nm = names[n.id] || { title: n.samples.sort((a, b) => a.length - b.length)[0] || tm(lang, 'rp_question'), category: null, kind: 'question' }
    if (nm.kind === 'off_topic') { offTopic += n.size; excludedIds.push(...n.g.members.map((m: any) => m.id)); continue }
    if (nm.kind === 'small_talk') { talk += n.size; excludedIds.push(...n.g.members.map((m: any) => m.id)); continue }
    const key = nm.title.toLowerCase()
    const cur = byTitle.get(key) || { title: nm.title, category: nm.category, members: [], c: [] }
    cur.members.push(...n.g.members); cur.c.push(n.g.c)
    byTitle.set(key, cur)
  }
  const considered = qs.length - offTopic - talk
  const groups: (FaqGroup & { centroid: number[] })[] = [...byTitle.values()].map((g, i) => {
    const unanswered = g.members.filter((m) => m.no_answer).length
    const referrals = g.members.filter((m) => m.referral && !m.no_answer).length
    const ex = [...new Set(g.members.map((m) => m.text).filter((t) => t.length >= 12 && t.length <= 180).sort((a, b) => a.length - b.length))]
    const examples = [ex[Math.floor(ex.length / 2)], ex[0]].filter(Boolean).filter((v, k, a) => a.indexOf(v) === k).slice(0, 2).map(anon)
    const sum = g.c.reduce((s, c) => s.map((x, k) => x + c[k]))
    return {
      id: `q${i}`, title: g.title, category: g.category && !/^(altro|other|sonstiges|autre|otros)$/i.test(g.category) ? g.category : g.category ? tm(lang, 'rp_other') : null,
      count: g.members.length, pct: considered ? Math.round((1000 * g.members.length) / considered) / 10 : 0,
      examples, unanswered, referrals,
      flags: { unanswered: unanswered >= 2 && unanswered / g.members.length >= 0.3, referral: referrals >= 2 && referrals / g.members.length >= 0.3 },
      trend: null, prev_count: null, centroid: norm(sum),
      ...(opts.withItems ? { items: g.members.slice(0, 40).map((m) => ({ conversation_id: m.conversation_id, created_at: m.created_at, text: anon(m.text).slice(0, 200) })) } : {}),
    }
  }).sort((a, b) => b.count - a.count)

  // previous period: each previous question goes to the closest group, if close enough; trend only when significant
  let compare = false
  if (opts.prevMsgs?.length) {
    const prev = questionsOf(opts.prevMsgs).filter((q) => !(SMALL_TALK.test(q.text) || q.text.replace(/[^\p{L}\p{N}]/gu, '').length < 3)).slice(0, MAX_QUESTIONS)
    if (prev.length >= 20) {
      try {
        const pv = await vectors(sb, client.id, prev, emb)
        const counts = new Map<string, number>()
        for (const q of prev) {
          const v = norm(pv.get(q.id)!)
          let best = -1, bg: any = null
          for (const g of groups) { const s = dot(v, g.centroid); if (s > best) { best = s; bg = g } }
          if (bg && best >= FAQ_SIMILARITY) counts.set(bg.id, (counts.get(bg.id) || 0) + 1)
        }
        compare = true
        for (const g of groups) {
          const p = counts.get(g.id) || 0
          g.prev_count = p
          const share = g.count / Math.max(1, considered), pshare = p / prev.length
          const diff = (share - pshare) * 100
          if (Math.max(g.count, p) >= 5 && Math.abs(diff) >= 5) {
            if (g.count >= p * 1.5 && diff > 0) g.trend = 'up'
            else if (p >= g.count * 1.5 && diff < 0) g.trend = 'down'
          }
        }
      } catch (e) { console.warn('faq previous period', (e as Error).message) }
    }
  }
  const out = groups.slice(0, 40).map(({ centroid: _c, ...g }) => g)
  const cats: Record<string, number> = {}
  for (const g of out) if (g.category) cats[g.category] = (cats[g.category] || 0) + g.count
  const conversations = opts.conversations ?? new Set(msgs.map((m) => m.conversation_id)).size
  return {
    ...base, considered, excluded: { small_talk: smallTalk.length + talk, off_topic: offTopic }, excluded_ids: excludedIds.slice(0, 3000), groups: out,
    categories: Object.entries(cats).map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
    compare, low: conversations < 20 || !out.some((g) => g.count > 1),
    usage: { ...usage, embedding_tokens: emb.tokens },
  }
}

/** Cost of a calculation, apart from the conversations (wa_usage_log, migration 0024); never blocks the result. */
export async function logFaqUsage(sb: any, clientId: string, usage: any, meta: Record<string, unknown>) {
  if (!usage || !(usage.tokens_in || usage.tokens_out || usage.embedding_tokens)) return
  const { error } = await sb.from('wa_usage_log').insert({ client_id: clientId, kind: 'faq', model: usage.model, tokens_in: usage.tokens_in || 0, tokens_out: usage.tokens_out || 0, embedding_tokens: usage.embedding_tokens || 0, meta })
  if (error) console.warn('wa_usage_log not written (apply migration 0024):', error.message)
}

/**
 * What the report shows (same rule in src/lib/reportText.js): only groups asked more than once; with little data
 * (low) at most 5 and without percentages; otherwise the 12 largest. Nothing → the section is omitted.
 */
export function faqVisible(faq: any) {
  const g = (faq?.groups || []).filter((x: any) => x.count > 1)
  if (!g.length) return []
  return faq.low ? g.slice(0, 5) : g.slice(0, 12)
}
