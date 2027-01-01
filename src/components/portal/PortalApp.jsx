import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import BarChart from '../BarChart'
import { EmptyState } from '../ui'
import { renderMessageHtml, todayIso, daysAgo } from '../../lib/utils'
import { portalColorCss, PortalAuthError, setPortalLang } from '../../lib/portal'
import { tp, tpn, portalFormat, portalLang } from '../../../supabase/functions/_shared/portal-texts.ts'

/**
 * The client portal (white label, read only). Used by the public page /p/<slug> (portal session) and by the WiSiAgent
 * preview ("come lo vede il cliente"). Every figure comes from the portal function: this component never reads the
 * database. Its overlays are drawn inside the .portal box, so the client's colour applies everywhere.
 *
 * props: api(mode, body) → JSON; apiFile(mode, body) → { blob, filename }; preview; onLogout; onAuthError; lang (the
 * portal's language while `me` loads: the login page knows it)
 *
 * Language: the portal speaks the assistant's (me.portal.lang, decided by the portal function: the assistant's fixed
 * language, or the owner's when it is "auto"). Every text is in supabase/functions/_shared/portal-texts.ts; dates and
 * numbers follow the same language (useL()).
 */
/** The portal's language and its helpers: t(key, vars), tn(key, n, vars) for singular / plural, f = formatting. */
const makeL = (lang) => ({ lang, t: (k, v) => tp(lang, k, v), tn: (k, n, v) => tpn(lang, k, n, v), f: portalFormat(lang) })
const LangCtx = createContext(makeL('it'))
const useL = () => useContext(LangCtx)
const isoLocal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

const PERIODS = [
  { id: '30', label: 'p_30', range: () => [daysAgo(29), todayIso()] },
  { id: 'month', label: 'p_month', range: () => [`${todayIso().slice(0, 8)}01`, todayIso()] },
  { id: 'prev', label: 'p_prev', range: () => { const d = new Date(); return [isoLocal(new Date(d.getFullYear(), d.getMonth() - 1, 1)), isoLocal(new Date(d.getFullYear(), d.getMonth(), 0))] } },
  { id: 'custom', label: 'p_custom' },
]
// Conversazioni second (the heart of the portal), then Report: what the client takes to its superiors
const TABS = ['overview', 'conversations', 'reports', 'questions', 'satisfaction', 'improve', 'suggestions']
/** The latest report the client has already seen announced, per portal (this browser only). */
const SEEN = (slug) => `sardesk-portal-report-seen:${slug || 'preview'}`
const readSeen = (slug) => { try { return localStorage.getItem(SEEN(slug)) || '' } catch { return '' } }
const writeSeen = (slug, v) => { try { localStorage.setItem(SEEN(slug), v) } catch { /* this visit only */ } }
/** Suggestion drafts survive closing the window by mistake (this browser tab only). */
const DRAFT = (id) => `sardesk-portal-draft:${id}`
const readDraft = (id) => { try { return sessionStorage.getItem(DRAFT(id)) || '' } catch { return '' } }
const writeDraft = (id, v) => { try { if (v) sessionStorage.setItem(DRAFT(id), v); else sessionStorage.removeItem(DRAFT(id)) } catch { /* nothing */ } }
const STATUS = { new: ['muted', 'st_new'], in_progress: ['yellow', 'st_in_progress'], resolved: ['green', 'st_resolved'] }

function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url; a.download = filename
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

