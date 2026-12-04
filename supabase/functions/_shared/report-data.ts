// deno-lint-ignore-file no-explicit-any
/**
 * Data of a report in sections (wa_reports.content version 2, migration 0021), computed from the period's real data.
 * Every number is counted here; the model only writes the narrative (introduction, comments, conclusions) and names
 * the themes, then the share of each theme is counted from its classification. A figure that is not available is left
 * out (null), and the section that needs it is omitted from the PDF.
 */
import { llm } from './common.ts'
import { getFeatures } from './features.ts'
import { periodLabel, previousPeriod } from './periods.ts'

const PAGE = 1000
async function fetchAll(make: (from: number, to: number) => any) {
  const out: any[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await make(from, from + PAGE - 1)
    if (error) throw new Error(error.message)
    out.push(...(data || []))
    if (!data || data.length < PAGE) return out
  }
}

/** Conversations and messages of a period (paginated; columns of recent migrations are optional). */
async function periodData(sb: any, clientId: string, start: string, end: string) {
  const from = `${start}T00:00:00Z`, to = `${end}T23:59:59.999Z`
  const convQ = (cols: string) => fetchAll((a, b) => sb.from('wa_conversations').select(cols).eq('client_id', clientId).gte('created_at', from).lte('created_at', to).order('created_at').range(a, b))
  let convs: any[]
  try { convs = await convQ('id,channel,status,message_count,lead_email,created_at,country') } catch { convs = await convQ('id,channel,status,message_count,lead_email,created_at') }
  const ids = convs.map((c) => c.id)
  const msgs: any[] = []
  let cols = 'conversation_id,role,content,no_answer,feedback,created_at,sources,input_type,audio_seconds'
  for (let i = 0; i < ids.length; i += 150) {
    const chunk = ids.slice(i, i + 150)
    const q = (c: string) => fetchAll((a, b) => sb.from('wa_messages').select(c).in('conversation_id', chunk).order('created_at').range(a, b))
    try { msgs.push(...(await q(cols))) } catch {
      cols = 'conversation_id,role,content,no_answer,feedback,created_at,sources' // migration 0019 not run yet
      msgs.push(...(await q(cols)))
    }
  }
  return { convs, msgs }
}

const LINK = /\[([^\]]{1,160})\]\((https?:\/\/[^\s)]+)\)/g
// answers that send the visitor to the offices / contacts (recognised from the answer's text)
const REFERRAL = /\b(contatt\w*|rivolg\w*|uffic\w*|sportell\w*|telefon\w*|chiam\w*|scriv\w* (a|all)|recarsi|recati|recandosi)\b/i

function timeline(convs: any[], start: string, end: string) {
  const days = Math.round((Date.parse(end) - Date.parse(start)) / 86400000) + 1
  const unit = days <= 45 ? 'day' : days <= 130 ? 'week' : 'month'
  const keyOf = (iso: string) => {
    const d = new Date(iso)
    if (unit === 'day') return iso.slice(0, 10)
    if (unit === 'month') return iso.slice(0, 7)
    const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7)))
    return monday.toISOString().slice(0, 10)
  }
  const counts: Record<string, number> = {}
  for (const c of convs) counts[keyOf(c.created_at)] = (counts[keyOf(c.created_at)] || 0) + 1
  // every bucket of the period, also the empty ones
  const buckets: { key: string; count: number }[] = []
  const cur = new Date(`${start}T00:00:00Z`)
  if (unit === 'week') cur.setUTCDate(cur.getUTCDate() - ((cur.getUTCDay() + 6) % 7))
  if (unit === 'month') cur.setUTCDate(1)
  while (cur.toISOString().slice(0, 10) <= end) {
    const k = keyOf(cur.toISOString())
    if (!buckets.length || buckets[buckets.length - 1].key !== k) buckets.push({ key: k, count: counts[k] || 0 })
    if (unit === 'day') cur.setUTCDate(cur.getUTCDate() + 1)
    else if (unit === 'week') cur.setUTCDate(cur.getUTCDate() + 7)
    else cur.setUTCMonth(cur.getUTCMonth() + 1)
  }
  return { unit, buckets }
}

