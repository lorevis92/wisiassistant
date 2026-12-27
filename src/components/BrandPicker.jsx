import { useEffect, useMemo, useRef, useState } from 'react'
import { INK, SHAPES, SOURCE, contrast, defaultShape, initialOf, isHex, onColor, readUpload } from '../lib/siteStyle'
import { autoBgFor, autoSuggest, composeFor, followerOf, isFoundColor, loadKitLogos, shapeFor, siteRead } from '../lib/brandKit'

/**
 * Logo and colour of one place (chat, report, portal), the same component everywhere: the colours found on the site
 * with their source, "Scegli il tuo colore", the logos found (and the ones uploaded by hand, here or in another
 * place), "Carica" for another logo, and for the chosen logo zoom, position (drag or arrow keys), shape and background.
 *
 *  st:  { color, colorSource, logoId (null = no logo), shape, zoom, dx, dy, bg }
 *  set(patch, fields): fields are the chat settings a change touches (the "Cosa cambiare" ticks of SiteStyle)
 *  img: the image of the chosen logo as it will be saved (composeFor), or null
 */
export default function BrandPicker({ target = 'chat', colors, logos, setLogos, st, set, img, name, title, between = null }) {
  return (
    <>
      <ColorPicker target={target} colors={colors} st={st} set={set} />
      {between}
      <LogoPicker target={target} st={st} set={set} logos={logos} setLogos={setLogos} img={img} name={name} title={title} />
    </>
  )
}

/**
 * The choices in two groups when both exist: the current ones (and those added by hand) first, then "Trovati sul sito".
 * Items carry `found` (loadKitLogos, colorChoices); without a mix there is one group and no heading.
 */
function groupsOf(list) {
  const found = list.filter((x) => x.found), mine = list.filter((x) => !x.found)
  return found.length && mine.length ? [mine, found] : [list, []]
}
const FoundHead = () => <span className="bp-found-h small secondary">Trovati sul sito</span>

/**
 * The first time a page with logos and colours opens for an assistant with a site and no suggestions yet: the site is
 * read in the background (autoSuggest) and onKit gets the kit with what was found. The page stays usable meanwhile;
 * nothing in use changes. Returns true while it reads.
 */
export function useSiteSuggestions(client, kit, onKit, keep = []) {
  const [reading, setReading] = useState(false)
  const want = !!kit && !siteRead(kit) && !!(client?.domain || kit?.url)
  useEffect(() => {
    if (!want) return
    let alive = true
    setReading(true)
    autoSuggest(client, kit, keep).then((k) => { if (!alive) return; setReading(false); if (k) onKit(k) })
    return () => { alive = false }
  }, [client?.id, want]) // eslint-disable-line react-hooks/exhaustive-deps
  return reading
}

const CHAT_FIELDS = { color: ['color', 'avatar', 'header_avatar'], logo: ['header_avatar'] }
const fieldsFor = (target, what) => (target === 'chat' ? CHAT_FIELDS[what] : [])

