import { useEffect, useState } from 'react'
import { Link, NavLink, Navigate, Route, Routes, useParams } from 'react-router-dom'
import { standaloneUrl, BRAND } from '../../lib/brand'
import { supabase } from '../../lib/supabase'
import { fmtDateTime } from '../../lib/utils'
import { StatusBadge, Spinner, EmptyState } from '../../components/ui'
import Overview from './Overview'
import Crawling from './Crawling'
import Knowledge from './Knowledge'
import Conversations from './Conversations'
import ClientInbox from './ClientInbox'
import ClientReports from './ClientReports'
import Settings from './Settings'
import PortalSettings from './PortalSettings'
import Leads from './Leads'
import TestLab from './TestLab'
import { useFeatures } from '../../lib/features'
import { useAuth } from '../../lib/auth'

// [path, label, platform feature flag that must be on (wa_settings, see src/lib/features.js)]
const TABS = [
  ['', 'Panoramica'],
  ['crawling', 'Crawling'],
  ['knowledge', 'Knowledge'],
  ['conversations', 'Conversazioni'],
  ['inbox', 'Inbox', 'inbox'],
  ['leads', 'Lead', 'leads'],
  ['reports', 'Report'],
  ['tests', 'Prova'],
  ['settings', 'Impostazioni'],
]

