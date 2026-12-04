import { useEffect, useMemo, useRef, useState } from 'react'
import { supabase, callCrawler, fetchAll } from '../../lib/supabase'
import { StatusBadge, Toast, useToast, Modal, EmptyState } from '../../components/ui'
import { fmtDateTime, matchesPattern, staleYear, urlPathPrefixes, batched } from '../../lib/utils'
import LastCrawl, { jobDuration } from '../../components/LastCrawl'
import { AUTO_RULES, AUTO_RULE_LABEL } from '../../lib/crawlRules'

const StaleBadge = ({ year }) => (year ? <span className="badge yellow" title={`Anno ${year} nel titolo o nell’URL: la pagina potrebbe essere obsoleta`}>⚠ {year}</span> : null)

/**
 * Flow:
 *  1. MAP   → the crawler discovers every URL of the domain (sitemap + links) without downloading content.
 *  2. SELECT → filter / group by prefix / exclude patterns; save include/exclude rules for future re-crawls.
 *  3. CRAWL → only selected URLs are fetched, cleaned, chunked (with heading hierarchy + anchors) and embedded.
 *  Afterwards: manage indexed pages (toggle, delete by pattern, re-crawl single pages).
 */
export default function Crawling({ client, reload }) {
  const [tab, setTab] = useState('pages') // pages | discover
  const [toast, setToast] = useToast()

  return (
    <div className="col" style={{ gap: 16 }}>
      <Toast msg={toast} />
      <div className="row between wrap">
        <div className="tabs">
          <button className={`tab ${tab === 'pages' ? 'active' : ''}`} onClick={() => setTab('pages')}>Pagine indicizzate</button>
          <button className={`tab ${tab === 'discover' ? 'active' : ''}`} onClick={() => setTab('discover')}>Scopri & crawla</button>
        </div>
        <RulesEditor client={client} reload={reload} setToast={setToast} />
      </div>
      <LastCrawl client={client} />
      {tab === 'pages' ? <IndexedPages client={client} setToast={setToast} /> : <Discover client={client} reload={reload} setToast={setToast} />}
      <CrawlHistory client={client} />
    </div>
  )
}

