import { useEffect, useMemo, useRef, useState } from 'react'
import BarChart from '../BarChart'
import { EmptyState } from '../ui'
import { renderMessageHtml, todayIso, daysAgo } from '../../lib/utils'
import { portalColorCss, PortalAuthError } from '../../lib/portal'

/**
 * The client portal (white label, read only). Used by the public page /p/<slug> (portal session) and by the WiSiAgent
 * preview ("come lo vede il cliente"). Every figure comes from the portal function: this component never reads the
 * database. Its overlays are drawn inside the .portal box, so the client's colour applies everywhere.
 *
 * props: api(mode, body) → JSON; apiFile(mode, body) → { blob, filename }; preview; onLogout; onAuthError
 */
const CHANNEL = { web: 'Widget sul sito', standalone: 'Pagina chat', telegram: 'Telegram', whatsapp: 'WhatsApp', instagram: 'Instagram', messenger: 'Messenger', email: 'Email' }
const nf = (n) => (n == null ? '–' : Number(n).toLocaleString('it-IT'))
const day = (d) => (d ? new Date(d).toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric' }) : '–')
const dayTime = (d) => (d ? new Date(d).toLocaleString('it-IT', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '')
const isoLocal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

const PERIODS = [
  { id: '30', label: 'Ultimi 30 giorni', range: () => [daysAgo(29), todayIso()] },
  { id: 'month', label: 'Questo mese', range: () => [`${todayIso().slice(0, 8)}01`, todayIso()] },
  { id: 'prev', label: 'Mese scorso', range: () => { const d = new Date(); return [isoLocal(new Date(d.getFullYear(), d.getMonth() - 1, 1)), isoLocal(new Date(d.getFullYear(), d.getMonth(), 0))] } },
  { id: 'custom', label: 'Personalizzato' },
]
// Conversazioni second (the heart of the portal), then Report: what the client takes to its superiors
const TABS = [
  ['overview', 'Panoramica'],
  ['conversations', 'Conversazioni'],
  ['reports', 'Report'],
  ['questions', 'Argomenti e domande'],
  ['satisfaction', 'Soddisfazione'],
  ['improve', 'Da migliorare'],
  ['suggestions', 'I tuoi suggerimenti'],
]
/** The latest report the client has already seen announced, per portal (this browser only). */
const SEEN = (slug) => `sardesk-portal-report-seen:${slug || 'preview'}`
const readSeen = (slug) => { try { return localStorage.getItem(SEEN(slug)) || '' } catch { return '' } }
const writeSeen = (slug, v) => { try { localStorage.setItem(SEEN(slug), v) } catch { /* this visit only */ } }
/** Suggestion drafts survive closing the window by mistake (this browser tab only). */
const DRAFT = (id) => `sardesk-portal-draft:${id}`
const readDraft = (id) => { try { return sessionStorage.getItem(DRAFT(id)) || '' } catch { return '' } }
const writeDraft = (id, v) => { try { if (v) sessionStorage.setItem(DRAFT(id), v); else sessionStorage.removeItem(DRAFT(id)) } catch { /* nothing */ } }
const STATUS = { new: ['muted', 'Nuovo'], in_progress: ['yellow', 'Preso in carico'], resolved: ['green', 'Risolto'] }

function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url; a.download = filename
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

export default function PortalApp({ api, apiFile, preview = false, onLogout, onAuthError, settingsKey = '' }) {
  const [me, setMe] = useState(null)
  const [error, setError] = useState(null)
  const [tab, setTab] = useState('overview')
  const [pid, setPid] = useState('30')
  const [custom, setCustom] = useState({ from: daysAgo(29), to: todayIso() })
  const [toast, setToast] = useState('')
  const [suggestFor, setSuggestFor] = useState(null) // { message_id, question, answer }
  const [openConv, setOpenConv] = useState(null) // conversation id
  const [sugReload, setSugReload] = useState(0)
  const [meTry, setMeTry] = useState(0)

  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(''), 3000); return () => clearTimeout(t) }, [toast])
  const call = async (mode, body) => {
    try { return await api(mode, body) } catch (e) {
      if (e instanceof PortalAuthError) onAuthError?.(e)
      throw e
    }
  }
  useEffect(() => { setError(null); call('me').then(setMe).catch((e) => setError(e.message)) }, [settingsKey, meTry])

  const range = useMemo(() => {
    if (pid !== 'custom') { const [from, to] = PERIODS.find((p) => p.id === pid).range(); return { from, to } }
    return custom.from && custom.to && custom.from <= custom.to ? custom : null
  }, [pid, custom.from, custom.to])

  if (error && !me) return <div className="portal"><Failed error={error} retry={() => setMeTry((n) => n + 1)} /></div>
  if (!me) return <div className="portal"><div className="empty" style={{ padding: 60 }}><span className="spinner" aria-label="Caricamento" /></div></div>
  const p = me.portal
  const privacy = p.privacy
  const css = portalColorCss(p.color, '.portal')
  const showPeriod = ['overview', 'conversations', 'questions', 'satisfaction', 'improve'].includes(tab)
  const ask = (item) => setSuggestFor(item)

  return (
    <div className="portal">
      {css && <style>{css}</style>}
      <header className="portal-head">
        <div className="portal-id">
          {p.logo_url && <img className="portal-logo" src={p.logo_url} alt="" />}
          <div style={{ minWidth: 0 }}>
            <h1 className="portal-name">{p.name}</h1>
            {me.knowledge?.last_update && <div className="small muted">Contenuti dell’assistente aggiornati il {day(me.knowledge.last_update)}</div>}
          </div>
        </div>
        {onLogout && <button type="button" className="btn sm ghost" onClick={onLogout}>Esci</button>}
      </header>
      {p.welcome && <div className="portal-welcome" dangerouslySetInnerHTML={{ __html: renderMessageHtml(p.welcome) }} />}

      <nav className="portal-tabs" aria-label="Sezioni del portale">
        {TABS.map(([id, label]) => (
          <button key={id} type="button" className={tab === id ? 'active' : ''} aria-current={tab === id ? 'page' : undefined} onClick={() => setTab(id)}>{label}</button>
        ))}
      </nav>
      {/* phone: every section in one visible control, none hidden off-screen */}
      <label className="portal-tabs-select">
        <span className="label">Sezione</span>
        <select className="select" value={tab} onChange={(e) => setTab(e.target.value)}>
          {TABS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label>

      {showPeriod && (
        <div className="portal-period" role="group" aria-label="Periodo">
          <div className="portal-chips">
            {PERIODS.map((x) => (
              <button key={x.id} type="button" className={`chip ${pid === x.id ? 'on' : ''}`} aria-pressed={pid === x.id} onClick={() => setPid(x.id)}>{x.label}</button>
            ))}
          </div>
          {pid === 'custom' && (
            <div className="row wrap" style={{ gap: 8 }}>
              <label className="small">Dal <input type="date" className="input" value={custom.from} max={custom.to || undefined} onChange={(e) => setCustom({ ...custom, from: e.target.value })} /></label>
              <label className="small">al <input type="date" className="input" value={custom.to} min={custom.from || undefined} max={todayIso()} onChange={(e) => setCustom({ ...custom, to: e.target.value })} /></label>
            </div>
          )}
          {range && <div className="small muted">{day(range.from)} – {day(range.to)}</div>}
        </div>
      )}

      {showPeriod && !range && <div className="callout small" role="note">Scegli un periodo valido (la data di inizio prima di quella di fine).</div>}
      {tab === 'overview' && range && <Overview call={call} range={range} slug={p.slug} onReports={() => setTab('reports')} />}
      {tab === 'conversations' && range && <Conversations call={call} range={range} privacy={privacy} onOpen={setOpenConv} reload={sugReload} />}
      {tab === 'questions' && range && <Questions call={call} range={range} />}
      {tab === 'satisfaction' && range && <Satisfaction call={call} range={range} privacy={privacy} onOpen={setOpenConv} onSuggest={ask} />}
      {tab === 'improve' && range && <Improve call={call} range={range} privacy={privacy} onOpen={setOpenConv} onSuggest={ask} />}
      {tab === 'suggestions' && <Suggestions call={call} reload={sugReload} />}
      {tab === 'reports' && <Reports call={call} apiFile={apiFile} setToast={setToast} slug={p.slug} />}

      {!p.hide_brand && <footer className="portal-foot small muted">Realizzato con WiSiAgent</footer>}

      {openConv && <Conversation call={call} id={openConv} onClose={() => setOpenConv(null)} onSuggest={ask} />}
      {suggestFor && (
        <SuggestBox item={suggestFor} preview={preview} call={call} onClose={() => setSuggestFor(null)}
          onSent={() => { setSuggestFor(null); setToast('Suggerimento inviato: lo trovi in “I tuoi suggerimenti” con il suo stato'); setSugReload((n) => n + 1) }} />
      )}
      {toast && <div className="toast" role="status" aria-live="polite">{toast}</div>}
    </div>
  )
}