export default function ClientPage() {
  const { id } = useParams()
  const [client, setClient] = useState(null)

  const [missing, setMissing] = useState(false)
  const features = useFeatures()
  const { org, memberships, selectOrg } = useAuth()
  // a client opened from a link belongs to its organization: make it the one in use (sidebar, Clienti, Team)
  useEffect(() => {
    if (client?.org_id && client.org_id !== org?.id && memberships.some((m) => m.org_id === client.org_id)) selectOrg(client.org_id)
  }, [client?.org_id])
  const reload = async () => {
    // RLS returns nothing for a client the user cannot access (not in the org, or not assigned to a collaborator)
    const { data } = await supabase.from('wa_clients').select('*').eq('id', id).maybeSingle()
    setMissing(!data)
    if (data) setClient(data)
  }

  useEffect(() => { reload() }, [id])
  useEffect(() => { if (client?.name) document.title = `${client.name} · ${BRAND}`; return () => { document.title = BRAND } }, [client?.name])

  useEffect(() => {
    const ch = supabase.channel(`client-${id}`)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'wa_clients', filter: `id=eq.${id}` }, (p) => setClient(p.new))
      .subscribe()
    return () => { supabase.removeChannel(ch) }
  }, [id])

  if (missing) {
    return (
      <div className="page">
        <EmptyState icon="people" title="Cliente non disponibile" action={<Link className="btn" to="/clients">Torna ai clienti</Link>}>
          Questo cliente non esiste oppure non ti è stato assegnato.
        </EmptyState>
      </div>
    )
  }
  if (!client || !features.loaded) return <Spinner />
  const overview = `/clients/${id}`

  return (
    <div className="page">
      <div className="page-head" style={{ marginBottom: 18 }}>
        <div style={{ minWidth: 0 }}>
          <nav className="crumbs" aria-label="Percorso"><Link to="/clients">Clienti</Link> <span aria-hidden="true">/</span> {client.name}</nav>
          <div className="row wrap" style={{ gap: 12 }}>
            <h1>{client.name}</h1>
            <StatusBadge status={client.status} />
          </div>
          {client.domain && <a className="mono small" href={client.domain} target="_blank" rel="noopener" style={{ color: 'var(--textSecondary)', display: 'inline-block', marginTop: 6 }}>{client.domain.replace(/^https?:\/\//, '')}</a>}
        </div>
        <a className="btn" href={standaloneUrl(client.slug)} target="_blank" rel="noopener">
          Apri la chat
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" /></svg>
        </a>
      </div>

      {client.last_recrawl_status === 'review' && (
        <div className="callout warn row between wrap" role="status" style={{ marginBottom: 16 }}>
          <span className="small">
            <StatusBadge status="review" /> <b>Aggiornamento automatico da verificare</b>{client.last_recrawl_at ? ` (${fmtDateTime(client.last_recrawl_at)})` : ''}: {client.last_recrawl_error || 'troppi errori durante la lettura del sito'}
            <span className="secondary"> · Per sicurezza nulla è stato modificato o rimosso: l’assistente continua a usare i contenuti indicizzati in precedenza. Controlla il sito, poi usa “Esegui ora” nelle impostazioni.</span>
          </span>
          <NavLink className="btn sm" to={`/clients/${id}/crawling`}>Vedi storico</NavLink>
        </div>
      )}
      {client.last_recrawl_status === 'error' && (
        <div className="callout danger row between wrap" style={{ marginBottom: 16 }}>
          <span className="small">
            <StatusBadge status="failed" /> <b>Aggiornamento automatico non riuscito</b>{client.last_recrawl_at ? ` il ${fmtDateTime(client.last_recrawl_at)}` : ''}: {client.last_recrawl_error || 'errore sconosciuto'}
            <span className="secondary"> · L’assistente continua a usare i contenuti indicizzati in precedenza.</span>
          </span>
          <NavLink className="btn sm" to={`/clients/${id}/crawling`}>Vedi storico</NavLink>
        </div>
      )}

      <nav className="subnav" aria-label="Sezioni del cliente">
        {TABS.filter(([, , flag]) => !flag || features[flag]).map(([path, label]) => (
          <NavLink key={path} to={`/clients/${id}/${path}`} end={path === ''} className={({ isActive }) => (isActive ? 'active' : '')}>
            {label}
            {path === 'crawling' && ['crawling', 'mapping'].includes(client.status) && <span className="nav-live" title="Lettura del sito in corso" aria-label="Lettura del sito in corso" />}
          </NavLink>
        ))}
      </nav>

      <Routes>
        <Route index element={<Overview client={client} />} />
        <Route path="crawling" element={<Crawling client={client} reload={reload} />} />
        <Route path="knowledge" element={<Knowledge client={client} />} />
        <Route path="conversations" element={<Conversations client={client} />} />
        {/* hidden functions (platform flags off): direct links go back to the overview; code and data are kept */}
        <Route path="inbox" element={features.inbox ? <ClientInbox client={client} /> : <Navigate to={overview} replace />} />
        <Route path="leads" element={features.leads ? <Leads client={client} /> : <Navigate to={overview} replace />} />
        <Route path="reports" element={<ClientReports client={client} reload={reload} />} />
        <Route path="settings/*" element={<SettingsTabs client={client} reload={reload} />} />
        <Route path="tests" element={<TestLab client={client} />} />
      </Routes>
    </div>
  )
}

/** Impostazioni: the assistant's settings and, apart, the client portal (its own save). */
function SettingsTabs({ client, reload }) {
  const [fresh, setFresh] = useState(0)
  useEffect(() => {
    // new suggestions from the client portal (migration 0026; nothing when not run)
    supabase.from('wa_portal_suggestions').select('id', { count: 'exact', head: true }).eq('client_id', client.id).eq('status', 'new')
      .then(({ count, error }) => setFresh(error ? 0 : count || 0))
  }, [client.id])
  const base = `/clients/${client.id}/settings`
  return (
    <>
      <nav className="tabs-inline" aria-label="Impostazioni">
        <NavLink to={base} end className={({ isActive }) => (isActive ? 'active' : '')}>Assistente</NavLink>
        <NavLink to={`${base}/portal`} className={({ isActive }) => (isActive ? 'active' : '')}>
          Portale cliente{fresh > 0 && <span className="badge yellow" style={{ marginLeft: 6 }} title="Suggerimenti nuovi dal cliente">{fresh}</span>}
        </NavLink>
      </nav>
      <Routes>
        <Route index element={<Settings client={client} reload={reload} />} />
        <Route path="portal" element={<PortalSettings client={client} />} />
        <Route path="*" element={<Navigate to={base} replace />} />
      </Routes>
    </>
  )
}