export function ColorPicker({ target = 'chat', colors, st: st0, set }) {
  const st = st0.colorSource ? st0 : { ...st0, colorSource: colors.find((o) => o.hex === st0.color)?.source || '' }
  const [hex, setHex] = useState(st.color)
  useEffect(() => setHex(st.color), [st.color])
  const mine = !colors.some((o) => o.hex === st.color)
  const pick = (c, source) => set({ color: c, colorSource: source }, fieldsFor(target, 'color'))
  const id = `bp-color-${target}`
  const [first, found] = groupsOf(colors)
  const swatch = (o) => (
          <button key={o.hex} type="button" role="radio" aria-checked={st.color === o.hex} className={`ss-swatch${st.color === o.hex ? ' on' : ''}${o.source === SOURCE.suggest ? ' suggest' : ''}`} onClick={() => pick(o.hex, o.source)} title={`${o.hex} · ${o.source}`}>
            <span style={{ background: o.hex }} aria-hidden="true" /><span className="sr-only">{o.hex}, {o.source === SOURCE.suggest ? 'suggerimento' : `da ${o.source}`}</span>
          </button>
  )
  return (
    <section aria-labelledby={id}>
      <h3 className="ss-h" id={id}>Colore</h3>
      <div className="ss-swatches" role="radiogroup" aria-labelledby={id}>
        {first.map(swatch)}
        {found.length > 0 && <><FoundHead />{found.map(swatch)}</>}
      </div>
      <p className="small secondary ss-note">{st.colorSource === SOURCE.suggest ? 'Suggerimento: un colore che si accorda con quelli del sito.' : st.colorSource ? `Preso da: ${st.colorSource}.` : ''} <span className="mono">{st.color}</span></p>
      <div className="ss-own">
        <span className="small">Scegli il tuo colore</span>
        <input type="color" className="ss-color-input" value={(isHex(st.color) ? st.color : '#000000').toLowerCase()} aria-label="Scegli il tuo colore" onChange={(e) => pick(e.target.value.toUpperCase(), SOURCE.mine)} />
        <input className="input ss-hex mono" value={hex} aria-label="Codice esadecimale del colore" maxLength={7} spellCheck={false}
          onChange={(e) => { const v = e.target.value.trim(); setHex(v); const h = v.startsWith('#') ? v : `#${v}`; if (isHex(h)) pick(h.toUpperCase(), SOURCE.mine) }} />
        {mine && <span className="small secondary">scelto da te</span>}
      </div>
    </section>
  )
}

export function LogoPicker({ target = 'chat', st, set, logos, setLogos, img, name, title }) {
  const file = useRef(null)
  const [upErr, setUpErr] = useState('')
  const [busy, setBusy] = useState(false)
  const logo = st.logoId ? logos.find((l) => l.id === st.logoId) || null : null
  const choose = (l) => set({ logoId: l ? l.id : null, shape: shapeFor(target, l), zoom: 1, dx: 0, dy: 0, bg: 'auto' }, fieldsFor(target, 'logo'))
  const upload = async (e) => {
    const f = e.target.files?.[0]; e.target.value = ''
    if (!f) return
    setUpErr(''); setBusy(true)
    try {
      const l = await readUpload(f)
      setLogos((list) => [...list, l])
      choose(l)
    } catch (er) { setUpErr(er.message) }
    setBusy(false)
  }
  const bgOf = autoBgFor(target)
  const id = `bp-logo-${target}`
  const [first, found] = groupsOf(logos)
  const tile = (l) => (
    <button key={l.id} type="button" role="radio" aria-checked={st.logoId === l.id} className={`ss-logo${st.logoId === l.id ? ' on' : ''}`} onClick={() => choose(l)} title={l.source}
      style={{ background: bgOf(l, st.color) || '#FFFFFF' }}>
      <img src={l.data} alt={`${l.kind === 'icon' ? 'Icona' : 'Logo'} ${logos.indexOf(l) + 1} (${l.source})`} />
    </button>
  )
  return (
    <section aria-labelledby={id}>
      <h3 className="ss-h" id={id}>{title || 'Logo'}</h3>
      <div className="ss-logos" role="radiogroup" aria-labelledby={id}>
        {first.map(tile)}
        {target === 'chat' ? (
          <button type="button" role="radio" aria-checked={!st.logoId} className={`ss-logo initial${!st.logoId ? ' on' : ''}`} onClick={() => choose(null)} title="L’iniziale del nome" style={{ background: st.color }}>
            <span style={{ color: onColor(st.color) }} aria-hidden="true">{initialOf(name)}</span>
            <span className="sr-only">L’iniziale del nome</span>
          </button>
        ) : (
          <button type="button" role="radio" aria-checked={!st.logoId} className={`ss-logo none${!st.logoId ? ' on' : ''}`} onClick={() => choose(null)}>
            <span className="small">Nessun logo</span>
          </button>
        )}
        <button type="button" className="ss-logo add" onClick={() => file.current?.click()} disabled={busy}>
          <span aria-hidden="true">+</span><span className="small">{busy ? 'Leggo…' : 'Carica'}</span>
        </button>
        <input ref={file} type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" hidden onChange={upload} />
        {found.length > 0 && <><FoundHead />{found.map(tile)}</>}
      </div>
      {upErr && <p className="small ss-note" role="alert">{upErr}</p>}
      {!logos.length && <p className="small secondary ss-note">{target === 'chat' ? 'Sul sito non ho trovato un logo: uso l’iniziale del nome. Puoi caricarne uno.' : 'Nessun logo trovato finora: puoi caricarne uno. Compare anche tra le scelte della chat e degli altri posti.'}</p>}
      {logo && <LogoEditor target={target} st={st} set={set} logo={logo} img={img} />}
    </section>
  )
}

