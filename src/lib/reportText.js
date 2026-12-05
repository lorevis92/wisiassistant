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

const SECTION_TITLES = { examples: 'Esempi di conversazioni', intro: 'Introduzione', numbers: 'Numero di conversazioni', themes: 'Temi delle conversazioni', quality: 'Qualità e lacune', conclusions: 'Conclusioni e priorità' }

/** Markdown of a sectioned report (same as contentToMarkdown in supabase/functions/_shared/report-data.ts). */
export function contentToMarkdown(content) {
  const t = content?.text || {}
  const out = []
  if (t.intro) out.push(`## ${SECTION_TITLES.intro}\n\n${t.intro}`)
  if (t.numbers) out.push(`## ${SECTION_TITLES.numbers}\n\n${t.numbers}`)
  const th = content?.themes?.categories || []
  if (th.length || t.themes) out.push(`## ${SECTION_TITLES.themes}\n\n${t.themes || ''}\n\n${th.map((c) => `- **${c.name}** (${String(c.pct).replace('.', ',')}%): ${c.description}`).join('\n')}`.trim())
  const fq = faqVisible(content?.faq)
  if (fq.length) out.push(`## Domande più frequenti\n\n${t.faq ? `${t.faq}\n\n` : ''}${fq.map((g) => `- **${g.title}**${g.category ? ` (${g.category})` : ''}: ${content.faq.low ? `${g.count} domande` : `${g.count} domande, ${String(g.pct).replace('.', ',')}%`}`).join('\n')}`)
  if (t.quality) out.push(`## ${SECTION_TITLES.quality}\n\n${t.quality}`)
  const ex = (content?.examples || []).filter((e) => e.approved && e.summary)
  if (ex.length) out.push(`## ${SECTION_TITLES.examples}\n\n${ex.map((e) => `- ${e.theme ? `**${e.theme}**: ` : ''}${e.summary}`).join('\n')}`)
  if (t.conclusions) out.push(`## ${SECTION_TITLES.conclusions}\n\n${t.conclusions}`)
  return out.join('\n\n')
}

/** Frequent questions shown in the report (same rule as faqVisible in supabase/functions/_shared/faq.ts). */
export function faqVisible(faq) {
  const g = (faq?.groups || []).filter((x) => x.count > 1)
  if (!g.length) return []
  return faq.low ? g.slice(0, 5) : g.slice(0, 12)
}
