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
