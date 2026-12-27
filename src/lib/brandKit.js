import { supabase } from './supabase'
import { INK, SOURCE, analyzeImage, autoBg, buildProposal, composeLogo, contrast, defaultShape, isHex, luminance, newId, plateFor, readSiteStyle } from './siteStyle'

/**
 * The brand kit of an assistant (wa_clients.brand_kit, migration 0039): every logo and colour found on the site or
 * uploaded by hand, kept with the assistant so the chat, the report (PDF and emails) and the client portal offer the
 * same choices without reading the site again.
 *
 *   { v: 1, at, url,                                at: when the site was read (url: which address)
 *     site:   { at, url, ok, reason },              the last reading of the site, also when it failed
 *     colors: [{ hex, source }],                      the site's colours, the suggestions, the ones chosen by hand
 *     logos:  [{ id, url, source, kind, score }],     kind: logo | icon | upload; url: our PNG copy (wa-avatars)
 *     portal: { logo_url, color, look } }             the portal's look while it follows the assistant
 *
 * A "look" is how one place shows a logo: { id (kit logo), shape, zoom, dx, dy, bg ('auto' | 'color' | 'none' | #hex) }.
 * Each place keeps its own image, composed from the kit logo (composeLogo) and saved as a PNG:
 *   chat:   clients.widget.header_avatar (with .look)
 *   report: clients.report_brand: color, the client's logo in logos[] (with .look), follow
 *   portal: wa_portals.settings: color, logo_url, look, follow; while it follows, brand_kit.portal is used
 * follow = true: the report / portal take the assistant's colour and logo whenever those change (on save); a change by
 * hand turns it off and the place stays as it is. Places saved before 0039 have no follow and never change by themselves.
 */

export const KIT_MAX_LOGOS = 10
export const KIT_MAX_COLORS = 10
export const TARGET_LABEL = { chat: 'chat', report: 'report', portal: 'portale' }

/** The kit as stored, always with its lists (null when the column does not exist yet: migration 0039). */
export function kitOf(client) {
  if (!client || client.brand_kit === undefined) return null
  const k = client.brand_kit && typeof client.brand_kit === 'object' ? client.brand_kit : {}
  return { v: 1, ...k, colors: Array.isArray(k.colors) ? k.colors : [], logos: Array.isArray(k.logos) ? k.logos : [] }
}

// ------------------------------------------------------------------ colours on paper and on screen
/** The colour as the documents draw it: a very light one is darkened just enough to show on white (bars, lines). */
export function fillOnWhite(hex) {
  if (!isHex(hex)) return hex
  let c = hex
  for (let i = 0; i < 12 && contrast(c, '#FFFFFF') < 1.5; i++) c = mix(c, INK, 0.12)
  return c
}
/** Text in the colour: the colour when it reads on white, else ink (titles, links, the name on the cover). */
export const textOnWhite = (hex) => (isHex(hex) && luminance(hex) <= 0.35 ? hex : INK)
function mix(a, b, t) {
  const p = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
  const [x, y] = [p(a), p(b)]
  return `#${x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('').toUpperCase()}`
}

// ------------------------------------------------------------------ backgrounds and composition per place
/** Documents (report, emails): nothing behind a normal logo, the plate behind a white one. */
export function docBg(logo, color) {
  if (!logo) return ''
  if (logo.white || logo.partWhite) return plateFor(logo, color)
  return logo.bg || ''
}
/** The automatic background of a place: chat and portal sit the logo on white (both themes), the report on nothing. */
export const autoBgFor = (target) => (target === 'report' ? docBg : autoBg)
export function lookBg(look, logo, color, target) {
  const b = look?.bg || 'auto'
  if (b === 'auto') return autoBgFor(target)(logo, color)
  if (b === 'color') return color
  if (b === 'none') return ''
  return b
}
/** The image of a place, exactly as it will be saved. */
export function composeFor(target, logo, look, color) {
  const bg = lookBg(look, logo, color, target)
  return composeLogo(logo, {
    tight: target !== 'chat' && !bg,
    shape: look?.shape || shapeFor(target, logo), zoom: look?.zoom ?? 1, dx: look?.dx || 0, dy: look?.dy || 0,
    bg, scale: target === 'chat' ? 1 : 2, clip: target !== 'chat',
  })
}
/**
 * The shape on paper and in the portal: the wide box for a wordmark, the rounded square for the rest. The circle is for
 * the chat's round avatar: on a page, with nothing behind, it would only make the logo smaller.
 */
