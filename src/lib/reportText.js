import { tm } from '../../supabase/functions/_shared/mail-texts.ts'
import { localeOf } from '../../supabase/functions/_shared/langs.ts'

/**
 * Report text for "Copia testo": readable plain text from the report's markdown (bullets as •, links as
 * "testo (url)", tables as tab-separated rows), so it pastes well in an email or a document.
 */
export function reportPlainText(md, { title, period } = {}) {
  const body = String(md || '').replace(/\r\n/g, '\n').split('\n')
    .filter((l) => !/^\s*\|?\s*:?-{2,}[-|:\s]*$/.test(l)) // table separator rows
    .map((l) => {
      if (/^\s*\|.*\|\s*$/.test(l)) return l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()).join('\t')
      return l.replace(/^#{1,6}\s+/, '').replace(/^\s*[-*+]\s+/, '• ').replace(/^\s*>\s?/, '')
    })
    .join('\n')
    .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '$1 ($2)')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return [title, period].filter(Boolean).concat(['', body]).join('\n').trim()
}

/** Markdown of a sectioned report, in the report's language (same as contentToMarkdown in
 *  supabase/functions/_shared/report-data.ts; texts in mail-texts.ts). */
export function contentToMarkdown(content) {
  const lang = content?.lang || 'it'
  const T = (id) => tm(lang, `rp_sec_${id}`)
  const pct = (v) => new Intl.NumberFormat(localeOf(lang), { maximumFractionDigits: 1 }).format(Number(v) || 0)
  const t = content?.text || {}
  const out = []
  if (t.intro) out.push(`## ${T('intro')}\n\n${t.intro}`)
  if (t.numbers) out.push(`## ${T('numbers')}\n\n${t.numbers}`)
  const th = content?.themes?.categories || []
  if (th.length || t.themes) out.push(`## ${T('themes')}\n\n${t.themes || ''}\n\n${th.map((c) => `- **${c.name}** (${pct(c.pct)}%): ${c.description}`).join('\n')}`.trim())
  const fq = faqVisible(content?.faq)
  if (fq.length) out.push(`## ${T('faq')}\n\n${t.faq ? `${t.faq}\n\n` : ''}${fq.map((g) => `- **${g.title}**${g.category ? ` (${g.category})` : ''}: ${content.faq.low ? tm(lang, 'rp_n_questions', { n: g.count }) : `${tm(lang, 'rp_n_questions', { n: g.count })}, ${pct(g.pct)}%`}`).join('\n')}`)
  if (t.quality) out.push(`## ${T('quality')}\n\n${t.quality}`)
  const ex = (content?.examples || []).filter((e) => e.approved && e.summary)
  if (ex.length) out.push(`## ${T('examples')}\n\n${ex.map((e) => `- ${e.theme ? `**${e.theme}**: ` : ''}${e.summary}`).join('\n')}`)
  if (t.conclusions) out.push(`## ${T('conclusions')}\n\n${t.conclusions}`)
  return out.join('\n\n')
}

/** Frequent questions shown in the report (same rule as faqVisible in supabase/functions/_shared/faq.ts). */
export function faqVisible(faq) {
  const g = (faq?.groups || []).filter((x) => x.count > 1)
  if (!g.length) return []
  return faq.low ? g.slice(0, 5) : g.slice(0, 12)
}