export default function PortalApp({ api, apiFile, preview = false, onLogout, onAuthError, settingsKey = '', lang: initialLang }) {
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

  const lang = portalLang(me?.portal?.lang || initialLang)
  const L = useMemo(() => makeL(lang), [lang])
  useEffect(() => { setPortalLang(lang) }, [lang])
  const { t, f } = L

  const range = useMemo(() => {
    if (pid !== 'custom') { const [from, to] = PERIODS.find((p) => p.id === pid).range(); return { from, to } }
    return custom.from && custom.to && custom.from <= custom.to ? custom : null
  }, [pid, custom.from, custom.to])

  if (error && !me) return <LangCtx.Provider value={L}><div className="portal" lang={lang}><Failed error={error} retry={() => setMeTry((n) => n + 1)} /></div></LangCtx.Provider>
  if (!me) return <div className="portal" lang={lang}><div className="empty" style={{ padding: 60 }}><span className="spinner" aria-label={t('loading')} /></div></div>
  const p = me.portal
  const privacy = p.privacy
  const css = portalColorCss(p.color, '.portal')
  const showPeriod = ['overview', 'conversations', 'questions', 'satisfaction', 'improve'].includes(tab)
  const ask = (item) => setSuggestFor(item)

  return (
    <LangCtx.Provider value={L}>
    <div className="portal" lang={lang}>
      {css && <style>{css}</style>}
      <header className="portal-head">
        <div className="portal-id">
          {p.logo_url && <img className="portal-logo" src={p.logo_url} alt="" />}
          <div style={{ minWidth: 0 }}>
            <h1 className="portal-name">{p.name}</h1>
            {me.knowledge?.last_update && <div className="small muted">{t('updated', { date: f.day(me.knowledge.last_update) })}</div>}
          </div>
        </div>
        {onLogout && <button type="button" className="btn sm ghost" onClick={onLogout}>{t('logout')}</button>}
      </header>
      {p.welcome && <div className="portal-welcome" dangerouslySetInnerHTML={{ __html: renderMessageHtml(p.welcome) }} />}

      <nav className="portal-tabs" aria-label={t('sections_aria')}>
        {TABS.map((id) => (
          <button key={id} type="button" className={tab === id ? 'active' : ''} aria-current={tab === id ? 'page' : undefined} onClick={() => setTab(id)}>{t(`tab_${id}`)}</button>
        ))}
      </nav>
      {/* phone: every section in one visible control, none hidden off-screen */}
      <label className="portal-tabs-select">
        <span className="label">{t('section')}</span>
        <select className="select" value={tab} onChange={(e) => setTab(e.target.value)}>
          {TABS.map((id) => <option key={id} value={id}>{t(`tab_${id}`)}</option>)}
        </select>
      </label>

      {showPeriod && (
        <div className="portal-period" role="group" aria-label={t('period_aria')}>
          <div className="portal-chips">
            {PERIODS.map((x) => (
              <button key={x.id} type="button" className={`chip ${pid === x.id ? 'on' : ''}`} aria-pressed={pid === x.id} onClick={() => setPid(x.id)}>{t(x.label)}</button>
            ))}
          </div>
          {pid === 'custom' && (
            <div className="row wrap" style={{ gap: 8 }}>
              <label className="small">{t('date_from')} <input type="date" className="input" value={custom.from} max={custom.to || undefined} onChange={(e) => setCustom({ ...custom, from: e.target.value })} /></label>
              <label className="small">{t('date_to')} <input type="date" className="input" value={custom.to} min={custom.from || undefined} max={todayIso()} onChange={(e) => setCustom({ ...custom, to: e.target.value })} /></label>
            </div>
          )}
          {range && <div className="small muted">{f.day(range.from)} – {f.day(range.to)}</div>}
        </div>
      )}

      {showPeriod && !range && <div className="callout small" role="note">{t('period_pick')}</div>}
      {tab === 'overview' && range && <Overview call={call} range={range} slug={p.slug} onReports={() => setTab('reports')} />}
      {tab === 'conversations' && range && <Conversations call={call} range={range} privacy={privacy} onOpen={setOpenConv} reload={sugReload} />}
      {tab === 'questions' && range && <Questions call={call} range={range} />}
      {tab === 'satisfaction' && range && <Satisfaction call={call} range={range} privacy={privacy} onOpen={setOpenConv} onSuggest={ask} />}
      {tab === 'improve' && range && <Improve call={call} range={range} privacy={privacy} onOpen={setOpenConv} onSuggest={ask} />}
      {tab === 'suggestions' && <Suggestions call={call} reload={sugReload} />}
      {tab === 'reports' && <Reports call={call} apiFile={apiFile} setToast={setToast} slug={p.slug} />}

      {!p.hide_brand && <footer className="portal-foot small muted">{t('made_with')}</footer>}

      {openConv && <Conversation call={call} id={openConv} onClose={() => setOpenConv(null)} onSuggest={ask} />}
      {suggestFor && (
        <SuggestBox item={suggestFor} preview={preview} call={call} onClose={() => setSuggestFor(null)}
          onSent={() => { setSuggestFor(null); setToast(t('toast_sent')); setSugReload((n) => n + 1) }} />
      )}
      {toast && <div className="toast" role="status" aria-live="polite">{toast}</div>}
    </div>
    </LangCtx.Provider>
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
const Loading = ({ text }) => { const { t } = useL(); return <div className="empty" style={{ padding: 32 }}>{text || t('loading')}</div> }
/** A failure in plain words (portal.js never passes codes or platform names) and a way to try again. */
const Failed = ({ error, retry }) => {
  const { t } = useL()
  return (
    <div className="callout danger small row between wrap" role="alert" style={{ gap: 8 }}>
      <span>{error || t('load_failed')}</span>
      {retry && <button type="button" className="btn sm" onClick={retry}>{t('retry')}</button>}
    </div>
  )
}

/** "+12% rispetto al periodo precedente" */
function Delta({ cur, prev }) {
  const { t, f } = useL()
  if (cur == null || prev == null) return null
  if (!prev) return <span className="portal-delta">{cur ? t('d_none') : t('d_same')}</span>
  const d = Math.round(((cur - prev) / prev) * 100)
  const sign = d > 0 ? '▲' : d < 0 ? '▼' : '='
  return <span className="portal-delta" title={t('d_prev', { n: f.nf(prev) })}><span aria-hidden="true">{sign}</span> {t('d_vs', { d: `${d > 0 ? '+' : ''}${f.nf(d)}` })}</span>
}

/** "12 domande dei visitatori, tutte con risposta." — the sentence a public body can take to its superiors. */
function summary(s, { t, tn, f }) {
  const q = s.questions || 0
  const c = s.conversations || 0
  if (!q) return c ? t('sum_no_q', { n: f.nf(c), conv: tn('w_conv', c) }) : t('sum_none')
  const rate = s.answered_rate
  const answered = rate == null ? '' : rate >= 100 ? (q === 1 ? t('ans_one') : t('ans_all')) : rate <= 0 ? t('ans_none') : t('ans_rate', { rate: f.nf(rate) })
  return t('sum_q', { q: f.nf(q), qw: tn('w_q', q), c: f.nf(c), cw: tn('w_conv_in', c), answered })
}

function Overview({ call, range, slug, onReports }) {
  const L = useL()
  const { t, f } = L
  const { data, error, retry } = useData(call, 'dashboard', range, [range.from, range.to])
  const series = useMemo(() => {
    const tl = data?.stats?.timeline
    if (!tl) return null
    return tl.buckets.map((b) => {
      const d = new Date(`${b.key.length === 7 ? `${b.key}-01` : b.key}T12:00:00`)
      const label = tl.unit === 'day' ? f.date(d, { weekday: 'short', day: 'numeric', month: 'long' })
        : tl.unit === 'week' ? t('week_from', { date: f.date(d, { day: 'numeric', month: 'long' }) })
          : f.date(d, { month: 'long', year: 'numeric' })
      const short = tl.unit === 'month' ? f.date(d, { month: 'short' }) : f.date(d, { day: 'numeric', month: 'short' })
      return { key: b.key, value: b.count, label, short }
    })
  }, [data, L.lang])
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
      <p className="portal-summary">{summary(s, L)}</p>
      <div className="grid4 portal-stats">
        <StatTile k={t('k_conversations')} v={s.conversations} prev={compare ? pv.conversations : null} />
        <StatTile k={t('k_questions')} v={s.questions} prev={compare ? pv.questions : null} />
        <div className="stat">
          <div className="k">{t('k_answered')}</div>
          <div className="v num">{s.answered_rate == null ? '–' : `${f.nf(s.answered_rate)}%`}</div>
          <div className="s">{t('k_answered_s')}</div>
        </div>
        <StatTile k={t('k_visitors')} v={s.users} prev={compare ? pv.users : null} hint={t('k_visitors_hint')} />
      </div>
      <div className="small muted" style={{ marginTop: -6 }}>
        {compare ? t('compare', { from: f.day(data.previous_period.from), to: f.day(data.previous_period.to) }) : t('compare_none')}
      </div>
      <section className="card" aria-labelledby="pt-trend">
        <div className="row between wrap" style={{ marginBottom: 14, alignItems: 'baseline' }}>
          <h2 className="card-title" id="pt-trend" style={{ margin: 0 }}>{t('trend_title')}</h2>
          <span className="small muted">{unit === 'day' ? t('per_day') : unit === 'week' ? t('per_week') : t('per_month')}</span>
        </div>
        {!series || series.every((d) => !d.value)
          ? <EmptyState icon="chart" title={t('trend_empty_t')}>{t('trend_empty_p')}</EmptyState>
          : <BarChart data={series} ariaLabel={t('chart_aria', { n: f.nf(s.conversations) })} unit={L.tn('w_conv', 2)} unitOne={L.tn('w_conv', 1)} tableLabel={t('chart_table')} columnLabel={t('chart_col')} />}
      </section>
      <section className="card" aria-labelledby="pt-channels">
        <h2 className="card-title" id="pt-channels">{t('channels')}</h2>
        {!channels.length ? <div className="small muted">{t('channels_empty')}</div> : (
          <ul className="portal-bars">
            {channels.map(([ch, n]) => (
              <li key={ch}>
                <div className="row between"><span className="small">{f.channel(ch)}</span><span className="small secondary num">{f.nf(n)} · {f.nf(Math.round((100 * n) / Math.max(1, s.conversations)))}%</span></div>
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
  const { t, f } = useL()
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
        <b>{t('new_report', { label: latest.label || `${f.day(latest.period_start)} – ${f.day(latest.period_end)}` })}</b>
        <div className="small secondary">{t('published', { date: f.day(latest.published_at) })}{latest.stats?.answered_rate != null ? ` · ${t('answered_pct', { n: f.nf(latest.stats.answered_rate) })}` : ''}</div>
      </div>
      <div className="row wrap" style={{ gap: 8 }}>
        <button type="button" className="btn sm primary" onClick={() => { done(); onReports() }}>{t('open_reports')}</button>
        <button type="button" className="btn sm ghost" onClick={done}>{t('seen')}</button>
      </div>
    </div>
  )
}

function StatTile({ k, v, prev, hint }) {
  const { f } = useL()
  return (
    <div className="stat">
      <div className="k">{k}</div>
      <div className="v num">{f.nf(v)}</div>
      <div className="s">{hint}{hint && v != null && prev != null ? ' · ' : ''}<Delta cur={v} prev={prev} /></div>
    </div>
  )
}

const CONV_FILTERS = ['all', 'up', 'down', 'unanswered', 'suggested']

/**
 * Every conversation of the period, newest first, 30 at a time ("Mostra altre"). Quick filters with their counts,
 * search in the text as the privacy shows it; with "nascoste" only date, channel, messages and thumbs, nothing opens.
 */
function Conversations({ call, range, privacy, onOpen, reload }) {
  const { t, tn, f } = useL()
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
        <div className="portal-chips portal-filters" role="radiogroup" aria-label={t('filters_aria')}>
          {CONV_FILTERS.map((id) => (
            <button key={id} type="button" role="radio" aria-checked={filter === id} className={`chip ${filter === id ? 'on' : ''}`} onClick={() => setFilter(id)}>
              {t(`f_${id}`)}{counts ? <span className="num"> {f.nf(counts[id])}</span> : null}
            </button>
          ))}
        </div>
        {texts && (
          <form role="search" className="portal-search" onSubmit={(e) => { e.preventDefault(); setQ(typed.trim()) }}>
            <label className="sr-only" htmlFor="pt-conv-q">{t('search_label')}</label>
            <input id="pt-conv-q" className="input" type="search" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={t('search_ph')} maxLength={80} />
          </form>
        )}
      </div>
      <div className="small muted" aria-live="polite">
        {state.items && meta && (searching
          ? `${tn('found', meta.total, { n: f.nf(meta.total), q })}${meta.search_capped ? t('search_capped') : ''}.`
          : tn('list', meta.total, { n: f.nf(meta.total) }))}
        {!texts && ` ${t('texts_hidden')}`}
        {privacy === 'anonymized' && searching && ` ${t('search_masked')}`}
      </div>
      {state.error && !state.items && <Failed error={state.error} retry={() => setTries((n) => n + 1)} />}
      {!state.items && !state.error && <Loading />}
      {state.items && !state.items.length && (
        <div className="card"><EmptyState icon="chat" title={searching ? t('empty_search_t') : t('empty_t')}>
          {searching ? t('empty_search_p') : filter === 'all' ? t('empty_all_p') : t('empty_kind_p')}
        </EmptyState></div>
      )}
      {state.items?.length > 0 && (
        <ul className="portal-convs">
          {state.items.map((c, i) => {
            const body = (
              <>
                <span className="portal-conv-top">
                  <span className="num">{f.dayTime(c.created_at)}</span>
                  {c.channel && <span>{f.channel(c.channel)}</span>}
                </span>
                {texts && <span className="portal-conv-preview">{c.preview || <span className="muted">{t('no_written')}</span>}</span>}
                <span className="portal-conv-meta">
                  <span className="num">{tn('msgs', c.messages, { n: f.nf(c.messages) })}</span>
                  {c.up > 0 && <span className="portal-conv-thumb"><Thumb small /> <span className="num">{f.nf(c.up)}</span><span className="sr-only"> {tn('up', c.up)}</span></span>}
                  {c.down > 0 && <span className="portal-conv-thumb down"><Thumb small down /> <span className="num">{f.nf(c.down)}</span><span className="sr-only"> {tn('down', c.down)}</span></span>}
                  {c.unanswered && <span className="badge yellow">{t('b_unanswered')}</span>}
                  {c.suggested && <span className="badge">{t('b_suggested')}</span>}
                </span>
              </>
            )
            return (
              <li key={`${c.id || 'x'}-${c.created_at}-${i}`}>
                {c.id
                  ? <button type="button" className="portal-conv" onClick={() => onOpen(c.id)}><span className="sr-only">{t('open_conv_sr')} </span>{body}</button>
                  : <div className="portal-conv static">{body}</div>}
              </li>
            )
          })}
        </ul>
      )}
      {state.error && state.items && <Failed error={state.error} retry={() => fetchPage(state.items.length)} />}
      {meta?.next_offset != null && state.items && (
        <button type="button" className="btn portal-more" disabled={state.more} onClick={() => fetchPage(meta.next_offset)}>
          {state.more ? t('loading_more') : t('show_more', { n: f.nf(meta.total - state.items.length) })}
        </button>
      )}
    </div>
  )
}

function Questions({ call, range }) {
  const { t, f } = useL()
  const { data, error, retry } = useData(call, 'faq', range, [range.from, range.to])
  if (error) return <Failed error={error} retry={retry} />
  if (!data) return <Loading text={t('grouping')} />
  const groups = data.groups || []
  const cats = data.categories || []
  const totCat = cats.reduce((a, c) => a + c.count, 0)
  const maxCat = Math.max(1, ...cats.map((c) => c.count))
  const order = []
  for (const g of groups) { const c = g.category || ''; if (!order.includes(c)) order.push(c) }
  const max = Math.max(1, ...groups.map((g) => g.count))
  if (!groups.length) return <div className="card"><EmptyState icon="chat" title={t('q_empty_t')}>{t('q_empty_p')}</EmptyState></div>
  return (
    <div className="grid2 portal-two">
      <div className="card">
        <div className="card-title">{t('topics')}</div>
        <p className="card-sub">{t('topics_sub')}</p>
        {!cats.length ? <div className="small muted">{t('topics_none')}</div> : (
          <ul className="portal-bars">
            {cats.map((c) => (
              <li key={c.name}>
                <div className="row between"><span className="small" style={{ fontWeight: 500 }}>{c.name}</span><span className="small secondary num">{f.nf(c.count)}{data.low ? '' : ` · ${f.nf(Math.round((100 * c.count) / Math.max(1, totCat)))}%`}</span></div>
                <div className="portal-bar"><div style={{ width: `${(c.count / maxCat) * 100}%` }} /></div>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="card">
        <div className="card-title">{t('faq')}</div>
        <p className="card-sub">{t('faq_sub')}</p>
        {data.low && <div className="callout small" role="note" style={{ marginBottom: 10 }}>{t('faq_low')}</div>}
        {order.map((c) => (
          <div key={c} style={{ marginBottom: 10 }}>
            {c && <div className="small" style={{ fontWeight: 600, color: 'var(--heading)', margin: '8px 0 4px' }}>{c}</div>}
            <ol className="portal-bars" style={{ listStyle: 'none' }}>
              {groups.filter((g) => (g.category || '') === c).map((g) => (
                <li key={g.id}>
                  <div className="row between" style={{ gap: 12, alignItems: 'baseline' }}>
                    <span className="small" style={{ fontWeight: 500, minWidth: 0 }}>{g.title}</span>
                    <span className="small secondary num" style={{ flex: 'none' }}>{f.nf(g.count)}{data.low ? '' : ` · ${f.pct(g.pct)}%`}{g.trend === 'up' ? ' ▲' : g.trend === 'down' ? ' ▼' : ''}</span>
                  </div>
                  <div className="portal-bar"><div style={{ width: `${(g.count / max) * 100}%` }} /></div>
                  {(g.flags?.unanswered || g.examples?.[0]) && (
                    <div className="row wrap" style={{ gap: 6, marginTop: 4 }}>
                      {g.flags?.unanswered && <span className="badge yellow">{t('often_unanswered')}</span>}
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
  const { t, f } = useL()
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
          <span><span className="portal-thumb-n num">{f.nf(s.thumbs_up)}</span><span className="small secondary">{t('useful')}</span></span>
          <span className="small muted"><Delta cur={s.thumbs_up} prev={data.previous.thumbs_up} /></span>
        </button>
        <button type="button" className={`portal-thumb ${kind === 'down' ? 'on' : ''}`} aria-pressed={kind === 'down'} onClick={() => setKind(kind === 'down' ? null : 'down')}>
          <span className="portal-thumb-ico" aria-hidden="true"><Thumb down /></span>
          <span><span className="portal-thumb-n num">{f.nf(s.thumbs_down)}</span><span className="small secondary">{t('not_useful')}</span></span>
          <span className="small muted"><Delta cur={s.thumbs_down} prev={data.previous.thumbs_down} /></span>
        </button>
      </div>
      <div className="small muted">
        {rated ? t('votes_pos', { n: f.nf(Math.round((100 * s.thumbs_up) / rated)) }) : t('votes_none')}{' '}
        {t('votes_how')}{rated ? ` ${t('votes_click')}` : ''}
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
  const { t } = useL()
  const [kind, setKind] = useState('unanswered')
  return (
    <div className="col" style={{ gap: 12 }}>
      <div className="portal-chips" role="tablist" aria-label={t('list_aria')}>
        <button type="button" role="tab" aria-selected={kind === 'unanswered'} className={`chip ${kind === 'unanswered' ? 'on' : ''}`} onClick={() => setKind('unanswered')}>{t('i_unanswered')}</button>
        <button type="button" role="tab" aria-selected={kind === 'weak'} className={`chip ${kind === 'weak' ? 'on' : ''}`} onClick={() => setKind('weak')}>{t('i_weak')}</button>
      </div>
      <div className="small muted">
        {kind === 'unanswered' ? t('i_unanswered_p') : t('i_weak_p')}
        {' '}{t('i_note')}
      </div>
      <AnswerList call={call} range={range} kind={kind} privacy={privacy} onOpen={onOpen} onSuggest={onSuggest} />
    </div>
  )
}

function AnswerList({ call, range, kind, privacy, onOpen, onSuggest }) {
  const { t, f } = useL()
  const { data, error, retry } = useData(call, 'answers', { ...range, kind }, [range.from, range.to, kind])
  if (error) return <Failed error={error} retry={retry} />
  if (!data) return <Loading />
  if (!data.items.length) {
    return <div className="card"><EmptyState icon="chat" title={t(`a_empty_${kind}`)}>{t('a_empty_p')}</EmptyState></div>
  }
  return (
    <div className="col" style={{ gap: 10 }}>
      {data.total > data.items.length && <div className="small muted">{t('latest', { n: f.nf(data.items.length), total: f.nf(data.total) })}</div>}
      {data.items.map((it) => (
        <article key={`${it.message_id}-${it.created_at}`} className="card tight portal-qa">
          <div className="small muted">{f.dayTime(it.created_at)}{it.channel ? ` · ${f.channel(it.channel)}` : ''}</div>
          {it.question && <div className="portal-q"><span className="sr-only">{t('question_sr')} </span>{it.question}</div>}
          {it.answer && <div className="portal-a" dangerouslySetInnerHTML={{ __html: renderMessageHtml(it.answer) }} />}
          <div className="row wrap" style={{ gap: 8, marginTop: 8 }}>
            {it.message_id && <button type="button" className="btn sm" onClick={() => onSuggest({ message_id: it.message_id, question: it.question, answer: it.answer })}>{t('suggest')}</button>}
            {privacy !== 'none' && it.conversation_id && <button type="button" className="btn sm ghost" onClick={() => onOpen(it.conversation_id)}>{t('open_conv')}</button>}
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
  const { t } = useL()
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
          <button type="button" className="btn sm ghost" onClick={onClose} aria-label={t('close')}>✕</button>
        </div>
        {children}
      </div>
    </div>
  )
}

function Conversation({ call, id, onClose, onSuggest }) {
  const { t, f } = useL()
  const { data, error, retry } = useData(call, 'conversation', { id }, [id])
  return (
    <Overlay title={t('conversation')} onClose={onClose} wide>
      {error && <Failed error={error} retry={retry} />}
      {!data && !error && <Loading />}
      {data && (
        <>
          <div className="small muted" style={{ marginBottom: 10 }}>{f.dayTime(data.conversation.created_at)} · {f.channel(data.conversation.channel)}</div>
          <div className="chat portal-chat">
            {data.messages.map((m, i) => (
              <div key={m.id} className={`msg ${m.role}`}>
                <div dangerouslySetInnerHTML={{ __html: renderMessageHtml(m.content) }} />
                <div className="meta">
                  {[m.role === 'human' && t('operator'), m.input_type === 'voice' && t('voice'), f.time(m.created_at), m.feedback === 1 && t('voted_up'), m.feedback === -1 && t('voted_down')].filter(Boolean).join(', ')}
                </div>
                {m.role === 'assistant' && (
                  <button type="button" className="btn sm ghost portal-suggest" onClick={() => onSuggest({ message_id: m.id, question: [...data.messages.slice(0, i)].reverse().find((x) => x.role === 'user')?.content || '', answer: m.content })}>
                    {t('suggest')}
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
  const { t } = useL()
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
    <Overlay title={t('suggest')} onClose={onClose}>
      <form onSubmit={send}>
        {item.question && <div className="portal-q small" style={{ marginTop: 0 }}>{item.question}</div>}
        {item.answer && <div className="portal-a small portal-a-clip" dangerouslySetInnerHTML={{ __html: renderMessageHtml(item.answer) }} />}
        <div className="field" style={{ marginTop: 12 }}>
          <label className="label" htmlFor="portal-sug">{t('s_label')}</label>
          <textarea id="portal-sug" className="textarea" rows={5} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} placeholder={t('s_ph')} autoFocus />
          <div className="hint">{t('s_hint')}</div>
        </div>
        {preview && <div className="callout small" role="note">{t('s_preview')}</div>}
        {error && <div className="callout danger small" role="alert">{error}</div>}
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
          <button type="button" className="btn ghost" onClick={onClose}>{text.trim() ? t('s_close_keep') : t('cancel')}</button>
          <button type="submit" className="btn primary" disabled={busy || preview || text.trim().length < 3}>{busy ? t('sending') : t('s_send')}</button>
        </div>
      </form>
    </Overlay>
  )
}

function Suggestions({ call, reload }) {
  const { t, f } = useL()
  const { data, error, retry } = useData(call, 'suggestions', {}, [reload])
  if (error) return <Failed error={error} retry={retry} />
  if (!data) return <Loading />
  if (!data.suggestions.length) return <div className="card"><EmptyState icon="chat" title={t('sg_empty_t')}>{t('sg_empty_p')}</EmptyState></div>
  return (
    <div className="col" style={{ gap: 10 }}>
      {data.suggestions.map((s) => {
        const [cls, label] = STATUS[s.status] || STATUS.new
        return (
          <article key={s.id} className="card tight portal-qa">
            <div className="row between wrap" style={{ gap: 8 }}>
              <span className="small muted">{t('sent_on', { date: f.dayTime(s.created_at) })}</span>
              <span className={`badge ${cls}`}>{t(label)}{s.status === 'resolved' && s.resolved_at ? ` ${t('resolved_on', { date: f.day(s.resolved_at) })}` : ''}</span>
            </div>
            <div className="portal-sugtext">{s.suggestion}</div>
            {(s.question || s.answer) && (
              <details className="small" style={{ marginTop: 6 }}>
                <summary style={{ cursor: 'pointer' }} className="secondary">{t('qa')}</summary>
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
  const { t, f } = useL()
  const { data, error, retry } = useData(call, 'reports', {}, [])
  const [busy, setBusy] = useState(null)
  // opening the list counts as having seen the latest report: the Panoramica stops announcing it
  useEffect(() => { const t = data?.reports?.[0]?.published_at; if (t && t > readSeen(slug)) writeSeen(slug, t) }, [data])
  if (error) return <Failed error={error} retry={retry} />
  if (!data) return <Loading />
  if (!data.reports.length) return <div className="card"><EmptyState icon="chart" title={t('r_empty_t')}>{t('r_empty_p')}</EmptyState></div>
  const download = async (r) => {
    setBusy(r.id)
    try { const { blob, filename } = await apiFile('report_pdf', { report_id: r.id }); saveBlob(blob, filename) } catch (e) { setToast(t('pdf_failed', { e: e.message })) }
    setBusy(null)
  }
  return (
    <div className="col" style={{ gap: 10 }}>
      {data.reports.map((r) => (
        <article key={r.id} className="card tight row between wrap" style={{ gap: 12 }}>
          <div style={{ minWidth: 0 }}>
            <b style={{ color: 'var(--heading)' }}>{r.label || `${f.day(r.period_start)} – ${f.day(r.period_end)}`}</b>
            <div className="small muted">
              {t('published', { date: f.day(r.published_at) })}
              {r.stats?.conversations != null && ` · ${t('r_conversations', { n: f.nf(r.stats.conversations) })}`}
              {r.stats?.answered_rate != null && ` · ${t('answered_pct', { n: f.nf(r.stats.answered_rate) })}`}
            </div>
          </div>
          <button type="button" className="btn sm primary" disabled={busy === r.id} onClick={() => download(r)}>{busy === r.id ? t('preparing') : t('download')}</button>
        </article>
      ))}
    </div>
  )
}