/* ---------------------------------- RULES ---------------------------------- */
function RulesEditor({ client, reload, setToast }) {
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
      <button className="btn" onClick={openEditor}>Regole include/exclude ({(client.include_patterns || []).length + (client.exclude_patterns || []).length} + {activeAuto} automatiche)</button>
      <Modal open={open} title="Regole di crawling" onClose={() => setOpen(false)}>
        <div className="label" style={{ marginBottom: 4 }}>Esclusioni automatiche</div>
        <div className="hint" style={{ marginBottom: 10 }}>
          Applicate durante il mapping, il crawl e i re-crawl: queste pagine non vengono nemmeno richieste al sito. Togli la spunta per includerle.
          Una pagina scelta a mano in “Scopri & crawla” viene indicizzata comunque.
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

/* --------------------------------- DISCOVER -------------------------------- */
function Discover({ client, reload, setToast }) {
  const [startUrl, setStartUrl] = useState(client.domain || '')
  const [map, setMap] = useState(null)          // live mapping state from the crawler (GET /map/status)
  const [busy, setBusy] = useState('')          // '' | starting | stopping | continuing
  const mapping = map?.status === 'running' || busy === 'starting'
  const [urls, setUrls] = useState([])          // discovered
  const [indexed, setIndexed] = useState(new Set())
  const [selected, setSelected] = useState(new Set())
  const [q, setQ] = useState('')
  const [prefix, setPrefix] = useState('')
  const [job, setJob] = useState(null)
  const [extraExc, setExtraExc] = useState([])  // session-only exclusions (not saved unless user clicks)

  useEffect(() => {
    fetchAll(() => supabase.from('wa_pages').select('url').eq('client_id', client.id).order('id')).then(({ data }) => setIndexed(new Set((data || []).map((p) => p.url))))
  }, [client.id])

  // Live job progress
  useEffect(() => {
    const ch = supabase.channel(`jobs-${client.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'wa_crawl_jobs', filter: `client_id=eq.${client.id}` }, (p) => {
        setJob(p.new)
        if (p.new?.status === 'done' || p.new?.status === 'error') { reload() }
      }).subscribe()
    supabase.from('wa_crawl_jobs').select('*').eq('client_id', client.id).order('created_at', { ascending: false }).limit(1).maybeSingle().then(({ data }) => setJob(data))
    return () => { supabase.removeChannel(ch) }
  }, [client.id])

  const [autoEx, setAutoEx] = useState({})       // url → reason: service / tracking pages excluded by the crawler
  const [autoRule, setAutoRule] = useState({})   // url → automatic rule id
  const [showService, setShowService] = useState(false)
  const excluded = (u) => (client.exclude_patterns || []).concat(extraExc).some((p) => matchesPattern(u, p))
  const included = (u) => !(client.include_patterns || []).length || client.include_patterns.some((p) => matchesPattern(u, p))

  const visible = useMemo(() => {
    const ql = q.toLowerCase()
    return urls.filter((u) => (!ql || u.toLowerCase().includes(ql)) && (!prefix || matchesPattern(u, prefix)) && (showService || !autoEx[u]))
  }, [urls, q, prefix, showService, autoEx])
  const autoCount = Object.keys(autoEx).length

  const prefixes = useMemo(() => urlPathPrefixes(urls), [urls])
  const staleUrls = useMemo(() => urls.filter((u) => staleYear(u)), [urls])

  // the URLs of a finished / stopped / paused mapping → list + preselection (new pages, not excluded)
  const applyResult = (r, announce) => {
    const list = r.urls || []
    const auto = r.auto_excluded || {}
    setUrls(list); setAutoEx(auto); setAutoRule(r.auto_rule || {})
    const sel = new Set(list.filter((u) => included(u) && !excluded(u) && !auto[u] && !indexed.has(u)))
    setSelected(sel)
    if (announce) setToast(`${r.count ?? list.length} pagine trovate · ${sel.size} selezionate`)
  }

  // live progress: poll the crawler while the mapping runs (also after leaving and coming back to this tab)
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

  const runMap = async () => {
    setBusy('starting'); setUrls([]); setSelected(new Set()); setMap(null)
    try {
      const s = await callCrawler('/map/start', { client_id: client.id, url: startUrl })
      setMap(s); follow(true)
    } catch (e) {
      if (/not found/i.test(e.message)) {
        // crawler not updated yet: old mapping, waits for the result
        try { const r = await callCrawler('/map', { client_id: client.id, url: startUrl }); applyResult(r, true) } catch (e2) { setToast(e2.message) }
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
  const selectVisible = (on) => { const s = new Set(selected); visible.forEach((u) => (on ? s.add(u) : s.delete(u))); setSelected(s) }
  const excludePrefix = (p) => { setExtraExc([...extraExc, `${p}*`]); const s = new Set(selected); urls.forEach((u) => { if (matchesPattern(u, `${p}*`)) s.delete(u) }); setSelected(s) }
  const saveExtraExc = async () => {
    const merged = Array.from(new Set([...(client.exclude_patterns || []), ...extraExc]))
    await supabase.from('wa_clients').update({ exclude_patterns: merged }).eq('id', client.id)
    setExtraExc([]); reload(); setToast('Esclusioni salvate nelle regole')
  }

  const runCrawl = async () => {
    const list = Array.from(selected)
    if (!list.length) return setToast('Seleziona almeno una pagina')
    try {
      await callCrawler('/crawl', { client_id: client.id, urls: list })
      setToast(`Crawl avviato su ${list.length} pagine`)
    } catch (e) { setToast(e.message) }
  }

  return (
    <div className="col" style={{ gap: 16 }}>
      <div className="card">
        <div className="card-title">1. Scopri le pagine del sito</div>
        <div className="row">
          <input className="input mono" value={startUrl} onChange={(e) => setStartUrl(e.target.value)} placeholder="https://www.esempio.ch" />
          <button className="btn primary" disabled={mapping || !startUrl} onClick={runMap}>{mapping ? 'Mapping…' : 'Mappa il sito'}</button>
        </div>
        <div className="hint">
          Prima le sitemap del sito (anche quelle HTML), poi i link interni solo per le pagine che le sitemap non elencano. Nessun contenuto viene scaricato
          e le pagine escluse dalle regole non vengono nemmeno richieste. Le pagine già indicizzate non vengono riselezionate.
        </div>
      </div>

      {map && <MapProgress m={map} busy={busy} onStop={() => control('stop')} onContinue={() => control('continue')} />}

      {job && ['running', 'queued', 'mapping'].includes(job.status) && <JobProgress job={job} />}
      {job && job.status === 'done' && <div className="card tight row between"><span>Ultimo crawl: {job.summary || <><b>{job.done_count}</b> pagine ok · {job.error_count} errori</>} · {fmtDateTime(job.finished_at)}</span><StatusBadge status="ok" /></div>}
      {job && job.status === 'error' && <div className="card tight row between"><span>Errore crawl: {job.error}</span><StatusBadge status="failed" /></div>}

      {urls.length > 0 && (
        <div className="card">
          <div className="card-title">2. Scegli cosa indicizzare</div>

          <div className="row wrap" style={{ marginBottom: 10 }}>
            <input className="input" style={{ maxWidth: 320 }} placeholder="Cerca negli URL…" value={q} onChange={(e) => setQ(e.target.value)} />
            <select className="select" style={{ maxWidth: 260 }} value={prefix} onChange={(e) => setPrefix(e.target.value)}>
              <option value="">Tutti i gruppi</option>
              {prefixes.map(([p, n]) => <option key={p} value={`${p}*`}>{p} ({n})</option>)}
            </select>
            <button className="btn sm" onClick={() => selectVisible(true)}>Seleziona visibili</button>
            <button className="btn sm" onClick={() => selectVisible(false)}>Deseleziona visibili</button>
            {prefix && <button className="btn sm danger" onClick={() => { excludePrefix(prefix.replace(/\*$/, '')); setPrefix('') }}>Escludi gruppo {prefix}</button>}
            {staleUrls.length > 0 && <button className="btn sm" title="URL con un anno ormai passato (es. offerte o eventi vecchi)" onClick={() => { const s = new Set(selected); staleUrls.forEach((u) => s.delete(u)); setSelected(s) }}>⚠ Deseleziona {staleUrls.length} URL vecchi</button>}
          </div>

          <div className="row wrap" style={{ marginBottom: 10 }}>
            <span className="small secondary">Gruppi:</span>
            {prefixes.slice(0, 14).map(([p, n]) => (
              <span key={p} className="chip">
                <span style={{ cursor: 'pointer' }} onClick={() => setPrefix(`${p}*`)}>{p} <span className="muted">{n}</span></span>
                <button title="Escludi questo gruppo" onClick={() => excludePrefix(p)}>✕</button>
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
                <b style={{ color: 'var(--heading)' }}>{map?.excluded ?? autoCount} indirizzi esclusi automaticamente</b> durante il mapping: non sono stati richiesti al sito
                né esplorati{map?.rule_counts && Object.keys(map.rule_counts).length ? ': ' : '.'}
                {map?.rule_counts && Object.entries(map.rule_counts).sort((a, b) => b[1] - a[1]).map(([id, n], i) => (
                  <span key={id}>{i ? ' · ' : ''}{AUTO_RULE_LABEL[id] || id} <b>{n}</b></span>
                ))}
                {map?.excluded > autoCount ? <span className="secondary"> (nella lista i primi {autoCount}).</span> : null}
                <span className="secondary"> Per indicizzarne una selezionala a mano; per cambiare le regole usa “Regole include/exclude”.</span>
              </span>
              {autoCount > 0 && <button className="btn sm" onClick={() => setShowService(!showService)}>{showService ? 'Nascondi' : 'Mostra'}</button>}
            </div>
          )}

          <div className="table-wrap" style={{ maxHeight: 440 }}>
            <table className="table stack">
              <thead><tr><th style={{ width: 30 }}></th><th>URL</th><th style={{ width: 210 }}>Stato</th></tr></thead>
              <tbody>
                {visible.slice(0, 2000).map((u) => {
                  const ex = excluded(u); const idx = indexed.has(u); const svc = autoEx[u]
                  return (
                    <tr key={u} style={{ opacity: ex || (svc && !selected.has(u)) ? 0.45 : 1 }}>
                      <td><input type="checkbox" className="checkbox" checked={selected.has(u)} onChange={() => toggle(u)} aria-label={svc ? `Includi comunque (${svc})` : 'Seleziona'} /></td>
                      <td className="mono cell-main"><span className="truncate" style={{ maxWidth: 'min(700px, 60vw)' }}>{u}</span>{svc && <div className="small muted" style={{ fontFamily: 'var(--font-ui)' }}>Esclusa automaticamente: {svc}</div>}</td>
                      <td data-label="Stato"><span className="row" style={{ gap: 4, flexWrap: 'wrap' }}>{svc ? <span className="badge muted" title={AUTO_RULE_LABEL[autoRule[u]] || svc}>Esclusa automaticamente</span> : ex ? <span className="badge muted">Escluso</span> : idx ? <span className="badge green">Indicizzato</span> : <span className="badge">Nuovo</span>}<StaleBadge year={staleYear(u)} /></span></td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <div className="row between" style={{ marginTop: 12 }}>
            <span className="small secondary">{visible.length} visibili · {urls.length} totali · <b>{selected.size}</b> selezionati</span>
            <button className="btn primary" disabled={!selected.size || mapping || ['running', 'queued', 'mapping'].includes(job?.status)} onClick={runCrawl}>3. Indicizza {selected.size} pagine</button>
          </div>
        </div>
      )}
    </div>
  )
}

const MAP_PHASE = {
  start: 'Lettura della home page',
  sitemap: 'Lettura delle sitemap',
  links: 'Esplorazione dei link interni non coperti dalle sitemap',
  done: 'Mapping completato',
}
const clock = (s) => { const t = Math.max(0, Math.round(s || 0)); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}` }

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
          {running ? <StatusBadge status="mapping" /> : m.status === 'done' ? <StatusBadge status="ok" /> : m.status === 'error' ? <StatusBadge status="failed" /> : <span className="badge yellow">{m.status === 'time_limit' ? 'In pausa' : 'Interrotto'}</span>}
          <span className="small">{running ? (MAP_PHASE[m.phase] || 'Mapping') : m.status === 'done' ? MAP_PHASE.done : ''}</span>
          {m.root ? <span className="mono small secondary">{m.root}</span> : null}
        </span>
        <span className="row" style={{ gap: 6 }}>
          {running && <button className="btn sm danger" disabled={busy === 'stopping'} onClick={onStop}>{busy === 'stopping' ? 'Interruzione…' : 'Interrompi mapping'}</button>}
          {canContinue && <button className="btn sm primary" disabled={busy === 'continuing'} onClick={onContinue}>{busy === 'continuing' ? 'Riprendo…' : `Continua il mapping (${m.queued} in coda)`}</button>}
        </span>
      </div>
      <dl className="crawl-stats">
        {items.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v ?? 0}</dd></div>)}
      </dl>
      {running && (
        <div style={{ marginTop: 10 }}>
          <div className="progress" title="Tempo usato rispetto al limite del mapping"><div style={{ width: `${pct}%` }} /></div>
          <div className="small secondary" style={{ marginTop: 4 }}>
            {m.visited} pagine lette · {m.sitemaps} sitemap · {m.rps} richieste al secondo · limite {clock(m.limit)}: poi il mapping si mette in pausa e puoi continuarlo
          </div>
        </div>
      )}
      {!running && m.message && (
        <div className={`callout ${m.status === 'error' ? 'danger' : m.status === 'done' ? 'ok' : 'warn'} small`} style={{ marginTop: 10, marginBottom: 0 }}>{m.message}</div>
      )}
    </div>
  )
}