/** All the figures of a period. Absent data → the key is missing or null (never 0 invented for "unknown"). */
export function aggregate(convs: any[], msgs: any[], features: { inbox: boolean; leads: boolean }, start: string, end: string) {
  const user = msgs.filter((m) => m.role === 'user')
  const bot = msgs.filter((m) => m.role === 'assistant')
  const s: any = {
    conversations: convs.length,
    messages: msgs.length,
    user_messages: user.length,
    assistant_messages: bot.length,
    avg_messages: convs.length ? Math.round((msgs.length / convs.length) * 10) / 10 : null,
    no_answer: user.filter((m) => m.no_answer).length,
    thumbs_up: msgs.filter((m) => m.feedback === 1).length,
    thumbs_down: msgs.filter((m) => m.feedback === -1).length,
    by_channel: convs.reduce((a: any, c) => { a[c.channel] = (a[c.channel] || 0) + 1; return a }, {}),
  }
  s.answered_rate = user.length ? Math.round(100 * (1 - s.no_answer / user.length)) : null
  if (msgs.some((m) => 'input_type' in m)) {
    const voice = user.filter((m) => m.input_type === 'voice')
    s.voice_messages = voice.length
    s.voice_minutes = Math.round(voice.reduce((t, m) => t + (Number(m.audio_seconds) || 0), 0) / 6) / 10
  }
  if (features.inbox) {
    s.escalations = convs.filter((c) => ['escalated', 'human'].includes(c.status)).length
    s.resolved_by_bot = convs.length - s.escalations
  }
  if (features.leads) s.leads = convs.filter((c) => c.lead_email).length
  if (convs.some((c) => c.country)) {
    const by: Record<string, number> = {}
    for (const c of convs) if (c.country) by[c.country] = (by[c.country] || 0) + 1
    s.countries = Object.entries(by).map(([code, count]) => ({ code, count })).sort((a, b) => b.count - a.count)
    s.countries_unknown = convs.filter((c) => !c.country).length
  }
  s.timeline = convs.length ? timeline(convs, start, end) : null
  // quality: answers that link a source page, answers that refer to the offices, most cited pages
  if (bot.length) {
    const cited: Record<string, { url: string; title: string; count: number }> = {}
    let withLink = 0, referral = 0
    for (const m of bot) {
      const links = [...String(m.content || '').matchAll(LINK)]
      if (links.length) withLink++
      if (REFERRAL.test(String(m.content || '').replace(LINK, ' '))) referral++ // link titles ("Orari degli uffici") do not count
      const seen = new Set<string>()
      for (const [, title, url] of links) {
        const u = url.replace(/[#?].*$/, '').replace(/\/$/, '')
        if (seen.has(u)) continue
        seen.add(u)
        cited[u] ||= { url, title: title.trim(), count: 0 }
        cited[u].count++
      }
    }
    s.quality = {
      answers: bot.length,
      with_source: withLink,
      with_source_rate: Math.round((100 * withLink) / bot.length),
      referrals: referral,
      referral_rate: Math.round((100 * referral) / bot.length),
      top_pages: Object.values(cited).sort((a, b) => b.count - a.count).slice(0, 8),
    }
  }
  return s
}

const json = (text: string) => {
  const m = /\{[\s\S]*\}/.exec(String(text || ''))
  if (!m) throw new Error('risposta non in JSON')
  return JSON.parse(m[0])
}

/** Themes: the model names 3–8 categories and assigns each conversation; the shares are counted here. */
async function classifyThemes(model: string, convs: any[], msgs: any[]) {
  const byConv: Record<string, string[]> = {}
  for (const m of msgs) if (m.role === 'user') (byConv[m.conversation_id] ||= []).push(String(m.content).replace(/\s+/g, ' ').slice(0, 220))
  const items = convs.filter((c) => byConv[c.id]?.length).map((c) => byConv[c.id].slice(0, 3).join(' / '))
  if (items.length < 3) return null
  const MAX = 250
  const sample = items.length <= MAX ? items : Array.from({ length: MAX }, (_, i) => items[Math.floor((i * items.length) / MAX)])
  const r = await llm(model, [{
    role: 'user',
    content: `Classifica le conversazioni di un assistente virtuale in categorie tematiche.
Crea da 3 a 8 categorie chiare e concrete (nome breve, massimo 5 parole; descrizione di una frase su cosa chiedono gli utenti, senza dati personali). Assegna ogni conversazione a una categoria; usa -1 solo se non rientra in nessuna.
Rispondi SOLO con JSON: {"categories":[{"name":"...","description":"..."}],"assign":[indice categoria per ogni conversazione, nello stesso ordine]}

CONVERSAZIONI (${sample.length}):
${sample.map((q, i) => `${i}. ${q}`).join('\n')}`,
  }], { temperature: 0, max_tokens: 3000 })
  const j = json(r.text)
  const cats = (j.categories || []).slice(0, 8).map((c: any) => ({ name: String(c.name || '').slice(0, 60), description: String(c.description || '').slice(0, 300), count: 0 }))
  const assign: number[] = Array.isArray(j.assign) ? j.assign : []
  let other = 0, classified = 0
  sample.forEach((_, i) => {
    const k = Number(assign[i])
    if (Number.isInteger(k) && cats[k]) { cats[k].count++; classified++ } else other++
  })
  if (!classified) return null
  const total = classified + other
  const categories = cats.filter((c: any) => c.count > 0).sort((a: any, b: any) => b.count - a.count)
    .map((c: any) => ({ ...c, pct: Math.round((1000 * c.count) / total) / 10 }))
  if (other) categories.push({ name: 'Altro', description: 'Conversazioni che non rientrano nei temi principali.', count: other, pct: Math.round((1000 * other) / total) / 10 })
  return { categories, classified: total, total: items.length, sampled: items.length > sample.length }
}

const CH: Record<string, string> = { web: 'widget del sito', standalone: 'pagina dedicata', telegram: 'Telegram', whatsapp: 'WhatsApp', instagram: 'Instagram', messenger: 'Messenger', email: 'email' }
const delta = (cur: number | null | undefined, prev: number | null | undefined) =>
  cur == null || prev == null || !prev ? null : Math.round(((cur - prev) / prev) * 1000) / 10

/** Narrative sections written by the model from the computed data only. */
async function narratives(c: any, label: string, s: any, prev: any, themes: any, msgs: any[]) {
  const unanswered = msgs.filter((m) => m.role === 'user' && m.no_answer).map((m) => String(m.content).replace(/\s+/g, ' ').slice(0, 200)).slice(0, 60)
  const negative = msgs.filter((m) => m.feedback === -1).map((m) => String(m.content).replace(/\s+/g, ' ').slice(0, 260)).slice(0, 15)
  const data = {
    periodo: label,
    numeri: {
      conversazioni: s.conversations, messaggi: s.messages, domande_utenti: s.user_messages, media_messaggi_per_conversazione: s.avg_messages,
      percentuale_domande_con_risposta: s.answered_rate, domande_senza_risposta: s.no_answer, feedback_positivi: s.thumbs_up, feedback_negativi: s.thumbs_down,
      canali: Object.fromEntries(Object.entries(s.by_channel || {}).map(([k, v]) => [CH[k] || k, v])),
      ...(s.voice_messages ? { messaggi_vocali: s.voice_messages, minuti_vocali: s.voice_minutes } : {}),
      ...(s.escalations !== undefined ? { passate_a_operatore: s.escalations } : {}),
    },
    confronto_periodo_precedente: prev ? {
      periodo: prev.label, conversazioni: prev.stats.conversations, messaggi: prev.stats.messages,
      percentuale_domande_con_risposta: prev.stats.answered_rate, feedback_positivi: prev.stats.thumbs_up, feedback_negativi: prev.stats.thumbs_down,
      variazione_conversazioni_percento: delta(s.conversations, prev.stats.conversations),
    } : 'non disponibile',
    temi: themes ? themes.categories.map((t: any) => ({ tema: t.name, descrizione: t.description, percentuale: t.pct })) : 'non disponibili',
    qualita: s.quality ? {
      risposte_con_link_a_una_fonte_percento: s.quality.with_source_rate, risposte_che_rimandano_agli_uffici_percento: s.quality.referral_rate,
      pagine_piu_citate: s.quality.top_pages.map((p: any) => `${p.title} (${p.count})`),
    } : 'non disponibile',
    domande_senza_risposta: unanswered,
    risposte_con_feedback_negativo: negative,
  }
  const r = await llm(c.model || 'anthropic/claude-sonnet-5-5', [{
    role: 'user',
    content: `Scrivi i testi del report sull'assistente virtuale di "${c.name}" per il periodo ${label}, da mostrare al cliente finale.
Tono analitico, sobrio e non di parte: descrivi quello che i dati mostrano, senza enfasi promozionale e senza minimizzare i problemi.
REGOLE:
- Usa solo i numeri presenti nei DATI; non inventarne altri e non arrotondarli diversamente. Se un dato manca, non parlarne.
- Non affermare benefici (tempo risparmiato, costi evitati, soddisfazione) se non sono calcolabili dai DATI; se ne indichi uno, scrivi su quale dato si basa.
- Non riportare dati personali (nomi, email, telefoni, indirizzi, codici) anche se compaiono nelle domande; parla dei temi, non delle persone.
- Italiano chiaro, frasi brevi, paragrafi di 2-4 frasi; elenchi puntati "- " solo dove servono; niente titoli.
Rispondi SOLO con JSON con queste chiavi (testo in Markdown semplice):
{"intro": "3-5 frasi: cosa hanno chiesto gli utenti nel periodo, in modo concreto, e il quadro generale",
 "numbers": "2-4 frasi di commento ai numeri e, se disponibile, al confronto con il periodo precedente",
 "themes": "2-3 frasi sui temi principali e su cosa indicano",
 "quality": "qualità delle risposte e lacune: risposte con fonte, domande senza risposta, rimandi agli uffici, contenuti che gli utenti cercano e non trovano sul sito; tono costruttivo e fattuale",
 "conclusions": "cosa emerge dai dati e 3-6 priorità concrete per il periodo successivo (percorsi poco chiari, link da verificare, informazioni da aggiungere), come elenco puntato"}

DATI:
${JSON.stringify(data, null, 1)}`,
  }], { temperature: 0.3, max_tokens: 2500 })
  const j = json(r.text)
  const t = (k: string) => (typeof j[k] === 'string' ? j[k].trim() : '')
  return { intro: t('intro'), numbers: t('numbers'), themes: t('themes'), quality: t('quality'), conclusions: t('conclusions') }
}

export const SECTION_TITLES: Record<string, string> = {
  intro: 'Introduzione', numbers: 'Numero di conversazioni', themes: 'Temi delle conversazioni', quality: 'Qualità e lacune', conclusions: 'Conclusioni e priorità',
}

/** Plain markdown of the sections (email body, "Copia testo", older viewers). */
export function contentToMarkdown(content: any) {
  const t = content?.text || {}
  const out: string[] = []
  if (t.intro) out.push(`## ${SECTION_TITLES.intro}\n\n${t.intro}`)
  if (t.numbers) out.push(`## ${SECTION_TITLES.numbers}\n\n${t.numbers}`)
  const th = content?.themes?.categories || []
  if (th.length || t.themes) out.push(`## ${SECTION_TITLES.themes}\n\n${t.themes || ''}\n\n${th.map((c: any) => `- **${c.name}** (${String(c.pct).replace('.', ',')}%): ${c.description}`).join('\n')}`.trim())
  if (t.quality) out.push(`## ${SECTION_TITLES.quality}\n\n${t.quality}`)
  if (t.conclusions) out.push(`## ${SECTION_TITLES.conclusions}\n\n${t.conclusions}`)
  return out.join('\n\n')
}

/** The whole report: figures of the period and of the previous one, themes, texts. */
export async function buildReportContent(sb: any, c: any, start: string, end: string, kind: string) {
  const features = await getFeatures(sb)
  const label = periodLabel(kind, start, end)
  const { convs, msgs } = await periodData(sb, c.id, start, end)
  const stats = aggregate(convs, msgs, features, start, end)
  const p = previousPeriod(kind, start, end)
  let previous: any = null
  try {
    const pd = await periodData(sb, c.id, p.start, p.end)
    if (pd.convs.length) {
      const ps = aggregate(pd.convs, pd.msgs, features, p.start, p.end)
      previous = { start: p.start, end: p.end, label: periodLabel(kind, p.start, p.end), stats: { conversations: ps.conversations, messages: ps.messages, user_messages: ps.user_messages, answered_rate: ps.answered_rate, thumbs_up: ps.thumbs_up, thumbs_down: ps.thumbs_down, avg_messages: ps.avg_messages } }
    }
  } catch (e) { console.warn('previous period', (e as Error).message) }
  const model = c.model || 'anthropic/claude-sonnet-5-5'
  let themes = null
  if (convs.length) {
    try { themes = await classifyThemes(model, convs, msgs) } catch (e) { console.warn('themes', (e as Error).message) }
  }
  let text = { intro: '', numbers: '', themes: '', quality: '', conclusions: '' }
  if (convs.length) {
    try { text = await narratives(c, label, stats, previous, themes, msgs) } catch (e) { console.warn('narratives', (e as Error).message) }
  } else {
    text.intro = `Nel periodo ${label} l’assistente non ha ricevuto conversazioni.`
  }
  const content = { version: 2, kind, period: { start, end, label }, previous, generated_at: new Date().toISOString(), stats, themes, text }
  // stats keeps the keys of the earlier reports (reports list, email figures)
  const flat = { ...stats }
  delete flat.timeline
  delete flat.quality
  return { content, stats: flat, body_md: contentToMarkdown(content), subject: `${c.name} — Report assistente virtuale · ${label}` }
}
