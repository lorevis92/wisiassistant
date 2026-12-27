import { supabase, callFunction } from './supabase'
import { DEFAULT_COLOR, LEGACY_DEFAULT_COLOR, resolveAvatar } from '../../widget/avatars.js'
import { DEFAULT_DISCLAIMER, DEFAULT_WIDGET } from '../../widget/chat-ui.js'

/**
 * The assistant's look and texts taken from the client's site (new assistants, and "Riprendi stile dal sito").
 * The `site-style` function reads the home page and returns logo and icon images (as data URLs), the colours of the
 * buttons, of the navigation bar and of the theme variables, and texts in the site's language. Here, in the browser:
 * each logo is measured (light or dark, real colours, background), the brand colour is chosen, the logo is trimmed and
 * saved as a copy in our storage (wa-avatars). Nothing reaches clients.widget before the user confirms, and fields the
 * user already changed are never overwritten (site_style.applied remembers what came from the site).
 */

// ------------------------------------------------------------------ colour maths
const hexRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
const rgbHex = (r, g, b) => `#${[r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('').toUpperCase()}`
export function luminance(hex) {
  const [r, g, b] = hexRgb(hex).map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
export const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }
function hsl(hex) {
  const [r, g, b] = hexRgb(hex).map((v) => v / 255)
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2
  const d = max - min
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1))
  const h = d === 0 ? 0 : 60 * (max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4)
  return { h, s, l }
}
function hslHex(h, s, l) {
  h = ((h % 360) + 360) % 360; s = Math.max(0, Math.min(1, s)); l = Math.max(0, Math.min(1, l))
  const f = (n) => { const k = (n + h / 30) % 12; const a = s * Math.min(l, 1 - l); return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)) }
  return rgbHex(f(0) * 255, f(8) * 255, f(4) * 255)
}
const hueGap = (a, b) => { const d = Math.abs(hsl(a).h - hsl(b).h) % 360; return Math.min(d, 360 - d) }
/** White, black and greys (and near-white tints): not a brand colour when a real one exists. */
export const isNeutral = (hex) => { const { s, l } = hsl(hex); return s < 0.16 || l > 0.94 || l < 0.07 }
const dist = (a, b) => { const [x, y] = [hexRgb(a), hexRgb(b)]; return Math.abs(x[0] - y[0]) + Math.abs(x[1] - y[1]) + Math.abs(x[2] - y[2]) }
/** Two colours a person tells apart at a glance (not two shades of the same blue). */
const distinct = (a, b) => dist(a, b) >= 90 || (!isNeutral(a) && !isNeutral(b) && hueGap(a, b) >= 28 && dist(a, b) >= 50)
export const isHex = (v) => /^#[0-9a-f]{6}$/i.test(String(v || '').trim())
export const INK = '#1D1D1F'
/** Text (or a figure) on a colour: white or ink, whichever reads better. */
export const onColor = (c) => (contrast(c, '#FFFFFF') >= contrast(c, INK) ? '#FFFFFF' : INK)

/**
 * The chat closed. 'white': white background, figure in the colour (ink if the colour would vanish on white);
 * 'color': coloured background, figure white or ink, whichever reads. 'auto' (the proposal): a colour dark enough for
 * white text gets the coloured background; a mid or light one the white background.
 */
export const launcherAuto = (color) => (contrast(color, '#FFFFFF') >= 4.5 || contrast(color, '#FFFFFF') < 1.6 ? 'color' : 'white')
export function launcherFor(color, style = 'auto') {
  const st = style === 'auto' ? launcherAuto(color) : style
  if (st === 'white') return { kind: 'preset', preset: 'person', bg: '#FFFFFF', fg: contrast(color, '#FFFFFF') >= 1.6 ? color : INK, url: '' }
  return { kind: 'preset', preset: 'person', bg: color, fg: onColor(color), url: '' }
}

// ------------------------------------------------------------------ the request
export async function readSiteStyle(clientId, url, { texts = true } = {}) {
  try {
    const r = await Promise.race([
      callFunction('site-style', { client_id: clientId, url, ...(texts ? {} : { texts: false }) }),
      new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 30_000)),
    ])
    return r && typeof r === 'object' ? r : { ok: false }
  } catch (e) { return { ok: false, reason: e.message === 'timeout' ? 'Il sito non ha risposto in tempo.' : null } }
}

