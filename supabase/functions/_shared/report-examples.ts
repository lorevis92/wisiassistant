// deno-lint-ignore-file no-explicit-any
/**
 * Conversation examples of a sectioned report (wa_reports.content.examples, phase 2).
 *
 *  - scoreConversations(): every conversation of the period with what makes it a good example: complete (3–10
 *    messages), an answer with a source link, positive feedback or the visitor's thanks, no unanswered question, no
 *    negative feedback, no error; plus its theme (content.conv_themes)
 *  - pickExamples(): the best ones of different themes (automatic proposal)
 *  - buildExample(): anonymised messages (anonymize.ts rules + personal data the model recognises, only if really in
 *    the visitor's messages), a short narrative summary written on the anonymised text with the report text rules
 *    (sentences about the report / platform removed), approved = false
 * An example reaches the PDF only once an administrator approved it (report-pdf-v2.ts renders approved ones only).
 * Language: the summary is written in the report's language; the messages stay in the conversation's own language
 * and, when that differs from the report's, each one gets a translation (messages[].translation, shown under it as a
 * translation). example.language = the conversation's language.
 */
import { llm } from './common.ts'
import { applyReplacements, detectPersonal, mergeReplacements, PLACEHOLDER, type Replacement } from './anonymize.ts'
import { removeSentences, sentenceProblems } from './report-text.ts'
import { inLanguage, LANG_FOR_MODEL } from './lang-check.ts'
import { LEGACY_LANG } from './langs.ts'

export const AUTO_EXAMPLES = 3
const LINK = /\[[^\]]{1,160}\]\(https?:\/\/[^\s)]+\)/
const THANKS = /\b(grazie|ringrazio|perfetto|ottimo|gentilissim\w*|chiarissim\w*|utilissim\w*|thank\w*|merci|danke)\b/i
const ERROR = /si è verificato un errore|non riesco a rispondere in questo momento|la risposta si è interrotta/i

export type Candidate = {
  id: string; channel: string; created_at: string; messages: number; theme: string | null
  source: boolean; thanks: boolean; up: number; down: number; no_answer: number; error: boolean
  score: number; suitable: boolean; first: string
}

export function scoreConversations(convs: any[], msgs: any[], convThemes: Record<string, string> = {}): Candidate[] {
  const by: Record<string, any[]> = {}
  for (const m of msgs) (by[m.conversation_id] ||= []).push(m)
  return convs.map((c) => {
    const list = by[c.id] || []
    const user = list.filter((m) => m.role === 'user')
    const bot = list.filter((m) => m.role === 'assistant')
    const n = list.length
    const source = bot.some((m) => LINK.test(m.content || ''))
    const thanks = user.slice(1).some((m) => THANKS.test(m.content || ''))
    const up = list.filter((m) => m.feedback === 1).length
    const down = list.filter((m) => m.feedback === -1).length
    const noAnswer = user.filter((m) => m.no_answer).length
    const error = bot.some((m) => ERROR.test(m.content || ''))
    let score = 0
    score += n >= 4 && n <= 8 ? 3 : n >= 3 && n <= 10 ? 2 : 0
    if (source) score += 3
    if (up) score += 4
    if (thanks) score += 2
    score -= noAnswer * 3 + down * 5 + (error ? 6 : 0)
    const suitable = n >= 3 && n <= 12 && source && (up > 0 || thanks) && !down && !noAnswer && !error
    const firstQ = String(user[0]?.content || '').replace(/\s+/g, ' ')
    const first = applyReplacements(firstQ, detectPersonal([firstQ])).slice(0, 160)
    return { id: c.id, channel: c.channel, created_at: c.created_at, messages: n, theme: convThemes[c.id] || null, source, thanks, up, down, no_answer: noAnswer, error, score, suitable, first }
  }).sort((a, b) => b.score - a.score || (a.created_at < b.created_at ? 1 : -1))
}

/** The best suitable conversations, one per theme first (then the next best if themes are fewer). */
export function pickExamples(cands: Candidate[], n = AUTO_EXAMPLES) {
  const ok = cands.filter((c) => c.suitable)
  const out: Candidate[] = []
  const themes = new Set<string>()
  for (const c of ok) { if (out.length >= n) break; const t = c.theme || `?${c.id}`; if (themes.has(t)) continue; themes.add(t); out.push(c) }
  for (const c of ok) { if (out.length >= n) break; if (!out.includes(c) && !c.theme) out.push(c) }
  return out
}

const parse = (text: string) => { const m = /\{[\s\S]*\}/.exec(String(text || '')); if (!m) throw new Error('risposta non in JSON'); return JSON.parse(m[0]) }
const ROLE = (r: string) => (r === 'user' ? 'Utente' : r === 'human' ? 'Operatore' : 'Assistente')
const ALL_ON = { previous: true, themes: true, countries: true, voice: true, feedback: true, low: false, examples: [] }

