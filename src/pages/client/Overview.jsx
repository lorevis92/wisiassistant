import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { supabase, realOnly } from '../../lib/supabase'
import { Stat, useToast, Toast } from '../../components/ui'
import BarChart from '../../components/BarChart'
import LastCrawl from '../../components/LastCrawl'
import FaqCard, { prefetchFaq } from '../../components/FaqCard'
import { daysAgo, fmtDate, fmtDateTime, fmtInt } from '../../lib/utils'
import { widgetSnippet } from '../../lib/brand'
import { useFeatures } from '../../lib/features'
import { ATTENTION, ATTENTION_DAYS, attentionSummary, loadAttentionItems, questionKey } from '../../lib/attention'
import { useRecrawlRun, RecrawlRunButton, RecrawlRunStatus, recrawlMeaning, AckRecrawlButton } from '../../components/RecrawlRun'

const DAYS = 30

/**
 * "+18% sui 30 giorni precedenti" (or nothing when there is no previous period to compare with). A client whose first
 * conversation is inside the period has no previous period: say from when the numbers count instead.
 */
function delta(cur, prev, first) {
  if (cur == null || prev == null) return null
  if (first && new Date(first) > new Date(daysAgo(DAYS))) return `dal ${fmtDate(first)}, giorno della prima conversazione`
  if (!prev) return cur ? `nessuna nei ${DAYS} giorni precedenti` : null
  const d = Math.round((100 * (cur - prev)) / prev)
  return d === 0 ? `come nei ${DAYS} giorni precedenti` : `${d > 0 ? '+' : '−'}${Math.abs(d)}% sui ${DAYS} giorni precedenti`
}

/**
 * Three shares of the questions that add up to 100: with content found (and not referred), referred to the offices,
 * without content found. Never "100%" while another share has questions, never "0%" for a share that has some.
 */
function shares(parts) {
  const total = parts.reduce((a, p) => a + p.n, 0)
  if (!total) return parts.map((p) => ({ ...p, pct: 0, label: '–' }))
  const raw = parts.map((p) => (100 * p.n) / total)
  const out = raw.map(Math.floor)
  let left = 100 - out.reduce((a, x) => a + x, 0)
  raw.map((r, i) => [r - Math.floor(r), i]).sort((x, y) => y[0] - x[0]).forEach(([, i]) => { if (left > 0) { out[i]++; left-- } })
  return parts.map((p, i) => ({
    ...p, pct: raw[i],
    label: p.n === total ? '100%' : p.n > 0 && out[i] >= 100 ? '≥99%' : p.n > 0 && out[i] === 0 ? '<1%' : `${out[i]}%`,
  }))
}

/** Same question asked several times counts once, with how many times and the latest conversation. */
function groupQuestions(items) {
  const map = new Map()
  for (const it of items) {
    const k = questionKey(it.text) || it.text
    const g = map.get(k)
    if (g) g.count++
    else map.set(k, { ...it, count: 1 })
  }
  return [...map.values()].sort((a, b) => b.count - a.count || (a.created_at < b.created_at ? 1 : -1))
}

/**
 * Attention data (migration 0027, wa_client_attention). Without the migration: the same numbers computed in the
 * browser, without the questions referred to the offices (null).
 */
