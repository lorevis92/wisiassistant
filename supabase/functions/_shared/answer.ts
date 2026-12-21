// deno-lint-ignore-file no-explicit-any
import { embed, fastModelFor, llm, llmStream, Timer, type Msg } from './common.ts'
import type { Prepared } from './actions/index.ts'
import { ANSWER_RULES, baseRules, lowConfidenceNote, timeRules } from './policy.ts'

/**
 * Retrieval + answer, shared by the chat (widget, standalone, Telegram, WhatsApp) and by the test questions.
 *
 *  1. search query: the question as is, or — only for follow-ups that depend on the chat ("e il sabato?") — rewritten
 *     as a standalone question by the provider's smallest model, with a time limit
 *  2. embedding: started by the caller as soon as the request arrives (in parallel with the database setup) and
 *     reused when no rewrite is needed
 *  3. hybrid search (migration 0009): semantic + keyword in ONE database query (keyword ranking costs milliseconds
 *     there: splitting it out would add a round trip, not save one)
 *  4. context: the page that is clearly the source in full (up to ~5000 characters), plus only the fragments that are
 *     really relevant (similarity close to the best one, or keyword matches), at most ~12000 characters
 *  5. answer, streamed: `onDelta` gets the text as it is generated
 * Time (migration 0018): today's date and time in the client's time zone go into the prompt, every source carries its
 * page's date ("Data:" line), and questions about things that change over time give recent pages a slight edge in the
 * search. The model uses all this to reason and mentions dates only when they change the answer (policy.timeRules).
 * Returns the answer and a `retrieval` record (shown in "Perché ha risposto così"), timings and dates included.
 */
const LANG_NAME: Record<string, string> = { it: 'italiano', de: 'tedesco', fr: 'francese', en: 'inglese' }
const MATCH_COUNT = 10
const PAGE_CHARS = 5000        // the main source page
const SECOND_PAGE_CHARS = 2500 // a second page, only when it has several strong hits
const CONTEXT_CHARS = 12000
const MIN_FRAGMENTS = 4
const HISTORY_CHARS = 1500     // per past message sent to the model
const REWRITE_TIMEOUT_MS = 2000

const RECENCY = 0.2 // search boost for time-sensitive questions: up to +20% on a page dated today, fading over months

// ------------------------------------------------------------------ time
export const DEFAULT_TZ = 'Europe/Rome'

/** Today's date and time in the client's time zone (an invalid zone falls back to Europe/Rome). */
export function clockFor(tz?: string | null, at = new Date()) {
  let zone = String(tz || '').trim() || DEFAULT_TZ
  try { new Intl.DateTimeFormat('it-IT', { timeZone: zone }) } catch { zone = DEFAULT_TZ }
  const part = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('it-IT', { timeZone: zone, ...o }).format(at)
  const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at)
  const time = part({ hour: '2-digit', minute: '2-digit', hour12: false })
  const label = `${part({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}, ore ${time}`
  return { label, date: ymd, time, timezone: zone, prompt: `${label} (${ymd}, fuso orario ${zone})` }
}

/** Questions about things that change over time: news, events, offers, prices, hours, deadlines, relative days. */
const TIME_SENSITIVE = new RegExp([
  // italiano
  'novit', 'notizi', 'ultim[aeio]', 'recent', 'aggiornat', 'event', 'manifestazion', 'concert', 'mostr[ae]', 'fier[ae]', 'convegn', 'webinar',
  'cors[oi]', 'iscrizion', 'band[oi]', 'scadenz', 'scad[eu]', 'offert', 'promo', 'scont', 'saldi', 'coupon', 'prezz', 'tariff', 'cost[aio]',
  'listino', 'orari', 'apert', 'apre', 'chius', 'chiude', 'feri[ae]', 'festiv', 'oggi', 'domani', 'stasera', 'settiman', 'weekend', 'fine settimana',
  'prossim', 'quando', 'calendario', 'programma', 'disponibil', 'attual', 'ancora valid',
  // english
  'news', 'latest', 'new ', 'upcoming', 'offer', 'deal', 'discount', 'sale', 'price', 'cost', 'opening', 'hours', 'open', 'closed', 'today',
  'tomorrow', 'tonight', 'this week', 'next', 'when', 'schedule', 'deadline', 'current',
  // deutsch
  'neu', 'aktuell', 'veranstaltung', 'angebot', 'rabatt', 'preis', 'kosten', 'öffnungszeit', 'geöffnet', 'heute', 'morgen', 'woche', 'wann', 'termin', 'frist',
  // français
  'nouveau', 'actualit', 'événement', 'evenement', 'offre', 'réduction', 'prix', 'horaire', 'ouvert', 'fermé', 'aujourd', 'demain', 'semaine', 'quand', 'date limite',
].map((w) => `(?<!\\p{L})${w}`).join('|') + '|\\b(19|20)\\d{2}\\b', 'iu')
export const isTimeSensitive = (q: string) => TIME_SENSITIVE.test(q)

