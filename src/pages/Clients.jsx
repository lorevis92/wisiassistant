import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { Modal, StatusBadge, Toast, useToast, Stat, EmptyState } from '../components/ui'
import { fmtDate, slugify } from '../lib/utils'
import { DEFAULT_MODEL, modelLabel } from '../lib/models'
import { useFeatures } from '../lib/features'
import { useAuth } from '../lib/auth'
import { loadAttentionItems, attentionByClient, ATTENTION } from '../lib/attention'
import AttentionTags from '../components/AttentionTags'

export default function Clients() {
  const [clients, setClients] = useState(null)
  const features = useFeatures()
  const [stats, setStats] = useState({})
  const [todo, setTodo] = useState(null) // client_id → "Da vedere" items (wa_attention) · false = not loaded
  const [open, setOpen] = useState(false)
  const [form, setForm] = useState({ name: '', domain: '', slug: '' })
  const [toast, setToast] = useToast()
  const nav = useNavigate()
  // the database returns only the clients this user can access (RLS); here we narrow to the organization in use
  const { org, isOrgAdmin, legacy } = useAuth()

  const load = async () => {
    let q = supabase.from('wa_clients').select('*').order('created_at', { ascending: false })
    if (!legacy && org?.id) q = q.eq('org_id', org.id)
    const { data } = await q
    setClients(data || [])
    const [{ data: s }, att] = await Promise.all([supabase.from('wa_client_stats').select('*'), loadAttentionItems()])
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
    setOpen(false)
    nav(`/clients/${data.id}/crawling`)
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
        <Stat k="Clienti" v={total} s={todo ? (withTodo ? `${withTodo} con qualcosa da vedere` : 'niente da vedere') : null} />
        <Stat k="Assistenti pronti" v={ready} />
        <Stat k="Conversazioni (30 giorni)" v={convs} />
        {features.inbox ? <Stat k="Escalation aperte" v={openEsc} /> : <Stat k="Pagine indicizzate" v={pages} />}
      </div>

      <div className="card flush">
        {clients?.length === 0 ? (
          isOrgAdmin ? (
            <EmptyState icon="people" title="Ancora nessun cliente" action={<button className="btn primary" onClick={() => setOpen(true)}>Crea il primo cliente</button>}>
              Crea un cliente, mappa il suo sito e in pochi minuti l’assistente è pronto da incollare nel sito.
            </EmptyState>
          ) : (
            <EmptyState icon="people" title="Nessun cliente assegnato">Quando un amministratore ti assegna un cliente, lo trovi qui.</EmptyState>
          )
        ) : (
        <div className="table-scroll">
        <table className="table stack stack-wide">
          <thead>
            <tr>
              <th>Cliente</th><th>Da vedere</th><th>Dominio</th><th>Stato</th><th>Pagine</th><th>Modello</th><th>Conversazioni (30 giorni)</th><th>Canali</th><th>Creato</th>
            </tr>
          </thead>
          <tbody>
            {clients === null && <tr><td colSpan={9} className="empty">Caricamento…</td></tr>}
            {rows?.map((c) => {
              const s = stats[c.id] || {}
              return (
                <tr key={c.id}>
                  <td className="cell-main"><Link to={`/clients/${c.id}`} style={{ color: 'var(--text)', fontWeight: 600 }}>{c.name}</Link></td>
                  <td data-label="Da vedere" className="cell-todo">
                    {todo === null ? <span className="skeleton-line" aria-label="Controllo in corso" /> : todo === false ? <span className="small muted">non disponibile</span>
                      : todo[c.id] ? <AttentionTags items={todo[c.id]} /> : <span className="small muted">niente</span>}
                  </td>
                  <td className="mono" data-label="Dominio"><span className="truncate" style={{ maxWidth: 220 }}>{c.domain?.replace(/^https?:\/\//, '')}</span></td>
                  <td data-label="Stato"><StatusBadge status={c.status === 'ready' && todo && todo[c.id]?.some((x) => x.kind === 'install') ? 'unused' : c.status} /></td>
                  <td className="mono" data-label="Pagine">{s.pages_indexed || 0}</td>
                  <td data-label="Modello">{modelLabel(c.model)}</td>
                  <td className="mono" data-label="Conversazioni (30 giorni)">{s.conversations_30d || 0}</td>
                  <td data-label="Canali"><span className="row" style={{ gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' }}>{(c.channels || ['web']).map((ch) => <span key={ch} className="badge">{ch}</span>)}</span></td>
                  <td className="mono nowrap" data-label="Creato">{fmtDate(c.created_at)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
        </div>
        )}
      </div>

      <Modal open={open} title="Nuovo cliente" onClose={() => setOpen(false)}>
        <form onSubmit={create}>
          <div className="field">
            <label className="label">Nome azienda</label>
            <input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value, slug: slugify(e.target.value) })} required />
          </div>
          <div className="field">
            <label className="label">Sito web</label>
            <input className="input" placeholder="https://www.esempio.ch" value={form.domain} onChange={(e) => setForm({ ...form, domain: e.target.value })} />
            <div className="hint">Il sito da cui l’assistente impara. Puoi aggiungere altri domini dopo.</div>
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
      </Modal>
    </div>
  )
}
