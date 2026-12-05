import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth, ROLE_LABEL } from '../lib/auth'
import { fmtDateTime } from '../lib/utils'
import { EmptyState } from './ui'

/**
 * Invitations received by the signed-in account (database function wa_my_invites: verified email only).
 * Accept joins the organization with the invited role and clients; Decline closes the invite for good.
 */
const ROLE_HELP = {
  owner: 'Titolare: gestisce tutto, compreso il team e l’organizzazione.',
  admin: 'Amministratore: vede tutti i clienti e gestisce il team.',
  collaborator: 'Collaboratore: vede solo i clienti che gli sono assegnati.',
}

/** "Scade tra 3 giorni" / "Scade oggi" / "Scaduto". */
function expiresIn(d) {
  const ms = new Date(d).getTime() - Date.now()
  if (!Number.isFinite(ms)) return ''
  if (ms <= 0) return 'Scaduto'
  const days = Math.floor(ms / 86400000)
  if (days === 0) { const h = Math.max(1, Math.round(ms / 3600000)); return h === 1 ? 'Scade tra un’ora' : `Scade tra ${h} ore` }
  return days === 1 ? 'Scade domani' : `Scade tra ${days} giorni`
}

/** Plain-language reason, never the database text. */
function inviteError(error, accept) {
  const m = `${error.code || ''} ${error.message || ''}`
  if (/expir|scadut/i.test(m)) return 'Questo invito è scaduto: chiedine uno nuovo a chi ti ha invitato.'
  if (/already|già|used|accepted|declined/i.test(m)) return 'Questo invito è già stato usato o rifiutato. Ricarica la pagina per vedere lo stato aggiornato.'
  if (/verif|confirm/i.test(m)) return 'Prima conferma il tuo indirizzo email: apri l’email di conferma che hai ricevuto.'
  return accept ? 'Non sono riuscito ad accettare l’invito. Riprova tra poco.' : 'Non sono riuscito a rifiutare l’invito. Riprova tra poco.'
}

export default function ReceivedInvites({ compact = false }) {
  const { invites, refresh, selectOrg } = useAuth()
  const [busy, setBusy] = useState(null)
  const [err, setErr] = useState('')
  const [asking, setAsking] = useState('') // invite waiting for the decline confirmation
  const nav = useNavigate()

  const respond = async (inv, accept) => {
    setBusy(inv.id); setErr('')
    const { error } = await supabase.rpc('wa_respond_invite', { p_invite: inv.id, p_accept: accept })
    setBusy(null)
    setAsking('')
    if (error) return setErr(inviteError(error, accept))
    if (accept) selectOrg(inv.org_id)
    await refresh()
    if (accept) nav('/clients', { replace: true })
  }

  if (!invites.length) {
    return compact ? null : <EmptyState icon="inbox" title="Nessun invito ricevuto">Quando qualcuno ti invita in un’organizzazione, l’invito compare qui.</EmptyState>
  }
  return (
    <div className="col" style={{ gap: 10 }}>
      {err && <div className="callout danger" role="alert">{err}</div>}
      {invites.map((i) => (
        <div key={i.id} className="card tight glow row between wrap" style={{ gap: 14 }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 600, color: 'var(--heading)' }}>{i.org_name}</div>
            <div className="small secondary">
              {ROLE_LABEL[i.role]}{i.role === 'collaborator' ? ` su ${i.client_count} ${i.client_count === 1 ? 'cliente' : 'clienti'}` : ''}
              {i.invited_by ? `, invito di ${i.invited_by}` : ''}. <span title={fmtDateTime(i.expires_at)}>{expiresIn(i.expires_at)}</span>.
            </div>
            <div className="small muted" style={{ marginTop: 2 }}>{ROLE_HELP[i.role]}</div>
          </div>
          {asking === i.id ? (
            <div className="row wrap invite-confirm" role="group" aria-label={`Conferma il rifiuto dell’invito di ${i.org_name}`}>
              <span className="small">Rifiutare? Per entrare dopo servirà un nuovo invito.</span>
              <button type="button" className="btn sm ghost" disabled={busy === i.id} onClick={() => setAsking('')}>Annulla</button>
              <button type="button" className="btn sm danger" disabled={busy === i.id} onClick={() => respond(i, false)}>{busy === i.id ? 'Un momento…' : 'Rifiuta l’invito'}</button>
            </div>
          ) : (
            <div className="row invite-actions">
              <button type="button" className="btn ghost" disabled={busy === i.id} onClick={() => setAsking(i.id)} aria-label={`Rifiuta l’invito di ${i.org_name}`}>Rifiuta</button>
              <button type="button" className="btn primary" disabled={busy === i.id} onClick={() => respond(i, true)} aria-label={`Accetta l’invito di ${i.org_name}`}>{busy === i.id ? 'Un momento…' : 'Accetta'}</button>
            </div>
          )}
        </div>
      ))}
    </div>
  )
}
