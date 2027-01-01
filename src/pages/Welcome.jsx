import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth, nameMetadata } from '../lib/auth'
import { BRAND } from '../lib/brand'
import AuthFrame from './AuthFrame'

/**
 * Landing page of the Supabase invitation email: its button opens /auth/confirm (AuthConfirm.jsx), which checks the
 * link when the person presses it and comes here signed in (older links: redirectTo = <APP_URL>/welcome). Here they
 * choose a password. Joining the organization is automatic
 * (wa_claim_invites runs at sign-in in AuthProvider).
 */
export default function Welcome() {
  const { session, loading, memberships, refresh, profile } = useAuth()
  const [password, setPassword] = useState('')
  const [first, setFirst] = useState('')
  const [last, setLast] = useState('')
  useEffect(() => { if (profile) { setFirst((v) => v || profile.first || ''); setLast((v) => v || profile.last || '') } }, [profile?.first, profile?.last])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const nav = useNavigate()
  useEffect(() => { document.title = `Benvenuto · ${BRAND}` }, [])

  const save = async (e) => {
    e.preventDefault()
    setBusy(true); setErr('')
    const { error } = await supabase.auth.updateUser({ password, data: nameMetadata(first, last) })
    setBusy(false)
    if (error) return setErr(error.message)
    await refresh()
    nav('/', { replace: true })
  }

  if (loading) return <AuthFrame><div className="empty"><span className="spinner" aria-label="Caricamento" /></div></AuthFrame>
  if (!session) {
    return (
      <AuthFrame>
        <h2>Link non valido</h2>
        <p className="secondary">Il link è scaduto o è già stato usato. Se hai già scelto la password, accedi; altrimenti chiedi un nuovo invito.</p>
        <Link className="btn" to="/login">Vai all’accesso</Link>
      </AuthFrame>
    )
  }
  const org = memberships[0]?.org?.name
  return (
    <AuthFrame>
      <h2 style={{ fontSize: 26 }}>Benvenuto in {org || BRAND}</h2>
      <p className="secondary" style={{ margin: '12px 0 22px', fontWeight: 300 }}>
        La tua email {session.user.email} è confermata{org ? ` e sei già nel team di ${org}` : ''}. Scegli una password per i prossimi accessi e, se vuoi, dicci come ti chiami.
      </p>
      <form onSubmit={save}>
        <div className="name-row">
          <div className="field"><label className="label" htmlFor="wl-first">Nome <span className="muted">(facoltativo)</span></label>
            <input id="wl-first" className="input" autoComplete="given-name" maxLength={60} autoFocus value={first} onChange={(e) => setFirst(e.target.value)} /></div>
          <div className="field"><label className="label" htmlFor="wl-last">Cognome <span className="muted">(facoltativo)</span></label>
            <input id="wl-last" className="input" autoComplete="family-name" maxLength={60} value={last} onChange={(e) => setLast(e.target.value)} /></div>
        </div>
        <div className="field"><label className="label" htmlFor="wl-pass">Password</label>
          <input id="wl-pass" className="input" type="password" required minLength={8} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          <div className="hint">Almeno 8 caratteri.</div></div>
        {err && <div className="callout danger" role="alert" style={{ marginBottom: 14 }}>{err}</div>}
        <button className="btn primary" style={{ width: '100%', padding: '13px 16px' }} disabled={busy}>{busy ? 'Salvataggio…' : 'Salva e continua'}</button>
      </form>
    </AuthFrame>
  )
}