export const docShape = (logo) => (logo && logo.ratio > 1.25 ? 'wide' : 'square')
export const shapeFor = (target, logo) => (target === 'chat' ? defaultShape(logo) : docShape(logo))
export const freshLook = (logo, target = 'report') => (logo ? { id: logo.id, shape: shapeFor(target, logo), zoom: 1, dx: 0, dy: 0, bg: 'auto' } : null)

// ------------------------------------------------------------------ which logo for documents
const usableDoc = (l) => (l.svg || l.sharp >= 120) && !l.mixed
/**
 * The logo for the report and the portal: the wide, complete one (the name, not only the mark), sharp in print; a
 * version that reads on white before a white one.
 */
export function bestDocLogo(logos) {
  const list = (logos || []).filter((l) => l.kind !== 'upload' && usableDoc(l))
  const rank = (l) => (l.ratio >= 1.6 ? 40 : l.ratio >= 1.25 ? 15 : 0) + (l.white || l.partWhite ? 0 : 12) + (l.kind === 'logo' ? 8 : 0) + Math.min(20, l.score || 0) + (l.svg ? 6 : Math.min(6, (l.sharp || 0) / 200))
  return list.sort((a, b) => rank(b) - rank(a))[0] || null
}
/**
 * What the report and the portal show while they follow the assistant: its colour, and the document version of its
 * logo: the same logo, in the shape that suits a page (wide for a wordmark); an icon gives way to the site's full logo.
 */
export function followerOf(logos, widget) {
  const color = isHex(widget?.color) ? widget.color.toUpperCase() : INK
  const hv = widget?.header_avatar
  const mine = (hv?.look?.id && logos.find((l) => l.id === hv.look.id)) || (hv?.kind === 'image' && hv.url ? logos.find((l) => l.url === hv.url) : null)
  // the site's main logo (or one uploaded by hand) stays: another logo of the site may be a partner's or a sister
  // brand's. Only an icon (the mark without the name) or a logo that reads on no background gives way to the best one.
  let logo = mine
  if (!mine || mine.kind === 'icon' || mine.mixed) logo = bestDocLogo(logos) || mine
  return { color, logo: logo || null, look: freshLook(logo) }
}

// ------------------------------------------------------------------ the report's brand
/** report_brand with this colour and client logo (the first logo with role "client"); manager and partners stay. */
export function reportWith(rb, { color, url, look, follow }) {
  const logos = [...(Array.isArray(rb?.logos) ? rb.logos : rb?.logo_url ? [{ url: rb.logo_url, role: 'client', cover: true, footer: true }] : [])]
  const i = logos.findIndex((l) => l.role === 'client')
  if (!url) { if (i >= 0) logos.splice(i, 1) }
  else {
    const entry = { ...(i >= 0 ? logos[i] : { role: 'client', cover: true, footer: true }), url, look: look || null }
    if (i >= 0) logos[i] = entry; else logos.unshift(entry)
  }
  const out = { ...(rb || {}), color: isHex(color) ? color : '', logos: logos.slice(0, 4), follow: !!follow }
  delete out.logo_url
  return out
}
/** The report's current look: colour, client logo and how it was composed. */
export function reportLook(rb) {
  const logos = Array.isArray(rb?.logos) ? rb.logos : rb?.logo_url ? [{ url: rb.logo_url, role: 'client' }] : []
  const l = logos.find((x) => x.role === 'client') || null
  return { color: isHex(rb?.color) ? rb.color : '', url: l?.url || '', look: l?.look || null, follow: rb?.follow === true }
}

