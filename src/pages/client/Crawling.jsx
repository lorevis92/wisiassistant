import { useEffect, useMemo, useRef, useState } from 'react'
import { supabase, callCrawler, fetchAll } from '../../lib/supabase'
import { StatusBadge, Toast, useToast, Modal, EmptyState, ConfirmModal, RowMenu } from '../../components/ui'
import CrawlNews from '../../components/CrawlNews'
import { excludeForever, restoreExcluded, loadExclusions, discardPages } from '../../lib/crawlExclusions'
import { jobOutcome, toCheckLabel, jobMessage, pageError } from '../../lib/crawlErrors'
import { TechDetails, JobOutcomeBadge, JobMessage, FailedActions, FailedReason, FailedPagesList, UndoToast } from '../../components/CrawlErrors'
import { fmtDateTime, matchesPattern, staleYear, urlPathPrefixes, batched } from '../../lib/utils'
import LastCrawl, { jobDuration } from '../../components/LastCrawl'
import { AUTO_RULES, AUTO_RULE_LABEL } from '../../lib/crawlRules'
import { clientSources, sourceOf, sourceName, shortUrl, sameSource, newSourceId } from '../../lib/sources'

const StaleBadge = ({ year }) => (year ? <span className="badge yellow" title={`Anno ${year} nel titolo o nell’URL: la pagina potrebbe essere obsoleta`}>⚠ {year}</span> : null)

/**
 * Crawling page, as one flow:
 *  1. Trova le pagine   → mapping (sitemaps + links, live progress), rules shown in a compact box
 *  2. Scegli le pagine  → filters and quick selection (all, none, new, modified, by site section), live counts
 *  3. Avvia il crawling → the sticky action bar's main button (light confirmation only for very large crawls)
 *  4. Risultato         → summary, "Vedi le pagine indicizzate"; every failed page with Riprova / Scarta (and "Scarta tutte"),
 *                         in plain words ("Dettagli tecnici" folded away). A few failures next to the pages read are
 *                         "Completato, 1 pagina da controllare", not "Errore" (lib/crawlErrors.js → jobOutcome).
 * While a crawl runs, a panel at the top shows progress, speed, remaining time and live counters, with Pausa/Riprendi
 * and Interrompi (crawler: POST /crawl/control); every page of the crawl shows its own state (GET /crawl/status).
 * The crawl runs on the crawler: leaving the page or closing the browser does not stop it, coming back shows it again.
 * Then: Pagine indicizzate (state of the indexed pages), history of the runs, include/exclude rules.
 */
const ACTIVE = ['queued', 'mapping', 'running', 'paused']
const BIG_CRAWL = 300 // pages: above this the start asks a light confirmation
const seenKey = (cid) => `wa-crawl-summary-seen-${cid}`

