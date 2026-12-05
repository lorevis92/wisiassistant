import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase, realOnly } from '../../lib/supabase'
import { Stat, EmptyState, useToast, Toast } from '../../components/ui'
import BarChart from '../../components/BarChart'
import LastCrawl from '../../components/LastCrawl'
import CrawlNews from '../../components/CrawlNews'
import FaqCard from '../../components/FaqCard'
import { daysAgo, fmtDate, fmtDateTime, fmtInt } from '../../lib/utils'
import { standaloneUrl, widgetSnippet } from '../../lib/brand'
import { useFeatures } from '../../lib/features'

const DAYS = 30
const plural = (n, one, many) => `${fmtInt(n)} ${n === 1 ? one : many}`

/** "+18% sui 30 giorni precedenti" (or nothing when there is no previous period to compare with). */
function delta(cur, prev) {
  if (cur == null || prev == null) return null
  if (!prev) return cur ? `nessuna nei ${DAYS} giorni precedenti` : null
  const d = Math.round((100 * (cur - prev)) / prev)
  return d === 0 ? `come nei ${DAYS} giorni precedenti` : `${d > 0 ? '+' : '−'}${Math.abs(d)}% sui ${DAYS} giorni precedenti`
}

/** Share of questions with content found: never "100%" while one is missing. */
function foundRate(total, missing) {
  if (!total) return '–'
  const r = (100 * (total - missing)) / total
  if (missing > 0 && r >= 99.5) return '≥99%'
  return `${Math.round(r)}%`
}

