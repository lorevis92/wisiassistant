import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { BRAND } from '../lib/brand'
import { pickLang, LEGACY_LANG } from '../lib/lang'
import { tm } from '../../supabase/functions/_shared/mail-texts.ts'
import AuthFrame from './AuthFrame'
import { useCooldown } from './Signup'

/**
 * /auth/confirm: where the buttons of the account emails land (docs/email-templates, scripts/build-email-templates.mjs):
 *   ?token_hash=…&type=signup|invite|magiclink|recovery|email_change&lang=it&next=<where the app asked to land>
 *
 * The link is on www.wisiagent.com, not on <project>.supabase.co. Opening the page does nothing: the token is checked
 * (supabase.auth.verifyOtp) only when the person presses the button, because the mailbox scanners open every link on
 * their own and would use it up. Then everyone goes where they must: new password (/reset), choosing the password of
 * an invitation (/welcome), the app (sign-up, sign-in, email change). An expired or used link is explained, with a way
 * to ask for a new one. The texts follow the language of the email (lang) and live with the emails' in mail-texts.ts.
 * Links sent with the older templates (…supabase.co/auth/v1/verify) still sign in as before, without this page.
 */
const KINDS = {
  signup: { key: 'signup', verify: 'email', to: '/' },
  invite: { key: 'invite', verify: 'invite', to: '/welcome', fixed: true },
  magiclink: { key: 'magic', verify: 'email', to: '/' },
  recovery: { key: 'reset', verify: 'recovery', to: '/reset', fixed: true },
  email_change: { key: 'change', verify: 'email_change', to: '/settings' },
}
const OUR_HOSTS = ['wisiagent.com', 'www.wisiagent.com']

/** Where the app asked to land, only on this site (never elsewhere): its path, otherwise the fallback. */
function landing(next, fallback) {
  if (!next) return fallback
  try {
    const u = new URL(next, window.location.origin)
    if (u.host !== window.location.host && !OUR_HOSTS.includes(u.host)) return fallback
    const path = `${u.pathname}${u.search}${u.hash}`
    return path.startsWith('/auth/confirm') ? fallback : path
  } catch { return fallback }
}

export default function AuthConfirm() {
  const [params] = useSearchParams()
  const nav = useNavigate()
  const lang = pickLang(params.get('lang'), LEGACY_LANG)
  const t = (k, v) => tm(lang, k, v)
  const type = params.get('type')
  const kind = KINDS[type]
  const tokenHash = params.get('token_hash')
  // 'ready' → press the button; 'busy'; 'bad' (expired, used or incomplete link); 'half' (email change: the other
  // address still has to confirm); 'error' (network or server: the button stays, to try again)
  const [state, setState] = useState(kind && tokenHash ? 'ready' : 'bad')
  const [email, setEmail] = useState('')
  const [sent, setSent] = useState(false)
  const [sending, setSending] = useState(false)
  const cooldown = useCooldown(60)

  useEffect(() => {
    document.documentElement.lang = lang
    document.title = `${kind ? t(`${kind.key}_title`) : t('cf_bad_title')} · ${BRAND}`
  }, [lang, type])

  const confirm = async () => {
    setState('busy')
    const { data, error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: kind.verify })
    if (error) {
      const gone = error.code === 'otp_expired' || [400, 401, 403, 404, 422].includes(error.status) || /expired|invalid|not found/i.test(error.message || '')
      return setState(gone ? 'bad' : 'error')
    }
    if (!data?.session) return setState(type === 'email_change' ? 'half' : 'bad')
    const to = kind.fixed ? kind.to : landing(params.get('next'), kind.to)
    nav(to, { replace: true, state: type === 'recovery' ? { recovery: true } : undefined })
  }

  const resend = async (e) => {
    e.preventDefault()
    setSending(true)
    const { error } = await supabase.auth.resend({ type: 'signup', email: email.trim(), options: { emailRedirectTo: `${window.location.origin}/` } })
    setSending(false)
    if (error && !/rate|seconds|already/i.test(error.message || '')) return setState('error')
    setSent(true); cooldown.start()
  }

  const wide = { width: '100%', padding: '13px 16px' }
  const lead = { margin: '10px 0 22px', fontWeight: 300 }

  if (state === 'half') {
    return (
      <AuthFrame>
        <h2>{t('cf_half_title')}</h2>
        <p className="secondary" style={lead}>{t('cf_half_p')}</p>
      </AuthFrame>
    )
  }

  if (state === 'bad') {
    const again = {
      signup: null,
      invite: <><p className="secondary" style={lead}>{t('cf_again_invite')}</p><Link className="btn" style={wide} to="/login">{t('cf_login')}</Link></>,
      magiclink: <Link className="btn primary" style={wide} to="/login">{t('cf_new_link')}</Link>,
      recovery: <Link className="btn primary" style={wide} to="/reset">{t('cf_new_link')}</Link>,
      email_change: <><p className="secondary" style={lead}>{t('cf_again_change')}</p><Link className="btn" style={wide} to="/login">{t('cf_login')}</Link></>,
    }
    return (
      <AuthFrame>
        <h2>{t('cf_bad_title')}</h2>
        <p className="secondary" style={{ ...lead, margin: '10px 0 18px' }}>{t('cf_bad_p')}</p>
        {type === 'signup' || !kind ? (
          <form onSubmit={resend}>
            <p className="secondary" style={{ margin: '0 0 14px', fontWeight: 300 }}>{t('cf_again_signup')}</p>
            {sent && <div className="callout ok" role="status" style={{ marginBottom: 14 }}>{t('cf_sent')}</div>}
            <div className="field"><label className="label" htmlFor="cf-mail">{t('cf_email')}</label>
              <input id="cf-mail" className="input" type="email" required autoComplete="email" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} /></div>
            <button className="btn primary" style={wide} disabled={sending || cooldown.left > 0}>
              {sending ? t('cf_busy') : cooldown.left > 0 ? t('cf_wait', { s: cooldown.left }) : t('cf_send')}
            </button>
            <p className="hint" style={{ marginTop: 16 }}><Link to="/login">{t('cf_login')}</Link></p>
          </form>
        ) : again[type]}
      </AuthFrame>
    )
  }

  return (
    <AuthFrame>
      <h2>{t(`${kind.key}_title`)}</h2>
      <p className="secondary" style={lead}>{t('cf_lead')}</p>
      {state === 'error' && <div className="callout danger" role="alert" style={{ marginBottom: 16 }}>{t('cf_error')}</div>}
      <button className="btn primary" style={wide} disabled={state === 'busy'} onClick={confirm} autoFocus>
        {state === 'busy' ? t('cf_busy') : t(`${kind.key}_btn`)}
      </button>
      <p className="hint" style={{ marginTop: 16 }}>{t('cf_why')}</p>
    </AuthFrame>
  )
}
