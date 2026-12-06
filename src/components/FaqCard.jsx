import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { callFunction } from '../lib/supabase'
import { EmptyState, Modal } from './ui'
import { daysAgo, fmtDateTime, todayIso } from '../lib/utils'
import { memo } from '../lib/memo'

/**
 * "Domande più frequenti" in the client's home: the visitors' questions grouped by meaning (faq function, same
 * grouping as the reports), by category, with share, discreet labels (often unanswered / referred to the offices) and
 * a drill-down to the conversations of each group. With little data the list is still shown, with a note.
 */
const PERIODS = [
  { id: '7', label: 'Ultimi 7 giorni', range: () => [daysAgo(7), todayIso()] },
  { id: '30', label: 'Ultimi 30 giorni', range: () => [daysAgo(30), todayIso()] },
  { id: '90', label: 'Ultimi 90 giorni', range: () => [daysAgo(90), todayIso()] },
  { id: 'month', label: 'Questo mese', range: () => [`${todayIso().slice(0, 8)}01`, todayIso()] },
  { id: 'prev', label: 'Mese scorso', range: () => { const d = new Date(); const a = new Date(d.getFullYear(), d.getMonth() - 1, 1); const b = new Date(d.getFullYear(), d.getMonth(), 0); const f = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; return [f(a), f(b)] } },
]

/** The frequent questions of a period, kept 5 minutes in this tab. prefetchFaq starts the default period early. */
function loadFaq(clientId, periodId) {
  const [from, to] = PERIODS.find((p) => p.id === periodId).range()
  return memo(`faq:${clientId}:${from}:${to}`, 5 * 60_000, () => callFunction('faq', { client_id: clientId, from, to }))
}
export const prefetchFaq = (clientId) => { loadFaq(clientId, '30').catch(() => {}) }

