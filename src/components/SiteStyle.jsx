import { useEffect, useMemo, useRef, useState } from 'react'
import { LivePreview } from '../pages/client/Appearance'
import {
  FIELDS, INK, SHAPES, SOURCE, autoBg, buildProposal, contrast, headerImage, initialOf, isHex, launcherAuto, launcherFor, onColor,
  patchFor, readSiteStyle, readUpload, saveHeaderAvatar, startState, untouched, widgetFrom, defaultShape,
} from '../lib/siteStyle'

/**
 * "Stiamo preparando l'aspetto" → the preview already set up, chat closed and open. Everything is changed right here:
 * colour (the ones found on the site, or your own), logo (the ones found, or your own, with zoom, position, shape and
 * background), the closed chat, name, welcome and questions. mode 'create' (a new assistant) or 'settings' ("Riprendi
 * stile dal sito": the fields the user changed by hand stay unticked unless they tick them). onApply(patch, edit) gets
 * the patch for clients.widget; nothing is saved before.
 */
export default function SiteStyleReview({ client, widget = {}, mode = 'create', url, onApply, onCancel, onSkip }) {
  const [p, setP] = useState(null)
  const [st, setSt] = useState(null)
  const [logos, setLogos] = useState([]) // the site's logos and icons, plus any the user uploads
  const [chosen, setChosen] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const free = useMemo(() => untouched(widget), []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let alive = true
    readSiteStyle(client.id, url || client.domain).then((res) => buildProposal(res, client.name)).then((prop) => {
      if (!alive) return
      setP(prop); setLogos(prop.logoOptions); setSt(startState(prop))
      setChosen(Object.fromEntries(FIELDS.map(([k]) => [k, mode === 'create' ? true : !!free[k]])))
    }).catch(() => { if (alive) setP({ ok: false, failed: true }) })
    return () => { alive = false }
  }, [client.id])

  const img = useMemo(() => (st ? headerImage(st, logos, p?.texts?.name) : null), [st, logos, p])

  if (!p) return <Preparing />
  if (p.failed) {
    return (
      <div className="ss-wrap">
        <div className="callout warn">Non sono riuscito a preparare l’aspetto dal sito. {mode === 'create' ? 'L’assistente parte con l’aspetto predefinito: puoi cambiarlo quando vuoi nelle impostazioni.' : 'Riprova più tardi.'}</div>
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
          <button type="button" className="btn primary" onClick={mode === 'create' ? onSkip : onCancel}>{mode === 'create' ? 'Continua' : 'Chiudi'}</button>
        </div>
      </div>
    )
  }

  // a change by hand ticks that field (in settings mode) and leaves everything else as it is
  const set = (patch, fields = []) => {
    setSt((s) => ({ ...s, ...patch }))
    if (fields.length) setChosen((c) => ({ ...c, ...Object.fromEntries(fields.map((f) => [f, true])) }))
  }
  const logo = st.logoIx >= 0 ? logos[st.logoIx] || null : null
  const values = widgetFrom(st, p, img)
  const previewWidget = { ...widget }
  for (const [k] of FIELDS) if (chosen?.[k]) previewWidget[k] = values[k]

  // the logo is saved first; if that fails the preview stays open: try again, or go on without the logo
  const apply = async (edit = false, withoutLogo = false) => {
    setBusy(true); setError('')
    const pick = withoutLogo ? { ...chosen, header_avatar: false } : chosen
    let final = values
    try {
      if (pick.header_avatar) final = { ...values, header_avatar: await saveHeaderAvatar(client.id, img) }
    } catch (e) {
      setBusy(false); setError(e.message || 'errore di rete')
      return
    }
    setBusy(false)
    onApply(patchFor(final, pick, widget, p.url), edit)
  }
  const reset = () => { setSt(startState(p)); setLogos((l) => [...p.logoOptions, ...l.filter((x) => x.source === 'caricato da te')]) }

  return (
    <div className="ss-wrap">
      {!p.ok && <div className="callout warn small" style={{ marginBottom: 14 }}>{p.reason || 'Il sito non si legge.'} Ho preparato l’aspetto con i valori predefiniti: puoi cambiarlo qui o dopo, nelle impostazioni.</div>}
      <div className="ss-grid">
        <div className="ss-side">
          <ColorPicker p={p} st={st} set={set} />
          <LauncherPicker st={st} set={set} />
          <LogoPicker p={p} st={st} set={set} logos={logos} setLogos={setLogos} logo={logo} img={img} />
          <Texts p={p} st={st} set={set} />

          {mode === 'settings' && (
            <fieldset className="ss-fields">
              <legend className="ss-h">Cosa cambiare</legend>
              {FIELDS.map(([k, label]) => (
                <label key={k} className="small"><input type="checkbox" className="checkbox" checked={!!chosen?.[k]} onChange={() => setChosen({ ...chosen, [k]: !chosen[k] })} /> {label}{!free[k] && <span className="secondary"> · modificato da te</span>}</label>
              ))}
              {FIELDS.some(([k]) => !free[k]) && <p className="small secondary ss-note">Quello che hai modificato a mano resta com’è, a meno che non lo spunti.</p>}
            </fieldset>
          )}
          {error && (
            <div className="callout warn small" role="alert">
              Il logo non si è salvato ({error}). Riprova, oppure continua: il logo si può impostare dopo, in Aspetto.
              <div className="row" style={{ gap: 8, marginTop: 8 }}>
                <button type="button" className="btn sm" disabled={busy} onClick={() => apply()}>Riprova</button>
                <button type="button" className="btn ghost sm" disabled={busy} onClick={() => apply(false, true)}>Continua senza logo</button>
              </div>
            </div>
          )}
        </div>
        <div className="ss-preview"><LivePreview client={client} widget={previewWidget} compact /></div>
      </div>

      <div className="row wrap ss-actions">
        <button type="button" className="btn ghost ss-reset" disabled={busy} onClick={reset}>Ripristina proposta</button>
        {mode === 'create' ? (
          <>
            <button type="button" className="btn ghost" disabled={busy} onClick={onSkip}>Usa l’aspetto predefinito</button>
            <button type="button" className="btn" disabled={busy} onClick={() => apply(true)}>Altre impostazioni</button>
            <button type="button" className="btn primary" disabled={busy} onClick={() => apply()}>{busy ? 'Salvo…' : 'Conferma e continua'}</button>
          </>
        ) : (
          <>
            <button type="button" className="btn ghost" disabled={busy} onClick={onCancel}>Annulla</button>
            <button type="button" className="btn primary" disabled={busy || !Object.values(chosen || {}).some(Boolean)} onClick={() => apply()}>{busy ? 'Applico…' : 'Applica'}</button>
          </>
        )}
      </div>
    </div>
  )
}

