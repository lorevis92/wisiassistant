// deno-lint-ignore-file no-explicit-any
/**
 * Report in sections (wa_reports.content version 2, migration 0021) → PDF.
 *  - layout 'landscape' (presentation, 16:9 or 4:3): cover, index, one section per page (continues on the next page
 *    when it is longer), footer with logos and page number
 *  - layout 'portrait' (A4, more compact): cover, index, sections one after the other
 * Sections (wa_clients.report_settings.sections, enabled and ordered per client): cover, index, intro, numbers, themes,
 * quality, conclusions. A section without data is left out (never invented numbers).
 * Text selectable, Geist embedded (same fonts and helpers as the earlier report-pdf.ts).
 */
import { PDFDocument, PDFName, PDFString, clip, endPath, popGraphicsState, pushGraphicsState, rectangle, rgb, type PDFFont, type PDFImage, type PDFPage } from 'npm:pdf-lib@1.17.1'
import fontkit from 'npm:@pdf-lib/fontkit@1.1.1'
import { faqVisible } from './faq.ts'
import { brandColor, fillOnWhite, fmtDay, fontBytes, hex, inline, luminance, num as numIt, parseMarkdown, type Run } from './report-pdf.ts'
import { localeOf } from './langs.ts'
import { tm } from './mail-texts.ts'

export const DEFAULT_SECTIONS = ['cover', 'index', 'intro', 'numbers', 'themes', 'faq', 'quality', 'examples', 'conclusions']
/** Section names in a language (Italian by default: the panel and the reports made before the languages). */
export const sectionNames = (lang = 'it'): Record<string, string> => Object.fromEntries(DEFAULT_SECTIONS.map((id) => [id, tm(lang, `rp_sec_${id}`)]))
export const SECTION_NAME: Record<string, string> = sectionNames('it')
const INK = '#1D1D1F', TEXT = '#424245', MUTED = '#6E6E73', LINE = '#E8E8ED', SOFT = '#F5F5F7'

export type BrandV2 = {
  color: string
  cover: Uint8Array | null
  coverFit?: 'contain' | 'cover'
  coverFocus?: 'center' | 'top' | 'bottom' | 'left' | 'right'
  coverBlur?: Uint8Array | null
  logos: { bytes: Uint8Array; role: string; cover: boolean; footer: boolean }[]
  manager: { name?: string; website?: string; email?: string } | null
}

/** Sections in the client's order, only the enabled ones (unknown ids ignored, missing ones appended as enabled). */
export function sectionList(settings: any) {
  const saved = Array.isArray(settings?.sections) ? settings.sections.filter((s: any) => DEFAULT_SECTIONS.includes(s?.id)) : []
  const ids = saved.map((s: any) => s.id)
  // a section added later (e.g. 'examples') goes where it belongs in the default order, not at the end
  const all = [...saved]
  DEFAULT_SECTIONS.forEach((id, k) => {
    if (ids.includes(id)) return
    const before = DEFAULT_SECTIONS.slice(k + 1).map((x) => all.findIndex((s: any) => s.id === x)).filter((i) => i >= 0)
    all.splice(before.length ? Math.min(...before) : all.length, 0, { id, enabled: true })
  })
  return all.filter((s: any) => s.enabled !== false).map((s: any) => s.id as string)
}