// ------------------------------------------------------------------ loading and saving the kit
const toData = (url) => (String(url).startsWith('data:') ? Promise.resolve(url) : fetch(url, { mode: 'cors' })
  .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.blob() })
  .then((b) => new Promise((ok, no) => { const fr = new FileReader(); fr.onload = () => ok(fr.result); fr.onerror = no; fr.readAsDataURL(b) })))

/** The kit's logos, measured like the site's (a logo that no longer loads is left out). `extra`: other images to offer. */
export async function loadKitLogos(kit, extra = []) {
  const entries = [...(kit?.logos || []), ...extra.filter((e) => e.url && !(kit?.logos || []).some((k) => k.url === e.url))]
  const out = await Promise.all(entries.map(async (e) => {
    try {
      const data = await toData(e.url)
      const l = await analyzeImage({ data, src: e.src || e.url, kind: e.kind || 'logo', source: e.source || 'logo attuale', score: e.score ?? 0 })
      return { ...l, id: e.id || newId(), url: e.url, kind: e.kind || 'logo', found: isFoundLogo(e) }
    } catch { return null }
  }))
  return out.filter(Boolean)
}

/**
 * A measured logo as a kit entry (its url is the data URL until it is saved). src: the address on the site, and sig: a
 * short description of the drawing, so that reading the site again does not add the same logo twice.
 */
export const kitEntry = (l) => ({
  id: l.id || newId(), url: l.url || l.data, source: l.source || 'sito', kind: l.kind === 'icon' || l.kind === 'upload' ? l.kind : 'logo', score: Math.round((l.score || 0) * 10) / 10,
  ...(l.src && /^https?:/.test(l.src) && !String(l.src).includes('/wa-avatars/') ? { src: l.src } : l.entrySrc ? { src: l.entrySrc } : {}),
  ...(l.sig || l.ratio ? { sig: l.sig || sigOf(l) } : {}),
})
const sigOf = (l) => `${(l.ratio || 0).toFixed(2)}|${l.white ? 1 : 0}|${(l.colors || [])[0] || ''}|${l.bg || ''}`
const sameLogo = (a, b) => a.id === b.id || a.url === b.url || (a.src && a.src === b.src) || (a.sig && a.sig === b.sig && a.kind === b.kind)

// ------------------------------------------------------------------ what came from the site
const NOT_FOUND_LOGO = ['logo attuale', 'caricato da te']
const NOT_FOUND_COLOR = [SOURCE.mine, SOURCE.def, 'colore attuale', 'colore dell’assistente']
/** A logo or a colour found on the site (shown as "Trovati sul sito"), as opposed to the current ones and the uploads. */
export const isFoundLogo = (l) => !!l && l.kind !== 'upload' && !NOT_FOUND_LOGO.includes(l.source)
export const isFoundColor = (c) => !!c && !NOT_FOUND_COLOR.includes(c.source)
/** The site has been read for this kit (at creation, in the background or with "Aggiorna dal sito"). */
export const siteRead = (kit) => !!(kit && (kit.at || kit.site?.at))

/**
 * Adds logos (and colours) to a kit, without doubles and within its limits. When a list is full the oldest logos and
 * colours found on the site go first; uploads, colours chosen by hand and those in `keep` (ids, urls, hex: the ones in
 * use in the chat, the report or the portal) always stay.
 */
export function addToKit(kit, { logos = [], colors = [] } = {}, keep = []) {
  const k = { v: 1, ...(kit || {}), colors: [...(kit?.colors || [])], logos: [...(kit?.logos || [])] }
  for (const l of logos) {
    const e = kitEntry(l)
    if (!k.logos.some((x) => sameLogo(x, e))) k.logos.push(e)
  }
  for (const c of colors) {
    if (!isHex(c?.hex)) continue
    const hex = c.hex.toUpperCase()
    if (!k.colors.some((x) => String(x.hex).toUpperCase() === hex)) k.colors.push({ hex, source: c.source || SOURCE.mine })
  }
  const kept = new Set(keep.filter(Boolean).map((x) => String(x).toUpperCase()))
  const fixed = (x) => kept.has(String(x.id || '').toUpperCase()) || kept.has(String(x.url || x.hex || '').toUpperCase())
  k.logos = prune(k.logos, KIT_MAX_LOGOS, (l) => l.kind === 'upload' || fixed(l))
  k.colors = prune(k.colors, KIT_MAX_COLORS, (c) => !isFoundColor(c) || fixed(c))
  return k
}
/** At most n items: the ones that must stay, then the most recent others; the order is kept. */
function prune(list, n, stays) {
  if (list.length <= n) return list
  const must = list.filter(stays)
  const rest = list.filter((x) => !stays(x))
  const room = Math.max(0, n - must.length)
  const keepRest = new Set(rest.slice(rest.length - room))
  return list.filter((x) => stays(x) || keepRest.has(x))
}