function ColorPicker({ p, st, set }) {
  const [hex, setHex] = useState(st.color)
  useEffect(() => setHex(st.color), [st.color])
  const mine = !p.colorOptions.some((o) => o.hex === st.color)
  const pick = (c, source) => set({ color: c, colorSource: source }, ['color', 'avatar', 'header_avatar'])
  return (
    <section aria-labelledby="ss-color-h">
      <h3 className="ss-h" id="ss-color-h">Colore</h3>
      <div className="ss-swatches" role="radiogroup" aria-labelledby="ss-color-h">
        {p.colorOptions.map((o) => (
          <button key={o.hex} type="button" role="radio" aria-checked={st.color === o.hex} className={`ss-swatch${st.color === o.hex ? ' on' : ''}${o.source === SOURCE.suggest ? ' suggest' : ''}`} onClick={() => pick(o.hex, o.source)} title={`${o.hex} · ${o.source}`}>
            <span style={{ background: o.hex }} aria-hidden="true" /><span className="sr-only">{o.hex}, {o.source === SOURCE.suggest ? 'suggerimento' : `dai ${o.source}`}</span>
          </button>
        ))}
      </div>
      <p className="small secondary ss-note">{st.colorSource === SOURCE.suggest ? 'Suggerimento: un colore che si accorda con quelli del sito.' : `Preso da: ${st.colorSource}.`} <span className="mono">{st.color}</span></p>
      <div className="ss-own">
        <span className="small">Scegli il tuo colore</span>
        <input type="color" className="ss-color-input" value={st.color.toLowerCase()} aria-label="Scegli il tuo colore" onChange={(e) => pick(e.target.value.toUpperCase(), SOURCE.mine)} />
        <input className="input ss-hex mono" value={hex} aria-label="Codice esadecimale del colore" maxLength={7} spellCheck={false}
          onChange={(e) => { const v = e.target.value.trim(); setHex(v); const h = v.startsWith('#') ? v : `#${v}`; if (isHex(h)) pick(h.toUpperCase(), SOURCE.mine) }} />
        {mine && <span className="small secondary">scelto da te</span>}
      </div>
    </section>
  )
}