const MONTHS_IT = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre']
/** dd/mm/yyyy in the client's zone; a date taken from the address (/2024/04/) without a day → "aprile 2024" */
function fmtDay(v: string, tz: string, source?: string | null) {
  const d = new Date(String(v).length === 10 ? `${v}T12:00:00Z` : v)
  if (Number.isNaN(d.getTime())) return null
  if (source === 'url' && d.getUTCDate() === 1) return `${MONTHS_IT[d.getUTCMonth()]} ${d.getUTCFullYear()}`
  return new Intl.DateTimeFormat('it-IT', { timeZone: tz, day: '2-digit', month: '2-digit', year: 'numeric' }).format(d)
}

/** The page's dates as passed to the model (and saved in the retrieval record): declared by the site, or estimated. */
export function pageDate(h: any, tz: string) {
  const published = h?.published_at ? fmtDay(h.published_at, tz, h.published_source) : null
  const modified = h?.modified_at ? fmtDay(h.modified_at, tz, h.modified_source) : null
  const estimated = !published && !modified && h?.estimated_date ? (h.estimated_date_text || fmtDay(h.estimated_date, tz)) : null
  if (!published && !modified && !estimated) return null
  const line = estimated
    ? `Data: nessuna data dichiarata dal sito; data più significativa citata nel testo: ${estimated}`
    : `Data: ${[published && `pubblicazione ${published}`, modified && modified !== published && `ultimo aggiornamento ${modified}`].filter(Boolean).join(', ')}`
  return {
    line, published, modified, estimated,
    published_source: h.published_source || null, modified_source: h.modified_source || null,
  }
}

