import { useState } from 'react'
import { Link, NavLink, useLocation } from 'react-router-dom'
import { useAuth } from '../lib/auth'
import { BRAND, ECOSYSTEM, ECOSYSTEM_URL } from '../lib/brand'
import { Logo } from './Brand'
import { AccountMenu, OrgMark } from './Account'
import ErrorBoundary from './ErrorBoundary'

const Icon = ({ d }) => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
)
const HOME = { to: '/', label: 'Organizzazioni', icon: <Icon d={<><rect x="3" y="3" width="7" height="7" rx="2" /><rect x="14" y="3" width="7" height="7" rx="2" /><rect x="3" y="14" width="7" height="7" rx="2" /><rect x="14" y="14" width="7" height="7" rx="2" /></>} /> }
// inside an organization (Inbox and Report are per client: tabs in the client page)
const ORG_TABS = [
  { to: '/clients', label: 'Clienti', icon: <Icon d={<><path d="M3 21V8l9-5 9 5v13" /><path d="M9 21v-6h6v6" /></>} /> },
  { to: '/team', label: 'Team', icon: <Icon d={<><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c0-3.6 2.9-6.5 6.5-6.5s6.5 2.9 6.5 6.5" /><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18 13.8c2.1.8 3.5 3 3.5 6.2" /></>} /> },
]
const INVITES = { to: '/invites', label: 'Inviti', icon: <Icon d={<><path d="M3 7l9 6 9-6" /><rect x="3" y="5" width="18" height="14" rx="2" /></>} /> }

/** Pages that belong to the organization in use (sidebar shows its sections and its name). */
export const isOrgPath = (p) => p.startsWith('/clients') || p.startsWith('/team')

function useNavState() {
  const loc = useLocation()
  const { invites, org, memberships } = useAuth()
  const inOrg = isOrgPath(loc.pathname) && !!org && memberships.length > 0
  const isActive = (to) => (to === '/' ? loc.pathname === '/' : loc.pathname.startsWith(to))
  const extra = invites.length ? [{ ...INVITES, count: invites.length }] : []
  return { inOrg, isActive, extra, org }
}

/** Desktop: glass sidebar. Phone / tablet: top bar + horizontal section nav. */
export function Sidebar() {
  const { session } = useAuth()
  const { inOrg, isActive, extra, org } = useNavState()
  const link = (t) => (
    <NavLink key={t.to} to={t.to} className={() => (isActive(t.to) ? 'active' : '')} aria-current={isActive(t.to) ? 'page' : undefined}>
      {t.icon}{t.label}{t.count ? <span className="nav-count" aria-label={`${t.count} da rispondere`}>{t.count}</span> : null}
    </NavLink>
  )
  return (
    <aside className="sidebar">
      <Link to="/" className="brand-link" aria-label={`${BRAND}, le tue organizzazioni`}><Logo size={39} /></Link>
      {session && (
        <nav className="sidenav" aria-label="Sezioni">
          {link(HOME)}
          {inOrg && (
            <div className="sidenav-org">
              <div className="sidenav-org-name"><OrgMark name={org.name} size={22} /><span>{org.name}</span></div>
              {ORG_TABS.map(link)}
            </div>
          )}
          {extra.map(link)}
        </nav>
      )}
      <div className="sidebar-foot">
        {session && <AccountMenu inOrg={inOrg} />}
      </div>
    </aside>
  )
}

function Topbar() {
  const { session } = useAuth()
  const { inOrg, isActive, extra, org } = useNavState()
  const tabs = [HOME, ...(inOrg ? ORG_TABS : []), ...extra]
  return (
    <>
      <header className="topbar">
        <Link to="/" aria-label={`${BRAND}, le tue organizzazioni`} style={{ display: 'inline-flex' }}><Logo size={33} /></Link>
        {inOrg && <span className="topbar-org" title={org.name}>{org.name}</span>}
        <div className="right">{session && <AccountMenu compact inOrg={inOrg} />}</div>
      </header>
      {session && tabs.length > 1 && (
        <nav className="mobilenav" aria-label="Sezioni">
          {tabs.map((t) => <NavLink key={t.to} to={t.to} className={() => (isActive(t.to) ? 'active' : '')}>{t.to === '/' ? 'Organizzazioni' : t.label}{t.count ? ` (${t.count})` : ''}</NavLink>)}
        </nav>
      )}
    </>
  )
}

export function Footer() {
  return (
    <footer className="footer">
      <div className="footer-inner">
        <span>© {new Date().getFullYear()} {BRAND}</span>
        <a href={ECOSYSTEM_URL} target="_blank" rel="noopener">Parte dell’ecosistema {ECOSYSTEM}</a>
      </div>
    </footer>
  )
}

/** Invitations to answer: a banner on every page except the home (which shows them in full) and /invites. */
function InvitesBanner() {
  const { invites } = useAuth()
  const loc = useLocation()
  // "Più tardi" lasts for this browser session and for these invites: a new invite shows the banner again
  const key = invites.map((i) => i.id).sort().join(',')
  const [hiddenKey, setHiddenKey] = useState(() => { try { return sessionStorage.getItem('sardesk-invites-later') || '' } catch { return '' } })
  const later = () => { try { sessionStorage.setItem('sardesk-invites-later', key) } catch { /* private mode */ } setHiddenKey(key) }
  if (!invites.length || hiddenKey === key || loc.pathname === '/invites' || loc.pathname === '/') return null
  return (
    <div className="invite-banner" role="status">
      <span>{invites.length === 1 ? `${invites[0].org_name} ti ha invitato a entrare nel team.` : `Hai ${invites.length} inviti da altre organizzazioni.`}</span>
      <span className="row" style={{ gap: 8 }}>
        <Link className="btn sm primary" to="/">Vedi {invites.length === 1 ? 'invito' : 'inviti'}</Link>
        <button type="button" className="btn sm ghost" onClick={later}>Più tardi</button>
      </span>
    </div>
  )
}

export function Shell({ children, bare = false }) {
  const loc = useLocation()
  if (bare) return children
  return (
    <div className="app">
      <Sidebar />
      <div className="main">
        <Topbar />
        <InvitesBanner />
        <main style={{ flex: 1 }}><ErrorBoundary resetKey={loc.pathname}>{children}</ErrorBoundary></main>
        <Footer />
      </div>
    </div>
  )
}