function LauncherPicker({ st, set }) {
  const auto = launcherAuto(st.color)
  const cur = st.launcher === 'auto' ? auto : st.launcher
  const opts = [['white', 'Fondo bianco'], ['color', 'Fondo colorato']]
  return (
    <section aria-labelledby="ss-launch-h">
      <h3 className="ss-h" id="ss-launch-h">Chat chiusa</h3>
      <div className="ss-launch" role="radiogroup" aria-labelledby="ss-launch-h">
        {opts.map(([k, label]) => {
          const a = launcherFor(st.color, k)
          return (
            <button key={k} type="button" role="radio" aria-checked={cur === k} className={`ss-launch-opt${cur === k ? ' on' : ''}`} onClick={() => set({ launcher: k }, ['avatar'])}>
              <span className="ss-dot" style={{ background: a.bg }} aria-hidden="true">
                <svg viewBox="0 0 64 64"><circle cx="32" cy="25" r="10" fill={a.fg} /><path d="M13 54c0-10.5 8.5-18 19-18s19 7.5 19 18z" fill={a.fg} /></svg>
              </span>
              <span className="small">{label}{k === auto ? <span className="secondary"> · consigliato</span> : null}</span>
            </button>
          )
        })}
      </div>
    </section>
  )
}

function LogoPicker({ p, st, set, logos, setLogos, logo, img }) {
  const file = useRef(null)
  const [upErr, setUpErr] = useState('')
  const choose = (i) => set({ logoIx: i, shape: defaultShape(i >= 0 ? logos[i] : null), zoom: 1, dx: 0, dy: 0, bg: 'auto' }, ['header_avatar'])
  const upload = async (e) => {
    const f = e.target.files?.[0]; e.target.value = ''
    if (!f) return
    setUpErr('')
    try {
      const l = await readUpload(f)
      setLogos((list) => [...list, l])
      set({ logoIx: logos.length, shape: defaultShape(l), zoom: 1, dx: 0, dy: 0, bg: 'auto' }, ['header_avatar'])
    } catch (er) { setUpErr(er.message) }
  }
  return (
    <section aria-labelledby="ss-logo-h">
      <h3 className="ss-h" id="ss-logo-h">Logo nell’intestazione</h3>
      <div className="ss-logos" role="radiogroup" aria-labelledby="ss-logo-h">
        {logos.map((l, i) => (
          <button key={i} type="button" role="radio" aria-checked={st.logoIx === i} className={`ss-logo${st.logoIx === i ? ' on' : ''}`} onClick={() => choose(i)} title={l.source}
            style={{ background: autoBg(l, st.color) }}>
            <img src={l.data} alt={`${l.role === 'icon' || l.kind === 'icon' ? 'Icona' : 'Logo'} ${i + 1} (${l.source})`} />
          </button>
        ))}
        <button type="button" role="radio" aria-checked={st.logoIx === -1} className={`ss-logo initial${st.logoIx === -1 ? ' on' : ''}`} onClick={() => choose(-1)} title="L’iniziale del nome" style={{ background: st.color }}>
          <span style={{ color: onColor(st.color) }} aria-hidden="true">{initialOf(p.texts.name)}</span>
          <span className="sr-only">L’iniziale del nome</span>
        </button>
        <button type="button" className="ss-logo add" onClick={() => file.current?.click()}>
          <span aria-hidden="true">+</span><span className="small">Carica</span>
        </button>
        <input ref={file} type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" hidden onChange={upload} />
      </div>
      {upErr && <p className="small ss-note" role="alert">{upErr}</p>}
      {!p.logoOptions.length && <p className="small secondary ss-note">Sul sito non ho trovato un logo: uso l’iniziale del nome. Puoi caricarne uno.</p>}
      {logo && <LogoEditor st={st} set={set} logo={logo} img={img} />}
    </section>
  )
}

