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
import { activeDays, isLowData, LOW_DATA, writeTexts } from './report-text.ts'
import { buildExample, pickExamples, scoreConversations } from './report-examples.ts'
import { buildFaq, faqVisible, logFaqUsage } from './faq.ts'
import { LEGACY_LANG, localeOf, type Lang } from './langs.ts'
import { tm } from './mail-texts.ts'
import { inLanguage, LANG_FOR_MODEL } from './lang-check.ts'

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

/**
 * Real conversations of a client in a period: test conversations (Prova tab, is_test, migration 0023) never count.
 * Falls back to all conversations only when the column does not exist yet (before 0023 nothing was stored as a test).
 */
export async function realConversations(sb: any, clientId: string, from: string, to: string, cols: string[]) {
  const q = (c: string, real: boolean) => fetchAll((a, b) => {
    let x = sb.from('wa_conversations').select(c).eq('client_id', clientId).gte('created_at', from).lte('created_at', to)
    if (real) x = x.eq('is_test', false)
    return x.order('created_at').range(a, b)
  })
  for (const c of cols) {
    try { return await q(c, true) } catch (e) {
      if (/is_test/.test((e as Error).message)) { try { return await q(c, false) } catch { /* next column set */ } }
    }
  }
  throw new Error('Conversazioni non leggibili')
}

/** Conversations and messages of a period (paginated; columns of recent migrations are optional; no test conversations). */
export async function periodData(sb: any, clientId: string, start: string, end: string) {
  const from = `${start}T00:00:00Z`, to = `${end}T23:59:59.999Z`
  const convs: any[] = await realConversations(sb, clientId, from, to, ['id,channel,status,message_count,lead_email,created_at,country', 'id,channel,status,message_count,lead_email,created_at'])
  const ids = convs.map((c) => c.id)
  const msgs: any[] = []
  let cols = 'id,conversation_id,role,content,no_answer,feedback,created_at,sources,input_type,audio_seconds'
  for (let i = 0; i < ids.length; i += 150) {
    const chunk = ids.slice(i, i + 150)
    const q = (c: string) => fetchAll((a, b) => sb.from('wa_messages').select(c).in('conversation_id', chunk).order('created_at').range(a, b))
    try { msgs.push(...(await q(cols))) } catch {
      cols = 'id,conversation_id,role,content,no_answer,feedback,created_at,sources' // migration 0019 not run yet
      msgs.push(...(await q(cols)))
    }
  }
  return { convs, msgs }
}

const LINK = /\[([^\]]{1,160})\]\((https?:\/\/[^\s)]+)\)/g
// answers that send the visitor to the offices / contacts (recognised from the answer's text)
// (Italian, plus the same ideas in English, German, French and Spanish, for assistants that answer in those languages)
const REFERRAL = /\b(contatt\w*|rivolg\w*|uffic\w*|sportell\w*|telefon\w*|chiam\w*|scriv\w* (a|all)|recarsi|recati|recandosi|contact\w*|get in touch|office\w*|kontaktier\w*|wenden sie sich|büro\w*|adressez-vous|bureau\w*|téléphon\w*|diríjase|diríjete|oficina\w*|llam\w*)\b/i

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
async function classifyThemes(model: string, convs: any[], msgs: any[], lang: Lang = LEGACY_LANG) {
  const byConv: Record<string, string[]> = {}
  for (const m of msgs) if (m.role === 'user') (byConv[m.conversation_id] ||= []).push(String(m.content).replace(/\s+/g, ' ').slice(0, 220))
  const ids = convs.filter((c) => byConv[c.id]?.length).map((c) => c.id)
  const items = ids.map((id) => byConv[id].slice(0, 3).join(' / '))
  if (items.length < 3) return null
  const MAX = 250
  const pickIdx = items.length <= MAX ? items.map((_, i) => i) : Array.from({ length: MAX }, (_, i) => Math.floor((i * items.length) / MAX))
  const sample = pickIdx.map((i) => items[i])
  const r = await llm(model, [{
    role: 'user',
    content: `Classifica le conversazioni di un assistente virtuale in categorie tematiche.
Crea da 3 a 8 categorie chiare e concrete (nome breve, massimo 5 parole; descrizione di una frase su cosa chiedono gli utenti, senza dati personali). Scrivi nomi e descrizioni in ${LANG_FOR_MODEL[lang]}, qualunque sia la lingua delle conversazioni. Assegna ogni conversazione a una categoria; usa -1 solo se non rientra in nessuna.
Rispondi SOLO con JSON: {"categories":[{"name":"...","description":"..."}],"assign":[indice categoria per ogni conversazione, nello stesso ordine]}

CONVERSAZIONI (${sample.length}):
${sample.map((q, i) => `${i}. ${q}`).join('\n')}`,
  }], { temperature: 0, max_tokens: 3000 })
  const j = json(r.text)
  const cats = (j.categories || []).slice(0, 8).map((c: any) => ({ name: String(c.name || '').slice(0, 60), description: String(c.description || '').slice(0, 300), count: 0 }))
  // names and descriptions in the report's language, translated when the model wrote them in Italian (lang-check.ts)
  const tr = await inLanguage(model, lang, Object.fromEntries(cats.flatMap((c: any, k: number) => [[`n${k}`, c.name], [`d${k}`, c.description]])))
  cats.forEach((c: any, k: number) => { c.name = String(tr[`n${k}`] || c.name).slice(0, 60); c.description = String(tr[`d${k}`] || c.description).slice(0, 300) })
  const assign: number[] = Array.isArray(j.assign) ? j.assign : []
  let other = 0, classified = 0
  const byId: Record<string, number> = {} // conversation → category index (for the examples' themes)
  sample.forEach((_, i) => {
    const k = Number(assign[i])
    if (Number.isInteger(k) && cats[k]) { cats[k].count++; classified++; byId[ids[pickIdx[i]]] = k } else other++
  })
  if (!classified) return null
  const total = classified + other
  const categories = cats.filter((c: any) => c.count > 0).sort((a: any, b: any) => b.count - a.count)
    .map((c: any) => ({ ...c, pct: Math.round((1000 * c.count) / total) / 10 }))
  if (other) categories.push({ name: tm(lang, 'rp_other'), description: tm(lang, 'rp_other_desc'), count: other, pct: Math.round((1000 * other) / total) / 10 })
  const convThemes = Object.fromEntries(Object.entries(byId).map(([id, k]) => [id, cats[k].name]))
  return { categories, classified: total, total: items.length, sampled: items.length > sample.length, convThemes }
}