async function loadAttention(clientId) {
  const r = await supabase.rpc('wa_client_attention', { p_client: clientId, p_days: DAYS })
  if (!r.error && r.data) return r.data
  const since = daysAgo(DAYS)
  const prevSince = daysAgo(2 * DAYS)
  const count = (from, to, only) => realOnly((real) => {
    let q = supabase.from('wa_messages').select(real ? 'id, conversation:wa_conversations!inner(client_id, is_test)' : 'id, conversation:wa_conversations!inner(client_id)', { count: 'exact', head: true })
      .eq('role', 'user').eq('conversation.client_id', clientId).gte('created_at', from)
    if (to) q = q.lt('created_at', to)
    if (only) q = q.eq('no_answer', true)
    return real ? q.eq('conversation.is_test', false) : q
  }).then((x) => x.count ?? 0)
  const convs = (from, to) => realOnly((real) => {
    let q = supabase.from('wa_conversations').select('id', { count: 'exact', head: true }).eq('client_id', clientId).gte('created_at', from)
    if (to) q = q.lt('created_at', to)
    return real ? q.eq('is_test', false) : q
  }).then((x) => x.count ?? 0)
  const { data: un } = await realOnly((real) => {
    const q = supabase.from('wa_messages')
      .select(real ? 'content, created_at, conversation_id, conversation:wa_conversations!inner(client_id, is_test)' : 'content, created_at, conversation_id, conversation:wa_conversations!inner(client_id)')
      .eq('role', 'user').eq('no_answer', true).eq('conversation.client_id', clientId).gte('created_at', since)
      .order('created_at', { ascending: false }).limit(50)
    return real ? q.eq('conversation.is_test', false) : q
  })
  const [questions, questionsPrev, noAnswer, noAnswerPrev, conversations, conversationsPrev] = await Promise.all([
    count(since), count(prevSince, since), count(since, null, true), count(prevSince, since, true), convs(since), convs(prevSince, since),
  ])
  return {
    days: DAYS, questions, questions_prev: questionsPrev, no_answer: noAnswer, no_answer_prev: noAnswerPrev,
    referrals: null, referrals_prev: null, conversations, conversations_prev: conversationsPrev, first_conversation_at: undefined,
    recent_no_answer: (un || []).map((m) => ({ conversation_id: m.conversation_id, created_at: m.created_at, text: m.content })),
    recent_referrals: [],
  }
}

