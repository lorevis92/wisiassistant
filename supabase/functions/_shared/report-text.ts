// deno-lint-ignore-file no-explicit-any
/**
 * Narrative texts of a sectioned report (introduction, comments, quality and gaps, conclusions and priorities).
 *
 * The report is a document for the client: the texts talk only about the client's service, site and contents and about
 * what the conversations show. Never about the report itself, its sections, the platform, or what the provider should
 * do. So:
 *  1. the model gets an explicit list of the sections and data that exist (enabled for the client AND with data), and
 *     is forbidden to refer to anything else;
 *  2. priorities must come from the period's data and point to a concrete example (question, page, theme);
 *  3. a period with little data (< 20 conversations or < 7 days of activity) gets a short report: honest summary, one
 *     fixed sentence on the limited sample (added here, not by the model), no priorities;
 *  4. every generated sentence is checked (checkText): forbidden references → one regeneration with the offending
 *     sentences pointed out, then whatever is still forbidden is removed before the administrator sees it.
 */
import { llm } from './common.ts'
import { faqVisible } from './faq.ts'
import { LEGACY_LANG, type Lang } from './langs.ts'
import { tm } from './mail-texts.ts'
import { inLanguage, LANG_FOR_MODEL } from './lang-check.ts'
export { LANG_FOR_MODEL }

export const LOW_DATA = { conversations: 20, days: 7 }
export type Texts = { intro: string; numbers: string; themes: string; faq: string; quality: string; conclusions: string }
export const TEXT_KEYS: (keyof Texts)[] = ['intro', 'numbers', 'themes', 'faq', 'quality', 'conclusions']

const CH: Record<string, string> = { web: 'widget del sito', standalone: 'pagina dedicata', telegram: 'Telegram', whatsapp: 'WhatsApp', instagram: 'Instagram', messenger: 'Messenger', email: 'email' }
const delta = (cur?: number | null, prev?: number | null) => (cur == null || prev == null || !prev ? null : Math.round(((cur - prev) / prev) * 1000) / 10)

/** Days with at least one conversation. */
export const activeDays = (convs: any[]) => new Set(convs.map((c) => String(c.created_at).slice(0, 10))).size
export const isLowData = (conversations: number, days: number) => conversations < LOW_DATA.conversations || days < LOW_DATA.days

// ------------------------------------------------------------------ the check
/** Context of the check: what exists in this report (references to what does not exist are forbidden too). */
export type CheckCtx = { previous: boolean; themes: boolean; countries: boolean; voice: boolean; feedback: boolean; low: boolean; examples: string[] }