/** Two copies of the kit (this page's and the saved one): the union, this page's order first. */
export function mergeKits(mine, saved, keep = []) {
  if (!saved) return mine
  if (!mine) return saved
  // the latest reading of the site wins, whichever copy has it
  const newer = (saved.site?.at || '') > (mine.site?.at || '') ? saved : mine
  const read = (saved.at || '') > (mine.at || '') ? saved : mine
  return addToKit({ ...saved, ...mine, site: newer.site, at: read.at, url: read.url, logos: mine.logos || [], colors: mine.colors || [] }, { logos: saved.logos || [], colors: saved.colors || [] }, keep)
}

const loadImg = (src) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('immagine non leggibile')); i.src = src })
/** Any image as a PNG of at most `max` px on its long side (the bucket takes PNG, JPG and WebP; the PDF PNG and JPG). */
async function pngBlob(dataUrl, max = 1200) {
  if (/^data:image\/png/.test(dataUrl)) {
    const b = await (await fetch(dataUrl)).blob()
    if (b.size <= 1_800_000) return b
  }
  const img = await loadImg(dataUrl)
  let w = img.naturalWidth || 600, h = img.naturalHeight || 300
  const k = Math.min(1, max / Math.max(w, h)) || 1
  if (/^data:image\/svg/.test(dataUrl)) { const s = max / Math.max(w, h); w *= s; h *= s } else { w *= k; h *= k }
  const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h))
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height)
  return await new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('immagine non salvabile'))), 'image/png'))
}
/** Saves a data URL in wa-avatars and returns its public address; any other address comes back as it is. */
export async function saveImage(clientId, url, tag) {
  if (!String(url || '').startsWith('data:')) return url
  const blob = await pngBlob(url)
  const path = `${clientId}/${tag}-${Date.now()}-${newId()}.png`
  const { error } = await supabase.storage.from('wa-avatars').upload(path, blob, { contentType: 'image/png', cacheControl: '31536000', upsert: false })
  if (error) throw new Error(error.message)
  return supabase.storage.from('wa-avatars').getPublicUrl(path).data.publicUrl
}
/** The kit with every logo saved (data URLs become our copies). */
export async function saveKit(clientId, kit) {
  if (!kit) return kit
  const logos = await Promise.all((kit.logos || []).map(async (l) => ({ ...l, url: await saveImage(clientId, l.url, 'kit') })))
  const portal = kit.portal ? { ...kit.portal, logo_url: await saveImage(clientId, kit.portal.logo_url, 'portal-logo') } : kit.portal
  return { ...kit, logos, ...(portal !== undefined ? { portal } : {}) }
}
/** report_brand with its client logo saved. */
export async function saveReportBrand(clientId, rb) {
  if (!rb?.logos) return rb
  return { ...rb, logos: await Promise.all(rb.logos.map(async (l) => ({ ...l, url: await saveImage(clientId, l.url, 'report-logo') }))) }
}
/** Writes the kit; false when the column is missing (migration 0039 not run yet), so the rest still saves. */
export async function writeKit(clientId, kit) {
  if (!kit) return true
  const { error } = await supabase.from('wa_clients').update({ brand_kit: kit }).eq('id', clientId)
  if (error) { console.warn('brand_kit', error.message); return false }
  return true
}

