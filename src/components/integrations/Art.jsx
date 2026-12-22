/**
 * Drawn screens for the integration guides: simplified windows, phones, fields and buttons, with the one thing to
 * press or copy highlighted. Schematic on purpose (no logos, no copies of other products' screens): they show where
 * to look, the text says what to do. Every drawing is one role="img" with a label; its insides are hidden from
 * screen readers.
 */

export function Art({ label, children }) {
  return <div className="mk" role="img" aria-label={label}><div aria-hidden="true" className="mk-inner">{children}</div></div>
}

/** A browser or app window: three dots and an address (or a title). */
export function Win({ url, title, side, children }) {
  return (
    <div className="mk-win">
      <div className="mk-bar"><span className="mk-dots"><i /><i /><i /></span>{url ? <span className="mk-url">{url}</span> : <span className="mk-title">{title}</span>}</div>
      <div className={`mk-main${side ? ' with-side' : ''}`}>
        {side && <div className="mk-side">{side}</div>}
        <div className="mk-body">{children}</div>
      </div>
    </div>
  )
}

/** A phone with a chat header (Telegram, the chat page). */
export function Phone({ title, sub, children }) {
  return (
    <div className="mk-phone">
      <div className="mk-phone-head"><span className="mk-ava" /><span><b>{title}</b>{sub && <small>{sub}</small>}</span></div>
      <div className="mk-phone-body">{children}</div>
    </div>
  )
}

export const Bubble = ({ me, hl, children }) => <div className={`mk-bubble${me ? ' me' : ''}${hl ? ' mk-hl' : ''}`}>{children}</div>
export const Side = ({ items }) => items.map((it, i) => {
  const o = typeof it === 'string' ? { t: it } : it
  return <div key={i} className={`mk-side-item${o.hl ? ' mk-hl' : ''}${o.sub ? ' sub' : ''}`}>{o.t}</div>
})
export const H = ({ children }) => <div className="mk-h">{children}</div>
export const Lines = ({ n = 2, w = [90, 70, 80] }) => <div className="mk-lines">{Array.from({ length: n }, (_, i) => <span key={i} style={{ width: `${w[i % w.length]}%` }} />)}</div>
export function Field({ label, value, hl, mono, tall, select }) {
  return (
    <div className={`mk-field${hl ? ' mk-hl' : ''}`}>
      {label && <span className="mk-label">{label}</span>}
      <span className={`mk-input${mono ? ' mono' : ''}${tall ? ' tall' : ''}`}>{value || ' '}{select && <span className="mk-caret">▾</span>}</span>
    </div>
  )
}
export const Btn = ({ hl, primary, children }) => <span className={`mk-btn${primary ? ' primary' : ''}${hl ? ' mk-hl' : ''}`}>{children}</span>
export const Row = ({ children, end }) => <div className={`mk-row${end ? ' end' : ''}`}>{children}</div>
/** A spreadsheet: header row and a few rows, one of them highlighted (the row the webhook adds). */
export function Grid({ cols, rows, hl }) {
  return (
    <div className="mk-grid" style={{ gridTemplateColumns: `repeat(${cols.length}, minmax(0, 1fr))` }}>
      {cols.map((c) => <span key={c} className="mk-grid-h">{c}</span>)}
      {rows.map((r, i) => r.map((v, j) => <span key={`${i}-${j}`} className={i === hl ? 'mk-hl' : ''}>{v}</span>))}
    </div>
  )
}
export function Menu({ items }) {
  return <div className="mk-menu">{items.map((it, i) => { const o = typeof it === 'string' ? { t: it } : it; return <div key={i} className={o.hl ? 'mk-hl' : ''}>{o.t}</div> })}</div>
}
export function Code({ lines }) {
  return <div className="mk-code">{lines.map((l, i) => { const o = typeof l === 'string' ? { t: l } : l; return <div key={i} className={o.hl ? 'mk-hl' : ''}><span className="mk-ln">{i + 1}</span>{o.t}</div> })}</div>
}
export const Check = ({ on, hl, children }) => <div className={`mk-check${hl ? ' mk-hl' : ''}`}><span className={`mk-box${on ? ' on' : ''}`} />{children}</div>

// ------------------------------------------------------------------ icons (24px, line, currentColor)

const P = {
  sito: <><rect x="3" y="4" width="18" height="15" rx="2.5" /><path d="M3 8.5h18" /><circle cx="17" cy="15" r="2" /></>,
  'pagina-chat': <><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" /><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" /></>,
  telegram: <path d="M21 4 3 11.2l6 2.3M21 4l-3.2 15.5-8.3-6M21 4 9.5 13.5v5l3-3" />,
  whatsapp: <><path d="M4.5 19.5 5.6 16A8 8 0 1 1 8.4 18.6z" /><path d="M9.3 8.8c0 3 2.6 5.8 5.8 5.8l1-1.4-1.9-1-.9.8a4 4 0 0 1-2.3-2.3l.8-.9-1-1.9z" /></>,
  instagram: <><rect x="4" y="4" width="16" height="16" rx="4.5" /><circle cx="12" cy="12" r="3.6" /><circle cx="16.8" cy="7.2" r=".6" /></>,
  messenger: <><path d="M12 3.5c-4.8 0-8.5 3.5-8.5 8 0 2.4 1 4.5 2.8 6v3l2.8-1.5c.9.3 1.9.4 2.9.4 4.8 0 8.5-3.5 8.5-8s-3.7-7.9-8.5-7.9z" /><path d="m7.5 13.5 3-3.2 2.2 2.2 3.8-2.8-3 3.3-2.2-2.2z" /></>,
  email: <><rect x="3" y="5" width="18" height="14" rx="2.5" /><path d="m4 7 8 6 8-6" /></>,
  'google-calendar': <><rect x="3.5" y="5" width="17" height="15" rx="2.5" /><path d="M3.5 9.5h17M8 3v4M16 3v4" /><path d="m9 14.5 2 2 4-4" /></>,
  webhook: <><circle cx="6" cy="17" r="2.2" /><circle cx="18" cy="17" r="2.2" /><circle cx="12" cy="6.5" r="2.2" /><path d="M10.9 8.5 7.2 15M13.1 8.5l3.7 6.5M8.2 17h7.6" /></>,
  api: <><path d="m8 8-4 4 4 4M16 8l4 4-4 4M13.5 5l-3 14" /></>,
  shopify: <><path d="M5 8h14l-1.2 11.5H6.2z" /><path d="M9 10V7a3 3 0 0 1 6 0v3" /></>,
  woocommerce: <><path d="M3.5 5h2.2l2 10h10.5l2-7H7" /><circle cx="9.5" cy="19" r="1.3" /><circle cx="16.5" cy="19" r="1.3" /></>,
  stripe: <><rect x="3" y="6" width="18" height="13" rx="2.5" /><path d="M3 10h18M7 15h4" /></>,
  rimborsi: <><path d="M4 12a8 8 0 1 0 2.4-5.7L4 8.5" /><path d="M4 4v4.5h4.5" /><path d="M12 8v4l2.5 1.5" /></>,
  file: <path d="m20 11.5-7.8 7.8a5 5 0 0 1-7.1-7.1l7.8-7.8a3.3 3.3 0 0 1 4.7 4.7l-7.8 7.8a1.7 1.7 0 0 1-2.4-2.4l7.1-7.1" />,
}
export function IntegrationIcon({ id, size = 22 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {P[id] || P.webhook}
    </svg>
  )
}