function useData(call, mode, body, deps) {
  const [state, setState] = useState({ data: null, error: null })
  const [tries, setTries] = useState(0)
  useEffect(() => {
    let off = false
    setState({ data: null, error: null })
    call(mode, body).then((data) => { if (!off) setState({ data, error: null }) }).catch((e) => { if (!off) setState({ data: null, error: e.message }) })
    return () => { off = true }
  }, [...deps, tries])
  return { ...state, retry: () => setTries((n) => n + 1) }
}
const Loading = ({ text = 'Caricamento…' }) => <div className="empty" style={{ padding: 32 }}>{text}</div>
/** A failure in plain Italian (portal.js never passes codes or platform names) and a way to try again. */
const Failed = ({ error, retry }) => (
  <div className="callout danger small row between wrap" role="alert" style={{ gap: 8 }}>
    <span>{error || 'Non sono riuscito a caricare i dati.'}</span>
    {retry && <button type="button" className="btn sm" onClick={retry}>Riprova</button>}
  </div>
)

/** "+12% rispetto al periodo precedente" */
function Delta({ cur, prev }) {
  if (cur == null || prev == null) return null
  if (!prev) return <span className="portal-delta">{cur ? 'nessun dato nel periodo precedente' : 'come nel periodo precedente'}</span>
  const d = Math.round(((cur - prev) / prev) * 100)
  const sign = d > 0 ? '▲' : d < 0 ? '▼' : '='
  return <span className="portal-delta" title={`Periodo precedente: ${nf(prev)}`}><span aria-hidden="true">{sign}</span> {d > 0 ? '+' : ''}{d}% rispetto al periodo precedente</span>
}

