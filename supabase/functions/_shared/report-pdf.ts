// deno-lint-ignore-file no-explicit-any
/**
 * Report → PDF (A4), the same file for the download, the preview and the email attachment.
 * A real PDF built on the server with pdf-lib: selectable text, Geist embedded (subset) so Italian accents, €, quotes
 * and dashes render the same everywhere; no browser printing involved.
 *
 * Layout: header with the client's logo (or the WiSiAgent mark), client name, period and generation date; "In numeri"
 * (key figures as tiles + conversations per channel as a bar chart, from the report's stats); the report text
 * (markdown: headings, paragraphs, lists, tables, quotes, links); footer with the page number on every page.
 * Brand: wa_clients.report_brand { logo_url, color } (migration 0020) replaces the WiSiAgent accent and mark.
 * Nothing about the report's data changes here: it only presents report.body_md and report.stats.
 */
import { tm } from './mail-texts.ts'
import { localeOf } from './langs.ts'
import { PDFDocument, PDFName, PDFString, rgb, type PDFFont, type PDFImage, type PDFPage } from 'npm:pdf-lib@1.17.1'
import fontkit from 'npm:@pdf-lib/fontkit@1.1.1'
import REGULAR from './fonts/geist-regular.ts'
import SEMIBOLD from './fonts/geist-semibold.ts'
import ITALIC from './fonts/geist-italic.ts'

// ------------------------------------------------------------------ brand & page
// default accent when the client chose no colour: WiSi red, dark enough for print and for text on white (5.4:1)
export const PLATFORM_ACCENT = '#C4261C'
const INK = '#1D1D1F', TEXT = '#424245', MUTED = '#6E6E73', LINE = '#E8E8ED', SOFT = '#F5F5F7'
const W = 595.28, H = 841.89
const MX = 56, TOP = 54, BOTTOM = 70

export const CHANNEL = { web: 'Widget del sito', standalone: 'Pagina dedicata', telegram: 'Telegram', whatsapp: 'WhatsApp', instagram: 'Instagram', messenger: 'Messenger', email: 'Email' } as Record<string, string>

export type ReportBrand = { color?: string | null; logo?: Uint8Array | null }

export const hex = (h: string) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(h || '').trim())
  const n = parseInt(m ? m[1] : PLATFORM_ACCENT.slice(1), 16)
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255)
}
/** A valid #rrggbb or the WiSiAgent accent. */
export const brandColor = (c?: string | null) => (/^#[0-9a-f]{6}$/i.test(String(c || '').trim()) ? String(c).trim() : PLATFORM_ACCENT)
/** Relative luminance: a light brand colour is used for bars and rules only, never for text. */
export function luminance(h: string) {
  const n = parseInt(h.slice(1), 16)
  const ch = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }
  return 0.2126 * ch((n >> 16) & 255) + 0.7152 * ch((n >> 8) & 255) + 0.0722 * ch(n & 255)
}
/**
 * The colour as bars, rules and bands draw it on white: a very light one (a cream, a pale yellow) is darkened, same hue,
 * just enough to show (contrast 1.5:1 with white). Text never uses a light colour (see accentText).
 */
export function fillOnWhite(h: string) {
  let c = brandColor(h)
  const parse = (x: string) => [1, 3, 5].map((i) => parseInt(x.slice(i, i + 2), 16))
  for (let i = 0; i < 12 && 1.05 / (luminance(c) + 0.05) < 1.5; i++) {
    c = '#' + parse(c).map((v, j) => Math.round(v + ([29, 29, 31][j] - v) * 0.12).toString(16).padStart(2, '0')).join('')
  }
  return c
}

const b64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
let FONT_BYTES: { regular: Uint8Array; semibold: Uint8Array; italic: Uint8Array } | null = null
export function fontBytes() {
  FONT_BYTES ||= { regular: b64(REGULAR), semibold: b64(SEMIBOLD), italic: b64(ITALIC) }
  return FONT_BYTES
}

