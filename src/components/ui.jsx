import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

export function Toast({ msg }) {
  if (!msg) return null
  return <div className="toast" role="status" aria-live="polite">{msg}</div>
}

export function useToast() {
  const [msg, setMsg] = useState('')
  useEffect(() => {
    if (!msg) return
    const t = setTimeout(() => setMsg(''), 2600)
    return () => clearTimeout(t)
  }, [msg])
  return [msg, setMsg]
}

/** Number tile. `featured`: the one metric that matters most on the page gets the luminous edge (DESIGN.md). */
export function Stat({ k, v, s, featured = false }) {
  return (
    <div className={featured ? 'stat key' : 'stat'}>
      <div className="k">{k}</div>
      <div className="v">{v}</div>
      {s && <div className="s">{s}</div>}
    </div>
  )
}

export function StatusBadge({ status }) {
  const map = {
    ready: ['green', 'Pronto'],
    // ready, but no real conversation yet: not "Pronto" in green next to "forse non è sul sito"
    unused: ['yellow', 'Pronto, nessuna conversazione'],
    crawling: ['yellow', 'Lettura in corso'],
    mapping: ['yellow', 'Mappatura'],
    indexing: ['yellow', 'Indicizzazione'],
    error: ['red', 'Errore'],
    new: ['muted', 'Nuovo'],
    paused: ['muted', 'In pausa'],
    ok: ['green', 'Indicizzata'],
    pending: ['muted', 'In attesa'],
    failed: ['red', 'Errore'],
    empty: ['yellow', 'Vuota'],
    gone: ['red', 'Sparita'],
    excluded: ['muted', 'Esclusa'],
    done: ['green', 'Completato'],
    running: ['yellow', 'In corso'],
    queued: ['muted', 'In coda'],
    skipped: ['muted', 'Saltato'],
    review: ['yellow', 'Da verificare'],
    verified: ['muted', 'Verificato'],
    draft: ['yellow', 'Bozza'],
    approved: ['blue', 'Approvato'],
    scheduled: ['blue', 'Programmato'],
    sending: ['yellow', 'In invio'],
    sent: ['green', 'Inviato'],
    open: ['green', 'Aperta'],
    resolved: ['muted', 'Risolta'],
    escalated: ['red', 'Escalation'],
    human: ['yellow', 'Umano'],
  }
  const [cls, label] = map[status] || ['muted', status || '—']
  return <span className={`badge ${cls}`}>{label}</span>
}

export function Collapsible({ label, children, defaultOpen = false }) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <div className="section">
      <div className="row between">
        <span className="section-label">{label}</span>
        <button className="section-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Nascondi' : 'Mostra'}</button>
      </div>
      {open && <div style={{ marginTop: 12 }}>{children}</div>}
    </div>
  )
}

export function Modal({ open, title, onClose, children, width = 560 }) {
  useEffect(() => {
    if (!open) return
    const onKey = (e) => { if (e.key === 'Escape') onClose?.() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, onClose])
  if (!open) return null
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title} style={{ maxWidth: width }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>{title}</h3>
          <button className="btn ghost icon-only" aria-label="Chiudi" onClick={onClose}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>
        {children}
      </div>
    </div>
  )
}

/**
 * Confirmation dialog for actions that cannot be undone. `typeToConfirm`: text the person must type (case-insensitive)
 * before the button unlocks. `onConfirm` may throw: the message is shown inside the dialog.
 */
