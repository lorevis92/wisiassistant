import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase, fetchAll } from '../lib/supabase'
import { fmtDateTime } from '../lib/utils'
import { excludeForever } from '../lib/crawlExclusions'
import { clientSources, sourceOf, sourceName, shortUrl } from '../lib/sources'

/**
 * "Novità dall'ultimo aggiornamento": pages that an automatic re-crawl found on the site and added by itself to the
 * knowledge base, since the client last marked them as seen (wa_clients.news_seen_at). On the Crawling page each one
 * can be deleted and excluded for good, after an inline confirmation (the page and its text are deleted: no undo);
 * "Segna come viste" resets the counter. Hidden when there is nothing new (or before migration 0025).
 * `compact` = Overview version: read-only, first 5, link to the Crawling page where they are reviewed.
 */
export default function CrawlNews({ client, setToast, compact = false, onChange }) {
  const [rows, setRows] = useState(null)
  const [busy, setBusy] = useState('')
  const [showAll, setShowAll] = useState(false)
  const [asking, setAsking] = useState('') // page id waiting for the delete confirmation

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
    if (error) return setToast?.('Non sono riuscito a segnarle come viste. Riprova tra poco.')
    setRows([]); onChange?.()
  }
  const drop = async (p) => {
    setBusy(p.id)
    try {
      await excludeForever(client.id, [p], 'news')
      setRows((r) => r.filter((x) => x.id !== p.id))
      setToast?.('Pagina eliminata ed esclusa dai prossimi aggiornamenti. Per farla tornare, toglila da “Pagine escluse”, in questa pagina.')
    } catch (e) {
      setToast?.(/migrazione/.test(e.message) ? e.message : 'Non sono riuscito a eliminare la pagina: nulla è cambiato. Riprova tra poco.')
    }
    setBusy(''); setAsking('')
  }

  // several sources: each new page says which site it comes from
  const sources = clientSources(client)
  const multi = sources.length > 1
  const bySite = multi ? sources.map((x) => [x, rows.filter((p) => sourceOf(p.url, sources).id === x.id).length]).filter(([, n]) => n) : []
  const limit = compact ? 5 : showAll ? rows.length : 25
  return (
    <section className="card news-card" aria-labelledby={`news-title-${compact ? 'c' : 'f'}`}>
      <div className="row between wrap" style={{ gap: 8, marginBottom: 10 }}>
        <div className="row wrap" style={{ gap: 8 }}>
          <h2 className="card-title" id={`news-title-${compact ? 'c' : 'f'}`} style={{ margin: 0 }}>Novità dall’ultimo aggiornamento</h2>
          <span className="badge news-count" aria-live="polite" aria-label={rows.length === 1 ? '1 pagina nuova' : `${rows.length} pagine nuove`}>{rows.length}</span>
        </div>
        <span className="row wrap" style={{ gap: 6 }}>
          {compact ? <Link className="btn sm" to={`/clients/${client.id}/crawling`}>Rivedile nella pagina Crawling</Link>
            : <button type="button" className="btn sm" disabled={busy === 'seen'} onClick={markSeen}>{busy === 'seen' ? 'Salvo…' : 'Segna come viste'}</button>}
        </span>
      </div>
      <p className="small secondary" style={{ margin: '0 0 10px' }}>
        Pagine nuove trovate sul sito dall’aggiornamento automatico e già aggiunte ai contenuti dell’assistente.
        {compact ? ' Se una non serve, puoi escluderla nella pagina Crawling.' : ' Se una non serve, escludila: viene eliminata e non sarà più indicizzata.'}
        {bySite.length > 0 && <> Da: {bySite.map(([x, n], i) => <span key={x.id}>{i ? ' · ' : ''}<b>{sourceName(x)}</b> {n}</span>)}.</>}
      </p>
      <ul className="news-list">
        {rows.slice(0, limit).map((p) => (
          <li key={p.id}>
            <div className="news-main">
              <a className="mono truncate" href={p.url} target="_blank" rel="noopener" title={p.url}>{multi ? shortUrl(p.url) : p.url.replace(/^https?:\/\/[^/]+/, '') || '/'}</a>
              <div className="small secondary truncate">{multi ? <><span className="badge muted">{sourceName(sourceOf(p.url, sources))}</span>{' '}</> : null}{p.title || ''}</div>
            </div>
            <span className="small secondary nowrap">{fmtDateTime(p.auto_added_at)}</span>
            {!compact && (asking === p.id ? (
              <span className="news-confirm" role="group" aria-label="Conferma esclusione">
                <span className="small">Eliminarla ed escluderla?</span>
                <button type="button" className="btn sm ghost" onClick={() => setAsking('')} disabled={busy === p.id}>Annulla</button>
                <button type="button" className="btn sm danger-solid" onClick={() => drop(p)} disabled={busy === p.id}>{busy === p.id ? 'Elimino…' : 'Elimina ed escludi'}</button>
              </span>
            ) : (
              <button type="button" className="btn sm danger" onClick={() => setAsking(p.id)} disabled={!!busy} aria-label={`Escludi ${p.url.replace(/^https?:\/\/[^/]+/, '') || '/'}`}>
                Escludi
              </button>
            ))}
          </li>
        ))}
      </ul>
      {rows.length > limit && !compact && <button type="button" className="btn sm ghost" style={{ marginTop: 8 }} onClick={() => setShowAll(true)}>Mostra tutte ({rows.length})</button>}
      {rows.length > limit && compact && <div className="small secondary" style={{ marginTop: 8 }}>e altre {rows.length - limit} nella pagina Crawling</div>}
    </section>
  )
}
