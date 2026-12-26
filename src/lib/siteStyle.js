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
const hueGap = (a, b) => { const d = Math.abs(hsl(a).h - hsl(b).h) % 360; return Math.min(d, 360 - d) }
/** White, black and greys (and near-white tints): not a brand colour when a real one exists. */
export const isNeutral = (hex) => { const { s, l } = hsl(hex); return s < 0.16 || l > 0.94 || l < 0.07 }
const dist = (a, b) => { const [x, y] = [hexRgb(a), hexRgb(b)]; return Math.abs(x[0] - y[0]) + Math.abs(x[1] - y[1]) + Math.abs(x[2] - y[2]) }
const INK = '#1D1D1F'

/**
 * The chat closed: a colour dark enough for a white figure → coloured background, white figure; a lighter one →
 * white background, figure in the colour; a very pale one (it would vanish on white) → coloured background, ink figure.
 */
export function launcherFor(color) {
  // dark = white reads on it as text does (4.5:1); a mid colour like CACIP's light blue is "light": white with the figure in it
  if (contrast(color, '#FFFFFF') >= 4.5) return { kind: 'preset', preset: 'person', bg: color, fg: '#FFFFFF', url: '' }
  if (contrast(color, '#FFFFFF') >= 1.6) return { kind: 'preset', preset: 'person', bg: '#FFFFFF', fg: color, url: '' }
  return { kind: 'preset', preset: 'person', bg: color, fg: INK, url: '' }
}

// ------------------------------------------------------------------ the request
export async function readSiteStyle(clientId, url) {
  try {
    const r = await Promise.race([
      callFunction('site-style', { client_id: clientId, url }),
      new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 30_000)),
    ])
    return r && typeof r === 'object' ? r : { ok: false }
  } catch (e) { return { ok: false, reason: e.message === 'timeout' ? 'Il sito non ha risposto in tempo.' : null } }
}

// ------------------------------------------------------------------ images
function loadImage(src) {
  return new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('immagine non leggibile')); i.src = src })
}
/** Size, visible area, lightness and real colours of an image (data URL, so the canvas is never tainted). */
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
  let minX = cw, minY = ch, maxX = -1, maxY = -1, vis = 0, light = 0
  const buckets = new Map()
  let colored = 0
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const i = (y * cw + x) * 4, a = px[i + 3]
      if (a < 40) continue
      const r = px[i], g = px[i + 1], b = px[i + 2]
      if (bg && Math.abs(r - bg[0]) + Math.abs(g - bg[1]) + Math.abs(b - bg[2]) < 48) continue
      vis++
      if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y
      const L = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
      if (L > 0.82) light++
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
  if (!vis) throw new Error('immagine vuota')
  const colors = [...buckets.values()].sort((p, q) => q[3] - p[3]).filter((e) => e[3] >= colored * 0.08).slice(0, 4)
    .map((e) => rgbHex(e[0] / e[3], e[1] / e[3], e[2] / e[3]))
  const bbox = { x: minX / k, y: minY / k, w: (maxX - minX + 1) / k, h: (maxY - minY + 1) / k }
  const lightShare = light / vis
  return {
    ...item, img, w, h, svg, bbox, bg: bgHex, colors,
    ratio: Math.max(0.2, bbox.w / bbox.h),
    sharp: svg ? 2000 : Math.max(w, h),
    // a white (or very light) drawing on a transparent background disappears on the chat's white
    white: !bgHex && lightShare > 0.7,
    lightBg: !!bgHex && luminance(bgHex) > 0.85,
  }
}

export async function analyzeAll(list) {
  const out = await Promise.all((list || []).map((it) => analyzeImage(it).catch(() => null)))
  return out.filter(Boolean)
}