// ------------------------------------------------------------------ images
function loadImage(src) {
  return new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('immagine non leggibile')); i.src = src })
}
/**
 * Size, visible drawing (bbox, and how far it reaches from its centre: rmax, for the circle), lightness and real
 * colours of an image (a data URL, so the canvas is never tainted).
 */
export async function analyzeImage(item) {
  const img = await loadImage(item.data)
  const svg = /^data:image\/svg/.test(item.data)
  let w = img.naturalWidth || 0, h = img.naturalHeight || 0
  if (svg && (!w || !h)) { w = 600; h = 300 }
  if (!w || !h) throw new Error('immagine vuota')
  const k = 400 / Math.max(w, h)
  const cw = Math.max(1, Math.round(w * k)), ch = Math.max(1, Math.round(h * k))
  const c = document.createElement('canvas'); c.width = cw; c.height = ch
  const ctx = c.getContext('2d', { willReadFrequently: true })
  ctx.drawImage(img, 0, 0, cw, ch)
  const px = ctx.getImageData(0, 0, cw, ch).data
  const at = (x, y) => { const i = (y * cw + x) * 4; return [px[i], px[i + 1], px[i + 2], px[i + 3]] }
  // an opaque background (a JPEG, a logo on its own plate): the four corners agree
  const corners = [at(1, 1), at(cw - 2, 1), at(1, ch - 2), at(cw - 2, ch - 2)]
  const opaque = corners.every((p) => p[3] > 245)
  const bgHex = opaque && corners.every((p) => Math.abs(p[0] - corners[0][0]) + Math.abs(p[1] - corners[0][1]) + Math.abs(p[2] - corners[0][2]) < 30) ? rgbHex(...corners[0].slice(0, 3)) : null
  const bg = bgHex ? hexRgb(bgHex) : null
  // drawn = not transparent and not the background; faint anti-aliasing counts too, so the trim never cuts the drawing
  const drawn = (i) => px[i + 3] >= 24 && (!bg || Math.abs(px[i] - bg[0]) + Math.abs(px[i + 1] - bg[1]) + Math.abs(px[i + 2] - bg[2]) >= 24)
  let minX = cw, minY = ch, maxX = -1, maxY = -1, vis = 0, light = 0, dark = 0, colored = 0
  const buckets = new Map()
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const i = (y * cw + x) * 4
      if (!drawn(i)) continue
      if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y
      // colours and lightness from the solid part only
      if (px[i + 3] < 40 || (bg && Math.abs(px[i] - bg[0]) + Math.abs(px[i + 1] - bg[1]) + Math.abs(px[i + 2] - bg[2]) < 48)) continue
      vis++
      const r = px[i], g = px[i + 1], b = px[i + 2]
      const L = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
      if (L > 0.82) light++
      else if (L < 0.3) dark++
      const max = Math.max(r, g, b), min = Math.min(r, g, b)
      if (max - min > 45 && max > 40 && min < 235) {
        colored++
        const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)
        const e = buckets.get(key) || [0, 0, 0, 0]
        e[0] += r; e[1] += g; e[2] += b; e[3]++
        buckets.set(key, e)
      }
    }
  }
  if (!vis || maxX < 0) throw new Error('immagine vuota')
  // one pixel of slack on every side: the trim follows the drawing, never into it
  minX = Math.max(0, minX - 1); minY = Math.max(0, minY - 1); maxX = Math.min(cw - 1, maxX + 1); maxY = Math.min(ch - 1, maxY + 1)
  // the outline of the drawing (drawn pixels next to transparency): if much of it is light, the logo would melt into
  // a white background; white enclosed in a coloured shape does not count
  let edge = 0, edgeLight = 0
  if (!bg) {
    const clear = (x, y) => x < 0 || y < 0 || x >= cw || y >= ch || px[(y * cw + x) * 4 + 3] < 24
    for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
      const i = (y * cw + x) * 4
      if (px[i + 3] < 128 || !(clear(x - 1, y) || clear(x + 1, y) || clear(x, y - 1) || clear(x, y + 1))) continue
      edge++
      if ((0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]) / 255 > 0.82) edgeLight++
    }
  }
  const ccx = (minX + maxX + 1) / 2, ccy = (minY + maxY + 1) / 2
  let r2 = 0
  for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) if (drawn((y * cw + x) * 4)) { const d = (x + 0.5 - ccx) ** 2 + (y + 0.5 - ccy) ** 2; if (d > r2) r2 = d }
  // the colours of the drawing, when they are a real part of it (not a few pixels of a detail)
  const colors = colored < vis * 0.05 ? [] : [...buckets.values()].sort((p, q) => q[3] - p[3]).filter((e) => e[3] >= colored * 0.08).slice(0, 4)
    .map((e) => rgbHex(e[0] / e[3], e[1] / e[3], e[2] / e[3]))
  const bbox = { x: minX / k, y: minY / k, w: (maxX - minX + 1) / k, h: (maxY - minY + 1) / k }
  return {
    ...item, img, w, h, svg, bbox, rmax: (Math.sqrt(r2) + 0.75) / k, bg: bgHex, colors,
    ratio: Math.max(0.2, bbox.w / bbox.h),
    sharp: svg ? 2000 : Math.max(w, h),
    // a white (or very light) drawing on a transparent background disappears on the chat's white
    white: !bgHex && light / vis > 0.7,
    // white with dark lettering (a logo made for photos): no plate makes both parts readable
    mixed: !bgHex && light / vis > 0.7 && dark / vis > 0.04,
    // white lettering next to coloured parts (a logo for a dark header): on white only the coloured parts show
    partWhite: !bgHex && light / vis <= 0.7 && edge > 0 && edgeLight / edge > 0.25,
    lightBg: !!bgHex && luminance(bgHex) > 0.85,
  }
}

