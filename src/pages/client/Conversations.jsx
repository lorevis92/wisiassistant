import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { supabase, realOnly } from '../../lib/supabase'
import { StatusBadge, Toast, useToast, EmptyState, Spinner } from '../../components/ui'
import { useAuth } from '../../lib/auth'
import ChatThread from '../../components/ChatThread'
import { daysAgo, fmtDateTime, todayIso } from '../../lib/utils'
import { exportConversationsPdf } from '../../lib/pdf'
import { CHANNELS } from '../../lib/models'
import { useFeatures } from '../../lib/features'

export default function Conversations({ client }) {
  const { isOrgAdmin } = useAuth()
  const [from, setFrom] = useState(daysAgo(30))
  const [to, setTo] = useState(todayIso())
  const [channel, setChannel] = useState('')
  const [status, setStatus] = useState('')
  const [kind, setKind] = useState('real') // real | test (Prova tab conversations, migration 0023)
  const features = useFeatures()
  const [list, setList] = useState(null)
  const [active, setActive] = useState(null)
  const [messages, setMessages] = useState([])
  const [toast, setToast] = useToast()
  const [exporting, setExporting] = useState(false)
  // ?c=<conversation id> (from the home's frequent questions): open that conversation, widening the dates if needed
  const [params] = useSearchParams()
  useEffect(() => {
    const c = params.get('c')
    if (!c) return
    supabase.from('wa_conversations').select('created_at').eq('id', c).eq('client_id', client.id).maybeSingle().then(({ data }) => {
      if (!data) return
      const d = String(data.created_at).slice(0, 10)
      setFrom((f) => (d < f ? d : f))
      setActive(c)
    })
  }, [params, client.id])

  const load = async () => {
    const { data } = await realOnly((real) => {
      let q = supabase.from('wa_conversations').select('*').eq('client_id', client.id)
        .gte('created_at', `${from}T00:00:00`).lte('created_at', `${to}T23:59:59`).order('created_at', { ascending: false }).limit(500)
      if (channel) q = q.eq('channel', channel)
      if (status) q = q.eq('status', status)
      // test conversations only with the explicit "Prove" filter
      return real ? q.eq('is_test', kind === 'test') : kind === 'test' ? q.eq('id', '00000000-0000-0000-0000-000000000000') : q
    })
    setList(data || [])
    if (data?.length && !active) setActive(data[0].id)
  }
  useEffect(() => { setActive(null); load() }, [client.id, from, to, channel, status, kind])

  useEffect(() => {
    if (!active) return setMessages([])
    supabase.from('wa_messages').select('*').eq('conversation_id', active).order('created_at').then(({ data }) => setMessages(data || []))
  }, [active])

  const exportPdf = async () => {
    if (!list?.length) return setToast('Nessuna conversazione nel periodo')
    setExporting(true)
    const ids = list.map((c) => c.id)
    const { data: msgs } = await supabase.from('wa_messages').select('*').in('conversation_id', ids).order('created_at')
    const byConv = {}
    for (const m of msgs || []) (byConv[m.conversation_id] ||= []).push(m)
    const convs = [...list].reverse().map((c) => ({ ...c, messages: byConv[c.id] || [] }))
    await exportConversationsPdf({ clientName: client.name, from, to, conversations: convs, features })
    setExporting(false)
  }

  const current = list?.find((c) => c.id === active)

  return (
    <div className="col" style={{ gap: 16 }}>
      <Toast msg={toast} />
      <div className="card tight row wrap" style={{ alignItems: 'flex-end' }}>
        <div><label className="label">Da</label><input type="date" className="input" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
        <div><label className="label">A</label><input type="date" className="input" value={to} onChange={(e) => setTo(e.target.value)} /></div>
        <div><label className="label">Canale</label>
          <select className="select" value={channel} onChange={(e) => setChannel(e.target.value)}>
            <option value="">Tutti</option>{CHANNELS.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
        </div>
        <div><label className="label">Stato</label>
          <select className="select" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Tutti</option><option value="open">Aperta</option><option value="resolved">Risolta</option>
            {features.inbox && <><option value="escalated">Escalation</option><option value="human">Umano</option></>}
          </select>
        </div>
        <div><label className="label">Tipo</label>
          <select className="select" value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Conversazioni reali o di prova">
            <option value="real">Visitatori</option><option value="test">Prove (scheda Prova)</option>
          </select>
        </div>
        <div style={{ marginLeft: 'auto' }}>
          <button className="btn primary" disabled={exporting} onClick={exportPdf}>{exporting ? 'Generazione…' : `Scarica PDF (${list?.length || 0})`}</button>
        </div>
      </div>

      <div className="split">
        <div className="pane" style={{ maxHeight: 680 }}>
          <div className="pane-head"><span className="section-label">{list ? `${list.length} conversazioni` : 'Conversazioni'}</span></div>
          <div className="pane-scroll">
            {list === null && <Spinner />}
            {list?.length === 0 && <EmptyState icon="chat" title="Nessuna conversazione nel periodo">Prova ad allargare le date o a togliere i filtri.</EmptyState>}
            {list?.map((c) => (
              <button type="button" key={c.id} className={`list-item${active === c.id ? ' active' : ''}`} onClick={() => setActive(c.id)} aria-current={active === c.id ? 'true' : undefined}>
                <div className="row between" style={{ gap: 8 }}>
                  <span className="who">{c.is_test && <span className="badge muted" style={{ marginRight: 6 }}>Prova</span>}{(features.leads && c.lead_name) || c.visitor_label || `Visitatore ${c.id.slice(0, 6)}`}</span>
                  <StatusBadge status={!features.inbox && ['escalated', 'human'].includes(c.status) ? 'open' : c.status} />
                </div>
                <div className="preview">{c.last_message || ''}</div>
                <div className="meta"><span>{c.channel}</span><span>{fmtDateTime(c.created_at)}, {c.message_count || 0} msg</span></div>
              </button>
            ))}
          </div>
        </div>
        <div className="pane" style={{ height: 680, maxHeight: '80vh' }}>
          {current ? (
            <>
              <div className="thread-head">
                <div style={{ minWidth: 0 }}>
                  <h3>{(features.leads && current.lead_name) || current.visitor_label || `Visitatore ${current.id.slice(0, 6)}`}</h3>
                  <div className="small secondary" style={{ marginTop: 4, overflowWrap: 'anywhere' }}>{[features.leads && current.lead_email, current.channel, current.page_url].filter(Boolean).join(', ')}</div>
                </div>
                {current.status !== 'resolved' && <button className="btn sm" onClick={async () => { await supabase.from('wa_conversations').update({ status: 'resolved' }).eq('id', current.id); load() }}>Segna risolta</button>}
              </div>
              <div className="thread-body"><ChatThread messages={messages} showWhy={isOrgAdmin} /></div>
            </>
          ) : <EmptyState icon="chat" title="Seleziona una conversazione">La trascrizione compare qui, come l’ha vista il visitatore.</EmptyState>}
        </div>
      </div>
    </div>
  )
}