// ------------------------------------------------------------------ choosing
/** Brand colour: main buttons (and the theme's own "primary"), then the navigation bar, then the logo. */
export function chooseColors(colors, logo) {
  const tiers = [
    { source: 'pulsanti del sito', list: [...(colors?.button || []), ...(colors?.theme || []).map((c) => ({ ...c, score: c.score * 0.8 }))] },
    { source: 'barra di navigazione', list: colors?.nav || [] },
    // the logo: its own background when it is a real colour (a logo on a coloured box), then its colours
    { source: 'logo', list: [...(logo?.bg && !isNeutral(logo.bg) ? [logo.bg] : []), ...(logo?.colors || [])].map((hex, i) => ({ hex, score: 5 - i })) },
  ]
  const merged = tiers.map((t) => {
    const m = new Map()
    for (const c of t.list) { const k = [...m.keys()].find((x) => dist(x, c.hex) < 24) || c.hex; m.set(k, (m.get(k) || 0) + c.score) }
    return { source: t.source, list: [...m.entries()].sort((a, b) => b[1] - a[1]).map(([hex, score]) => ({ hex, score })) }
  })
  const options = []
  for (const t of merged) for (const { hex } of t.list) if (!isNeutral(hex) && !options.some((o) => dist(o.hex, hex) < 40)) options.push({ hex, source: t.source })
  // the main colour needs some evidence: one stray rule of the menu does not beat the logo
  const strong = merged.flatMap((t) => t.list.filter((c) => !isNeutral(c.hex) && (t.source === 'logo' || c.score >= 3)).map((c) => ({ hex: c.hex, source: t.source })))
  let main = strong[0] || options[0]
  // the buttons or the bar in a much darker shade of a colour of the logo (CACIP: dark blue buttons, light blue logo):
  // the logo's own colour is the livelier, more recognisable one. A different hue keeps the usual order.
  if (main && main.source !== 'logo') {
    const lighter = merged[2].list.map((c) => c.hex).find((hex) => !isNeutral(hex) && hueGap(hex, main.hex) <= 20 && hsl(hex).l - hsl(main.hex).l >= 0.18)
    if (lighter) main = { hex: lighter, source: 'logo' } // the darker one stays among the options
  }
  if (main) {
    const i = options.findIndex((o) => dist(o.hex, main.hex) < 40)
    if (i >= 0) options.splice(i, 1)
    options.unshift(main) // the chosen colour itself first, so its swatch is the selected one
  }
  if (!main) {
    // no real colour anywhere: a dark neutral of the buttons or the bar (a black site stays black), else our ink
    const dark = merged.slice(0, 2).flatMap((t) => t.list.map((c) => ({ hex: c.hex, source: t.source }))).find((c) => luminance(c.hex) < 0.2)
    main = dark || { hex: INK, source: 'predefinito' }
    options.unshift(main)
  }
  if (!options.some((o) => o.hex === INK)) options.push({ hex: INK, source: 'predefinito' })
  return { color: main.hex, source: main.source, options: options.slice(0, 7) }
}

/** The logo to use: the best one that reads on white; a white one only if there is no other (then on a plate). */
export function chooseLogo(logos, icons) {
  const usable = logos.filter((l) => l.svg || l.sharp >= 64).sort((a, b) => b.score - a.score || b.sharp - a.sharp)
  const readable = usable.filter((l) => !l.white)
  const best = usable[0]
  if (best && !best.white) return { ...best, role: 'logo' }
  const alt = readable.find((l) => l.score >= (best?.score || 0) - 6)
  if (alt) return { ...alt, role: 'logo' }
  if (best) return { ...best, role: 'logo' }
  const icon = icons.filter((i) => (i.svg || i.sharp >= 96) && !i.white).sort((a, b) => b.sharp - a.sharp)[0]
  return icon ? { ...icon, role: 'icon' } : null
}
/** Behind a white logo: the brand colour if white reads on it, else ink. */
export const plateFor = (logo, color) => (logo?.white ? (contrast(color, '#FFFFFF') >= 2.6 ? color : INK) : '')

