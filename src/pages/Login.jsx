import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { BRAND } from '../lib/brand'
import { Logo, ThemeSwitch } from '../components/Brand'
import { usePublicSignup } from './Signup'

export default function Login() {
  const loc = useLocation()
  const [email, setEmail] = useState(loc.state?.email || '')
  const [password, setPassword] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const nav = useNavigate()
  const { session, denied } = useAuth()
  const signup = usePublicSignup()

  // navigate once AuthProvider has loaded the user's organizations (no organization → the home shows the welcome)
  useEffect(() => { if (session) nav('/') }, [session, nav])
  useEffect(() => { document.title = `Accedi · ${BRAND}` }, [])

  const submit = async (e) => {
    e.preventDefault()
    setBusy(true); setErr('')
    const { error } = await supabase.auth.signInWithPassword({ email, password })
    setBusy(false)
    if (error) return setErr(/invalid login credentials/i.test(error.message) ? 'Email o password non corrette.' : /email not confirmed/i.test(error.message) ? 'Questa email non è ancora confermata: apri il link che ti abbiamo mandato.' : error.message)
  }

  return (
    <div className="login">
      <section className="login-hero">
        <div className="login-hero-top"><Logo size={30} /></div>
        <div className="login-copy">
          <p className="eyebrow">Il tuo assistente AI</p>
          <h1>Risponde. Prenota.<br /><span>Lavora mentre tu lavori.</span></h1>
          <p>{BRAND} legge il sito e i documenti di ogni attività, risponde ai clienti sul sito, su WhatsApp e su Telegram e prende gli appuntamenti nel calendario.</p>
        </div>
        <div className="login-card" aria-hidden="true">
          <span className="login-card-k">Mentre lavoravi</span>
          <b>3 prenotazioni</b>
          <span>e 12 domande risposte, oggi.</span>
        </div>
      </section>

      <section className="login-panel">
        <div className="login-panel-top">
          <span className="login-mobile-logo"><Logo /></span>
          <ThemeSwitch />
        </div>
        <form className="login-form" onSubmit={submit}>
          <h2>Accedi</h2>
          <p className="secondary" style={{ margin: '10px 0 30px' }}>Il pannello di gestione di {BRAND}.</p>
          <div className="field">
            <label className="label" htmlFor="login-email">Email</label>
            <input id="login-email" className="input" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
          </div>
          <div className="field">
            <label className="label" htmlFor="login-password">Password</label>
            <input id="login-password" className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
            {!err && <div className="hint" style={{ textAlign: 'right' }}><Link to={`/reset${email ? `?email=${encodeURIComponent(email)}` : ''}`}>Password dimenticata?</Link></div>}
          </div>
          {loc.state?.notice && !err && <div className="callout ok" role="status" style={{ marginBottom: 16 }}>{loc.state.notice}</div>}
          {(err || denied) && (
            <div className="callout danger" role="alert" style={{ marginBottom: 16 }}>
              {err || 'Questo account non ha accesso al pannello.'}
              {err && <div style={{ marginTop: 8 }}><Link to={`/reset${email ? `?email=${encodeURIComponent(email)}` : ''}`}>Password dimenticata?</Link></div>}
            </div>
          )}
          <button className="btn primary" disabled={busy} style={{ width: '100%', padding: '13px 16px', fontSize: 15 }}>{busy ? 'Accesso in corso…' : 'Accedi'}</button>
          <p className="hint" style={{ marginTop: 18 }}>
            {signup ? <>Non hai un account? <Link to="/signup">Registrati</Link></> : 'Accesso su invito: se l’hai ricevuto, segui il link dell’email.'}
          </p>
        </form>
      </section>

      <style>{`
.login { min-height: 100%; display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(400px, 1fr); background: var(--surface); }
.login-hero { position: relative; overflow: hidden; padding: 36px 56px 48px; display: flex; flex-direction: column; gap: 40px; background: var(--bg); }
.login-copy { margin-top: auto; max-width: 34rem; }
.login-copy h1 { margin-top: 12px; font-size: clamp(36px, 4.2vw, var(--fs-hero)); font-weight: 700; line-height: 1.04; letter-spacing: -0.04em; text-wrap: balance; }
.login-copy h1 span { color: var(--textMuted); }
.login-copy > p:last-child { color: var(--textSecondary); font-size: var(--fs-lg); line-height: 1.5; max-width: 46ch; margin: 22px 0 0; }
.login-card { align-self: flex-start; display: flex; flex-direction: column; gap: 4px; padding: 22px 26px; border-radius: 24px; background: var(--ink); color: var(--bg); }
.login-card-k, .login-card span { font-size: var(--fs-sm); color: color-mix(in srgb, var(--bg) 62%, transparent); }
.login-card b { font-size: 30px; font-weight: 700; letter-spacing: -0.03em; }
.login-panel { display: flex; flex-direction: column; padding: 28px 36px; }
.login-panel-top { display: flex; justify-content: flex-end; align-items: center; gap: 12px; }
.login-mobile-logo { display: none; margin-right: auto; }
.login-form { width: 100%; max-width: 380px; margin: auto; padding: 40px 0; animation: sd-rise .5s var(--ease) both; }
.login-form h2 { font-size: var(--fs-h1); }
@media (max-width: 900px) {
  .login { grid-template-columns: 1fr; }
  .login-hero { display: none; }
  .login-mobile-logo { display: inline-flex; }
  .login-panel { padding: 18px 16px; }
}
      `}</style>
    </div>
  )
}
