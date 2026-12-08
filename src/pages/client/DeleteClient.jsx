import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase, callFunction, callCrawler, fetchAll } from '../../lib/supabase'
import { ConfirmModal } from '../../components/ui'
import { useAuth } from '../../lib/auth'
import { standaloneUrl } from '../../lib/brand'

/** Owner or admin of the client's organization (clients without organization: the old platform admins). */
export function useCanDeleteClient(client) {
  const { memberships, isOrgAdmin } = useAuth()
  if (!client?.org_id) return isOrgAdmin
  return ['owner', 'admin'].includes(memberships.find((m) => m.org_id === client.org_id)?.role)
}

const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`
function downloadCsv(name, rows) {
  // BOM: Excel opens accents and symbols correctly
  const blob = new Blob(['﻿' + rows.map((r) => r.map(csvCell).join(';')).join('\r\n')], { type: 'text/csv;charset=utf-8' })
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 4000)
}

/** "Scarica i dati": every conversation (one row per message) and every report, as two CSV files. */
export async function downloadClientData(client) {
  const { data: convs, error } = await fetchAll(() => supabase.from('wa_conversations').select('id,created_at,channel,status,visitor_label,lead_name,lead_email,lead_phone,page_url').eq('client_id', client.id).order('created_at').order('id'))
  if (error) throw new Error(error.message)
  const byId = Object.fromEntries((convs || []).map((c) => [c.id, c]))
  const msgs = []
  const ids = (convs || []).map((c) => c.id)
  for (let i = 0; i < ids.length; i += 80) {
    const { data, error: e2 } = await fetchAll(() => supabase.from('wa_messages').select('conversation_id,created_at,role,content').in('conversation_id', ids.slice(i, i + 80)).order('created_at').order('id'))
    if (e2) throw new Error(e2.message)
    msgs.push(...(data || []))
  }
  msgs.sort((a, b) => (a.conversation_id === b.conversation_id ? a.created_at.localeCompare(b.created_at) : (byId[a.conversation_id]?.created_at || '').localeCompare(byId[b.conversation_id]?.created_at || '')))
  const who = { user: 'Visitatore', assistant: 'Assistente', human: 'Operatore' }
  downloadCsv(`${client.slug}_conversazioni.csv`, [
    ['Conversazione', 'Inizio conversazione', 'Canale', 'Stato', 'Visitatore', 'Nome', 'Email', 'Telefono', 'Pagina', 'Data messaggio', 'Chi scrive', 'Testo'],
    ...msgs.map((m) => { const c = byId[m.conversation_id] || {}; return [m.conversation_id, c.created_at, c.channel, c.status, c.visitor_label, c.lead_name, c.lead_email, c.lead_phone, c.page_url, m.created_at, who[m.role] || m.role, m.content] }),
  ])
  const { data: reports, error: e3 } = await fetchAll(() => supabase.from('wa_reports').select('id,created_at,period_start,period_end,subject,status,body_md,content').eq('client_id', client.id).order('created_at').order('id'))
  if (e3) throw new Error(e3.message)
  downloadCsv(`${client.slug}_report.csv`, [
    ['Creato il', 'Dal', 'Al', 'Titolo', 'Stato', 'Testo', 'Contenuto completo (JSON)'],
    ...(reports || []).map((r) => [r.created_at, r.period_start, r.period_end, r.subject, r.status, r.body_md, r.content ? JSON.stringify(r.content) : '']),
  ])
  return { messages: msgs.length, conversations: ids.length, reports: (reports || []).length }
}

const n = (x, one, many) => (x === 1 ? `1 ${one}` : `${(x || 0).toLocaleString('it-IT')} ${many}`)

/** "Zona pericolosa" at the foot of the client's settings: "Elimina cliente" (owner and admin only). */
export function DangerZone({ client, reload, setToast }) {
  const can = useCanDeleteClient(client)
  const [open, setOpen] = useState(false)
  if (!can) return null
  return (
    <section className="danger-zone" aria-labelledby="danger-h">
      <h3 id="danger-h">Zona pericolosa</h3>
      <div className="row between wrap" style={{ gap: 12 }}>
        <p className="small secondary" style={{ margin: 0, maxWidth: '62ch' }}>
          Elimina {client.name} con tutte le conversazioni, le pagine, i documenti, i report e il portale. Non si può annullare:
          se vuoi solo fermare l’assistente, mettilo in pausa.
        </p>
        <button type="button" className="btn danger" onClick={() => setOpen(true)}>Elimina cliente</button>
      </div>
      <DeleteClientModal open={open} client={client} onClose={() => setOpen(false)} reload={reload} setToast={setToast} />
    </section>
  )
}

function DeleteClientModal({ open, client, onClose, reload, setToast }) {
  const navigate = useNavigate()
  const [sum, setSum] = useState(null) // summary from wa_client_deletion_summary · { error } when unavailable
  const [busy, setBusy] = useState('') // '' | 'pause' | 'download'
  const [done, setDone] = useState('')
  useEffect(() => {
    if (!open) return
    setSum(null); setDone('')
    supabase.rpc('wa_client_deletion_summary', { p_client: client.id }).then(({ data, error }) => {
      if (error) setSum({ error: /wa_client_deletion_summary|schema cache|does not exist/i.test(error.message) ? 'Manca la migrazione 0034_client_deletion.sql nel database: eseguila e riprova.' : error.message })
      else setSum(data)
    })
  }, [open, client.id])

  const pause = async () => {
    setBusy('pause')
    const { error } = await supabase.from('wa_clients').update({ status: 'paused' }).eq('id', client.id)
    setBusy('')
    if (error) return setToast(error.message)
    onClose(); await reload?.(); setToast(`${client.name} è in pausa: l’assistente non risponde più, i dati restano`)
  }
  const download = async () => {
    setBusy('download')
    try { const r = await downloadClientData(client); setDone(`Scaricati: ${n(r.conversations, 'conversazione', 'conversazioni')} (${n(r.messages, 'messaggio', 'messaggi')}) e ${n(r.reports, 'report', 'report')}.`) } catch (e) { setToast(`Download non riuscito: ${e.message}`) }
    setBusy('')
  }
  const remove = async () => {
    if (sum?.error) throw new Error(sum.error)
    // a crawl still running for this client would only fail page by page: stop it first (best effort)
    try { await callCrawler('/crawl/control', { client_id: client.id, action: 'stop' }) } catch { /* nothing running, or crawler unreachable */ }
    const r = await callFunction('account', { action: 'delete_client', client_id: client.id, confirm: client.name })
    const msg = `${client.name} eliminato${r?.files?.failed ? ' (alcuni file non sono stati rimossi: riprova più tardi dalle impostazioni dello storage)' : ''}`
    navigate('/clients', { replace: true, state: { toast: msg } })
  }

  const portal = sum?.portal
  const items = sum && !sum.error ? [
    [n(sum.conversations, 'conversazione', 'conversazioni'), sum.messages ? `${n(sum.messages, 'messaggio', 'messaggi')}${sum.leads ? `, ${n(sum.leads, 'contatto raccolto', 'contatti raccolti')}` : ''}` : ''],
    [n(sum.pages, 'pagina indicizzata', 'pagine indicizzate'), sum.chunks ? `${n(sum.chunks, 'sezione di contenuto', 'sezioni di contenuto')} che l’assistente usa per rispondere` : ''],
    [n(sum.documents, 'documento', 'documenti'), sum.manual ? `più ${n(sum.manual, 'contenuto scritto a mano', 'contenuti scritti a mano')} (FAQ e testi)` : ''],
    [n(sum.reports, 'report', 'report'), ''],
    [portal ? `Il portale cliente${portal.enabled ? ' (attivo)' : ''}` : 'Nessun portale cliente', portal ? [portal.has_login && 'l’accesso del cliente (utente e password)', sum.portal_sessions && n(sum.portal_sessions, 'sessione aperta', 'sessioni aperte'), sum.portal_suggestions && n(sum.portal_suggestions, 'suggerimento', 'suggerimenti')].filter(Boolean).join(', ') : ''],
    [n(sum.files, 'immagine o file caricato', 'immagini e file caricati'), 'loghi, copertine, avatar, documenti'],
    [sum.telegram || sum.whatsapp ? `Canali collegati: ${[sum.telegram && 'Telegram', sum.whatsapp && 'WhatsApp'].filter(Boolean).join(' e ')}` : 'Nessun canale collegato (Telegram, WhatsApp)', sum.telegram || sum.whatsapp ? 'smettono di rispondere' : ''],
  ] : []

  return (
    <ConfirmModal open={open} title={`Eliminare ${client.name}?`} confirmLabel="Elimina definitivamente" typeToConfirm={client.name}
      typeLabel={<>Per confermare scrivi il nome del cliente: <b>{client.name}</b></>} onConfirm={remove} onClose={onClose}>
      <p style={{ marginTop: 0 }}>Verrà cancellato in modo definitivo, senza possibilità di recupero:</p>
      {!sum ? <p className="small secondary">Conto cosa c’è…</p> : sum.error ? <div className="callout danger small">{sum.error}</div> : (
        <ul className="delete-list">
          {items.map(([a, b]) => <li key={a}><b>{a}</b>{b ? <span className="secondary"> · {b}</span> : null}</li>)}
        </ul>
      )}
      <div className="callout warn small" style={{ margin: '12px 0 0' }}>
        <b>Il widget installato sul sito del cliente smette di funzionare</b>: il riquadro della chat non risponderà più finché non togli il codice dal sito.
        Smettono di funzionare anche il link pubblico della chat (<span className="mono">{standaloneUrl(client.slug)}</span>){portal ? ' e il portale cliente' : ''}.
        {sum?.collaborators > 0 ? <> {n(sum.collaborators, 'collaboratore perde', 'collaboratori perdono')} l’accesso a questo cliente.</> : null}
      </div>
      <div className="delete-alts">
        <div>
          <b>Vuoi solo fermarlo?</b>
          <span className="small secondary">In pausa l’assistente non risponde, ma conversazioni, pagine e report restano e puoi riattivarlo quando vuoi.</span>
        </div>
        <button type="button" className="btn sm" disabled={!!busy} onClick={pause}>{busy === 'pause' ? 'Metto in pausa…' : 'Metti in pausa'}</button>
      </div>
      <div className="delete-alts">
        <div>
          <b>Prima di eliminare, scarica i dati</b>
          <span className="small secondary">{done || 'Conversazioni (un messaggio per riga) e report, in due file CSV che si aprono con Excel.'}</span>
        </div>
        <button type="button" className="btn sm" disabled={!!busy} onClick={download}>{busy === 'download' ? 'Preparo i file…' : 'Scarica i dati'}</button>
      </div>
    </ConfirmModal>
  )
}
