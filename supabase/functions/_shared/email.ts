import { BRAND, ECOSYSTEM, ECOSYSTEM_URL, emailLogoUrl } from './brand.ts'
import { tm } from './mail-texts.ts'

/**
 * WiSiAgent email layout (light, Apple-like, as DESIGN.md): the same markup for every email we send from the Edge
 * Functions (team invitation, reports, escalation, bookings, operator replies) and for the Supabase Auth templates in
 * docs/email-templates (generated from this file by scripts/build-email-templates.mjs).
 *
 * Built for email clients, not browsers: tables, inline styles, no web fonts or CSS classes (Inter where installed,
 * then the system font), a solid red button, light colour scheme declared, and the link always repeated as text under
 * the button. One image only: the WiSiAgent logo (public/brand/wisiagent-email.png on the app's address, alt text
 * "WiSiAgent"); with no address configured the logo is written as text.
 * Language: EmailParts.lang (default Italian); the fixed words of the layout come from mail-texts.ts.
 */

export const C = {
  page: '#F5F5F7',
  card: '#FFFFFF',
  border: '#E8E8ED',
  heading: '#1D1D1F',
  text: '#424245',
  muted: '#6E6E73',
  link: '#C4261C', // WiSi red dark enough for text on white (5.4:1)
  red: '#E8352A',
  onButton: '#FFFFFF',
  soft: '#F5F5F7',
}
const FONT = "Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"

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
  /** brand line next to the logo, e.g. the client's name */
  brandSuffix?: string
  /** max width of the card (reports are wider) */
  width?: number
  /** a client's own look (reports, wa_clients.report_brand): logo instead of the WiSiAgent logo, accent colour on the top bar */
  brand?: { name?: string; logoUrl?: string | null; color?: string | null }
  /** address of the WiSiAgent logo image (default: emailLogoUrl(); the Auth templates pass a fixed address) */
  platformLogo?: string
  /** language of the reader (langs.ts): the fixed words of the layout and the html lang; default Italian */
  lang?: string
}