/** Zoom, position (drag, or the arrow keys), shape and background of the logo, on the image that will be saved. */
export function LogoEditor({ target = 'chat', st, set, logo, img }) {
  const drag = useRef(null)
  const H = 96
  const W = Math.round(H * (img?.ratio || 1))
  const f = fieldsFor(target, 'logo')
  const onDown = (e) => { e.currentTarget.setPointerCapture(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, dx: st.dx, dy: st.dy } }
  const onMove = (e) => {
    const d = drag.current
    if (!d) return
    set({ dx: clamp(d.dx + (e.clientX - d.x) / W, -0.5, 0.5), dy: clamp(d.dy + (e.clientY - d.y) / H, -0.5, 0.5) }, f)
  }
  const onKey = (e) => {
    const step = { ArrowLeft: [-0.02, 0], ArrowRight: [0.02, 0], ArrowUp: [0, -0.02], ArrowDown: [0, 0.02] }[e.key]
    if (!step) return
    e.preventDefault()
    set({ dx: clamp(st.dx + step[0], -0.5, 0.5), dy: clamp(st.dy + step[1], -0.5, 0.5) }, f)
  }
  const bgAuto = autoBgFor(target)(logo, st.color)
  const bgs = [['auto', 'Automatico', bgAuto || 'transparent'], ...(target === 'report' ? [['none', 'Trasparente', 'transparent']] : []), ['#FFFFFF', 'Bianco', '#FFFFFF'], ['color', 'Colore scelto', st.color], [INK, 'Scuro', INK]]
  // 'auto' and 'color' follow the colour when it changes; a picked hex stays
  const bgNow = st.bg === 'auto' ? bgAuto : st.bg === 'color' ? st.color : st.bg === 'none' ? '' : st.bg
  const isOn = (k) => st.bg === k
  const light = (logo.white || logo.partWhite)
  // a white logo with nothing behind: on the report's white page it would not show
  const faint = light && (bgNow ? contrast(bgNow, '#FFFFFF') < 2 : true)
  const page = target === 'chat' ? 'nell’intestazione' : target === 'report' ? 'sulla pagina bianca del report' : 'nel portale'
  return (
    <div className="ss-editor">
      <div className={`ss-stage shape-${st.shape}`} style={{ width: W, height: H }} tabIndex={0} role="img"
        aria-label={`Logo ${page}: trascina o usa le frecce per spostarlo`}
        onPointerDown={onDown} onPointerMove={onMove} onPointerUp={() => { drag.current = null }} onPointerCancel={() => { drag.current = null }} onKeyDown={onKey}>
        {img && <img src={img.url} alt="" draggable={false} />}
      </div>
      <div className="ss-controls">
        <div className="tabs" role="radiogroup" aria-label="Forma">
          {SHAPES.map(([k, label]) => (
            <button key={k} type="button" role="radio" aria-checked={st.shape === k} className={`tab ${st.shape === k ? 'active' : ''}`} style={{ padding: '5px 10px', fontSize: 12 }} onClick={() => set({ shape: k, zoom: 1, dx: 0, dy: 0 }, f)}>{label}</button>
          ))}
        </div>
        <label className="ss-zoom small">Zoom
          <input type="range" min="0.5" max="2.5" step="0.05" value={st.zoom} onChange={(e) => set({ zoom: Number(e.target.value) }, f)} />
          <span className="mono">{Math.round(st.zoom * 100)}%</span>
        </label>
        <div className="ss-bgs" role="radiogroup" aria-label="Fondo del logo">
          <span className="small">Fondo</span>
          {bgs.map(([k, label, c]) => (
            <button key={k} type="button" role="radio" aria-checked={isOn(k)} title={label} className={`ss-bg${isOn(k) ? ' on' : ''}${c === 'transparent' ? ' clear' : ''}`} style={{ background: c === 'transparent' ? undefined : c }} onClick={() => set({ bg: k }, f)}>
              <span className="sr-only">{label}</span>{k === 'auto' && <span className="ss-bg-a" style={{ color: c === 'transparent' ? INK : onColor(c) }} aria-hidden="true">A</span>}
            </button>
          ))}
          <input type="color" className="ss-color-input sm" aria-label="Scegli il colore del fondo" value={(bgNow || '#FFFFFF').toLowerCase()} onChange={(e) => set({ bg: e.target.value.toUpperCase() }, f)} />
        </div>
        {(st.zoom !== 1 || st.dx !== 0 || st.dy !== 0) && <button type="button" className="btn ghost sm" onClick={() => set({ zoom: 1, dx: 0, dy: 0 }, f)}>Centra di nuovo</button>}
      </div>
      {st.shape === 'circle' && logo.ratio > 1.6 && <p className="small secondary ss-note">Nel cerchio un logo largo diventa piccolo: meglio “Largo”, o l’icona del sito se c’è.</p>}
      {logo.mixed && <p className="small secondary ss-note">Questo logo ha parti bianche e scritte scure: nessun fondo le fa leggere tutte. Se c’è, scegli la versione per fondo chiaro o caricala.</p>}
      {light && !logo.mixed && st.bg === 'auto' && <p className="small secondary ss-note">{bgAuto === st.color ? `Il logo ${logo.white ? 'è bianco' : 'ha parti bianche'}: dietro c’è il colore scelto, che cambia con lui.` : `Il logo ${logo.white ? 'è bianco' : 'ha parti bianche'} e sul colore scelto non si leggerebbe: dietro c’è un fondo scuro. Con un colore più deciso il fondo diventa quel colore.`}</p>}
      {faint && <p className="small ss-note" role="alert">Il logo bianco si legge poco su questo fondo: scegline uno più scuro.</p>}
    </div>
  )
}

