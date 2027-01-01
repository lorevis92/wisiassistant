import { Suspense, lazy, useEffect } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { useAuth } from './lib/auth'
import { Shell } from './components/Layout'
import Login from './pages/Login'
import Clients from './pages/Clients'
import Home from './pages/Home'

// Each page in its own file, downloaded when it is opened: Home and Clienti no longer wait for the client's pages,
// the reports, the portal or the public chat. The client's pages are fetched in the background right after start.
const loadClientPage = () => import('./pages/client/ClientPage')
const ClientPage = lazy(loadClientPage)
const Team = lazy(() => import('./pages/Team'))
const Invite = lazy(() => import('./pages/Invite'))
const Signup = lazy(() => import('./pages/Signup'))
const AccountSettings = lazy(() => import('./pages/AccountSettings'))
const Invites = lazy(() => import('./pages/Invites'))
const Welcome = lazy(() => import('./pages/Welcome'))
const ResetPassword = lazy(() => import('./pages/ResetPassword'))
const AuthConfirm = lazy(() => import('./pages/AuthConfirm'))
const Standalone = lazy(() => import('./pages/Standalone'))
const Landing = lazy(() => import('./pages/Landing'))
const LegalPending = lazy(() => import('./pages/Landing').then((m) => ({ default: m.LegalPending })))
const PortalPage = lazy(() => import('./pages/portal/PortalPage'))
const PublicGuide = lazy(() => import('./pages/PublicGuide'))
const Waiting = () => <div className="empty" style={{ paddingTop: '30vh' }}><span className="spinner" aria-label="Caricamento" /></div>

/**
 * Signed-in pages. Without any organization only the home (welcome, invitations, "create your first organization")
 * and the account settings are available.
 */
function Protected({ children }) {
  const { session, loading, denied } = useAuth()
  const loc = useLocation()
  if (loading) return <div className="empty" style={{ paddingTop: '30vh' }}><span className="spinner" aria-label="Caricamento" /></div>
  if (!session) return <Navigate to="/login" state={{ from: loc.pathname }} replace />
  if (denied && loc.pathname !== '/' && !loc.pathname.startsWith('/settings')) return <Navigate to="/" replace />
  return children
}

/** A Supabase session saved in this browser (sb-<project>-auth-token): read synchronously, so a visitor sees the
 *  landing at once and a signed-in user never sees it flash before the app. */
function hasStoredSession() {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (k && k.startsWith('sb-') && k.endsWith('-auth-token')) return true
    }
  } catch (e) { /* storage blocked: rely on the auth state */ }
  return false
}

/** "/": the public landing for visitors, the organizations' home for whoever is signed in. */
function Root() {
  const { session, loading } = useAuth()
  if (session) return <Protected><Shell><Home /></Shell></Protected>
  if (loading && hasStoredSession()) return <Waiting />
  return <Landing />
}

export default function App() {
  const loc = useLocation()
  useEffect(() => {
    // the public pages (chat, portal, landing for visitors) never need the client's pages
    if (/^\/(c|p)\//.test(loc.pathname) || (['/', '/privacy', '/termini'].includes(loc.pathname) && !hasStoredSession())) return
    const t = setTimeout(() => { loadClientPage().catch(() => {}) }, 1500)
    return () => clearTimeout(t)
  }, [])
  return (
    <Suspense fallback={<Waiting />}>
    <Routes>
      {/* Public standalone chat page: <APP_URL>/c/<slug> */}
      <Route path="/c/:slug" element={<Standalone />} />
      {/* Public client portal (white label, read only, its own username and password): <APP_URL>/p/<slug> */}
      <Route path="/p/:slug" element={<PortalPage />} />
      <Route path="/guida/:token" element={<PublicGuide />} />
      {/* Public: invitation link and (when enabled in wa_settings) open sign-up */}
      <Route path="/invite/:token" element={<Invite />} />
      <Route path="/signup" element={<Signup />} />
      {/* landing of the Supabase invitation email: choose a password (joining is automatic) */}
      <Route path="/welcome" element={<Welcome />} />
      {/* "Password dimenticata?": request the email, and landing of its link to choose a new password */}
      <Route path="/reset" element={<ResetPassword />} />
      {/* buttons of the account emails (token_hash): checked only when the person presses the button */}
      <Route path="/auth/confirm" element={<AuthConfirm />} />

      <Route path="/login" element={<Login />} />
      {/* home after sign-in: the organizations of this account */}
      {/* public landing for visitors, organizations' home once signed in */}
      <Route path="/" element={<Root />} />
      <Route path="/privacy" element={<LegalPending title="Privacy" />} />
      <Route path="/termini" element={<LegalPending title="Termini di servizio" />} />
      <Route path="/clients" element={<Protected><Shell><Clients /></Shell></Protected>} />
      <Route path="/settings" element={<Protected><Shell><AccountSettings /></Shell></Protected>} />
      <Route path="/settings/:section" element={<Protected><Shell><AccountSettings /></Shell></Protected>} />
      <Route path="/clients/:id/*" element={<Protected><Shell><ClientPage /></Shell></Protected>} />
      <Route path="/team" element={<Protected><Shell><Team /></Shell></Protected>} />
      <Route path="/invites" element={<Protected><Shell><Invites /></Shell></Protected>} />
      {/* Inbox and Report live inside each client now */}
      <Route path="/inbox" element={<Navigate to="/" replace />} />
      <Route path="/reports" element={<Navigate to="/" replace />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
    </Suspense>
  )
}