export async function analyzeAll(list) {
  const out = await Promise.all((list || []).map((it) => analyzeImage(it).catch(() => null)))
  return out.filter(Boolean).map((l) => ({ ...l, id: l.id || newId() }))
}
/** A short id: a logo keeps it when its file is saved, so the choices that point to it stay valid. */
export const newId = () => Math.random().toString(36).slice(2, 10)

// ------------------------------------------------------------------ choosing
export const SOURCE = {
  button: 'pulsanti del sito', theme: 'colori del tema del sito', nav: 'barra di navigazione', logo: 'logo', site: 'titoli, link e fasce del sito', other: 'altre versioni del logo',
  icon: 'icona del sito', images: 'immagini del sito', suggest: 'suggerimento', def: 'predefinito', mine: 'scelto da te',
}
const imageColours = (list, w) => (list || []).flatMap((l) => [...(l.bg && !isNeutral(l.bg) ? [l.bg] : []), ...(l.colors || [])]).map((hex, i) => ({ hex, score: w - i * 0.5 }))
/** Shades and neighbours of a colour that go with it, for when the site has few colours of its own. */
function harmonies(hex) {
  const { h, s, l } = hsl(hex)
  if (isNeutral(hex)) return ['#6E6E73', '#1F3A5F', '#7A4B2A', '#2E5E4E']
  // a deeper and a lighter shade of the same colour, its close neighbours, then a quiet companion
  return [hslHex(h, s, l > 0.5 ? l - 0.28 : l + 0.24), hslHex(h, s * 0.8, l > 0.5 ? l - 0.48 : l + 0.42), hslHex(h - 22, s, l), hslHex(h + 22, s, l), hslHex(h + 180, s * 0.45, Math.min(l, 0.4))]
}
/**
 * Brand colour: main buttons (and the theme's own "primary"), then the navigation bar, then the logo; when none of
 * them has a real colour, the rest of the site (titles, links, bands, other versions of the logo, the icon, the main
 * pictures). Ink only for a site that is really black and white. Always 4 to 6 options, clearly different.
 */