export default function Crawling({ client, reload }) {
  const [tab, setTab] = useState('crawl') // crawl | pages
  const [toast, setToast] = useToast()
  const [job, setJob] = useState(null)
  const [lastDone, setLastDone] = useState(null) // last finished job, for the time estimate
  const [summaryFor, setSummaryFor] = useState(null) // finished job whose summary is shown (step 4)
  const [live, setLive] = useState({}) // url → [state, detail] of the current / last crawl (this crawler process)

  // the client's latest job, live
  useEffect(() => {
    const read = () => supabase.from('wa_crawl_jobs').select('*').eq('client_id', client.id).order('created_at', { ascending: false }).limit(1).maybeSingle().then(({ data }) => setJob(data))
    read()
    supabase.from('wa_crawl_jobs').select('*').eq('client_id', client.id).in('status', ['done']).order('created_at', { ascending: false }).limit(1).maybeSingle().then(({ data }) => setLastDone(data))
    const ch = supabase.channel(`jobs-${client.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'wa_crawl_jobs', filter: `client_id=eq.${client.id}` }, (p) => {
        if (!p.new?.id) return
        setJob((cur) => (!cur || cur.id === p.new.id || p.eventType === 'INSERT' ? p.new : cur))
        if (['done', 'error', 'cancelled', 'review'].includes(p.new.status)) { reload(); if (p.new.status === 'done') setLastDone(p.new) }
      }).subscribe()
    return () => { supabase.removeChannel(ch) }
  }, [client.id])

  const active = job && ACTIVE.includes(job.status)
  // a finished crawl shows its summary until it is closed (remembered per job, also after a reload)
  useEffect(() => {
    if (!job || active) { setSummaryFor(null); return }
    let seen = ''
    try { seen = localStorage.getItem(seenKey(client.id)) || '' } catch { /* private mode */ }
    const recent = job.finished_at && Date.now() - new Date(job.finished_at).getTime() < 7 * 86400000
    setSummaryFor(recent && seen !== job.id && ['done', 'error', 'cancelled', 'review'].includes(job.status) && job.trigger === 'manual' ? job : null)
  }, [job?.id, job?.status, active])
  const closeSummary = () => { try { localStorage.setItem(seenKey(client.id), job.id) } catch { /* ignore */ } setSummaryFor(null) }

  // live state of every page while the crawl runs (and once more at the end)
  useEffect(() => {
    if (!job) return
    let off = false
    let timer = null
    const tick = async () => {
      try {
        const s = await callCrawler(`/crawl/status?client_id=${client.id}`, null, 'GET')
        if (!off && s.job_id === job.id) setLive(Object.fromEntries((s.pages || []).map(([u, st, d]) => [u, [st, d]])))
      } catch { /* older crawler: no per-page states */ }
      if (!off && ACTIVE.includes(job.status)) timer = setTimeout(tick, 2500)
    }
    tick()
    return () => { off = true; clearTimeout(timer) }
  }, [job?.id, job?.status])

  const control = async (action) => {
    try { await callCrawler('/crawl/control', { client_id: client.id, action }) } catch (e) { setToast(e.message) }
  }

  // the failed pages of the last crawl: live states of the crawler, else (after a restart of the crawler) the pages
  // whose last attempt failed during that job. "Scarta" hides them at once; "Annulla" brings them back.
  const [discarded, setDiscarded] = useState(new Set())
  const [dbFailed, setDbFailed] = useState([])
  const [undo, setUndo] = useState(null)
  const [acting, setActing] = useState(false)
  const [exclTick, setExclTick] = useState(0) // exclusions changed here: the lists that show them read them again
  useEffect(() => {
    setDbFailed([])
    if (!job || active || !(job.error_count > 0) || !job.started_at) return
    supabase.from('wa_pages').select('url,error,last_error').eq('client_id', client.id).eq('kind', 'page').gte('last_failed_at', job.started_at).limit(2000)
      .then(({ data, error }) => { if (!error) setDbFailed((data || []).map((p) => ({ url: p.url, detail: p.last_error || p.error || '' }))) })
  }, [job?.id, job?.status])
  const liveFailed = Object.entries(live).filter(([, s]) => s[0] === 'error').map(([url, s]) => ({ url, detail: s[1] || '' }))
  const failed = (liveFailed.length ? liveFailed : dbFailed).filter((p) => !discarded.has(p.url))

  const retry = async (urls) => {
    const list = urls.filter((u) => !discarded.has(u))
    if (!list.length) return setToast('Nessuna pagina con errore da riprovare')
    setActing(true)
    try { await callCrawler('/crawl', { client_id: client.id, urls: list }); setToast(list.length === 1 ? 'Nuovo tentativo sulla pagina' : `Nuovo tentativo su ${list.length} pagine`); closeSummary() } catch (e) { setToast(e.message) }
    setActing(false)
  }
  const discard = async (urls) => {
    if (!urls.length) return
    setActing(true)
    try {
      const r = await discardPages(client.id, urls)
      setDiscarded((cur) => new Set([...cur, ...urls])); setExclTick((n) => n + 1)
      setUndo({
        msg: urls.length === 1 ? 'Pagina scartata: nessun crawling la richiederà più.' : `${urls.length} pagine scartate: nessun crawling le richiederà più.`,
        run: async () => {
          try {
            if (r.ids.length) await restoreExcluded(r.ids)
            setDiscarded((cur) => { const n = new Set(cur); urls.forEach((u) => n.delete(u)); return n }); setExclTick((n) => n + 1)
            if (r.refill.length) {
              // pages that had content: indexed again, so nothing is lost
              try { await callCrawler('/crawl', { client_id: client.id, urls: r.refill }); setToast('Ripristinate: le pagine che avevano contenuto vengono indicizzate di nuovo') } catch { setToast('Ripristinate. Per rimettere il loro contenuto usa “Riprova” quando il crawling in corso finisce') }
            } else setToast(urls.length === 1 ? 'Pagina ripristinata' : 'Pagine ripristinate')
          } catch (e) { setToast(e.message) }
        },
      })
    } catch (e) { setToast(e.message) }
    setActing(false)
  }

  return (
    <div className="col" style={{ gap: 16 }}>
      <Toast msg={undo ? '' : toast} />
      <UndoToast undo={undo} onClose={() => setUndo(null)} />
      {active && <CrawlPanel job={job} onControl={control} />}
      {!active && summaryFor && <CrawlSummary job={summaryFor} failed={failed} busy={acting} onPages={() => { setTab('pages'); closeSummary() }} onRetry={retry} onDiscard={discard} onClose={closeSummary} />}
      {!active && !summaryFor && <LastCrawl client={client} />}
      <CrawlNews client={client} setToast={setToast} onChange={reload} />
      <div className="tabs" role="tablist" aria-label="Sezioni del crawling">
        <button type="button" role="tab" aria-selected={tab === 'crawl'} className={`tab ${tab === 'crawl' ? 'active' : ''}`} onClick={() => setTab('crawl')}>Crawling</button>
        <button type="button" role="tab" aria-selected={tab === 'pages'} className={`tab ${tab === 'pages' ? 'active' : ''}`} onClick={() => setTab('pages')}>Pagine indicizzate</button>
      </div>
      {tab === 'crawl'
        ? <><SourcesCard client={client} reload={reload} setToast={setToast} active={active} /><CrawlFlow client={client} reload={reload} setToast={setToast} job={job} active={active} live={live} lastDone={lastDone} finished={!!summaryFor}
            discarded={discarded} onRetry={retry} onDiscard={discard} acting={acting} exclTick={exclTick} /></>
        : <IndexedPages client={client} setToast={setToast} />}
      <CrawlHistory client={client} />
      <ExcludedPages client={client} setToast={setToast} tick={exclTick} />
      <div className="card tight row between wrap" style={{ gap: 8 }}>
        <span className="small"><b style={{ color: 'var(--heading)' }}>Regole include/exclude{(client.crawl_sources || []).length ? ' del sito principale' : ''}</b> <span className="secondary">· valgono per il mapping, il crawling e i re-crawl automatici</span></span>
        <RulesEditor client={client} reload={reload} setToast={setToast} />
      </div>
    </div>
  )
}

/* --------------------------------- SOURCES --------------------------------- */
/** The client's sources (migration 0033): the main site first, then the other sites, subdomains or sections. Each one
 *  lists its pages; a source added here can be removed with all its pages (after a confirmation with the count). */
function SourcesCard({ client, reload, setToast, active }) {
  const sources = useMemo(() => clientSources(client), [client.domain, client.crawl_sources])
  const [counts, setCounts] = useState(null) // source id → [page ids]
  const [ask, setAsk] = useState(null)       // source waiting for the removal confirmation
  const [busy, setBusy] = useState(false)
  const load = () => fetchAll(() => supabase.from('wa_pages').select('id,url').eq('client_id', client.id).eq('kind', 'page').order('id'))
    .then(({ data }) => {
      const m = {}
      for (const p of data || []) { const x = p.url.startsWith('http') ? sourceOf(p.url, sources) : sources[0]; (m[x.id] = m[x.id] || []).push(p.id) }
      setCounts(m)
    })
  useEffect(() => { load() }, [client.id, sources, active])
  if (sources.length < 2) return null

  const remove = async (x) => {
    setBusy(true)
    const ids = counts?.[x.id] || []
    for (let i = 0; i < ids.length; i += 200) {
      const { error } = await supabase.from('wa_pages').delete().in('id', ids.slice(i, i + 200))
      if (error) { setBusy(false); setAsk(null); return setToast(`Non sono riuscito a togliere tutte le pagine: ${error.message}. La fonte resta, riprova.`) }
    }
    const { error } = await supabase.from('wa_clients').update({ crawl_sources: (client.crawl_sources || []).filter((y) => y.id !== x.id) }).eq('id', client.id)
    setBusy(false); setAsk(null)
    if (error) return setToast(error.message)
    setToast(`${sourceName(x)} tolta${ids.length ? ` con ${ids.length} ${ids.length === 1 ? 'pagina' : 'pagine'}` : ''}`)
    reload()
  }

  return (
    <section className="card" aria-labelledby="sources-title">
      <div className="card-title" id="sources-title">Fonti</div>
      <p className="small secondary" style={{ margin: '0 0 10px' }}>I siti da cui l’assistente impara. Ognuno ha il proprio indirizzo e le proprie regole di esclusione; l’aggiornamento automatico li controlla tutti.</p>
      <ul className="sources-list">
        {sources.map((x) => (
          <li key={x.id}>
            <div className="sources-main">
              <b style={{ color: 'var(--heading)' }}>{sourceName(x)}</b>
              <span className="mono small secondary truncate" title={x.url}>{shortUrl(x.url) || 'nessun indirizzo'}</span>
            </div>
            <span className="small secondary nowrap">{counts ? `${(counts[x.id] || []).length} pagine` : '…'}</span>
            {x.main ? <span className="badge muted">Dalle impostazioni</span> : (
              <button type="button" className="btn sm danger" disabled={active || !counts || busy} title={active ? 'Aspetta la fine del crawling' : undefined} onClick={() => setAsk(x)}>Togli la fonte</button>
            )}
          </li>
        ))}
      </ul>
      <ConfirmModal open={!!ask} title={`Togliere ${ask ? sourceName(ask) : ''}?`} confirmLabel={busy ? 'Tolgo…' : (counts?.[ask?.id] || []).length ? `Togli la fonte e ${(counts?.[ask?.id] || []).length} pagine` : 'Togli la fonte'} onClose={() => !busy && setAsk(null)} onConfirm={() => remove(ask)}>
        <p style={{ margin: 0 }}>
          {(counts?.[ask?.id] || []).length
            ? <>Verranno tolte <b>{(counts?.[ask?.id] || []).length} {(counts?.[ask?.id] || []).length === 1 ? 'pagina' : 'pagine'}</b> di {shortUrl(ask?.url)} con i loro contenuti: l’assistente non le userà più. Non si può annullare, ma puoi aggiungere di nuovo il sito e reindicizzarle.</>
            : <>Questa fonte non ha pagine indicizzate: viene tolta solo dall’elenco.</>}
          {' '}Le pagine degli altri siti non cambiano.
        </p>
      </ConfirmModal>
    </section>
  )
}

/** "Aggiungi un sito": address, name and exclusion rules of a new source; then its pages are searched. */
function AddSource({ open, client, sources, onClose, onAdded, setToast }) {
  const [form, setForm] = useState({ url: '', label: '', exc: '' })
  const [err, setErr] = useState('')
  const [saving, setSaving] = useState(false)
  useEffect(() => { if (open) { setForm({ url: '', label: '', exc: '' }); setErr('') } }, [open])
  const submit = async (e) => {
    e.preventDefault()
    let url = form.url.trim()
    if (!url) return setErr('Scrivi l’indirizzo del sito.')
    if (!/^https?:\/\//i.test(url)) url = `https://${url}`
    try { const u = new URL(url); if (!u.hostname.includes('.')) throw new Error() } catch { return setErr('Questo non sembra un indirizzo valido: es. https://blog.esempio.ch') }
    const dup = sameSource(url, sources)
    if (dup) return setErr(`Questo indirizzo c’è già: ${sourceName(dup)}.`)
    const x = { id: newSourceId(), url: url.replace(/\/+$/, '') || url, label: form.label.trim() || shortUrl(url), exclude_patterns: form.exc.split('\n').map((l) => l.trim()).filter(Boolean), include_patterns: [], added_at: new Date().toISOString() }
    setSaving(true)
    const { error } = await supabase.from('wa_clients').update({ crawl_sources: [...(client.crawl_sources || []), x] }).eq('id', client.id)
    setSaving(false)
    if (error) return setErr(/crawl_sources/.test(error.message) ? 'Manca la migrazione 0033 nel database: eseguila e riprova.' : error.message)
    setToast(`${x.label} aggiunto: cerco le sue pagine`)
    onAdded(x)
  }
  return (
    <Modal open={open} title="Aggiungi un sito" onClose={onClose}>
      <form onSubmit={submit}>
        <p className="small secondary" style={{ marginTop: 0 }}>Un altro sito, un sottodominio o una sezione (es. https://www.esempio.ch/blog). Le pagine già presenti non cambiano: dopo la ricerca scegli quali indicizzare.</p>
        <div className="field">
          <label className="label" htmlFor="src-url">Indirizzo</label>
          <input id="src-url" className="input mono" placeholder="https://blog.esempio.ch" value={form.url} onChange={(e) => { setForm({ ...form, url: e.target.value }); setErr('') }} autoFocus />
        </div>
        <div className="field">
          <label className="label" htmlFor="src-label">Nome <span className="secondary" style={{ fontWeight: 400 }}>(facoltativo)</span></label>
          <input id="src-label" className="input" placeholder="Blog" value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} />
        </div>
        <div className="field">
          <label className="label" htmlFor="src-exc">Da escludere <span className="secondary" style={{ fontWeight: 400 }}>(facoltativo, una regola per riga)</span></label>
          <textarea id="src-exc" className="textarea mono" rows={3} placeholder={'/tag/*\n/autore/*'} value={form.exc} onChange={(e) => setForm({ ...form, exc: e.target.value })} />
          <div className="hint">Valgono solo per questo sito. Le esclusioni automatiche (privacy, carrello, login…) si applicano comunque.</div>
        </div>
        {err && <div className="small" role="alert" style={{ color: 'var(--danger)', marginBottom: 8 }}>{err}</div>}
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 8 }}>
          <button type="button" className="btn ghost" onClick={onClose}>Annulla</button>
          <button className="btn primary" disabled={saving}>{saving ? 'Aggiungo…' : 'Aggiungi e cerca le pagine'}</button>
        </div>
      </form>
    </Modal>
  )
}