export function fmtDay(d: string | Date | null | undefined, tz = 'Europe/Rome', locale = 'it-IT') {
  if (!d) return ''
  const date = typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(`${d}T12:00:00Z`) : new Date(d)
  if (Number.isNaN(date.getTime())) return ''
  try { return new Intl.DateTimeFormat(locale, { timeZone: tz, day: 'numeric', month: 'long', year: 'numeric' }).format(date) } catch { return date.toISOString().slice(0, 10) }
}
export const periodLabel = (r: any, tz?: string, locale = 'it-IT') => (r.period_start && r.period_end ? `${fmtDay(r.period_start, tz, locale)} – ${fmtDay(r.period_end, tz, locale)}` : '')
export const num = (v: unknown, locale = 'it-IT') => new Intl.NumberFormat(locale).format(Number(v) || 0)

/** Key figures shown in the PDF (and in the email): only what the report's stats contain. */
/** Key figures of a report (PDF and email), in `lang` (mail-texts.ts; the PDF stays in Italian). */
export function keyFigures(stats: any, lang = 'it') {
  const s = stats || {}
  const T = (k: string, v: Record<string, unknown> = {}) => tm(lang, k, v)
  const loc = localeOf(lang)
  const n = (v: unknown) => num(v, loc)
  const out: { label: string; value: string; note?: string }[] = []
  if (s.conversations !== undefined) out.push({ label: T('fig_conversations'), value: n(s.conversations) })
  if (s.user_messages !== undefined) out.push({ label: T('fig_questions'), value: n(s.user_messages) })
  if (s.answered_rate !== undefined && s.answered_rate !== null) out.push({ label: T('fig_answered'), value: `${s.answered_rate}%`, note: s.no_answer ? T('fig_no_answer', { n: n(s.no_answer) }) : undefined })
  if (s.thumbs_up !== undefined || s.thumbs_down !== undefined) out.push({ label: T('fig_feedback'), value: T('fig_positive', { n: n(s.thumbs_up) }), note: T('fig_negative', { n: n(s.thumbs_down) }) })
  if (s.voice_messages) out.push({ label: T('fig_voice'), value: n(s.voice_messages), note: T('fig_minutes', { n: new Intl.NumberFormat(loc).format(Number(s.voice_minutes ?? 0) || 0) }) })
  if (s.escalations !== undefined) out.push({ label: T('fig_escalations'), value: n(s.escalations), note: s.resolved_by_bot !== undefined ? T('fig_resolved', { n: n(s.resolved_by_bot) }) : undefined })
  if (s.leads !== undefined) out.push({ label: T('fig_leads'), value: n(s.leads) })
  return out
}
export const channelRows = (stats: any) =>
  Object.entries((stats?.by_channel || {}) as Record<string, number>).map(([k, v]) => ({ label: CHANNEL[k] || k, value: Number(v) || 0 })).sort((a, b) => b.value - a.value)

// ------------------------------------------------------------------ markdown → blocks
export type Run = { text: string; style: 'regular' | 'bold' | 'italic'; link?: string; code?: boolean }
export type Block =
  | { t: 'h'; level: number; runs: Run[] }
  | { t: 'p'; runs: Run[] }
  | { t: 'li'; runs: Run[]; level: number; marker: string }
  | { t: 'quote'; runs: Run[] }
  | { t: 'table'; head: Run[][]; rows: Run[][][] }
  | { t: 'hr' }