/** Zoom, position (drag, or the arrow keys), shape and background of the logo, on the image that will be saved. */
function LogoEditor({ st, set, logo, img }) {
  const drag = useRef(null)
  const H = 96
  const W = Math.round(H * (img?.ratio || 1))
  const onDown = (e) => { e.currentTarget.setPointerCapture(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, dx: st.dx, dy: st.dy } }
  const onMove = (e) => {
    const d = drag.current
    if (!d) return
    set({ dx: clamp(d.dx + (e.clientX - d.x) / W, -0.5, 0.5), dy: clamp(d.dy + (e.clientY - d.y) / H, -0.5, 0.5) }, ['header_avatar'])
  }
  const onKey = (e) => {
    const step = { ArrowLeft: [-0.02, 0], ArrowRight: [0.02, 0], ArrowUp: [0, -0.02], ArrowDown: [0, 0.02] }[e.key]
    if (!step) return
    e.preventDefault()
    set({ dx: clamp(st.dx + step[0], -0.5, 0.5), dy: clamp(st.dy + step[1], -0.5, 0.5) }, ['header_avatar'])
  }
  const bgAuto = autoBg(logo, st.color)
  const bgs = [['auto', 'Automatico', bgAuto], ['#FFFFFF', 'Bianco', '#FFFFFF'], ['color', 'Colore scelto', st.color], [INK, 'Scuro', INK]]
  // 'auto' and 'color' follow the colour when it changes; a picked hex stays
  const bgNow = st.bg === 'auto' ? bgAuto : st.bg === 'color' ? st.color : st.bg
  const isOn = (k) => st.bg === k
  const faint = (logo.white || logo.partWhite) && contrast(bgNow, '#FFFFFF') < 2
  return (
    <div className="ss-editor">
      <div className={`ss-stage shape-${st.shape}`} style={{ width: W, height: H }} tabIndex={0} role="img"
        aria-label="Logo nell’intestazione: trascina o usa le frecce per spostarlo"
        onPointerDown={onDown} onPointerMove={onMove} onPointerUp={() => { drag.current = null }} onPointerCancel={() => { drag.current = null }} onKeyDown={onKey}>
        {img && <img src={img.url} alt="" draggable={false} />}
      </div>
      <div className="ss-controls">
        <div className="tabs" role="radiogroup" aria-label="Forma">
          {SHAPES.map(([k, label]) => (
            <button key={k} type="button" role="radio" aria-checked={st.shape === k} className={`tab ${st.shape === k ? 'active' : ''}`} style={{ padding: '5px 10px', fontSize: 12 }} onClick={() => set({ shape: k, zoom: 1, dx: 0, dy: 0 }, ['header_avatar'])}>{label}</button>
          ))}
        </div>
        <label className="ss-zoom small">Zoom
          <input type="range" min="0.5" max="2.5" step="0.05" value={st.zoom} onChange={(e) => set({ zoom: Number(e.target.value) }, ['header_avatar'])} />
          <span className="mono">{Math.round(st.zoom * 100)}%</span>
        </label>
        <div className="ss-bgs" role="radiogroup" aria-label="Fondo del logo">
          <span className="small">Fondo</span>
          {bgs.map(([k, label, c]) => (
            <button key={k} type="button" role="radio" aria-checked={isOn(k)} title={label} className={`ss-bg${isOn(k) ? ' on' : ''}`} style={{ background: c }} onClick={() => set({ bg: k }, ['header_avatar'])}>
              <span className="sr-only">{label}</span>{k === 'auto' && <span className="ss-bg-a" style={{ color: onColor(c) }} aria-hidden="true">A</span>}
            </button>
          ))}
          <input type="color" className="ss-color-input sm" aria-label="Scegli il colore del fondo" value={bgNow.toLowerCase()} onChange={(e) => set({ bg: e.target.value.toUpperCase() }, ['header_avatar'])} />
        </div>
        {(st.zoom !== 1 || st.dx !== 0 || st.dy !== 0) && <button type="button" className="btn ghost sm" onClick={() => set({ zoom: 1, dx: 0, dy: 0 }, ['header_avatar'])}>Centra di nuovo</button>}
      </div>
      {st.shape === 'circle' && logo.ratio > 1.6 && <p className="small secondary ss-note">Nel cerchio un logo largo diventa piccolo: meglio “Largo”, o l’icona del sito se c’è.</p>}
      {logo.mixed && <p className="small secondary ss-note">Questo logo ha parti bianche e scritte scure: nessun fondo le fa leggere tutte. Se c’è, scegli la versione per fondo chiaro o caricala.</p>}
      {logo.partWhite && st.bg === 'auto' && <p className="small secondary ss-note">Il logo ha parti bianche: dietro c’è {bgAuto === st.color ? 'il colore scelto, che cambia con lui' : 'un fondo scuro'}, così si leggono.</p>}
      {logo.white && !logo.mixed && st.bg === 'auto' && <p className="small secondary ss-note">{bgAuto === st.color ? 'Il logo è bianco: dietro c’è il colore scelto, e cambia con lui.' : 'Il logo è bianco e sul colore scelto non si leggerebbe: dietro c’è un fondo scuro. Con un colore più deciso il fondo diventa quel colore.'}</p>}
      {faint && <p className="small ss-note" role="alert">Il logo bianco si legge poco su questo fondo: scegline uno più scuro.</p>}
    </div>
  )
}