/** Exclusion rules of a source other than the main site (one per line), saved in wa_clients.crawl_sources. */
function SourceRules({ client, source, reload, setToast }) {
  const [open, setOpen] = useState(false)
  const [exc, setExc] = useState((source.exclude_patterns || []).join('\n'))
  const [inc, setInc] = useState((source.include_patterns || []).join('\n'))
  useEffect(() => { setExc((source.exclude_patterns || []).join('\n')); setInc((source.include_patterns || []).join('\n')) }, [source.id, source.exclude_patterns, source.include_patterns])
  const lines = (t) => t.split('\n').map((l) => l.trim()).filter(Boolean)
  const save = async () => {
    const list = (client.crawl_sources || []).map((x) => (x.id === source.id ? { ...x, exclude_patterns: lines(exc), include_patterns: lines(inc) } : x))
    const { error } = await supabase.from('wa_clients').update({ crawl_sources: list }).eq('id', client.id)
    if (error) return setToast(error.message)
    setOpen(false); reload(); setToast(`Regole di ${sourceName(source)} salvate`)
  }
  const n = (source.exclude_patterns || []).length + (source.include_patterns || []).length
  return (
    <div className="small" style={{ marginTop: 10 }}>
      <button type="button" className="btn sm ghost" aria-expanded={open} onClick={() => setOpen(!open)}>Regole di {sourceName(source)} {n ? `(${n})` : ''}</button>
      {open && (
        <div className="col" style={{ gap: 8, marginTop: 8 }}>
          <label className="label" htmlFor="sr-exc">Da escludere (una per riga, es. /tag/*)</label>
          <textarea id="sr-exc" className="textarea mono" rows={3} value={exc} onChange={(e) => setExc(e.target.value)} />
          <label className="label" htmlFor="sr-inc">Solo queste (facoltativo: se vuoto, tutte)</label>
          <textarea id="sr-inc" className="textarea mono" rows={2} value={inc} onChange={(e) => setInc(e.target.value)} />
          <div className="row" style={{ gap: 6 }}><button type="button" className="btn sm primary" onClick={save}>Salva le regole</button><button type="button" className="btn sm ghost" onClick={() => setOpen(false)}>Annulla</button></div>
        </div>
      )}
    </div>
  )
}

/* ---------------------------------- RULES ---------------------------------- */
function RulesEditor({ client, reload, setToast, label }) {
  const [open, setOpen] = useState(false)
  const [inc, setInc] = useState((client.include_patterns || []).join('\n'))
  const [exc, setExc] = useState((client.exclude_patterns || []).join('\n'))
  const canToggle = Array.isArray(client.auto_exclude_off) // migration 0017
  const [off, setOff] = useState(new Set(client.auto_exclude_off || []))
  const openEditor = () => {
    setInc((client.include_patterns || []).join('\n')); setExc((client.exclude_patterns || []).join('\n'))
    setOff(new Set(client.auto_exclude_off || [])); setOpen(true)
  }
  const flip = (id) => { const s = new Set(off); s.has(id) ? s.delete(id) : s.add(id); setOff(s) }
  const save = async () => {
    const toList = (s) => s.split('\n').map((x) => x.trim()).filter(Boolean)
    const patch = { include_patterns: toList(inc), exclude_patterns: toList(exc), ...(canToggle ? { auto_exclude_off: Array.from(off) } : {}) }
    const { error } = await supabase.from('wa_clients').update(patch).eq('id', client.id)
    if (error) return setToast(error.message)
    setToast('Regole salvate'); setOpen(false); reload()
  }
  const activeAuto = AUTO_RULES.filter((r) => !(client.auto_exclude_off || []).includes(r.id)).length
  return (
    <>
      <button type="button" className="btn sm" onClick={openEditor}>{label || `Modifica regole (${(client.include_patterns || []).length + (client.exclude_patterns || []).length} + ${activeAuto} automatiche)`}</button>
      <Modal open={open} title="Regole di crawling" onClose={() => setOpen(false)}>
        <div className="label" style={{ marginBottom: 4 }}>Esclusioni automatiche</div>
        <div className="hint" style={{ marginBottom: 10 }}>
          Applicate durante il mapping, il crawling e i re-crawl: queste pagine non vengono nemmeno richieste al sito. Togli la spunta per includerle.
          Una pagina scelta a mano nel passo “Scegli le pagine” viene indicizzata comunque.
        </div>
        <div className="auto-rules">
          {AUTO_RULES.map((r) => (
            <label key={r.id} className="auto-rule">
              <input type="checkbox" className="checkbox" checked={!off.has(r.id)} disabled={!canToggle} onChange={() => flip(r.id)} />
              <span>
                <b>{r.label}</b> <span className="secondary small">· {r.desc}</span>
                <span className="mono small muted" style={{ display: 'block' }}>{r.examples.join('  ')}</span>
              </span>
            </label>
          ))}
        </div>
        {!canToggle && <div className="callout warn small" style={{ margin: '8px 0 0' }}>Per poter disattivare le singole regole esegui la migrazione <span className="mono">0017_map_rules.sql</span>. Intanto restano tutte attive.</div>}

        <div className="label" style={{ margin: '18px 0 4px' }}>Le tue regole</div>
        <div className="hint" style={{ marginBottom: 12 }}>
          Una regola per riga. Usa <span className="mono">*</span> come jolly. Le regole che iniziano con <span className="mono">/</span> si applicano al percorso, altrimenti all’URL completo.
          Vengono applicate ad ogni mapping e re-crawl: le pagine escluse non vengono esplorate. Le regole di esclusione vincono su quelle di inclusione.
        </div>
        <div className="field">
          <label className="label">Includi solo (vuoto = tutto)</label>
          <textarea className="textarea mono" value={inc} onChange={(e) => setInc(e.target.value)} placeholder={'/it/*\n/prodotti/*'} />
        </div>
        <div className="field">
          <label className="label">Escludi</label>
          <textarea className="textarea mono" value={exc} onChange={(e) => setExc(e.target.value)} placeholder={'/blog/*\n/tag/*\n*?page=*\n/wp-admin/*'} />
        </div>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="btn" onClick={() => setOpen(false)}>Annulla</button>
          <button className="btn primary" onClick={save}>Salva regole</button>
        </div>
      </Modal>
    </>
  )
}

/** The rules in force, in a compact box (step 1). */
function RulesBox({ client, reload, setToast }) {
  const inc = client.include_patterns || [], exc = client.exclude_patterns || []
  const auto = AUTO_RULES.filter((r) => !(client.auto_exclude_off || []).includes(r.id))
  return (
    <div className="rules-box">
      <div className="small">
        <b style={{ color: 'var(--heading)' }}>Regole di esclusione attive</b>
        <span className="secondary"> · {auto.length} automatiche ({auto.map((r) => r.label.toLowerCase()).join(', ')})</span>
        {exc.length > 0 && <div className="mono small" style={{ marginTop: 4, overflowWrap: 'anywhere' }}>Escludi: {exc.join('  ')}</div>}
        {inc.length > 0 && <div className="mono small" style={{ marginTop: 2, overflowWrap: 'anywhere' }}>Includi solo: {inc.join('  ')}</div>}
      </div>
      <RulesEditor client={client} reload={reload} setToast={setToast} label="Modifica regole" />
    </div>
  )
}

/* --------------------------------- STEPS ---------------------------------- */
const STEPS = ['Trova le pagine', 'Scegli le pagine', 'Avvia il crawling', 'Risultato']
function StepsBar({ current }) {
  return (
    <ol className="csteps" aria-label="Passi del crawling">
      {STEPS.map((label, i) => {
        const n = i + 1
        const state = n < current ? 'done' : n === current ? 'current' : 'todo'
        return (
          <li key={label} className={`cstep ${state}`} aria-current={state === 'current' ? 'step' : undefined}>
            <span className="cstep-dot" aria-hidden="true">{state === 'done' ? '✓' : n}</span>
            <span className="cstep-label">{label}</span>
          </li>
        )
      })}
    </ol>
  )
}

/* ------------------------------ LIVE PANEL -------------------------------- */
const clock = (s) => { const t = Math.max(0, Math.round(s || 0)); const h = Math.floor(t / 3600); const m = Math.floor((t % 3600) / 60); return h ? `${h}:${String(m).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}` : `${m}:${String(t % 60).padStart(2, '0')}` }
const human = (s) => (s < 90 ? `${Math.max(1, Math.round(s))} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1).replace('.', ',')} ore`)

/** Progress of the running crawl: bar, pages, current page, speed, elapsed and remaining time, live counters, controls. */
function CrawlPanel({ job, onControl }) {
  const [now, setNow] = useState(Date.now())
  const [busy, setBusy] = useState('')
  const [askStop, setAskStop] = useState(false)
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(id) }, [])
  useEffect(() => { setBusy('') }, [job.status])
  const paused = job.status === 'paused'
  const done = (job.done_count || 0) + (job.error_count || 0)
  const total = Math.max(job.total_count || 0, done)
  const pct = total ? Math.min(100, Math.round((done / total) * 100)) : 0
  const startedMs = job.started_at ? new Date(job.started_at).getTime() : null
  const elapsed = startedMs ? ((paused && job.heartbeat_at ? new Date(job.heartbeat_at).getTime() : now) - startedMs) / 1000 : 0
  const perMin = elapsed > 20 && done ? (done / elapsed) * 60 : null
  const remaining = perMin ? ((total - done) / perMin) * 60 : null
  const act = async (a) => { setBusy(a); await onControl(a) }
  const counters = [['Nuove', job.new_count], ['Aggiornate', job.updated_count], ['Invariate', job.unchanged_count], ['Errori', job.error_count]]
  return (
    <div className="card crawl-panel" aria-live="polite">
      <div className="row between wrap" style={{ gap: 8 }}>
        <span className="row wrap" style={{ gap: 8 }}>
          {paused ? <span className="badge yellow">In pausa</span> : job.status === 'queued' ? <span className="badge">In coda</span> : <StatusBadge status="crawling" />}
          <b style={{ color: 'var(--heading)' }}>{pct}%</b>
          <span className="small secondary">{done} di {total} pagine{job.trigger && job.trigger !== 'manual' ? ` · re-crawl ${job.trigger === 'scheduled' ? 'automatico' : 'manuale'}` : ''}</span>
        </span>
        <span className="row" style={{ gap: 6 }}>
          {paused
            ? <button type="button" className="btn sm primary" disabled={!!busy} onClick={() => act('resume')}>{busy === 'resume' ? 'Riprendo…' : 'Riprendi'}</button>
            : <button type="button" className="btn sm" disabled={!!busy || job.status === 'queued'} onClick={() => act('pause')}>{busy === 'pause' ? 'Metto in pausa…' : 'Pausa'}</button>}
          <button type="button" className="btn sm danger" disabled={busy === 'stop'} onClick={() => setAskStop(true)}>{busy === 'stop' ? 'Interruzione…' : 'Interrompi'}</button>
        </span>
      </div>
      <div className="progress" style={{ margin: '10px 0 8px' }} role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}><div style={{ width: `${pct}%` }} /></div>
      <div className="small secondary crawl-now">
        {paused ? 'In pausa: le pagine già fatte restano indicizzate, riprendi quando vuoi.' : job.current_url ? <>In lavorazione: <span className="mono">{job.current_url}</span></> : 'Avvio…'}
      </div>
      <dl className="crawl-stats">
        <div><dt>Velocità</dt><dd>{perMin ? `${perMin < 10 ? perMin.toFixed(1).replace('.', ',') : Math.round(perMin)} pag/min` : '–'}</dd></div>
        <div><dt>Tempo trascorso</dt><dd>{clock(elapsed)}</dd></div>
        <div><dt>Tempo rimanente</dt><dd>{remaining != null && !paused ? `circa ${human(remaining)}` : '–'}</dd></div>
        {counters.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v ?? 0}</dd></div>)}
      </dl>
      <div className="small muted" style={{ marginTop: 8 }}>Il crawling continua anche se chiudi questa pagina o il browser: tornando qui lo ritrovi aggiornato.</div>
      <ConfirmModal open={askStop} title="Interrompere il crawling?" confirmLabel="Interrompi" onClose={() => setAskStop(false)}
        onConfirm={async () => { setAskStop(false); await act('stop') }}>
        <p style={{ margin: 0 }}>Le pagine già elaborate restano indicizzate; quelle non ancora fatte vengono saltate. Potrai avviare di nuovo il crawling quando vuoi.</p>
      </ConfirmModal>
    </div>
  )
}