export function ConfirmModal({ open, title, children, confirmLabel = 'Conferma', danger = true, typeToConfirm, typeLabel, onConfirm, onClose }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { if (open) { setText(''); setError(''); setBusy(false) } }, [open])
  const ready = !typeToConfirm || text.trim().toLowerCase() === String(typeToConfirm).trim().toLowerCase()
  const run = async (e) => {
    e.preventDefault()
    if (!ready || busy) return
    setBusy(true); setError('')
    try { await onConfirm() } catch (x) { setError(x?.message || 'Operazione non riuscita'); setBusy(false) }
  }
  return (
    <Modal open={open} title={title} onClose={busy ? undefined : onClose} width={520}>
      <form onSubmit={run}>
        <div className="confirm-body">{children}</div>
        {typeToConfirm && (
          <div className="field" style={{ marginTop: 14 }}>
            <label className="label" htmlFor="confirm-text">{typeLabel || <>Per confermare scrivi <b className="mono">{typeToConfirm}</b></>}</label>
            <input id="confirm-text" className="input" autoComplete="off" autoFocus value={text} onChange={(e) => setText(e.target.value)} />
          </div>
        )}
        {error && <div className="callout danger" role="alert" style={{ marginTop: 14 }}>{error}</div>}
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 18 }}>
          <button type="button" className="btn ghost" onClick={onClose} disabled={busy}>Annulla</button>
          <button className={`btn ${danger ? 'danger-solid' : 'primary'}`} disabled={!ready || busy}>{busy ? 'Un momento…' : confirmLabel}</button>
        </div>
      </form>
    </Modal>
  )
}

export function Spinner({ label = 'Caricamento…' }) {
  return <div className="empty" role="status"><span className="spinner" aria-hidden="true" /><div style={{ marginTop: 10 }}>{label}</div></div>
}

const GLYPHS = {
  chat: <path d="M6 9h20a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H15l-6 5v-5H6a3 3 0 0 1-3-3V12a3 3 0 0 1 3-3z" />,
  doc: <path d="M9 4h11l7 7v17a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM20 4v7h7M12 18h10M12 23h7" />,
  inbox: <path d="M4 18l4-12h16l4 12v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM4 18h7l2 4h6l2-4h7" />,
  pages: <path d="M5 7h22M5 16h22M5 25h14" />,
  people: <path d="M12 15a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM3 28c0-5 4-9 9-9s9 4 9 9M22 5.5a5 5 0 0 1 0 9.5M24 19c3 1 5 4.5 5 9" />,
  chart: <path d="M5 27V5M5 27h22M11 21v-6M17 21V10M23 21v-9" />,
}

/** Empty state: what is missing and what to do next. */
export function EmptyState({ icon = 'chat', title, children, action }) {
  return (
    <div className="empty-state">
      <svg className="glyph" width="40" height="40" viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{GLYPHS[icon] || GLYPHS.chat}</svg>
      {title && <b>{title}</b>}
      {children && <p>{children}</p>}
      {action && <div style={{ marginTop: 12 }}>{action}</div>}
    </div>
  )
}

/**
 * "⋯" menu for the secondary actions of a row or card. Rendered in a portal with fixed positioning, so a scrolling
 * table or a card with overflow never clips it. items: [{ label, onClick, danger?, disabled?, hidden? }]
 */
export function RowMenu({ items, label = 'Altre azioni' }) {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState(null)
  const btn = useRef(null)
  const menu = useRef(null)
  const list = (items || []).filter((i) => i && !i.hidden)
  useEffect(() => {
    if (!open) return
    const place = () => {
      const r = btn.current?.getBoundingClientRect()
      if (!r) return
      const h = menu.current?.offsetHeight || 40 * list.length
      const up = r.bottom + h + 8 > window.innerHeight && r.top > h + 8
      setPos({ top: up ? r.top - h - 4 : r.bottom + 4, right: Math.max(8, window.innerWidth - r.right) })
    }
    place()
    const close = (e) => { if (!menu.current?.contains(e.target) && !btn.current?.contains(e.target)) setOpen(false) }
    const key = (e) => { if (e.key === 'Escape') { setOpen(false); btn.current?.focus() } }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', key)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', key); window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true) }
  }, [open])
  useEffect(() => { if (open && pos) menu.current?.querySelector('button:not(:disabled)')?.focus() }, [open, !!pos])
  if (!list.length) return null
  return (
    <>
      <button ref={btn} type="button" className="btn sm ghost row-menu-btn" aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>⋯</button>
      {open && createPortal(
        <div ref={menu} role="menu" className="row-menu" style={pos ? { top: pos.top, right: pos.right } : { visibility: 'hidden' }}>
          {list.map((i, k) => (
            <button key={k} type="button" role="menuitem" className={i.danger ? 'danger' : ''} disabled={i.disabled} onClick={() => { setOpen(false); i.onClick?.() }}>{i.label}</button>
          ))}
        </div>, document.body)}
    </>
  )
}
