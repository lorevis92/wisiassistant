import { useEffect, useRef, useState } from 'react'
import { Link, NavLink, Navigate, Route, Routes, useLocation, useParams } from 'react-router-dom'
import { standaloneUrl, BRAND } from '../../lib/brand'
import { supabase, realOnly } from '../../lib/supabase'
import { useRecrawlRun, RecrawlRunButton, RecrawlRunStatus, recrawlMeaning, AckRecrawlButton } from '../../components/RecrawlRun'
import { fmtDateTime } from '../../lib/utils'
import { jobMessage } from '../../lib/crawlErrors'
import { TechDetails } from '../../components/CrawlErrors'
import { StatusBadge, Spinner, EmptyState } from '../../components/ui'
import ClientAvatar from '../../components/ClientAvatar'
import Overview from './Overview'
import Crawling from './Crawling'
import Knowledge from './Knowledge'
import Conversations from './Conversations'
import ClientInbox from './ClientInbox'
import ClientReports from './ClientReports'
import Settings from './Settings'
import PortalSettings from './PortalSettings'
import Integrations from './Integrations'
import Leads from './Leads'
import TestLab from './TestLab'
import { useFeatures } from '../../lib/features'
import { useAuth } from '../../lib/auth'

// [path, label, platform feature flag that must be on (wa_settings, see src/lib/features.js)]
const TABS = [
  ['', 'Panoramica'],
  ['crawling', 'Crawling'],
  ['knowledge', 'Contenuti'],
  ['conversations', 'Conversazioni'],
  ['inbox', 'Inbox', 'inbox'],
  ['leads', 'Lead', 'leads'],
  ['reports', 'Report'],
  ['tests', 'Prova'],
  ['integrations', 'Integrazioni'],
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
  // a ready assistant that never had a real conversation (the Prova tab's tests do not count)
  const [unused, setUnused] = useState(false)
  useEffect(() => {
    let live = true
    realOnly((real) => { const q = supabase.from('wa_conversations').select('id', { count: 'exact', head: true }).eq('client_id', id); return real ? q.eq('is_test', false) : q })
      .then(({ count, error }) => { if (live) setUnused(!error && count === 0) })
    return () => { live = false }
  }, [id])
  useEffect(() => { if (client?.name) document.title = `${client.name} · ${BRAND}`; return () => { document.title = BRAND } }, [client?.name])

  useEffect(() => {
    const ch = supabase.channel(`client-${id}`)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'wa_clients', filter: `id=eq.${id}` }, (p) => setClient(p.new))
      .subscribe()
    return () => { supabase.removeChannel(ch) }
  }, [id])

  // tabs off-screen on a narrow screen: fade the edge that has more, and bring the active tab into view
  const here = useLocation().pathname.replace(/\/+$/, '')
  const subnav = useRef(null)
  const [more, setMore] = useState('')
  const edges = () => {
    const el = subnav.current
    if (!el) return
    const start = el.scrollLeft > 4
    const end = el.scrollLeft + el.clientWidth < el.scrollWidth - 4
    setMore(start && end ? 'both' : start ? 'start' : end ? 'end' : '')
  }
  useScrollMemory(here, subnav)
  // only the bar scrolls, sideways, and only when the tab changes: scrollIntoView also moved the whole page up to the
  // bar on every render (coming back to the browser tab, a save, a live update)
  useEffect(() => {
    const el = subnav.current
    const a = el?.querySelector('a.active')
    if (!a) return
    const left = a.getBoundingClientRect().left - el.getBoundingClientRect().left + el.scrollLeft
    if (left < el.scrollLeft) el.scrollLeft = left
    else if (left + a.offsetWidth > el.scrollLeft + el.clientWidth) el.scrollLeft = left + a.offsetWidth - el.clientWidth
  }, [here, !!client && features.loaded])
  useEffect(() => {
    const el = subnav.current
    if (!el) return
    edges()
    if (typeof ResizeObserver !== 'function') return
    const ro = new ResizeObserver(edges)
    ro.observe(el)
    return () => ro.disconnect()
  })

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
          <nav className="crumbs" aria-label="Percorso">
            {org?.name && <><Link to="/" title="Le tue organizzazioni">{org.name}</Link> <span aria-hidden="true">/</span> </>}
            <Link to="/clients">Clienti</Link> <span aria-hidden="true">/</span> <span aria-current="page"><ClientAvatar client={client} size={18} />{client.name}</span>
          </nav>
          <div className="row wrap" style={{ gap: 12 }}>
            <h1 className="client-name-with-av"><ClientAvatar client={client} size={38} />{client.name}</h1>
            <StatusBadge status={client.status === 'ready' && unused ? 'unused' : client.status} />
          </div>
          {client.domain && <a className="mono small" href={client.domain} target="_blank" rel="noopener" style={{ color: 'var(--textSecondary)', display: 'inline-block', marginTop: 6 }}>{client.domain.replace(/^https?:\/\//, '')}</a>}
        </div>
        <a className="btn" href={standaloneUrl(client.slug)} target="_blank" rel="noopener">
          Apri la chat
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" /></svg>
        </a>
      </div>

      {/* on the Panoramica the same thing is the first lines of "Da vedere" */}
      {['review', 'error'].includes(client.last_recrawl_status) && here !== `/clients/${id}` && <RecrawlNotice client={client} reload={reload} />}

      <nav className="subnav" aria-label="Sezioni del cliente" ref={subnav} data-more={more || undefined} onScroll={edges}>
        {TABS.filter(([, , flag]) => !flag || features[flag]).map(([path, label]) => (
          <NavLink key={path} to={path ? `/clients/${id}/${path}` : `/clients/${id}`} end={path === ''}
            // Panoramica is active at /clients/:id with or without the trailing slash
            className={({ isActive }) => (isActive || (path === '' && here === `/clients/${id}`) ? 'active' : '')}
            aria-current={path === '' && here === `/clients/${id}` ? 'page' : undefined}>
            {label}
            {path === 'crawling' && ['crawling', 'mapping'].includes(client.status) && <span className="nav-live" title="Lettura del sito in corso" aria-label="Lettura del sito in corso" />}
          </NavLink>
        ))}
      </nav>

      <Routes>
        <Route index element={<Overview client={client} reload={reload} />} />
        <Route path="crawling" element={<Crawling client={client} reload={reload} />} />
        <Route path="knowledge" element={<Knowledge client={client} />} />
        <Route path="conversations" element={<Conversations client={client} />} />
        {/* hidden functions (platform flags off): direct links go back to the overview; code and data are kept */}
        <Route path="inbox" element={features.inbox ? <ClientInbox client={client} /> : <Navigate to={overview} replace />} />
        <Route path="leads" element={features.leads ? <Leads client={client} /> : <Navigate to={overview} replace />} />
        <Route path="reports" element={<ClientReports client={client} reload={reload} />} />
        <Route path="integrations/*" element={<Integrations client={client} reload={reload} />} />
        <Route path="settings/*" element={<SettingsTabs client={client} reload={reload} />} />
        <Route path="tests" element={<TestLab client={client} />} />
        <Route path="*" element={<Navigate to={overview} replace />} />
      </Routes>
    </div>
  )
}

// where the page was scrolled to in each tab of a client (this browser tab only, until a reload)
const scrolled = new Map()

/**
 * Coming back to a tab puts the page where it was left. The tab's content often loads after it is shown, so the
 * position is set again as the page grows, until it is reached, the user scrolls or clicks, or 4 seconds pass.
 * A tab not opened yet starts at its top (the section tabs stay in view), not halfway down the previous tab's height.
 */
function useScrollMemory(path, subnav) {
  const restoring = useRef(false)
  useEffect(() => {
    let frame = 0
    const save = () => {
      if (restoring.current || frame) return
      frame = requestAnimationFrame(() => { frame = 0; scrolled.set(path, window.scrollY) })
    }
    window.addEventListener('scroll', save, { passive: true })
    return () => { window.removeEventListener('scroll', save); cancelAnimationFrame(frame) }
  }, [path])
  useEffect(() => {
    const target = scrolled.get(path)
    if (target === undefined) {
      const nav = subnav.current
      if (nav) {
        const top = Math.max(0, nav.getBoundingClientRect().top + window.scrollY - 12)
        if (window.scrollY > top) window.scrollTo(0, top)
      }
      return
    }
    restoring.current = true
    let done = false
    const go = () => {
      if (done) return
      window.scrollTo(0, target)
      if (Math.abs(window.scrollY - target) < 2) stop()
    }
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(go) : null
    const stop = () => {
      if (done) return
      done = true
      restoring.current = false
      ro?.disconnect()
      clearTimeout(timer)
      for (const e of ['wheel', 'touchstart', 'keydown', 'mousedown']) window.removeEventListener(e, stop)
    }
    const timer = setTimeout(stop, 4000)
    for (const e of ['wheel', 'touchstart', 'keydown', 'mousedown']) window.addEventListener(e, stop, { passive: true })
    // body and html are fixed to the window's height: .main is what grows as the tab's content loads
    ro?.observe(document.querySelector('.main') || document.body)
    go()
    return stop
  }, [path])
}

/** Impostazioni: the assistant's own settings and, apart, the client portal (each with its own save). Channels and actions are in Integrazioni. */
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
        {/* old address of the bookings (emails already sent point here) */}
        <Route path="actions" element={<Navigate to={`/clients/${client.id}/integrations/google-calendar`} replace />} />
        <Route path="portal" element={<PortalSettings client={client} />} />
        <Route path="*" element={<Navigate to={base} replace />} />
      </Routes>
    </>
  )
}