export function chooseColors(colors, logo, more = {}) {
  const tiers = [
    { source: SOURCE.button, list: colors?.button || [] },
    // the theme's own "primary" / "brand" variables: after the buttons actually drawn (a theme may define several)
    { source: SOURCE.theme, list: (colors?.theme || []).map((c) => ({ ...c, score: c.score * 0.8 })) },
    { source: SOURCE.nav, list: colors?.nav || [] },
    // the logo: its own background when it is a real colour (a logo on a coloured box), then its colours
    { source: SOURCE.logo, list: [...(logo?.bg && !isNeutral(logo.bg) ? [logo.bg] : []), ...(logo?.colors || [])].map((hex, i) => ({ hex, score: 5 - i })) },
    { source: SOURCE.site, list: colors?.site || [] },
    { source: SOURCE.other, list: imageColours((more.logos || []).filter((l) => l.data !== logo?.data), 3) },
    { source: SOURCE.icon, list: imageColours((more.icons || []).filter((l) => l.data !== logo?.data), 3) },
    { source: SOURCE.images, list: imageColours(more.images, 2) },
  ]
  const merged = tiers.map((t) => {
    const m = new Map()
    for (const c of t.list) { const k = [...m.keys()].find((x) => dist(x, c.hex) < 24) || c.hex; m.set(k, (m.get(k) || 0) + c.score) }
    return { source: t.source, list: [...m.entries()].sort((a, b) => b[1] - a[1]).map(([hex, score]) => ({ hex, score })) }
  })
  // a very pale tint (a cream background, a light badge) is never the main colour: it stays among the options
  const real = (t, min, pale = false) => t.list.filter((c) => !isNeutral(c.hex) && c.score >= min && (pale || hsl(c.hex).l <= 0.84)).map((c) => ({ hex: c.hex, source: t.source }))
  // the main colour needs some evidence: one stray rule of the menu does not beat the logo
  let main = [...real(merged[0], 3), ...real(merged[1], 2.4), ...real(merged[2], 3), ...real(merged[3], 0)][0]
  // the buttons or the bar in a much darker shade of a colour of the logo (CACIP: dark blue buttons, light blue logo):
  // the logo's own colour is the livelier, more recognisable one. A different hue keeps the usual order.
  if (main && main.source !== SOURCE.logo) {
    const lighter = merged[3].list.map((c) => c.hex).find((hex) => !isNeutral(hex) && hueGap(hex, main.hex) <= 20 && hsl(hex).l - hsl(main.hex).l >= 0.18)
    if (lighter) main = { hex: lighter, source: SOURCE.logo }
  }
  // nothing there: a weaker sign of the same places, then the rest of the site, other logos, the icon, the pictures.
  // Buttons and bar plainly black (a black and white brand) give way only to a colour the site really uses.
  const darkUi = merged[0].list.concat(merged[2].list).filter((c) => isNeutral(c.hex) && luminance(c.hex) < 0.2).reduce((t, c) => t + c.score, 0)
  const siteMin = darkUi >= 10 ? 8 : 2
  if (!main) main = [...real(merged[0], 1), ...real(merged[1], 1), ...real(merged[2], 1), ...real(merged[4], siteMin), ...real(merged[5], 0), ...real(merged[6], 0), ...real(merged[7], 0), ...(darkUi >= 10 ? [] : real(merged[4], 0.5)), ...merged.flatMap((t, i) => (i === 4 && darkUi >= 10 ? [] : real(t, 0, true)))][0]
  const bw = !main
  if (!main) {
    // really black and white: a dark neutral of the buttons or the bar (a black site stays black), else our ink
    const dark = [merged[0], merged[2]].flatMap((t) => t.list.map((c) => ({ hex: c.hex, source: t.source }))).find((c) => luminance(c.hex) < 0.2)
    main = dark || { hex: INK, source: SOURCE.def }
  }
  const options = [main]
  const add = (hex, source) => { if (options.length < 6 && !isNeutral(hex) && options.every((o) => distinct(o.hex, hex))) options.push({ hex, source }) }
  for (const t of merged) for (const c of t.list) if (t.source !== SOURCE.site || c.score >= 1) add(c.hex, t.source)
  for (const c of merged[4].list) add(c.hex, SOURCE.site)
  if (bw && main.hex !== INK && options.every((o) => distinct(o.hex, INK))) options.push({ hex: INK, source: SOURCE.def })
  // fewer than 4: shades that go with the main colour, shown as suggestions
  for (const hex of harmonies(main.hex)) {
    if (options.length >= 4) break
    if (options.every((o) => distinct(o.hex, hex))) options.push({ hex, source: SOURCE.suggest })
  }
  return { color: main.hex, source: main.source, options: options.slice(0, 6) }
}