export default function Overview({ client, reload }) {
  const [s, setS] = useState(null)
  const [att, setAtt] = useState(null)
  const [items, setItems] = useState(null) // "Da vedere" (wa_attention, 0028) · false = not available
  const [convDays, setConvDays] = useState(null)
  const [failed, setFailed] = useState(false) // numbers, chart and question lists
  const [todoTries, setTodoTries] = useState(0)
  const [toast, setToast] = useToast()
  const features = useFeatures()

  // each part loads and fails on its own: a failed number never hides "Da vedere", and the reverse
  const load = async () => {
    setFailed(false); setS(null); setAtt(null); setConvDays(null)
    try {
      const [stats, attention, cv] = await Promise.all([
        supabase.from('wa_client_stats').select('*').eq('client_id', client.id).maybeSingle(),
        loadAttention(client.id),
        // real conversations only: the Prova tab's test conversations never count (migration 0023)
        realOnly((real) => { const q = supabase.from('wa_conversations').select('created_at').eq('client_id', client.id).gte('created_at', daysAgo(DAYS)).limit(10000); return real ? q.eq('is_test', false) : q }),
      ])
      if (stats.error || cv.error) throw stats.error || cv.error
      setS(stats.data || {})
      setAtt(attention)
      setConvDays((cv.data || []).map((c) => c.created_at))
    } catch {
      setFailed(true)
    }
  }
  // the frequent questions take seconds on the server: asked now, in parallel, so the tab finds them ready
  useEffect(() => { prefetchFaq(client.id); load() }, [client.id])
  useEffect(() => {
    let live = true
    setItems(null)
    loadAttentionItems(client.id).then((todo) => { if (live) setItems(todo || false) })
    return () => { live = false }
  }, [client.id, todoTries])

  // conversations per local day; a client live for less than 30 days is shown from its first conversation (min. 7 days)
  const chart = useMemo(() => {
    if (!convDays) return null
    const key = (d) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
    const counts = {}
    for (const c of convDays) { const k = key(new Date(c)); counts[k] = (counts[k] || 0) + 1 }
    let span = DAYS
    let live = null // days since the first conversation, when that is inside the window
    if (att?.first_conversation_at) {
      live = Math.floor((Date.now() - new Date(att.first_conversation_at).getTime()) / 86400000) + 1
      span = Math.min(DAYS, Math.max(7, live))
    }
    const out = []
    for (let i = span - 1; i >= 0; i--) {
      const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() - i)
      out.push({
        key: key(d), value: counts[key(d)] || 0,
        label: d.toLocaleDateString('it-IT', { weekday: 'short', day: 'numeric', month: 'long' }),
        short: d.toLocaleDateString('it-IT', { day: 'numeric', month: 'short' }),
      })
    }
    const total = out.reduce((a, d) => a + d.value, 0)
    // the average counts only the days the assistant has been live: 3 conversations in 2 days are 1,5 a day, not 0,4
    const liveDays = live != null ? Math.min(span, live) : span
    // the caption says exactly what the axis shows
    const caption = span === DAYS ? `Ultimi ${DAYS} giorni`
      : live != null && live < 7 ? `Ultimi 7 giorni · prima conversazione il ${fmtDate(att.first_conversation_at)}`
      : `Dal ${fmtDate(att.first_conversation_at)}, giorno della prima conversazione`
    return { data: out, span, total, avg: total / liveDays, liveDays, caption }
  }, [convDays, att?.first_conversation_at])

  const loading = !att || !s
  const gaps = att ? groupQuestions(att.recent_no_answer || []) : []
  const referrals = att ? groupQuestions(att.recent_referrals || []) : []
  // known early from "Da vedere" (install item) so a never-used client does not flash empty tiles first
  const installItem = !!items && items.some((x) => x.kind === 'install')
  const neverUsed = installItem || (att && s ? (att.first_conversation_at === undefined ? (s.conversations_30d ?? 0) === 0 : !att.first_conversation_at) : false)
  const waiting = loading && items === null // nothing known yet: a quiet line instead of empty tiles
  const first = att?.first_conversation_at
  const tokens = [s?.tokens_30d, s?.test_tokens_30d, s?.faq_tokens_30d].some((x) => Number(x) > 0)

  return (
    <div className="overview">
      <Toast msg={toast} />
      {['crawling', 'mapping'].includes(client.status) && (
        <Link to={`/clients/${client.id}/crawling`} className="callout small row" style={{ gap: 8, textDecoration: 'none', color: 'var(--text)' }}>
          <span className="nav-live" style={{ marginLeft: 0 }} aria-hidden="true" /> Lettura del sito in corso: segui l’avanzamento nella pagina Crawling
        </Link>
      )}

      {/* 1 · what to do */}
      <Attention client={client} items={items} att={att} neverUsed={neverUsed} loading={items === null}
        onAck={() => { setItems((cur) => (Array.isArray(cur) ? cur.filter((x) => !String(x.kind).startsWith('recrawl_')) : cur)); reload?.() }}
        retry={() => setTodoTries((t) => t + 1)} setToast={setToast} />

      {/* 2 · numbers */}
      {failed ? (
        <div className="callout danger small row between wrap" role="alert" style={{ gap: 8 }}>
          <span>Non riesco a caricare numeri e domande dei visitatori. Controlla la connessione e riprova.</span>
          <button type="button" className="btn sm" onClick={load}>Riprova</button>
        </div>
      ) : waiting ? (
        <p className="overview-note small muted" role="status">Carico numeri e domande dei visitatori…</p>
      ) : neverUsed ? (
        <p className="overview-note small secondary">
          Numeri, andamento e domande dei visitatori compaiono qui dopo le prime conversazioni. Intanto puoi provare le risposte nella scheda <Link to={`/clients/${client.id}/tests`}>Prova</Link>.
        </p>
      ) : (
        <>
          <div className="grid4 overview-stats">
            <Stat k={`Conversazioni (${DAYS} giorni)`} v={loading ? '–' : fmtInt(att.conversations)} s={loading ? null : delta(att.conversations, att.conversations_prev, first) || `${fmtInt(s.messages_30d ?? 0)} messaggi`} />
            <Stat k={`Domande (${DAYS} giorni)`} v={loading ? '–' : fmtInt(att.questions)} s={loading ? null : delta(att.questions, att.questions_prev, first)} />
            <Outcome att={att} loading={loading} />
          </div>
          {(features.inbox || features.leads) && (
            <div className="grid4">
              {features.inbox && <Stat k="Risolte dall’assistente" v={s?.resolution_rate != null ? `${s.resolution_rate}%` : '–'} s="senza passaggio a operatore" />}
              {features.inbox && <Stat k="In attesa di un operatore" v={s?.open_escalations ?? '–'} s="conversazioni" />}
              {features.leads && <Stat k="Lead raccolti" v={s?.leads ?? '–'} s="dal widget" />}
            </div>
          )}

          <div className="card">
            <div className="row between wrap" style={{ marginBottom: 14, alignItems: 'baseline', gap: 8 }}>
              <h2 className="card-title" style={{ margin: 0 }}>Conversazioni al giorno</h2>
              {chart && <span className="small muted">
                {chart.caption}
                {chart.total > 0 && <> · media <span className="num">{chart.avg.toLocaleString('it-IT', { maximumFractionDigits: 1 })}</span> al giorno{chart.liveDays < chart.span ? ' da quando è online' : ''}</>}
              </span>}
            </div>
            {chart === null ? <div style={{ height: 200 }} aria-hidden="true" /> : chart.total === 0 ? (
              <p className="small secondary" style={{ margin: 0 }}>Nessuna conversazione negli ultimi {DAYS} giorni.</p>
            ) : chart.total < 3 ? (
              <p className="small secondary" style={{ margin: 0 }}>{chart.total === 1 ? 'Una conversazione' : `${chart.total} conversazioni`} nel periodo: troppo poche per un grafico. L’andamento compare qui quando i dati aumentano.</p>
            ) : <BarChart data={chart.data} average={chart.avg} />}
          </div>

          {/* 3 · details: one list for the visitors' questions */}
          <Questions client={client} gaps={gaps} referrals={referrals} att={att} loading={loading} />
        </>
      )}

      {/* last update and consumption: one quiet line */}
      <footer className="overview-foot small muted">
        <LastCrawl client={client} pagesIndexed={s ? s.pages_indexed ?? null : null} compact />
        {tokens && (
          <span title="I token sono le unità di testo che il modello AI legge e scrive: su questi si calcola il costo del servizio.">
            Testo elaborato dal modello AI negli ultimi {DAYS} giorni: <span className="num">{fmtInt(s.tokens_30d || 0)}</span> token per le risposte
            {Number(s.test_tokens_30d) > 0 && <>, <span className="num">{fmtInt(s.test_tokens_30d)}</span> per le prove</>}
            {Number(s.faq_tokens_30d) > 0 && <>, <span className="num">{fmtInt(s.faq_tokens_30d)}</span> per le domande frequenti</>}
          </span>
        )}
      </footer>
    </div>
  )
}