/**
 * The last automatic update needs a look (too many errors: nothing was changed) or failed. Says what happened in one
 * line, what it means for the assistant, and offers both ways forward: see the history, or run it again now.
 */
function RecrawlNotice({ client, reload }) {
  const { state, run } = useRecrawlRun(client.id)
  const review = client.last_recrawl_status === 'review'
  return (
    <div className={`callout ${review ? 'warn' : 'danger'} recrawl-notice`} role="status">
      <div className="small">
        <b>{review ? 'Aggiornamento automatico da verificare' : 'Aggiornamento automatico non riuscito'}</b>
        {client.last_recrawl_at ? <span className="secondary"> · {fmtDateTime(client.last_recrawl_at)}</span> : null}
        <div className="secondary" style={{ marginTop: 2 }}>
          {recrawlMeaning(review)}
          {client.last_recrawl_error && jobMessage(client.last_recrawl_error).text ? <> {jobMessage(client.last_recrawl_error).text}</> : null}
          <TechDetails tech={jobMessage(client.last_recrawl_error).tech} />
        </div>
        <RecrawlRunStatus state={state} />
      </div>
      <div className="row wrap" style={{ gap: 8 }}>
        <NavLink className="btn sm" to={`/clients/${client.id}/crawling`}>Vedi cosa è successo</NavLink>
        <RecrawlRunButton state={state} run={run} />
        <AckRecrawlButton clientId={client.id} onDone={reload} />
      </div>
    </div>
  )
}
