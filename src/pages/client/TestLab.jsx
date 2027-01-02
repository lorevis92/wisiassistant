import { useEffect, useRef, useState } from 'react'
import { supabase, FUNCTIONS_URL, SUPABASE_ANON_KEY } from '../../lib/supabase'
import { mountChat, streamMessage } from '../../../widget/chat-ui.js'
import RetrievalDetails from '../../components/RetrievalDetails'
import TestQuestions from './TestQuestions'
import { MODELS, modelKey, modelLabel } from '../../lib/models'
import { useFeatures } from '../../lib/features'

/**
 * "Prova" tab: a real chat with the client's assistant (same component, streaming, links and microphone as the widget)
 * plus the automatic test questions in a second view.
 *  - every conversation here is a TEST conversation (chat function, message + test: true; is_test, migration 0023):
 *    never in statistics, reports, Inbox, frequent questions or visitor limits; deleted after 30 days
 *  - options: a model to try (only for these answers, the client's settings do not change) and a simulated channel
 *    (nothing is sent to Telegram / WhatsApp)
 *  - click an assistant answer: below the chat, how it was built (search query, pages and fragments with scores,
 *    sources used, model, timings, today's date, source dates); click again to close, another answer to switch
 */
const SIM_CHANNELS = [
  { id: 'web', label: 'Sito (widget)' },
  { id: 'telegram', label: 'Telegram (simulato)' },
  { id: 'whatsapp', label: 'WhatsApp (simulato)' },
]

export default function TestLab({ client }) {
  const [view, setView] = useState('chat') // chat | tests
  return (
    <div className="col" style={{ gap: 12 }}>
      <div className="row between wrap" style={{ gap: 8 }}>
        <div className="tabs" role="tablist" aria-label="Vista della prova">
          <button type="button" role="tab" aria-selected={view === 'chat'} className={`tab ${view === 'chat' ? 'active' : ''}`} onClick={() => setView('chat')}>Chat</button>
          <button type="button" role="tab" aria-selected={view === 'tests'} className={`tab ${view === 'tests' ? 'active' : ''}`} onClick={() => setView('tests')}>Test automatici</button>
        </div>
        <span className="small muted">Le prove non contano nelle statistiche, nei report e nelle conversazioni dei visitatori, e si cancellano dopo 30 giorni.</span>
      </div>
      {view === 'chat' ? <TestChat client={client} /> : <TestQuestions client={client} />}
    </div>
  )
}