/**
 * 1 · "Da vedere": the same items, in the same words, as the home and the Clienti table (wa_attention). A client that
 * never had a conversation always shows the install step first, even when the list could not be loaded.
 */
function Attention({ client, items, att, neverUsed, loading, retry, setToast, onAck }) {
  const copy = async () => {
    try { await navigator.clipboard.writeText(widgetSnippet(client.slug)); setToast('Codice copiato: incollalo prima di </body> in ogni pagina del sito') } catch { setToast('Copia non riuscita: apri Impostazioni › Installazione nel sito e copialo da lì') }
  }
  const list = [...(items || [])]
  if (neverUsed && !list.some((x) => x.kind === 'install')) list.unshift({ kind: 'install', n: 1, client_id: client.id })
  return (
    <section className={`attention${list.length ? ' has-items' : ''}`} aria-labelledby="att-title" aria-busy={loading}>
      <div className="row between wrap" style={{ gap: 8, alignItems: 'baseline' }}>
        <h2 id="att-title" className="attention-title">Da vedere</h2>
        {!loading && items && list.length > 1 && <span className="small muted">{attentionSummary(list.length)}</span>}
      </div>
      {list.length > 0 && (
        <ul className="attention-list">
          {list.map((x) => {
            const k = ATTENTION[x.kind]
            const recrawl = x.kind === 'recrawl_error' || x.kind === 'recrawl_review'
            return (
              <li key={x.kind}>
                <span className={`attention-dot ${k.tone}`} aria-hidden="true" />
                <span className="attention-text">
                  {k.urgent && <span className="sr-only">Urgente: </span>}
                  {k.text(x.n)}{k.period ? <span className="muted"> · ultimi {ATTENTION_DAYS} giorni</span> : null}
                  {recrawl && <RecrawlDetail client={client} review={x.kind === 'recrawl_review'} />}
                </span>
                {x.kind === 'install' ? (
                  <span className="row wrap" style={{ gap: 6 }}>
                    <button type="button" className="btn sm primary" onClick={copy}>Copia il codice</button>
                    <Link className="btn sm ghost" to={k.to(client.id)}>Istruzioni</Link>
                  </span>
                ) : recrawl ? <RecrawlActions client={client} to={k.to(client.id)} action={k.action} onAck={onAck} />
                  : <Link className="btn sm" to={k.to(client.id)}>{k.action}</Link>}
              </li>
            )
          })}
        </ul>
      )}
      {loading ? (!list.length && <p className="attention-quiet">Controllo in corso…</p>)
        : items === false ? (
          <div className="row between wrap attention-quiet" role="alert" style={{ gap: 8, marginTop: list.length ? 10 : 0 }}>
            <span>Non riesco a controllare {list.length ? 'le altre cose' : 'cosa c’è'} da vedere per questo cliente.</span>
            <button type="button" className="btn sm" onClick={retry}>Riprova</button>
          </div>
        ) : !list.length && (
          <p className="attention-quiet">
            {att?.questions ? `Niente da vedere: negli ultimi ${ATTENTION_DAYS} giorni nessuna domanda è rimasta senza contenuto e nessuna domanda ripetuta è stata rimandata agli uffici.` : `Niente da vedere: nessuna domanda dei visitatori negli ultimi ${ATTENTION_DAYS} giorni.`}
          </p>
        )}
    </section>
  )
}