/**
 * The report's and the portal's images while they follow the assistant, composed from the kit (data URLs: saved by
 * whoever stores them). Without any logo the place shows no logo, only the colour.
 */
export function followerImages(logos, widget) {
  const f = followerOf(logos, widget)
  const img = (target) => (f.logo ? composeFor(target, f.logo, f.look, f.color).url : '')
  return { report: { color: f.color, url: img('report'), look: f.look }, portal: { color: f.color, logo_url: img('portal'), look: f.look } }
}

// ------------------------------------------------------------------ suggestions from the site
/** What is in use now, so that a new reading of the site never pushes it out of the kit: logo ids and urls, colours. */
export function inUse({ widget, report_brand, portal } = {}, kit) {
  const r = reportLook(report_brand)
  return [
    widget?.color, widget?.header_avatar?.look?.id, widget?.header_avatar?.url,
    r.color, r.look?.id, r.url,
    portal?.color, portal?.look?.id, portal?.logo_url,
    kit?.portal?.color, kit?.portal?.look?.id,
  ].filter(Boolean)
}

/** Reads the site for logos and colours only (no texts): { ok, reason, url, logos, colors }. */
export async function readSiteSuggestions(clientId, url) {
  const res = await readSiteStyle(clientId, url, { texts: false })
  if (!res?.ok) return { ok: false, reason: res?.reason || 'Il sito non si legge.', url: res?.url || url, logos: [], colors: [] }
  const p = await buildProposal(res, '')
  return { ok: true, url: p.url || url, logos: p.logoOptions, colors: p.colorOptions.filter((c) => c.source !== SOURCE.def) }
}

/**
 * The kit with what a reading of the site found: new logos and colours are added (saved in wa-avatars), nothing in use
 * or uploaded by hand is removed, and the reading is noted in `site` (also when it failed, so the automatic reading
 * happens once).
 */
export async function kitWithSite(clientId, kit, found, keep = []) {
  const at = new Date().toISOString()
  let k = { ...(await withSigs(kit || { v: 1, colors: [], logos: [] })), site: { at, url: found.url || null, ok: !!found.ok, ...(found.ok ? {} : { reason: found.reason || null }) } }
  if (found.ok) k = addToKit({ ...k, at, url: found.url || k.url || null }, { logos: found.logos, colors: found.colors }, keep)
  return await saveKit(clientId, k)
}

/** The kit with a sig on every logo (kits saved before sigs existed), so a new reading recognises the logos it has. */
export async function withSigs(kit) {
  if (!kit?.logos?.some((l) => !l.sig)) return kit
  const loaded = await loadKitLogos({ logos: kit.logos.filter((l) => !l.sig) })
  return { ...kit, logos: kit.logos.map((l) => { const m = !l.sig && loaded.find((x) => x.id === l.id); return m ? { ...l, sig: sigOf(m) } : l }) }
}

const running = new Map()
/**
 * The first time a page with logos and colours opens for an assistant that has a site but no suggestions yet, the site
 * is read in the background (once: the result, or the failure, is noted in the kit). Resolves to the saved kit, or null
 * when there is nothing to do. Two pages open at once share the same reading.
 */
export function autoSuggest(client, kit, keep = []) {
  if (!client?.id || !kit || siteRead(kit) || !(client.domain || kit.url)) return Promise.resolve(null)
  if (running.has(client.id)) return running.get(client.id)
  const job = (async () => {
    const found = await readSiteSuggestions(client.id, kit.url || client.domain)
    // the saved kit, not this page's copy: another page may have added logos meanwhile
    const { data, error } = await supabase.from('wa_clients').select('brand_kit').eq('id', client.id).maybeSingle()
    if (error) return null
    const saved = kitOf(data) || kit
    if (siteRead(saved)) return saved
    const k = await kitWithSite(client.id, saved, found, keep)
    return (await writeKit(client.id, k)) ? k : null
  })().catch((e) => { console.warn('site suggestions', e); return null }).finally(() => setTimeout(() => running.delete(client.id), 1000))
  running.set(client.id, job)
  return job
}