const ALWAYS: [RegExp, string][] = [
  [/\breport\b/i, 'parla del report'],
  [/\bquesto documento\b|\bil documento\b/i, 'parla del documento'],
  [/\bquesta sezione\b|\bsezion[ei] (del|di questo|dell[oa']) ?(report|documento|analisi)\b/i, 'parla delle sezioni'],
  [/\b(piattaforma|wisiagent|sardesk|dashboard|pannello di controllo|fornitore)\b/i, 'parla della piattaforma o del fornitore'],
  [/\b(dovremmo|potremmo|faremo|ci impegn\w+|nostr[oaie])\b/i, 'parla di cosa dovrebbe fare il fornitore'],
  [/\b(addestr\w*|algoritm\w*|prompt|modello linguistico|intelligenza artificiale)\b/i, 'parla della tecnologia'],
  // the same rules for reports written in English, German, French or Spanish
  [/\b(this|the) (document|section)\b|\b(bericht|dokument|rapport|informe)\b|\b(ce|le) document\b|\b(este|el) documento\b|\b(cette|la) section\b|\b(diese[rm]?|dieser) abschnitt\b|\besta sección\b/i, 'parla del report o del documento'],
  [/\b(platform|provider|plattform|anbieter|plateforme|fournisseur|plataforma|proveedor)\b/i, 'parla della piattaforma o del fornitore'],
  [/\b(we should|we could|we will|our|ours|wir sollten|wir könnten|wir werden|unser\w*|nous devrions|nous pourrions|notre|nos|deberíamos|podríamos|nuestr[oa]s?)\b/i, 'parla di cosa dovrebbe fare il fornitore'],
  [/\b(algorithm\w*|language model|artificial intelligence|künstliche intelligenz|sprachmodell|algorithme\w*|intelligence artificielle|modèle de langage|algoritmo\w*|inteligencia artificial|modelo de lenguaje)\b/i, 'parla della tecnologia'],
  [/\b(inserire|aggiungere|includere|introdurre|prevedere|integrare)\b[^.]{0,60}\b(confronto|classificazion\w*|grafic\w*|indicator\w*|metric\w*|statistic\w*|kpi|analisi)\b/i, 'chiede di aggiungere analisi'],
  [/\b(raccolta|raccogliere|incentivare|stimolare|aumentare|sollecitare|incoraggiare|promuovere|chiedere)\b[^.]{0,50}\b(feedback|valutazion\w*|giudizi)\b/i, 'consiglia di raccogliere feedback'],
  [/\b(feedback|valutazion\w*)\b[^.]{0,50}\b(raccolt\w*|incentiv\w*|stimol\w*|sollecit\w*|incoragg\w*)/i, 'consiglia di raccogliere feedback'],
  [/\b(dat[oi]|confronto|feedback|statistich\w*)\b[^.]{0,30}\bnon (è|sono) (stat[oaie] )?(disponibil\w*|rilevat\w*)|\b(dati (insufficienti|mancanti|non disponibili)|in assenza di dati|non disponiamo|mancano (i|dei) dati)\b/i, 'commenta dati mancanti'],
  [/\b(campione|pochi dati|dati limitati|periodo (troppo )?breve|indicazioni di tendenza)\b/i, 'commenta la quantità di dati (la frase la aggiunge il sistema)'],
]

/** Reasons why a sentence must not reach the client ([] = fine). */
export function sentenceProblems(sentence: string, ctx: CheckCtx) {
  const out: string[] = []
  for (const [rx, why] of ALWAYS) if (rx.test(sentence)) out.push(why)
  if (!ctx.previous && /\b(periodo|mese|trimestre|semestre|anno) precedente\b|\brispetto al(l')? ?(mese|trimestre|semestre|anno|periodo)\b/i.test(sentence)) out.push('confronto non disponibile')
  if (!ctx.themes && /\bclassificazion\w*\b/i.test(sentence)) out.push('classificazione non disponibile')
  if (!ctx.countries && /\b(provenienz\w*|geografic\w*|paesi)\b/i.test(sentence)) out.push('provenienza non disponibile')
  if (!ctx.voice && /\bvocal[ei]\b/i.test(sentence)) out.push('vocali non disponibili')
  return out
}

const STOP = new Set(['della', 'delle', 'degli', 'dello', 'sono', 'questo', 'questa', 'quale', 'quali', 'come', 'dove', 'quando', 'perché', 'anche', 'nella', 'nelle', 'negli', 'sulla', 'sulle', 'dalla', 'dalle', 'alla', 'alle', 'agli', 'informazioni', 'pagina', 'pagine', 'utenti', 'domande', 'domanda', 'aggiungere', 'chiarire', 'verificare', 'rendere', 'indicare', 'pubblicare'])
const words = (s: string) => new Set(String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').split(/[^a-z0-9]+/).filter((w) => w.length >= 5 && !STOP.has(w)))

/** A priority is concrete when it names something from the period's data (theme, page, question words) or quotes it. */
export function isConcrete(item: string, examples: string[]) {
  if (/[“"«][^”"»]{4,}[”"»]/.test(item)) return true
  const w = words(item)
  return examples.some((e) => { let n = 0; for (const x of words(e)) if (w.has(x) && ++n >= 2) return true; return false })
    || examples.some((e) => e.length >= 4 && e.length <= 60 && item.toLowerCase().includes(e.toLowerCase()))
}

/** Sentences / bullet items of a markdown text, with their position (to remove them precisely). */
function units(md: string) {
  const out: { text: string; bullet: boolean }[] = []
  for (const line of String(md || '').split('\n')) {
    const bullet = /^\s*([-*+]|\d{1,2}[.)])\s+/.test(line)
    if (bullet) { out.push({ text: line, bullet: true }); continue }
    for (const s of line.split(/(?<=[.!?])\s+(?=[A-ZÀ-Ý"“(])/)) if (s.trim()) out.push({ text: s, bullet: false })
  }
  return out
}

/** Problems of one text field: [{sentence, why}] */
export function checkText(key: keyof Texts, md: string, ctx: CheckCtx) {
  const issues: { sentence: string; why: string }[] = []
  for (const u of units(md)) {
    const p = sentenceProblems(u.text, ctx)
    if (key === 'conclusions' && u.bullet) {
      if (ctx.low) p.push('con pochi dati niente elenco di priorità')
      else if (!isConcrete(u.text, ctx.examples)) p.push('priorità non collegata a un esempio concreto del periodo')
    }
    if (p.length) issues.push({ sentence: u.text.trim(), why: p.join(', ') })
  }
  return issues
}

/** Removes the given sentences / items from a markdown text, tidying blank lines and orphan intros ("Priorità:"). */
export function removeSentences(md: string, bad: string[]) {
  if (!bad.length) return md
  const set = new Set(bad.map((b) => b.trim()))
  const lines = String(md || '').split('\n').map((line) => {
    if (set.has(line.trim())) return null
    const kept = line.split(/(?<=[.!?])\s+(?=[A-ZÀ-Ý"“(])/).filter((s) => !set.has(s.trim()))
    return kept.join(' ')
  }).filter((l) => l !== null) as string[]
  let out = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  // an introduction to a list whose items were all removed ("Le priorità sono:") goes too
  out = out.replace(/(^|\n)[^\n]*:\s*$/g, '').trim()
  return out
}

// ------------------------------------------------------------------ generation
type Inputs = {
  client: any; label: string; s: any; prev: any; themes: any; msgs: any[]
  faq?: any // frequent questions (faq.ts), shown only when faqVisible() is not empty
  enabled: string[] // sections enabled for the client
  days: number
  lang?: Lang // the report's language (Italian when missing)
}

/** The sections that exist in this report and the data each one has. Only these may be referred to. */
function available(i: Inputs) {
  const { s, prev, themes, enabled } = i
  const on = (id: string) => enabled.includes(id)
  const list: string[] = []
  const keys: (keyof Texts)[] = []
  if (on('intro')) { list.push('Introduzione (sintesi del periodo)'); keys.push('intro') }
  if (on('numbers')) {
    const d = ['conversazioni', 'messaggi', 'media messaggi per conversazione', 'percentuale di domande con risposta', 'feedback degli utenti', 'canali', 'andamento nel tempo']
    if (s.countries?.length) d.push('provenienza geografica')
    if (s.voice_messages) d.push('messaggi vocali')
    if (prev) d.push(`confronto con ${prev.label}`)
    list.push(`Numero di conversazioni: ${d.join(', ')}`)
    keys.push('numbers')
  }
  if (on('themes') && themes?.categories?.length) { list.push('Temi delle conversazioni (classificazione con percentuali)'); keys.push('themes') }
  if (on('faq') && faqVisible(i.faq).length) {
    list.push(`Domande più frequenti: gruppi di domande simili con il numero di domande${i.faq.low ? '' : ', la percentuale'} e la categoria${i.faq.groups.some((g: any) => g.flags?.unanswered || g.flags?.referral) ? ', segnalazione dei gruppi spesso senza risposta o rimandati agli uffici' : ''}${i.faq.compare && i.faq.groups.some((g: any) => g.trend) ? ', andamento rispetto al periodo precedente dove indicato' : ''}`)
    keys.push('faq')
  }
  const hasQuality = !!s.quality || i.msgs.some((m) => m.role === 'user' && m.no_answer)
  if (on('quality') && hasQuality) { list.push('Qualità e lacune: risposte con link a una fonte, domande senza risposta, rimandi agli uffici, pagine più citate'); keys.push('quality') }
  if (on('conclusions')) { list.push('Conclusioni e priorità'); keys.push('conclusions') }
  return { list, keys }
}

function dataFor(i: Inputs) {
  const { s, prev, themes, msgs } = i
  const unanswered = msgs.filter((m) => m.role === 'user' && m.no_answer).map((m) => String(m.content).replace(/\s+/g, ' ').slice(0, 200)).slice(0, 60)
  const negative = msgs.filter((m) => m.feedback === -1).map((m) => String(m.content).replace(/\s+/g, ' ').slice(0, 260)).slice(0, 15)
  const feedback = (s.thumbs_up || 0) + (s.thumbs_down || 0)
  const data: any = {
    periodo: i.label,
    giorni_con_conversazioni: i.days,
    numeri: {
      conversazioni: s.conversations, messaggi: s.messages, domande_utenti: s.user_messages, media_messaggi_per_conversazione: s.avg_messages,
      percentuale_domande_con_risposta: s.answered_rate, domande_senza_risposta: s.no_answer,
      feedback: feedback ? { positivi: s.thumbs_up, negativi: s.thumbs_down } : 'nessun feedback ricevuto nel periodo',
      canali: Object.fromEntries(Object.entries(s.by_channel || {}).map(([k, v]) => [CH[k] || k, v])),
      ...(s.voice_messages ? { messaggi_vocali: s.voice_messages, minuti_vocali: s.voice_minutes } : {}),
      ...(s.escalations !== undefined ? { passate_a_operatore: s.escalations } : {}),
      ...(s.countries?.length ? { paesi: s.countries.slice(0, 8) } : {}),
    },
  }
  if (prev) data.confronto = {
    periodo: prev.label, conversazioni: prev.stats.conversations, messaggi: prev.stats.messages,
    percentuale_domande_con_risposta: prev.stats.answered_rate, variazione_conversazioni_percento: delta(s.conversations, prev.stats.conversations),
  }
  if (themes?.categories?.length) data.temi = themes.categories.map((t: any) => ({ tema: t.name, descrizione: t.description, percentuale: t.pct }))
  const fq = faqVisible(i.faq)
  if (fq.length) data.domande_frequenti = fq.map((g: any) => ({ domanda: g.title, categoria: g.category, numero: g.count, ...(i.faq.low ? {} : { percentuale: g.pct }), ...(g.flags?.unanswered ? { spesso_senza_risposta: true } : {}), ...(g.flags?.referral ? { spesso_rimandata_agli_uffici: true } : {}), ...(g.trend ? { andamento: g.trend === 'up' ? 'in aumento' : 'in calo' } : {}), esempio: g.examples?.[0] }))
  if (s.quality) data.qualita = {
    risposte_con_link_a_una_fonte_percento: s.quality.with_source_rate, risposte_che_rimandano_agli_uffici_percento: s.quality.referral_rate,
    pagine_piu_citate: s.quality.top_pages.map((p: any) => ({ titolo: p.title, url: p.url, citazioni: p.count })),
  }
  if (unanswered.length) data.domande_senza_risposta = unanswered
  if (negative.length) data.risposte_con_feedback_negativo = negative
  const examples = [
    ...(themes?.categories || []).flatMap((t: any) => [t.name, t.description]),
    ...(s.quality?.top_pages || []).flatMap((p: any) => [p.title, p.url]),
    ...unanswered, ...negative,
    ...fq.flatMap((g: any) => [g.title, ...(g.examples || [])]),
  ].filter(Boolean)
  return { data, examples, feedback }
}

function prompt(i: Inputs, list: string[], keys: (keyof Texts)[], low: boolean, data: any) {
  const name = i.client.name
  const spec: Record<keyof Texts, string> = low ? {
    intro: '2-3 frasi: di cosa hanno chiesto gli utenti, in modo concreto, e i numeri principali',
    numbers: '1-2 frasi sui numeri, senza interpretazioni',
    themes: '1 frase sui temi che emergono',
    faq: '1 frase sulle domande che ricorrono, senza percentuali e senza tendenze',
    quality: '1-2 frasi solo se ci sono domande senza risposta o rimandi agli uffici concreti; altrimenti stringa vuota',
    conclusions: '1-2 frasi su cosa emerge dalle conversazioni; nessun elenco e nessuna priorità',
  } : {
    intro: '3-5 frasi: di cosa hanno chiesto gli utenti nel periodo, in modo concreto, e il quadro generale',
    numbers: '2-4 frasi di commento ai numeri' + (i.prev ? ' e al confronto con il periodo indicato' : ''),
    themes: '2-3 frasi sui temi principali e su cosa indicano',
    faq: '1-3 frasi sulle domande più frequenti e su cosa indicano per i contenuti del sito; cita le domande segnalate come spesso senza risposta o rimandate agli uffici, se ci sono; parla di aumento o calo solo per le domande che nei DATI hanno un andamento',
    quality: 'qualità delle risposte e lacune dei contenuti: risposte con fonte, domande senza risposta, rimandi agli uffici, informazioni che gli utenti cercano e non trovano sul sito; tono costruttivo e fattuale',
    conclusions: 'una frase su cosa emerge, poi da 2 a 5 priorità come elenco puntato "- ". Ogni priorità è un’azione sui contenuti (informazione da aggiungere o chiarire sul sito, pagina o documento cercato e non trovato, link da correggere, percorso verso gli uffici poco chiaro, domanda ricorrente senza risposta) e cita tra parentesi l’esempio concreto dei DATI da cui nasce (la domanda, la pagina o il tema). Se nei DATI non c’è nulla di concreto, scrivi meno priorità o nessuna',
  }
  const langName = LANG_FOR_MODEL[i.lang || LEGACY_LANG]
  return `${i.lang && i.lang !== LEGACY_LANG ? `LINGUA DEI TESTI: ${langName.toUpperCase()}. Tutti i valori del JSON vanno scritti in ${langName}, anche se queste istruzioni e i dati sono in italiano.

` : ''}Scrivi i testi per il cliente finale "${name}" sull'uso del suo assistente virtuale nel periodo ${i.label}.
I testi parlano SOLO del servizio, del sito e dei contenuti di ${name} e di ciò che emerge dalle conversazioni degli utenti.

SEZIONI E DATI DISPONIBILI (sono gli unici a cui puoi fare riferimento):
${list.map((x) => `- ${x}`).join('\n')}

DIVIETI ASSOLUTI:
- Non nominare mai il report, il documento, le sue sezioni, la piattaforma, il fornitore o la tecnologia, e non dire cosa "dovremmo" fare.
- Non fare riferimento a dati o sezioni che non sono nell'elenco qui sopra e non commentare ciò che manca o non è disponibile.
- Non consigliare di raccogliere più feedback, di aggiungere analisi, grafici, confronti o classificazioni.${data.numeri.feedback === 'nessun feedback ricevuto nel periodo' ? '\n- Sul feedback puoi solo dire che nel periodo non ne è stato ricevuto, senza commenti.' : ''}
- Non commentare la quantità dei dati o la lunghezza del periodo${low ? ' (la frase sul campione limitato la aggiunge il sistema)' : ''}.
- Usa solo i numeri dei DATI, senza inventarne né arrotondarli diversamente. Non affermare benefici non calcolabili dai DATI.
- Non riportare dati personali (nomi, email, telefoni, indirizzi, codici), anche se compaiono nelle domande.
Tono neutro e fattuale, senza enfasi commerciale. Frasi brevi e chiare, niente titoli.
LINGUA: scrivi tutti i testi in ${LANG_FOR_MODEL[i.lang || LEGACY_LANG]}, in modo naturale (non una traduzione letterale), anche se le domande degli utenti sono in un'altra lingua; le domande citate tra virgolette restano come le hanno scritte gli utenti.${low ? '\nIl periodo ha pochi dati: testi BREVI.' : ''}

Rispondi SOLO con JSON con queste chiavi (Markdown semplice; stringa vuota se non c'è nulla di vero da dire):
{${keys.map((k) => `"${k}": "${spec[k]}"`).join(',\n ')}}

DATI:
${JSON.stringify(data, null, 1)}${i.lang && i.lang !== LEGACY_LANG ? `

Ricorda: scrivi tutti i testi in ${langName}, non in italiano.` : ''}`
}

const parse = (text: string) => {
  const m = /\{[\s\S]*\}/.exec(String(text || ''))
  if (!m) throw new Error('risposta non in JSON')
  return JSON.parse(m[0])
}

/**
 * Writes, checks and if needed regenerates / cleans the texts. Returns the texts and what the check did
 * ({ low, regenerated, removed: [{section, sentence, why}] }), shown to the administrator in the editor.
 */
export async function writeTexts(i: Inputs) {
  const { list, keys } = available(i)
  const low = isLowData(i.s.conversations || 0, i.days)
  const { data, examples } = dataFor(i)
  const ctx: CheckCtx = {
    previous: !!i.prev && keys.includes('numbers'), themes: keys.includes('themes'), countries: !!i.s.countries?.length,
    voice: !!i.s.voice_messages, feedback: ((i.s.thumbs_up || 0) + (i.s.thumbs_down || 0)) > 0, low, examples,
  }
  const model = i.client.model || 'anthropic/claude-sonnet-5-5'
  const base = prompt(i, list, keys, low, data)
  const pick = (j: any): Texts => {
    const t: any = {}
    for (const k of TEXT_KEYS) t[k] = keys.includes(k) && typeof j[k] === 'string' ? j[k].trim() : ''
    return t
  }
  const issuesOf = (t: Texts) => keys.flatMap((k) => checkText(k, t[k], ctx).map((x) => ({ section: k, ...x })))

  const L = i.lang || LEGACY_LANG
  // the texts in the report's language, translated when the model answered in Italian anyway (lang-check.ts)
  let texts = await inLanguage(model, L, pick(parse((await llm(model, [{ role: 'user', content: base }], { temperature: 0.3, max_tokens: 2500 })).text)))
  let issues = issuesOf(texts)
  let regenerated = false
  if (issues.length) {
    regenerated = true
    try {
      const fix = `${base}

ATTENZIONE: una prima versione conteneva frasi non ammesse. Riscrivi tutti i testi rispettando i divieti. Frasi da non ripetere (né in altra forma):
${issues.map((x) => `- "${x.sentence}" (${x.why})`).join('\n')}`
      const again = await inLanguage(model, L, pick(parse((await llm(model, [{ role: 'user', content: fix }], { temperature: 0.2, max_tokens: 2500 })).text)))
      const left = issuesOf(again)
      if (left.length <= issues.length) { texts = again; issues = left }
    } catch (e) { console.warn('report texts regeneration', (e as Error).message) }
  }
  // whatever is still not allowed is removed
  const removed = issues.map((x) => ({ section: x.section, sentence: x.sentence, why: x.why }))
  for (const k of keys) texts[k] = removeSentences(texts[k], removed.filter((x) => x.section === k).map((x) => x.sentence))
  if (low && keys.includes('conclusions')) {
    const note = tm(L, 'rp_low_note', {
      conv: i.s.conversations === 1 ? tm(L, 'rp_one_conv') : tm(L, 'rp_n_conv', { n: i.s.conversations }),
      days: i.days === 1 ? tm(L, 'rp_one_day') : tm(L, 'rp_n_days', { n: i.days }),
    })
    texts.conclusions = [texts.conclusions, note].filter(Boolean).join('\n\n')
  }
  return { texts, check: { low, regenerated, removed } }
}