/** The logo to use: the best one that reads on white; a white one only if there is no other (then on a plate). */
export function chooseLogo(logos, icons) {
  const usable = logos.filter((l) => l.svg || l.sharp >= 64).sort((a, b) => b.score - a.score || b.sharp - a.sharp)
  const readable = usable.filter((l) => !l.white && !l.partWhite)
  const best = usable[0]
  if (best && !best.white) return { ...best, role: 'logo' }
  // a white logo is the version for dark backgrounds: the site's version for light ones is better when it has one
  const alt = readable.find((l) => l.score >= (best?.score || 0) - 11)
  if (alt) return { ...alt, role: 'logo' }
  if (best) return { ...best, role: 'logo' }
  const icon = icons.filter((i) => (i.svg || i.sharp >= 96) && !i.white && !i.partWhite).sort((a, b) => b.sharp - a.sharp)[0]
  return icon ? { ...icon, role: 'icon' } : null
}
/** Behind a white logo: the chosen colour if white reads on it, else ink. Follows the colour when it changes. */
export const plateFor = (logo, color) => (logo?.white || logo?.partWhite ? (contrast(color, '#FFFFFF') >= 2.6 ? color : INK) : '')

// ------------------------------------------------------------------ the header logo
export const SHAPES = [['circle', 'Cerchio'], ['square', 'Quadrato'], ['wide', 'Largo']]
/** Round marks go in the circle; square-ish and tall ones in the rounded square; long wordmarks in the wide box. */
export function defaultShape(logo) {
  if (!logo) return 'circle'
  if (logo.ratio > 1.6) return 'wide'
  // the circle only for a roundish drawing (its corners empty), where it stays whole and large; a rectangle that fills
  // its corners would shrink in the circle, so it goes in the rounded square
  const round = logo.rmax <= (Math.max(logo.bbox.w, logo.bbox.h) / 2) * 1.2
  if (logo.ratio >= 0.8 && logo.ratio <= 1.25 && round) return 'circle'
  return 'square'
}
/** The background behind the logo: the colour for a white logo, its own background if it has one, else white. */
export function autoBg(logo, color) {
  if (!logo) return color
  if (logo.white || logo.partWhite) return plateFor(logo, color)
  if (logo.bg) return logo.bg
  return '#FFFFFF'
}
/**
 * The header image, exactly as it will be saved: the visible drawing (not the file) centred in the shape with an even
 * margin, at a size sharp on retina screens. zoom (1 = fit), dx/dy (a share of the box) come from the editor.
 */
