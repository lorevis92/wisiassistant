import { useEffect, useId, useState } from 'react'

/**
 * The small parts of an integration page, the same in the app and on the public guide (/guida/<token>): values to copy,
 * the tutorial, where a step happens (Sites), the platform tabs, a test's answer, problemi frequenti. The guided path
 * itself is in Flow.jsx; the content comes from src/lib/integrations (one format for every integration).
 */

export function CopyField({ label, value, long, missing }) {
  const [done, setDone] = useState(false)
  useEffect(() => { if (!done) return undefined; const t = setTimeout(() => setDone(false), 1800); return () => clearTimeout(t) }, [done])
  if (!value) return missing ? <div className="callout warn small ig-copy-missing">{missing}</div> : null
  const copy = async () => {
    try { await navigator.clipboard.writeText(value); setDone(true) } catch { /* the text stays selectable */ }
  }
  return (
    <div className="ig-copy">
      <span className="ig-copy-label">{label}</span>
      <div className={`ig-copy-row${long ? ' long' : ''}`}>
        <code className="ig-copy-value">{value}</code>
        <button type="button" className={`btn sm${done ? ' ig-copied' : ''}`} onClick={copy} aria-label={`Copia: ${label}`}>{done ? 'Copiato' : 'Copia'}</button>
      </div>
      <span className="sr-only" role="status">{done ? `${label} copiato` : ''}</span>
    </div>
  )
}

/**
 * The tutorial at the top of a guide (public/guide/<file>.mp4, 16:9): play, pause and full screen, never on its own.
 * Nothing shows until the file is there (a missing file fails to load and the space stays hidden).
 */
export function GuideVideo({ src, title }) {
  const [ready, setReady] = useState(false)
  if (!src) return null
  return (
    <section className={`card ig-video${ready ? '' : ' hidden'}`} aria-label={`Video: ${title}`} hidden={!ready}>
      <video className="ig-video-el" src={src} controls preload="metadata" playsInline onLoadedMetadata={() => setReady(true)} onError={() => setReady(false)}>
        <track kind="captions" />
      </video>
    </section>
  )
}

/**
 * Where a step outside WiSiAgent happens: «Vai su Dev Dashboard di Shopify» with a button that opens it.
 * site: { name, url } or a list of them (Zapier, Make, n8n).
 */
export function Sites({ site, compact }) {
  const list = (Array.isArray(site) ? site : site ? [site] : []).filter((x) => x?.name)
  if (!list.length) return null
  return (
    <div className={`flow-site${compact ? ' compact' : ''}`}>
      <span className="flow-site-k">Vai su</span>
      <span className="flow-site-names">{list.map((x, i) => <span key={x.name}>{i ? (i === list.length - 1 ? ' o ' : ', ') : ''}<b>{x.name}</b></span>)}</span>
      {!compact && (
        <span className="flow-site-btns">
          {list.filter((x) => x.url).map((x) => <a key={x.name} className="btn sm" href={x.url} target="_blank" rel="noopener">Apri {x.name} ↗</a>)}
        </span>
      )}
    </div>
  )
}

export function Tabs({ tabs, label = 'Piattaforma del sito' }) {
  const [cur, setCur] = useState(tabs[0].id)
  const uid = useId()
  const t = tabs.find((x) => x.id === cur) || tabs[0]
  return (
    <div className="ig-tabs">
      <div className="ig-tablist" role="tablist" aria-label={label}>
        {tabs.map((x) => (
          <button key={x.id} type="button" role="tab" id={`${uid}-${x.id}`} aria-selected={x.id === t.id} aria-controls={`${uid}-panel`}
            className={x.id === t.id ? 'active' : ''} onClick={() => setCur(x.id)}>{x.label}</button>
        ))}
      </div>
      <div className="ig-tabpanel" role="tabpanel" id={`${uid}-panel`} aria-labelledby={`${uid}-${t.id}`}>
        <div className="ig-tabtext">
          <Sites site={t.site} />
          <ol className="ig-substeps">{t.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
          {t.note && <p className="small secondary ig-note">{t.note}</p>}
        </div>
        {t.art && <div className="ig-art">{t.art}</div>}
      </div>
    </div>
  )
}

/** What a check's answer means, in the integration's own words. */
export function checkMessage(check, res) {
  if (!res) return null
  if (res.ok) return check.ok?.(res.info)
  const c = check.codes?.[res.code]
  return (typeof c === 'function' ? c(res.info) : c) || 'Qualcosa non ha funzionato: riprova tra poco.'
}

/** A check's answer as a small panel (also used inside the steps). */
export function CheckResult({ check, res }) {
  if (!res) return null
  return (
    <div className={`ig-result ${res.ok ? 'ok' : 'ko'}`} role="status">
      <span className="ig-result-icon" aria-hidden="true">{res.ok ? '✓' : '!'}</span>
      <div>
        <b>{res.ok ? 'Funziona' : 'Non ancora'}</b>
        <div>{checkMessage(check, res)}</div>
        {!res.ok && res.detail && <details className="ig-detail"><summary>Dettaglio tecnico</summary><span className="mono">{res.detail}</span></details>}
      </div>
    </div>
  )
}

export function GuideTroubles({ troubles }) {
  if (!troubles?.length) return null
  return (
    <section className="card ig-troubles" aria-labelledby="ig-tr-h">
      <h2 className="ig-h" id="ig-tr-h">Problemi frequenti</h2>
      {troubles.map((t) => (
        <details key={t.q} className="ig-faq">
          <summary>{t.q}</summary>
          <p>{t.a}</p>
        </details>
      ))}
    </section>
  )
}
