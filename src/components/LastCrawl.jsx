import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { StatusBadge } from './ui'
import { fmtDateTime } from '../lib/utils'
import { jobOutcome } from '../lib/crawlErrors'
import { JobOutcomeBadge, JobMessage, TechDetails } from './CrawlErrors'

const BASE = 'id,status,trigger,created_at,started_at,finished_at,total_count,done_count,error_count,new_count,updated_count,unchanged_count,removed_count,error,current_url'
const EXTRA = ',empty_count,duration_s,resumed_count' // migration 0015
const ACTIVE = ['queued', 'mapping', 'running', 'paused']
const TRIGGER = { manual: 'pagine scelte a mano', scheduled: 'automatico', manual_recrawl: 'avviato a mano' }

/** Working time of a job: measured by the crawler (pauses for restarts excluded), else start → end. */
export function jobDuration(j) {
  let s = j?.duration_s
  if (s == null && j?.started_at && j?.finished_at) s = Math.round((new Date(j.finished_at) - new Date(j.started_at)) / 1000)
  if (s == null || s < 0) return '–'
  if (s < 60) return `${s} s`
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min`
  return `${Math.floor(m / 60)} h ${m % 60 ? `${m % 60} min` : ''}`.trim()
}

async function latest(clientId, statuses) {
  const q = (cols) => supabase.from('wa_crawl_jobs').select(cols).eq('client_id', clientId).in('status', statuses)
    .order('created_at', { ascending: false }).limit(1).maybeSingle()
  let { data, error } = await q(BASE + EXTRA)
  if (error) ({ data } = await q(BASE))
  return data || null
}

/**
 * Outcome of the client's last finished crawl (new, updated, unchanged, removed, errors, duration) + live progress.
 * `compact`: one quiet line for the foot of the Panoramica (date, pages indexed, link to the Crawling page).
 */
export default function LastCrawl({ client, pagesIndexed, compact = false }) {
  const [last, setLast] = useState(undefined)
  const [active, setActive] = useState(null)
  const [ownIndexed, setOwnIndexed] = useState(null) // when the page does not pass pagesIndexed (Crawling)

  const load = async () => {
    const [done, run, st] = await Promise.all([
      latest(client.id, ['done', 'error', 'review']), latest(client.id, ACTIVE),
      pagesIndexed === undefined ? supabase.from('wa_client_stats').select('pages_indexed').eq('client_id', client.id).maybeSingle() : null,
    ])
    setLast(done); setActive(run)
    if (st && !st.error) setOwnIndexed(st.data?.pages_indexed ?? null)
  }
  useEffect(() => { load() }, [client.id])
  useEffect(() => {
    const ch = supabase.channel(`last-crawl-${client.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'wa_crawl_jobs', filter: `client_id=eq.${client.id}` }, (p) => {
        if (ACTIVE.includes(p.new?.status)) setActive(p.new)
        else load()
      }).subscribe()
    return () => { supabase.removeChannel(ch) }
  }, [client.id])

  if (last === undefined) return null
  if (pagesIndexed === undefined) pagesIndexed = ownIndexed
  const indexed = pagesIndexed == null ? '' : pagesIndexed === 1 ? '1 pagina indicizzata' : `${pagesIndexed} pagine indicizzate`
  if (compact) {
    return (
      <span className="last-crawl-line">
        {active ? <>Lettura del sito in corso · </> : last ? <>Contenuti aggiornati il {fmtDateTime(last.finished_at || last.started_at || last.created_at)} · </> : <>Il sito non è ancora stato letto · </>}
        {indexed && <>{indexed} · </>}
        <Link to={`/clients/${client.id}/crawling`}>Pagine e storico</Link>
      </span>
    )
  }
  // pages read in the last update that are not indexed now: say why, so the two numbers add up
  const read = last ? (last.new_count || 0) + (last.updated_count || 0) + (last.unchanged_count || 0) : 0
  const notIndexed = pagesIndexed != null && read > pagesIndexed ? read - pagesIndexed : 0
  const items = last ? [
    ['Nuove', last.new_count],
    ['Aggiornate', last.updated_count],
    ['Invariate', last.unchanged_count],
    ['Rimosse', last.removed_count],
    ['Da controllare', last.error_count, last.error_count > 0 && jobOutcome(last).kind === 'error'],
    ['Durata', jobDuration(last)],
  ] : []

  return (
    <div className="card last-crawl">
      <div className="row between wrap" style={{ gap: 8 }}>
        <h2 className="card-title" style={{ margin: 0 }}>Ultimo aggiornamento dei contenuti</h2>
        {last && (
          <span className="row small secondary" style={{ gap: 8 }}>
            {fmtDateTime(last.finished_at || last.started_at || last.created_at)} · {TRIGGER[last.trigger] || 'manuale'}
            <JobOutcomeBadge job={last} />
          </span>
        )}
      </div>
      {active && (
        <div className="small secondary" style={{ marginTop: 10 }}>
          <StatusBadge status={active.status === 'mapping' ? 'mapping' : 'crawling'} /> In corso: <span className="num">{(active.done_count || 0) + (active.error_count || 0)}/{active.total_count || '…'}</span> pagine
          {active.status === 'running' && <> · {active.new_count || 0} nuove · {active.updated_count || 0} aggiornate · {active.unchanged_count || 0} invariate</>}
        </div>
      )}
      {!last ? (
        <p className="small secondary" style={{ margin: '10px 0 0' }}>Il sito non è ancora stato letto: avvia la prima lettura dalla pagina Crawling.</p>
      ) : (
        <>
          <dl className="crawl-stats">
            {items.map(([k, v, bad]) => (
              <div key={k}><dt>{k}</dt><dd className={bad ? 'bad' : ''}>{v ?? 0}</dd></div>
            ))}
          </dl>
          {(last.empty_count > 0 || last.resumed_count > 0) && (
            <div className="small muted" style={{ marginTop: 8 }}>
              {last.empty_count > 0 && <>{last.empty_count === 1 ? '1 pagina senza contenuto da indicizzare' : `${last.empty_count} pagine senza contenuto da indicizzare`}. </>}
              {last.resumed_count > 0 && <>Ripreso {last.resumed_count === 1 ? 'una volta' : `${last.resumed_count} volte`} dopo un riavvio del servizio di lettura, dal punto in cui era arrivato.</>}
            </div>
          )}
          {notIndexed > 0 && (
            <div className="small muted" style={{ marginTop: 8 }}>
              Lette {read} pagine, indicizzate {pagesIndexed}: {notIndexed === 1 ? 'una pagina non è indicizzata perché' : `${notIndexed} pagine non sono indicizzate perché`} senza testo utile, escluse o disattivate dopo la lettura.
            </div>
          )}
          {last.error && (jobOutcome(last).legacy ? <TechDetails tech={last.error} />
            : <JobMessage msg={last.error} style={{ marginTop: 8 }} color={last.status === 'error' ? 'var(--danger)' : 'var(--yellow)'} />)}
        </>
      )}
      <div className="row between wrap small" style={{ gap: 8, marginTop: 12 }}>
        <span className="secondary">{indexed ? `${indexed} in tutto` : ''}</span>
        <Link to={`/clients/${client.id}/crawling`}>Pagine e storico</Link>
      </div>
    </div>
  )
}