/** One example, ready for the approval: anonymised messages, replacements, summary. */
export async function buildExample(sb: any, client: any, conversationId: string, theme: string | null, auto: boolean, lang: string = LEGACY_LANG) {
  const { data: conv } = await sb.from('wa_conversations').select('id,client_id,channel,created_at,visitor_label,lead_name,lead_email,lead_phone').eq('id', conversationId).maybeSingle()
  if (!conv || conv.client_id !== client.id) throw new Error('Conversazione non trovata')
  const { data: rows } = await sb.from('wa_messages').select('id,role,content,created_at,feedback').eq('conversation_id', conversationId).order('created_at').limit(40)
  const messages = (rows || []).filter((m: any) => m.content && ['user', 'assistant', 'human'].includes(m.role))
  const userTexts = messages.filter((m: any) => m.role === 'user').map((m: any) => String(m.content))
  let reps: Replacement[] = detectPersonal(userTexts, { names: [conv.lead_name, conv.visitor_label], emails: [conv.lead_email], phones: [conv.lead_phone] })
  const anon = () => messages.map((m: any) => `${ROLE(m.role)}: ${applyReplacements(String(m.content), reps).slice(0, 1200)}`).join('\n')
  let summary = ''
  let language: string | null = null
  try {
    const r = await llm(client.model || 'anthropic/claude-sonnet-5-5', [{
      role: 'user',
      content: `Conversazione tra un utente e l'assistente virtuale di "${client.name}" (alcuni dati personali sono già sostituiti da segnaposto tra parentesi quadre).
1. Elenca in "personal" gli ALTRI dati personali dell'utente ancora presenti nei messaggi dell'Utente (nomi e cognomi di persone, email, telefoni, indirizzi di casa, codici fiscali, numeri di pratica/protocollo/documento personali), copiati esattamente come compaiono. Non includere nomi di uffici, enti, aziende, luoghi pubblici, né i recapiti ufficiali dell'ente.
2. Scrivi in "summary" un breve riassunto narrativo di 2-3 frasi per il cliente, in ${LANG_FOR_MODEL[lang] || LANG_FOR_MODEL.it}: cosa chiedeva l'utente, quali informazioni ha ricevuto e, se c'è, da quale pagina. Tono neutro e fattuale, senza enfasi; nessun dato personale; non nominare report, documenti, piattaforme o tecnologie.
3. In "language" il codice ISO 639-1 (due lettere minuscole) della lingua in cui è scritta la conversazione.
Rispondi SOLO con JSON: {"personal":[{"text":"...","type":"name|email|phone|address|tax_code|document|protocol|other"}],"summary":"...","language":"it"}

CONVERSAZIONE:
${anon()}`,
    }], { temperature: 0.2, max_tokens: 700 })
    const j = parse(r.text)
    const joined = userTexts.join('\n').toLowerCase()
    const extra: Replacement[] = (Array.isArray(j.personal) ? j.personal : [])
      .filter((p: any) => typeof p?.text === 'string' && p.text.trim().length >= 3 && joined.includes(p.text.trim().toLowerCase())) // only what is really there
      .map((p: any) => ({ original: p.text.trim(), type: PLACEHOLDER[p.type] ? p.type : 'other', placeholder: PLACEHOLDER[p.type] || PLACEHOLDER.other, enabled: true, auto: true }))
    reps = mergeReplacements(reps, extra)
    summary = applyReplacements((await inLanguage(client.model || 'anthropic/claude-sonnet-5-5', lang, { s: String(j.summary || '').trim() })).s, reps)
    const bad = summary.split(/(?<=[.!?])\s+/).filter((s) => sentenceProblems(s, ALL_ON).length)
    summary = removeSentences(summary, bad)
    language = /^[a-z]{2}$/.test(String(j.language || '')) ? String(j.language) : null
  } catch (e) { console.warn('example summary', (e as Error).message) }
  const out: any[] = messages.slice(0, 24).map((m: any) => ({ role: m.role, text: applyReplacements(String(m.content), reps).slice(0, 1500), feedback: m.feedback ?? null }))
  // a conversation in another language keeps its words; a translation goes under each message
  if (language && language !== lang) {
    try {
      const tr = await translateMessages(client, out.map((m) => m.text), lang)
      out.forEach((m, i) => { if (tr[i]) m.translation = applyReplacements(tr[i], reps).slice(0, 1500) })
    } catch (e) { console.warn('example translation', (e as Error).message) }
  }
  return {
    id: crypto.randomUUID(), conversation_id: conv.id, channel: conv.channel, created_at: conv.created_at, theme,
    summary, messages: out, replacements: reps, approved: false, auto, language,
  }
}

/** The (already anonymised) messages translated into `lang`, one by one, placeholders and links kept as they are. */
async function translateMessages(client: any, texts: string[], lang: string): Promise<string[]> {
  const r = await llm(client.model || 'anthropic/claude-sonnet-5-5', [{
    role: 'user',
    content: `Traduci in ${LANG_FOR_MODEL[lang] || LANG_FOR_MODEL.it} ciascuno di questi messaggi di una conversazione, in modo naturale e fedele. Lascia invariati i segnaposto tra parentesi quadre (es. [nome]), i link Markdown [testo](url) (traduci solo il testo tra parentesi quadre del link, non l'indirizzo), i nomi propri di uffici e servizi, numeri e date.
Rispondi SOLO con JSON: {"translations":["...", "..."]} con lo stesso numero di elementi e nello stesso ordine.

MESSAGGI:
${JSON.stringify(texts)}`,
  }], { temperature: 0.1, max_tokens: 4000 })
  const j = parse(r.text)
  const list = Array.isArray(j.translations) ? j.translations : []
  return texts.map((_, i) => (typeof list[i] === 'string' ? list[i].trim() : ''))
}
