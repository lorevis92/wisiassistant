import { useEffect, useState } from 'react'
import { StatusBadge } from './ui'
import { pageError, jobMessage, jobOutcome, toCheckLabel } from '../lib/crawlErrors'

/** The crawler's own words, folded away: only for whoever wants them. */
export function TechDetails({ tech }) {
  if (!tech) return null
  return (
    <details className="tech-details">
      <summary className="small secondary">Dettagli tecnici</summary>
      <div className="mono small secondary">{tech}</div>
    </details>
  )
}

/** Outcome of a finished job: "Completato" + "1 pagina da controllare" when a few pages failed, never a red "Errore". */
export function JobOutcomeBadge({ job }) {
  const o = jobOutcome(job)
  if (o.kind === 'check') return <span className="row" style={{ gap: 6, display: 'inline-flex', flexWrap: 'wrap' }}><StatusBadge status="done" /><span className="badge yellow">{toCheckLabel(o.toCheck)}</span></span>
  if (o.kind === 'cancelled') return <span className="badge yellow">Interrotto</span>
  return <StatusBadge status={o.kind === 'error' ? 'failed' : o.kind} />
}

/** A job's message in plain words, the technical cause folded away. */
export function JobMessage({ msg, className = 'small', style, color }) {
  const { text, tech } = jobMessage(msg)
  if (!text && !tech) return null
  return (
    <div className={className} style={style}>
      {text && <div style={color ? { color } : undefined}>{text}</div>}
      <TechDetails tech={tech} />
    </div>
  )
}

/** "Riprova" and "Scarta" for one failed page. */
export function FailedActions({ url, onRetry, onDiscard, busy }) {
  return (
    <span className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
      <button type="button" className="btn sm" disabled={busy} onClick={() => onRetry([url])}>Riprova</button>
      <button type="button" className="btn sm ghost" disabled={busy} title="Toglila e non richiederla più: nessun crawling o aggiornamento la proporrà di nuovo" onClick={() => onDiscard([url])}>Scarta</button>
    </span>
  )
}

/** Plain explanation of a failed page + its technical detail folded away. */
export function FailedReason({ url, detail }) {
  const e = pageError(url, detail)
  return (
    <div className="failed-reason" style={{ fontFamily: 'var(--font-ui)' }}>
      <div className="small" style={{ color: 'var(--yellow)' }}>{e.text}{e.file ? '' : ' Vuoi riprovare o scartarla?'}</div>
      <TechDetails tech={e.tech} />
    </div>
  )
}

/** The failed pages of a finished crawl, each with Riprova / Scarta; "Scarta tutte" when there are several. */
export function FailedPagesList({ pages, onRetry, onDiscard, busy, limit = 6 }) {
  const [all, setAll] = useState(false)
  if (!pages.length) return null
  const shown = all ? pages : pages.slice(0, limit)
  return (
    <div className="failed-list">
      <div className="row between wrap" style={{ gap: 8 }}>
        <b className="small" style={{ color: 'var(--heading)' }}>{pages.length === 1 ? 'Una pagina da controllare' : `${pages.length} pagine da controllare`}</b>
        {pages.length > 1 && (
          <span className="row wrap" style={{ gap: 6 }}>
            <button type="button" className="btn sm" disabled={busy} onClick={() => onRetry(pages.map((p) => p.url))}>Riprova tutte ({pages.length})</button>
            <button type="button" className="btn sm ghost" disabled={busy} onClick={() => onDiscard(pages.map((p) => p.url))}>Scarta tutte le pagine con errore</button>
          </span>
        )}
      </div>
      <ul className="failed-items">
        {shown.map((p) => (
          <li key={p.url}>
            <div style={{ minWidth: 0, flex: '1 1 auto' }}>
              <a className="mono small truncate" href={p.url} target="_blank" rel="noopener" title={p.url} style={{ display: 'block', color: 'var(--text)' }}>{p.url}</a>
              <FailedReason url={p.url} detail={p.detail} />
            </div>
            <FailedActions url={p.url} onRetry={onRetry} onDiscard={onDiscard} busy={busy} />
          </li>
        ))}
      </ul>
      {pages.length > limit && <button type="button" className="btn sm ghost" onClick={() => setAll(!all)}>{all ? 'Mostra meno' : `Mostra tutte (${pages.length})`}</button>}
    </div>
  )
}

/** A short notice with "Annulla", right after something that can be undone. Closes by itself after a few seconds. */
export function UndoToast({ undo, onClose }) {
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!undo) return
    setBusy(false)
    const t = setTimeout(onClose, 10000)
    return () => clearTimeout(t)
  }, [undo])
  if (!undo) return null
  return (
    <div className="toast undo-toast" role="status" aria-live="polite">
      <span>{undo.msg}</span>
      <button type="button" className="btn sm" disabled={busy} onClick={async () => { setBusy(true); await undo.run(); onClose() }}>{busy ? 'Annullo…' : 'Annulla'}</button>
    </div>
  )
}