/** "12 domande dei visitatori, tutte con risposta." — the sentence a public body can take to its superiors. */
function summary(s) {
  const q = s.questions || 0
  if (!q) return s.conversations ? `${nf(s.conversations)} ${s.conversations === 1 ? 'conversazione' : 'conversazioni'} nel periodo, senza domande sul servizio.` : 'Nessuna conversazione nel periodo.'
  const rate = s.answered_rate
  const answered = rate == null ? '' : rate >= 100 ? (q === 1 ? ', con risposta' : ', tutte con risposta') : rate <= 0 ? ', nessuna con risposta trovata nei contenuti' : `, il ${rate}% con risposta`
  return `${nf(q)} ${q === 1 ? 'domanda' : 'domande'} dei visitatori in ${nf(s.conversations)} ${s.conversations === 1 ? 'conversazione' : 'conversazioni'}${answered}.`
}

function Overview({ call, range, slug, onReports }) {
  const { data, error, retry } = useData(call, 'dashboard', range, [range.from, range.to])
  const series = useMemo(() => {
    const t = data?.stats?.timeline
    if (!t) return null
    return t.buckets.map((b) => {
      const d = new Date(`${b.key.length === 7 ? `${b.key}-01` : b.key}T12:00:00`)
      const label = t.unit === 'day' ? d.toLocaleDateString('it-IT', { weekday: 'short', day: 'numeric', month: 'long' })
        : t.unit === 'week' ? `Settimana dal ${d.toLocaleDateString('it-IT', { day: 'numeric', month: 'long' })}`
          : d.toLocaleDateString('it-IT', { month: 'long', year: 'numeric' })
      const short = t.unit === 'month' ? d.toLocaleDateString('it-IT', { month: 'short' }) : d.toLocaleDateString('it-IT', { day: 'numeric', month: 'short' })
      return { key: b.key, value: b.count, label, short }
    })
  }, [data])
  if (error) return <Failed error={error} retry={retry} />
  if (!data) return <Loading />
  const s = data.stats, pv = data.previous
  const channels = Object.entries(s.by_channel || {}).sort((a, b) => b[1] - a[1])
  const maxCh = Math.max(1, ...channels.map(([, n]) => n))
  const unit = s.timeline?.unit
  // nothing to compare with: one line instead of "nessun dato nel periodo precedente" under every tile
  const compare = [pv.conversations, pv.questions, pv.users].some((x) => Number(x) > 0)
  return (
    <div className="col" style={{ gap: 16 }}>
      <NewReport call={call} slug={slug} onReports={onReports} />
      <p className="portal-summary">{summary(s)}</p>
      <div className="grid4 portal-stats">
        <StatTile k="Conversazioni" v={s.conversations} prev={compare ? pv.conversations : null} />
        <StatTile k="Domande dei visitatori" v={s.questions} prev={compare ? pv.questions : null} />
        <div className="stat">
          <div className="k">Con risposta</div>
          <div className="v num">{s.answered_rate == null ? '–' : `${s.answered_rate}%`}</div>
          <div className="s">l’assistente ha trovato le informazioni nei contenuti</div>
        </div>
        <StatTile k="Visitatori" v={s.users} prev={compare ? pv.users : null} hint="persone diverse" />
      </div>
      <div className="small muted" style={{ marginTop: -6 }}>
        {compare ? <>Confronto con {day(data.previous_period.from)} – {day(data.previous_period.to)}.</> : 'Nessun dato nel periodo precedente: il confronto comparirà dal prossimo periodo.'}
      </div>
      <section className="card" aria-labelledby="pt-trend">
        <div className="row between wrap" style={{ marginBottom: 14, alignItems: 'baseline' }}>
          <h2 className="card-title" id="pt-trend" style={{ margin: 0 }}>Andamento delle conversazioni</h2>
          <span className="small muted">{unit === 'day' ? 'per giorno' : unit === 'week' ? 'per settimana' : 'per mese'}</span>
        </div>
        {!series || series.every((d) => !d.value)
          ? <EmptyState icon="chart" title="Nessuna conversazione nel periodo">Quando i visitatori scrivono all’assistente, qui vedi l’andamento.</EmptyState>
          : <BarChart data={series} ariaLabel={`${s.conversations} conversazioni nel periodo`} />}
      </section>
      <section className="card" aria-labelledby="pt-channels">
        <h2 className="card-title" id="pt-channels">Canali</h2>
        {!channels.length ? <div className="small muted">Nessuna conversazione nel periodo.</div> : (
          <ul className="portal-bars">
            {channels.map(([ch, n]) => (
              <li key={ch}>
                <div className="row between"><span className="small">{CHANNEL[ch] || ch}</span><span className="small secondary num">{nf(n)} · {Math.round((100 * n) / Math.max(1, s.conversations))}%</span></div>
                <div className="portal-bar"><div style={{ width: `${(n / maxCh) * 100}%` }} /></div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

/** A report published since the client last saw one announced: said on the Panoramica, with the way to it. */
function NewReport({ call, slug, onReports }) {
  const [latest, setLatest] = useState(null)
  const [seen, setSeen] = useState(() => readSeen(slug))
  useEffect(() => {
    let off = false
    call('reports').then((d) => { if (!off) setLatest(d?.reports?.[0] || null) }).catch(() => {})
    return () => { off = true }
  }, [])
  if (!latest?.published_at || latest.published_at <= seen) return null
  const done = () => { writeSeen(slug, latest.published_at); setSeen(latest.published_at) }
  return (
    <div className="portal-newreport" role="status">
      <div style={{ minWidth: 0 }}>
        <b>Nuovo report: {latest.label || `${day(latest.period_start)} – ${day(latest.period_end)}`}</b>
        <div className="small secondary">Pubblicato il {day(latest.published_at)}{latest.stats?.answered_rate != null ? ` · ${latest.stats.answered_rate}% domande con risposta` : ''}</div>
      </div>
      <div className="row wrap" style={{ gap: 8 }}>
        <button type="button" className="btn sm primary" onClick={() => { done(); onReports() }}>Apri i report</button>
        <button type="button" className="btn sm ghost" onClick={done}>Già visto</button>
      </div>
    </div>
  )
}

function StatTile({ k, v, prev, hint }) {
  return (
    <div className="stat">
      <div className="k">{k}</div>
      <div className="v num">{nf(v)}</div>
      <div className="s">{hint}{hint && v != null && prev != null ? ' · ' : ''}<Delta cur={v} prev={prev} /></div>
    </div>
  )
}

const CONV_FILTERS = [
  ['all', 'Tutte'],
  ['up', 'Con pollice su'],
  ['down', 'Con pollice giù'],
  ['unanswered', 'Senza risposta'],
  ['suggested', 'Con suggerimento inviato'],
]

/**
 * Every conversation of the period, newest first, 30 at a time ("Mostra altre"). Quick filters with their counts,
 * search in the text as the privacy shows it; with "nascoste" only date, channel, messages and thumbs, nothing opens.
 */
function Conversations({ call, range, privacy, onOpen, reload }) {
  const texts = privacy !== 'none'
  const [filter, setFilter] = useState('all')
  const [typed, setTyped] = useState('')
  const [q, setQ] = useState('')
  const [state, setState] = useState({ items: null, error: null, more: false })
  const [meta, setMeta] = useState(null) // { total, next_offset, counts, search_capped }
  const [tries, setTries] = useState(0)
  const live = useRef(0)

  // the search starts when typing stops (or at once with Invio)
  useEffect(() => { const t = setTimeout(() => setQ(typed.trim()), 400); return () => clearTimeout(t) }, [typed])

  const fetchPage = async (offset) => {
    const id = ++live.current
    if (!offset) { setState({ items: null, error: null, more: false }) } else setState((x) => ({ ...x, more: true, error: null }))
    try {
      const r = await call('conversations', { ...range, filter, q: q.length >= 2 ? q : '', offset })
      if (id !== live.current) return
      setMeta(r)
      setState((x) => ({ items: offset ? [...(x.items || []), ...r.items] : r.items, error: null, more: false }))
    } catch (e) {
      if (id !== live.current) return
      setState((x) => ({ ...x, error: e.message, more: false }))
    }
  }
  useEffect(() => { fetchPage(0) }, [range.from, range.to, filter, q, reload, tries])

  const counts = meta?.counts
  const searching = q.length >= 2
  return (
    <div className="col" style={{ gap: 12 }}>
      <div className="portal-conv-tools">
        <div className="portal-chips portal-filters" role="radiogroup" aria-label="Quali conversazioni">
          {CONV_FILTERS.map(([id, label]) => (
            <button key={id} type="button" role="radio" aria-checked={filter === id} className={`chip ${filter === id ? 'on' : ''}`} onClick={() => setFilter(id)}>
              {label}{counts ? <span className="num"> {nf(counts[id])}</span> : null}
            </button>
          ))}
        </div>
        {texts && (
          <form role="search" className="portal-search" onSubmit={(e) => { e.preventDefault(); setQ(typed.trim()) }}>
            <label className="sr-only" htmlFor="pt-conv-q">Cerca nelle conversazioni</label>
            <input id="pt-conv-q" className="input" type="search" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Cerca una parola nelle conversazioni" maxLength={80} />
          </form>
        )}
      </div>
      <div className="small muted" aria-live="polite">
        {state.items && meta && (searching
          ? `${nf(meta.total)} ${meta.total === 1 ? 'conversazione contiene' : 'conversazioni contengono'} “${q}”${meta.search_capped ? ' (cercato nelle prime 400 trovate: restringi il periodo per cercare in tutte)' : ''}.`
          : `${nf(meta.total)} ${meta.total === 1 ? 'conversazione' : 'conversazioni'} nel periodo, dalla più recente.`)}
        {!texts && ' I testi non sono visibili in questo portale.'}
        {privacy === 'anonymized' && searching && ' La ricerca guarda il testo come lo vedi, con i dati personali nascosti.'}
      </div>
      {state.error && !state.items && <Failed error={state.error} retry={() => setTries((n) => n + 1)} />}
      {!state.items && !state.error && <Loading />}
      {state.items && !state.items.length && (
        <div className="card"><EmptyState icon="chat" title={searching ? 'Nessuna conversazione con questa parola' : 'Nessuna conversazione'}>
          {searching ? 'Prova con un’altra parola o un periodo più lungo.' : filter === 'all' ? 'Nel periodo scelto nessun visitatore ha scritto all’assistente.' : 'Nessuna conversazione di questo tipo nel periodo scelto.'}
        </EmptyState></div>
      )}
      {state.items?.length > 0 && (
        <ul className="portal-convs">
          {state.items.map((c, i) => {
            const body = (
              <>
                <span className="portal-conv-top">
                  <span className="num">{dayTime(c.created_at)}</span>
                  {c.channel && <span>{CHANNEL[c.channel] || c.channel}</span>}
                </span>
                {texts && <span className="portal-conv-preview">{c.preview || <span className="muted">Nessuna domanda scritta</span>}</span>}
                <span className="portal-conv-meta">
                  <span className="num">{c.messages} {c.messages === 1 ? 'messaggio' : 'messaggi'}</span>
                  {c.up > 0 && <span className="portal-conv-thumb"><Thumb small /> <span className="num">{c.up}</span><span className="sr-only"> {c.up === 1 ? 'risposta votata utile' : 'risposte votate utili'}</span></span>}
                  {c.down > 0 && <span className="portal-conv-thumb down"><Thumb small down /> <span className="num">{c.down}</span><span className="sr-only"> {c.down === 1 ? 'risposta votata non utile' : 'risposte votate non utili'}</span></span>}
                  {c.unanswered && <span className="badge yellow">senza risposta</span>}
                  {c.suggested && <span className="badge">suggerimento inviato</span>}
                </span>
              </>
            )
            return (
              <li key={`${c.id || 'x'}-${c.created_at}-${i}`}>
                {c.id
                  ? <button type="button" className="portal-conv" onClick={() => onOpen(c.id)}><span className="sr-only">Apri la conversazione: </span>{body}</button>
                  : <div className="portal-conv static">{body}</div>}
              </li>
            )
          })}
        </ul>
      )}
      {state.error && state.items && <Failed error={state.error} retry={() => fetchPage(state.items.length)} />}
      {meta?.next_offset != null && state.items && (
        <button type="button" className="btn portal-more" disabled={state.more} onClick={() => fetchPage(meta.next_offset)}>
          {state.more ? 'Carico…' : `Mostra altre (${nf(meta.total - state.items.length)} ancora)`}
        </button>
      )}
    </div>
  )
}

function Questions({ call, range }) {
  const { data, error, retry } = useData(call, 'faq', range, [range.from, range.to])
  if (error) return <Failed error={error} retry={retry} />
  if (!data) return <Loading text="Raggruppamento delle domande…" />
  const groups = data.groups || []
  const cats = data.categories || []
  const totCat = cats.reduce((a, c) => a + c.count, 0)
  const maxCat = Math.max(1, ...cats.map((c) => c.count))
  const order = []
  for (const g of groups) { const c = g.category || ''; if (!order.includes(c)) order.push(c) }
  const max = Math.max(1, ...groups.map((g) => g.count))
  if (!groups.length) return <div className="card"><EmptyState icon="chat" title="Ancora nessuna domanda nel periodo">Le domande ricorrenti dei visitatori compariranno qui.</EmptyState></div>
  return (
    <div className="grid2 portal-two">
      <div className="card">
        <div className="card-title">Argomenti principali</div>
        <p className="card-sub">Di cosa chiedono i visitatori, per numero di domande.</p>
        {!cats.length ? <div className="small muted">Argomenti non ancora disponibili per questo periodo.</div> : (
          <ul className="portal-bars">
            {cats.map((c) => (
              <li key={c.name}>
                <div className="row between"><span className="small" style={{ fontWeight: 500 }}>{c.name}</span><span className="small secondary num">{nf(c.count)}{data.low ? '' : ` · ${Math.round((100 * c.count) / Math.max(1, totCat))}%`}</span></div>
                <div className="portal-bar"><div style={{ width: `${(c.count / maxCat) * 100}%` }} /></div>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="card">
        <div className="card-title">Domande più frequenti</div>
        <p className="card-sub">Raggruppate per significato, anche se scritte con parole diverse. Saluti e domande fuori tema non sono in elenco.</p>
        {data.low && <div className="callout small" role="note" style={{ marginBottom: 10 }}>Dati ancora pochi nel periodo: l’elenco è indicativo.</div>}
        {order.map((c) => (
          <div key={c} style={{ marginBottom: 10 }}>
            {c && <div className="small" style={{ fontWeight: 600, color: 'var(--heading)', margin: '8px 0 4px' }}>{c}</div>}
            <ol className="portal-bars" style={{ listStyle: 'none' }}>
              {groups.filter((g) => (g.category || '') === c).map((g) => (
                <li key={g.id}>
                  <div className="row between" style={{ gap: 12, alignItems: 'baseline' }}>
                    <span className="small" style={{ fontWeight: 500, minWidth: 0 }}>{g.title}</span>
                    <span className="small secondary num" style={{ flex: 'none' }}>{g.count}{data.low ? '' : ` · ${String(g.pct).replace('.', ',')}%`}{g.trend === 'up' ? ' ▲' : g.trend === 'down' ? ' ▼' : ''}</span>
                  </div>
                  <div className="portal-bar"><div style={{ width: `${(g.count / max) * 100}%` }} /></div>
                  {(g.flags?.unanswered || g.examples?.[0]) && (
                    <div className="row wrap" style={{ gap: 6, marginTop: 4 }}>
                      {g.flags?.unanswered && <span className="badge yellow">spesso senza risposta</span>}
                      {g.examples?.[0] && <span className="small muted" style={{ fontStyle: 'italic', overflowWrap: 'anywhere' }}>“{g.examples[0]}”</span>}
                    </div>
                  )}
                </li>
              ))}
            </ol>
          </div>
        ))}
      </div>
    </div>
  )
}

function Satisfaction({ call, range, privacy, onOpen, onSuggest }) {
  const { data, error, retry } = useData(call, 'dashboard', range, [range.from, range.to])
  const [kind, setKind] = useState(null)
  useEffect(() => { setKind(null) }, [range.from, range.to])
  if (error) return <Failed error={error} retry={retry} />
  if (!data) return <Loading />
  const s = data.stats
  const rated = s.thumbs_up + s.thumbs_down
  return (
    <div className="col" style={{ gap: 16 }}>
      <div className="portal-thumbs">
        <button type="button" className={`portal-thumb ${kind === 'up' ? 'on' : ''}`} aria-pressed={kind === 'up'} onClick={() => setKind(kind === 'up' ? null : 'up')}>
          <span className="portal-thumb-ico" aria-hidden="true"><Thumb /></span>
          <span><span className="portal-thumb-n num">{nf(s.thumbs_up)}</span><span className="small secondary">risposte utili</span></span>
          <span className="small muted"><Delta cur={s.thumbs_up} prev={data.previous.thumbs_up} /></span>
        </button>
        <button type="button" className={`portal-thumb ${kind === 'down' ? 'on' : ''}`} aria-pressed={kind === 'down'} onClick={() => setKind(kind === 'down' ? null : 'down')}>
          <span className="portal-thumb-ico" aria-hidden="true"><Thumb down /></span>
          <span><span className="portal-thumb-n num">{nf(s.thumbs_down)}</span><span className="small secondary">risposte non utili</span></span>
          <span className="small muted"><Delta cur={s.thumbs_down} prev={data.previous.thumbs_down} /></span>
        </button>
      </div>
      <div className="small muted">
        {rated ? <>Il {Math.round((100 * s.thumbs_up) / rated)}% dei voti è positivo. </> : 'Nessun voto nel periodo. '}
        I voti sono dati dai visitatori, facoltativamente, con i pollici sotto le risposte.{rated ? ' Premi su un riquadro per vedere le risposte votate.' : ''}
      </div>
      {kind && <AnswerList call={call} range={range} kind={kind} privacy={privacy} onOpen={onOpen} onSuggest={onSuggest} />}
    </div>
  )
}

/** Line thumb in the current colour (the emoji drew in the platform's yellow, outside the client's colours). */
function Thumb({ down, small }) {
  return (
    <svg width={small ? 15 : 26} height={small ? 15 : 26} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={down ? { transform: 'rotate(180deg)' } : undefined}>
      <path d="M7 10v11H4a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1h3Z" /><path d="M7 10l4-7a2.5 2.5 0 0 1 2.5 2.5V9h5.2a2 2 0 0 1 2 2.3l-1.3 8A2 2 0 0 1 17.4 21H7" />
    </svg>
  )
}

function Improve({ call, range, privacy, onOpen, onSuggest }) {
  const [kind, setKind] = useState('unanswered')
  return (
    <div className="col" style={{ gap: 12 }}>
      <div className="portal-chips" role="tablist" aria-label="Elenco">
        <button type="button" role="tab" aria-selected={kind === 'unanswered'} className={`chip ${kind === 'unanswered' ? 'on' : ''}`} onClick={() => setKind('unanswered')}>Domande senza risposta</button>
        <button type="button" role="tab" aria-selected={kind === 'weak'} className={`chip ${kind === 'weak' ? 'on' : ''}`} onClick={() => setKind('weak')}>Risposte deboli</button>
      </div>
      <div className="small muted">
        {kind === 'unanswered'
          ? 'Domande per cui l’assistente non ha trovato informazioni nei contenuti: indicano cosa manca sul sito o nei documenti.'
          : 'Risposte date con informazioni solo in parte pertinenti: possono essere incomplete o imprecise.'}
        {' '}Saluti, ringraziamenti e domande fuori tema non sono in elenco. Su ogni risposta puoi suggerire cosa andrebbe detto o corretto.
      </div>
      <AnswerList call={call} range={range} kind={kind} privacy={privacy} onOpen={onOpen} onSuggest={onSuggest} />
    </div>
  )
}

function AnswerList({ call, range, kind, privacy, onOpen, onSuggest }) {
  const { data, error, retry } = useData(call, 'answers', { ...range, kind }, [range.from, range.to, kind])
  if (error) return <Failed error={error} retry={retry} />
  if (!data) return <Loading />
  if (!data.items.length) {
    const t = { up: 'Nessuna risposta votata come utile', down: 'Nessuna risposta votata come non utile', unanswered: 'Nessuna domanda senza risposta', weak: 'Nessuna risposta debole' }[kind]
    return <div className="card"><EmptyState icon="chat" title={t}>Nel periodo scelto.</EmptyState></div>
  }
  return (
    <div className="col" style={{ gap: 10 }}>
      {data.total > data.items.length && <div className="small muted">Le {data.items.length} più recenti su {nf(data.total)}.</div>}
      {data.items.map((it) => (
        <article key={`${it.message_id}-${it.created_at}`} className="card tight portal-qa">
          <div className="small muted">{dayTime(it.created_at)}{it.channel ? ` · ${CHANNEL[it.channel] || it.channel}` : ''}</div>
          {it.question && <div className="portal-q"><span className="sr-only">Domanda: </span>{it.question}</div>}
          {it.answer && <div className="portal-a" dangerouslySetInnerHTML={{ __html: renderMessageHtml(it.answer) }} />}
          <div className="row wrap" style={{ gap: 8, marginTop: 8 }}>
            {it.message_id && <button type="button" className="btn sm" onClick={() => onSuggest({ message_id: it.message_id, question: it.question, answer: it.answer })}>Suggerisci una miglioria</button>}
            {privacy !== 'none' && it.conversation_id && <button type="button" className="btn sm ghost" onClick={() => onOpen(it.conversation_id)}>Apri la conversazione</button>}
          </div>
        </article>
      ))}
    </div>
  )
}

/** Open overlays, newest last: Esc closes only the one on top (the suggestion over its conversation). */
const overlays = []
/** Overlay drawn inside .portal (the client's colour applies). */
function Overlay({ title, onClose, children, wide }) {
  const box = useRef(null)
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    const opener = document.activeElement
    const me = {}
    overlays.push(me)
    // Esc closes the top window only, never the WiSiAgent preview around the portal (capture phase, stopped here)
    const k = (e) => {
      if (e.key !== 'Escape') return
      e.stopPropagation(); e.preventDefault()
      if (overlays[overlays.length - 1] === me) close.current()
    }
    window.addEventListener('keydown', k, true)
    if (!box.current?.contains(document.activeElement)) box.current?.focus()
    return () => {
      window.removeEventListener('keydown', k, true)
      overlays.splice(overlays.indexOf(me), 1)
      if (opener && document.contains(opener)) opener.focus?.()
    }
  }, [])
  return (
    <div className="portal-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div ref={box} tabIndex={-1} className={`portal-dialog ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="row between" style={{ marginBottom: 12 }}>
          <h2 style={{ fontSize: 'var(--fs-h3)' }}>{title}</h2>
          <button type="button" className="btn sm ghost" onClick={onClose} aria-label="Chiudi">✕</button>
        </div>
        {children}
      </div>
    </div>
  )
}

function Conversation({ call, id, onClose, onSuggest }) {
  const { data, error, retry } = useData(call, 'conversation', { id }, [id])
  return (
    <Overlay title="Conversazione" onClose={onClose} wide>
      {error && <Failed error={error} retry={retry} />}
      {!data && !error && <Loading />}
      {data && (
        <>
          <div className="small muted" style={{ marginBottom: 10 }}>{dayTime(data.conversation.created_at)} · {CHANNEL[data.conversation.channel] || data.conversation.channel}</div>
          <div className="chat portal-chat">
            {data.messages.map((m, i) => (
              <div key={m.id} className={`msg ${m.role}`}>
                <div dangerouslySetInnerHTML={{ __html: renderMessageHtml(m.content) }} />
                <div className="meta">
                  {m.role === 'human' ? 'Operatore, ' : ''}{m.input_type === 'voice' ? 'Vocale trascritto, ' : ''}{new Date(m.created_at).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}
                  {m.feedback === 1 ? ', votata utile' : m.feedback === -1 ? ', votata non utile' : ''}
                </div>
                {m.role === 'assistant' && (
                  <button type="button" className="btn sm ghost portal-suggest" onClick={() => onSuggest({ message_id: m.id, question: [...data.messages.slice(0, i)].reverse().find((x) => x.role === 'user')?.content || '', answer: m.content })}>
                    Suggerisci una miglioria
                  </button>
                )}
              </div>
            ))}
          </div>
        </>
      )}
    </Overlay>
  )
}

function SuggestBox({ item, preview, call, onClose, onSent }) {
  // the draft is kept for this answer until it is sent: closing the window by mistake loses nothing
  const [text, setTextRaw] = useState(() => readDraft(item.message_id))
  const setText = (v) => { setTextRaw(v); writeDraft(item.message_id, v.trim() ? v : '') }
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const send = async (e) => {
    e.preventDefault()
    setBusy(true); setError(null)
    try { await call('suggest', { message_id: item.message_id, text }); writeDraft(item.message_id, ''); onSent() } catch (x) { setError(x.message) }
    setBusy(false)
  }
  return (
    <Overlay title="Suggerisci una miglioria" onClose={onClose}>
      <form onSubmit={send}>
        {item.question && <div className="portal-q small" style={{ marginTop: 0 }}>{item.question}</div>}
        {item.answer && <div className="portal-a small portal-a-clip" dangerouslySetInnerHTML={{ __html: renderMessageHtml(item.answer) }} />}
        <div className="field" style={{ marginTop: 12 }}>
          <label className="label" htmlFor="portal-sug">Cosa andrebbe detto o corretto?</label>
          <textarea id="portal-sug" className="textarea" rows={5} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} placeholder="Ad esempio: l’orario corretto è 8:30–12:30; aggiungere il link al modulo di iscrizione." autoFocus />
          <div className="hint">Il suggerimento arriva al team che gestisce l’assistente. Puoi seguirne lo stato in “I tuoi suggerimenti”. Se chiudi la finestra, il testo resta qui finché non lo invii.</div>
        </div>
        {preview && <div className="callout small" role="note">Anteprima: qui l’invio è disattivato.</div>}
        {error && <div className="callout danger small" role="alert">{error}</div>}
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
          <button type="button" className="btn ghost" onClick={onClose}>{text.trim() ? 'Chiudi (il testo resta)' : 'Annulla'}</button>
          <button type="submit" className="btn primary" disabled={busy || preview || text.trim().length < 3}>{busy ? 'Invio…' : 'Invia suggerimento'}</button>
        </div>
      </form>
    </Overlay>
  )
}

function Suggestions({ call, reload }) {
  const { data, error, retry } = useData(call, 'suggestions', {}, [reload])
  if (error) return <Failed error={error} retry={retry} />
  if (!data) return <Loading />
  if (!data.suggestions.length) return <div className="card"><EmptyState icon="chat" title="Nessun suggerimento ancora">Su ogni risposta (in Conversazioni, Soddisfazione e Da migliorare) puoi premere “Suggerisci una miglioria” e scrivere cosa andrebbe detto o corretto.</EmptyState></div>
  return (
    <div className="col" style={{ gap: 10 }}>
      {data.suggestions.map((s) => {
        const [cls, label] = STATUS[s.status] || STATUS.new
        return (
          <article key={s.id} className="card tight portal-qa">
            <div className="row between wrap" style={{ gap: 8 }}>
              <span className="small muted">Inviato il {dayTime(s.created_at)}</span>
              <span className={`badge ${cls}`}>{label}{s.status === 'resolved' && s.resolved_at ? ` il ${day(s.resolved_at)}` : ''}</span>
            </div>
            <div className="portal-sugtext">{s.suggestion}</div>
            {(s.question || s.answer) && (
              <details className="small" style={{ marginTop: 6 }}>
                <summary style={{ cursor: 'pointer' }} className="secondary">Domanda e risposta</summary>
                {s.question && <div className="portal-q">{s.question}</div>}
                {s.answer && <div className="portal-a" dangerouslySetInnerHTML={{ __html: renderMessageHtml(s.answer) }} />}
              </details>
            )}
          </article>
        )
      })}
    </div>
  )
}

function Reports({ call, apiFile, setToast, slug }) {
  const { data, error, retry } = useData(call, 'reports', {}, [])
  const [busy, setBusy] = useState(null)
  // opening the list counts as having seen the latest report: the Panoramica stops announcing it
  useEffect(() => { const t = data?.reports?.[0]?.published_at; if (t && t > readSeen(slug)) writeSeen(slug, t) }, [data])
  if (error) return <Failed error={error} retry={retry} />
  if (!data) return <Loading />
  if (!data.reports.length) return <div className="card"><EmptyState icon="chart" title="Nessun report pubblicato">I report periodici compariranno qui quando saranno pubblicati.</EmptyState></div>
  const download = async (r) => {
    setBusy(r.id)
    try { const { blob, filename } = await apiFile('report_pdf', { report_id: r.id }); saveBlob(blob, filename) } catch (e) { setToast(`PDF non scaricato: ${e.message}`) }
    setBusy(null)
  }
  return (
    <div className="col" style={{ gap: 10 }}>
      {data.reports.map((r) => (
        <article key={r.id} className="card tight row between wrap" style={{ gap: 12 }}>
          <div style={{ minWidth: 0 }}>
            <b style={{ color: 'var(--heading)' }}>{r.label || `${day(r.period_start)} – ${day(r.period_end)}`}</b>
            <div className="small muted">
              Pubblicato il {day(r.published_at)}
              {r.stats?.conversations != null && ` · ${nf(r.stats.conversations)} conversazioni`}
              {r.stats?.answered_rate != null && ` · ${r.stats.answered_rate}% domande con risposta`}
            </div>
          </div>
          <button type="button" className="btn sm primary" disabled={busy === r.id} onClick={() => download(r)}>{busy === r.id ? 'Preparazione…' : 'Scarica PDF'}</button>
        </article>
      ))}
    </div>
  )
}