export async function renderSectionedPdf(report: any, client: any, brand: BrandV2, settings: any): Promise<Uint8Array> {
  const content = report.content || {}
  const st = content.stats || {}
  const text = content.text || {}
  const tz = client?.timezone || 'Europe/Rome'
  // the report's language (content.lang); reports made before the languages have none and stay in Italian
  const L = content.lang || 'it'
  const loc = localeOf(L)
  const T = (k: string, v: Record<string, unknown> = {}) => tm(L, k, v)
  const SN = sectionNames(L)
  // numbers and dates of the language; the narrow spaces some languages use (French) become plain spaces for the font
  const sp = (x: string) => x.replace(/[\u202f\u00a0]/g, ' ')
  const num = (v: unknown) => sp(numIt(v, loc))
  const dec = (v: unknown) => sp(new Intl.NumberFormat(loc, { maximumFractionDigits: 1 }).format(Number(v) || 0))
  const pctTxt = (v: number) => `${dec(Math.round(v * 10) / 10)}${L === 'fr' || L === 'de' ? ' ' : ''}%`
  const day = (d: any) => sp(fmtDay(d, tz, loc))
  const COUNTRY = (code: string) => { try { return new Intl.DisplayNames([L], { type: 'region' }).of(code) || code } catch { return code } }
  const monthShort = (m: number) => { try { return sp(new Intl.DateTimeFormat(loc, { month: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(2026, m, 15)))).replace(/\.$/, '') } catch { return String(m + 1) } }
  const CHANNEL: Record<string, string> = { web: T('rp_ch_web'), standalone: T('rp_ch_standalone'), telegram: 'Telegram', whatsapp: 'WhatsApp', instagram: 'Instagram', messenger: 'Messenger', email: T('rp_ch_email') }
  const landscape = settings?.layout !== 'portrait'
  const [W, H] = landscape ? (settings?.aspect === '4:3' ? [800, 600] : [960, 540]) : [595.28, 841.89]
  const S = landscape ? 1 : 0.84 // type scale
  const MX = landscape ? 58 : 50, TOP = landscape ? 46 : 52, BOTTOM = landscape ? 58 : 62
  const BODY = 12.5 * S, LH = BODY * 1.5

  const doc = await PDFDocument.create()
  doc.registerFontkit(fontkit)
  const fb = fontBytes()
  const F = {
    regular: await doc.embedFont(fb.regular, { subset: true }),
    bold: await doc.embedFont(fb.semibold, { subset: true }),
    italic: await doc.embedFont(fb.italic, { subset: true }),
  }
  const name = String(client?.name || 'Cliente')
  const period = content.period?.label || ''
  doc.setTitle(`${T('rp_doc_title')} ${name}${period ? ` · ${period}` : ''}`)
  doc.setAuthor(brand.manager?.name || name)
  doc.setSubject(period ? `${T('rp_doc_subject')}, ${period}` : T('rp_doc_subject'))
  doc.setCreator('WiSiAgent'); doc.setProducer('WiSiAgent'); doc.setLanguage(loc)
  doc.setCreationDate(new Date(report.created_at || Date.now()))

  const accentHex = brandColor(brand.color)
  const accent = hex(fillOnWhite(accentHex)) // bars, rules, bands: a very light colour darkened just enough to show
  const accentText = luminance(accentHex) > 0.35 ? hex(INK) : accent
  const charset = new Set(F.regular.getCharacterSet())
  const FALLBACK: Record<string, string> = { '→': '->', '←': '<-', '✓': 'v', '✔': 'v', '✗': 'x', '★': '*', '≥': '>=', '≤': '<=', ' ': ' ', '\t': '    ' }
  const clean = (s: string) => Array.from(String(s ?? '')).map((ch) => {
    if (charset.has(ch.codePointAt(0)!)) return ch
    if (FALLBACK[ch] !== undefined) return FALLBACK[ch]
    return /[‍️\p{Extended_Pictographic}]/u.test(ch) ? '' : '?'
  }).join('').replace(/ {2,}/g, ' ')
  const width = (s: string, size: number, font: PDFFont) => font.widthOfTextAtSize(clean(s), size)

  // images
  const embed = async (b: Uint8Array | null): Promise<PDFImage | null> => {
    if (!b || b.length < 8) return null
    try { return b[0] === 0x89 ? await doc.embedPng(b) : b[0] === 0xff ? await doc.embedJpg(b) : null } catch { return null }
  }
  const logos: { img: PDFImage; role: string; cover: boolean; footer: boolean }[] = []
  for (const l of brand.logos) { const img = await embed(l.bytes); if (img) logos.push({ img, role: l.role, cover: l.cover, footer: l.footer }) }
  const coverImg = await embed(brand.cover)
  const coverBlur = await embed(brand.coverBlur || null)
  /**
   * A row of logos from (x, y) up to maxW wide: every logo at height h (a very wide one is limited to 4.5 h in width and
   * then centred vertically, never stretched), evenly spaced, a thin rule between the client's logos and the service
   * manager's; when the row is too wide, height and spacing shrink together (down to 45%) so nothing is cut.
   */
  const rowScale = (items: typeof logos, h: number, gap: number, maxW: number) => {
    const seps = items.filter((l, i) => i > 0 && l.role === 'manager' && items[i - 1].role !== 'manager').length
    const total = items.reduce((a, l) => a + Math.min((l.img.width / l.img.height) * h, h * 4.5), 0) + gap * (items.length - 1 + seps)
    return total > maxW ? maxW / total : 1
  }
  /** Draws the row (or, with dry, only measures it) and returns where it ends on the right. */
  const logoRow = (pg: PDFPage, items: typeof logos, x: number, y: number, h: number, maxW: number, gap: number, dry = false): number => {
    if (!items.length) return x
    const ws = items.map((l) => Math.min((l.img.width / l.img.height) * h, h * 4.5))
    const seps = items.map((l, i) => i > 0 && l.role === 'manager' && items[i - 1].role !== 'manager')
    const k = Math.max(0.45, rowScale(items, h, gap, maxW))
    let lx = x
    items.forEach((l, i) => {
      if (i > 0) lx += gap * k
      if (seps[i]) { if (!dry) pg.drawLine({ start: { x: lx, y: y + h / 2 - h * k * 0.4 }, end: { x: lx, y: y + h / 2 + h * k * 0.4 }, thickness: 0.6, color: hex(LINE) }); lx += gap * k }
      const w = ws[i] * k
      const ih = w * (l.img.height / l.img.width)
      const yy = y + (h - ih) / 2
      if (lx + w > x + maxW + 0.5) return // past the room even at the smallest size: left out rather than cut
      if (!dry) pg.drawImage(l.img, { x: lx, y: yy, width: w, height: ih })
      lx += w
    })
    return lx
  }

  // ---------------------------------------------------------------- page machinery
  let page: PDFPage = null as any
  let y = 0
  let section = '' // title of the section in progress (continuation pages repeat it)
  const sectionStart: { id: string; title: string; page: number }[] = []
  const pageIndex = () => doc.getPageCount() - 1
  const footerFrom = { value: 1 } // pages without footer before this index (cover)

  function addPage() { page = doc.addPage([W, H]); y = H - TOP }
  const titleSize = (landscape ? 24 : 17) * (landscape ? 1 : 1)
  function drawSectionTitle(title: string, cont: boolean) {
    page.drawRectangle({ x: MX, y: y - titleSize + 2, width: 4, height: titleSize - 2, color: accent })
    page.drawText(clean(cont ? T('rp_continued', { title }) : title), { x: MX + 14, y: y - titleSize + 3, size: titleSize, font: F.bold, color: hex(INK) })
    if (landscape && period) {
      const p = clean(period)
      page.drawText(p, { x: W - MX - F.regular.widthOfTextAtSize(p, 10), y: y - titleSize + 6, size: 10, font: F.regular, color: hex(MUTED) })
    }
    y -= titleSize + (landscape ? 26 : 16)
  }
  /** Starts a section: new page in the presentation layout; in A4 only when there is not enough room. */
  let fresh = true // the cover and the index pages are never shared with a section
  function startSection(id: string, title: string) {
    section = title
    if (landscape || fresh || y - 140 < BOTTOM) addPage()
    else y -= 18
    fresh = false
    sectionStart.push({ id, title, page: pageIndex() })
    drawSectionTitle(title, false)
  }
  function ensure(h: number) {
    if (y - h >= BOTTOM) return
    addPage()
    if (section) drawSectionTitle(section, true)
  }

  // ---------------------------------------------------------------- text
  type Piece = { text: string; font: PDFFont; run: Run; w: number }
  const fontOf = (r: Run) => (r.style === 'bold' ? F.bold : r.style === 'italic' ? F.italic : F.regular)
  function wrap(runs: Run[], size: number, maxW: number): Piece[][] {
    const lines: Piece[][] = [[]]
    let lineW = 0
    const push = (p: Piece) => { lines[lines.length - 1].push(p); lineW += p.w }
    for (const r of runs) {
      const font = fontOf(r)
      for (const tok of clean(r.text).split(/(\s+)/)) {
        if (!tok) continue
        if (/^\s+$/.test(tok)) { if (lineW > 0) push({ text: ' ', font, run: r, w: font.widthOfTextAtSize(' ', size) }); continue }
        let w = font.widthOfTextAtSize(tok, size)
        if (lineW + w > maxW && lineW > 0) {
          const cur = lines[lines.length - 1]
          while (cur.length && cur[cur.length - 1].text === ' ') cur.pop()
          lines.push([]); lineW = 0
        }
        let rest = tok
        while (w > maxW) {
          let n = rest.length
          while (n > 1 && font.widthOfTextAtSize(rest.slice(0, n), size) > maxW - lineW) n--
          push({ text: rest.slice(0, n), font, run: r, w: font.widthOfTextAtSize(rest.slice(0, n), size) })
          lines.push([]); lineW = 0
          rest = rest.slice(n); w = font.widthOfTextAtSize(rest, size)
        }
        if (rest) push({ text: rest, font, run: r, w })
      }
    }
    return lines.filter((l, i) => l.length || i === 0)
  }
  function addLink(x: number, yy: number, w: number, h: number, url: string) {
    const ref = doc.context.register(doc.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [x, yy, x + w, yy + h], Border: [0, 0, 0], A: { Type: 'Action', S: 'URI', URI: PDFString.of(url) } }))
    const annots = page.node.lookup(PDFName.of('Annots')) as any
    if (annots) annots.push(ref); else page.node.set(PDFName.of('Annots'), doc.context.obj([ref]))
  }
  function drawLines(lines: Piece[][], x: number, size: number, lh: number, color = hex(TEXT)) {
    for (const line of lines) {
      ensure(lh)
      let cx = x
      const base = y - size
      for (const p of line) {
        page.drawText(p.text, { x: cx, y: base, size, font: p.font, color: p.run.link ? accentText : p.run.style === 'bold' ? hex(INK) : color })
        if (p.run.link) {
          page.drawLine({ start: { x: cx, y: base - 1.5 }, end: { x: cx + p.w, y: base - 1.5 }, thickness: 0.5, color: accentText })
          addLink(cx, base - 3, p.w, size + 4, p.run.link)
        }
        cx += p.w
      }
      y -= lh
    }
  }
  const maxText = Math.min(W - 2 * MX, landscape ? 760 : W)
  function markdown(md: string, x = MX, maxW = maxText) {
    for (const b of parseMarkdown(md || '')) {
      if (b.t === 'h') { ensure(LH * 2); y -= 4; drawLines(wrap(b.runs.map((r) => ({ ...r, style: 'bold' as const })), BODY * 1.08, maxW), x, BODY * 1.08, LH, hex(INK)) }
      else if (b.t === 'p' || b.t === 'quote') { drawLines(wrap(b.runs, BODY, maxW), x, BODY, LH); y -= BODY * 0.55 }
      else if (b.t === 'li') {
        const ind = x + 4 + b.level * 16, mw = b.marker === '•' ? 13 : width(b.marker, BODY, F.bold) + 7
        const lines = wrap(b.runs, BODY, maxW - (ind - x) - mw)
        ensure(LH)
        if (b.marker === '•') page.drawCircle({ x: ind + 3, y: y - BODY * 0.62, size: 2.1, color: accent })
        else page.drawText(clean(b.marker), { x: ind, y: y - BODY, size: BODY, font: F.bold, color: hex(INK) })
        drawLines(lines, ind + mw, BODY, LH)
        y -= 3
      } else if (b.t === 'table') {
        for (const r of [b.head, ...b.rows]) drawLines(wrap(r.flatMap((c, i) => [...(i ? [{ text: ' · ', style: 'regular' as const }] : []), ...c]), BODY, maxW), x, BODY, LH)
      }
    }
  }
  const note = (s: string) => { const sz = 9 * (landscape ? 1 : 0.95); drawLines(wrap([{ text: s, style: 'regular' }], sz, W - 2 * MX), MX, sz, sz * 1.45, hex(MUTED)) }

  // ---------------------------------------------------------------- figures
  function tiles(items: { label: string; value: string; note?: string; delta?: string }[], cols: number) {
    const gap = 12, tw = (W - 2 * MX - gap * (cols - 1)) / cols, th = (landscape ? 84 : 66)
    for (let i = 0; i < items.length; i += cols) {
      ensure(th + gap)
      items.slice(i, i + cols).forEach((f, j) => {
        const x = MX + j * (tw + gap)
        page.drawRectangle({ x, y: y - th, width: tw, height: th, color: hex(SOFT), borderColor: hex(LINE), borderWidth: 0.6 })
        page.drawRectangle({ x, y: y - th, width: 3.5, height: th, color: accent })
        page.drawText(clean(f.label), { x: x + 14, y: y - 18 * S, size: 9.5 * S, font: F.regular, color: hex(MUTED) })
        page.drawText(clean(f.value), { x: x + 14, y: y - 44 * S, size: 22 * S, font: F.bold, color: hex(INK) })
        const sub = [f.delta, f.note].filter(Boolean).join(' · ')
        if (sub) {
          let t = clean(sub)
          while (t.length > 4 && F.regular.widthOfTextAtSize(t, 8.5 * S) > tw - 24) t = `${t.slice(0, -2)}…`
          page.drawText(t, { x: x + 14, y: y - th + 12, size: 8.5 * S, font: F.regular, color: hex(MUTED) })
        }
      })
      y -= th + gap
    }
  }
  /** Horizontal bars: one hue, value labels in ink, a recessive axis line. */
  function hbars(x: number, top: number, w: number, rows: { label: string; value: number; text: string }[], title?: string) {
    let yy = top
    if (title) { page.drawText(clean(title), { x, y: yy - 11 * S, size: 11 * S, font: F.bold, color: hex(INK) }); yy -= 26 * S }
    const labelW = Math.min(w * 0.42, Math.max(...rows.map((r) => width(r.label, 9.5 * S, F.regular))) + 12)
    const valueW = Math.max(...rows.map((r) => width(r.text, 9.5 * S, F.bold))) + 10
    const barMax = Math.max(20, w - labelW - valueW)
    const max = Math.max(...rows.map((r) => r.value), 1)
    const rowH = 21 * S, top0 = yy
    for (const r of rows) {
      let l = clean(r.label)
      while (l.length > 4 && F.regular.widthOfTextAtSize(l, 9.5 * S) > labelW - 8) l = `${l.slice(0, -2)}…`
      page.drawText(l, { x, y: yy - 14 * S, size: 9.5 * S, font: F.regular, color: hex(TEXT) })
      const bw = Math.max(2, (r.value / max) * barMax)
      page.drawRectangle({ x: x + labelW, y: yy - 16 * S, width: bw, height: 12 * S, color: accent })
      page.drawText(clean(r.text), { x: x + labelW + bw + 5, y: yy - 14 * S, size: 9.5 * S, font: F.bold, color: hex(INK) })
      yy -= rowH
    }
    page.drawLine({ start: { x: x + labelW, y: top0 - 2 }, end: { x: x + labelW, y: yy + 2 }, thickness: 0.6, color: hex(LINE) })
    return top - yy
  }
  const hbarsHeight = (n: number, title: boolean) => n * 21 * S + (title ? 26 * S : 0) + 6
  /** Conversations over time: columns, max value marked, sparse date labels. */
  function columns(x: number, top: number, w: number, h: number, tl: any, title: string) {
    page.drawText(clean(title), { x, y: top - 11 * S, size: 11 * S, font: F.bold, color: hex(INK) })
    const b = tl.buckets as { key: string; count: number }[]
    const max = Math.max(...b.map((v) => v.count), 1)
    const ch = h - 26 * S - 18, base = top - 26 * S - ch
    const step = w / b.length, cw = Math.max(1.5, Math.min(26, step - Math.max(1.5, step * 0.22)))
    page.drawLine({ start: { x, y: base }, end: { x: x + w, y: base }, thickness: 0.6, color: hex(LINE) })
    page.drawLine({ start: { x, y: base + ch }, end: { x: x + w, y: base + ch }, thickness: 0.4, color: hex(LINE), dashArray: [2, 3] })
    page.drawText(clean(num(max)), { x, y: base + ch + 3, size: 8 * S, font: F.regular, color: hex(MUTED) })
    const every = Math.ceil(b.length / (landscape ? 12 : 8))
    b.forEach((v, i) => {
      const bh = (v.count / max) * ch
      const cx = x + i * step + (step - cw) / 2
      if (bh > 0) page.drawRectangle({ x: cx, y: base, width: cw, height: Math.max(1, bh), color: accent })
      if (i % every === 0 || i === b.length - 1) {
        const k = v.key
        const lab = clean(tl.unit === 'month' ? `${monthShort(Number(k.slice(5, 7)) - 1)}${b.length > 12 || i === 0 ? ` ${k.slice(2, 4)}` : ''}` : `${Number(k.slice(8, 10))}${L === 'de' ? '.' : '/'}${Number(k.slice(5, 7))}${L === 'de' ? '.' : ''}`)
        page.drawText(lab, { x: cx + cw / 2 - width(lab, 7.5 * S, F.regular) / 2, y: base - 11, size: 7.5 * S, font: F.regular, color: hex(MUTED) })
      }
    })
    return h
  }

  // ---------------------------------------------------------------- conversation examples
  /** Rounded rectangle (pdf-lib has none): SVG path from the top-left corner. */
  function roundRect(x: number, top: number, w: number, h: number, r: number, opts: any) {
    const p = `M ${r} 0 H ${w - r} Q ${w} 0 ${w} ${r} V ${h - r} Q ${w} ${h} ${w - r} ${h} H ${r} Q 0 ${h} 0 ${h - r} V ${r} Q 0 0 ${r} 0 Z`
    page.drawSvgPath(p, { x, y: top, ...opts })
  }
  /** Bubble text: one line per paragraph, "- " items as bullets, inline bold / links. */
  function bubbleLines(text: string, size: number, maxW: number) {
    const out: Piece[][] = []
    for (const raw of String(text || '').replace(/\r/g, '').split('\n')) {
      const l = raw.trim()
      if (!l) continue
      const li = /^([-*+]|\d{1,2}[.)])\s+(.*)$/.exec(l)
      const runs: Run[] = li ? [{ text: /\d/.test(li[1]) ? `${li[1]} ` : '• ', style: 'regular' }, ...inline(li[2])] : inline(l)
      out.push(...wrap(runs, size, maxW))
    }
    return out.length ? out : [[]]
  }
  function example(ex: any, n: number) {
    const meta = [T('rp_ex_n', { n }), ex.theme, CHANNEL[ex.channel] || ex.channel, ex.created_at ? day(ex.created_at) : ''].filter(Boolean).join(' · ')
    page.drawText(clean(meta), { x: MX, y: y - 10, size: 10, font: F.bold, color: accentText })
    y -= 22
    if (ex.summary) { markdown(ex.summary); y -= 2 }
    const NOTE_H = 22
    const size = 10.5 * S, lh = size * 1.42, pad = 8, gap = 7
    const tsize = 9 * S, tlh = tsize * 1.4
    const bw = (W - 2 * MX) * (landscape ? 0.64 : 0.78)
    const msgs = (ex.messages || []).map((m: any, i: number) => ({ ...m, i }))
    const measure = (m: any, cap: number) => {
      let cut = m.text.slice(0, cap)
      // never cut inside a markdown link: "[Bando Impresa" would show as raw text
      const open = cut.lastIndexOf('[')
      if (open >= 0 && !/\]\([^)]*\)/.test(cut.slice(open))) cut = cut.slice(0, open)
      const t = m.text.length > cap ? `${cut.replace(/\s+\S*$/, '').trimEnd()} […]` : m.text
      const lines = bubbleLines(t, size, bw - 2 * pad)
      // the translation (conversation in another language than the report's), marked as such, under the original
      let tlines: Piece[][] = []
      if (m.translation) {
        const tr = String(m.translation)
        const tt = tr.length > cap ? `${tr.slice(0, cap).replace(/\s+\S*$/, '').trimEnd()} […]` : tr
        tlines = wrap([{ text: `${T('rp_translation')}: `, style: 'bold' }, ...inline(tt.replace(/\s*\n+\s*/g, ' ')).map((r) => ({ ...r, style: r.style === 'bold' ? 'bold' as const : 'italic' as const }))], tsize, bw - 2 * pad)
      }
      return { lines, tlines, h: lines.length * lh + (tlines.length ? tlines.length * tlh + 9 : 0) + 2 * pad - 3 + (m.role === 'human' || m.feedback === 1 ? 12 : 0) }
    }
    // the assistant's opening message, as the visitor saw it when opening the chat: first bubble, never counted
    const opening = { role: 'assistant', text: String(client?.widget?.welcome || T('rp_welcome_default')).slice(0, 300), i: -1 }
    const openingPart = measure(opening, 300)
    const avail = y - BOTTOM - NOTE_H - openingPart.h - gap
    // exchanges: a visitor message and the answers that follow it
    const ex2: number[][] = []
    msgs.forEach((m: any) => { if (m.role === 'user' || !ex2.length) ex2.push([m.i]); else ex2[ex2.length - 1].push(m.i) })
    const LINKRX = /\[[^\]]+\]\(https?:/
    const sig = ex2.findIndex((g) => g.some((i) => msgs[i].feedback === 1)) >= 0
      ? ex2.findIndex((g) => g.some((i) => msgs[i].feedback === 1))
      : Math.max(0, ex2.findIndex((g) => g.some((i) => msgs[i].role !== 'user' && LINKRX.test(msgs[i].text))))
    // fit on one page: everything if possible; otherwise the first, the most significant and the last exchange (texts
    // shortened if needed), then the others while there is room; fewer required exchanges only as a last resort
    let layout: { keep: number[]; parts: Map<number, any> } | null = null
    const all = ex2.map((_: any, k: number) => k)
    const sets = [[0, sig, ex2.length - 1], [0, sig], [0, ex2.length - 1], [0]].map((m) => [...new Set(m)].filter((k) => k >= 0 && k < ex2.length).sort((a, b) => a - b))
    const caps = [1500, 900, 600, 420, 300, 220]
    const marker = (keep: number[]) => keep.filter((k, j) => (j === 0 ? k > 0 : k - keep[j - 1] > 1)).length + (keep.length && keep[keep.length - 1] < ex2.length - 1 ? 1 : 0)
    const measured = new Map<number, Map<number, any>>()
    const partsAt = (cap: number) => {
      if (!measured.has(cap)) { const p = new Map<number, any>(); msgs.forEach((m: any) => p.set(m.i, measure(m, cap))); measured.set(cap, p) }
      return measured.get(cap)!
    }
    const total = (keep: number[], parts: Map<number, any>) => keep.reduce((t, k) => t + ex2[k].reduce((u: number, i: number) => u + parts.get(i).h + gap, 0), 0) + marker(keep) * 20
    for (const cap of caps) if (total(all, partsAt(cap)) <= avail && cap >= 600) { layout = { keep: all, parts: partsAt(cap) }; break }
    for (const must of layout ? [] : sets) {
      for (const cap of caps) {
        const parts = partsAt(cap)
        if (total(must, parts) > avail) continue
        const keep = [...must]
        for (const k of all) {
          if (keep.includes(k)) continue
          const next = [...keep, k].sort((a, b) => a - b)
          if (total(next, parts) <= avail) keep.splice(0, keep.length, ...next)
        }
        layout = { keep, parts }
        break
      }
      if (layout) break
    }
    if (!layout) layout = { keep: [0], parts: partsAt(160) } // one huge message: the first exchange, cut
    const omitted = (from: number, to: number) => {
      const count = ex2.slice(from, to).reduce((t, g) => t + g.length, 0)
      if (!count) return
      const t = clean(`[…] ${count === 1 ? T('rp_ex_omitted_1') : T('rp_ex_omitted', { n: count })}`)
      page.drawText(t, { x: W / 2 - F.italic.widthOfTextAtSize(t, 9) / 2, y: y - 12, size: 9, font: F.italic, color: hex(MUTED) })
      y -= 20
    }
    drawBubble(opening, openingPart)
    let prevK = -1
    for (const k of layout.keep) {
      if (k - prevK > 1) omitted(prevK + 1, k)
      for (const i of ex2[k]) drawBubble(msgs[i], layout.parts.get(i))
      prevK = k
    }
    if (prevK < ex2.length - 1) omitted(prevK + 1, ex2.length)
    const note = `${T('rp_ex_note')}${msgs.some((m: any) => m.translation) ? ` ${T('rp_ex_translated')}` : ''}`
    page.drawText(clean(note), { x: MX, y: BOTTOM - 2, size: 8, font: F.regular, color: hex(MUTED) })

    function drawBubble(m: any, part: any) {
        const user = m.role === 'user'
        const x = user ? W - MX - bw : MX
        const inner = part.h - (m.role === 'human' || m.feedback === 1 ? 12 : 0)
        const top = y
        if (m.role === 'human') { page.drawText(clean(T('rp_operator')), { x, y: y - 9, size: 8.5, font: F.bold, color: hex(MUTED) }); y -= 12 }
        roundRect(x, y, bw, inner, 9, user ? { color: accent, opacity: 0.1, borderColor: accent, borderWidth: 0.6, borderOpacity: 0.45 } : { color: hex(SOFT), borderColor: hex(LINE), borderWidth: 0.6 })
        let ly = y - pad
        for (const line of part.lines) {
          let cx = x + pad
          for (const p of line) {
            page.drawText(p.text, { x: cx, y: ly - size + 1, size, font: p.font, color: p.run.link ? accentText : hex(INK) })
            if (p.run.link) { page.drawLine({ start: { x: cx, y: ly - size - 0.5 }, end: { x: cx + p.w, y: ly - size - 0.5 }, thickness: 0.5, color: accentText }); addLink(cx, ly - size - 2, p.w, size + 4, p.run.link) }
            cx += p.w
          }
          ly -= lh
        }
        if (part.tlines?.length) {
          ly -= 3
          page.drawLine({ start: { x: x + pad, y: ly + 1 }, end: { x: x + bw - pad, y: ly + 1 }, thickness: 0.4, color: hex(LINE) })
          ly -= 5
          for (const line of part.tlines) {
            let cx = x + pad
            for (const p of line) { page.drawText(p.text, { x: cx, y: ly - tsize + 1, size: tsize, font: p.font, color: hex(MUTED) }); cx += p.w }
            ly -= tlh
          }
        }
        y -= inner
        if (m.feedback === 1) { page.drawText(clean(T('rp_ex_feedback')), { x: x + 2, y: y - 10, size: 8, font: F.regular, color: hex(MUTED) }); y -= 12 }
        y -= gap
        void top
    }
  }

  // ---------------------------------------------------------------- cover
  const sections = sectionList(settings)
  const generated = day(report.created_at || new Date())
  if (sections.includes('cover')) {
    addPage()
    if (coverImg) {
      // the image has its own space (landscape: the right 38%; portrait: the top 42%) and the text its own panel,
      // so the text never sits on the picture
      const a = landscape ? { x: W * 0.62, y: 0, w: W * 0.38, h: H - 8 } : { x: 0, y: H * 0.58, w: W, h: H * 0.42 - 8 }
      page.drawRectangle({ x: 0, y: 0, width: W, height: H, color: rgb(1, 1, 1) })
      drawCoverImage(page, coverImg, a, brand.coverFit === 'cover' ? 'cover' : 'contain', brand.coverFocus || 'center', coverBlur, accent)
    } else {
      page.drawRectangle({ x: 0, y: 0, width: W, height: H, color: hex(SOFT) })
      if (landscape) page.drawRectangle({ x: W * 0.62, y: 0, width: W * 0.38, height: H, color: accent, opacity: 0.12 })
    }
    page.drawRectangle({ x: 0, y: H - 8, width: W, height: 8, color: accent })
    const cx = MX + (landscape ? 6 : 0)
    // logos on the cover: one row, same height, shrunk together to fit the white panel
    const lh = landscape ? 46 : 40
    const coverLogos = logos.filter((l) => l.cover), coverW = (landscape ? W * 0.62 : W) - cx - MX
    // too many to stay readable on one row: the client's on the first, the manager's on a second (or split in half)
    const oneRow = rowScale(coverLogos, lh, 26, coverW) >= 0.7
    const cl = coverLogos.filter((l) => l.role !== 'manager'), ml = coverLogos.filter((l) => l.role === 'manager')
    const half = Math.ceil(coverLogos.length / 2)
    const [r1, r2] = cl.length && ml.length ? [cl, ml] : [coverLogos.slice(0, half), coverLogos.slice(half)]
    const rh = lh * 0.8
    // portrait with a cover image: the logos sit on the picture, so a white plate keeps them readable
    if (coverImg && !landscape && coverLogos.length) {
      const end = oneRow ? logoRow(page, coverLogos, cx, 0, lh, coverW, 26, true) : Math.max(logoRow(page, r1, cx, 0, rh, coverW, 22, true), logoRow(page, r2, cx, 0, rh, coverW, 22, true))
      const ph = oneRow ? lh : rh * 2 + 14
      page.drawRectangle({ x: cx - 12, y: H - 40 - ph - 10, width: end - cx + 24, height: ph + 20, color: rgb(1, 1, 1), opacity: 0.94, borderColor: hex(LINE), borderWidth: 0.5 })
    }
    if (oneRow) logoRow(page, coverLogos, cx, H - 40 - lh, lh, coverW, 26)
    else {
      logoRow(page, r1, cx, H - 40 - rh, rh, coverW, 22)
      logoRow(page, r2, cx, H - 40 - rh * 2 - 14, rh, coverW, 22)
    }
    const maxW = (landscape ? W * 0.62 : W) - cx - MX
    let ty = landscape ? H * 0.62 : H * 0.5
    const big = (landscape ? 34 : 28)
    for (const l of wrap([{ text: T('rp_doc_title'), style: 'bold' }], big, maxW)) { y = ty; drawLines([l], cx, big, big * 1.15, hex(INK)); ty -= big * 1.15 }
    for (const l of wrap([{ text: name, style: 'bold' }], big, maxW)) { y = ty; drawLines([l], cx, big, big * 1.15, accentText); ty -= big * 1.15 }
    ty -= 16
    page.drawRectangle({ x: cx, y: ty, width: 56, height: 3, color: accent })
    ty -= 30
    if (period) { page.drawText(clean(period), { x: cx, y: ty, size: 17 * (landscape ? 1 : 0.95), font: F.bold, color: hex(INK) }); ty -= 24 }
    page.drawText(clean(T('rp_generated', { date: generated })), { x: cx, y: ty, size: 10.5, font: F.regular, color: hex(MUTED) }); ty -= 17
    if (content.knowledge?.last_update) { page.drawText(clean(T('rp_site_updated', { date: day(content.knowledge.last_update) })), { x: cx, y: ty, size: 10.5, font: F.regular, color: hex(MUTED) }); ty -= 17 }
    if (brand.manager?.name) page.drawText(clean(T('rp_by', { name: brand.manager.name })), { x: cx, y: ty, size: 10.5, font: F.regular, color: hex(MUTED) })
    footerFrom.value = 1
  } else footerFrom.value = 0

  // index page placeholder (filled at the end, when the page numbers are known)
  let indexPage: PDFPage | null = null
  if (sections.includes('index')) {
    addPage()
    indexPage = page
    section = SN.index
    drawSectionTitle(SN.index, false)
    fresh = true
  }

  // ---------------------------------------------------------------- sections
  const prev = content.previous
  const dPct = (cur?: number | null, old?: number | null) => {
    if (!prev || cur == null || old == null || !old) return undefined
    const v = Math.round(((cur - old) / old) * 1000) / 10
    return T('rp_vs_prev_pct', { v: `${v > 0 ? '+' : ''}${dec(v)}` })
  }
  const dPts = (cur?: number | null, old?: number | null) => {
    if (!prev || cur == null || old == null) return undefined
    const v = cur - old
    return T('rp_vs_prev_pts', { v: `${v > 0 ? '+' : ''}${num(v)}` })
  }

  for (const id of sections) {
    if (id === 'intro' && text.intro) { startSection(id, SN.intro); markdown(text.intro) }

    if (id === 'numbers' && st.conversations !== undefined) {
      startSection(id, SN.numbers)
      const ps = prev?.stats || {}
      const items: any[] = [
        { label: T('rp_t_conversations'), value: num(st.conversations), delta: dPct(st.conversations, ps.conversations) },
        { label: T('rp_t_messages'), value: num(st.messages), delta: dPct(st.messages, ps.messages) },
      ]
      if (st.avg_messages != null) items.push({ label: T('rp_t_avg'), value: dec(st.avg_messages), note: T('rp_t_avg_note') })
      if (st.answered_rate != null) items.push({ label: T('rp_t_answered'), value: pctTxt(st.answered_rate), delta: dPts(st.answered_rate, ps.answered_rate) || (st.no_answer ? T('rp_t_no_answer', { n: num(st.no_answer) }) : undefined) })
      items.push({ label: T('rp_t_up'), value: num(st.thumbs_up), delta: dPct(st.thumbs_up, ps.thumbs_up) })
      items.push({ label: T('rp_t_down'), value: num(st.thumbs_down), delta: dPct(st.thumbs_down, ps.thumbs_down) })
      if (st.voice_messages) items.push({ label: T('rp_t_voice'), value: num(st.voice_messages), note: T('rp_t_voice_note', { n: dec(st.voice_minutes ?? 0) }) })
      if (st.escalations !== undefined) items.push({ label: T('rp_t_escalations'), value: num(st.escalations) })
      if (st.leads !== undefined) items.push({ label: T('rp_t_leads'), value: num(st.leads) })
      tiles(items, landscape ? 4 : 3)
      if (prev) note(T('rp_prev_note', { period: prev.label }))
      if (text.numbers) { y -= 6; markdown(text.numbers) }

      // charts: over time + channels side by side (landscape), one under the other (A4)
      const channels = Object.entries(st.by_channel || {}).map(([k, v]) => ({ label: CHANNEL[k] || k, value: Number(v) || 0 })).sort((a, b) => b.value - a.value)
      const chRows = channels.map((c) => ({ ...c, text: `${num(c.value)} (${pctTxt((100 * c.value) / Math.max(1, st.conversations))})` }))
      const tl = st.timeline?.buckets?.length > 1 ? st.timeline : null
      const unitTitle = tl ? T(tl.unit === 'day' ? 'rp_per_day' : tl.unit === 'week' ? 'rp_per_week' : 'rp_per_month') : ''
      if (landscape) {
        const h = Math.max(tl ? 190 : 0, chRows.length ? hbarsHeight(chRows.length, true) : 0)
        if (tl || chRows.length) {
          if (y - h - 20 < BOTTOM) { addPage(); drawSectionTitle(section, true) } else y -= 16
          const top = y
          const gap = 36, leftW = chRows.length ? (W - 2 * MX - gap) * 0.58 : W - 2 * MX
          if (tl) columns(MX, top, leftW, 190, tl, unitTitle)
          if (chRows.length) hbars(tl ? MX + leftW + gap : MX, top, tl ? W - 2 * MX - leftW - gap : (W - 2 * MX) * 0.6, chRows, T('rp_channels'))
          y = top - h - 10
        }
      } else {
        if (tl) { ensure(170); y -= 10; columns(MX, y, W - 2 * MX, 160, tl, unitTitle); y -= 170 }
        if (chRows.length) { ensure(hbarsHeight(chRows.length, true)); y -= 6; y -= hbars(MX, y, W - 2 * MX, chRows, T('rp_channels')) }
      }
      // countries
      if (st.countries?.length) {
        const rows = st.countries.slice(0, 10).map((c: any) => ({ label: COUNTRY(c.code), value: c.count, text: `${num(c.count)} (${pctTxt((100 * c.count) / Math.max(1, st.conversations))})` }))
        const h = hbarsHeight(rows.length, true) + 30
        if (landscape) { if (y - h < BOTTOM) { addPage(); drawSectionTitle(section, true) } } else ensure(h)
        y -= 8
        y -= hbars(MX, y, landscape ? (W - 2 * MX) * 0.6 : W - 2 * MX, rows, T('rp_countries'))
        note(`${T('rp_countries_note')}${st.countries_unknown ? ` ${T('rp_countries_unknown', { n: num(st.countries_unknown) })}` : ''}${st.countries.length > 10 ? ` ${T('rp_countries_top')}` : ''}`)
      }
    }

    if (id === 'themes' && content.themes?.categories?.length) {
      startSection(id, SN.themes)
      const cats = content.themes.categories
      if (text.themes) { markdown(text.themes); y -= 4 }
      const rows = cats.map((c: any) => ({ label: c.name, value: c.pct, text: pctTxt(c.pct) }))
      const h = hbarsHeight(rows.length, false)
      ensure(h + 10)
      if (landscape) {
        // chart left, descriptions right
        const top = y, gap = 34, leftW = (W - 2 * MX - gap) * 0.5
        hbars(MX, top, leftW, rows)
        let ry = top, done = 0
        const rx = MX + leftW + gap, rw = W - MX - rx
        for (const c of cats) {
          const lines = wrap([{ text: `${c.name}: `, style: 'bold' }, { text: c.description, style: 'regular' }], 10, rw)
          if (ry - lines.length * 14 < BOTTOM) break
          y = ry; drawLines(lines, rx, 10, 14); ry = y - 6; done++
        }
        y = Math.min(top - h, ry) - 6
        // descriptions that did not fit next to the chart continue below, full width
        for (const c of cats.slice(done)) { drawLines(wrap([{ text: `${c.name}: `, style: 'bold' }, { text: c.description, style: 'regular' }], 10, W - 2 * MX), MX, 10, 14); y -= 6 }
      } else {
        y -= hbars(MX, y, W - 2 * MX, rows)
        y -= 6
        for (const c of cats) { drawLines(wrap([{ text: `${c.name}: `, style: 'bold' }, { text: c.description, style: 'regular' }], BODY * 0.92, W - 2 * MX), MX, BODY * 0.92, BODY * 1.35); y -= 3 }
      }
      note(content.themes.sampled ? T('rp_themes_note_sample', { n: num(content.themes.classified), total: num(content.themes.total) }) : T('rp_themes_note', { n: num(content.themes.classified) }))
    }

    if (id === 'faq' && faqVisible(content.faq).length) {
      // frequent questions by category: title + one example, a sober bar with the share, discreet labels
      const fq = content.faq
      const list = faqVisible(fq).slice(0, landscape ? 8 : 12) // one page in the presentation format
      startSection(id, SN.faq)
      if (text.faq) { markdown(text.faq); y -= 4 }
      const order: string[] = []
      for (const g of list) { const c = g.category || ''; if (!order.includes(c)) order.push(c) }
      const totals = Object.fromEntries(order.map((c) => [c, list.filter((g: any) => (g.category || '') === c).reduce((t: number, g: any) => t + g.count, 0)]))
      order.sort((a, b) => totals[b] - totals[a])
      const max = Math.max(...list.map((g: any) => g.pct || 0), 1)
      const titleW = (W - 2 * MX) * (landscape ? 0.42 : 0.46)
      const barX = MX + titleW + 14, barW = landscape ? (W - 2 * MX) * 0.26 : (W - 2 * MX) * 0.22
      const tagX = barX + barW + (fq.low ? 0 : 74)
      const S2 = 10 * S
      for (const cat of order) {
        ensure(46)
        if (cat) {
          page.drawRectangle({ x: MX, y: y - 11, width: 3, height: 11, color: accent })
          page.drawText(clean(cat), { x: MX + 9, y: y - 10, size: 10.5 * S, font: F.bold, color: accentText })
          y -= 20
        }
        for (const g of list.filter((x: any) => (x.category || '') === cat)) {
          const tl = wrap([{ text: g.title, style: 'bold' }], S2, titleW)
          const ex = g.examples?.[0] ? wrap([{ text: `“${g.examples[0]}”`, style: 'italic' }], 8.5 * S, titleW) : []
          const h = tl.length * S2 * 1.35 + ex.slice(0, 2).length * 8.5 * S * 1.35 + 9
          ensure(h)
          const top = y
          drawLines(tl, MX + (cat ? 9 : 0), S2, S2 * 1.35, hex(INK))
          if (ex.length) drawLines(ex.slice(0, 2), MX + (cat ? 9 : 0), 8.5 * S, 8.5 * S * 1.35, hex(MUTED))
          const mid = top - S2 + 1
          if (!fq.low) {
            page.drawRectangle({ x: barX, y: mid - 1, width: Math.max(2, (g.pct / max) * barW), height: 8, color: accent })
            page.drawText(clean(`${pctTxt(g.pct)} · ${num(g.count)}`), { x: barX + Math.max(2, (g.pct / max) * barW) + 6, y: mid, size: 8.5 * S, font: F.bold, color: hex(INK) })
          } else page.drawText(clean(T('rp_n_questions', { n: num(g.count) })), { x: barX, y: mid, size: 8.5 * S, font: F.bold, color: hex(INK) })
          const tags = [g.flags?.unanswered && T('rp_tag_unanswered'), g.flags?.referral && T('rp_tag_referral'), g.trend === 'up' && T('rp_tag_up'), g.trend === 'down' && T('rp_tag_down')].filter(Boolean).map((t) => clean(t as string)) as string[]
          let tx = tagX
          for (const t of tags) {
            const w = F.regular.widthOfTextAtSize(t, 7.5 * S) + 10
            if (tx + w > W - MX) break
            page.drawRectangle({ x: tx, y: mid - 3, width: w, height: 12, color: hex(SOFT), borderColor: hex(LINE), borderWidth: 0.5 })
            page.drawText(t, { x: tx + 5, y: mid, size: 7.5 * S, font: F.regular, color: hex(TEXT) })
            tx += w + 5
          }
          y = Math.min(y, top - h) - 2
          page.drawLine({ start: { x: MX + (cat ? 9 : 0), y: y + 4 }, end: { x: W - MX, y: y + 4 }, thickness: 0.4, color: hex(LINE) })
        }
        y -= 8
      }
      const ex = fq.excluded || {}
      note(`${T('rp_faq_base')}${fq.low ? '' : T('rp_faq_pct', { n: num(fq.considered) })}. ${ex.small_talk ? T('rp_faq_excl_talk', { n: num(ex.small_talk) }) : T('rp_faq_excl')}${ex.off_topic ? T('rp_faq_excl_off', { n: num(ex.off_topic) }) : ''}. ${T('rp_faq_anon')}${fq.sampled ? ` ${T('rp_faq_sampled')}` : ''}${fq.compare && list.some((g: any) => g.trend) ? ` ${T('rp_faq_trend')}` : ''}`)
    }

    if (id === 'quality' && (st.quality || text.quality)) {
      startSection(id, SN.quality)
      const q = st.quality
      if (q) {
        const items: any[] = [
          { label: T('rp_q_sources'), value: pctTxt(q.with_source_rate), note: T('rp_q_sources_note', { n: num(q.with_source), total: num(q.answers) }) },
        ]
        if (st.answered_rate != null) items.push({ label: T('rp_q_unanswered'), value: num(st.no_answer), note: T('rp_q_unanswered_note', { pct: 100 - st.answered_rate }) })
        items.push({ label: T('rp_q_referrals'), value: pctTxt(q.referral_rate), note: T('rp_q_referrals_note', { n: num(q.referrals) }) })
        tiles(items, 3)
      }
      if (text.quality) markdown(text.quality)
      if (q?.top_pages?.length) {
        const rows = q.top_pages.map((p: any) => ({ label: p.title || p.url, value: p.count, text: num(p.count) }))
        const h = hbarsHeight(rows.length, true)
        if (landscape) { if (y - h < BOTTOM) { addPage(); drawSectionTitle(section, true) } } else ensure(h)
        y -= 8
        y -= hbars(MX, y, landscape ? (W - 2 * MX) * 0.75 : W - 2 * MX, rows, T('rp_q_pages'))
      }
      if (q) note(T('rp_q_note'))
    }

    if (id === 'examples') {
      // only examples an administrator approved; none → the section does not exist
      const list = (content.examples || []).filter((e: any) => e?.approved && e.messages?.length)
      list.forEach((ex: any, n: number) => {
        fresh = true // every example on its own page
        if (n === 0) startSection(id, SN.examples)
        else { section = SN.examples; addPage(); drawSectionTitle(SN.examples, false) }
        example(ex, n + 1)
      })
      fresh = !landscape && list.length > 0
    }

    if (id === 'conclusions' && text.conclusions) { startSection(id, SN.conclusions); markdown(text.conclusions) }
  }

  // ---------------------------------------------------------------- index (now that page numbers are known)
  const pages = doc.getPages()
  if (indexPage) {
    let iy = H - TOP - titleSize - (landscape ? 30 : 20)
    const size = landscape ? 15 : 12
    sectionStart.forEach((s, i) => {
      const n = String(s.page + 1)
      const label = `${i + 1}.  ${s.title}`
      indexPage!.drawText(clean(label), { x: MX + 14, y: iy, size, font: F.regular, color: hex(INK) })
      const lw = F.regular.widthOfTextAtSize(clean(label), size), nw = F.bold.widthOfTextAtSize(n, size)
      const x1 = MX + 14 + lw + 8, x2 = W - MX - nw - 8
      if (x2 > x1) indexPage!.drawLine({ start: { x: x1, y: iy + 2 }, end: { x: x2, y: iy + 2 }, thickness: 0.6, color: hex(LINE), dashArray: [1, 3] })
      indexPage!.drawText(n, { x: W - MX - nw, y: iy, size, font: F.bold, color: hex(INK) })
      iy -= size * (landscape ? 2.1 : 1.9)
    })
  }

  // ---------------------------------------------------------------- footer: logos + page number
  const footLogos = logos.filter((l) => l.footer)
  pages.forEach((p, i) => {
    if (i < footerFrom.value) return
    p.drawLine({ start: { x: MX, y: 40 }, end: { x: W - MX, y: 40 }, thickness: 0.5, color: hex(LINE) })
    logoRow(p, footLogos, MX, 14, 18, W - 2 * MX - 70, 16)
    if (!footLogos.length) p.drawText(clean(`${name}${period ? ` · ${period}` : ''}`), { x: MX, y: 22, size: 8, font: F.regular, color: hex(MUTED) })
    const right = `${i + 1} / ${pages.length}`
    p.drawText(right, { x: W - MX - F.regular.widthOfTextAtSize(right, 8.5), y: 22, size: 8.5, font: F.regular, color: hex(MUTED) })
  })
  return await doc.save()
}