/** Step 4: what the finished crawl did, and the pages to check (Riprova / Scarta). */
function CrawlSummary({ job, failed, busy, onPages, onRetry, onDiscard, onClose }) {
  const errors = job.error_count || 0
  const o = jobOutcome(job)
  const items = [['Nuove', job.new_count], ['Aggiornate', job.updated_count], ['Invariate', job.unchanged_count], ['Rimosse', job.removed_count], ['Vuote', job.empty_count], ['Da controllare', errors]]
  const title = o.kind === 'check' ? `Completato, ${toCheckLabel(o.toCheck)}` : o.kind === 'done' ? 'Crawling completato' : o.kind === 'cancelled' ? 'Crawling interrotto' : o.kind === 'review' ? 'Aggiornamento da verificare' : 'Crawling non riuscito'
  const msg = jobMessage(job.error)
  return (
    <div className="card crawl-panel" aria-live="polite">
      <div className="row between wrap" style={{ gap: 8 }}>
        <span className="row wrap" style={{ gap: 8 }}>
          {o.kind === 'check' || o.kind === 'done' ? <StatusBadge status="done" /> : <JobOutcomeBadge job={job} />}
          <b style={{ color: 'var(--heading)' }}>{title}</b>
          <span className="small secondary">{job.finished_at ? fmtDateTime(job.finished_at) : ''}{job.duration_s != null ? ` · durata ${clock(job.duration_s)}` : ''}</span>
        </span>
        <button type="button" className="btn sm ghost" onClick={onClose}>Chiudi</button>
      </div>
      <dl className="crawl-stats">{items.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v ?? 0}</dd></div>)}</dl>
      {/* a job counted as "da controllare" says it in its title and list: its old sentence stays in the details */}
      {o.legacy ? <TechDetails tech={job.error} /> : (msg.text || msg.tech) && (
        <div className={`callout ${o.kind === 'error' ? 'danger' : 'warn'} small`} style={{ margin: '10px 0 0' }}>{msg.text}<TechDetails tech={msg.tech} /></div>
      )}
      <FailedPagesList pages={failed} onRetry={onRetry} onDiscard={onDiscard} busy={busy} />
      <div className="row wrap" style={{ gap: 8, marginTop: 12 }}>
        <button type="button" className="btn primary" onClick={onPages}>Vedi le pagine indicizzate</button>
      </div>
    </div>
  )
}

/* ------------------------------ CRAWL FLOW -------------------------------- */
const PAGE_STATE = {
  queued: ['muted', 'In coda'], working: ['yellow', 'In lavorazione'], done: ['green', 'Fatta'], error: ['red', 'Errore'],
}
function LiveState({ s }) {
  if (!s) return null
  const [cls, label] = PAGE_STATE[s[0]] || ['muted', s[0]]
  return <span className={`badge ${cls}`} title={s[0] !== 'error' && s[1] ? s[1] : undefined}>{label}{s[0] === 'done' && s[1] ? ` · ${s[1]}` : ''}</span>
}

