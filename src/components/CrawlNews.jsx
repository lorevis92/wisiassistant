import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase, fetchAll } from '../lib/supabase'
import { fmtDateTime } from '../lib/utils'
import { excludeForever } from '../lib/crawlExclusions'

/**
 * "Novità dall'ultimo aggiornamento": pages that an automatic re-crawl found on the site and added by itself to the
 * knowledge base, since the client last marked them as seen (wa_clients.news_seen_at). Each one can be deleted and
 * excluded for good with one click; "Segna come viste" resets the counter. Hidden when there is nothing new (or
 * before migration 0025). `compact` = Overview version (first 5, link to the Crawling page).
 */
export default function CrawlNews({ client, setToast, compact = false, onChange }) {
  const [rows, setRows] = useState(null)
  const [busy, setBusy] = useState('')
  const [showAll, setShowAll] = useState(false)

  const load = async () => {
    const { data, error } = await fetchAll(() => {
      let q = supabase.from('wa_pages').select('id,url,title,auto_added_at,chunk_count').eq('client_id', client.id).eq('kind', 'page')
        .not('auto_added_at', 'is', null).eq('enabled', true)
      if (client.news_seen_at) q = q.gt('auto_added_at', client.news_seen_at)
      return q.order('auto_added_at', { ascending: false }).order('id')
    })
    setRows(error ? [] : data || [])
  }
  useEffect(() => { load() }, [client.id, client.news_seen_at])
  useEffect(() => {
    const ch = supabase.channel(`news-${client.id}-${compact ? 'c' : 'f'}`)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'wa_crawl_jobs', filter: `client_id=eq.${client.id}` }, (p) => { if (p.new?.status === 'done') load() })
      .subscribe()
    return () => { supabase.removeChannel(ch) }
  }, [client.id, client.news_seen_at])

  if (!rows || !rows.length) return null

  const markSeen = async () => {
    setBusy('seen')
    const { error } = await supabase.from('wa_clients').update({ news_seen_at: new Date().toISOString() }).eq('id', client.id)
    setBusy('')
    if (error) return setToast?.(error.message)
    setRows([]); onChange?.()
  }
  const drop = async (p) => {
    setBusy(p.id)
    try {
      await excludeForever(client.id, [p], 'news')
      setRows((r) => r.filter((x) => x.id !== p.id))
      setToast?.('Pagina eliminata: non verrà più indicizzata. Puoi ripristinarla da “Pagine escluse” nella pagina Crawling.')
    } catch (e) { setToast?.(e.message) }
    setBusy('')
  }

  const limit = compact ? 5 : showAll ? rows.length : 25
  return (
    <div className="card news-card" aria-live="polite">
      <div className="row between wrap" style={{ gap: 8, marginBottom: 10 }}>
        <div className="row wrap" style={{ gap: 8 }}>
          <div className="card-title" style={{ margin: 0 }}>Novità dall’ultimo aggiornamento</div>
          <span className="badge news-count" aria-label={`${rows.length} pagine nuove`}>{rows.length}</span>
        </div>
        <span className="row wrap" style={{ gap: 6 }}>
          {compact && <Link className="btn sm" to={`/clients/${client.id}/crawling`}>Vedi tutte</Link>}
          <button type="button" className="btn sm" disabled={busy === 'seen'} onClick={markSeen}>{busy === 'seen' ? 'Salvo…' : 'Segna come viste'}</button>
        </span>
      </div>
      <p className="small secondary" style={{ margin: '0 0 10px' }}>
        Pagine nuove trovate sul sito dall’aggiornamento automatico e già aggiunte alla base di conoscenza. Se una non serve,
        eliminala: non verrà più indicizzata.
      </p>
      <ul className="news-list">
        {rows.slice(0, limit).map((p) => (
          <li key={p.id}>
            <div className="news-main">
              <a className="mono truncate" href={p.url} target="_blank" rel="noopener" title={p.url}>{p.url.replace(/^https?:\/\/[^/]+/, '') || '/'}</a>
              <div className="small secondary truncate">{p.title || ''}</div>
            </div>
            <span className="small secondary nowrap">{fmtDateTime(p.auto_added_at)}</span>
            <button type="button" className="btn sm danger" disabled={busy === p.id} onClick={() => drop(p)} title="Elimina la pagina dalla base di conoscenza ed escludila dai prossimi aggiornamenti">
              {busy === p.id ? 'Elimino…' : 'Elimina e non reindicizzare più'}
            </button>
          </li>
        ))}
      </ul>
      {rows.length > limit && !compact && <button type="button" className="btn sm ghost" style={{ marginTop: 8 }} onClick={() => setShowAll(true)}>Mostra tutte ({rows.length})</button>}
      {rows.length > limit && compact && <div className="small secondary" style={{ marginTop: 8 }}>e altre {rows.length - limit} nella pagina Crawling</div>}
    </div>
  )
}