const clamp = (v, a, b) => Math.max(a, Math.min(b, v))

/** The picker state of a place from its saved look. */
export function stateFromLook({ color, colorSource, look }, logos) {
  const logo = look?.id ? logos.find((l) => l.id === look.id) : null
  return {
    color: isHex(color) ? color.toUpperCase() : INK, colorSource: colorSource || '',
    logoId: logo ? logo.id : null, shape: look?.shape || defaultShape(logo), zoom: look?.zoom ?? 1, dx: look?.dx || 0, dy: look?.dy || 0, bg: look?.bg || 'auto',
  }
}
export const lookOf = (st) => (st.logoId ? { id: st.logoId, shape: st.shape, zoom: st.zoom, dx: st.dx, dy: st.dy, bg: st.bg } : null)

/** The colours to offer: the kit's, the assistant's and the place's own, without doubles. */
export function colorChoices(kit, ...more) {
  const out = []
  for (const c of [...more.filter(Boolean), ...(kit?.colors || []).map((x) => ({ ...x, fromKit: true }))]) {
    if (!c || !isHex(c.hex)) continue
    const hex = c.hex.toUpperCase()
    if (!out.some((o) => o.hex === hex)) out.push({ hex, source: c.source, found: !!c.fromKit && isFoundColor(c) })
  }
  // the current ones first, then the ones found on the site
  return [...out.filter((o) => !o.found), ...out.filter((o) => o.found)].slice(0, 12)
}

/**
 * Logo and colour of the report or of the portal (SurfaceLook): the kit's logos and colours, the place's own current
 * ones, whether it follows the assistant (with "Usa lo stesso aspetto dell'assistente" to go back), and the preview.
 *
 *  value:  { color, url, look, follow }        what is saved for the place now
 *  widget: the assistant's settings (colour and header logo) for "follow"
 *  onChange({ color, url, look, follow }, { logos, colors }): url is a data URL until it is saved; the second argument
 *          lists what the user added (uploads, a colour of their own) for the kit
 *  preview(look): renders the preview for { color, url }
 */