/** A brand colour as a line or band on white: a very light one darkened (same hue) just enough to show. */
function lineOnWhite(h: string) {
  const lum = (x: string) => {
    const c = [1, 3, 5].map((i) => parseInt(x.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
  }
  let c = h
  for (let i = 0; i < 12 && 1.05 / (lum(c) + 0.05) < 1.5; i++) {
    c = '#' + [1, 3, 5].map((k, j) => { const v = parseInt(c.slice(k, k + 2), 16); return Math.round(v + ([29, 29, 31][j] - v) * 0.12).toString(16).padStart(2, '0') }).join('')
  }
  return c
}

export function p(html: string) {
  return `<p style="margin:0 0 14px;font-family:${FONT};font-size:15px;line-height:1.6;color:${C.text}">${html}</p>`
}

/** Bulletproof button: a solid WiSi red pill. */
export function button(label: string, url: string) {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 18px"><tr>
<td align="center" bgcolor="${C.red}" style="border-radius:980px;background-color:${C.red}">
<a href="${url}" target="_blank" style="display:inline-block;padding:13px 26px;font-family:${FONT};font-size:15px;font-weight:600;line-height:1.2;color:${C.onButton};text-decoration:none;border-radius:980px">${escHtml(label)}</a>
</td></tr></table>`
}

/** The link repeated as text, for clients that block buttons. */
/** The address as people read it: host and first part of the path, without the tokens ("www.wisiagent.com/auth/confirm",
 *  "wisiagent.com/invite/…"). The link itself keeps the whole address. */
export function shortLink(url: string) {
  const m = /^https?:\/\/([^/?#]+)(\/[^?#]*)?/i.exec(url)
  if (!m) return url
  const parts = (m[2] || '').split('/').filter(Boolean)
  const head = parts.slice(0, parts[0] === 'auth' ? 2 : 1).join('/')
  const more = parts.length > (parts[0] === 'auth' ? 2 : 1)
  return `${m[1]}${head ? `/${head}` : ''}${more ? '/…' : ''}`
}

export function linkFallback(url: string, lang = 'it') {
  return `<p style="margin:0 0 16px;font-family:${FONT};font-size:13px;line-height:1.55;color:${C.muted}">${tm(lang, 'button_fallback')}<br>
<a href="${url}" target="_blank" style="color:${C.link};text-decoration:underline;word-break:break-all">${shortLink(url)}</a></p>`
}

export function emailHtml(e: EmailParts) {
  const lang = e.lang || 'it'
  const w = e.width || 560
  const custom = /^#[0-9a-f]{6}$/i.test(String(e.brand?.color || ''))
  const accent = custom ? lineOnWhite(String(e.brand!.color)) : ''
  const logo = e.platformLogo ?? emailLogoUrl()
  const ours = logo
    ? `<img src="${escHtml(logo)}" alt="${BRAND}" width="86" height="62" style="display:block;width:86px;height:auto;border:0">`
    : `<span style="font-family:Georgia,'Times New Roman',serif;font-style:italic;font-size:22px;font-weight:700;color:${C.heading}">WiSi</span><span style="font-family:${FONT};font-size:11px;font-weight:800;letter-spacing:3px;color:${C.red}">&nbsp;AGENT</span>`
  const pre = e.preheader ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${escHtml(e.preheader)}&#8199;&#847;&#8199;&#847;&#8199;&#847;</div>` : ''
  const code = e.code ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 18px"><tr><td style="padding:14px 22px;border-radius:12px;background-color:${C.soft};border:1px solid ${C.border};font-family:'SFMono-Regular',Menlo,Consolas,monospace;font-size:28px;font-weight:700;letter-spacing:6px;color:${C.heading}">${e.code}</td></tr></table>` : ''
  return `<!doctype html>
<html lang="${escHtml(lang)}">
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
${e.brand?.logoUrl
    ? `<tr><td style="padding:0 6px 16px"><img src="${escHtml(e.brand.logoUrl)}" alt="${escHtml(e.brand.name || e.brandSuffix || '')}" height="36" style="display:block;height:36px;width:auto;max-width:200px;border:0"></td></tr>`
    : ''}
<tr><td bgcolor="${C.card}" style="background-color:${C.card};border:1px solid ${C.border};border-radius:24px;overflow:hidden">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
${custom ? `<tr><td height="5" bgcolor="${accent}" style="height:5px;line-height:5px;font-size:0;background-color:${accent}">&nbsp;</td></tr>` : ''}
${e.brand?.logoUrl ? '' : `<tr><td style="padding:28px 32px 0"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td style="vertical-align:middle">${ours}</td>${e.brandSuffix ? `<td style="vertical-align:middle;padding-left:14px;font-family:${FONT};font-size:14px;font-weight:500;color:${C.muted}">${escHtml(e.brandSuffix)}</td>` : ''}</tr></table></td></tr>`}
<tr><td style="padding:${e.brand?.logoUrl ? 34 : 22}px 32px 16px">
<h1 style="margin:0 0 16px;font-family:${FONT};font-size:24px;line-height:1.25;font-weight:700;letter-spacing:-0.5px;color:${C.heading}">${escHtml(e.title)}</h1>
${e.body.join('\n')}
${e.button ? button(e.button.label, e.button.url) + linkFallback(e.button.url, lang) : ''}
${code}
${e.extra || ''}
${e.note ? `<p style="margin:0 0 16px;font-family:${FONT};font-size:13px;line-height:1.55;color:${C.muted}">${e.note}</p>` : ''}
</td></tr>
</table>
</td></tr>
<tr><td style="padding:16px 8px 0;font-family:${FONT};font-size:12px;line-height:1.55;color:${C.muted};text-align:center">
${e.footer || tm(lang, 'default_footer', { brand: BRAND })}
${e.brand?.logoUrl ? '' : `<br><span style="color:${C.muted}">${BRAND} &middot; ${tm(lang, 'ecosystem')} <a href="${ECOSYSTEM_URL}" style="color:${C.muted};text-decoration:underline">${ECOSYSTEM}</a></span>`}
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
    BRAND, '', e.title, '',
    ...e.body.map(strip).flatMap((x) => [x, '']),
    e.button ? `${e.button.label}: ${e.button.url}\n` : '',
    e.code ? `${tm(e.lang || 'it', 'code')}: ${e.code}\n` : '',
    e.note ? strip(e.note) : '',
    '', strip(e.footer || ''),
  ].filter((x, i, a) => !(x === '' && a[i - 1] === '')).join('\n').trim()
}

/** Key figures of a report as an email table (same figures and order as the PDF's "In numeri"). */
export function figuresEmailHtml(figures: { label: string; value: string; note?: string }[], color?: string | null, lang = 'it') {
  if (!figures.length) return ''
  const accent = /^#[0-9a-f]{6}$/i.test(String(color || '')) ? lineOnWhite(String(color)) : C.link
  const cells = figures.map((f) => `<td width="33%" valign="top" style="padding:4px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="border-left:3px solid ${accent};background-color:${C.soft};padding:10px 12px;border-radius:0 8px 8px 0">
<div style="font-family:${FONT};font-size:12px;line-height:1.4;color:${C.muted}">${escHtml(f.label)}</div>
<div style="font-family:${FONT};font-size:20px;line-height:1.3;font-weight:700;color:${C.heading}">${escHtml(f.value)}</div>
${f.note ? `<div style="font-family:${FONT};font-size:12px;line-height:1.4;color:${C.muted}">${escHtml(f.note)}</div>` : ''}
</td></tr></table></td>`)
  const rows: string[] = []
  for (let i = 0; i < cells.length; i += 3) rows.push(`<tr>${cells.slice(i, i + 3).join('')}${'<td width="33%"></td>'.repeat(3 - cells.slice(i, i + 3).length)}</tr>`)
  return `<h2 style="margin:6px 0 8px;font-family:${FONT};font-size:17px;line-height:1.35;font-weight:700;color:${C.heading}">${tm(lang, 'fig_title')}</h2>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 -4px 10px">${rows.join('')}</table>`
}

/**
 * Minimal markdown → email HTML (report bodies), in the layout's colours: headings, bold, links, bullet and numbered
 * lists, tables, quotes, paragraphs. A leading "# title" is dropped (the email already has its title), like the PDF.
 */
export function mdToEmailHtml(md: string) {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const inline = (s: string) => esc(s)
    .replace(/\*\*([^*]+)\*\*/g, `<b style="color:${C.heading}">$1</b>`)
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, `<a href="$2" style="color:${C.link}">$1</a>`)
  const cells = (l: string) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim())
  const isNum = (c: string) => /^[\s€$%+\-–.,\d]+$/.test(c) && /\d/.test(c)
  const lines = String(md || '').replace(/\r\n/g, '\n').split('\n')
  let start = 0
  while (start < lines.length && !lines[start].trim()) start++
  if (/^#\s+/.test(lines[start] || '')) start++
  let html = ''
  let list: 'ul' | 'ol' | null = null
  const close = () => { if (list) { html += `</${list}>`; list = null } }
  for (let i = start; i < lines.length; i++) {
    const l = lines[i].trimEnd()
    const h = /^(#{1,3})\s+(.*)$/.exec(l)
    if (h) {
      close()
      const size = h[1].length === 1 ? 20 : h[1].length === 2 ? 17 : 15
      html += `<h${h[1].length + 1} style="margin:22px 0 8px;font-family:${FONT};font-size:${size}px;line-height:1.35;font-weight:700;color:${C.heading}">${inline(h[2])}</h${h[1].length + 1}>`
      continue
    }
    if (/^\s*\|.*\|\s*$/.test(l) && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] || '')) {
      close()
      const head = cells(l)
      const rows: string[][] = []
      i += 2
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]))
      i--
      const right = head.map((_, c) => rows.length > 0 && rows.every((r) => !r[c] || isNum(r[c])))
      const td = (c: string, k: number, th: boolean) => `<td align="${right[k] ? 'right' : 'left'}" style="padding:7px 8px;border-bottom:1px solid ${th ? C.muted : C.border};font-family:${FONT};font-size:14px;line-height:1.45;color:${th ? C.heading : C.text};${th ? `font-weight:700;background-color:${C.soft};` : ''}">${inline(c)}</td>`
      html += `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 16px;border-collapse:collapse"><tr>${head.map((c, k) => td(c, k, true)).join('')}</tr>${rows.map((r) => `<tr>${head.map((_, k) => td(r[k] || '', k, false)).join('')}</tr>`).join('')}</table>`
      continue
    }
    const li = /^\s*([-*+]|\d{1,3}[.)])\s+(.*)$/.exec(l)
    if (li) {
      const kind = /\d/.test(li[1]) ? 'ol' : 'ul'
      if (list !== kind) { close(); html += `<${kind} style="margin:4px 0 14px;padding:0 0 0 22px;font-family:${FONT};font-size:15px;line-height:1.6;color:${C.text}">`; list = kind }
      html += `<li style="margin:3px 0">${inline(li[2])}</li>`
      continue
    }
    close()
    const q = /^\s*>\s?(.*)$/.exec(l)
    if (q) { html += `<p style="margin:0 0 14px;padding:2px 0 2px 12px;border-left:3px solid ${C.border};font-family:${FONT};font-size:15px;line-height:1.6;color:${C.muted};font-style:italic">${inline(q[1])}</p>`; continue }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) { html += `<hr style="border:0;border-top:1px solid ${C.border};margin:16px 0">`; continue }
    if (!l.trim()) continue
    html += p(inline(l))
  }
  close()
  return html
}