export function composeLogo(logo, { shape = defaultShape(logo), zoom = 1, dx = 0, dy = 0, bg = '#FFFFFF', scale = 1, clip = false, tight = false } = {}) {
  // tight: nothing behind the logo (a page): almost no margin, the page itself gives the room
  // scale 2 for documents (sharp in print); clip: the shape's own corners baked in (the widget rounds them itself)
  const H = (shape === 'wide' ? 128 : 256) * scale
  const bb = logo.bbox
  let W = H, s
  if (shape === 'wide') {
    const m = H * (tight ? 0.04 : 0.16)
    s = (H - 2 * m) / bb.h
    W = bb.w * s + 2 * m
    if (W > H * 3.5) { W = H * 3.5; s = (W - 2 * m) / bb.w }
    W = Math.max(W, tight ? bb.w * s + 2 * m : H * 1.3)
  } else if (shape === 'square') {
    s = (H * (tight ? 0.94 : 0.78)) / Math.max(bb.w, bb.h)
  } else {
    // the circle: what reaches furthest from the centre stays inside, with the same margin all round
    s = Math.min((H * 0.42) / (logo.rmax || Math.hypot(bb.w, bb.h) / 2), (H * 0.84) / Math.max(bb.w, bb.h))
  }
  s *= zoom
  W = Math.round(W)
  const c = document.createElement('canvas'); c.width = W; c.height = H
  const ctx = c.getContext('2d')
  ctx.imageSmoothingQuality = 'high'
  if (clip) {
    ctx.beginPath()
    if (shape === 'circle') ctx.arc(W / 2, H / 2, H / 2, 0, Math.PI * 2)
    else roundRect(ctx, 0, 0, W, H, H * (shape === 'wide' ? 0.2 : 0.18))
    ctx.clip()
  }
  if (bg) { ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H) }
  const cx = W / 2 + dx * W, cy = H / 2 + dy * H
  ctx.drawImage(logo.img, cx - (bb.x + bb.w / 2) * s, cy - (bb.y + bb.h / 2) * s, logo.w * s, logo.h * s)
  return { url: c.toDataURL('image/png'), shape, ratio: W / H }
}
function roundRect(ctx, x, y, w, h, r) {
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath()
}
/** No logo: the initial of the name on the colour. */
export function composeInitial(name, color) {
  const c = document.createElement('canvas'); c.width = 256; c.height = 256
  const ctx = c.getContext('2d')
  ctx.fillStyle = color; ctx.fillRect(0, 0, 256, 256)
  ctx.fillStyle = onColor(color)
  ctx.font = '700 124px Inter, system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
  ctx.fillText(initialOf(name), 128, 138)
  return { url: c.toDataURL('image/png'), shape: 'circle', ratio: 1 }
}
export const initialOf = (name) => (String(name || '?').trim().match(/[\p{L}\p{N}]/u)?.[0] || '?').toUpperCase()
/** The header avatar for clients.widget, from a composed image (its url is a data URL until saved). */
export const headerAvatar = (img) => ({ kind: 'image', url: img.url, shape: img.shape, fit: 'contain', ratio: Math.round(Math.max(1, img.ratio) * 100) / 100, plate: '', preset: 'person', bg: '#FFFFFF', fg: INK })
/** Saves our copy of the composed header image and returns the header avatar with its address. */
export async function saveHeaderAvatar(clientId, img) {
  const blob = await (await fetch(img.url)).blob()
  const path = `${clientId}/site-logo-${Date.now()}.png`
  const { error } = await supabase.storage.from('wa-avatars').upload(path, blob, { contentType: 'image/png', cacheControl: '31536000', upsert: false })
  if (error) throw new Error(error.message)
  return { ...headerAvatar({ ...img, url: supabase.storage.from('wa-avatars').getPublicUrl(path).data.publicUrl }), ...(img.look ? { look: img.look } : {}) }
}
/** A logo the user uploads in the preview: measured like the ones from the site. */
export async function readUpload(file) {
  if (!/^image\/(png|jpeg|webp|svg\+xml|gif)$/.test(file.type)) throw new Error('Usa un’immagine PNG, JPG, WebP o SVG.')
  if (file.size > 2 * 1024 * 1024) throw new Error('L’immagine supera 2 MB.')
  const data = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => no(new Error('File non leggibile')); r.readAsDataURL(file) })
  return { ...(await analyzeImage({ data, src: file.name, kind: 'upload', source: 'caricato da te', score: 99 })), role: 'logo', id: newId() }
}