export function inline(src: string, base: Run['style'] = 'regular'): Run[] {
  const out: Run[] = []
  const rx = /(\*\*\*([^*]+)\*\*\*|\*\*([^*]+)\*\*|__([^_]+)__|\*([^*\s][^*]*)\*|(?<![\p{L}\d])_([^_]+)_(?![\p{L}\d])|`([^`]+)`|\[([^\]]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\))/gu
  let last = 0
  for (const m of src.matchAll(rx)) {
    if (m.index! > last) out.push({ text: src.slice(last, m.index), style: base })
    if (m[2] || m[3] || m[4]) out.push({ text: m[2] || m[3] || m[4], style: 'bold' })
    else if (m[5] || m[6]) out.push({ text: m[5] || m[6], style: 'italic' })
    else if (m[7]) out.push({ text: m[7], style: base, code: true })
    else if (m[8]) out.push({ text: m[8], style: base, link: m[9] })
    last = m.index! + m[0].length
  }
  if (last < src.length) out.push({ text: src.slice(last), style: base })
  return out.filter((r) => r.text)
}

export function parseMarkdown(md: string): Block[] {
  const lines = String(md || '').replace(/\r\n/g, '\n').split('\n')
  const blocks: Block[] = []
  let para: string[] = []
  const flush = () => { if (para.length) { blocks.push({ t: 'p', runs: inline(para.join(' ')) }); para = [] } }
  const cells = (l: string) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => inline(c.trim()))
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    const l = raw.trimEnd()
    if (!l.trim()) { flush(); continue }
    const h = /^(#{1,6})\s+(.*?)\s*#*$/.exec(l.trim())
    if (h) { flush(); blocks.push({ t: 'h', level: Math.min(3, h[1].length), runs: inline(h[2].replace(/\*\*/g, '')) }); continue }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) { flush(); blocks.push({ t: 'hr' }); continue }
    if (/^\s*\|.*\|\s*$/.test(l) && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] || '')) {
      flush()
      const head = cells(l)
      const rows: Run[][][] = []
      i += 2
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]))
      i--
      blocks.push({ t: 'table', head, rows })
      continue
    }
    const li = /^(\s*)([-*+•]|\d{1,3}[.)])\s+(.*)$/.exec(l)
    if (li) {
      flush()
      const level = Math.min(2, Math.floor(li[1].replace(/\t/g, '    ').length / 2))
      blocks.push({ t: 'li', level, marker: /\d/.test(li[2]) ? li[2].replace(')', '.') : '•', runs: inline(li[3]) })
      continue
    }
    const q = /^\s*>\s?(.*)$/.exec(l)
    if (q) { flush(); blocks.push({ t: 'quote', runs: inline(q[1], 'italic') }); continue }
    // continuation of a list item (indented line right after it)
    const prev = blocks[blocks.length - 1]
    if (!para.length && prev?.t === 'li' && /^\s{2,}\S/.test(raw)) { prev.runs.push({ text: ' ', style: 'regular' }, ...inline(l.trim())); continue }
    para.push(l.trim())
  }
  flush()
  return blocks
}

/** Plain text of the report (the "Copia testo" button uses the same rules on the client). */
export function markdownToText(md: string) {
  return String(md || '')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)')
    .replace(/^#{1,6}\s+/gm, '').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1')
    .replace(/^\s*[-*+]\s+/gm, '• ').trim()
}

// ------------------------------------------------------------------ renderer
export async function renderReportPdf(report: any, client: any, brand: ReportBrand = {}): Promise<Uint8Array> {
  FONT_BYTES ||= { regular: b64(REGULAR), semibold: b64(SEMIBOLD), italic: b64(ITALIC) }
  const doc = await PDFDocument.create()
  doc.registerFontkit(fontkit)
  const F = {
    regular: await doc.embedFont(FONT_BYTES.regular, { subset: true }),
    bold: await doc.embedFont(FONT_BYTES.semibold, { subset: true }),
    italic: await doc.embedFont(FONT_BYTES.italic, { subset: true }),
  }
  const tz = client?.timezone || 'Europe/Rome'
  const accentHex = brandColor(brand.color)
  const accent = hex(fillOnWhite(accentHex))
  const accentText = luminance(accentHex) > 0.35 ? hex(INK) : accent // light brand colours never used for text
  const name = String(client?.name || 'Cliente')
  const period = periodLabel(report, tz)
  doc.setTitle(report.subject || `Report dell’assistente · ${name}`)
  doc.setAuthor(name)
  doc.setSubject(period ? `Report dell’assistente, ${period}` : 'Report dell’assistente')
  doc.setCreator('WiSiAgent')
  doc.setProducer('WiSiAgent')
  doc.setLanguage('it-IT')
  doc.setCreationDate(new Date(report.created_at || Date.now()))

  // characters the font cannot draw become their closest plain equivalent, or disappear (emoji)
  const charset = new Set(F.regular.getCharacterSet())
  const FALLBACK: Record<string, string> = { '→': '->', '←': '<-', '✓': 'v', '✔': 'v', '✗': 'x', '★': '*', '≥': '>=', '≤': '<=', ' ': ' ', '\t': '    ' }
  const clean = (s: string) => Array.from(String(s ?? '')).map((ch) => {
    if (charset.has(ch.codePointAt(0)!)) return ch
    if (FALLBACK[ch] !== undefined) return FALLBACK[ch]
    return /[‍️\p{Extended_Pictographic}]/u.test(ch) ? '' : '?'
  }).join('').replace(/ {2,}/g, ' ')

  let page: PDFPage = doc.addPage([W, H])
  let y = H - TOP
  const newPage = () => { page = doc.addPage([W, H]); y = H - TOP }
  const ensure = (h: number) => { if (y - h < BOTTOM) newPage() }
  const fontOf = (r: Run) => (r.style === 'bold' ? F.bold : r.style === 'italic' ? F.italic : F.regular)
  const text = (s: string, x: number, yy: number, size: number, font: PDFFont, color = hex(TEXT)) =>
    page.drawText(clean(s), { x, y: yy, size, font, color })
  const width = (s: string, size: number, font: PDFFont) => font.widthOfTextAtSize(clean(s), size)
  const link = (x: number, yy: number, w: number, h: number, url: string) => {
    const annot = doc.context.obj({
      Type: 'Annot', Subtype: 'Link', Rect: [x, yy, x + w, yy + h], Border: [0, 0, 0],
      A: { Type: 'Action', S: 'URI', URI: PDFString.of(url) },
    })
    const ref = doc.context.register(annot)
    const annots = page.node.lookup(PDFName.of('Annots')) as any
    if (annots) annots.push(ref)
    else page.node.set(PDFName.of('Annots'), doc.context.obj([ref]))
  }

  /** Word-wraps runs into lines of pieces { text, font, link, x-offset }. */
  type Piece = { text: string; font: PDFFont; run: Run; w: number }
  function wrap(runs: Run[], size: number, maxW: number): Piece[][] {
    const lines: Piece[][] = [[]]
    let lineW = 0
    const push = (p: Piece) => { lines[lines.length - 1].push(p); lineW += p.w }
    for (const r of runs) {
      const font = fontOf(r)
      for (const tok of clean(r.text).split(/(\s+)/)) {
        if (!tok) continue
        const space = /^\s+$/.test(tok)
        const t = space ? ' ' : tok
        let w = font.widthOfTextAtSize(t, size)
        if (space) { if (lineW > 0) push({ text: t, font, run: r, w }); continue }
        if (lineW + w > maxW && lineW > 0) {
          const cur = lines[lines.length - 1]
          while (cur.length && cur[cur.length - 1].text === ' ') cur.pop()
          lines.push([]); lineW = 0
        }
        // a single token longer than the line (long URLs): cut it
        let rest = t
        while (w > maxW) {
          let n = rest.length
          while (n > 1 && font.widthOfTextAtSize(rest.slice(0, n), size) > maxW - lineW) n--
          push({ text: rest.slice(0, n), font, run: r, w: font.widthOfTextAtSize(rest.slice(0, n), size) })
          lines.push([]); lineW = 0
          rest = rest.slice(n)
          w = font.widthOfTextAtSize(rest, size)
        }
        if (rest) push({ text: rest, font, run: r, w })
      }
    }
    return lines.filter((l, i) => l.length || i === 0)
  }
  function drawLines(lines: Piece[][], x: number, size: number, lh: number, color = hex(TEXT)) {
    for (const line of lines) {
      ensure(lh)
      let cx = x
      const base = y - size
      for (const p of line) {
        const c = p.run.link ? accentText : p.run.style === 'bold' ? hex(INK) : color
        page.drawText(p.text, { x: cx, y: base, size, font: p.font, color: c })
        if (p.run.link) {
          page.drawLine({ start: { x: cx, y: base - 1.5 }, end: { x: cx + p.w, y: base - 1.5 }, thickness: 0.5, color: accentText })
          link(cx, base - 3, p.w, size + 4, p.run.link)
        }
        cx += p.w
      }
      y -= lh
    }
  }

  // ---------------------------------------------------------------- header
  let logo: PDFImage | null = null
  if (brand.logo && brand.logo.length > 8) {
    try {
      const b = brand.logo
      if (b[0] === 0x89 && b[1] === 0x50) logo = await doc.embedPng(b)
      else if (b[0] === 0xff && b[1] === 0xd8) logo = await doc.embedJpg(b)
    } catch (e) { console.warn('report logo not embedded:', (e as Error).message) }
  }
  page.drawRectangle({ x: 0, y: H - 6, width: W, height: 6, color: accent })
  const headTop = H - 42
  if (logo) {
    const s = Math.min(150 / logo.width, 44 / logo.height, 1)
    page.drawImage(logo, { x: MX, y: headTop - logo.height * s, width: logo.width * s, height: logo.height * s })
  } else {
    // WiSiAgent wordmark: WiSi in ink, AGENT in red small caps
    const tx = MX, ty = headTop - 15
    text('WiSi', tx, ty + 1, 15, F.bold, hex(INK))
    text('AGENT', tx + width('WiSi', 15, F.bold) + 4, ty + 1.5, 8, F.bold, hex('#E8352A'))
  }
  const kicker = 'REPORT DELL’ASSISTENTE'
  text(kicker, W - MX - width(kicker, 8, F.bold), headTop - 10, 8, F.bold, hex(MUTED))
  y = headTop - (logo ? 70 : 52)
  for (const l of wrap([{ text: name, style: 'bold' }], 24, W - 2 * MX)) drawLines([l], MX, 24, 29, hex(INK))
  y -= 4
  const meta = [period && `Periodo: ${period}`, `Generato il ${fmtDay(report.created_at || new Date(), tz)}`].filter(Boolean).join('   ·   ')
  text(meta, MX, y - 10, 10, F.regular, hex(MUTED))
  y -= 26
  page.drawLine({ start: { x: MX, y }, end: { x: W - MX, y }, thickness: 0.75, color: hex(LINE) })
  y -= 22

  // ---------------------------------------------------------------- sections
  const sectionTitle = (s: string, level = 2) => {
    const size = level === 1 ? 17 : level === 2 ? 14 : 11.5
    const lines = wrap(inline(s, 'bold').map((r) => ({ ...r, style: 'bold' as const })), size, W - 2 * MX - 14)
    ensure(lines.length * size * 1.3 + 46) // keep the title with what follows
    y -= level === 3 ? 6 : 12
    if (level <= 2) page.drawRectangle({ x: MX, y: y - size + 1, width: 3.5, height: size - 1, color: accent })
    const x = level <= 2 ? MX + 12 : MX
    for (const l of lines) drawLines([l], x, size, size * 1.3, hex(INK))
    y -= level === 3 ? 3 : 7
  }

  // "In numeri": tiles + channels chart
  const figures = keyFigures(report.stats)
  const channels = channelRows(report.stats)
  if (figures.length) {
    sectionTitle('In numeri')
    const cols = 3, gap = 10
    const tw = (W - 2 * MX - gap * (cols - 1)) / cols, th = 62
    for (let i = 0; i < figures.length; i += cols) {
      ensure(th + gap)
      figures.slice(i, i + cols).forEach((f, j) => {
        const x = MX + j * (tw + gap)
        page.drawRectangle({ x, y: y - th, width: tw, height: th, color: hex(SOFT), borderColor: hex(LINE), borderWidth: 0.6 })
        page.drawRectangle({ x, y: y - th, width: 3, height: th, color: accent })
        text(f.label, x + 12, y - 16, 8.5, F.regular, hex(MUTED))
        text(f.value, x + 12, y - 37, 17, F.bold, hex(INK))
        if (f.note) text(f.note, x + 12, y - 52, 8, F.regular, hex(MUTED))
      })
      y -= th + gap
    }
    if (channels.length >= 2) {
      // horizontal bars, one hue, value labels in text ink, recessive baseline
      const rowH = 20, labelW = 110, max = Math.max(...channels.map((c) => c.value), 1)
      const barMax = W - 2 * MX - labelW - 50
      ensure(28 + channels.length * rowH)
      y -= 8
      text('Conversazioni per canale', MX, y - 10, 10, F.bold, hex(INK))
      y -= 22
      const top = y
      for (const c of channels) {
        const bw = Math.max(2, (c.value / max) * barMax)
        text(c.label, MX, y - 13, 9, F.regular, hex(TEXT))
        page.drawRectangle({ x: MX + labelW, y: y - 15, width: bw, height: 11, color: accent })
        text(num(c.value), MX + labelW + bw + 6, y - 13, 9, F.bold, hex(INK))
        y -= rowH
      }
      page.drawLine({ start: { x: MX + labelW, y: top + 2 }, end: { x: MX + labelW, y: y + 2 }, thickness: 0.6, color: hex(LINE) })
    }
    y -= 10
  }

  // report text
  const BODY = 10.5, LH = BODY * 1.55
  const blocks = parseMarkdown(report.body_md || '')
  if (blocks[0]?.t === 'h' && blocks[0].level === 1) blocks.shift() // the document title is already in the header
  for (const b of blocks) {
    if (b.t === 'h') sectionTitle(b.runs.map((r) => r.text).join(''), b.level)
    else if (b.t === 'p') { drawLines(wrap(b.runs, BODY, W - 2 * MX), MX, BODY, LH); y -= 6 }
    else if (b.t === 'li') {
      const indent = MX + 4 + b.level * 16
      const mw = b.marker === '•' ? 11 : width(b.marker, BODY, F.regular) + 6
      const lines = wrap(b.runs, BODY, W - MX - indent - mw)
      ensure(LH)
      if (b.marker === '•') page.drawCircle({ x: indent + 2.5, y: y - BODY * 0.62, size: 1.9, color: accent })
      else text(b.marker, indent, y - BODY, BODY, F.bold, hex(INK))
      drawLines(lines, indent + mw, BODY, LH)
      y -= 2.5
    } else if (b.t === 'quote') {
      const lines = wrap(b.runs, BODY, W - 2 * MX - 16)
      const top = y
      drawLines(lines, MX + 14, BODY, LH, hex(MUTED))
      page.drawRectangle({ x: MX + 2, y: y + 3, width: 2.5, height: Math.min(top, H - TOP) - y - 4, color: accent })
      y -= 6
    } else if (b.t === 'hr') {
      ensure(16); y -= 6
      page.drawLine({ start: { x: MX, y }, end: { x: W - MX, y }, thickness: 0.6, color: hex(LINE) })
      y -= 10
    } else if (b.t === 'table') drawTable(b.head, b.rows)
  }

  function drawTable(head: Run[][], rows: Run[][][]) {
    const n = Math.max(head.length, ...rows.map((r) => r.length))
    const len = (c?: Run[]) => (c || []).reduce((s, r) => s + r.text.length, 0)
    const weight = Array.from({ length: n }, (_, i) => Math.max(6, len(head[i]), ...rows.map((r) => Math.min(60, len(r[i])))))
    const total = weight.reduce((a, b) => a + b, 0)
    const tw = W - 2 * MX
    const cw = weight.map((w) => Math.max(tw * 0.12, (w / total) * tw))
    const k = tw / cw.reduce((a, b) => a + b, 0)
    for (let i = 0; i < n; i++) cw[i] *= k
    const S = 9.5, L = S * 1.4, P = 6
    const numeric = (c?: Run[]) => /^[\s€$%+\-–.,\d]+$/.test((c || []).map((r) => r.text).join('')) && len(c) > 0
    // a column whose cells are all numbers is right-aligned, header included
    const numCol = Array.from({ length: n }, (_, i) => rows.length > 0 && rows.every((r) => !len(r[i]) || numeric(r[i])))
    const drawRow = (cells: Run[][], header: boolean) => {
      const wrapped = cells.concat(Array(n - cells.length).fill([])).map((c, i) => wrap(header ? c.map((r) => ({ ...r, style: 'bold' as const })) : c, S, cw[i] - 2 * P))
      const rh = Math.max(...wrapped.map((l) => l.length)) * L + 2 * P - 3
      return { wrapped, rh, cells }
    }
    const paint = (row: ReturnType<typeof drawRow>, header: boolean) => {
      if (header) page.drawRectangle({ x: MX, y: y - row.rh, width: tw, height: row.rh, color: hex(SOFT) })
      let x = MX
      row.wrapped.forEach((lines, i) => {
        let ly = y - P
        for (const line of lines) {
          const lw = line.reduce((s, p) => s + p.w, 0)
          let cx = numCol[i] ? x + cw[i] - P - lw : x + P
          for (const p of line) {
            page.drawText(p.text, { x: cx, y: ly - S + 1, size: S, font: p.font, color: header || p.run.style === 'bold' ? hex(INK) : hex(TEXT) })
            cx += p.w
          }
          ly -= L
        }
        x += cw[i]
      })
      y -= row.rh
      page.drawLine({ start: { x: MX, y }, end: { x: MX + tw, y }, thickness: header ? 0.9 : 0.5, color: header ? hex(MUTED) : hex(LINE) })
    }
    const headRow = drawRow(head, true)
    ensure(headRow.rh + 30)
    y -= 4
    paint(headRow, true)
    for (const r of rows) {
      const row = drawRow(r, false)
      if (y - row.rh < BOTTOM) { newPage(); paint(headRow, true) } // header repeated on the new page
      paint(row, false)
    }
    y -= 12
  }

  // ---------------------------------------------------------------- footer on every page
  const pages = doc.getPages()
  const left = clean([name, period ? `Report ${period}` : 'Report'].join(' · '))
  pages.forEach((p, i) => {
    p.drawLine({ start: { x: MX, y: 44 }, end: { x: W - MX, y: 44 }, thickness: 0.5, color: hex(LINE) })
    const right = `Pagina ${i + 1} di ${pages.length}`
    let l = left
    while (l.length > 10 && F.regular.widthOfTextAtSize(l, 8) > W - 2 * MX - 90) l = `${l.slice(0, -2)}…`
    p.drawText(l, { x: MX, y: 30, size: 8, font: F.regular, color: hex(MUTED) })
    p.drawText(right, { x: W - MX - F.regular.widthOfTextAtSize(right, 8), y: 30, size: 8, font: F.regular, color: hex(MUTED) })
  })
  return await doc.save()
}

/** The client's logo for the PDF / email: only https images up to 2 MB, PNG or JPG (what a PDF can embed). */
export async function fetchLogo(url?: string | null): Promise<Uint8Array | null> {
  if (!url || !/^https:\/\//i.test(url)) return null
  try {
    const ctrl = new AbortController()
    const t = setTimeout(() => ctrl.abort(), 6000)
    const r = await fetch(url, { signal: ctrl.signal }).finally(() => clearTimeout(t))
    if (!r.ok || Number(r.headers.get('content-length') || 0) > 2_000_000) return null
    const b = new Uint8Array(await r.arrayBuffer())
    if (b.length > 2_000_000) return null
    return (b[0] === 0x89 && b[1] === 0x50) || (b[0] === 0xff && b[1] === 0xd8) ? b : null
  } catch (e) {
    console.warn('report logo fetch failed:', (e as Error).message)
    return null
  }
}

/** Brand settings of a client (migration 0020), with the logo downloaded. */
export async function reportBrand(client: any): Promise<ReportBrand & { logoUrl: string | null }> {
  const rb = client?.report_brand || {}
  const first = Array.isArray(rb.logos) ? (rb.logos.find((l: any) => l?.role === 'client' && l.url) || rb.logos.find((l: any) => l?.url)) : null
  const logoUrl = typeof rb.logo_url === 'string' && rb.logo_url ? rb.logo_url : first?.url || null
  return { color: brandColor(rb.color), logo: await fetchLogo(logoUrl), logoUrl }
}

/** File name: "Report_Nome_Cliente_2026-11-01_2026-11-30.pdf" */
export const pdfFileName = (report: any, client: any) =>
  `Report_${String(client?.name || 'cliente').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/gi, '_').replace(/^_|_$/g, '')}${report.period_start ? `_${report.period_start}_${report.period_end}` : ''}.pdf`

// ------------------------------------------------------------------ sectioned reports (migration 0021)
/**
 * Logos and look of a sectioned report: the client's logos (wa_clients.report_brand.logos, each with role and where it
 * goes: cover / footer; the older single logo_url counts as the client's logo), the cover image, the main colour, and
 * the service manager: the client's own (report_brand.manager, migration 0030), or the organisation's defaults
 * (wa_organizations.report_brand) before 0030; left out when the client turned it off (use_org_manager = false, which
 * now means "show the manager"). The manager has up to 4 logos; a logo with role "manager" in the client's list wins over them.
 */
export async function brandV2(client: any, org: any) {
  const rb = client?.report_brand || {}
  const ob = rb.manager && typeof rb.manager === 'object' ? rb.manager : (org?.report_brand || {})
  const list: { url: string; role: string; cover: boolean; footer: boolean }[] = (Array.isArray(rb.logos) ? rb.logos : [])
    .filter((l: any) => l && typeof l.url === 'string' && l.url)
    .map((l: any) => ({ url: l.url, role: l.role || 'client', cover: l.cover !== false, footer: l.footer !== false }))
  if (!list.length && rb.logo_url) list.push({ url: rb.logo_url, role: 'client', cover: true, footer: true })
  const useOrg = rb.use_org_manager !== false
  const all = list.slice(0, 4)
  // the manager's logos, in their order (manager.logos, or the older single logo_url), after the client's
  const mLogos = (Array.isArray(ob.logos) ? ob.logos : ob.logo_url ? [ob.logo_url] : []).filter((u: any) => typeof u === 'string' && u).slice(0, 4)
  if (useOrg && !all.some((l) => l.role === 'manager')) for (const url of mLogos) all.push({ url, role: 'manager', cover: true, footer: true })
  const logos = (await Promise.all(all.map(async (l) => ({ ...l, bytes: await fetchLogo(l.url) }))))
    .filter((l) => l.bytes) as { url: string; role: string; cover: boolean; footer: boolean; bytes: Uint8Array }[]
  return {
    color: brandColor(rb.color),
    cover: await fetchLogo(rb.cover_url),
    // how the cover image fits its space: "contain" (whole, default) or "cover" (fills, cut around cover_focus);
    // the room left by "contain" is filled with the main colour or a blurred copy of the image (cover_blur_url)
    coverFit: rb.cover_fit === 'cover' ? 'cover' : 'contain',
    coverFocus: ['top', 'bottom', 'left', 'right'].includes(rb.cover_focus) ? rb.cover_focus : 'center',
    coverBlur: rb.cover_fit !== 'cover' && rb.cover_bg === 'blur' ? await fetchLogo(rb.cover_blur_url) : null,
    logos,
    manager: useOrg && (ob.name || org?.name) ? { name: ob.name || org?.name, website: ob.website, email: ob.email } : null,
    // for the email header: the first client logo that is a real image
    emailLogoUrl: logos.find((l) => l.role === 'client')?.url || logos[0]?.url || null,
  }
}

/** The client's organisation row (manager defaults), or null. */
export async function loadOrg(sb: any, client: any) {
  if (!client?.org_id) return null
  const { data } = await sb.from('wa_organizations').select('*').eq('id', client.org_id).maybeSingle()
  return data || null
}