/** Same question asked several times counts once, with how many times and the latest conversation. */
function groupQuestions(items) {
  const key = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()
  const map = new Map()
  for (const it of items) {
    const k = key(it.text) || it.text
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

export default function Overview({ client }) {
  const [s, setS] = useState(null)
  const [att, setAtt] = useState(null)
  const [convDays, setConvDays] = useState(null)
  const [todo, setTodo] = useState({ drafts: 0, suggestions: 0 })
  const [failed, setFailed] = useState(false)
  const [toast, setToast] = useToast()
  const features = useFeatures()

  const load = async () => {
    setFailed(false)
    try {
      const [stats, attention, cv, drafts, sugg] = await Promise.all([
        supabase.from('wa_client_stats').select('*').eq('client_id', client.id).maybeSingle(),
        loadAttention(client.id),
        // real conversations only: the Prova tab's test conversations never count (migration 0023)
        realOnly((real) => { const q = supabase.from('wa_conversations').select('created_at').eq('client_id', client.id).gte('created_at', daysAgo(DAYS)).limit(10000); return real ? q.eq('is_test', false) : q }),
        supabase.from('wa_reports').select('id', { count: 'exact', head: true }).eq('client_id', client.id).eq('status', 'draft'),
        // new suggestions from the client portal (migration 0026; none when not run)
        supabase.from('wa_portal_suggestions').select('id', { count: 'exact', head: true }).eq('client_id', client.id).eq('status', 'new'),
      ])
      if (stats.error || cv.error) throw stats.error || cv.error
      setS(stats.data || {})
      setAtt(attention)
      setConvDays((cv.data || []).map((c) => c.created_at))
      setTodo({ drafts: drafts.error ? 0 : drafts.count || 0, suggestions: sugg.error ? 0 : sugg.count || 0 })
    } catch {
      setFailed(true)
    }
  }
  useEffect(() => { load() }, [client.id])

  // never used: no real conversation ever (0027), or none in the last 30 days without it
  const neverUsed = att ? (att.first_conversation_at === undefined ? (s?.conversations_30d ?? 0) === 0 : !att.first_conversation_at) : false

  // conversations per local day; a client live for less than 30 days is shown from its first conversation (min. 7 days)
  const chart = useMemo(() => {
    if (!convDays) return null
    const key = (d) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
    const counts = {}
    for (const c of convDays) { const k = key(new Date(c)); counts[k] = (counts[k] || 0) + 1 }
    let span = DAYS
    if (att?.first_conversation_at) {
      const since = Math.floor((Date.now() - new Date(att.first_conversation_at).getTime()) / 86400000) + 1
      span = Math.min(DAYS, Math.max(7, since))
    }
    const out = []
    for (let i = span - 1; i >= 0; i--) {
      const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() - i)
      out.push({
        key: key(d), value: counts[key(d)] || 0,
        label: d.toLocaleDateString('it-CH', { weekday: 'short', day: 'numeric', month: 'long' }),
        short: d.toLocaleDateString('it-CH', { day: 'numeric', month: 'short' }),
      })
    }
    const total = out.reduce((a, d) => a + d.value, 0)
    return { data: out, span, total, avg: total / span }
  }, [convDays, att?.first_conversation_at])

  if (failed) {
    return (
      <div className="callout danger row between wrap" role="alert">
        <span className="small">Non riesco a caricare i dati della panoramica. Controlla la connessione e riprova.</span>
        <button className="btn sm" onClick={load}>Riprova</button>
      </div>
    )
  }

  const loading = !att || !s
  const gaps = att ? groupQuestions(att.recent_no_answer || []) : []
  const referrals = att ? groupQuestions(att.recent_referrals || []) : []
  const items = att ? [
    att.no_answer > 0 && { tone: 'yellow', n: att.no_answer, text: att.no_answer === 1 ? 'domanda senza contenuto trovato' : 'domande senza contenuto trovato', to: '#lacune', action: 'Vedi le domande' },
    att.referrals > 0 && { tone: 'muted', n: att.referrals, text: att.referrals === 1 ? 'domanda rimandata agli uffici' : 'domande rimandate agli uffici', to: '#uffici', action: 'Vedi le domande' },
    todo.drafts > 0 && { tone: 'yellow', n: todo.drafts, text: todo.drafts === 1 ? 'report in bozza da approvare' : 'report in bozza da approvare', to: `/clients/${client.id}/reports`, action: 'Apri i report' },
    todo.suggestions > 0 && { tone: 'yellow', n: todo.suggestions, text: todo.suggestions === 1 ? 'suggerimento nuovo dal portale cliente' : 'suggerimenti nuovi dal portale cliente', to: `/clients/${client.id}/settings/portal`, action: 'Leggi' },
  ].filter(Boolean) : []

  return (
    <div className="overview">
      <Toast msg={toast} />
      {['crawling', 'mapping'].includes(client.status) && (
        <Link to={`/clients/${client.id}/crawling`} className="callout small row" style={{ gap: 8, textDecoration: 'none', color: 'var(--text)' }}>
          <span className="nav-live" style={{ marginLeft: 0 }} aria-hidden="true" /> Lettura del sito in corso: segui l’avanzamento nella pagina Crawling
        </Link>
      )}

      {/* what needs the agency, before any number */}
      <section className="attention" aria-labelledby="att-title" aria-busy={loading}>
        <h2 id="att-title" className="attention-title">Da vedere</h2>
        {loading ? <p className="attention-quiet">Controllo in corso…</p> : items.length ? (
          <ul className="attention-list">
            {items.map((it) => (
              <li key={it.text}>
                <span className={`attention-n ${it.tone}`}>{fmtInt(it.n)}</span>
                <span className="attention-text">{it.text}{it.to.startsWith('#') ? <span className="muted"> · ultimi {DAYS} giorni</span> : null}</span>
                {it.to.startsWith('#') ? <a className="btn sm" href={it.to}>{it.action}</a> : <Link className="btn sm" to={it.to}>{it.action}</Link>}
              </li>
            ))}
          </ul>
        ) : (
          <p className="attention-quiet">
            {att.questions ? `Niente da vedere: negli ultimi ${DAYS} giorni nessuna domanda è rimasta senza contenuto${att.referrals === null ? '' : ' o è stata rimandata agli uffici'}, e non ci sono report in bozza.` : `Niente da vedere: nessuna domanda dei visitatori negli ultimi ${DAYS} giorni.`}
          </p>
        )}
      </section>

      <CrawlNews client={client} setToast={setToast} compact />

      <div className="grid4">
        <Stat k={`Conversazioni (${DAYS} giorni)`} v={loading ? '–' : fmtInt(att.conversations)} s={loading ? null : delta(att.conversations, att.conversations_prev) || `${fmtInt(s.messages_30d ?? 0)} messaggi`} />
        <Stat k="Domande dei visitatori" v={loading ? '–' : fmtInt(att.questions)} s={loading ? null : delta(att.questions, att.questions_prev)} />
        {features.inbox
          ? <Stat k="Risolte dall’assistente" v={s?.resolution_rate != null ? `${s.resolution_rate}%` : '–'} s="senza passaggio a operatore" />
          : <Stat featured k="Con contenuto trovato" v={loading ? '–' : foundRate(att.questions, att.no_answer)} s={loading ? null : att.questions ? plural(att.no_answer, 'domanda senza contenuto', 'domande senza contenuto') : 'nessuna domanda nel periodo'} />}
        {features.leads
          ? <Stat k="Lead raccolti" v={s?.leads ?? '–'} s={features.inbox ? `${s?.open_escalations ?? 0} conversazioni in attesa` : 'dal widget'} />
          : <Stat k="Rimandate agli uffici" v={loading || att.referrals === null ? '–' : fmtInt(att.referrals)} s={loading || att.referrals === null ? null : att.questions ? `${Math.round((100 * att.referrals) / att.questions)}% delle domande` : 'nessuna domanda nel periodo'} />}
      </div>

      <div className="card">
        <div className="row between wrap" style={{ marginBottom: 14, alignItems: 'baseline', gap: 8 }}>
          <h2 className="card-title" style={{ margin: 0 }}>Conversazioni al giorno</h2>
          {chart && <span className="small muted">
            {chart.span < DAYS ? `Dal primo giorno con conversazioni, ${fmtDate(att.first_conversation_at)}` : `Ultimi ${DAYS} giorni`}
            {chart.total > 0 && <> · media <span className="num">{chart.avg.toLocaleString('it-IT', { maximumFractionDigits: 1 })}</span> al giorno</>}
          </span>}
        </div>
        {chart === null ? <div style={{ height: 200 }} aria-hidden="true" /> : chart.total === 0 ? (
          <p className="small secondary" style={{ margin: 0 }}>{neverUsed ? 'Ancora nessuna conversazione: quando i visitatori iniziano a scrivere, qui vedi l’andamento giorno per giorno.' : `Nessuna conversazione negli ultimi ${DAYS} giorni.`}</p>
        ) : chart.total < 3 ? (
          <p className="small secondary" style={{ margin: 0 }}>{chart.total === 1 ? 'Una conversazione' : `${chart.total} conversazioni`} nel periodo: troppo poche per un grafico. L’andamento compare qui quando i dati aumentano.</p>
        ) : <BarChart data={chart.data} average={chart.avg} />}
      </div>

      <div className="grid2 gaps">
        <QuestionList id="lacune" title="Domande senza contenuto trovato"
          sub="L’assistente non ha trovato la risposta nel sito o nei documenti: sono i contenuti da aggiungere. Compaiono anche nei report."
          groups={gaps} loading={loading} client={client}
          empty={att && !att.questions ? `Nessuna domanda dei visitatori negli ultimi ${DAYS} giorni.` : `Nessuna domanda è rimasta senza contenuto negli ultimi ${DAYS} giorni.`}
          footer={gaps.length > 0 && <Link className="btn sm" to={`/clients/${client.id}/knowledge`}>Aggiungi una risposta nei contenuti</Link>} />
        <QuestionList id="uffici" title="Rimandate agli uffici"
          sub="Risposte che invitano a contattare o raggiungere un ufficio. Se una domanda torna spesso, valuta se aggiungere le informazioni ai contenuti."
          groups={referrals} loading={loading} client={client}
          empty={att?.referrals === null ? 'Il conteggio sarà disponibile dopo il prossimo aggiornamento del database.' : att && !att.questions ? `Nessuna domanda dei visitatori negli ultimi ${DAYS} giorni.` : `Nessuna risposta ha rimandato agli uffici negli ultimi ${DAYS} giorni.`} />
      </div>

      <FaqCard client={client} />

      <LastCrawl client={client} pagesIndexed={s?.pages_indexed} />

      {neverUsed && <InstallCard client={client} setToast={setToast} />}

      {s?.tokens_30d !== undefined && (
        <p className="small muted" style={{ margin: 0 }}>
          Consumi negli ultimi {DAYS} giorni: <span className="num">{fmtInt(s.tokens_30d || 0)}</span> token per le risposte ai visitatori
          {Number(s.test_tokens_30d) > 0 && <>, <span className="num">{fmtInt(s.test_tokens_30d)}</span> per le prove</>}
          {Number(s.faq_tokens_30d) > 0 && <>, <span className="num">{fmtInt(s.faq_tokens_30d)}</span> per il raggruppamento delle domande frequenti</>}.
        </p>
      )}
    </div>
  )
}

/** A short list of questions (grouped when repeated), each opening its latest conversation. */
function QuestionList({ id, title, sub, groups, loading, client, empty, footer }) {
  const [all, setAll] = useState(false)
  const shown = all ? groups : groups.slice(0, 6)
  return (
    <section className="card" id={id} aria-labelledby={`${id}-title`}>
      <h2 className="card-title" id={`${id}-title`}>{title}</h2>
      <p className="card-sub">{sub}</p>
      {loading ? <p className="small muted" style={{ margin: 0 }}>Caricamento…</p> : !groups.length ? (
        <p className="small secondary" style={{ margin: 0 }}>{empty}</p>
      ) : (
        <>
          <ul className="qlist">
            {shown.map((g) => (
              <li key={g.conversation_id + g.created_at}>
                <Link to={`/clients/${client.id}/conversations?c=${g.conversation_id}`} className="qlist-link">
                  <span className="qlist-text">{g.text}</span>
                  <span className="qlist-meta num">{g.count > 1 ? `${g.count} volte · ultima ` : ''}{fmtDateTime(g.created_at)}</span>
                </Link>
              </li>
            ))}
          </ul>
          <div className="row wrap" style={{ gap: 8, marginTop: 12 }}>
            {groups.length > 6 && <button type="button" className="btn sm ghost" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Mostra meno' : `Mostra tutte (${groups.length})`}</button>}
            {footer}
          </div>
        </>
      )}
    </section>
  )
}

/** Only until the assistant has its first real conversation: how to put it on the site (always in Impostazioni). */
function InstallCard({ client, setToast }) {
  const embed = widgetSnippet(client.slug)
  const copy = async () => { try { await navigator.clipboard.writeText(embed); setToast('Codice copiato') } catch { setToast('Copia non riuscita: seleziona il testo e copialo') } }
  return (
    <section className="card" aria-labelledby="install-title">
      <h2 className="card-title" id="install-title">L’assistente non ha ancora ricevuto domande</h2>
      <p className="card-sub">Per metterlo sul sito, inserisci questo codice prima di <span className="mono">&lt;/body&gt;</span> in ogni pagina. Lo ritrovi sempre in Impostazioni.</p>
      <div className="code">{embed}</div>
      <div className="row wrap" style={{ marginTop: 12 }}>
        <button className="btn sm" onClick={copy}>Copia il codice</button>
        <a className="btn sm ghost" href={standaloneUrl(client.slug)} target="_blank" rel="noopener">Apri la pagina chat</a>
      </div>
    </section>
  )
}