/** When it happened and what it means for the assistant: the same words as the notice on the other tabs. */
function RecrawlDetail({ client, review }) {
  return (
    <span className="attention-sub">
      {client.last_recrawl_at ? <span className="num">{fmtDateTime(client.last_recrawl_at)} · </span> : null}
      {recrawlMeaning(review)}
    </span>
  )
}

function RecrawlActions({ client, to, action, onAck }) {
  const { state, run } = useRecrawlRun(client.id)
  return (
    <span className="attention-actions">
      <span className="row wrap" style={{ gap: 6 }}>
        <Link className="btn sm" to={to}>{action}</Link>
        <RecrawlRunButton state={state} run={run} />
        <AckRecrawlButton clientId={client.id} onDone={onAck} />
      </span>
      <span className="small"><RecrawlRunStatus state={state} /></span>
    </span>
  )
}

/** 2 · the three shares of the questions, in one tile. */
function Outcome({ att, loading }) {
  const ref = att?.referrals
  const parts = loading ? [] : shares([
    { key: 'found', label: 'Con contenuto trovato', n: Math.max(0, att.questions - att.no_answer - (ref || 0)) },
    ...(ref == null ? [] : [{ key: 'ref', label: 'Rimandate agli uffici', n: ref }]),
    { key: 'gap', label: 'Senza contenuto trovato', n: att.no_answer },
  ].map((p) => ({ ...p, name: p.label })))
  const total = loading ? 0 : att.questions
  return (
    <div className="stat key outcome">
      <div className="k">Esito delle domande ({DAYS} giorni)</div>
      {loading ? <div className="v">–</div> : !total ? <div className="s" style={{ marginTop: 12 }}>Nessuna domanda nel periodo.</div> : (
        <>
          <div className="outcome-bar" role="img" aria-label={parts.map((p) => `${p.name} ${p.label}`).join(', ')}>
            {parts.filter((p) => p.n > 0).map((p) => <span key={p.key} className={`seg ${p.key}`} style={{ flexGrow: p.n }} />)}
          </div>
          <dl className="outcome-legend">
            {parts.map((p) => (
              <div key={p.key}>
                <dt><span className={`sw ${p.key}`} aria-hidden="true" />{p.name}</dt>
                <dd><span className="num pct">{p.label}</span> <span className="num muted">{fmtInt(p.n)}</span></dd>
              </div>
            ))}
          </dl>
          <p className="outcome-note">
            Con contenuto trovato: l’assistente ha risposto con i contenuti del sito o dei documenti. Rimandate agli uffici: la risposta invita a contattare un ufficio, spesso è quella giusta. Senza contenuto trovato: i contenuti da aggiungere.
          </p>
        </>
      )}
    </div>
  )
}

const QTABS = [
  ['frequenti', 'Più frequenti'],
  ['lacune', 'Senza contenuto trovato'],
  ['uffici', 'Rimandate agli uffici'],
]