/** Section titles in the report's language (Italian for reports made before the languages). */
export const sectionTitle = (id: string, lang: string = LEGACY_LANG) => tm(lang, `rp_sec_${id}`)
export const SECTION_TITLES: Record<string, string> = Object.fromEntries(['intro', 'numbers', 'faq', 'examples', 'themes', 'quality', 'conclusions'].map((id) => [id, sectionTitle(id)]))

function knowledgeDay(d: string, tz = 'Europe/Rome', lang: string = LEGACY_LANG) {
  try { return new Intl.DateTimeFormat(localeOf(lang), { timeZone: tz, day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(d)) } catch { return String(d).slice(0, 10) }
}
const pct1 = (v: unknown, lang: string) => new Intl.NumberFormat(localeOf(lang), { maximumFractionDigits: 1 }).format(Number(v) || 0)

/** Plain markdown of the sections (email body, "Copia testo", older viewers), in the report's language (content.lang). */
export function contentToMarkdown(content: any) {
  const lang = content?.lang || LEGACY_LANG
  const T = (id: string) => sectionTitle(id, lang)
  const t = content?.text || {}
  const out: string[] = []
  if (t.intro) out.push(`## ${T('intro')}\n\n${t.intro}`)
  if (t.numbers) out.push(`## ${T('numbers')}\n\n${t.numbers}`)
  const kn = content?.knowledge
  if (kn?.last_update) out.push(`_${tm(lang, 'rp_md_site_update', { date: knowledgeDay(kn.last_update, kn.tz, lang) })}${kn.pages_indexed != null ? tm(lang, 'rp_md_pages', { n: kn.pages_indexed }) : ''}._`)
  const th = content?.themes?.categories || []
  if (th.length || t.themes) out.push(`## ${T('themes')}\n\n${t.themes || ''}\n\n${th.map((c: any) => `- **${c.name}** (${pct1(c.pct, lang)}%): ${c.description}`).join('\n')}`.trim())
  const fq = faqVisible(content?.faq)
  if (fq.length) out.push(`## ${T('faq')}\n\n${t.faq ? `${t.faq}\n\n` : ''}${fq.map((g: any) => `- **${g.title}**${g.category ? ` (${g.category})` : ''}: ${content.faq.low ? tm(lang, 'rp_n_questions', { n: g.count }) : `${tm(lang, 'rp_n_questions', { n: g.count })}, ${pct1(g.pct, lang)}%`}`).join('\n')}`)
  if (t.quality) out.push(`## ${T('quality')}\n\n${t.quality}`)
  const ex = (content?.examples || []).filter((e: any) => e.approved && e.summary)
  if (ex.length) out.push(`## ${T('examples')}\n\n${ex.map((e: any) => `- ${e.theme ? `**${e.theme}**: ` : ''}${e.summary}`).join('\n')}`)
  if (t.conclusions) out.push(`## ${T('conclusions')}\n\n${t.conclusions}`)
  return out.join('\n\n')
}

/**
 * The whole report: figures of the period and of the previous one, themes, texts. lang: the report's language
 * (recipient-lang.ts reportLang): texts, theme and question names, labels and the PDF; the conversations of the
 * examples stay in their own language, with a translation when it differs (report-examples.ts).
 */
export async function buildReportContent(sb: any, c: any, start: string, end: string, kind: string, lang: Lang = LEGACY_LANG) {
  const features = await getFeatures(sb)
  const label = periodLabel(kind, start, end, lang)
  const { convs, msgs } = await periodData(sb, c.id, start, end)
  const stats = aggregate(convs, msgs, features, start, end)
  const p = previousPeriod(kind, start, end)
  let previous: any = null
  let prevMsgs: any[] | null = null
  try {
    const pd = await periodData(sb, c.id, p.start, p.end)
    prevMsgs = pd.msgs
    if (pd.convs.length) {
      const ps = aggregate(pd.convs, pd.msgs, features, p.start, p.end)
      previous = { start: p.start, end: p.end, label: periodLabel(kind, p.start, p.end, lang), stats: { conversations: ps.conversations, messages: ps.messages, user_messages: ps.user_messages, answered_rate: ps.answered_rate, thumbs_up: ps.thumbs_up, thumbs_down: ps.thumbs_down, avg_messages: ps.avg_messages } }
    }
  } catch (e) { console.warn('previous period', (e as Error).message) }
  const model = c.model || 'anthropic/claude-sonnet-5-5'
  let themes = null
  if (convs.length) {
    try { themes = await classifyThemes(model, convs, msgs, lang) } catch (e) { console.warn('themes', (e as Error).message) }
  }
  // frequent questions grouped by meaning, in the Themes' categories (faq.ts)
  let faq: any = null
  if (convs.length && enabledSections(c).includes('faq')) {
    try {
      faq = await buildFaq(sb, c, msgs, { prevMsgs, categories: ((themes as any)?.categories || []).map((t: any) => t.name).filter((n: string) => n !== tm(lang, 'rp_other')), conversations: convs.length, lang })
      // the calculation's cost goes to wa_usage_log (not to the conversations), and is not kept in the report
      await logFaqUsage(sb, c.id, faq.usage, { source: 'report', period: `${start}..${end}`, questions: faq.total_questions })
      delete faq.usage
    } catch (e) { console.warn('faq', (e as Error).message) }
  }
  let text = { intro: '', numbers: '', themes: '', faq: '', quality: '', conclusions: '' }
  let check: any = null
  const days = activeDays(convs)
  if (convs.length) {
    try {
      const r = await writeTexts({ client: c, label, s: stats, prev: previous, themes, faq, msgs, days, enabled: enabledSections(c), lang })
      text = r.texts
      check = r.check
    } catch (e) { console.warn('report texts', (e as Error).message) }
  } else {
    text.intro = tm(lang, 'rp_no_conversations', { period: label })
  }
  // conversation examples: automatic proposal, anonymised, to approve one by one (report-examples.ts)
  const convThemes = (themes as any)?.convThemes || {}
  if (themes) delete (themes as any).convThemes
  let examples: any[] = []
  if (convs.length && enabledSections(c).includes('examples')) {
    try {
      const picks = pickExamples(scoreConversations(convs, msgs, convThemes))
      examples = (await Promise.all(picks.map((p) => buildExample(sb, c, p.id, p.theme, true, lang).catch((e) => { console.warn('example', (e as Error).message); return null })))).filter(Boolean)
    } catch (e) { console.warn('examples', (e as Error).message) }
  }
  // when the assistant's knowledge of the site was last refreshed (last successful crawl / automatic update)
  let pagesIndexed: number | null = null
  try {
    const { count } = await sb.from('wa_pages').select('id', { count: 'exact', head: true }).eq('client_id', c.id).eq('kind', 'page').eq('status', 'ok').eq('enabled', true)
    pagesIndexed = count ?? null
  } catch { /* figure only */ }
  const knowledge = { last_update: c.last_crawl_at || null, pages_indexed: pagesIndexed, tz: c.timezone || 'Europe/Rome' }
  const content = { version: 2, lang, kind, period: { start, end, label }, previous, generated_at: new Date().toISOString(), stats, themes, faq, text, text_check: check, active_days: days, conv_themes: convThemes, examples, knowledge }
  // stats keeps the keys of the earlier reports (reports list, email figures)
  const flat = { ...stats, content_updated_at: knowledge.last_update }
  delete flat.timeline
  delete flat.quality
  return { content, stats: flat, body_md: contentToMarkdown(content), subject: tm(lang, 'rp_subject', { name: c.name, period: label }) }
}

const ALL_SECTIONS = ['cover', 'index', 'intro', 'numbers', 'themes', 'faq', 'quality', 'examples', 'conclusions']
/** Sections enabled for the client (wa_clients.report_settings, migration 0021); all of them by default. */
function enabledSections(c: any) {
  const saved = Array.isArray(c?.report_settings?.sections) ? c.report_settings.sections : []
  return ALL_SECTIONS.filter((id) => saved.find((x: any) => x?.id === id)?.enabled !== false)
}

/** How much data a period has, before generating (the panel warns when it is little). */
export async function periodVolume(sb: any, clientId: string, start: string, end: string) {
  const from = `${start}T00:00:00Z`, to = `${end}T23:59:59.999Z`
  const convs = await realConversations(sb, clientId, from, to, ['created_at'])
  const days = activeDays(convs)
  return { conversations: convs.length, active_days: days, low: isLowData(convs.length, days), thresholds: LOW_DATA }
}