// ------------------------------------------------------------------ texts
const FALLBACK = {
  it: (n) => ({ title: `Assistente Virtuale ${n}`, welcome: `Ciao, sono l’assistente AI di ${n}. Come posso aiutarti?`, teaser: 'Ciao! Hai bisogno di aiuto?', disclaimer: `Le informazioni potrebbero non essere del tutto accurate. Per questioni importanti contatta direttamente ${n}.` }),
  en: (n) => ({ title: `${n} Virtual Assistant`, welcome: `Hi, I’m the AI assistant of ${n}. How can I help you?`, teaser: 'Hi! Need any help?', disclaimer: `Answers may not be fully accurate. For important matters please contact ${n} directly.` }),
  de: (n) => ({ title: `Virtueller Assistent ${n}`, welcome: `Hallo, ich bin der KI-Assistent von ${n}. Wie kann ich helfen?`, teaser: 'Hallo! Brauchen Sie Hilfe?', disclaimer: `Die Angaben sind möglicherweise nicht ganz genau. Für Wichtiges wenden Sie sich bitte direkt an ${n}.` }),
  fr: (n) => ({ title: `Assistant virtuel ${n}`, welcome: `Bonjour, je suis l’assistant IA de ${n}. Comment puis-je vous aider ?`, teaser: 'Bonjour ! Besoin d’aide ?', disclaimer: `Les réponses peuvent ne pas être tout à fait exactes. Pour les questions importantes, contactez directement ${n}.` }),
  es: (n) => ({ title: `Asistente virtual ${n}`, welcome: `Hola, soy el asistente de IA de ${n}. ¿En qué puedo ayudarte?`, teaser: '¡Hola! ¿Necesitas ayuda?', disclaimer: `Las respuestas pueden no ser del todo exactas. Para cuestiones importantes contacta directamente con ${n}.` }),
}
/** Texts from the site (written by the model from the page), or plain ones in the site's language. Never invented facts. */
export function textsFor(res, clientName) {
  const t = res?.texts
  const name = (t?.short_name || clientName || res?.name_hint || '').trim() || 'noi'
  if (t?.title && t?.welcome) return { name, lang: t.language || res?.lang || 'it', title: t.title, welcome: t.welcome, teaser: t.teaser || '', suggestions: t.suggestions || [], disclaimer: t.disclaimer || '', from: 'site' }
  const lang = FALLBACK[res?.lang] ? res.lang : 'it'
  return { name, lang, ...FALLBACK[lang](name), suggestions: [], from: 'default' }
}

// ------------------------------------------------------------------ the proposal and what it changes
/** Everything the preview needs, from the function's answer: chosen values plus the alternatives. */
export async function buildProposal(res, clientName) {
  const [logos, icons, images] = await Promise.all([analyzeAll(res?.logos), analyzeAll(res?.icons), analyzeAll(res?.images)])
  let logo = chooseLogo(logos, icons)
  const colors = chooseColors(res?.colors, logo || icons.find((i) => i.colors.length), { logos, icons, images })
  // the site's main logo is white (made for its coloured header) and the brand colour holds white: that is the
  // look of the site itself, the logo on its colour
  const main = logos.filter((l) => l.svg || l.sharp >= 64).sort((a, b) => b.score - a.score)[0]
  if (main && logo && main.data !== logo.data && main.white && !main.mixed && main.score > logo.score && contrast(colors.color, '#FFFFFF') >= 3) logo = { ...main, role: 'logo' }
  const texts = textsFor(res, clientName)
  // the alternatives: the logos close to the best one and the icons, without near-duplicates (the same icon in two sizes)
  const top = Math.max(0, ...logos.map((l) => l.score))
  const same = (a, b) => Math.abs(a.ratio - b.ratio) < 0.08 && !!a.white === !!b.white && (a.colors[0] || '') === (b.colors[0] || '') && (a.bg || '') === (b.bg || '')
  const logoOptions = []
  for (const l of [...logos.filter((x) => x.score >= top - 10).sort((a, b) => b.score - a.score).slice(0, 4), ...icons.slice(0, 2)]) {
    if ((l.svg || l.sharp >= 48) && !logoOptions.some((o) => same(o, l)) && logoOptions.length < 5) logoOptions.push(l)
  }
  if (logo && !logoOptions.some((l) => l.data === logo.data)) logoOptions.unshift(logo)
  return { ok: !!res?.ok, reason: res?.reason || null, url: res?.url || null, logo, logoOptions, color: colors.color, colorSource: colors.source, colorOptions: colors.options, texts }
}

