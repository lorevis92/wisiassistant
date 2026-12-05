import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth, ROLE_LABEL, initials } from '../lib/auth'

/** Round photo of the signed-in person, or their initials. */
export function Avatar({ profile, size = 34 }) {
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: Math.round(size * 0.38) }} aria-hidden="true">
      {profile?.avatar ? <img src={profile.avatar} alt="" /> : initials(profile?.display || profile?.email)}
    </span>
  )
}

/** Organization tile: initials on a gradient picked from the name (no logo field in the database). */
export function OrgMark({ name, size = 44 }) {
  let h = 0
  for (const ch of String(name || '')) h = (h * 31 + ch.charCodeAt(0)) % 95
  // teal to violet only (hue 175–270, the gradient ends 55° further): never the green, amber or coral of a status
  return (
    <span className="org-mark" style={{ width: size, height: size, fontSize: Math.max(12, Math.round(size * 0.36)), '--h': 175 + h }} aria-hidden="true">
      {initials(name)}
    </span>
  )
}

export async function signOut(nav) {
  await supabase.auth.signOut()
  nav('/login')
}

/**
 * Account block (sidebar bottom / top bar on phones): photo, name, organization in use and role. Opens a menu with the
 * organization switcher (always with "Tutte le organizzazioni"), Impostazioni and Esci.
 * `compact`: just the photo (top bar).
 */
export function AccountMenu({ compact = false, inOrg = false }) {
  const { profile, memberships, org, role, selectOrg } = useAuth()
  const [open, setOpen] = useState(false)
  const ref = useRef(null)
  const btn = useRef(null)
  const nav = useNavigate()

  useEffect(() => {
    if (!open) return
    const onDoc = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false) }
    const onKey = (e) => { if (e.key === 'Escape') { setOpen(false); btn.current?.focus() } }
    document.addEventListener('mousedown', onDoc)
    document.addEventListener('keydown', onKey)
    ref.current?.querySelector('[role="menuitem"], [role="menuitemradio"]')?.focus()
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey) }
  }, [open])

  const onMenuKey = (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const items = [...ref.current.querySelectorAll('[role="menuitem"], [role="menuitemradio"]')]
    const i = items.indexOf(document.activeElement)
    items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus()
  }
  const go = (to) => { setOpen(false); nav(to) }

  return (
    <div className={`acct${compact ? ' compact' : ''}`} ref={ref}>
      <button ref={btn} type="button" className="acct-btn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}
        aria-label={compact ? `Account di ${profile?.display}` : undefined}>
        <Avatar profile={profile} size={compact ? 32 : 36} />
        {!compact && (
          <span className="acct-who">
            <span className="acct-name">{profile?.display}</span>
            <span className="acct-sub">{inOrg && org ? <>{org.name}{role ? ` · ${ROLE_LABEL[role]}` : ''}</> : profile?.email}</span>
          </span>
        )}
        {!compact && <svg className="acct-chev" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M7 15l5 5 5-5M7 9l5-5 5 5" /></svg>}
      </button>
      {open && (
        <div className="acct-menu" role="menu" aria-label="Account" onKeyDown={onMenuKey}>
          <div className="acct-head">
            <Avatar profile={profile} size={40} />
            <div style={{ minWidth: 0 }}>
              <div className="acct-name">{profile?.display}</div>
              <div className="acct-sub">{profile?.email}</div>
            </div>
          </div>
          {memberships.length > 0 && (
            <>
              <div className="acct-label">Organizzazioni</div>
              {memberships.map((m) => (
                <button key={m.org_id} type="button" role="menuitemradio" aria-checked={inOrg && org?.id === m.org_id} className="acct-item"
                  onClick={() => { selectOrg(m.org_id); go('/clients') }}>
                  <OrgMark name={m.org.name} size={26} />
                  <span className="acct-item-text">{m.org.name}<span className="acct-sub">{ROLE_LABEL[m.role]}</span></span>
                  {inOrg && org?.id === m.org_id && <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ color: 'var(--primary)' }}><path d="M5 12l5 5L20 7" /></svg>}
                </button>
              ))}
            </>
          )}
          <Link to="/" role="menuitem" className="acct-item" onClick={() => setOpen(false)}>
            <span className="acct-ico" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="7" height="7" rx="2" /><rect x="14" y="3" width="7" height="7" rx="2" /><rect x="3" y="14" width="7" height="7" rx="2" /><rect x="14" y="14" width="7" height="7" rx="2" /></svg></span>
            <span className="acct-item-text">Tutte le organizzazioni</span>
          </Link>
          <div className="acct-sep" role="separator" />
          <Link to="/settings" role="menuitem" className="acct-item" onClick={() => setOpen(false)}>
            <span className="acct-ico" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></svg></span>
            <span className="acct-item-text">Impostazioni</span>
          </Link>
          <button type="button" role="menuitem" className="acct-item" onClick={() => { setOpen(false); signOut(nav) }}>
            <span className="acct-ico" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" /></svg></span>
            <span className="acct-item-text">Esci</span>
          </button>
        </div>
      )}
    </div>
  )
}