/** 3 · the visitors' questions: one card, one list at a time (frequent groups, without content, referred). */
function Questions({ client, gaps, referrals, att, loading }) {
  const loc = useLocation()
  const fromHash = (h) => (h === '#lacune' ? 'lacune' : h === '#uffici' ? 'uffici' : null)
  const [tab, setTab] = useState(() => fromHash(loc.hash) || 'frequenti')
  const box = useRef(null)
  // "Vedi le domande" in Da vedere (or a link from the home): open that list and move there
  useEffect(() => {
    const t = fromHash(loc.hash)
    if (!t) return
    setTab(t)
    requestAnimationFrame(() => { box.current?.scrollIntoView({ block: 'start' }); box.current?.querySelector('h2')?.focus({ preventScroll: true }) })
  }, [loc.hash, loc.key])
  const count = { lacune: att?.no_answer, uffici: att?.referrals }
  const tabs = useRef(null)
  const onKey = (e) => {
    const ids = QTABS.map(([id]) => id)
    const i = ids.indexOf(tab)
    const j = e.key === 'ArrowRight' ? (i + 1) % ids.length : e.key === 'ArrowLeft' ? (i - 1 + ids.length) % ids.length
      : e.key === 'Home' ? 0 : e.key === 'End' ? ids.length - 1 : null
    if (j == null) return
    e.preventDefault()
    setTab(ids[j])
    tabs.current?.querySelectorAll('[role="tab"]')[j]?.focus()
  }
  return (
    <section className="card questions" id="domande" ref={box} aria-labelledby="q-title">
      <h2 className="card-title" id="q-title" tabIndex={-1}>Domande dei visitatori</h2>
      {/* ARIA tabs: one tab in the Tab order, arrows / Home / End move between them, one stable panel */}
      <div className="qtabs" role="tablist" aria-label="Elenchi di domande" ref={tabs} onKeyDown={onKey}>
        {QTABS.map(([id, label]) => (
          <button key={id} type="button" role="tab" id={`qt-${id}`} aria-controls="qpanel" aria-selected={tab === id}
            tabIndex={tab === id ? 0 : -1} className="qtab" onClick={() => setTab(id)}>
            {label}{count[id] != null && !loading ? <span className="num"> {fmtInt(count[id])}</span> : null}
          </button>
        ))}
      </div>
      <div role="tabpanel" id="qpanel" aria-labelledby={`qt-${tab}`} tabIndex={0} className="qpanel">
        {tab === 'frequenti' && <FaqCard client={client} embedded />}
        {tab === 'lacune' && (
          <QuestionList groups={gaps} loading={loading} client={client}
            sub="L’assistente non ha trovato la risposta nel sito o nei documenti: sono i contenuti da aggiungere. Compaiono anche nei report."
            empty={`Nessuna domanda è rimasta senza contenuto negli ultimi ${DAYS} giorni.`}
            footer={gaps.length > 0 && <Link className="btn sm" to={`/clients/${client.id}/knowledge`}>Aggiungi una risposta nei contenuti</Link>} />
        )}
        {tab === 'uffici' && (
          <QuestionList groups={referrals} loading={loading} client={client} markRepeats
            sub="Risposte che invitano a contattare o raggiungere un ufficio: spesso è la risposta giusta. Se la stessa domanda torna più volte, valuta se aggiungere le informazioni ai contenuti."
            empty={att?.referrals === null ? 'Il conteggio sarà disponibile dopo il prossimo aggiornamento del database.' : `Nessuna risposta ha rimandato agli uffici negli ultimi ${DAYS} giorni.`} />
        )}
      </div>
    </section>
  )
}

/** A list of questions (grouped when repeated, most repeated first), each opening its latest conversation. */
function QuestionList({ sub, groups, loading, client, empty, footer, markRepeats = false }) {
  const [all, setAll] = useState(false)
  const shown = all || groups.length <= 8 ? groups : groups.slice(0, 6)
  return (
    <>
      <p className="card-sub" style={{ marginTop: 10 }}>{sub}</p>
      {loading ? <p className="small muted" style={{ margin: 0 }}>Caricamento…</p> : !groups.length ? (
        <p className="small secondary" style={{ margin: 0 }}>{empty}</p>
      ) : (
        <>
          <ul className="qlist">
            {shown.map((g) => (
              <li key={g.conversation_id + g.created_at}>
                <Link to={`/clients/${client.id}/conversations?c=${g.conversation_id}`} className="qlist-link">
                  <span className="qlist-text">{g.text}</span>
                  {markRepeats && g.count > 1 && <span className="badge muted qlist-badge">si ripete: è in “Da vedere”</span>}
                  <span className="qlist-meta num">{g.count > 1 ? `${g.count} volte · ultima ` : ''}{fmtDateTime(g.created_at)}</span>
                </Link>
              </li>
            ))}
          </ul>
          <div className="row wrap" style={{ gap: 8, marginTop: 12 }}>
            {groups.length > 8 && <button type="button" className="btn sm ghost" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Mostra meno' : `Mostra tutte (${groups.length})`}</button>}
            {footer}
          </div>
        </>
      )}
    </>
  )
}