function Texts({ p, st, set }) {
  const sug = [...st.suggestions]
  while (sug.length < 3) sug.push('')
  const setSug = (i, v) => { const next = [...sug]; next[i] = v; set({ suggestions: next }, ['suggestions']) }
  return (
    <section aria-labelledby="ss-text-h" className="ss-textform">
      <h3 className="ss-h" id="ss-text-h">Testi{p.texts.lang ? ` (${p.texts.lang.toUpperCase()})` : ''}</h3>
      <label className="small" htmlFor="ss-title">Nome dell’assistente</label>
      <input id="ss-title" className="input" value={st.title} maxLength={80} onChange={(e) => set({ title: e.target.value }, ['title'])} />
      <label className="small" htmlFor="ss-welcome">Messaggio di benvenuto</label>
      <textarea id="ss-welcome" className="input" rows={2} value={st.welcome} maxLength={300} onChange={(e) => set({ welcome: e.target.value }, ['welcome'])} />
      <span className="small" id="ss-sug-l">Domande suggerite</span>
      {sug.map((q, i) => (
        <input key={i} className="input" value={q} maxLength={80} aria-labelledby="ss-sug-l" placeholder={i === 0 && !p.texts.suggestions.length ? 'Una domanda che i visitatori fanno spesso' : ''} onChange={(e) => setSug(i, e.target.value)} />
      ))}
      {sug.length < 4 && <button type="button" className="btn ghost sm ss-addq" onClick={() => set({ suggestions: [...sug, ''] })}>Aggiungi una domanda</button>}
      {p.texts.from === 'default' && <p className="small secondary ss-note">Testi semplici nella lingua del sito: non sono riuscito a scriverli dai contenuti, e senza contenuti non propongo domande.</p>}
    </section>
  )
}

const clamp = (v, a, b) => Math.max(a, Math.min(b, v))

function Preparing() {
  return (
    <div className="ss-wrap ss-loading" role="status" aria-live="polite">
      <div className="ss-spinner" aria-hidden="true" />
      <div>
        <b>Stiamo preparando l’aspetto dal sito…</b>
        <p className="small secondary" style={{ margin: '4px 0 0' }}>Logo, colore del marchio e testi nella lingua del sito. Bastano pochi secondi: la lettura completa del sito parte dopo.</p>
      </div>
    </div>
  )
}