export function SurfaceLook({ target, kit, widget, value, onChange, preview, intro }) {
  const [logos, setLogos] = useState(null)
  const [st, setSt] = useState(null)
  // the kit's logos, plus the place's own image when it is not one of them (a logo saved before the kit)
  useEffect(() => {
    let alive = true
    const extra = value.url && !value.look?.id && !String(value.url).startsWith('data:') ? [{ url: value.url, source: 'logo attuale', kind: 'logo', score: 50 }] : []
    loadKitLogos(kit, extra).then((list) => {
      if (!alive) return
      setLogos(list)
      const cur = value.look?.id ? value.look : extra.length ? { ...lookFromUrl(list, value.url), bg: 'none' } : null
      setSt(stateFromLook({ color: value.color || widget?.color, look: cur }, list))
    })
    return () => { alive = false }
  }, [kit?.logos?.length])

  const follow = value.follow === true
  const fol = useMemo(() => (logos && widget ? followerOf(logos, widget) : null), [logos, widget?.color, widget?.header_avatar])
  // while it follows, the picker shows the assistant's look (the stored images are refreshed on save)
  const cur = follow && fol && logos ? stateFromLook({ color: fol.color, look: fol.look }, logos) : st
  const logo = cur?.logoId ? logos?.find((l) => l.id === cur.logoId) : null
  const img = useMemo(() => (logo && cur ? composeFor(target, logo, lookOf(cur), cur.color) : null), [logo, JSON.stringify(cur), target])
  const shown = follow && fol ? { color: fol.color, url: img?.url || '' } : { color: value.color, url: value.url }

  const set = (patch) => {
    const next = { ...cur, ...patch }
    setSt(next)
    const l = next.logoId ? logos.find((x) => x.id === next.logoId) : null
    const url = l ? composeFor(target, l, lookOf(next), next.color).url : ''
    onChange({ color: next.color, url, look: lookOf(next), follow: false }, {
      logos: logos.filter((x) => x.kind === 'upload' && !(kit?.logos || []).some((k) => k.id === x.id)),
      colors: next.colorSource === SOURCE.mine ? [{ hex: next.color, source: SOURCE.mine }] : [],
    })
  }
  const useAssistant = () => {
    if (!fol) return
    setSt(stateFromLook({ color: fol.color, look: fol.look }, logos))
    onChange({ color: fol.color, url: fol.logo ? composeFor(target, fol.logo, fol.look, fol.color).url : '', look: fol.look, follow: true }, { logos: [], colors: [] })
  }
  const colors = colorChoices(kit, widget?.color && { hex: widget.color, source: 'colore dell’assistente' }, value.color && { hex: value.color, source: 'colore attuale' })

  return (
    <div className="bp-surface">
      <div className={`bp-follow ${follow ? 'on' : ''}`} role="status">
        {follow ? (
          <span className="small"><b>Segue l’aspetto dell’assistente.</b> Quando cambi colore o logo della chat, cambia anche qui.</span>
        ) : (
          <>
            <span className="small"><b>Personalizzato.</b> Resta così anche se cambi l’aspetto della chat.</span>
            <button type="button" className="btn sm" disabled={!fol} onClick={useAssistant}>Usa lo stesso aspetto dell’assistente</button>
          </>
        )}
      </div>
      {intro}
      <div className="bp-grid">
        <div className="bp-side">
          {!logos || !cur ? <div className="small secondary" role="status">Carico loghi e colori…</div> : (
            <BrandPicker target={target} colors={colors} logos={logos} setLogos={setLogos} st={cur} set={set} img={img} title={target === 'report' ? 'Logo nel report' : 'Logo nel portale'} />
          )}
        </div>
        <div className="bp-preview">{preview(shown)}</div>
      </div>
    </div>
  )
}
const lookFromUrl = (logos, url) => { const l = logos.find((x) => x.url === url); return l ? { id: l.id, shape: shapeFor('report', l), zoom: 1, dx: 0, dy: 0 } : null }