/**
 * The cover image inside its space a (x, y, w, h). "contain": the whole image, centred, never cut or stretched; the
 * room around it is the blurred copy (scaled to fill) or the main colour. "cover": fills the space, the part cut off
 * is decided by focus (the side kept in view). Drawn inside a clipping rectangle, so nothing spills out of the space.
 */
function drawCoverImage(page: PDFPage, img: PDFImage, a: { x: number; y: number; w: number; h: number }, fit: 'contain' | 'cover', focus: string, blur: PDFImage | null, accent: ReturnType<typeof rgb>) {
  page.pushOperators(pushGraphicsState(), rectangle(a.x, a.y, a.w, a.h), clip(), endPath())
  const place = (im: PDFImage, mode: 'contain' | 'cover', f: string) => {
    const s = mode === 'cover' ? Math.max(a.w / im.width, a.h / im.height) : Math.min(a.w / im.width, a.h / im.height)
    const w = im.width * s, h = im.height * s
    const fx = f === 'left' ? 0 : f === 'right' ? 1 : 0.5
    const fy = f === 'top' ? 1 : f === 'bottom' ? 0 : 0.5 // PDF y grows upwards: "top" keeps the upper edge
    return { x: a.x + (a.w - w) * fx, y: a.y + (a.h - h) * fy, width: w, height: h }
  }
  if (fit === 'cover') page.drawImage(img, place(img, 'cover', focus))
  else {
    if (blur) {
      page.drawImage(blur, place(blur, 'cover', 'center'))
      page.drawRectangle({ x: a.x, y: a.y, width: a.w, height: a.h, color: rgb(1, 1, 1), opacity: 0.12 })
    } else page.drawRectangle({ x: a.x, y: a.y, width: a.w, height: a.h, color: accent })
    page.drawImage(img, place(img, 'contain', 'center'))
  }
  page.pushOperators(popGraphicsState())
}
