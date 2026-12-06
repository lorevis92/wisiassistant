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
const Standalone = lazy(() => import('./pages/Standalone'))
const PortalPage = lazy(() => import('./pages/portal/PortalPage'))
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

export default function App() {
  const loc = useLocation()
  useEffect(() => {
    // the public pages never need the client's pages
    if (/^\/(c|p)\//.test(loc.pathname)) return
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
      {/* Public: invitation link and (when enabled in wa_settings) open sign-up */}
      <Route path="/invite/:token" element={<Invite />} />
      <Route path="/signup" element={<Signup />} />
      {/* landing of the Supabase invitation email: choose a password (joining is automatic) */}
      <Route path="/welcome" element={<Welcome />} />
      {/* "Password dimenticata?": request the email, and landing of its link to choose a new password */}
      <Route path="/reset" element={<ResetPassword />} />

      <Route path="/login" element={<Login />} />
      {/* home after sign-in: the organizations of this account */}
      <Route path="/" element={<Protected><Shell><Home /></Shell></Protected>} />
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