/** The editable state of the preview, as the proposal sets it ("Ripristina proposta" goes back to this). */
export function startState(p) {
  const logo = p.logo ? p.logoOptions.find((l) => l.data === p.logo.data) || p.logoOptions[0] : null
  return {
    color: p.color, colorSource: p.colorSource, launcher: 'auto',
    logoId: logo ? logo.id : null, shape: defaultShape(p.logo), zoom: 1, dx: 0, dy: 0, bg: 'auto',
    title: p.texts.title, welcome: p.texts.welcome, suggestions: [...(p.texts.suggestions || [])],
  }
}
/** The header image for a state: the chosen logo composed, or the initial. */
export function headerImage(st, logos, name) {
  const logo = st.logoId ? logos.find((l) => l.id === st.logoId) : null
  if (!logo) return composeInitial(name, st.color)
  return composeLogo(logo, { shape: st.shape, zoom: st.zoom, dx: st.dx, dy: st.dy, bg: st.bg === 'auto' ? autoBg(logo, st.color) : st.bg === 'color' ? st.color : st.bg })
}
/** The widget values of a state (the header avatar still carries the data URL until it is saved). */
export function widgetFrom(st, p, img) {
  return {
    color: st.color,
    avatar: launcherFor(st.color, st.launcher),
    // the header logo remembers which logo of the kit it shows and how (the report and the portal follow it)
    header_avatar: img ? { ...headerAvatar(img), ...(st.logoId ? { look: { id: st.logoId, shape: st.shape, zoom: st.zoom, dx: st.dx, dy: st.dy, bg: st.bg } } : {}) } : null,
    title: st.title.trim() || p.texts.title,
    welcome: st.welcome.trim() || p.texts.welcome,
    teaser_text: p.texts.teaser || DEFAULT_WIDGET.teaser_text,
    suggestions: st.suggestions.map((x) => x.trim()).filter(Boolean),
    disclaimer: p.texts.disclaimer || DEFAULT_DISCLAIMER,
  }
}

export const FIELDS = [
  ['color', 'Colore'], ['avatar', 'Pallino della chat chiusa'], ['header_avatar', 'Logo nell’intestazione'], ['title', 'Nome dell’assistente'],
  ['welcome', 'Messaggio di benvenuto'], ['teaser_text', 'Messaggio di anteprima'], ['suggestions', 'Domande suggerite'], ['disclaimer', 'Avvertenza'],
]
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
const sugList = (v) => (Array.isArray(v) ? v : String(v || '').split('\n')).map((s) => String(s).trim()).filter(Boolean)
/**
 * Fields still at their starting value, or still as the site gave them last time: those the site may fill. Anything
 * the user changed by hand stays as it is.
 */
export function untouched(widget) {
  const w = widget || {}
  const applied = w.site_style?.applied || {}
  const color = String(w.color || '').toUpperCase()
  const isDefColor = !w.color || color === DEFAULT_COLOR || color === LEGACY_DEFAULT_COLOR
  const out = {}
  out.color = isDefColor || same(w.color, applied.color)
  const plainAvatar = resolveAvatar({ color: w.color })
  const av = w.avatar ? resolveAvatar(w) : null
  out.avatar = !w.avatar || same(av, plainAvatar) || same(w.avatar, applied.avatar) || (av?.kind === 'preset' && av.preset === 'person' && (av.bg || '').toUpperCase() === DEFAULT_COLOR && out.color)
  out.header_avatar = !w.header_avatar || same(w.header_avatar, applied.header_avatar)
  out.title = !w.title || w.title === DEFAULT_WIDGET.title || same(w.title, applied.title)
  out.welcome = !w.welcome || w.welcome === DEFAULT_WIDGET.welcome || same(w.welcome, applied.welcome)
  out.teaser_text = !w.teaser_text || w.teaser_text === DEFAULT_WIDGET.teaser_text || same(w.teaser_text, applied.teaser_text)
  out.suggestions = !sugList(w.suggestions).length || same(sugList(w.suggestions), applied.suggestions)
  out.disclaimer = w.disclaimer === undefined || w.disclaimer === null || w.disclaimer === DEFAULT_DISCLAIMER || same(w.disclaimer, applied.disclaimer)
  return out
}
/** The patch for clients.widget: only the fields chosen, plus what came from the site (for the next time). */
export function patchFor(values, chosen, widget, url) {
  const patch = {}
  for (const [k] of FIELDS) if (chosen[k] && values[k] !== undefined) patch[k] = values[k]
  const prev = widget?.site_style?.applied || {}
  return { ...patch, site_style: { at: new Date().toISOString(), url: url || null, applied: { ...prev, ...patch } } }
}