// ------------------------------------------------------------------ composing and saving
/** The logo trimmed to what is drawn, at a size sharp on retina screens, as a PNG. */
async function logoBlob(logo) {
  const pad = 0.04
  const sx = Math.max(0, logo.bbox.x - logo.bbox.w * pad), sy = Math.max(0, logo.bbox.y - logo.bbox.h * pad)
  const sw = Math.min(logo.w - sx, logo.bbox.w * (1 + pad * 2)), sh = Math.min(logo.h - sy, logo.bbox.h * (1 + pad * 2))
  const ratio = Math.min(4, Math.max(0.25, sw / sh))
  const H = ratio > 1.25 ? 128 : 256
  const W = Math.round(Math.min(512, H * ratio))
  const c = document.createElement('canvas'); c.width = W; c.height = Math.round(W / ratio)
  const ctx = c.getContext('2d')
  ctx.imageSmoothingQuality = 'high'
  if (logo.bg) { ctx.fillStyle = logo.bg; ctx.fillRect(0, 0, c.width, c.height) }
  ctx.drawImage(logo.img, sx, sy, sw, sh, 0, 0, c.width, c.height)
  return { blob: await new Promise((ok) => c.toBlob(ok, 'image/png')), ratio }
}
/** No logo and no icon: the initial of the name on the brand colour. */
async function initialBlob(name, color) {
  const c = document.createElement('canvas'); c.width = 256; c.height = 256
  const ctx = c.getContext('2d')
  ctx.fillStyle = color; ctx.fillRect(0, 0, 256, 256)
  ctx.fillStyle = contrast(color, '#FFFFFF') >= contrast(color, INK) ? '#FFFFFF' : INK
  ctx.font = '700 124px Inter, system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
  ctx.fillText((String(name || '?').trim().match(/[\p{L}\p{N}]/u)?.[0] || '?').toUpperCase(), 128, 138)
  return await new Promise((ok) => c.toBlob(ok, 'image/png'))
}
async function upload(clientId, blob, slot) {
  const path = `${clientId}/${slot}-${Date.now()}.png`
  const { error } = await supabase.storage.from('wa-avatars').upload(path, blob, { contentType: 'image/png', cacheControl: '31536000', upsert: false })
  if (error) throw new Error(error.message)
  return supabase.storage.from('wa-avatars').getPublicUrl(path).data.publicUrl
}
/** Saves our copy of the chosen logo (or the initial) and returns the header avatar for clients.widget. */
export async function saveHeaderAvatar(clientId, logo, color, name) {
  if (logo) {
    const { blob, ratio } = await logoBlob(logo)
    const url = await upload(clientId, blob, 'site-logo')
    return { kind: 'image', url, fit: 'contain', ratio: Math.round(ratio * 100) / 100, plate: plateFor(logo, color) || (logo.bg && !logo.lightBg ? logo.bg : ''), preset: 'person', bg: '#FFFFFF', fg: INK }
  }
  const url = await upload(clientId, await initialBlob(name, color), 'site-initial')
  return { kind: 'image', url, preset: 'person', bg: color, fg: '#FFFFFF' }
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
  const [logos, icons] = await Promise.all([analyzeAll(res?.logos), analyzeAll(res?.icons)])
  const logo = chooseLogo(logos, icons)
  const colors = chooseColors(res?.colors, logo || icons.find((i) => i.colors.length))
  const texts = textsFor(res, clientName)
  // the alternatives: the logos close to the best one and the icons, without near-duplicates (the same icon in two sizes)
  const top = Math.max(0, ...logos.map((l) => l.score))
  const seen = new Set()
  const logoOptions = [...logos.filter((l) => l.score >= top - 5).sort((a, b) => b.score - a.score).slice(0, 3), ...icons.slice(0, 3)]
    .filter((l) => l.svg || l.sharp >= 48)
    .filter((l) => { const k = `${l.ratio.toFixed(1)}|${l.colors[0] || ''}|${l.white}`; return seen.has(k) ? false : (seen.add(k), true) })
    .slice(0, 5)
  if (logo && !logoOptions.some((l) => l.data === logo.data)) logoOptions.unshift(logo)
  return { ok: !!res?.ok, reason: res?.reason || null, url: res?.url || null, logo, logoOptions, color: colors.color, colorSource: colors.source, colorOptions: colors.options, texts }
}

/** The widget values the proposal gives (the header avatar is a placeholder until saved: the analysed image). */
export function widgetFrom(p, headerAvatar) {
  return {
    color: p.color,
    avatar: launcherFor(p.color),
    header_avatar: headerAvatar,
    title: p.texts.title,
    welcome: p.texts.welcome,
    teaser_text: p.texts.teaser || DEFAULT_WIDGET.teaser_text,
    suggestions: p.texts.suggestions,
    disclaimer: p.texts.disclaimer || DEFAULT_DISCLAIMER,
  }
}
/** A preview of the header avatar before our copy is saved (the data URL of the analysed logo). */
export const draftHeader = (p) => (p.logo
  ? { kind: 'image', url: p.logo.data, fit: 'contain', ratio: Math.min(4, Math.max(1, p.logo.ratio)), plate: plateFor(p.logo, p.color) || (p.logo.bg && !p.logo.lightBg ? p.logo.bg : ''), preset: 'person', bg: '#FFFFFF', fg: INK }
  : null)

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