function JobProgress({ job }) {
  const pct = job.total_count ? Math.round(((job.done_count + job.error_count) / job.total_count) * 100) : 0
  return (
    <div className="card tight">
      <div className="row between" style={{ marginBottom: 8 }}>
        <span><StatusBadge status={job.status === 'mapping' ? 'mapping' : 'crawling'} />{job.trigger && job.trigger !== 'manual' ? <span className="small secondary"> re-crawl {job.trigger === 'scheduled' ? 'automatico' : 'manuale'} · </span> : ' '}<span className="mono small">{job.done_count + job.error_count}/{job.total_count}</span> · {job.current_url ? <span className="mono small secondary">{job.current_url}</span> : null}</span>
        <span className="mono small">{pct}%</span>
      </div>
      <div className="progress"><div style={{ width: `${pct}%` }} /></div>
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
    let list = (pages || []).filter((p) => (!ql || p.url.toLowerCase().includes(ql) || (p.title || '').toLowerCase().includes(ql)) && (!prefix || matchesPattern(p.url, prefix)) && (!onlyStale || staleById[p.id]) && pageMatchesStatus(p, status))
    if (sort === 'chunks') list = [...list].sort((a, b) => (b.chunk_count || 0) - (a.chunk_count || 0))
    if (sort === 'date') list = [...list].sort((a, b) => new Date(b.last_crawled_at || 0) - new Date(a.last_crawled_at || 0))
    return list
  }, [pages, q, prefix, sort, onlyStale, staleById, status])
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
        <button className="btn sm danger" onClick={deleteByPattern}>Elimina per prefisso…</button>
        {prefix && <button className="btn sm danger" onClick={() => del(visible.map((p) => p.id))}>Elimina gruppo {prefix}</button>}
      </div>

      {pages === null ? <div className="empty">Caricamento…</div> : pages.length === 0 ? (
        <EmptyState icon="pages" title="Nessuna pagina indicizzata">Apri “Scopri & crawla”, mappa il sito e scegli le pagine da cui l’assistente deve imparare.</EmptyState>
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
                    <div className="small secondary truncate" style={{ maxWidth: 'min(480px, 24vw)' }}>{staleById[p.id] ? <><StaleBadge year={staleById[p.id]} />{' '}</> : null}{p.title || ''}{p.error ? ` · ${p.error}` : ''}</div>
                    {p.last_error && p.status !== 'failed' && (
                      <div className="small" style={{ color: 'var(--yellow)', maxWidth: 520 }}>
                        Ultimo tentativo fallito{p.last_failed_at ? ` (${fmtDateTime(p.last_failed_at)})` : ''}: {p.last_error}. Il contenuto indicizzato resta attivo.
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
                  <td className="col-actions"><button className="btn sm ghost" aria-label={`Ri-crawla ${p.url}`} title="Ri-crawla questa pagina" onClick={() => recrawl([p.id])}>↻</button></td>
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
const TRIGGER_LABEL = { manual: 'Manuale', scheduled: 'Automatico', manual_recrawl: 'Re-crawl manuale' }

function CrawlHistory({ client }) {
  const [jobs, setJobs] = useState(null)
  const load = () => supabase.from('wa_crawl_jobs').select('*').eq('client_id', client.id).order('created_at', { ascending: false }).limit(20).then(({ data }) => setJobs(data || []))
  useEffect(() => { load() }, [client.id])
  useEffect(() => {
    const ch = supabase.channel(`jobs-history-${client.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'wa_crawl_jobs', filter: `client_id=eq.${client.id}` }, (p) => {
        if (p.eventType === 'INSERT' || ['done', 'error', 'skipped'].includes(p.new?.status)) load()
      }).subscribe()
    return () => { supabase.removeChannel(ch) }
  }, [client.id])

  if (!jobs || !jobs.length) return null
  return (
    <div className="card">
      <div className="card-title">Storico esecuzioni</div>
      <div style={{ maxHeight: 320, overflow: 'auto' }}>
        <table className="table stack">
          <thead><tr><th>Avvio</th><th>Tipo</th><th>Esito</th><th>Durata</th><th>Dettaglio</th></tr></thead>
          <tbody>
            {jobs.map((j) => (
              <tr key={j.id}>
                <td className="mono small nowrap cell-main">{fmtDateTime(j.started_at || j.created_at)}</td>
                <td className="small" data-label="Tipo">{TRIGGER_LABEL[j.trigger] || 'Manuale'}</td>
                <td data-label="Esito">{j.status === 'error' ? <StatusBadge status="failed" /> : j.status === 'done' ? <StatusBadge status="ok" /> : <StatusBadge status={j.status} />}</td>
                <td className="mono small" data-label="Durata">{['done', 'error'].includes(j.status) ? jobDuration(j) : ''}</td>
                <td className="small" data-label="Dettaglio">
                  {j.summary || (j.status === 'done' ? `${j.done_count} ok · ${j.error_count} errori` : '')}
                  {j.mapped_count != null ? <span className="secondary"> · {j.mapped_count} URL {j.status === 'done' || j.status === 'error' ? 'trovati' : 'nella sitemap'}</span> : null}
                  {j.resumed_count > 0 ? <span className="secondary"> · ripreso dopo un riavvio</span> : null}
                  {j.error ? <div style={{ color: j.status === 'error' ? 'var(--danger)' : 'var(--textSecondary)' }}>{j.error}</div> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
