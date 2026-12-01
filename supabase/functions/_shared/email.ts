/**
 * Sardesk email layout ("Cala Elettrica", light): the same markup for every email we send from the Edge Functions
 * (team invitation, reports, escalation, operator replies) and for the Supabase Auth templates in
 * docs/email-templates (generated from this file by scripts/build-email-templates.mjs).
 *
 * Built for email clients, not browsers: tables, inline styles, no web fonts or CSS classes, a solid button colour
 * under the gradient (Outlook ignores gradients), light colour scheme declared, and the link always repeated as text
 * under the button. Keep it plain: no external images.
 */

export const C = {
  page: '#EEF1F6',
  card: '#FFFFFF',
  border: '#E1E5EE',
  heading: '#0B1020',
  text: '#3A4254',
  muted: '#6B7385',
  link: '#07766F', // teal dark enough for text on white (5.5:1)
  teal: '#22E6D6',
  violet: '#8B6CFF',
  onButton: '#04070C',
  soft: '#F4F6FA',
}
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"

export const escHtml = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export type EmailParts = {
  /** hidden preview line shown by inboxes next to the subject */
  preheader?: string
  title: string
  /** HTML paragraphs (already escaped where needed) */
  body: string[]
  button?: { label: string; url: string }
  /** a short code shown big (re-authentication) */
  code?: string
  /** small grey text under the button / code */
  note?: string
  /** small text at the very bottom (why you got this email) */
  footer?: string
  /** free HTML block after the body (reports) */
  extra?: string
  /** brand line next to "Sardesk", e.g. the client's name */
  brandSuffix?: string
  /** max width of the card (reports are wider) */
  width?: number
}

export function p(html: string) {
  return `<p style="margin:0 0 14px;font-family:${FONT};font-size:15px;line-height:1.6;color:${C.text}">${html}</p>`
}

/** Bulletproof button: solid teal cell with the brand gradient on top where supported. */
export function button(label: string, url: string) {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 18px"><tr>
<td align="center" bgcolor="${C.teal}" style="border-radius:12px;background-color:${C.teal};background-image:linear-gradient(115deg,${C.teal},${C.violet})">
<a href="${url}" target="_blank" style="display:inline-block;padding:13px 24px;font-family:${FONT};font-size:15px;font-weight:700;line-height:1.2;color:${C.onButton};text-decoration:none;border-radius:12px">${escHtml(label)}</a>
</td></tr></table>`
}

/** The link repeated as text, for clients that block buttons. */
export function linkFallback(url: string) {
  return `<p style="margin:0 0 16px;font-family:${FONT};font-size:13px;line-height:1.55;color:${C.muted}">Se il pulsante non funziona, copia e incolla questo indirizzo nel browser:<br>
<a href="${url}" target="_blank" style="color:${C.link};text-decoration:underline;word-break:break-all">${url}</a></p>`
}

export function emailHtml(e: EmailParts) {
  const w = e.width || 560
  const pre = e.preheader ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${escHtml(e.preheader)}&#8199;&#847;&#8199;&#847;&#8199;&#847;</div>` : ''
  const code = e.code ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 18px"><tr><td style="padding:14px 22px;border-radius:12px;background-color:${C.soft};border:1px solid ${C.border};font-family:'SFMono-Regular',Menlo,Consolas,monospace;font-size:28px;font-weight:700;letter-spacing:6px;color:${C.heading}">${e.code}</td></tr></table>` : ''
  return `<!doctype html>
<html lang="it">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${escHtml(e.title)}</title>
</head>
<body style="margin:0;padding:0;background-color:${C.page}">
${pre}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.page}" style="background-color:${C.page}">
<tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:${w}px;width:100%">
<tr><td style="padding:0 6px 14px;font-family:${FONT};font-size:17px;font-weight:800;letter-spacing:-0.3px;color:${C.heading}">
<span style="color:${C.teal}">&#9650;</span>&nbsp;Sardesk${e.brandSuffix ? `<span style="font-weight:500;color:${C.muted}">&nbsp;&middot;&nbsp;${escHtml(e.brandSuffix)}</span>` : ''}
</td></tr>
<tr><td bgcolor="${C.card}" style="background-color:${C.card};border:1px solid ${C.border};border-radius:18px;overflow:hidden">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
<tr><td height="5" bgcolor="${C.teal}" style="height:5px;line-height:5px;font-size:0;background-color:${C.teal};background-image:linear-gradient(90deg,${C.teal},${C.violet})">&nbsp;</td></tr>
<tr><td style="padding:30px 30px 14px">
<h1 style="margin:0 0 16px;font-family:${FONT};font-size:22px;line-height:1.3;font-weight:700;letter-spacing:-0.3px;color:${C.heading}">${escHtml(e.title)}</h1>
${e.body.join('\n')}
${e.button ? button(e.button.label, e.button.url) + linkFallback(e.button.url) : ''}
${code}
${e.extra || ''}
${e.note ? `<p style="margin:0 0 16px;font-family:${FONT};font-size:13px;line-height:1.55;color:${C.muted}">${e.note}</p>` : ''}
</td></tr>
</table>
</td></tr>
<tr><td style="padding:16px 8px 0;font-family:${FONT};font-size:12px;line-height:1.55;color:${C.muted};text-align:center">
${e.footer || 'Hai ricevuto questa email da Sardesk.'}
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`
}

/** Plain-text version: title, paragraphs without tags, the link, the code, the note. */
export function emailText(e: EmailParts) {
  const strip = (h: string) => h.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').trim()
  return [
    'Sardesk', '', e.title, '',
    ...e.body.map(strip).flatMap((x) => [x, '']),
    e.button ? `${e.button.label}: ${e.button.url}\n` : '',
    e.code ? `Codice: ${e.code}\n` : '',
    e.note ? strip(e.note) : '',
    '', strip(e.footer || ''),
  ].filter((x, i, a) => !(x === '' && a[i - 1] === '')).join('\n').trim()
}

/** Minimal markdown → email HTML (report bodies): headings, bold, lists, links, paragraphs, in the layout's colours. */
export function mdToEmailHtml(md: string) {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const inline = (s: string) => s.replace(/\*\*([^*]+)\*\*/g, `<b style="color:${C.heading}">$1</b>`).replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, `<a href="$2" style="color:${C.link}">$1</a>`)
  let html = ''
  let inList = false
  for (const raw of String(md || '').split('\n')) {
    const l = raw.trimEnd()
    const h = /^(#{1,3})\s+(.*)$/.exec(l)
    if (h) {
      if (inList) { html += '</ul>'; inList = false }
      const size = h[1].length === 1 ? 20 : h[1].length === 2 ? 17 : 15
      html += `<h${h[1].length + 1} style="margin:22px 0 8px;font-family:${FONT};font-size:${size}px;line-height:1.35;font-weight:700;color:${C.heading}">${inline(esc(h[2]))}</h${h[1].length + 1}>`
      continue
    }
    if (/^\s*[-*]\s+/.test(l)) {
      if (!inList) { html += `<ul style="margin:4px 0 14px;padding:0 0 0 20px;font-family:${FONT};font-size:15px;line-height:1.6;color:${C.text}">`; inList = true }
      html += `<li style="margin:3px 0">${inline(esc(l.replace(/^\s*[-*]\s+/, '')))}</li>`
      continue
    }
    if (inList) { html += '</ul>'; inList = false }
    if (!l.trim()) continue
    html += p(inline(esc(l)))
  }
  if (inList) html += '</ul>'
  return html
}
