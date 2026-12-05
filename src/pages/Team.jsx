import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { supabase, callFunction } from '../lib/supabase'
import { useAuth, ROLE_LABEL } from '../lib/auth'
import { APP_URL } from '../lib/brand'
import { Modal, ConfirmModal, Toast, useToast, EmptyState, Spinner } from '../components/ui'
import { fmtDate, fmtDateTime } from '../lib/utils'

/**
 * Team of the organization in use.
 *  - owner / admin: members and roles, clients assigned to each collaborator, pending invites, new invites (admin or collaborator).
 *  - collaborator: can only invite other collaborators on clients assigned to them, and see / revoke their own invites.
 * Every change goes through database functions (migrations 0006, 0014) that enforce the same rules server side.
 * Leaving and removal (0014): owner / admin remove members (an admin never the owner), anyone but the owner can leave;
 * the owner passes ownership to another member or deletes the organization (function "account", with typed name).
 */
const inviteLink = (token) => `${APP_URL}/invite/${token}`
const errMsg = (e) => e?.message || 'Operazione non riuscita'

export default function Team() {
  const { org, role, isOrgAdmin, session, legacy, refresh } = useAuth()
  const navigate = useNavigate()
  const isOwner = role === 'owner'
  const [confirm, setConfirm] = useState(null) // { kind: 'remove' | 'leave' | 'transfer' | 'delete', member? }
  const [nextOwner, setNextOwner] = useState('')
  const [members, setMembers] = useState(null)
  const [assign, setAssign] = useState([])
  const [invites, setInvites] = useState(null)
  const [clients, setClients] = useState([])
  const [toast, setToast] = useToast()
  const [inviteOpen, setInviteOpen] = useState(false)
  const [link, setLink] = useState(null) // { email, token, emailed }
  const [editAssign, setEditAssign] = useState(null) // member
  const [orgName, setOrgName] = useState(org?.name || '')

  const load = async () => {
    if (!org?.id) return
    const [{ data: cs }, { data: inv }] = await Promise.all([
      supabase.from('wa_clients').select('id,name').eq('org_id', org.id).order('name'),
      supabase.from('wa_invites').select('*').eq('org_id', org.id).order('created_at', { ascending: false }).limit(60),
    ])
    setClients(cs || []); setInvites(inv || [])
    if (isOrgAdmin) {
      const [{ data: ms }, { data: as }, names] = await Promise.all([
        supabase.from('wa_org_members').select('user_id, role, email, created_at').eq('org_id', org.id).order('created_at'),
        supabase.from('wa_client_assignments').select('client_id, user_id').eq('org_id', org.id),
        // first / last name from each account (migration 0013); without it the email is shown, as before
        supabase.rpc('wa_org_member_names', { p_org: org.id }).then((r) => (r.error ? [] : r.data || [])),
      ])
      const nameOf = Object.fromEntries(names.map((n) => [n.user_id, [n.first_name, n.last_name].filter(Boolean).join(' ') || n.full_name || '']))
      const order = { owner: 0, admin: 1, collaborator: 2 }
      setMembers((ms || []).map((m) => ({ ...m, name: nameOf[m.user_id] || '' })).sort((a, b) => order[a.role] - order[b.role])); setAssign(as || [])
    }
  }
  useEffect(() => { setOrgName(org?.name || ''); load() }, [org?.id, isOrgAdmin])

  const clientName = useMemo(() => Object.fromEntries(clients.map((c) => [c.id, c.name])), [clients])
  const assignedTo = (uid) => assign.filter((a) => a.user_id === uid).map((a) => a.client_id)

  const rpc = async (fn, args, done) => {
    const { error } = await supabase.rpc(fn, args)
    if (error) return setToast(errMsg(error))
    if (done) setToast(done)
    load()
  }

  // after creating / renewing: deliver it (send-invite function) and always show the link as a fallback
  const showLink = async (inv, email, existing) => {
    setLink({ email, token: inv.token, existing, result: null })
    let result
    try { result = await callFunction('send-invite', { invite_id: inv.id, token: inv.token }) } catch (e) { result = { sent: false, missing: true, reason: e.message } }
    setLink((l) => (l && l.token === inv.token ? { ...l, result } : l))
    load()
  }
  const renew = async (inv) => {
    const { data, error } = await supabase.rpc('wa_renew_invite', { p_invite: inv.id, p_days: 7 })
    if (error) return setToast(errMsg(error))
    load(); showLink(data, inv.email, inv.target_existed)
  }

  const saveOrgName = async () => {
    const name = orgName.trim()
    if (!name || name === org.name) return
    const { error } = await supabase.from('wa_organizations').update({ name }).eq('id', org.id)
    if (error) return setToast(errMsg(error))
    setToast('Nome aggiornato'); refresh()
  }

  if (legacy) {
    return (
      <div className="page">
        <div className="page-head"><div><h1>Team</h1></div></div>
        <div className="callout warn">Il team si attiva dopo la migrazione <span className="mono">0006_organizations.sql</span> (vedi README). Fino ad allora l’accesso resta quello di prima.</div>
      </div>
    )
  }
  if (!org) return <Spinner />

  const list = invites || []
  const pendingCount = list.filter((i) => inviteStatus(i).key.startsWith('pending')).length

  return (
    <div className="page">
      <Toast msg={toast} />
      <div className="page-head">
        <div>
          {org?.name && <nav className="crumbs" aria-label="Percorso"><Link to="/">Organizzazioni</Link> <span aria-hidden="true">/</span> {org.name}</nav>}
          <h1>Team</h1>
          <p className="lead" style={{ margin: '6px 0 0' }}>
            {isOrgAdmin ? `Chi lavora in ${org.name}, con quale ruolo e su quali clienti.` : 'Puoi invitare altri collaboratori sui clienti che ti sono assegnati.'}
          </p>
        </div>
        <button className="btn primary" onClick={() => setInviteOpen(true)} disabled={!isOrgAdmin && !clients.length}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
          {isOrgAdmin ? 'Invita' : 'Invita un collaboratore'}
        </button>
      </div>

      <div className="col" style={{ gap: 16 }}>
        {isOrgAdmin && (
          <div className="card flush">
            <div className="pane-head"><span className="section-label">Membri{members ? ` (${members.length})` : ''}</span></div>
            {members === null ? <Spinner /> : (
              <div className="table-scroll">
              <table className="table stack">
                <thead><tr><th>Persona</th><th style={{ width: 190 }}>Ruolo</th><th>Clienti</th><th>Dal</th><th className="col-actions"><span className="sr-only">Azioni</span></th></tr></thead>
                <tbody>
                  {members.map((m) => {
                    const mine = m.user_id === session.user.id
                    const ids = assignedTo(m.user_id)
                    return (
                      <tr key={m.user_id}>
                        <td className="cell-main">
                          <span style={{ fontWeight: 600, color: 'var(--heading)' }}>{m.name || (m.email ? m.email.split('@')[0] : m.user_id.slice(0, 8))}</span>{mine && <span className="small muted"> (tu)</span>}
                          {m.email && <div className="small secondary">{m.email}</div>}
                        </td>
                        <td data-label="Ruolo">
                          {m.role === 'owner' ? <span className="badge green">Owner</span> : (
                            <select className="select" aria-label={`Ruolo di ${m.email}`} value={m.role} style={{ padding: '6px 30px 6px 10px', fontSize: 13 }}
                              onChange={(e) => rpc('wa_set_member_role', { p_org: org.id, p_user: m.user_id, p_role: e.target.value }, 'Ruolo aggiornato')}>
                              <option value="admin">Amministratore</option><option value="collaborator">Collaboratore</option>
                            </select>
                          )}
                        </td>
                        <td data-label="Clienti">
                          {m.role === 'collaborator' ? (
                            <button className="btn sm" onClick={() => setEditAssign(m)} title={ids.map((id) => clientName[id]).filter(Boolean).join(', ')}>
                              {ids.length ? `${ids.length} ${ids.length === 1 ? 'cliente' : 'clienti'}` : 'Nessuno'} · Modifica
                            </button>
                          ) : <span className="small muted">Tutti</span>}
                        </td>
                        <td className="mono nowrap" data-label="Dal">{fmtDate(m.created_at)}</td>
                        <td className={m.role !== 'owner' && !mine ? 'col-actions' : 'col-actions hide-stack'}>
                          {m.role !== 'owner' && !mine && (
                            <div className="row">
                              <button className="btn sm danger" onClick={() => setConfirm({ kind: 'remove', member: m })}>Rimuovi</button>
                            </div>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
              </div>
            )}
          </div>
        )}

        <div className="card flush">
          <div className="pane-head"><span className="section-label">{isOrgAdmin ? 'Inviti' : 'I tuoi inviti'}{pendingCount ? ` (${pendingCount} in sospeso)` : ''}</span></div>
          {invites === null ? <Spinner /> : list.length === 0 ? (
            <EmptyState icon="people" title="Nessun invito">Gli inviti che crei compaiono qui con il loro stato: inviato, in attesa, accettato, rifiutato, scaduto o revocato.</EmptyState>
          ) : (
            <div className="table-scroll">
            <table className="table stack">
              <thead><tr><th>Email</th><th>Ruolo</th><th>Clienti</th><th>Stato</th><th>Scadenza</th><th className="col-actions"><span className="sr-only">Azioni</span></th></tr></thead>
              <tbody>
                {list.map((i) => {
                  const st = inviteStatus(i)
                  const open = st.key.startsWith('pending')
                  return (
                    <tr key={i.id} style={{ opacity: open ? 1 : 0.65 }}>
                      <td className="cell-main" style={{ fontWeight: 600, color: 'var(--heading)' }}>{i.email}</td>
                      <td data-label="Ruolo">{ROLE_LABEL[i.role]}</td>
                      <td data-label="Clienti" className="small secondary">{i.role === 'admin' ? 'Tutti' : (i.client_ids || []).map((id) => clientName[id]).filter(Boolean).join(', ') || '–'}</td>
                      <td data-label="Stato"><span className={`badge ${st.cls}`} title={st.hint}>{st.label}</span>{i.email_error && open ? <div className="small muted" style={{ marginTop: 4 }}>Email: {i.email_error}</div> : null}</td>
                      <td className="mono nowrap" data-label="Scadenza">{fmtDateTime(i.expires_at)}</td>
                      <td className={open || st.key === 'expired' ? 'col-actions' : 'col-actions hide-stack'}>
                        <div className="row">
                          {(open || st.key === 'expired') && <button className="btn sm" onClick={() => renew(i)}>{st.key === 'expired' ? 'Rinnova' : 'Nuovo link'}</button>}
                          {open && <button className="btn sm danger" onClick={() => rpc('wa_revoke_invite', { p_invite: i.id }, 'Invito revocato')}>Revoca</button>}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            </div>
          )}
          <div className="hint" style={{ padding: '0 18px 14px' }}>Per sicurezza il link si vede solo quando lo crei: se l’hai perso, genera un nuovo link (quello vecchio smette di funzionare).</div>
        </div>

        {isOrgAdmin && (
          <div className="card">
            <div className="card-title">Organizzazione</div>
            <div className="grid2">
              <div className="field" style={{ gridColumn: '1 / -1', maxWidth: 520 }}>
                <label className="label" htmlFor="org-name">Nome</label>
                <div className="row"><input id="org-name" className="input" value={orgName} onChange={(e) => setOrgName(e.target.value)} />
                  <button className="btn" disabled={!orgName.trim() || orgName.trim() === org.name} onClick={saveOrgName}>Salva</button></div>
              </div>
            </div>
          </div>
        )}
        {isOrgAdmin && <ManagerBrandCard org={org} setToast={setToast} onSaved={refresh} />}
      </div>

      <MembershipCard org={org} isOwner={isOwner} members={members} nextOwner={nextOwner} setNextOwner={setNextOwner} setConfirm={setConfirm} />

      <TeamConfirm confirm={confirm} org={org} clientCount={clients.length} onClose={() => setConfirm(null)}
        onDone={async (kind, msg) => {
          setConfirm(null); setToast(msg)
          if (kind === 'remove') return load()
          if (kind === 'transfer') { setNextOwner(''); await refresh(); return load() }
          await refresh(); navigate('/') // left or deleted: back to "Le tue organizzazioni"
        }} />

      <InviteModal open={inviteOpen} onClose={() => setInviteOpen(false)} org={org} isOrgAdmin={isOrgAdmin} clients={clients} setToast={setToast}
        onCreated={(inv, email) => { setInviteOpen(false); load(); showLink(inv, email, inv.target_existed) }} />
      <AssignModal member={editAssign} onClose={() => setEditAssign(null)} clients={clients} current={editAssign ? assignedTo(editAssign.user_id) : []}
        onSave={async (ids) => { await rpc('wa_set_client_assignments', { p_org: org.id, p_user: editAssign.user_id, p_client_ids: ids }, 'Clienti aggiornati'); setEditAssign(null) }} />
      <LinkModal link={link} onClose={() => setLink(null)} setToast={setToast} />
    </div>
  )
}

/**
 * Invite status for the Team page. "pending" splits by path: account to create (email sent by Supabase → joins by
 * itself) vs existing account (waits for Accept in the app).
 */
function inviteStatus(i) {
  if (i.accepted_at) return { key: 'accepted', label: 'Accettato', cls: 'green' }
  if (i.declined_at) return { key: 'declined', label: 'Rifiutato', cls: 'muted' }
  if (i.revoked_at) return { key: 'revoked', label: 'Revocato', cls: 'muted' }
  if (new Date(i.expires_at) <= new Date()) return { key: 'expired', label: 'Scaduto', cls: 'red' }
  if (i.target_existed) return { key: 'pending-accept', label: 'In attesa di accettazione', cls: 'yellow', hint: 'Ha già un account: vede l’invito nell’app e deve accettarlo' }
  if (i.email_sent_at) return { key: 'pending-sent', label: 'Inviato', cls: 'yellow', hint: 'Email d’invito inviata: entra da sola quando conferma l’account' }
  return { key: 'pending-link', label: 'Da consegnare', cls: 'yellow', hint: 'Email non partita: manda il link a mano' }
}

const memberName = (m) => m?.name || (m?.email ? m.email.split('@')[0] : 'questo membro')

/**
 * Bottom of the Team page: leave the organization (anyone but the owner); for the owner, pass ownership to another
 * member and delete the organization.
 */
function MembershipCard({ org, isOwner, members, nextOwner, setNextOwner, setConfirm }) {
  const others = (members || []).filter((m) => m.role !== 'owner')
  return (
    <div className="card danger-card" style={{ marginTop: 16 }}>
      <div className="card-title">{isOwner ? 'Proprietà e uscita' : 'La tua partecipazione'}</div>
      {!isOwner && (
        <div className="danger-row">
          <div>
            <b>Lascia {org.name}</b>
            <div className="small secondary">Perdi subito l’accesso ai clienti di questa organizzazione. Il tuo account e le altre organizzazioni restano. Per rientrare servirà un nuovo invito.</div>
          </div>
          <button className="btn danger" onClick={() => setConfirm({ kind: 'leave' })}>Lascia l’organizzazione</button>
        </div>
      )}
      {isOwner && (
        <>
          <div className="danger-row">
            <div>
              <b>Passa la proprietà</b>
              <div className="small secondary">Un altro membro diventa titolare e tu resti nel team come amministratore. Serve anche per lasciare l’organizzazione o eliminare il tuo account.</div>
              {members && !others.length && <div className="small muted" style={{ marginTop: 6 }}>Non ci sono altri membri: invita qualcuno nel team per potergli passare la proprietà.</div>}
            </div>
            {others.length > 0 && (
              <div className="row wrap" style={{ gap: 8, flex: '0 1 auto' }}>
                <select className="select" aria-label="Nuovo titolare" value={nextOwner} onChange={(e) => setNextOwner(e.target.value)} style={{ width: 'auto', minWidth: 200, maxWidth: '100%' }}>
                  <option value="">Scegli un membro…</option>
                  {others.map((m) => <option key={m.user_id} value={m.user_id}>{memberName(m)}{m.email && m.name ? ` (${m.email})` : ''}</option>)}
                </select>
                <button className="btn" disabled={!nextOwner} onClick={() => setConfirm({ kind: 'transfer', member: others.find((m) => m.user_id === nextOwner) })}>Passa la proprietà</button>
              </div>
            )}
          </div>
          <div className="danger-row">
            <div>
              <b>Lascia {org.name}</b>
              <div className="small secondary">Sei il titolare: per uscire passa prima la proprietà a un altro membro, oppure elimina l’organizzazione.</div>
            </div>
          </div>
          <div className="danger-row">
            <div>
              <b>Elimina l’organizzazione</b>
              <div className="small secondary">Elimina per sempre {org.name} con tutti i suoi clienti, documenti e conversazioni. I membri perdono l’accesso.</div>
            </div>
            <button className="btn danger" onClick={() => setConfirm({ kind: 'delete' })}>Elimina l’organizzazione</button>
          </div>
        </>
      )}
    </div>
  )
}

/** Confirmation dialogs of the Team page; each runs the matching server-side function. */
function TeamConfirm({ confirm, org, clientCount, onClose, onDone }) {
  const m = confirm?.member
  const call = async (fn, args) => { const { error } = await supabase.rpc(fn, args); if (error) throw new Error(errMsg(error)) }
  const cfg = !confirm ? null : {
    remove: {
      title: 'Rimuovere dal team?', label: 'Rimuovi',
      body: <><p><b>{memberName(m)}</b>{m?.email && m?.name ? ` (${m.email})` : ''} esce da {org?.name} e perde subito l’accesso, insieme ai clienti che gli erano assegnati.</p><p className="small secondary">Il suo account resta: potrai invitarlo di nuovo.</p></>,
      run: async () => { await call('wa_remove_member', { p_org: org.id, p_user: m.user_id }); onDone('remove', 'Membro rimosso') },
    },
    leave: {
      title: `Lasciare ${org?.name}?`, label: 'Lascia l’organizzazione',
      body: <p>Perdi subito l’accesso a {org?.name} e ai suoi clienti. Il tuo account resta. Per rientrare servirà un nuovo invito.</p>,
      run: async () => { await call('wa_leave_org', { p_org: org.id }); onDone('leave', `Hai lasciato ${org.name}`) },
    },
    transfer: {
      title: 'Passare la proprietà?', label: 'Passa la proprietà', danger: false,
      body: <><p><b>{memberName(m)}</b> diventa titolare di {org?.name}: potrà gestire il team, passare a sua volta la proprietà ed eliminare l’organizzazione.</p><p>Tu resti nel team come <b>amministratore</b>. Solo il nuovo titolare potrà ridarti la proprietà.</p></>,
      run: async () => { await call('wa_transfer_ownership', { p_org: org.id, p_user: m.user_id }); onDone('transfer', 'Proprietà passata') },
    },
    delete: {
      title: `Eliminare ${org?.name}?`, label: 'Elimina per sempre', type: org?.name,
      typeLabel: <>Per confermare scrivi il nome dell’organizzazione: <b>{org?.name}</b></>,
      body: <>
        <div className="callout danger" style={{ marginBottom: 12 }}><b>Non si può annullare.</b> Verranno eliminati per sempre:</div>
        <ul>
          <li>{clientCount === 1 ? '1 cliente' : `${clientCount} clienti`} con i loro assistenti e widget</li>
          <li>tutti i documenti, le pagine indicizzate e i file caricati</li>
          <li>tutte le conversazioni, i report e le statistiche</li>
          <li>il team e gli inviti: i membri perdono subito l’accesso (i loro account restano)</li>
        </ul>
      </>,
      run: async () => {
        const r = await callFunction('account', { action: 'delete_org', org_id: org.id, confirm: org.name })
        onDone('delete', r?.files?.failed ? `${org.name} eliminata (alcuni file non sono stati rimossi)` : `${org.name} eliminata`)
      },
    },
  }[confirm.kind]
  return (
    <ConfirmModal open={!!cfg} title={cfg?.title} confirmLabel={cfg?.label} danger={cfg?.danger !== false}
      typeToConfirm={cfg?.type} typeLabel={cfg?.typeLabel} onConfirm={cfg?.run || (async () => {})} onClose={onClose}>
      {cfg?.body}
    </ConfirmModal>
  )
}

function ClientChecklist({ clients, value, onChange }) {
  const set = new Set(value)
  if (!clients.length) return <div className="hint">Nessun cliente disponibile.</div>
  return (
    <div className="table-wrap" style={{ maxHeight: 240, padding: 6 }}>
      {clients.map((c) => (
        <label key={c.id} className="row" style={{ gap: 10, padding: '7px 8px', cursor: 'pointer', borderRadius: 8 }}>
          <input type="checkbox" className="checkbox" checked={set.has(c.id)} onChange={() => { set.has(c.id) ? set.delete(c.id) : set.add(c.id); onChange([...set]) }} />
          <span>{c.name}</span>
        </label>
      ))}
    </div>
  )
}

function InviteModal({ open, onClose, org, isOrgAdmin, clients, onCreated, setToast }) {
  const [f, setF] = useState({ email: '', role: 'collaborator', clients: [], days: 7 })
  const [busy, setBusy] = useState(false)
  const [mail, setMail] = useState(null) // { resend: boolean } | { missing: true }
  const [who, setWho] = useState({ email: '', kind: null }) // kind: checking | member | existing | new | unknown
  const timer = useRef(null)
  const preview = async (raw) => {
    const email = raw.trim().toLowerCase()
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return setWho({ email, kind: null })
    setWho({ email, kind: 'checking' })
    const { data, error } = await supabase.rpc('wa_invite_preview', { p_org: org.id, p_email: email })
    setWho((w) => (w.email === email ? { email, kind: error ? 'unknown' : data } : w))
  }
  useEffect(() => {
    if (!open) return
    setF({ email: '', role: 'collaborator', clients: [], days: 7 }); setWho({ email: '', kind: null })
    callFunction('send-invite', { mode: 'status' }).then(setMail, () => setMail({ missing: true }))
  }, [open])
  const submit = async (e) => {
    e.preventDefault()
    if (f.role === 'collaborator' && !f.clients.length) return setToast('Scegli almeno un cliente')
    setBusy(true)
    const { data, error } = await supabase.rpc('wa_create_invite', { p_org: org.id, p_email: f.email.trim(), p_role: f.role, p_client_ids: f.role === 'admin' ? [] : f.clients, p_days: Number(f.days) })
    setBusy(false)
    if (error) return setToast(errMsg(error))
    onCreated(data, f.email.trim().toLowerCase())
  }
  return (
    <Modal open={open} title={isOrgAdmin ? 'Invita nel team' : 'Invita un collaboratore'} onClose={onClose}>
      <form onSubmit={submit}>
        <div className="field"><label className="label" htmlFor="inv-email">Email</label>
          <input id="inv-email" className="input" type="email" required autoFocus value={f.email} placeholder="nome@azienda.it"
            onChange={(e) => { setF({ ...f, email: e.target.value }); clearTimeout(timer.current); const v = e.target.value; timer.current = setTimeout(() => preview(v), 600) }}
            onBlur={(e) => { clearTimeout(timer.current); preview(e.target.value) }} />
          <div aria-live="polite">
            {who.kind === 'checking' && <div className="hint">Controllo…</div>}
            {who.kind === 'member' && <div className="hint" style={{ color: 'var(--danger)' }}>Fa già parte dell’organizzazione.</div>}
            {who.kind === 'existing' && <div className="hint" style={{ color: 'var(--heading)' }}>Ha già un account: vedrà l’invito dentro Sardesk dopo l’accesso. Non partirà un’email di iscrizione.</div>}
            {who.kind === 'new' && <div className="hint" style={{ color: 'var(--heading)' }}>Non ha ancora un account: partirà l’email di iscrizione e, confermato l’indirizzo, entrerà da sola.</div>}
            {(!who.kind || who.kind === 'unknown') && <div className="hint">La persona dovrà accedere (o registrarsi) con questo indirizzo.</div>}
          </div></div>
        {isOrgAdmin && (
          <div className="field"><span className="label">Ruolo</span>
            <div className="tabs" role="radiogroup" aria-label="Ruolo">
              {[['collaborator', 'Collaboratore'], ['admin', 'Amministratore']].map(([k, l]) => (
                <button key={k} type="button" role="radio" aria-checked={f.role === k} className={`tab ${f.role === k ? 'active' : ''}`} onClick={() => setF({ ...f, role: k })}>{l}</button>
              ))}
            </div>
            <div className="hint">{f.role === 'admin' ? 'Un admin vede e gestisce tutti i clienti e il team.' : 'Un collaboratore vede e usa solo i clienti che scegli qui sotto.'}</div>
          </div>
        )}
        {f.role === 'collaborator' && (
          <div className="field"><span className="label">Clienti</span>
            <ClientChecklist clients={clients} value={f.clients} onChange={(ids) => setF({ ...f, clients: ids })} />
            {!isOrgAdmin && <div className="hint">Puoi scegliere solo tra i clienti assegnati a te.</div>}
          </div>
        )}
        <div className="field"><label className="label" htmlFor="inv-days">Il link scade dopo</label>
          <select id="inv-days" className="select" style={{ maxWidth: 200 }} value={f.days} onChange={(e) => setF({ ...f, days: e.target.value })}>
            <option value={1}>1 giorno</option><option value={3}>3 giorni</option><option value={7}>7 giorni</option><option value={14}>14 giorni</option><option value={30}>30 giorni</option>
          </select></div>
        <div className={`callout ${mail?.missing ? 'warn' : ''}`} style={{ marginBottom: 16 }}>
          {mail === null ? 'Controllo del servizio email…'
            : mail.missing ? 'La funzione send-invite non è pubblicata: nessuna email partirà. Dopo la creazione copia il link e mandalo tu.'
            : <>
                <b style={{ color: 'var(--heading)' }}>Come arriva l’invito.</b> Se la persona non ha un account riceve l’email d’invito di Supabase e, confermato l’indirizzo, entra da sola.
                Se ha già un account vede l’invito appena accede e deve accettarlo.{' '}
                {mail.resend ? 'Riceve anche un’email (Resend).' : <b style={{ color: 'var(--yellow)' }}>Resend non è configurato: chi ha già un account non riceve email, solo la notifica nell’app.</b>}
                {' '}In ogni caso avrai anche il link da copiare.
              </>}
        </div>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn ghost" onClick={onClose}>Annulla</button>
          <button className="btn primary" disabled={busy || who.kind === 'member'}>{busy ? 'Creazione…' : 'Invia invito'}</button>
        </div>
      </form>
    </Modal>
  )
}

function AssignModal({ member, onClose, clients, current, onSave }) {
  const [ids, setIds] = useState(current)
  useEffect(() => { setIds(current) }, [member?.user_id])
  return (
    <Modal open={!!member} title={`Clienti di ${member?.email || ''}`} onClose={onClose}>
      <ClientChecklist clients={clients} value={ids} onChange={setIds} />
      <div className="hint">Il collaboratore vede solo questi clienti: conversazioni, contenuti, impostazioni e report.</div>
      <div className="row" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
        <button className="btn ghost" onClick={onClose}>Annulla</button>
        <button className="btn primary" onClick={() => onSave(ids)}>Salva</button>
      </div>
    </Modal>
  )
}

function deliveryText(link) {
  const r = link.result
  if (!r) return { cls: '', text: 'Invio in corso…' }
  if (r.missing) return { cls: 'warn', text: 'Funzione send-invite non pubblicata: nessuna email inviata. Manda tu il link qui sotto.' }
  if (r.sent && r.channel === 'supabase') return { cls: 'ok', text: `Email d’invito inviata da Supabase. Quando ${link.email} crea l’account e conferma l’indirizzo, entra da solo nell’organizzazione.` }
  if (r.sent) return { cls: 'ok', text: `Email inviata (Resend).${r.in_app ? ' Vedrà l’invito anche nell’app, con Accetta e Rifiuta.' : ''}` }
  if (r.in_app) return { cls: 'warn', text: `${link.email} ha già un account: vedrà l’invito appena accede (Inviti ricevuti) e dovrà accettarlo. Nessuna email inviata: Resend non è configurato. Se vuoi, mandagli il link.` }
  return { cls: 'warn', text: `Email non inviata${r.reason ? ` (${r.reason})` : ''}. Manda tu il link qui sotto.` }
}

function LinkModal({ link, onClose, setToast }) {
  if (!link) return null
  const url = inviteLink(link.token)
  const d = deliveryText(link)
  const copy = async () => { try { await navigator.clipboard.writeText(url); setToast('Link copiato') } catch { setToast('Copia non riuscita: seleziona il link e copialo') } }
  return (
    <Modal open title="Invito creato" onClose={onClose}>
      <div className={`callout ${d.cls}`} aria-live="polite" style={{ marginBottom: 16 }}>{d.text}</div>
      <span className="label">Link d’invito (alternativa)</span>
      <div className="code" style={{ userSelect: 'all' }}>{url}</div>
      <div className="row between wrap" style={{ marginTop: 14 }}>
        <span className="small secondary">Vale una sola volta, solo per {link.email} e solo con l’email confermata.</span>
        <button className="btn primary" onClick={copy}>Copia link</button>
      </div>
    </Modal>
  )
}

/**
 * Who manages the service, for the clients' reports (wa_organizations.report_brand, migration 0021): name, logo,
 * website, email. Used by default on the cover and in the footer of every client's report (each client can turn it off).
 * The logo goes to the public avatars bucket under org/<org_id>/ (writable by the organisation's admins only).
 */
function ManagerBrandCard({ org, setToast, onSaved }) {
  const [b, setB] = useState(null)
  const [missing, setMissing] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    supabase.from('wa_organizations').select('report_brand').eq('id', org.id).maybeSingle().then(({ data, error }) => {
      if (error) { setMissing(true); return }
      setB({ name: '', logo_url: '', website: '', email: '', ...(data?.report_brand || {}) })
    })
  }, [org.id])
  if (missing) return null
  if (!b) return null
  const upload = async (e) => {
    const file = e.target.files?.[0]; e.target.value = ''
    if (!file) return
    if (!['image/png', 'image/jpeg'].includes(file.type)) return setToast('Serve un logo PNG o JPG (anche con sfondo trasparente)')
    if (file.size > 2 * 1024 * 1024) return setToast('Logo troppo grande (max 2 MB)')
    setBusy(true)
    const path = `org/${org.id}/manager-logo-${Date.now()}.${file.type === 'image/png' ? 'png' : 'jpg'}`
    const { error } = await supabase.storage.from('wa-avatars').upload(path, file, { contentType: file.type, cacheControl: '31536000', upsert: false })
    setBusy(false)
    if (error) return setToast(`Caricamento non riuscito: ${error.message}`)
    setB({ ...b, logo_url: supabase.storage.from('wa-avatars').getPublicUrl(path).data.publicUrl })
  }
  const save = async () => {
    setBusy(true)
    const clean = Object.fromEntries(Object.entries(b).map(([k, v]) => [k, String(v || '').trim()]).filter(([, v]) => v))
    const { error } = await supabase.from('wa_organizations').update({ report_brand: clean }).eq('id', org.id)
    setBusy(false)
    if (error) return setToast(errMsg(error))
    setToast('Gestore del servizio salvato'); onSaved?.()
  }
  return (
    <div className="card">
      <div className="card-title">Gestore del servizio nei report</div>
      <div className="hint" style={{ marginTop: 0, marginBottom: 10 }}>Chi gestisce l’assistente per i clienti: nome e logo compaiono nella copertina e nel piè di pagina dei report PDF di tutti i clienti dell’organizzazione (ogni cliente può toglierli in Impostazioni → Report).</div>
      <div className="grid2">
        <div className="field"><label className="label" htmlFor="mb-name">Nome</label><input id="mb-name" className="input" placeholder={org.name} value={b.name} onChange={(e) => setB({ ...b, name: e.target.value })} /></div>
        <div className="field"><label className="label" htmlFor="mb-web">Sito</label><input id="mb-web" className="input" placeholder="https://…" value={b.website} onChange={(e) => setB({ ...b, website: e.target.value })} /></div>
        <div className="field"><label className="label" htmlFor="mb-email">Email di contatto</label><input id="mb-email" className="input" type="email" value={b.email} onChange={(e) => setB({ ...b, email: e.target.value })} /></div>
        <div className="field">
          <span className="label">Logo</span>
          <div className="row wrap" style={{ gap: 10, alignItems: 'center' }}>
            {b.logo_url && <div style={{ width: 120, height: 44, border: '1px solid var(--border)', borderRadius: 8, display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#fff' }}><img src={b.logo_url} alt="Logo del gestore" style={{ maxWidth: 108, maxHeight: 36 }} /></div>}
            <label className="btn sm" style={{ cursor: 'pointer' }}>{busy ? 'Caricamento…' : b.logo_url ? 'Cambia logo' : 'Carica logo'}<input type="file" accept="image/png,image/jpeg" hidden onChange={upload} disabled={busy} /></label>
            {b.logo_url && <button type="button" className="btn sm ghost" onClick={() => setB({ ...b, logo_url: '' })}>Togli</button>}
          </div>
        </div>
      </div>
      <div className="row" style={{ justifyContent: 'flex-end' }}><button className="btn primary" disabled={busy} onClick={save}>Salva</button></div>
    </div>
  )
}
