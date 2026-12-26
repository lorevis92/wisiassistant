import { useEffect, useMemo, useState } from 'react'
import { LivePreview } from '../pages/client/Appearance'
import { FIELDS, buildProposal, contrast, draftHeader, launcherFor, patchFor, plateFor, readSiteStyle, saveHeaderAvatar, untouched, widgetFrom } from '../lib/siteStyle'

/**
 * "Stiamo preparando l'aspetto" → the preview already set up, chat closed and open, with the other colours and logos
 * found on the site, changeable with one click. mode 'create' (a new assistant: everything is still at its default)
 * or 'settings' ("Riprendi stile dal sito": the fields the user changed by hand stay unticked unless they tick them).
 * onApply(patch) gets the patch for clients.widget; nothing is applied before.
 */
export default function SiteStyleReview({ client, widget = {}, mode = 'create', url, onApply, onCancel, onSkip }) {
  const [p, setP] = useState(null)
  const [color, setColor] = useState(null)
  const [logoIx, setLogoIx] = useState(0) // index in logoOptions, -1 = the initial
  const [chosen, setChosen] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const free = useMemo(() => untouched(widget), []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let alive = true
    readSiteStyle(client.id, url || client.domain).then((res) => buildProposal(res, client.name)).then((prop) => {
      if (!alive) return
      setP(prop); setColor(prop.color)
      setLogoIx(prop.logo ? Math.max(0, prop.logoOptions.findIndex((l) => l.data === prop.logo.data)) : -1)
      setChosen(Object.fromEntries(FIELDS.map(([k]) => [k, mode === 'create' ? true : !!free[k]])))
    }).catch(() => { if (alive) setP({ ok: false, failed: true }) })
    return () => { alive = false }
  }, [client.id])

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

  const logo = logoIx >= 0 ? p.logoOptions[logoIx] || null : null
  const values = { ...widgetFrom({ ...p, color }, logo ? draftHeader({ logo, color }) : null) }
  // the preview: the current widget with the fields that would change
  const previewWidget = { ...widget }
  for (const [k] of FIELDS) if (chosen?.[k]) previewWidget[k] = values[k]
  // no logo: the initial is drawn when saving; the preview shows the figure in the colour meanwhile
  if (chosen?.header_avatar && !logo) previewWidget.header_avatar = launcherFor(color)
  const onColor = contrast(color, '#FFFFFF') >= contrast(color, '#1D1D1F') ? '#FFFFFF' : '#1D1D1F'

  const apply = async (edit = false) => {
    setBusy(true); setError('')
    try {
      const final = { ...values }
      if (chosen.header_avatar) final.header_avatar = await saveHeaderAvatar(client.id, logo, color, p.texts.name)
      onApply(patchFor(final, chosen, widget, p.url), edit)
    } catch (e) {
      // the logo could not be saved: everything else still applies, the header keeps its image
      onApply(patchFor(values, { ...chosen, header_avatar: false }, widget, p.url), edit)
      setError(e.message)
    }
    setBusy(false)
  }
  const kept = FIELDS.filter(([k]) => !free[k])

  return (
    <div className="ss-wrap">
      {!p.ok && <div className="callout warn small" style={{ marginBottom: 14 }}>{p.reason || 'Il sito non si legge.'} Ho preparato l’aspetto con i valori predefiniti: puoi cambiarlo qui o dopo, nelle impostazioni.</div>}
      <div className="ss-grid">
        <div className="ss-side">
          <section aria-labelledby="ss-color-h">
            <h3 className="ss-h" id="ss-color-h">Colore</h3>
            <div className="ss-swatches" role="radiogroup" aria-labelledby="ss-color-h">
              {p.colorOptions.map((o) => (
                <button key={o.hex} type="button" role="radio" aria-checked={color === o.hex} className={`ss-swatch${color === o.hex ? ' on' : ''}`} onClick={() => setColor(o.hex)} title={`${o.hex} · ${o.source}`}>
                  <span style={{ background: o.hex }} aria-hidden="true" /><span className="sr-only">{o.hex}, dai {o.source}</span>
                </button>
              ))}
            </div>
            <p className="small secondary ss-note">{color === p.color ? `Preso da: ${p.colorSource}.` : `Preso da: ${p.colorOptions.find((o) => o.hex === color)?.source || 'scelta tua'}.`} <span className="mono">{color}</span></p>
          </section>

          <section aria-labelledby="ss-logo-h">
            <h3 className="ss-h" id="ss-logo-h">Logo nell’intestazione</h3>
            <div className="ss-logos" role="radiogroup" aria-labelledby="ss-logo-h">
              {p.logoOptions.map((l, i) => (
                <button key={i} type="button" role="radio" aria-checked={logoIx === i} className={`ss-logo${logoIx === i ? ' on' : ''}`} onClick={() => setLogoIx(i)} title={l.source}
                  style={{ background: plateFor(l, color) || (l.bg && !l.lightBg ? l.bg : '#FFFFFF') }}>
                  <img src={l.data} alt={`${l.role === 'icon' || l.kind === 'icon' ? 'Icona' : 'Logo'} ${i + 1} (${l.source})`} />
                </button>
              ))}
              <button type="button" role="radio" aria-checked={logoIx === -1} className={`ss-logo initial${logoIx === -1 ? ' on' : ''}`} onClick={() => setLogoIx(-1)} title="L’iniziale del nome" style={{ background: color }}>
                <span style={{ color: onColor }} aria-hidden="true">{(p.texts.name.match(/[\p{L}\p{N}]/u)?.[0] || '?').toUpperCase()}</span>
                <span className="sr-only">L’iniziale del nome</span>
              </button>
            </div>
            {!p.logoOptions.length && <p className="small secondary ss-note">Sul sito non ho trovato un logo: uso l’iniziale del nome.</p>}
            {logo?.white && <p className="small secondary ss-note">Il logo è bianco: gli metto dietro un fondo colorato, così si legge sul bianco della chat.</p>}
          </section>

          <section aria-labelledby="ss-text-h">
            <h3 className="ss-h" id="ss-text-h">Testi{p.texts.lang ? ` (${p.texts.lang.toUpperCase()})` : ''}</h3>
            <dl className="ss-texts small">
              <dt>Nome</dt><dd>{values.title}</dd>
              <dt>Benvenuto</dt><dd>{values.welcome}</dd>
              {values.suggestions.length > 0 && <><dt>Domande</dt><dd><ul>{values.suggestions.map((s) => <li key={s}>{s}</li>)}</ul></dd></>}
            </dl>
            {p.texts.from === 'default' && <p className="small secondary ss-note">Testi semplici nella lingua del sito: non sono riuscito a scriverli dai contenuti, e senza contenuti non propongo domande.</p>}
          </section>

          {mode === 'settings' && (
            <fieldset className="ss-fields">
              <legend className="ss-h">Cosa cambiare</legend>
              {FIELDS.map(([k, label]) => (
                <label key={k} className="small"><input type="checkbox" className="checkbox" checked={!!chosen?.[k]} onChange={() => setChosen({ ...chosen, [k]: !chosen[k] })} /> {label}{!free[k] && <span className="secondary"> · modificato da te</span>}</label>
              ))}
              {kept.length > 0 && <p className="small secondary ss-note">Quello che hai modificato a mano resta com’è, a meno che non lo spunti.</p>}
            </fieldset>
          )}
          {error && <div className="callout warn small">Il logo non è stato salvato ({error}): il resto sì.</div>}
        </div>
        <div className="ss-preview"><LivePreview client={client} widget={previewWidget} compact /></div>
      </div>

      <div className="row wrap ss-actions">
        {mode === 'create' ? (
          <>
            <button type="button" className="btn ghost" disabled={busy} onClick={onSkip}>Usa l’aspetto predefinito</button>
            <button type="button" className="btn" disabled={busy} onClick={() => apply(true)}>Modifica</button>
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
