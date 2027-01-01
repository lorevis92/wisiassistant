import { useEffect, useMemo, useState } from 'react'
import { useParams } from 'react-router-dom'
import PortalApp from '../../components/portal/PortalApp'
import ErrorBoundary from '../../components/ErrorBoundary'
import { portalInfo, portalLogin, portalLogout, sessionApi, readSession, saveSession, clearSession, portalColorCss, setPortalLang } from '../../lib/portal'
import { tp, portalLang } from '../../../supabase/functions/_shared/portal-texts.ts'
import { browserLang } from '../../lib/lang'
import { renderMessageHtml } from '../../lib/utils'
import { useTheme } from '../../lib/theme'

/**
 * Public client portal: <APP_URL>/p/<slug>. Its own access (username and password chosen in WiSiAgent), separate from
 * the WiSiAgent users: a WiSiAgent session is never used here. With "Nascondi WiSiAgent" nothing on the page names the
 * brand (title, icon, footer).
 * Language: the portal's (info.lang, the assistant's); before it is known, or when the portal does not exist, the
 * browser's. Texts in supabase/functions/_shared/portal-texts.ts.
 */
export default function PortalPage() {
  const { slug } = useParams()
  const [info, setInfo] = useState(null) // null = loading, false = not available
  const [session, setSession] = useState(() => readSession(slug))
  const [pref, setPref] = useTheme()
  const [ended, setEnded] = useState(false) // the session expired while the portal was open
  const lang = portalLang(info?.lang || browserLang())
  const t = (k, v) => tp(lang, k, v)
  useEffect(() => { setPortalLang(lang); document.documentElement.lang = lang }, [lang])

  useEffect(() => { portalInfo(slug).then(setInfo).catch(() => setInfo(false)) }, [slug])

  // title, icon and background of the browser tab: the portal's own. Until the portal is known (and whenever it hides
  // WiSiAgent) nothing is WiSiAgent's: neutral title, neutral or client icon, plain background.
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
      document.title = info.name || t('portal')
      if (link) {
        if (info.logo_url) link.setAttribute('href', info.logo_url)
        else if (info.hide_brand) link.setAttribute('href', dot(color))
      }
    } else {
      document.title = info === false ? t('unavailable_title') : t('portal')
      if (link) link.setAttribute('href', dot(color))
    }
    return () => { root.classList.remove('portal-plain'); document.title = prevTitle; if (link && prevIcon) link.setAttribute('href', prevIcon) }
  }, [info, lang])

  const api = useMemo(() => (session ? sessionApi(slug, session.token) : null), [slug, session?.token])
  const logout = async () => { const t = session?.token; clearSession(slug); setSession(null); setEnded(false); if (t) await portalLogout(t) }
  const expired = () => { clearSession(slug); setSession(null); setEnded(true) }
  const theme = (
    <button type="button" className="btn sm ghost portal-theme" onClick={() => setPref(pref === 'light' ? 'dark' : 'light')} aria-label={pref === 'light' ? t('theme_dark') : t('theme_light')} title={pref === 'light' ? t('theme_dark') : t('theme_light')}>
      {pref === 'light'
        ? <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5Z" /></svg>
        : <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>}
    </button>
  )

  if (info === null) return <div className="portal-page"><div className="empty" style={{ paddingTop: '30vh' }}><span className="spinner" aria-label={t('loading')} /></div></div>
  if (info === false) {
    return (
      <div className="portal-page portal-center">
        <div className="card portal-login">
          <h1 style={{ fontSize: 'var(--fs-h2)' }}>{t('unavailable_title')}</h1>
          <p className="secondary">{t('unavailable_p')}</p>
        </div>
      </div>
    )
  }
  if (!session || !api) return <Login slug={slug} info={info} lang={lang} theme={theme} ended={ended} onDone={(s) => { saveSession(slug, s); setSession(s); setEnded(false) }} />
  return (
    <div className="portal-page">
      <div className="portal-wrap">
        <div className="portal-topright">{theme}</div>
        <ErrorBoundary hint={t('error_hint')}><PortalApp api={api.api} apiFile={api.apiFile} onLogout={logout} onAuthError={expired} lang={lang} /></ErrorBoundary>
      </div>
    </div>
  )
}

/** "assistenza@ente.it" → mailto link, "070 123 4567" → tel link, anything else as written. */
function Support({ text, inline, lang }) {
  const v = String(text || '').trim()
  if (!v) return null
  const t = (k) => tp(lang, k)
  const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)
  const phone = !email && /^\+?[\d\s./()-]{6,}$/.test(v)
  const href = email ? `mailto:${v}` : phone ? `tel:${v.replace(/[^\d+]/g, '')}` : null
  return (
    <p className={`small ${inline ? 'portal-support inline' : 'secondary portal-support'}`}>
      {inline ? '' : `${t('support_problems')} `}{email ? t('support_write') : phone ? t('support_call') : t('support_contact')}{' '}
      {href ? <a href={href}>{v}</a> : v}
    </p>
  )
}

function Login({ slug, info, lang, theme, ended, onDone }) {
  const t = (k, v) => tp(lang, k, v)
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
        {info.welcome ? <div className="secondary small portal-login-welcome" dangerouslySetInnerHTML={{ __html: renderMessageHtml(info.welcome) }} /> : <p className="secondary small">{t('login_intro')}</p>}
        <div className="field">
          <label className="label" htmlFor="pl-user">{t('username')}</label>
          <input id="pl-user" className="input" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required autoFocus disabled={locked} />
        </div>
        <div className="field">
          <label className="label" htmlFor="pl-pass">{t('password')}</label>
          <input id="pl-pass" className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required disabled={locked} />
        </div>
        {ended && !error && <div className="callout small" role="status">{t('session_ended')}</div>}
        {error && (
          <div className="callout danger small" role="alert">
            {error}
            {locked && info.support && <Support text={info.support} inline lang={lang} />}
          </div>
        )}
        <button className="btn primary" style={{ width: '100%', marginTop: 8 }} disabled={busy || locked || !username || !password}>{busy ? t('signing_in') : t('sign_in')}</button>
        {!locked && <Support text={info.support} lang={lang} />}
        {!info.hide_brand && <div className="small muted" style={{ textAlign: 'center', marginTop: 14 }}>{t('made_with')}</div>}
      </form>
    </div>
  )
}