function TestChat({ client }) {
  const features = useFeatures()
  const host = useRef(null)
  const chat = useRef(null)
  const panel = useRef(null)
  const modelRef = useRef('')
  const [model, setModel] = useState('') // '' = the client's model
  const [channel, setChannel] = useState('web')
  const [picked, setPicked] = useState(null) // assistant message id
  const [detail, setDetail] = useState(null) // { id, retrieval, sources, model, tokens… } | { id, loading } | { id, error }
  modelRef.current = model

  // the chat component, mounted again when the simulated channel changes (a new conversation starts)
  useEffect(() => {
    if (!host.current) return
    const headers = async () => {
      const { data: { session } } = await supabase.auth.getSession()
      return { 'Content-Type': 'application/json', apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${session?.access_token || SUPABASE_ANON_KEY}` }
    }
    const extra = () => ({ test: true, ...(modelRef.current ? { test_model: modelRef.current } : {}) })
    const url = `${FUNCTIONS_URL}/chat`
    const api = async (body) => {
      const r = await fetch(url, { method: 'POST', headers: await headers(), body: JSON.stringify({ ...body, ...(body.mode === 'message' ? extra() : ['cart', 'order'].includes(body.mode) ? { test: true } : {}) }) })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) throw Object.assign(new Error(j.error || 'Errore'), { status: r.status })
      return j
    }
    api.stream = async (body, handlers) => streamMessage(url, await headers(), { ...body, ...extra() }, handlers)
    const widget = { ...(client.widget || {}), lead_capture: 'off', teaser_text: '', teaser_delay: 0 }
    chat.current = mountChat(host.current, {
      cfg: { name: client.name, widget, features }, api, slug: client.slug, mode: 'page', channel,
      storageKey: `test-${client.id}-${channel}`,
      onAnswerClick: (id) => setPicked(id),
    })
    return () => { chat.current?.destroy(); chat.current = null; setPicked(null) }
  }, [client.id, channel, features?.inbox, features?.leads])

  // details of the selected answer (stored right after it is shown: a few retries)
  useEffect(() => {
    if (!picked) { setDetail(null); return }
    let off = false
    setDetail({ id: picked, loading: true })
    ;(async () => {
      for (let i = 0; i < 8 && !off; i++) {
        const { data, error } = await supabase.from('wa_messages').select('id,retrieval,sources,model,tokens_in,tokens_out,created_at').eq('id', picked).maybeSingle()
        if (off) return
        if (error) { setDetail({ id: picked, error: error.message }); return }
        if (data) { setDetail({ id: picked, ...data }); return }
        await new Promise((r) => setTimeout(r, 700))
      }
      if (!off) setDetail({ id: picked, error: 'Dati non ancora disponibili: riprova tra un istante.' })
    })()
    return () => { off = true }
  }, [picked])
  useEffect(() => {
    if (detail && !detail.loading) setTimeout(() => panel.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60)
  }, [detail?.id, detail?.loading])

  const others = MODELS.map(modelKey).filter((k) => k !== client.model)
  return (
    <>
      <div className="card tight row wrap" style={{ gap: 10, alignItems: 'flex-end' }}>
        <div className="field" style={{ margin: 0 }}>
          <label className="label" htmlFor="test-model">Modello da provare</label>
          <select id="test-model" className="select" value={model} onChange={(e) => setModel(e.target.value)}>
            <option value="">Quello del cliente ({modelLabel(client.model)})</option>
            {others.map((k) => <option key={k} value={k}>{modelLabel(k)}</option>)}
          </select>
        </div>
        <div className="field" style={{ margin: 0 }}>
          <label className="label" htmlFor="test-channel">Canale simulato</label>
          <select id="test-channel" className="select" value={channel} onChange={(e) => setChannel(e.target.value)}>
            {SIM_CHANNELS.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
        </div>
        <button type="button" className="btn" style={{ marginLeft: 'auto' }} onClick={() => chat.current?.restart()}>Nuova conversazione</button>
        <div className="hint" style={{ flexBasis: '100%', margin: 0 }}>
          {model ? `Le prossime risposte usano ${modelLabel(model)}: le impostazioni del cliente non cambiano. ` : ''}
          {channel !== 'web' ? 'Canale simulato: la conversazione è registrata come di quel canale, ma nulla viene inviato. ' : ''}
          Clicca una risposta dell’assistente per vedere come è stata costruita.
        </div>
      </div>
      <div ref={host} className="test-chat" style={{ height: 'min(76vh, 860px)', minHeight: 440, borderRadius: 'var(--r-card)', overflow: 'hidden', border: '1px solid var(--border)' }} />
      {detail && (
        <div ref={panel} className="card" style={{ scrollMarginTop: 16 }}>
          <div className="row between wrap" style={{ gap: 8 }}>
            <div className="card-title" style={{ margin: 0 }}>Come è stata costruita questa risposta</div>
            <button type="button" className="btn sm ghost" onClick={() => { setPicked(null); chat.current?.unpick() }}>Chiudi</button>
          </div>
          {detail.loading && <div className="empty">Caricamento…</div>}
          {detail.error && <div className="callout warn small" role="alert">{detail.error}</div>}
          {!detail.loading && !detail.error && (
            <>
              <div className="small secondary" style={{ margin: '4px 0 8px' }}>
                {detail.model ? `Modello ${modelLabel(detail.model)}` : ''}{detail.tokens_in ? ` · ${detail.tokens_in} token in ingresso, ${detail.tokens_out || 0} in uscita (conteggiati come prove)` : ''}
              </div>
              {detail.retrieval || detail.sources?.length
                ? <RetrievalDetails retrieval={detail.retrieval} sources={detail.sources} alwaysOpen />
                : <div className="small secondary">Per questa risposta non ci sono dettagli di ricerca (per esempio un messaggio dell’operatore).</div>}
            </>
          )}
        </div>
      )}
    </>
  )
}
