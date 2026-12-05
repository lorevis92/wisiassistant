import { useEffect, useMemo, useState } from 'react'
import { useParams } from 'react-router-dom'
import PortalApp from '../../components/portal/PortalApp'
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

  useEffect(() => { portalInfo(slug).then(setInfo).catch(() => setInfo(false)) }, [slug])

  // title and icon of the browser tab: the portal's own
  useEffect(() => {
    const prevTitle = document.title
    const link = document.querySelector('link[rel="icon"]')
    const prevIcon = link?.getAttribute('href')
    if (info) {
      document.title = info.name || 'Portale'
      if (link) {
        if (info.logo_url) link.setAttribute('href', info.logo_url)
        else if (info.hide_brand) {
          const c = /^#[0-9a-f]{6}$/i.test(info.color || '') ? info.color : '#6b7280'
          link.setAttribute('href', `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="14" fill="${c}"/></svg>`)}`)
        }
      }
    } else if (info === false) document.title = 'Portale non disponibile'
    return () => { document.title = prevTitle; if (link && prevIcon) link.setAttribute('href', prevIcon) }
  }, [info])

  const api = useMemo(() => (session ? sessionApi(slug, session.token) : null), [slug, session?.token])
  const logout = async () => { const t = session?.token; clearSession(slug); setSession(null); if (t) await portalLogout(t) }
  const expired = () => { clearSession(slug); setSession(null) }
  const theme = (
    <button type="button" className="btn sm ghost portal-theme" onClick={() => setPref(pref === 'light' ? 'dark' : 'light')} aria-label={pref === 'light' ? 'Tema scuro' : 'Tema chiaro'} title={pref === 'light' ? 'Tema scuro' : 'Tema chiaro'}>
      {pref === 'light' ? '☾' : '☀'}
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
  if (!session || !api) return <Login slug={slug} info={info} theme={theme} onDone={(s) => { saveSession(slug, s); setSession(s) }} />
  return (
    <div className="portal-page">
      <div className="portal-wrap">
        <div className="portal-topright">{theme}</div>
        <PortalApp api={api.api} apiFile={api.apiFile} onLogout={logout} onAuthError={expired} />
      </div>
    </div>
  )
}

function Login({ slug, info, theme, onDone }) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const css = portalColorCss(info.color, '.portal-login')
  const submit = async (e) => {
    e.preventDefault()
    setBusy(true); setError(null)
    try { onDone(await portalLogin(slug, username.trim(), password)) } catch (x) { setError(x.message); setPassword('') }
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
          <input id="pl-user" className="input" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required autoFocus />
        </div>
        <div className="field">
          <label className="label" htmlFor="pl-pass">Password</label>
          <input id="pl-pass" className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </div>
        {error && <div className="callout danger small" role="alert">{error}</div>}
        <button className="btn primary" style={{ width: '100%', marginTop: 8 }} disabled={busy || !username || !password}>{busy ? 'Accesso…' : 'Accedi'}</button>
        {!info.hide_brand && <div className="small muted" style={{ textAlign: 'center', marginTop: 14 }}>Realizzato con Sardesk</div>}
      </form>
    </div>
  )
}
