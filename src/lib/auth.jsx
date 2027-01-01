import { accountLang } from './lang'
import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import { supabase } from './supabase'

/**
 * Session + organization context.
 * Access is decided by the database (RLS, migration 0006): this context only drives what the UI shows.
 *  - memberships: [{ org_id, role: 'owner'|'admin'|'collaborator', org: { id, name } }]
 *  - org / role: the organization in use (remembered when there are several)
 *  - denied: signed in but not a member of any organization (shared Supabase project: users of other apps)
 *  - legacy: the 0006 migration has not been run yet → old model (wa_admins = full access)
 *  - invites: invitations received by this account (verified email) still to accept / decline (migration 0007)
 *  - canCreateOrg: whether "+ Nuova organizzazione" can be offered (database function wa_can_create_org, migration
 *    0012: platform admin, or open sign-up for a first organization). Without 0012: open sign-up + no organization yet.
 *  - profile: name and photo from the account's user_metadata (first_name, last_name, full_name, avatar_url), email
 * On every sign-in wa_claim_invites() runs first: someone invited when they had no account joins automatically
 * (only with a verified email matching the invite; the database checks it).
 */
const ORG_KEY = 'sardesk-org'
const AuthCtx = createContext({ session: null, loading: true, denied: false, memberships: [], org: null, role: null, isOrgAdmin: false, legacy: false, invites: [], canCreateOrg: false, profile: null, refresh: async () => {}, refreshInvites: async () => {}, selectOrg: () => {} })

const readOrg = () => { try { return localStorage.getItem(ORG_KEY) } catch { return null } }

async function loadMemberships(userId) {
  const { data, error } = await supabase.from('wa_org_members').select('org_id, role, org:wa_organizations(id, name)').eq('user_id', userId)
  if (!error) return { memberships: (data || []).filter((m) => m.org), legacy: false }
  // table not there yet (migration 0006 not run): fall back to the old admin check so nobody is locked out
  const { data: ok } = await supabase.rpc('wa_is_admin')
  return { memberships: ok === true ? [{ org_id: null, role: 'owner', org: { id: null, name: 'WiSiAgent' } }] : [], legacy: true }
}

async function loadCanCreate(memberCount) {
  const { data, error } = await supabase.rpc('wa_can_create_org')
  if (!error) return data === true
  // migration 0012 not run yet: the sign-up rule (open sign-up, first organization only); null = count not known yet
  if (memberCount === null) return null
  if (memberCount > 0) return false
  const { data: s } = await supabase.from('wa_settings').select('value').eq('key', 'public_signup').maybeSingle()
  return s?.value === true
}

/** Display data of the signed-in account. */
export function profileOf(user) {
  if (!user) return null
  const md = user.user_metadata || {}
  const email = user.email || ''
  const first = String(md.first_name || '').trim()
  const last = String(md.last_name || '').trim()
  const name = [first, last].filter(Boolean).join(' ') || String(md.full_name || md.name || '').trim()
  return {
    first: first || name.split(/\s+/)[0] || '', last, name,
    display: name || email.split('@')[0], email,
    avatar: typeof md.avatar_url === 'string' && md.avatar_url ? md.avatar_url : null,
    // language of the account (lib/lang.js): emails today, the whole app later; Italian for accounts without one
    lang: accountLang(md),
  }
}

/** Metadata to save for a name typed in two optional fields (also kept as full_name for other readers). */
export function nameMetadata(first, last) {
  const f = String(first || '').trim().slice(0, 60)
  const l = String(last || '').trim().slice(0, 60)
  return { first_name: f || null, last_name: l || null, full_name: [f, l].filter(Boolean).join(' ') || null }
}

/** Two-letter initials for avatars ("Agenzia Rossi" → "AR"). */
export function initials(text) {
  const w = String(text || '').trim().split(/[\s@._-]+/).filter(Boolean)
  return ((w[0]?.[0] || '?') + (w[1]?.[0] || '')).toUpperCase()
}

async function loadInvites() {
  const { data, error } = await supabase.rpc('wa_my_invites')
  return error || !Array.isArray(data) ? [] : data
}

export function AuthProvider({ children }) {
  const [session, setSession] = useState(null)
  const [loading, setLoading] = useState(true)
  const [memberships, setMemberships] = useState([])
  const [legacy, setLegacy] = useState(false)
  const [orgId, setOrgId] = useState(readOrg)
  const [invites, setInvites] = useState([])
  const [canCreateOrg, setCanCreateOrg] = useState(false)

  const apply = useCallback(async (s) => {
    if (!s) { setSession(null); setMemberships([]); setInvites([]); setCanCreateOrg(false); setLoading(false); return }
    setLoading(true)
    // all at once (they were four requests one after the other). The automatic join of invited new accounts (0007)
    // rarely finds anything: only then are the memberships and the "create" right read again.
    const [claimed, first, inv, canFirst] = await Promise.all([
      supabase.rpc('wa_claim_invites').then(({ data }) => Number(data) || 0, () => 0),
      loadMemberships(s.user.id), loadInvites(), loadCanCreate(null),
    ])
    const r = claimed > 0 ? await loadMemberships(s.user.id) : first
    const can = r.legacy ? false : claimed > 0 || canFirst === null ? await loadCanCreate(r.memberships.length) : canFirst
    setMemberships(r.memberships); setLegacy(r.legacy); setInvites(inv); setCanCreateOrg(can); setSession(s); setLoading(false)
  }, [])

  useEffect(() => {
    let alive = true
    let lastUser
    supabase.auth.getSession().then(({ data }) => { if (alive) { lastUser = data.session?.user.id; apply(data.session) } })
    // defer: supabase calls inside the auth callback can deadlock. Token refreshes keep the loaded memberships.
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => {
      setTimeout(() => {
        if (!alive) return
        if (s && s.user.id === lastUser) { setSession(s); return }
        lastUser = s?.user.id
        apply(s)
      }, 0)
    })
    return () => { alive = false; sub.subscription.unsubscribe() }
  }, [apply])

  const refresh = useCallback(async () => {
    const { data } = await supabase.auth.getSession()
    await apply(data.session)
  }, [apply])

  const refreshInvites = useCallback(async () => setInvites(await loadInvites()), [])

  const selectOrg = (id) => { try { localStorage.setItem(ORG_KEY, id) } catch { /* ignore */ } setOrgId(id) }

  const current = memberships.find((m) => m.org_id === orgId) || memberships[0] || null
  const value = {
    session, loading, memberships, legacy, refresh, selectOrg, invites, refreshInvites, canCreateOrg,
    profile: profileOf(session?.user),
    denied: !!session && !loading && memberships.length === 0,
    org: current?.org || null,
    role: current?.role || null,
    isOrgAdmin: current?.role === 'owner' || current?.role === 'admin',
  }
  return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>
}

export const useAuth = () => useContext(AuthCtx)

export const ROLE_LABEL = { owner: 'Titolare', admin: 'Amministratore', collaborator: 'Collaboratore' }
