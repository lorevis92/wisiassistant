import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase, realOnly } from '../../lib/supabase'
import { Stat, EmptyState, useToast, Toast } from '../../components/ui'
import BarChart from '../../components/BarChart'
import LastCrawl from '../../components/LastCrawl'
import CrawlNews from '../../components/CrawlNews'
import FaqCard from '../../components/FaqCard'
import { modelLabel } from '../../lib/models'
import { daysAgo, fmtDateTime } from '../../lib/utils'
import { standaloneUrl, widgetSnippet } from '../../lib/brand'
import { useFeatures, handoffActive } from '../../lib/features'

const DAYS = 30

export default function Overview({ client }) {
  const [s, setS] = useState(null)
  const [unanswered, setUnanswered] = useState([])
  const [convDays, setConvDays] = useState(null)
  const [answered, setAnswered] = useState(null) // { total, missing } user questions, last 30 days
  const [toast, setToast] = useToast()
  const features = useFeatures()

  useEffect(() => {
    (async () => {
      const { data } = await supabase.from('wa_client_stats').select('*').eq('client_id', client.id).maybeSingle()
      setS(data || {})
      const since = daysAgo(DAYS)
      // real conversations only: the Prova tab's test conversations never count (migration 0023)
      const { data: cv } = await realOnly((real) => { const q = supabase.from('wa_conversations').select('created_at').eq('client_id', client.id).gte('created_at', since).limit(10000); return real ? q.eq('is_test', false) : q })
      setConvDays((cv || []).map((c) => c.created_at))
      const { data: un } = await realOnly((real) => {
        const q = supabase.from('wa_messages')
          .select(real ? 'content, created_at, conversation:wa_conversations!inner(client_id, is_test)' : 'content, created_at, conversation:wa_conversations!inner(client_id)')
          .eq('role', 'user').eq('no_answer', true).eq('conversation.client_id', client.id).gte('created_at', since)
          .order('created_at', { ascending: false }).limit(8)
        return real ? q.eq('conversation.is_test', false) : q
      })
      setUnanswered(un || [])
      const count = (only) => realOnly((real) => {
        let q = supabase.from('wa_messages').select(real ? 'id, conversation:wa_conversations!inner(client_id, is_test)' : 'id, conversation:wa_conversations!inner(client_id)', { count: 'exact', head: true })
          .eq('role', 'user').eq('conversation.client_id', client.id).gte('created_at', since)
        if (only) q = q.eq('no_answer', true)
        return real ? q.eq('conversation.is_test', false) : q
      }).then((r) => r.count ?? 0)
      const [total, missing] = await Promise.all([count(false), count(true)])
      setAnswered({ total, missing })
    })()
  }, [client.id])

  // conversations per local day, last 30 days (oldest first)
  const series = useMemo(() => {
    if (!convDays) return null
    const key = (d) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
    const counts = {}
    for (const c of convDays) { const k = key(new Date(c)); counts[k] = (counts[k] || 0) + 1 }
    const out = []
    for (let i = DAYS - 1; i >= 0; i--) {
      const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() - i)
      out.push({
        key: key(d), value: counts[key(d)] || 0,
        label: d.toLocaleDateString('it-CH', { weekday: 'short', day: 'numeric', month: 'long' }),
        short: d.toLocaleDateString('it-CH', { day: 'numeric', month: 'short' }),
      })
    }
    return out
  }, [convDays])

  const embed = widgetSnippet(client.slug)
  const copy = async () => { try { await navigator.clipboard.writeText(embed); setToast('Snippet copiato') } catch { setToast('Copia non riuscita: seleziona il testo e copialo') } }

  return (
    <div className="col" style={{ gap: 16 }}>
      <Toast msg={toast} />
      {['crawling', 'mapping'].includes(client.status) && (
        <Link to={`/clients/${client.id}/crawling`} className="callout small row" style={{ gap: 8, textDecoration: 'none', color: 'var(--text)' }}>
          <span className="nav-live" style={{ marginLeft: 0 }} aria-hidden="true" /> Crawling in corso: segui l’avanzamento nella pagina Crawling
        </Link>
      )}
      <CrawlNews client={client} setToast={setToast} compact />
      <div className="grid4">
        <Stat k="Pagine indicizzate" v={s?.pages_indexed ?? '–'} s={client.last_crawl_at ? `Contenuti aggiornati il ${fmtDateTime(client.last_crawl_at)}` : `${s?.chunks ?? 0} sezioni di testo`} />
        <Stat k="Conversazioni (30 giorni)" v={s?.conversations_30d ?? '–'} s={`${s?.messages_30d ?? 0} messaggi`} />
        {features.inbox
          ? <Stat k="Risolte dall’assistente" v={s?.resolution_rate != null ? `${s.resolution_rate}%` : '–'} s="senza passaggio a operatore" />
          : <Stat k="Domande con risposta" v={answered?.total ? `${Math.round(100 * (1 - answered.missing / answered.total))}%` : '–'} s={`${answered?.total ?? 0} domande negli ultimi 30 giorni`} />}
        {features.leads
          ? <Stat k="Lead raccolti" v={s?.leads ?? '–'} s={features.inbox ? `${s?.open_escalations ?? 0} conversazioni in attesa` : 'dal widget'} />
          : <Stat k="Domande senza risposta" v={answered ? answered.missing : '–'} s="ultimi 30 giorni: contenuti da aggiungere" />}
      </div>
      {s?.tokens_30d !== undefined && (
        <div className="small muted" style={{ marginTop: -6 }}>
          Token usati negli ultimi 30 giorni: <span className="num">{Number(s.tokens_30d || 0).toLocaleString('it-IT')}</span> dai visitatori
          {Number(s.test_tokens_30d) > 0 && <> · <span className="num">{Number(s.test_tokens_30d).toLocaleString('it-IT')}</span> per le prove (scheda Prova), conteggiati a parte</>}
          {Number(s.faq_tokens_30d) > 0 && <> · <span className="num">{Number(s.faq_tokens_30d).toLocaleString('it-IT')}</span> per il raggruppamento delle domande frequenti</>}
        </div>
      )}

      <div className="card glow">
        <div className="row between wrap" style={{ marginBottom: 14, alignItems: 'baseline' }}>
          <div className="card-title" style={{ margin: 0 }}>Conversazioni al giorno</div>
          <span className="small muted">Ultimi {DAYS} giorni</span>
        </div>
        {series === null ? <div style={{ height: 200 }} /> : series.every((d) => !d.value) ? (
          <EmptyState icon="chart" title="Nessuna conversazione negli ultimi 30 giorni">
            Appena i visitatori iniziano a scrivere all’assistente, qui vedi l’andamento giorno per giorno.
          </EmptyState>
        ) : <BarChart data={series} />}
      </div>

      <div className="grid2">
        <FaqCard client={client} />
        <div className="card">
          <div className="card-title">Domande senza risposta</div>
          <p className="card-sub">Cosa manca sul sito o nei documenti del cliente. Compare anche nei report periodici.</p>
          {unanswered.length === 0 ? <EmptyState icon="chat" title="Nessuna domanda senza risposta">L’assistente ha trovato una risposta a tutto, negli ultimi 30 giorni.</EmptyState> : (
            <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {unanswered.map((m, i) => (
                <li key={i} style={{ padding: '10px 0', borderTop: i ? '1px solid var(--border)' : 'none' }}>
                  <div className="small">{m.content}</div>
                  <div className="small muted num" style={{ marginTop: 2 }}>{fmtDateTime(m.created_at)}</div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <LastCrawl client={client} />

      <div className="grid2">
        <div className="card">
          <div className="card-title">Incolla l’assistente nel sito</div>
          <p className="card-sub">Inserisci questo codice prima di <span className="mono">&lt;/body&gt;</span> in ogni pagina del sito.</p>
          <div className="code">{embed}</div>
          <div className="row wrap" style={{ marginTop: 12 }}>
            <button className="btn sm primary" onClick={copy}>Copia snippet</button>
            <a className="btn sm" href={standaloneUrl(client.slug)} target="_blank" rel="noopener">Apri la pagina chat</a>
          </div>
          <div className="hint">Funziona su qualsiasi sito, a meno che tu non limiti i domini in Impostazioni.</div>
        </div>
        <div className="card">
          <div className="card-title">Configurazione</div>
          <dl className="kv">
            <dt>Modello</dt><dd>{modelLabel(client.model)}</dd>
            <dt>Canali</dt><dd>{(client.channels || ['web']).join(', ')}</dd>
            <dt>Lingua</dt><dd>{client.language || 'auto'}</dd>
            {handoffActive(client, features) && <><dt>Email operatore</dt><dd className="mono">{client.escalation_email || '–'}</dd></>}
            <dt>Soglia di confidenza</dt><dd className="num">{client.confidence_threshold ?? 0.35}</dd>
            <dt>Ultimo aggiornamento dei contenuti</dt><dd className="num">{client.last_crawl_at ? fmtDateTime(client.last_crawl_at) : '–'}</dd>
            <dt>Aggiornamento automatico</dt><dd>{{ none: 'Spento', daily: 'Giornaliero', weekly: 'Settimanale', monthly: 'Mensile' }[client.recrawl_frequency || 'none'] || client.recrawl_frequency}{client.last_recrawl_status === 'review' ? ' · ultimo da verificare' : ''}</dd>
          </dl>
          <Link className="btn sm" to={`/clients/${client.id}/settings`} style={{ marginTop: 14 }}>Modifica impostazioni</Link>
          <style>{`.kv{display:grid;grid-template-columns:minmax(120px,auto) 1fr;gap:10px 18px;margin:0;font-size:var(--fs-sm)}.kv dt{color:var(--textSecondary)}.kv dd{margin:0;font-weight:500}`}</style>
        </div>
      </div>
    </div>
  )
}