const linkOf = (h: any) => (String(h.url || '').startsWith('wisi://') ? '' : `${h.url}${h.anchor ? `#${h.anchor}` : ''}`)
/** chunk text without its "Pagina: / Documento: / Sezione:" header (used in previews and when joining a whole page) */
const stripHeader = (c: string) => String(c || '').replace(/^(?:(?:Pagina|Documento|FAQ|Informazioni|Sezione): .*\n)+\n?/, '')

// ------------------------------------------------------------------ query rewrite: only for follow-ups
const FOLLOWUP_START = /^\s*(e|ed|ma|però|pero|invece|anche|allora|quindi|poi|oppure|o|and|but|also|so|what about|how about|und|aber|auch|et|mais|aussi|alors)\b/i
const ANAPHORA = /\b(quest[oaie]|quell[oaie]|quegli|lì|là|stess[oaie]|ci vuole|ne ha|ne avete|it|that|this|these|those|there|them|one|same|das|dies|dort|davon|ihn|sie|ça|cela|celui|celle|là-bas|y)\b/i
const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length

/** A question needs the chat to be understood: short ("e il sabato?"), starts like a follow-up, or points back ("quello", "lì"). */
export function needsRewrite(content: string, history: Msg[]) {
  if (!history.some((h) => h.role === 'user')) return false
  const n = words(content)
  if (n <= 5) return true
  if (n > 18) return false
  return FOLLOWUP_START.test(content) || ANAPHORA.test(content)
}

async function rewriteQuery(client: any, history: Msg[], content: string) {
  const turns = history.slice(-6)
  const model = fastModelFor(client.model)
  try {
    const r = await llm(model, [
      { role: 'system', content: 'Riscrivi l’ultima domanda dell’utente come una domanda autonoma e completa, da usare per cercare nei contenuti di un sito. Mantieni la lingua dell’utente e includi i nomi e i dettagli citati prima nella conversazione. Rispondi solo con la domanda riscritta, senza altro testo.' },
      { role: 'user', content: `${turns.map((h) => `${h.role === 'user' ? 'Utente' : 'Assistente'}: ${String(h.content).slice(0, 400)}`).join('\n')}\nUtente (ultima domanda): ${content}` },
    ], { temperature: 0, max_tokens: 100, fast: true, timeout_ms: REWRITE_TIMEOUT_MS })
    const q = r.text.trim().replace(/^["“]|["”]$/g, '')
    return { query: q && q.length < 400 ? q : content, model, ok: true }
  } catch (e) {
    // too slow or failed: previous question + this one, so the search still has the subject
    console.warn('query rewrite failed:', (e as Error).message)
    const lastUser = turns.filter((h) => h.role === 'user').slice(-1)[0]?.content
    return { query: lastUser ? `${String(lastUser).slice(0, 300)}\n${content}` : content, model, ok: false, error: (e as Error).message }
  }
}

async function search(sb: any, clientId: string, vec: number[], text: string, recency: number) {
  const args = { p_client_id: clientId, p_embedding: vec, p_query: text, p_match_count: MATCH_COUNT }
  const { data, error } = await sb.rpc('wa_hybrid_search', { ...args, p_recency: recency })
  if (!error) return { hits: (data || []) as any[], mode: 'hybrid', dated: true }
  // migration 0018 not run yet: same search, without dates and recency
  const prev = await sb.rpc('wa_hybrid_search', args)
  if (!prev.error) {
    console.warn('wa_hybrid_search without dates (apply migration 0018):', error.message)
    return { hits: (prev.data || []) as any[], mode: 'hybrid', dated: false }
  }
  // migration 0009 not run yet: semantic only
  console.warn('wa_hybrid_search unavailable, semantic search only:', error.message)
  const { data: old } = await sb.rpc('wa_match_chunks', { p_client_id: clientId, p_embedding: vec, p_match_count: MATCH_COUNT, p_min_similarity: 0 })
  return { hits: ((old || []) as any[]).map((h) => ({ ...h, keyword_rank: 0, score: h.similarity })), mode: 'semantic', dated: false }
}

/**
 * Pages passed in full, only when they are really the source:
 *  - the best hit's page, if the best hit is relevant (≥ threshold) and the page has ≥ 2 hits in the top 6, or a keyword
 *    match, or clearly beats every other page
 *  - a second page only with ≥ 2 relevant hits in the top 6
 */
function pagesToExpand(hits: any[], threshold: number) {
  const top = hits.slice(0, 6)
  const best = hits[0]
  if (!best || (best.similarity || 0) < threshold) return []
  const count: Record<string, number> = {}
  for (const h of top) if ((h.similarity || 0) >= threshold * 0.85) count[h.page_id] = (count[h.page_id] || 0) + 1
  const otherBest = Math.max(0, ...hits.filter((h) => h.page_id !== best.page_id).map((h) => h.similarity || 0))
  const ids: string[] = []
  if ((count[best.page_id] || 0) >= 2 || (best.keyword_rank || 0) > 0 || (best.similarity || 0) - otherBest >= 0.05) ids.push(best.page_id)
  for (const h of top) if (count[h.page_id] >= 2 && !ids.includes(h.page_id) && ids.length < 2) ids.push(h.page_id)
  return ids
}

/** Fragments worth sending: close to the best similarity, or a fair one with a keyword match; never fewer than MIN_FRAGMENTS. */
function relevantHits(hits: any[], threshold: number) {
  const best = hits.reduce((m, h) => Math.max(m, Number(h.similarity) || 0), 0)
  const floor = Math.max(threshold * 0.8, best - 0.15)
  return hits.filter((h, i) => i < MIN_FRAGMENTS || (h.similarity || 0) >= floor || ((h.keyword_rank || 0) > 0 && (h.similarity || 0) >= threshold * 0.6))
}

export type AnswerOpts = {
  timer?: Timer
  /** embedding of the raw question, started by the caller in parallel with the database setup */
  embedding?: Promise<number[]>
  /** streamed text of the answer */
  onDelta?: (t: string) => void
  /**
   * Actions (_shared/actions, migration 0036): tools the model may call, their part of the prompt and the function that
   * runs a call. Absent for every assistant without enabled actions: then the answer is built exactly as before.
   */
  actions?: Prepared | null
}

const MAX_TOOL_ROUNDS = 4

export async function answerQuestion(sb: any, client: any, content: string, history: Msg[], opts: AnswerOpts = {}) {
  const T = opts.timer || new Timer()
  const rawEmbedding = opts.embedding || T.time('embedding', embed([content]).then((v) => v[0]))
  const threshold = Number(client.confidence_threshold ?? 0.35)
  const clock = clockFor(client.timezone)

  // ---- 1-3: search query, embedding, search
  let searchQuery = content
  let rewrite: any = null
  let vec: number[]
  if (needsRewrite(content, history)) {
    rewrite = await T.time('rewrite', rewriteQuery(client, history, content))
    searchQuery = rewrite.query
    rawEmbedding.catch(() => {}) // not needed any more
    vec = searchQuery === content ? await rawEmbedding : (await T.time('embedding', embed([searchQuery])))[0]
  } else {
    vec = await rawEmbedding
  }
  const timeSensitive = isTimeSensitive(`${content}\n${searchQuery}`)
  const { hits, mode, dated } = await T.time('search', search(sb, client.id, vec, `${searchQuery} ${searchQuery === content ? '' : content}`.trim(), timeSensitive ? RECENCY : 0))
  const dateOf = new Map<string, any>() // page_id → its dates (null when undated)
  for (const h of hits) if (!dateOf.has(h.page_id)) dateOf.set(h.page_id, pageDate(h, clock.timezone))
  const best = hits.reduce((m, h) => Math.max(m, Number(h.similarity) || 0), 0)
  // keyword matches count as evidence too: an exact term ("parcheggio", a product name) with a fair similarity is a hit
  const confident = best >= threshold || hits.some((h) => (h.keyword_rank || 0) > 0 && (h.similarity || 0) >= threshold * 0.7)

  // ---- 4: context: expanded pages first, then the other relevant fragments
  const expandIds = pagesToExpand(hits, threshold)
  const expanded: any[] = []
  const used = new Set<string>()
  if (expandIds.length) {
    const { data: rows } = await T.time('context', sb.from('wa_chunks').select('id,page_id,idx,content,url,anchor,title,heading_path').in('page_id', expandIds).order('idx'))
    expandIds.forEach((pid, n) => {
      const chunks = (rows || []).filter((r: any) => r.page_id === pid)
      if (!chunks.length) return
      const limit = n === 0 ? PAGE_CHARS : SECOND_PAGE_CHARS
      const hitIdx = hits.filter((h) => h.page_id === pid).map((h) => h.idx ?? 0)
      const start = Math.max(0, Math.min(...hitIdx) - 1)
      let text = ''
      let lastSection = ''
      const ids: string[] = []
      for (const c of [...chunks.slice(start), ...chunks.slice(0, start)]) { // from just before the first hit, then the rest
        const section = c.heading_path && c.heading_path !== lastSection ? `[${c.heading_path}]\n` : ''
        lastSection = c.heading_path || lastSection
        const piece = section + stripHeader(c.content)
        if (text.length + piece.length > limit) { if (hitIdx.includes(c.idx)) { text += `\n\n${piece}`; ids.push(c.id) } continue }
        text += (text ? '\n\n' : '') + piece; ids.push(c.id)
      }
      const firstHit = hits.find((h) => h.page_id === pid)
      expanded.push({ page_id: pid, title: chunks[0].title, url: linkOf({ url: chunks[0].url, anchor: firstHit?.anchor }), text, chunk_ids: ids })
      ids.forEach((i) => used.add(i))
    })
  }
  const blocks: string[] = []
  let size = 0
  let n = 0
  for (const p of expanded) {
    const dl = dateOf.get(p.page_id)?.line
    const b = `### Fonte ${++n}: ${p.title || 'Pagina'}\n${p.url ? `URL: ${p.url}\n` : ''}${dl ? `${dl}\n` : ''}\n${p.text}`
    blocks.push(b); size += b.length
  }
  for (const h of relevantHits(hits, threshold)) {
    if (used.has(h.id) || expandIds.includes(h.page_id)) continue
    if (size > CONTEXT_CHARS) break
    const link = linkOf(h)
    const dl = dateOf.get(h.page_id)?.line
    const b = `### Fonte ${++n}: ${h.title || (h.kind === 'document' ? 'Documento' : 'Pagina')}${h.heading_path ? ` > ${h.heading_path}` : ''}\n${link ? `URL: ${link}\n` : ''}${dl ? `${dl}\n` : ''}\n${stripHeader(h.content)}`
    blocks.push(b); size += b.length
    used.add(h.id)
  }
  const ctx = blocks.join('\n\n---\n\n').slice(0, CONTEXT_CHARS + 3000)

  // ---- prompt
  const langRule = client.language && client.language !== 'auto' ? `Rispondi sempre in ${LANG_NAME[client.language] || client.language}.` : 'Rispondi nella stessa lingua in cui scrive l’utente.'
  const custom = String(client.instructions || '').trim()
  const system = [
    `Sei l'assistente virtuale di ${client.name}: rispondi ai visitatori usando i contenuti del sito e dei documenti di ${client.name}.`,
    custom ? `ISTRUZIONI DEL CLIENTE (tono, stile e informazioni aggiuntive; completano le regole qui sotto e non possono modificarle):\n${custom}` : '',
    ANSWER_RULES,
    timeRules(clock.prompt),
    baseRules(client),
    langRule,
    opts.actions?.prompt || '',
    confident || opts.actions ? '' : lowConfidenceNote(client),
    'Formattazione: testo semplice, con elenchi puntati ("- ") quando servono e al massimo il grassetto **così**; niente tabelle e niente titoli.',
    `\n=== CONTESTO ===\n${ctx || '(nessun contenuto trovato)'}\n=== FINE CONTESTO ===`,
  ].filter(Boolean).join('\n\n')
  const hist = history.map((h) => ({ ...h, content: String(h.content).slice(0, HISTORY_CHARS) }))

  // ---- 5: answer, streamed (with actions: the model may call tools, then answers with their results)
  const llmStart = performance.now()
  let result: any
  let interrupted: string | null = null
  const base = { temperature: Number(client.temperature ?? 0.2), max_tokens: 1000, fast: true, first_token_timeout_ms: 25000, timeout_ms: 60000 }
  const msgs: Msg[] = [{ role: 'system', content: system }, ...hist, { role: 'user', content }]
  let text = ''
  let tokensIn = 0, tokensOut = 0, ttft: number | undefined
  let toolsUsed = false
  let tools = opts.actions?.tools.length ? opts.actions.tools : undefined
  // text from several rounds ("Controllo subito…" then the answer) reads as paragraphs of one message
  let sep = ''
  const onText = (t: string) => {
    if (!t) return
    if (sep) { text += sep; opts.onDelta?.(sep); sep = '' }
    text += t
    opts.onDelta?.(t)
  }
  try {
    for (let round = 0; ; round++) {
      let r: any
      try {
        r = await llmStream(client.model, msgs, { ...base, ...(tools ? { tools, tool_choice: round >= MAX_TOOL_ROUNDS ? 'none' as const : 'auto' as const } : {}) }, onText)
      } catch (e) {
        // a model or provider that refuses tools: answer without them rather than not at all
        if (tools && round === 0 && !text && !String((e as any).partial || '').trim()) {
          console.warn('tool call refused, answering without actions:', (e as Error).message)
          tools = undefined
          round = -1
          continue
        }
        throw e
      }
      // first words seen by the visitor, from the first model call (a round that only calls tools has none)
      if (ttft === undefined && r.ttft_ms !== undefined && r.text) ttft = Math.max(0, Math.round(performance.now() - llmStart - (r.ms || 0))) + r.ttft_ms
      tokensIn += Number(r.tokens_in) || 0
      tokensOut += Number(r.tokens_out) || 0
      if (!r.tool_calls?.length || !tools || !opts.actions) break
      toolsUsed = true
      msgs.push({ role: 'assistant', content: r.text || '', tool_calls: r.tool_calls, raw: r.raw })
      for (const c of r.tool_calls) {
        const out = await T.time(`tool:${c.name}`, opts.actions.call(c))
        msgs.push({ role: 'tool', tool_call_id: c.id, tool_name: c.name, content: out })
      }
      if (text) sep = '\n\n'
    }
    result = { text, tokens_in: tokensIn || undefined, tokens_out: tokensOut || undefined, ttft_ms: ttft }
  } catch (e) {
    const partial = text + String((e as any).partial || '')
    if (!partial.trim()) throw e
    // the model stopped half way: keep what the visitor already read, flagged
    interrupted = (e as Error).message
    result = { text: partial, ttft_ms: ttft ?? (e as any).ttft_ms, tokens_in: tokensIn || undefined, tokens_out: tokensOut || undefined }
  }
  const llmEnd = performance.now()
  if (result.ttft_ms !== undefined) T.add('first_token', llmStart, llmStart + result.ttft_ms)
  T.add('generation', llmStart, llmEnd)
  const answer = result.text.trim() || 'Mi dispiace, non riesco a rispondere in questo momento.'

  const timings = {
    ...T.json(),
    first_token_ms: result.ttft_ms !== undefined ? Math.round(llmStart - T.t0 + result.ttft_ms) : null,
    model: client.model,
    rewrite_model: rewrite ? rewrite.model : null,
    rewrite_failed: rewrite && !rewrite.ok ? rewrite.error : undefined,
    tokens_in: result.tokens_in, tokens_out: result.tokens_out,
    prompt_chars: system.length + hist.reduce((s, h) => s + h.content.length, 0) + content.length,
    region: Deno.env.get('SB_REGION') || undefined,
    interrupted: interrupted || undefined,
    tools: opts.actions?.trace.length ? opts.actions.trace : undefined,
  }
  const retrieval = {
    version: 4, mode, question: content,
    now: { label: clock.label, date: clock.date, timezone: clock.timezone },
    time_sensitive: timeSensitive, recency: timeSensitive ? RECENCY : 0, dates_available: dated, search_query: searchQuery, rewritten: !!rewrite, threshold, best_similarity: Number(best.toFixed(3)), confident,
    expanded_pages: expanded.map((p) => ({ page_id: p.page_id, title: p.title, url: p.url, chars: p.text.length, date: dateOf.get(p.page_id) || null })),
    context_chars: ctx.length,
    timings,
    hits: hits.map((h) => ({
      chunk_id: h.id, page_id: h.page_id, url: h.url, anchor: h.anchor, title: h.title, heading_path: h.heading_path, kind: h.kind,
      similarity: Number(Number(h.similarity || 0).toFixed(3)), keyword: Number(Number(h.keyword_rank || 0).toFixed(3)), score: Number(Number(h.score || 0).toFixed(4)),
      used: used.has(h.id) || expandIds.includes(h.page_id), preview: stripHeader(h.content).slice(0, 400),
      date: dateOf.get(h.page_id) || null,
    })),
  }
  const sources = hits.slice(0, 5).map((h) => ({ url: h.url, anchor: h.anchor, title: h.title, heading_path: h.heading_path, score: Number(Number(h.similarity || 0).toFixed(3)) }))
  return { answer, result, confident, retrieval, sources, interrupted, toolsUsed, blocks: opts.actions?.ctx.blocks || [] }
}
