import { useEffect, useState } from 'react'
import { Link, useNavigate, useLocation } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { Modal, StatusBadge, Toast, useToast, Stat, EmptyState } from '../components/ui'
import { fmtDate, slugify } from '../lib/utils'
import { DEFAULT_MODEL, modelLabel } from '../lib/models'
import { useFeatures } from '../lib/features'
import { useAuth } from '../lib/auth'
import { loadAttentionItems, attentionByClient, ATTENTION } from '../lib/attention'
import AttentionTags from '../components/AttentionTags'
import ClientAvatar, { AVATAR_COLS } from '../components/ClientAvatar'
import SiteStyleReview from '../components/SiteStyle'
import { reportWith, writeKit } from '../lib/brandKit'

export default function Clients() {
  const [clients, setClients] = useState(null)
  const features = useFeatures()
  const [stats, setStats] = useState({})
  const [todo, setTodo] = useState(null) // client_id → "Da vedere" items (wa_attention) · false = not loaded
  const [open, setOpen] = useState(false)
  const [form, setForm] = useState({ name: '', domain: '', slug: '' })
  const [created, setCreated] = useState(null) // the new client, while its look is prepared from the site
  const [toast, setToast] = useToast()
  const nav = useNavigate()
  // back here after "Elimina cliente": its confirmation, shown once (the history entry forgets it)
  const location = useLocation()
  useEffect(() => {
    if (!location.state?.toast) return
    setToast(location.state.toast)
    nav(location.pathname, { replace: true, state: null })
  }, [location.state])
  // the database returns only the clients this user can access (RLS); here we narrow to the organization in use
  const { org, isOrgAdmin, legacy } = useAuth()

  // clients, their figures and "Da vedere" in parallel (they were one after the other); only the columns shown
  const load = async () => {
    let q = supabase.from('wa_clients').select(`id,name,domain,status,model,channels,created_at,${AVATAR_COLS}`).order('created_at', { ascending: false })
    if (!legacy && org?.id) q = q.eq('org_id', org.id)
    const [{ data }, { data: s }, att] = await Promise.all([
      q, supabase.from('wa_client_stats').select('client_id,conversations_30d,open_escalations,pages_indexed'), loadAttentionItems(),
    ])
    setClients(data || [])
    const m = {}
    for (const r of s || []) m[r.client_id] = r
    setStats(m)
    if (!att) setTodo(false)
    else { const t = {}; for (const g of attentionByClient(att)) t[g.client_id] = g.items; setTodo(t) }
  }
  useEffect(() => { load() }, [org?.id])

  const create = async (e) => {
    e.preventDefault()
    let domain = form.domain.trim()
    if (domain && !/^https?:\/\//i.test(domain)) domain = `https://${domain}`
    const slug = form.slug || slugify(form.name)
    const { data, error } = await supabase.from('wa_clients').insert({
      name: form.name.trim(), domain, slug, model: DEFAULT_MODEL, ...(!legacy && org?.id ? { org_id: org.id } : {}),
    }).select().single()
    if (error) return setToast(error.message)
    // with a site: its look is prepared now (a few seconds, never the whole crawl), then confirmed in the preview
    if (domain) { setCreated(data); return }
    setOpen(false)
    nav(`/clients/${data.id}/crawling`)
  }
  const goOn = (c, to = 'crawling') => { setOpen(false); setCreated(null); setForm({ name: '', domain: '', slug: '' }); nav(`/clients/${c.id}/${to}`) }
  // the chat's look; the report starts with the same logo (its document version) and colour and follows the assistant;
  // the brand kit (every logo and colour found) is written on its own, so a database without migration 0039 still saves the rest
  const applyStyle = async (patch, edit, brand) => {
    const c = created
    const row = { widget: { ...(c.widget || {}), ...patch } }
    if (brand?.report && c.report_brand !== undefined) row.report_brand = reportWith(c.report_brand || {}, brand.report)
    const { error } = await supabase.from('wa_clients').update(row).eq('id', c.id)
    if (error) setToast(`Aspetto non salvato: ${error.message}. Puoi impostarlo nelle impostazioni.`)
    else if (brand?.brand_kit && !(await writeKit(c.id, brand.brand_kit))) setToast('Aspetto salvato. Per ritrovare loghi e colori del sito in report e portale esegui la migrazione 0039_brand_kit.sql.')
    goOn(c, edit ? 'settings#aspetto' : 'crawling')
  }

  const total = clients?.length || 0
  const ready = clients?.filter((c) => c.status === 'ready').length || 0
  const convs = (clients || []).reduce((a, c) => a + (stats[c.id]?.conversations_30d || 0), 0)
  const openEsc = (clients || []).reduce((a, c) => a + (stats[c.id]?.open_escalations || 0), 0)
  const pages = (clients || []).reduce((a, c) => a + (Number(stats[c.id]?.pages_indexed) || 0), 0)
  // clients with something to see first (most urgent first), then the rest as before
  const rank = (c) => { const it = todo && todo[c.id]; return it ? Math.min(...it.map((x) => x.rank)) - (it.some((x) => ATTENTION[x.kind].urgent) ? 100 : 0) : 1000 }
  const rows = todo ? [...(clients || [])].sort((a, b) => rank(a) - rank(b)) : clients
  const withTodo = todo ? (clients || []).filter((c) => todo[c.id]).length : 0

  return (
    <div className="page">
      <Toast msg={toast} />
      <div className="page-head">
        <div>
          {org?.name && <nav className="crumbs" aria-label="Percorso"><Link to="/">Organizzazioni</Link> <span aria-hidden="true">/</span> {org.name}</nav>}
          <h1>Clienti</h1>
          <p className="lead" style={{ margin: '6px 0 0' }}>{isOrgAdmin ? 'Ogni cliente ha i propri contenuti, il proprio modello AI e i propri canali.' : 'I clienti che ti sono stati assegnati.'}</p>
        </div>
        {isOrgAdmin && <button className="btn primary" onClick={() => setOpen(true)}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
          Nuovo cliente
        </button>}
      </div>

      <div className="grid4" style={{ marginBottom: 24 }}>
        {/* "–" while loading: never a 0 that is not true */}
        <Stat k="Clienti" v={clients ? total : '–'} s={todo ? (withTodo ? `${withTodo} con qualcosa da vedere` : 'niente da vedere') : null} />
        <Stat k="Assistenti pronti" v={clients ? ready : '–'} />
        <Stat k="Conversazioni (30 giorni)" v={clients ? convs : '–'} />
        {features.inbox ? <Stat k="Escalation aperte" v={clients ? openEsc : '–'} /> : <Stat k="Pagine indicizzate" v={clients ? pages : '–'} />}
      </div>

      {clients?.length === 0 ? (
        <div className="card">
          {isOrgAdmin ? (
            <EmptyState icon="people" title="Ancora nessun cliente" action={<button className="btn primary" onClick={() => setOpen(true)}>Crea il primo cliente</button>}>
              Crea un cliente, mappa il suo sito e in pochi minuti l’assistente è pronto da incollare nel sito.
            </EmptyState>
          ) : (
            <EmptyState icon="people" title="Nessun cliente assegnato">Quando un amministratore ti assegna un cliente, lo trovi qui.</EmptyState>
          )}
        </div>
      ) : (
        /* one card per client, all the same height: name and state, what to see, then the same five facts in the same
           place; reads the same on a phone (the 9-column table scrolled sideways) */
        <ul className="client-grid" aria-label="Clienti" aria-busy={clients === null}>
          {clients === null && [0, 1, 2].map((i) => <li key={i} className="client-card is-loading" aria-hidden="true"><span className="skeleton-line" /><span className="skeleton-line" /><span className="skeleton-line" /></li>)}
          {rows?.map((c) => {
            const s = stats[c.id] || {}
            const items = todo && todo[c.id]
            const urgent = items && items.some((x) => ATTENTION[x.kind].urgent)
            return (
              <li key={c.id} className={`client-card ${urgent ? 'urgent' : ''}`}>
                <div className="client-card-top">
                  <span className="client-card-id">
                    <ClientAvatar client={c} size={36} />
                    <Link to={`/clients/${c.id}`} className="client-card-name">{c.name}</Link>
                  </span>
                  <StatusBadge status={c.status === 'ready' && items?.some((x) => x.kind === 'install') ? 'unused' : c.status} />
                </div>
                {c.domain && <div className="client-card-domain mono small" title={c.domain}>{c.domain.replace(/^https?:\/\//, '').replace(/\/$/, '')}</div>}
                <div className="client-card-todo">
                  <span className="client-card-label">Da vedere</span>
                  {todo === null ? <span className="skeleton-line" aria-label="Controllo in corso" /> : todo === false ? <span className="small muted">non disponibile</span>
                    : items ? <AttentionTags items={items} /> : <span className="small muted">niente</span>}
                </div>
                <dl className="client-card-facts">
                  <div><dt>Conversazioni</dt><dd className="num">{s.conversations_30d || 0}<span className="muted"> in 30 giorni</span></dd></div>
                  <div><dt>Pagine</dt><dd className="num">{s.pages_indexed || 0}</dd></div>
                  <div><dt>Modello</dt><dd>{modelLabel(c.model)}</dd></div>
                  <div><dt>Canali</dt><dd>{(c.channels || ['web']).join(', ')}</dd></div>
                  <div><dt>Creato</dt><dd className="num">{fmtDate(c.created_at)}</dd></div>
                </dl>
              </li>
            )
          })}
        </ul>
      )}

      <Modal open={open} title={created ? `L’aspetto di ${created.name}` : 'Nuovo cliente'} width={created ? 1040 : 560} onClose={() => (created ? goOn(created) : setOpen(false))}>
        {created ? (
          <SiteStyleReview client={created} widget={created.widget || {}} mode="create" onApply={applyStyle} onSkip={() => goOn(created)} />
        ) : (
        <form onSubmit={create}>
          <div className="field">
            <label className="label">Nome azienda</label>
            <input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value, slug: slugify(e.target.value) })} required />
          </div>
          <div className="field">
            <label className="label">Sito web</label>
            <input className="input" placeholder="https://www.esempio.ch" value={form.domain} onChange={(e) => setForm({ ...form, domain: e.target.value })} />
            <div className="hint">Il sito da cui l’assistente impara. Da qui prepariamo anche logo, colore e testi della chat. Puoi aggiungere altri domini dopo.</div>
          </div>
          <div className="field">
            <label className="label">Slug (URL pagina standalone)</label>
            <input className="input mono" value={form.slug} onChange={(e) => setForm({ ...form, slug: slugify(e.target.value) })} required />
            <div className="hint">La chat sarà raggiungibile su /c/{form.slug || 'slug'}</div>
          </div>
          <div className="row" style={{ justifyContent: 'flex-end', marginTop: 8 }}>
            <button type="button" className="btn ghost" onClick={() => setOpen(false)}>Annulla</button>
            <button className="btn primary">Crea e mappa il sito</button>
          </div>
        </form>
        )}
      </Modal>
    </div>
  )
}
