import { useEffect, useMemo, useState } from 'react'
import { supabase, callFunction } from '../lib/supabase'
import { Spinner } from '../components/ui'

/**
 * "Lista d'attesa" (account settings, platform admins only: wa_admins). Requests left on the landing page while sign-up
 * is closed (wa_waitlist, migration 0035): see them, export them as CSV, send the invitation to register.
 * "Invia invito" creates a link valid 30 days (wa_waitlist_invite) and sends it (send-invite, mode 'waitlist'); when no
 * email can be sent the link is shown here to copy.
 */
const KIND = { business: 'Attività', agency: 'Agenzia' }
const PLAN = { free: 'Free', business: 'Business', 'agency-starter': 'Agency Starter', 'agency-pro': 'Agency Pro', 'agency-scale': 'Agency Scale' }
const FILTERS = [['all', 'Tutte'], ['waiting', 'In attesa'], ['invited', 'Invitate'], ['joined', 'Registrate']]

const fmt = (d) => (d ? new Date(d).toLocaleDateString('it-CH', { day: 'numeric', month: 'short', year: 'numeric' }) : '')
const stateOf = (r) => (r.joined_at ? 'joined' : r.invited_at ? 'invited' : 'waiting')

const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`
function downloadCsv(name, rows) {
  // BOM: Excel opens accents correctly
  const blob = new Blob(['﻿' + rows.map((r) => r.map(csvCell).join(';')).join('\r\n')], { type: 'text/csv;charset=utf-8' })
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 4000)
}

export default function WaitlistAdmin({ setToast }) {
  const [rows, setRows] = useState(null)
  const [error, setError] = useState('')
  const [filter, setFilter] = useState('all')
  const [busy, setBusy] = useState(null) // id being invited
  const [links, setLinks] = useState({}) // id → link to copy when the email could not be sent

  const load = async () => {
    const { data, error } = await supabase.from('wa_waitlist')
      .select('id,email,kind,business_name,plan,source,requests,created_at,invited_at,invite_expires_at,invite_sent_at,invite_channel,invite_error,joined_at')
      .order('created_at', { ascending: false }).limit(5000)
    if (error) { setError(/wa_waitlist|relation|schema cache/i.test(error.message) ? 'Manca la migrazione 0035 (lista d’attesa): eseguila su Supabase.' : error.message); setRows([]); return }
    setRows(data || [])
  }
  useEffect(() => { load() }, [])

  const counts = useMemo(() => {
    const c = { all: 0, waiting: 0, invited: 0, joined: 0 }
    for (const r of rows || []) { c.all++; c[stateOf(r)]++ }
    return c
  }, [rows])
  const shown = (rows || []).filter((r) => filter === 'all' || stateOf(r) === filter)

  const invite = async (r) => {
    setBusy(r.id)
    try {
      const { data, error } = await supabase.rpc('wa_waitlist_invite', { p_id: r.id })
      if (error) throw new Error(error.message)
      const link = data.target_existed ? `${window.location.origin}/login` : `${window.location.origin}/signup?invito=${data.token}`
      let res = null
      try { res = await callFunction('send-invite', { mode: 'waitlist', id: r.id, token: data.token }) } catch (e) { res = { sent: false, reason: e.message } }
      if (res?.sent) {
        setLinks((m) => { const n = { ...m }; delete n[r.id]; return n })
        setToast(`Invito inviato a ${r.email}`)
      } else {
        setLinks((m) => ({ ...m, [r.id]: link }))
        setToast('Email non inviata: copia il link e mandalo tu')
      }
    } catch (e) {
      setToast(e.message)
    }
    setBusy(null)
    load()
  }

  const copy = async (link) => {
    try { await navigator.clipboard.writeText(link); setToast('Link copiato') } catch { setToast('Copia non riuscita: seleziona il link a mano') }
  }

  const exportCsv = () => {
    const label = { waiting: 'In attesa', invited: 'Invitato', joined: 'Registrato' }
    downloadCsv(`sardesk_lista-attesa_${new Date().toISOString().slice(0, 10)}.csv`, [
      ['Email', 'Tipo', 'Nome attività', 'Piano', 'Da dove', 'Richieste', 'Data richiesta', 'Stato', 'Invitato il', 'Registrato il'],
      ...(rows || []).map((r) => [r.email, KIND[r.kind] || r.kind, r.business_name, PLAN[r.plan] || '', r.source, r.requests,
        r.created_at?.slice(0, 10), label[stateOf(r)], r.invited_at?.slice(0, 10), r.joined_at?.slice(0, 10)]),
    ])
  }

  return (
    <section className="card flush">
      <div className="pane-head" style={{ flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 18 }}>Lista d’attesa</h2>
          <p className="small secondary" style={{ margin: '4px 0 0' }}>Chi ha lasciato l’email sulla landing mentre la registrazione è chiusa. L’invito vale 30 giorni.</p>
        </div>
        <button className="btn sm" onClick={exportCsv} disabled={!rows?.length}>Esporta CSV</button>
      </div>
      {rows === null ? <Spinner /> : error ? (
        <div className="callout danger" role="alert" style={{ margin: 16 }}>{error}</div>
      ) : (
        <>
          <div style={{ padding: '0 16px 14px' }}>
            <div className="tabs" role="tablist" aria-label="Filtra le richieste">
              {FILTERS.map(([k, t]) => (
                <button key={k} type="button" role="tab" aria-selected={filter === k} className={`tab${filter === k ? ' active' : ''}`} onClick={() => setFilter(k)}>
                  {t} <span className="tnum">{counts[k]}</span>
                </button>
              ))}
            </div>
          </div>
          {shown.length === 0 ? (
            <p className="secondary" style={{ padding: '8px 16px 22px', margin: 0 }}>{counts.all ? 'Nessuna richiesta in questo filtro.' : 'Ancora nessuna richiesta.'}</p>
          ) : (
            <div className="table-scroll">
              <table className="table stack">
                <thead><tr><th>Email</th><th>Tipo</th><th>Piano</th><th>Richiesta</th><th>Stato</th><th className="col-actions"><span className="sr-only">Azioni</span></th></tr></thead>
                <tbody>
                  {shown.map((r) => {
                    const st = stateOf(r)
                    const expired = st === 'invited' && r.invite_expires_at && new Date(r.invite_expires_at) <= new Date()
                    return (
                      <tr key={r.id}>
                        <td className="cell-main">
                          <span style={{ fontWeight: 600, color: 'var(--heading)', overflowWrap: 'anywhere' }}>{r.email}</span>
                          {r.business_name && <div className="small secondary">{r.business_name}</div>}
                          {links[r.id] && (
                            <div className="row wrap" style={{ gap: 6, marginTop: 6 }}>
                              <code className="small" style={{ overflowWrap: 'anywhere' }}>{links[r.id]}</code>
                              <button className="btn sm" onClick={() => copy(links[r.id])}>Copia link</button>
                            </div>
                          )}
                        </td>
                        <td data-label="Tipo">{KIND[r.kind] || r.kind}</td>
                        <td data-label="Piano">{PLAN[r.plan] || <span className="muted">Non deciso</span>}</td>
                        <td className="mono nowrap" data-label="Richiesta">{fmt(r.created_at)}{r.requests > 1 && <div className="small muted">{r.requests} volte</div>}</td>
                        <td data-label="Stato">
                          {st === 'joined' && <span className="badge green">Registrato</span>}
                          {st === 'invited' && (expired
                            ? <span className="badge muted">Invito scaduto</span>
                            : <span className="badge blue" title={r.invite_error || undefined}>Invitato il {fmt(r.invited_at)}{!r.invite_sent_at ? ' · email non inviata' : ''}</span>)}
                          {st === 'waiting' && <span className="badge muted">In attesa</span>}
                        </td>
                        <td className={st === 'joined' ? 'col-actions hide-stack' : 'col-actions'}>
                          {st !== 'joined' && (
                            <button className={`btn sm${st === 'waiting' ? ' primary' : ''}`} disabled={busy === r.id} onClick={() => invite(r)}>
                              {busy === r.id ? 'Invio…' : st === 'waiting' ? 'Invia invito' : 'Invia di nuovo'}
                            </button>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  )
}