/** `embedded`: inside the Panoramica's "Domande dei visitatori" card (no card, no title of its own). */
export default function FaqCard({ client, embedded = false }) {
  const [period, setPeriod] = useState('30')
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  const [open, setOpen] = useState(null) // group shown in the drill-down
  const load = async () => {
    setError(null); setData(null)
    // recalculated on the server only when the period has new questions (faq function)
    try { setData(await loadFaq(client.id, period)) } catch { setError(true) }
  }
  useEffect(() => { load() }, [client.id, period])

  const [all, setAll] = useState(false)
  const allGroups = (data?.groups || []).slice(0, 15)
  const groups = all || allGroups.length <= 9 ? allGroups : allGroups.slice(0, 7)
  const cats = []
  for (const g of groups) { const c = g.category || ''; if (!cats.includes(c)) cats.push(c) }
  const max = Math.max(...allGroups.map((g) => g.count), 1)
  return (
    <div className={embedded ? 'faq-embedded' : 'card'}>
      <div className="row between wrap" style={{ gap: 8, marginBottom: 6, marginTop: embedded ? 10 : 0, alignItems: 'center' }}>
        {embedded
          ? <p className="card-sub" style={{ margin: 0, flex: '1 1 260px' }}>Raggruppate per significato, anche se scritte con parole diverse. Saluti, ringraziamenti e domande fuori tema non sono in elenco.</p>
          : <h2 className="card-title" style={{ margin: 0 }}>Domande più frequenti</h2>}
        <select className="select sm" aria-label="Periodo delle domande frequenti" value={period} onChange={(e) => setPeriod(e.target.value)}>
          {PERIODS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
      </div>
      {!embedded && <p className="card-sub" style={{ marginTop: 6 }}>Domande dei visitatori raggruppate per significato, anche se scritte con parole diverse. Saluti, ringraziamenti e domande fuori tema non sono in elenco.</p>}
      {error && (
        <div className="callout danger small row between wrap" role="alert" style={{ gap: 8 }}>
          <span>Non sono riuscito a raggruppare le domande. Riprova tra poco.</span>
          <button type="button" className="btn sm" onClick={load}>Riprova</button>
        </div>
      )}
      {!data && !error && <p className="small secondary" role="status" style={{ margin: '4px 0' }}><span className="spinner" aria-hidden="true" /> Raggruppo le domande per significato: può richiedere qualche secondo.</p>}
      {data && !groups.length && <EmptyState icon="chat" title="Ancora nessuna domanda">Le domande ricorrenti dei visitatori compariranno qui.</EmptyState>}
      {data && groups.length > 0 && (
        <>
          {data.low && <div className="callout small" role="note" style={{ marginBottom: 10 }}>Dati ancora pochi ({data.conversations} {data.conversations === 1 ? 'conversazione' : 'conversazioni'} nel periodo): l’elenco è indicativo.</div>}
          {cats.map((c) => (
            <div key={c} style={{ marginBottom: 10 }}>
              {c && <div className="small" style={{ fontWeight: 600, color: 'var(--heading)', margin: '8px 0 4px' }}>{c}</div>}
              <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
                {groups.filter((g) => (g.category || '') === c).map((g) => (
                  <li key={g.id}>
                    <button type="button" className="faq-row" onClick={() => setOpen(g)} title="Vedi le conversazioni"
                      style={{ display: 'block', width: '100%', textAlign: 'left', padding: '6px 6px', borderRadius: 8, background: 'none', border: 0, cursor: 'pointer' }}>
                      <div className="row between" style={{ gap: 12, alignItems: 'baseline' }}>
                        <span className="small" style={{ minWidth: 0, fontWeight: 500, color: 'var(--text)' }}>{g.title}</span>
                        <span className="small secondary num" style={{ flex: 'none' }}>{g.count}{data.low ? '' : ` · ${String(g.pct).replace('.', ',')}%`}</span>
                      </div>
                      {/* with few data the bars would say little: the counts are enough */}
                      {!data.low && (
                        <div className="faq-bar" aria-hidden="true"><span style={{ width: `${(g.count / max) * 100}%` }} /></div>
                      )}
                      {(g.flags?.unanswered || g.flags?.referral || g.examples?.[0]) && (
                        <div className="row wrap" style={{ gap: 6, marginTop: 4 }}>
                          {g.flags?.unanswered && <span className="badge yellow">spesso senza risposta</span>}
                          {g.flags?.referral && <span className="badge muted">spesso rimandata agli uffici</span>}
                          {g.examples?.[0] && <span className="small muted" style={{ fontStyle: 'italic', minWidth: 0, overflowWrap: 'anywhere' }}>“{g.examples[0]}”</span>}
                        </div>
                      )}
                    </button>
                  </li>
                ))}
              </ol>
            </div>
          ))}
          {allGroups.length > 9 && (
            <button type="button" className="btn sm ghost" style={{ margin: '2px 0 8px' }} aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? 'Mostra meno' : `Mostra tutti i gruppi (${allGroups.length})`}
            </button>
          )}
          <div className="small muted" style={{ marginTop: 6 }}>
            {data.considered} domande considerate{data.excluded?.small_talk || data.excluded?.off_topic ? ` · escluse ${(data.excluded.small_talk || 0) + (data.excluded.off_topic || 0)} tra saluti, prove e domande fuori tema` : ''}
            {data.cached_at ? <> · calcolato {fmtDateTime(data.cached_at)}, si aggiorna da solo quando arrivano domande nuove</> : null}
          </div>
        </>
      )}
      <Modal open={!!open} title={open?.title || ''} onClose={() => setOpen(null)} width={720}>
        {open && (
          <>
            <div className="small secondary" style={{ marginBottom: 8 }}>
              {open.count} {open.count === 1 ? 'domanda' : 'domande'}{open.category ? ` · ${open.category}` : ''}{open.unanswered ? ` · ${open.unanswered} senza risposta` : ''}{open.referrals ? ` · ${open.referrals} rimandate agli uffici` : ''}
            </div>
            <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {(open.items || []).map((it, i) => (
                <li key={i} style={{ padding: '8px 0', borderTop: i ? '1px solid var(--border)' : 'none' }}>
                  <div className="small">{it.text}</div>
                  <div className="row between small muted" style={{ marginTop: 2 }}>
                    <span className="num">{fmtDateTime(it.created_at)}</span>
                    <Link to={`/clients/${client.id}/conversations?c=${it.conversation_id}`}>Apri la conversazione</Link>
                  </div>
                </li>
              ))}
            </ul>
            {open.count > (open.items || []).length && <div className="small muted" style={{ marginTop: 6 }}>Mostrate le prime {(open.items || []).length}.</div>}
          </>
        )}
      </Modal>
    </div>
  )
}
