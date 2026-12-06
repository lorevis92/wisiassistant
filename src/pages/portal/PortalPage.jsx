import { useEffect, useMemo, useState } from 'react'
import { useParams } from 'react-router-dom'
import PortalApp from '../../components/portal/PortalApp'
import ErrorBoundary from '../../components/ErrorBoundary'
import { portalInfo, portalLogin, portalLogout, sessionApi, readSession, saveSession, clearSession, portalColorCss } from '../../lib/portal'
import { renderMessageHtml } from '../../lib/utils'
import { useTheme } from '../../lib/theme'

/**
 * Public client portal: <APP_URL>/p/<slug>. Its own access (username and password chosen in Sardesk), separate from
 * the Sardesk users: a Sardesk session is never used here. With "Nascondi Sardesk" nothing on the page names the
 * brand (title, icon, footer).
 */
export default function PortalPage() {
  const { slug } = useParams()
  const [info, setInfo] = useState(null) // null = loading, false = not available
  const [session, setSession] = useState(() => readSession(slug))
  const [pref, setPref] = useTheme()
  const [ended, setEnded] = useState(false) // the session expired while the portal was open

  useEffect(() => { portalInfo(slug).then(setInfo).catch(() => setInfo(false)) }, [slug])

  // title, icon and background of the browser tab: the portal's own. Until the portal is known (and whenever it hides
  // Sardesk) nothing is Sardesk's: neutral title, neutral or client icon, plain background without the teal/violet glow.
  useEffect(() => {
    const root = document.documentElement
    const prevTitle = document.title
    const link = document.querySelector('link[rel="icon"]')
    const prevIcon = link?.getAttribute('href')
    const dot = (c) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="14" fill="${c}"/></svg>`)}`
    const color = info && /^#[0-9a-f]{6}$/i.test(info.color || '') ? info.color : '#6b7280'
    const plain = !info || info.hide_brand
    root.classList.toggle('portal-plain', plain)
    if (info) {
      document.title = info.name || 'Portale'
      if (link) {
        if (info.logo_url) link.setAttribute('href', info.logo_url)
        else if (info.hide_brand) link.setAttribute('href', dot(color))
      }
    } else {
      document.title = info === false ? 'Portale non disponibile' : 'Portale'
      if (link) link.setAttribute('href', dot(color))
    }
    return () => { root.classList.remove('portal-plain'); document.title = prevTitle; if (link && prevIcon) link.setAttribute('href', prevIcon) }
  }, [info])

  const api = useMemo(() => (session ? sessionApi(slug, session.token) : null), [slug, session?.token])
  const logout = async () => { const t = session?.token; clearSession(slug); setSession(null); setEnded(false); if (t) await portalLogout(t) }
  const expired = () => { clearSession(slug); setSession(null); setEnded(true) }
  const theme = (
    <button type="button" className="btn sm ghost portal-theme" onClick={() => setPref(pref === 'light' ? 'dark' : 'light')} aria-label={pref === 'light' ? 'Tema scuro' : 'Tema chiaro'} title={pref === 'light' ? 'Tema scuro' : 'Tema chiaro'}>
      {pref === 'light'
        ? <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5Z" /></svg>
        : <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>}
    </button>
  )

  if (info === null) return <div className="portal-page"><div className="empty" style={{ paddingTop: '30vh' }}><span className="spinner" aria-label="Caricamento" /></div></div>
  if (info === false) {
    return (
      <div className="portal-page portal-center">
        <div className="card portal-login">
          <h1 style={{ fontSize: 'var(--fs-h2)' }}>Portale non disponibile</h1>
          <p className="secondary">Il link non è corretto oppure il portale non è attivo. Chiedi un nuovo link a chi ti ha dato l’accesso.</p>
        </div>
      </div>
    )
  }
  if (!session || !api) return <Login slug={slug} info={info} theme={theme} ended={ended} onDone={(s) => { saveSession(slug, s); setSession(s); setEnded(false) }} />
  return (
    <div className="portal-page">
      <div className="portal-wrap">
        <div className="portal-topright">{theme}</div>
        <ErrorBoundary hint="Ricarica la pagina; se si ripete, scrivi al contatto per assistenza."><PortalApp api={api.api} apiFile={api.apiFile} onLogout={logout} onAuthError={expired} /></ErrorBoundary>
      </div>
    </div>
  )
}

/** "assistenza@ente.it" → mailto link, "070 123 4567" → tel link, anything else as written. */
function Support({ text, inline }) {
  const t = String(text || '').trim()
  if (!t) return null
  const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t)
  const phone = !email && /^\+?[\d\s./()-]{6,}$/.test(t)
  const href = email ? `mailto:${t}` : phone ? `tel:${t.replace(/[^\d+]/g, '')}` : null
  return (
    <p className={`small ${inline ? 'portal-support inline' : 'secondary portal-support'}`}>
      {inline ? '' : 'Problemi di accesso? '}{email ? 'Scrivi a ' : phone ? 'Chiama il ' : 'Contatta: '}
      {href ? <a href={href}>{t}</a> : t}
    </p>
  )
}

function Login({ slug, info, theme, ended, onDone }) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [locked, setLocked] = useState(false) // too many wrong attempts: no more attempts from this page
  const css = portalColorCss(info.color, '.portal-login')
  const submit = async (e) => {
    e.preventDefault()
    if (locked) return
    setBusy(true); setError(null)
    try { onDone(await portalLogin(slug, username.trim(), password)) } catch (x) { setError(x.message); setPassword(''); if (x.locked) setLocked(true) }
    setBusy(false)
  }
  return (
    <div className="portal-page portal-center">
      {css && <style>{css}</style>}
      <div className="portal-topright">{theme}</div>
      <form className="card portal-login" onSubmit={submit}>
        {info.logo_url && <img className="portal-logo lg" src={info.logo_url} alt="" />}
        <h1 style={{ fontSize: 'var(--fs-h2)' }}>{info.name}</h1>
        {info.welcome ? <div className="secondary small portal-login-welcome" dangerouslySetInnerHTML={{ __html: renderMessageHtml(info.welcome) }} /> : <p className="secondary small">Accedi per vedere l’andamento dell’assistente virtuale.</p>}
        <div className="field">
          <label className="label" htmlFor="pl-user">Nome utente</label>
          <input id="pl-user" className="input" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required autoFocus disabled={locked} />
        </div>
        <div className="field">
          <label className="label" htmlFor="pl-pass">Password</label>
          <input id="pl-pass" className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required disabled={locked} />
        </div>
        {ended && !error && <div className="callout small" role="status">La sessione è scaduta: accedi di nuovo per continuare.</div>}
        {error && (
          <div className="callout danger small" role="alert">
            {error}
            {locked && info.support && <Support text={info.support} inline />}
          </div>
        )}
        <button className="btn primary" style={{ width: '100%', marginTop: 8 }} disabled={busy || locked || !username || !password}>{busy ? 'Accesso…' : 'Accedi'}</button>
        {!locked && <Support text={info.support} />}
        {!info.hide_brand && <div className="small muted" style={{ textAlign: 'center', marginTop: 14 }}>Realizzato con Sardesk</div>}
      </form>
    </div>
  )
}