function CrawlFlow({ client, reload, setToast, job, active, live, lastDone, finished, discarded, onRetry, onDiscard, acting, exclTick }) {
  const sources = useMemo(() => clientSources(client), [client.domain, client.crawl_sources, client.include_patterns, client.exclude_patterns])
  const [sourceId, setSourceId] = useState('main') // the source being searched: its own address and exclusion rules
  const source = sources.find((x) => x.id === sourceId) || sources[0]
  const multi = sources.length > 1
  const [startUrl, setStartUrl] = useState(client.domain || '')
  const [addOpen, setAddOpen] = useState(false)
  const [map, setMap] = useState(null)          // live mapping state from the crawler (GET /map/status)
  const [busy, setBusy] = useState('')          // '' | starting | stopping | continuing
  const mapping = map?.status === 'running' || busy === 'starting'
  const [urls, setUrls] = useState([])          // discovered
  const [indexed, setIndexed] = useState(new Map()) // url → last_crawled_at
  const [lastmod, setLastmod] = useState({})    // url → sitemap <lastmod>
  const [selected, setSelected] = useState(new Set())
  const [q, setQ] = useState('')
  const [prefix, setPrefix] = useState('')
  const [extraExc, setExtraExc] = useState([])  // session-only exclusions (not saved unless user clicks)
  const [confirmBig, setConfirmBig] = useState(false)
  const [starting, setStarting] = useState(false)
  const [stateFilter, setStateFilter] = useState('') // live list filter while crawling
  const [manualEx, setManualEx] = useState(new Set()) // "Elimina e non reindicizzare più": never selectable, never "Nuova"
  useEffect(() => { loadExclusions(client.id).then(({ rows }) => setManualEx(new Set(rows.map((r) => r.url)))) }, [client.id, job?.id, exclTick])
  useEffect(() => { if (manualEx.size) setSelected((cur) => { const s = new Set(cur); manualEx.forEach((u) => s.delete(u)); return s.size === cur.size ? cur : s }) }, [manualEx])

  useEffect(() => {
    fetchAll(() => supabase.from('wa_pages').select('url,last_crawled_at').eq('client_id', client.id).eq('kind', 'page').order('id'))
      .then(({ data }) => setIndexed(new Map((data || []).map((p) => [p.url, p.last_crawled_at]))))
  }, [client.id, job?.status === 'done'])

  const [autoEx, setAutoEx] = useState({})       // url → reason: service / tracking pages excluded by the crawler
  const [autoRule, setAutoRule] = useState({})   // url → automatic rule id
  const [showService, setShowService] = useState(false)
  const excluded = (u) => manualEx.has(u) || (source.exclude_patterns || []).concat(extraExc).some((p) => matchesPattern(u, p))
  const included = (u) => !(source.include_patterns || []).length || source.include_patterns.some((p) => matchesPattern(u, p))
  /** new: never indexed · modified: the sitemap says it changed after the last crawl · current: indexed, no newer date */
  const kindOf = (u) => {
    if (!indexed.has(u)) return 'new'
    const lm = lastmod[u], at = indexed.get(u)
    return lm && at && new Date(lm) > new Date(at) ? 'modified' : 'current'
  }

  const visible = useMemo(() => {
    const ql = q.toLowerCase()
    return urls.filter((u) => (!ql || u.toLowerCase().includes(ql)) && (!prefix || matchesPattern(u, prefix)) && (showService || !autoEx[u]))
  }, [urls, q, prefix, showService, autoEx])
  const autoCount = Object.keys(autoEx).length
  const prefixes = useMemo(() => urlPathPrefixes(urls), [urls])
  const staleUrls = useMemo(() => urls.filter((u) => staleYear(u)), [urls])
  const counts = useMemo(() => {
    const c = { new: 0, modified: 0, current: 0 }
    for (const u of selected) c[kindOf(u)]++
    return c
  }, [selected, indexed, lastmod])
  const available = useMemo(() => {
    const c = { new: 0, modified: 0 }
    for (const u of urls) if (!autoEx[u] && !excluded(u)) { const k = kindOf(u); if (k !== 'current') c[k]++ }
    return c
  }, [urls, indexed, lastmod, autoEx, extraExc, manualEx])

  // the URLs of a finished / stopped / paused mapping → list + preselection (new or modified pages, not excluded)
  const applyResult = (r, announce) => {
    if (r.source_id && sources.some((x) => x.id === r.source_id)) setSourceId(r.source_id)
    const list = r.urls || []
    const auto = r.auto_excluded || {}
    setUrls(list); setAutoEx(auto); setAutoRule(r.auto_rule || {}); setLastmod(r.lastmod || {})
    const lm = r.lastmod || {}
    const sel = new Set(list.filter((u) => included(u) && !excluded(u) && !auto[u] && (!indexed.has(u) || (lm[u] && indexed.get(u) && new Date(lm[u]) > new Date(indexed.get(u))))))
    setSelected(sel)
    if (announce) setToast(`${r.count ?? list.length} pagine trovate · ${sel.size} selezionate (nuove o modificate)`)
  }

  // live progress: poll the crawler while the mapping runs (also after leaving and coming back to this page)
  const poll = useRef(null)
  const stopPolling = () => { clearTimeout(poll.current); poll.current = null }
  const follow = (announce) => {
    stopPolling()
    const tick = async () => {
      try {
        const s = await callCrawler(`/map/status?client_id=${client.id}`, null, 'GET')
        if (s.status === 'none') { setMap(null); return }
        setMap(s)
        if (s.status === 'running') { poll.current = setTimeout(tick, 1500); return }
        applyResult(s, announce)
        reload()
      } catch (e) {
        setToast(e.message)
        poll.current = setTimeout(tick, 4000)
      }
    }
    tick()
  }
  useEffect(() => {
    // a mapping started earlier (or still running) for this client: show it again
    callCrawler(`/map/status?client_id=${client.id}`, null, 'GET').then((s) => {
      if (s.status === 'running') follow(true)
      else if (s.status && s.status !== 'none') { setMap(s); applyResult(s, false) }
    }).catch(() => {})
    return stopPolling
  }, [client.id])

  // a new search only replaces this list: the pages already found or indexed stay as they are (nothing is deleted),
  // only the pages that are not indexed yet are preselected, and the pages excluded by hand stay excluded
  const runMap = async (src = source, url = startUrl) => {
    setBusy('starting'); setUrls([]); setSelected(new Set()); setMap(null); setExtraExc([])
    try {
      const s = await callCrawler('/map/start', { client_id: client.id, url, source_id: src.id })
      setMap(s); follow(true)
    } catch (e) {
      if (/not found/i.test(e.message)) {
        // crawler not updated yet: old mapping, waits for the result
        try { const r = await callCrawler('/map', { client_id: client.id, url, source_id: src.id }); applyResult(r, true) } catch (e2) { setToast(e2.message) }
      } else setToast(e.message)
    }
    setBusy('')
  }
  const control = async (action) => {
    setBusy(action === 'stop' ? 'stopping' : 'continuing')
    try {
      const s = await callCrawler(`/map/${action}`, { client_id: client.id })
      setMap(s)
      if (action === 'continue') follow(true)
    } catch (e) { setToast(e.message) }
    setBusy('')
  }

  const toggle = (u) => { const s = new Set(selected); s.has(u) ? s.delete(u) : s.add(u); setSelected(s) }
  const pickable = (u) => !autoEx[u] && !excluded(u)
  const selectWhere = (fn, replace = true) => { const s = replace ? new Set() : new Set(selected); visible.forEach((u) => { if (pickable(u) && fn(u)) s.add(u) }); setSelected(s) }
  const selectNone = () => { const s = new Set(selected); visible.forEach((u) => s.delete(u)); setSelected(s) }
  const excludePrefix = (p) => { setExtraExc([...extraExc, `${p}*`]); const s = new Set(selected); urls.forEach((u) => { if (matchesPattern(u, `${p}*`)) s.delete(u) }); setSelected(s) }
  const saveExtraExc = async () => {
    const merged = Array.from(new Set([...(source.exclude_patterns || []), ...extraExc]))
    const { error } = source.main
      ? await supabase.from('wa_clients').update({ exclude_patterns: merged }).eq('id', client.id)
      : await supabase.from('wa_clients').update({ crawl_sources: (client.crawl_sources || []).map((x) => (x.id === source.id ? { ...x, exclude_patterns: merged } : x)) }).eq('id', client.id)
    if (error) return setToast(error.message)
    setExtraExc([]); reload(); setToast(source.main ? 'Esclusioni salvate nelle regole' : `Esclusioni salvate nelle regole di ${sourceName(source)}`)
  }
  const pickSource = (id) => {
    const x = sources.find((y) => y.id === id) || sources[0]
    if (x.id === source.id) return
    setSourceId(x.id); setStartUrl(x.main ? client.domain || '' : x.url)
    setUrls([]); setSelected(new Set()); setMap(null); setExtraExc([])
  }
  const searchSource = (x) => { setSourceId(x.id); const u = x.main ? client.domain || '' : x.url; setStartUrl(u); runMap(x, u) }

  // time estimate: the speed of the last finished crawl, else the client's request rate with a realistic floor
  const secPerPage = useMemo(() => {
    const n = (lastDone?.done_count || 0) + (lastDone?.error_count || 0)
    if (lastDone?.duration_s && n >= 5) return Math.min(30, Math.max(1, lastDone.duration_s / n))
    return Math.max(2.5, 1 / (Number(client.crawl_rps) || 1))
  }, [lastDone?.id, client.crawl_rps])
  const estimate = selected.size * secPerPage

  const runCrawl = async () => {
    const list = Array.from(selected).filter((u) => !manualEx.has(u))
    if (!list.length) return
    setStarting(true)
    try {
      await callCrawler('/crawl', { client_id: client.id, urls: list })
      setToast(`Crawling avviato su ${list.length} pagine`)
      setConfirmBig(false)
    } catch (e) { setToast(e.message) }
    setStarting(false)
  }
  const startClick = () => (selected.size > BIG_CRAWL && !confirmBig ? setConfirmBig(true) : runCrawl())
  const why = active ? 'Un crawling è già in corso: aspetta che finisca o interrompilo.'
    : mapping ? 'Aspetta la fine del mapping.'
      : !selected.size ? 'Seleziona almeno una pagina nell’elenco.' : ''

  const step = active ? 3 : finished ? 4 : mapping || !urls.length ? 1 : 2
  const livePages = Object.entries(live || {}).filter(([u]) => !discarded.has(u)) // "Scarta" takes them out of the view
  const liveCounts = livePages.reduce((c, [, s]) => { c[s[0]] = (c[s[0]] || 0) + 1; return c }, {})
  const liveVisible = livePages.filter(([, s]) => !stateFilter || s[0] === stateFilter)

  return (
    <div className="col" style={{ gap: 16 }}>
      <StepsBar current={step} />

      <div className="card">
        <div className="row between wrap" style={{ gap: 8, marginBottom: 10 }}>
          <div className="card-title" style={{ margin: 0 }}>1. Trova le pagine</div>
          <button type="button" className="btn sm" disabled={mapping || active} onClick={() => setAddOpen(true)}>+ Aggiungi un sito</button>
        </div>
        <div className="row wrap">
          {multi && (
            <select className="select" style={{ flex: '0 1 220px' }} aria-label="Fonte da cercare" value={source.id} disabled={mapping} onChange={(e) => pickSource(e.target.value)}>
              {sources.map((x) => <option key={x.id} value={x.id}>{sourceName(x)}{x.main ? '' : ` · ${shortUrl(x.url)}`}</option>)}
            </select>
          )}
          <input className="input mono" style={{ flex: '1 1 260px' }} aria-label="Indirizzo del sito" value={startUrl} onChange={(e) => setStartUrl(e.target.value)} placeholder="https://www.esempio.ch" readOnly={!source.main} title={source.main ? undefined : 'L’indirizzo di questa fonte: per cambiarlo togli la fonte e aggiungila di nuovo'} />
          <button className="btn primary" disabled={mapping || !startUrl || active} onClick={() => runMap()}>{mapping ? 'Ricerca in corso…' : urls.length ? 'Cerca di nuovo' : 'Trova le pagine'}</button>
        </div>
        <div className="hint">
          Prima le sitemap del sito (anche quelle HTML), poi i link interni solo per le pagine che le sitemap non elencano. Nessun contenuto viene scaricato
          e le pagine escluse dalle regole non vengono nemmeno richieste. Cercare di nuovo non toglie nulla: le pagine già indicizzate restano, si aggiungono solo
          quelle che scegli, e le pagine escluse a mano restano escluse.
        </div>
        {source.main ? <RulesBox client={client} reload={reload} setToast={setToast} /> : <SourceRules client={client} source={source} reload={reload} setToast={setToast} />}
      </div>

      <AddSource open={addOpen} client={client} sources={sources} onClose={() => setAddOpen(false)} setToast={setToast}
        onAdded={async (x) => { setAddOpen(false); await reload(); searchSource({ ...x, main: false }) }} />

      {map && <MapProgress m={map} busy={busy} onStop={() => control('stop')} onContinue={() => control('continue')} />}

      {(active || finished) && livePages.length > 0 && (
        <div className="card">
          <div className="row between wrap" style={{ gap: 8, marginBottom: 8 }}>
            <div className="card-title" style={{ margin: 0 }}>{active ? '3. Pagine del crawling in corso' : '4. Pagine dell’ultimo crawling'}</div>
            <span className="row wrap" style={{ gap: 6 }}>
              {(liveCounts.error || 0) > 1 && (
                <button type="button" className="btn sm ghost" disabled={acting} onClick={() => onDiscard(livePages.filter(([, s]) => s[0] === 'error').map(([u]) => u))}>Scarta tutte le pagine con errore ({liveCounts.error})</button>
              )}
              <select className="select" style={{ width: 'auto' }} aria-label="Filtra per stato" value={stateFilter} onChange={(e) => setStateFilter(e.target.value)}>
                <option value="">Tutte ({livePages.length})</option>
                {Object.entries(PAGE_STATE).map(([k, [, l]]) => <option key={k} value={k}>{l} ({liveCounts[k] || 0})</option>)}
              </select>
            </span>
          </div>
          <div className="table-wrap" style={{ maxHeight: 360 }}>
            <table className="table stack">
              <thead><tr><th>URL</th><th style={{ width: 230 }}>Stato</th></tr></thead>
              <tbody>
                {liveVisible.slice(0, 1500).map(([u, s]) => (
                  <tr key={u}>
                    <td className="mono cell-main"><span className="truncate" style={{ maxWidth: 'min(720px, 58vw)' }} title={u}>{u}</span>{s[0] === 'error' && <FailedReason url={u} detail={s[1]} />}</td>
                    <td data-label="Stato">
                      <span className="col" style={{ gap: 6, alignItems: 'flex-start' }}>
                        <LiveState s={s} />
                        {s[0] === 'error' && (active
                          ? <button type="button" className="btn sm ghost" disabled={acting} onClick={() => onDiscard([u])}>Scarta</button>
                          : <FailedActions url={u} onRetry={onRetry} onDiscard={onDiscard} busy={acting} />)}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {urls.length > 0 && !active && (
        <div className="card">
          <div className="card-title">2. Scegli le pagine{multi ? <span className="secondary" style={{ fontWeight: 400 }}> · {sourceName(source)}</span> : null}</div>

          <div className="row wrap" style={{ marginBottom: 10, gap: 6 }}>
            <span className="small secondary">Seleziona:</span>
            <button className="btn sm" onClick={() => selectWhere(() => true, false)}>Tutte</button>
            <button className="btn sm" onClick={selectNone}>Nessuna</button>
            <button className="btn sm" onClick={() => selectWhere((u) => kindOf(u) === 'new')}>Solo nuove ({available.new})</button>
            <button className="btn sm" title="Pagine già indicizzate che la sitemap indica come modificate dopo l’ultimo crawling" onClick={() => selectWhere((u) => kindOf(u) === 'modified')}>Solo modificate ({available.modified})</button>
            {staleUrls.length > 0 && <button className="btn sm" title="URL con un anno ormai passato (es. offerte o eventi vecchi)" onClick={() => { const s = new Set(selected); staleUrls.forEach((u) => s.delete(u)); setSelected(s) }}>⚠ Togli {staleUrls.length} URL vecchi</button>}
          </div>
          <div className="row wrap" style={{ marginBottom: 10 }}>
            <input className="input" style={{ maxWidth: 300 }} placeholder="Cerca negli URL…" aria-label="Cerca negli URL" value={q} onChange={(e) => setQ(e.target.value)} />
            <select className="select" style={{ maxWidth: 260 }} aria-label="Sezione del sito" value={prefix} onChange={(e) => setPrefix(e.target.value)}>
              <option value="">Tutte le sezioni del sito</option>
              {prefixes.map(([p, n]) => <option key={p} value={`${p}*`}>{p} ({n})</option>)}
            </select>
            {prefix && <button className="btn sm" onClick={() => selectWhere(() => true)}>Seleziona solo questa sezione</button>}
            {prefix && <button className="btn sm danger" onClick={() => { excludePrefix(prefix.replace(/\*$/, '')); setPrefix('') }}>Escludi la sezione {prefix}</button>}
          </div>

          <div className="row wrap" style={{ marginBottom: 10 }}>
            <span className="small secondary">Sezioni:</span>
            {prefixes.slice(0, 14).map(([p, n]) => (
              <span key={p} className="chip">
                <span style={{ cursor: 'pointer' }} onClick={() => setPrefix(`${p}*`)}>{p} <span className="muted">{n}</span></span>
                <button title="Escludi questa sezione" aria-label={`Escludi la sezione ${p}`} onClick={() => excludePrefix(p)}>✕</button>
              </span>
            ))}
          </div>

          {extraExc.length > 0 && (
            <div className="row wrap" style={{ marginBottom: 10 }}>
              <span className="small secondary">Esclusioni di questa sessione:</span>
              {extraExc.map((p) => <span key={p} className="chip">{p}<button onClick={() => setExtraExc(extraExc.filter((x) => x !== p))}>✕</button></span>)}
              <button className="btn sm" onClick={saveExtraExc}>Salva nelle regole</button>
            </div>
          )}

          {(autoCount > 0 || map?.excluded > 0) && (
            <div className="callout row between wrap" style={{ marginBottom: 10 }}>
              <span className="small">
                <b style={{ color: 'var(--heading)' }}>{map?.excluded ?? autoCount} indirizzi esclusi automaticamente</b> durante la ricerca: non sono stati richiesti al sito
                né esplorati{map?.rule_counts && Object.keys(map.rule_counts).length ? ': ' : '.'}
                {map?.rule_counts && Object.entries(map.rule_counts).sort((a, b) => b[1] - a[1]).map(([id, n], i) => (
                  <span key={id}>{i ? ' · ' : ''}{AUTO_RULE_LABEL[id] || id} <b>{n}</b></span>
                ))}
                {map?.excluded > autoCount ? <span className="secondary"> (nella lista i primi {autoCount}).</span> : null}
                <span className="secondary"> Per indicizzarne una selezionala a mano.</span>
              </span>
              {autoCount > 0 && <button className="btn sm" onClick={() => setShowService(!showService)}>{showService ? 'Nascondi' : 'Mostra'}</button>}
            </div>
          )}

          <div className="table-wrap" style={{ maxHeight: 440 }}>
            <table className="table stack">
              <thead><tr><th style={{ width: 30 }}><span className="sr-only">Selezione</span></th><th>URL</th><th style={{ width: 230 }}>Stato</th></tr></thead>
              <tbody>
                {visible.slice(0, 2000).map((u) => {
                  const ex = excluded(u); const svc = autoEx[u]; const k = kindOf(u)
                  return (
                    <tr key={u} style={{ opacity: ex || (svc && !selected.has(u)) ? 0.45 : 1 }}>
                      <td><input type="checkbox" className="checkbox" checked={selected.has(u)} disabled={manualEx.has(u)} onChange={() => toggle(u)} aria-label={manualEx.has(u) ? `${u}: esclusa a mano` : svc ? `Includi comunque (${svc})` : `Seleziona ${u}`} /></td>
                      <td className="mono cell-main"><span className="truncate" style={{ maxWidth: 'min(700px, 56vw)' }} title={u}>{u}</span>{svc && <div className="small muted" style={{ fontFamily: 'var(--font-ui)' }}>Esclusa automaticamente: {svc}</div>}</td>
                      <td data-label="Stato"><span className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
                        {live[u] && finished ? <LiveState s={live[u]} /> : null}
                        {manualEx.has(u) ? <span className="badge muted" title="Eliminata con “Elimina e non reindicizzare più”: ripristinala da “Pagine escluse”">Esclusa a mano</span>
                          : svc ? <span className="badge muted" title={AUTO_RULE_LABEL[autoRule[u]] || svc}>Esclusa automaticamente</span> : ex ? <span className="badge muted">Esclusa dalle regole</span>
                          : k === 'new' ? <span className="badge">Nuova</span> : k === 'modified' ? <span className="badge yellow" title={`Modificata il ${fmtDateTime(lastmod[u])} secondo la sitemap`}>Modificata</span> : <span className="badge green">Già aggiornata</span>}
                        <StaleBadge year={staleYear(u)} />
                      </span></td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <div className="small secondary" style={{ marginTop: 8 }}>{visible.length} visibili su {urls.length} trovate{visible.length > 2000 ? ' (mostrate le prime 2000: usa la ricerca o le sezioni)' : ''}</div>
        </div>
      )}

      {urls.length > 0 && !active && (
        <div className="action-bar" role="region" aria-label="Avvio del crawling">
          <div className="action-summary small">
            <b style={{ color: 'var(--heading)' }}>{selected.size} {selected.size === 1 ? 'pagina selezionata' : 'pagine selezionate'}</b>
            {selected.size > 0 && <span className="secondary"> · {counts.new} nuove · {counts.modified} modificate · {counts.current} già aggiornate · tempo stimato circa {human(estimate)}</span>}
            {why && <div className="secondary">{why}</div>}
          </div>
          {confirmBig ? (
            <span className="row wrap" style={{ gap: 6, justifyContent: 'flex-end' }}>
              <span className="small">Sono molte pagine (circa {human(estimate)}). Confermi?</span>
              <button type="button" className="btn sm ghost" onClick={() => setConfirmBig(false)}>Annulla</button>
              <button type="button" className="btn primary" disabled={starting || !!why} onClick={runCrawl}>{starting ? 'Avvio…' : `Avvia ${selected.size} pagine`}</button>
            </span>
          ) : (
            <button type="button" className="btn primary" disabled={!!why || starting} title={why || undefined} onClick={startClick}>
              {starting ? 'Avvio…' : selected.size ? `Avvia il crawling di ${selected.size} ${selected.size === 1 ? 'pagina' : 'pagine'}` : 'Avvia il crawling'}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

const MAP_PHASE = {
  start: 'Lettura della home page',
  sitemap: 'Lettura delle sitemap',
  links: 'Esplorazione dei link interni non coperti dalle sitemap',
  done: 'Ricerca delle pagine completata',
}

/** Live mapping: pages found so far, queue, elapsed time against the limit, stop / continue. */
function MapProgress({ m, busy, onStop, onContinue }) {
  const running = m.status === 'running'
  // the elapsed time keeps moving between two polls
  const [shown, setShown] = useState(m.elapsed)
  useEffect(() => {
    setShown(m.elapsed)
    if (!running) return
    const t0 = Date.now()
    const id = setInterval(() => setShown(m.elapsed + (Date.now() - t0) / 1000), 500)
    return () => clearInterval(id)
  }, [m.elapsed, running])
  const canContinue = ['time_limit', 'stopped'].includes(m.status) && m.queued > 0
  const pct = Math.min(100, Math.round(((running ? shown : m.elapsed) / (m.limit || 1)) * 100))
  const items = [
    ['Pagine trovate', m.found],
    ['Dalle sitemap', m.from_sitemap],
    ['Dai link interni', m.from_links],
    ['In coda', m.queued],
    ['Escluse', m.excluded],
    ['Tempo', clock(running ? shown : m.elapsed)],
  ]
  return (
    <div className="card tight map-progress" aria-live="polite">
      <div className="row between wrap">
        <span className="row" style={{ gap: 8 }}>
          {running ? <StatusBadge status="mapping" /> : m.status === 'done' ? <StatusBadge status="done" /> : m.status === 'error' ? <StatusBadge status="failed" /> : <span className="badge yellow">{m.status === 'time_limit' ? 'In pausa' : 'Interrotto'}</span>}
          <span className="small">{running ? (MAP_PHASE[m.phase] || 'Ricerca delle pagine') : m.status === 'done' ? MAP_PHASE.done : ''}</span>
          {m.root ? <span className="mono small secondary">{m.root}</span> : null}
        </span>
        <span className="row" style={{ gap: 6 }}>
          {running && <button className="btn sm danger" disabled={busy === 'stopping'} onClick={onStop}>{busy === 'stopping' ? 'Interruzione…' : 'Interrompi la ricerca'}</button>}
          {canContinue && <button className="btn sm primary" disabled={busy === 'continuing'} onClick={onContinue}>{busy === 'continuing' ? 'Riprendo…' : `Continua la ricerca (${m.queued} in coda)`}</button>}
        </span>
      </div>
      <dl className="crawl-stats">
        {items.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v ?? 0}</dd></div>)}
      </dl>
      {running && (
        <div style={{ marginTop: 10 }}>
          <div className="progress" title="Tempo usato rispetto al limite della ricerca"><div style={{ width: `${pct}%` }} /></div>
          <div className="small secondary" style={{ marginTop: 4 }}>
            {m.visited} pagine lette · {m.sitemaps} sitemap · {m.rps} richieste al secondo · limite {clock(m.limit)}: poi la ricerca si mette in pausa e puoi continuarla
          </div>
        </div>
      )}
      {!running && m.message && (
        <div className={`callout ${m.status === 'error' ? 'danger' : m.status === 'done' ? 'ok' : 'warn'} small`} style={{ marginTop: 10, marginBottom: 0 }}>{m.message}</div>
      )}
    </div>
  )
}

/* ------------------------------ INDEXED PAGES ------------------------------ */
/** Status filter of the indexed pages table. "error" = failed fetch, or a failed last attempt on an indexed page. */
function pageMatchesStatus(p, status) {
  switch (status) {
    case 'ok': return p.enabled && p.status === 'ok' && !p.last_error
    case 'error': return p.status === 'failed' || !!p.last_error
    case 'excluded': return !p.enabled || ['excluded', 'gone'].includes(p.status)
    case 'empty': return p.status === 'empty'
    default: return true
  }
}

function IndexedPages({ client, setToast }) {
  const [pages, setPages] = useState(null)
  const [q, setQ] = useState('')
  const [prefix, setPrefix] = useState('')
  const [sel, setSel] = useState(new Set())
  const [sort, setSort] = useState('url')
  const [onlyStale, setOnlyStale] = useState(false)
  const [status, setStatus] = useState('all') // all | ok | error | excluded | empty
  const [site, setSite] = useState('') // source id
  const sources = useMemo(() => clientSources(client), [client.domain, client.crawl_sources])
  const multi = sources.length > 1
  const srcOf = useMemo(() => { const m = {}; for (const p of pages || []) m[p.id] = p.url.startsWith('http') ? sourceOf(p.url, sources) : sources[0]; return m }, [pages, sources])

  const load = async () => {
    const base = 'id,url,title,status,chunk_count,enabled,last_crawled_at,error,word_count'
    // every page, also beyond the 1000 rows a single request returns (large sites)
    const q = (cols) => fetchAll(() => supabase.from('wa_pages').select(cols).eq('client_id', client.id).eq('kind', 'page').order('url').order('id'))
    let { data, error } = await q(`${base},last_error,last_failed_at`)
    if (error) ({ data } = await q(base)) // migration 0010 not run yet
    setPages(data || [])
  }
  useEffect(() => { load() }, [client.id])
  useEffect(() => {
    // during a crawl every page changes: reload at most every few seconds, not once per page
    const later = batched(load, 4000)
    const ch = supabase.channel(`pages-${client.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'wa_pages', filter: `client_id=eq.${client.id}` }, later)
      .subscribe()
    return () => { later.cancel(); supabase.removeChannel(ch) }
  }, [client.id])

  const urls = useMemo(() => (pages || []).map((p) => p.url), [pages])
  const prefixes = useMemo(() => urlPathPrefixes(urls), [urls])
  const staleById = useMemo(() => {
    const m = {}
    for (const p of pages || []) { const y = staleYear(p.url, p.title); if (y) m[p.id] = y }
    return m
  }, [pages])
  const staleActive = (pages || []).filter((p) => staleById[p.id] && p.enabled)
  const visible = useMemo(() => {
    const ql = q.toLowerCase()
    let list = (pages || []).filter((p) => (!ql || p.url.toLowerCase().includes(ql) || (p.title || '').toLowerCase().includes(ql)) && (!prefix || matchesPattern(p.url, prefix)) && (!onlyStale || staleById[p.id]) && pageMatchesStatus(p, status) && (!site || srcOf[p.id]?.id === site))
    if (sort === 'chunks') list = [...list].sort((a, b) => (b.chunk_count || 0) - (a.chunk_count || 0))
    if (sort === 'date') list = [...list].sort((a, b) => new Date(b.last_crawled_at || 0) - new Date(a.last_crawled_at || 0))
    return list
  }, [pages, q, prefix, sort, onlyStale, staleById, status, site, srcOf])
  const failedPages = (pages || []).filter((p) => pageMatchesStatus(p, 'error'))
  const statusCount = (k) => (pages || []).filter((p) => pageMatchesStatus(p, k)).length

  const toggle = (id) => { const s = new Set(sel); s.has(id) ? s.delete(id) : s.add(id); setSel(s) }
  const ids = () => Array.from(sel)

  const del = async (list) => {
    if (!list.length) return
    if (!confirm(`Eliminare ${list.length} pagine e i relativi chunk?`)) return
    const { error } = await supabase.from('wa_pages').delete().in('id', list)
    if (error) return setToast(error.message)
    setSel(new Set()); setToast(`${list.length} pagine eliminate`); load()
  }
  const [askExclude, setAskExclude] = useState(null) // ids waiting for confirmation
  const excludeIds = async (list) => {
    try {
      const n = await excludeForever(client.id, (pages || []).filter((p) => list.includes(p.id)))
      setSel(new Set()); setToast(`${n} ${n === 1 ? 'pagina eliminata ed esclusa' : 'pagine eliminate ed escluse'}: non verranno più indicizzate`); load()
    } catch (e) { setToast(e.message) }
  }
  const setEnabled = async (list, enabled) => {
    await supabase.from('wa_pages').update({ enabled }).in('id', list)
    setSel(new Set()); load()
  }
  const recrawl = async (list) => {
    const urlsToCrawl = (pages || []).filter((p) => list.includes(p.id)).map((p) => p.url)
    try { await callCrawler('/crawl', { client_id: client.id, urls: urlsToCrawl }); setToast(`Re-crawl avviato su ${urlsToCrawl.length} pagine`) } catch (e) { setToast(e.message) }
    setSel(new Set())
  }
  const deleteByPattern = async () => {
    const pat = prompt('Elimina tutte le pagine il cui URL inizia con (es. /blog/ oppure https://sito.ch/en/):')
    if (!pat) return
    const list = (pages || []).filter((p) => matchesPattern(p.url, `${pat}*`)).map((p) => p.id)
    if (!list.length) return setToast('Nessuna pagina corrisponde')
    await del(list)
  }

  const totalChunks = (pages || []).reduce((a, p) => a + (p.chunk_count || 0), 0)

  return (
    <div className="card">
      <div className="row between wrap" style={{ marginBottom: 10 }}>
        <div className="row wrap">
          <input className="input" style={{ maxWidth: 280 }} placeholder="Cerca URL o titolo…" value={q} onChange={(e) => setQ(e.target.value)} />
          <select className="select" style={{ maxWidth: 230 }} value={prefix} onChange={(e) => setPrefix(e.target.value)}>
            <option value="">Tutti i gruppi</option>
            {prefixes.map(([p, n]) => <option key={p} value={`${p}*`}>{p} ({n})</option>)}
          </select>
          {multi && (
            <select className="select" style={{ maxWidth: 230 }} value={site} onChange={(e) => setSite(e.target.value)} aria-label="Filtra per sito">
              <option value="">Tutti i siti ({(pages || []).length})</option>
              {sources.map((x) => <option key={x.id} value={x.id}>{sourceName(x)} ({(pages || []).filter((p) => srcOf[p.id]?.id === x.id).length})</option>)}
            </select>
          )}
          <select className="select" style={{ maxWidth: 190 }} value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Filtra per stato">
            <option value="all">Tutti gli stati ({(pages || []).length})</option>
            <option value="ok">OK ({statusCount('ok')})</option>
            <option value="error">Con errore ({statusCount('error')})</option>
            <option value="excluded">Escluse o disattivate ({statusCount('excluded')})</option>
            <option value="empty">Vuote ({statusCount('empty')})</option>
          </select>
          <select className="select" style={{ maxWidth: 170 }} value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="url">Ordina: URL</option>
            <option value="chunks">Ordina: più pesanti</option>
            <option value="date">Ordina: più recenti</option>
          </select>
        </div>
        <span className="small secondary">{(pages || []).length} pagine · {totalChunks} chunk</span>
      </div>

      {(staleActive.length > 0 || onlyStale) && (
        <div className="callout warn row between wrap" style={{ marginBottom: 10 }}>
          <span className="small">⚠ <b>{staleActive.length}</b> pagine attive sembrano vecchie (anno ≤ {new Date().getFullYear() - 2} nel titolo o nell’URL, es. offerte o eventi passati).</span>
          <span className="row wrap" style={{ gap: 6 }}>
            <button className="btn sm" onClick={() => setOnlyStale(!onlyStale)}>{onlyStale ? 'Mostra tutte' : 'Mostra solo queste'}</button>
            <button className="btn sm" disabled={!staleActive.length} onClick={() => setSel(new Set(staleActive.map((p) => p.id)))}>Seleziona</button>
            <button className="btn sm danger" disabled={!staleActive.length} onClick={() => { if (confirm(`Disattivare ${staleActive.length} pagine vecchie?`)) setEnabled(staleActive.map((p) => p.id), false) }}>Disattiva tutte</button>
          </span>
        </div>
      )}

      <div className="row wrap" style={{ marginBottom: 10 }}>
        {failedPages.length > 0 && <button className="btn sm primary" onClick={() => recrawl(failedPages.map((p) => p.id))}>Riprova tutte quelle in errore ({failedPages.length})</button>}
        <button className="btn sm" onClick={() => setSel(new Set(visible.map((p) => p.id)))}>Seleziona visibili</button>
        <button className="btn sm" onClick={() => setSel(new Set())}>Nessuno</button>
        <button className="btn sm" disabled={!sel.size} onClick={() => recrawl(ids())}>Re-crawl ({sel.size})</button>
        <button className="btn sm" disabled={!sel.size} onClick={() => setEnabled(ids(), false)}>Disattiva</button>
        <button className="btn sm" disabled={!sel.size} onClick={() => setEnabled(ids(), true)}>Attiva</button>
        <button className="btn sm danger" disabled={!sel.size} onClick={() => del(ids())}>Elimina ({sel.size})</button>
        <button className="btn sm danger" disabled={!sel.size} title="Elimina e aggiungi alle pagine escluse: nessun crawling o aggiornamento la indicizzerà di nuovo" onClick={() => setAskExclude(ids())}>Elimina e non reindicizzare più ({sel.size})</button>
        <button className="btn sm danger" onClick={deleteByPattern}>Elimina per prefisso…</button>
        {prefix && <button className="btn sm danger" onClick={() => del(visible.map((p) => p.id))}>Elimina gruppo {prefix}</button>}
      </div>

      <ConfirmModal open={!!askExclude} title="Eliminare e non reindicizzare più?" confirmLabel="Elimina ed escludi" onClose={() => setAskExclude(null)}
        onConfirm={async () => { const l = askExclude; setAskExclude(null); await excludeIds(l) }}>
        <p style={{ margin: 0 }}>{askExclude?.length === 1 ? 'La pagina esce' : `Le ${askExclude?.length} pagine escono`} dai contenuti dell’assistente e non verranno più indicizzate da nessun crawling o aggiornamento automatico.
          Puoi rimetterle in qualsiasi momento con “Ripristina” in “Pagine escluse”.</p>
      </ConfirmModal>
      {pages === null ? <div className="empty">Caricamento…</div> : pages.length === 0 ? (
        <EmptyState icon="pages" title="Nessuna pagina indicizzata">Nella scheda “Crawling” trova le pagine del sito e scegli le pagine da cui l’assistente deve imparare.</EmptyState>
      ) : (
        <div className="table-wrap" style={{ maxHeight: 560 }}>
          <table className="table stack stack-wide">
            <thead><tr><th style={{ width: 30 }}></th><th>URL / titolo</th><th>Stato</th><th>Contenuto</th><th>Ultimo crawl</th><th className="col-actions"><span className="sr-only">Azioni</span></th></tr></thead>
            <tbody>
              {visible.map((p) => (
                <tr key={p.id} style={{ opacity: p.enabled ? 1 : 0.5 }}>
                  <td><input type="checkbox" className="checkbox" checked={sel.has(p.id)} onChange={() => toggle(p.id)} /></td>
                  <td className="cell-main">
                    <a className="mono truncate" href={p.url} title={p.url} target="_blank" rel="noopener" style={{ maxWidth: 'min(480px, 24vw)', color: 'var(--text)' }}>{p.url}</a>
                    <div className="small secondary truncate" style={{ maxWidth: 'min(480px, 24vw)' }}>{multi && srcOf[p.id] ? <><span className="badge muted" title={srcOf[p.id].url}>{sourceName(srcOf[p.id])}</span>{' '}</> : null}{staleById[p.id] ? <><StaleBadge year={staleById[p.id]} />{' '}</> : null}{p.title || ''}{p.error && p.status !== 'failed' && !/^Ultimo tentativo fallito/.test(p.error) ? ` · ${p.error}` : ''}</div>
                    {p.status === 'failed' && <div style={{ maxWidth: 520 }}><FailedReason url={p.url} detail={p.error || p.last_error} /></div>}
                    {p.last_error && p.status !== 'failed' && (
                      <div className="small" style={{ color: 'var(--yellow)', maxWidth: 520 }}>
                        Ultimo tentativo fallito{p.last_failed_at ? ` (${fmtDateTime(p.last_failed_at)})` : ''}: {/^Non trovata/.test(p.last_error) ? p.last_error : pageError(p.url, p.last_error).file ? 'è un file, non una pagina web' : 'la pagina non si è aperta'}. Il contenuto indicizzato resta attivo.
                        {!/^Non trovata/.test(p.last_error) && <TechDetails tech={p.last_error} />}
                      </div>
                    )}
                  </td>
                  <td data-label="Stato">
                    <div className="col" style={{ gap: 4, alignItems: 'flex-start' }}>
                      {p.enabled ? <StatusBadge status={p.status} /> : ['gone', 'excluded'].includes(p.status) ? <StatusBadge status={p.status} /> : <span className="badge muted">Disattiva</span>}
                      {p.last_error && p.status !== 'failed' && <span className="badge yellow">Ultimo tentativo fallito</span>}
                    </div>
                  </td>
                  <td className="mono nowrap" data-label="Contenuto">{p.chunk_count || 0} chunk<div className="cell-meta">{(p.word_count || 0).toLocaleString('it-IT')} parole</div></td>
                  <td className="mono small nowrap" data-label="Ultimo crawl">{fmtDateTime(p.last_crawled_at)}</td>
                  <td className="col-actions"><span className="row" style={{ gap: 2, flexWrap: 'nowrap' }}>
                    <button className="btn sm ghost" aria-label={`Ri-crawla ${p.url}`} title="Ri-crawla questa pagina" onClick={() => recrawl([p.id])}>↻</button>
                    <RowMenu label={`Altre azioni per ${p.url}`} items={[
                      { label: 'Ri-crawla', onClick: () => recrawl([p.id]) },
                      { label: 'Elimina e non reindicizzare più', danger: true, onClick: () => setAskExclude([p.id]) },
                    ]} />
                  </span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

/* ------------------------------ CRAWL HISTORY ------------------------------ */
const TRIGGER_LABEL = { manual: 'Manuale', scheduled: 'Automatico', manual_recrawl: 'Aggiornamento avviato a mano' }
const FINISHED = ['done', 'error', 'skipped', 'cancelled', 'review']
const JOB_BADGE = { error: 'failed', done: 'done' }

/** Every run with what it did: new pages added, updated, unchanged, removed, errors, duration. */
function CrawlHistory({ client }) {
  const [jobs, setJobs] = useState(null)
  const load = () => supabase.from('wa_crawl_jobs').select('*').eq('client_id', client.id).order('created_at', { ascending: false }).limit(30).then(({ data }) => setJobs(data || []))
  useEffect(() => { load() }, [client.id])
  useEffect(() => {
    const ch = supabase.channel(`jobs-history-${client.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'wa_crawl_jobs', filter: `client_id=eq.${client.id}` }, (p) => {
        if (p.eventType === 'INSERT' || FINISHED.includes(p.new?.status)) load()
      }).subscribe()
    return () => { supabase.removeChannel(ch) }
  }, [client.id])

  if (!jobs || !jobs.length) return null
  const n = (j, k) => (FINISHED.includes(j.status) || j.status === 'paused' || j.status === 'running' ? (j[k] ?? 0) : '')
  return (
    <div className="card">
      <div className="card-title">Storico esecuzioni</div>
      <div className="table-wrap" style={{ maxHeight: 380 }}>
        <table className="table stack history-table">
          <thead><tr><th>Avvio</th><th>Tipo</th><th>Esito</th><th className="num">Nuove</th><th className="num">Aggiornate</th><th className="num">Invariate</th><th className="num">Rimosse</th><th className="num">Errori</th><th>Durata</th></tr></thead>
          <tbody>
            {jobs.map((j) => {
              const missing = (j.summary || '').split(' · ').find((x) => /non trovate/.test(x))
              const detail = j.mapped_count != null || j.resumed_count > 0 || missing || j.error || j.source_url
              return [
                <tr key={j.id} className={detail ? 'has-detail' : ''}>
                  <td className="mono small nowrap cell-main">{fmtDateTime(j.started_at || j.created_at)}</td>
                  <td className="small nowrap" data-label="Tipo">{TRIGGER_LABEL[j.trigger] || 'Manuale'}</td>
                  <td className="nowrap" data-label="Esito">{FINISHED.includes(j.status) ? <JobOutcomeBadge job={j} /> : <StatusBadge status={JOB_BADGE[j.status] || j.status} />}</td>
                  <td className="num" data-label="Nuove">{n(j, 'new_count')}</td>
                  <td className="num" data-label="Aggiornate">{n(j, 'updated_count')}</td>
                  <td className="num" data-label="Invariate">{n(j, 'unchanged_count')}</td>
                  <td className="num" data-label="Rimosse">{n(j, 'removed_count')}</td>
                  <td className="num" data-label="Errori" style={j.error_count > 0 ? { color: jobOutcome(j).kind === 'error' ? 'var(--danger)' : 'var(--yellow)' } : undefined}>{n(j, 'error_count')}</td>
                  <td className="mono small nowrap" data-label="Durata">{FINISHED.includes(j.status) && j.status !== 'skipped' ? jobDuration(j) : ''}</td>
                </tr>,
                detail ? (
                  <tr key={`${j.id}-d`} className="history-detail">
                    <td colSpan={9} className="small">
                      {j.source_url ? <span className="secondary">{shortUrl(j.source_url)} · </span> : null}
                      {j.mapped_count != null ? <span className="secondary">{j.mapped_count} URL {FINISHED.includes(j.status) ? 'trovati' : 'nella sitemap'}</span> : null}
                      {j.resumed_count > 0 ? <span className="secondary"> · ripreso dopo un riavvio</span> : null}
                      {missing ? <span className="secondary">{j.mapped_count != null ? ' · ' : ''}{missing}</span> : null}
                      {j.error ? (jobOutcome(j).legacy ? <TechDetails tech={j.error} />
                        : <JobMessage msg={j.error} className="" color={j.status === 'error' ? 'var(--danger)' : j.status === 'review' ? 'var(--yellow)' : 'var(--textSecondary)'} />) : null}
                    </td>
                  </tr>
                ) : null,
              ]
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

/* ------------------------------ EXCLUDED PAGES ------------------------------ */
/** Pages deleted with "Elimina e non reindicizzare più": never indexed again until "Ripristina". */
function ExcludedPages({ client, setToast, tick }) {
  const [rows, setRows] = useState(null)
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState('')
  const load = () => loadExclusions(client.id).then(({ rows: r }) => setRows(r))
  useEffect(() => { load() }, [client.id, tick])
  useEffect(() => {
    const ch = supabase.channel(`excl-${client.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'wa_crawl_exclusions', filter: `client_id=eq.${client.id}` }, () => load())
      .subscribe()
    return () => { supabase.removeChannel(ch) }
  }, [client.id])
  if (!rows) return null
  const restore = async (r, crawlNow) => {
    setBusy(r.id)
    try {
      await restoreExcluded([r.id])
      if (crawlNow) {
        try { await callCrawler('/crawl', { client_id: client.id, urls: [r.url] }); setToast('Pagina ripristinata e in indicizzazione') } catch (e) { setToast(`Ripristinata. Indicizzazione non avviata: ${e.message}`) }
      } else setToast('Pagina ripristinata: tornerà con il prossimo aggiornamento')
      setRows((x) => x.filter((y) => y.id !== r.id))
    } catch (e) { setToast(e.message) }
    setBusy('')
  }
  const ql = q.toLowerCase()
  const visible = rows.filter((r) => !ql || r.url.toLowerCase().includes(ql) || (r.title || '').toLowerCase().includes(ql))
  return (
    <div className="card">
      <div className="row between wrap" style={{ gap: 8 }}>
        <div>
          <div className="card-title" style={{ margin: 0 }}>Pagine escluse <span className="badge muted">{rows.length}</span></div>
          <div className="small secondary" style={{ marginTop: 4 }}>
            Eliminate con “Elimina e non reindicizzare più” o scartate dopo un errore: nessun crawling o aggiornamento le richiede di nuovo e non tornano mai come nuove.
            Quelle escluse dalle regole si gestiscono in “Regole include/exclude”.
          </div>
        </div>
        {rows.length > 0 && <button type="button" className="btn sm" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Nascondi' : 'Mostra'}</button>}
      </div>
      {open && rows.length > 0 && (
        <>
          {rows.length > 8 && <input className="input" style={{ maxWidth: 300, marginTop: 10 }} placeholder="Cerca negli URL…" aria-label="Cerca nelle pagine escluse" value={q} onChange={(e) => setQ(e.target.value)} />}
          <div className="table-wrap" style={{ maxHeight: 360, marginTop: 10 }}>
            <table className="table stack">
              <thead><tr><th>URL / titolo</th><th>Esclusa il</th><th className="col-actions"><span className="sr-only">Azioni</span></th></tr></thead>
              <tbody>
                {visible.map((r) => (
                  <tr key={r.id}>
                    <td className="cell-main"><span className="mono truncate" style={{ maxWidth: 'min(560px, 50vw)' }} title={r.url}>{r.url}</span>{(r.title || r.reason === 'error') && <div className="small secondary truncate" style={{ maxWidth: 'min(560px, 50vw)' }}>{r.reason === 'error' ? 'Scartata dopo un errore' : ''}{r.reason === 'error' && r.title ? ' · ' : ''}{r.title || ''}</div>}</td>
                    <td className="mono small nowrap" data-label="Esclusa il">{fmtDateTime(r.created_at)}</td>
                    <td className="col-actions"><span className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
                      <button type="button" className="btn sm" disabled={busy === r.id} onClick={() => restore(r, false)}>Ripristina</button>
                      <RowMenu label={`Altre azioni per ${r.url}`} items={[{ label: 'Ripristina e indicizza ora', onClick: () => restore(r, true) }]} />
                    </span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  )
}
