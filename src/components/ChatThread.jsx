import { fmtTime } from '../lib/utils'
import { renderMessageHtml } from '../lib/utils'
import RetrievalDetails from './RetrievalDetails'

/** Renders a conversation exactly as the end user sees it (bubbles). role: user | assistant | human */
/** showWhy: owner / admin see "Perché ha risposto così" under each assistant answer */
export default function ChatThread({ messages, showTime = true, showWhy = false }) {
  if (!messages?.length) return <div className="empty">Nessun messaggio in questa conversazione</div>
  return (
    <div className="chat">
      {messages.map((m) => (
        <div key={m.id || m.created_at + m.role} className={`msg ${m.role}`}>
          {m.role === 'human' && <div className="msg-who">Operatore</div>}
          <div dangerouslySetInnerHTML={{ __html: renderMessageHtml(m.content) }} />
          {Array.isArray(m.blocks) && m.blocks.length > 0 && <MessageBlocks blocks={m.blocks} />}
          {showTime && (
            <div className="meta">
              {m.input_type === 'voice' ? `Vocale trascritto${m.audio_seconds ? ` (${Math.round(m.audio_seconds)} s)` : ''}, ` : ''}{fmtTime(m.created_at)}
              {m.feedback === 1 ? ', risposta utile' : m.feedback === -1 ? ', risposta non utile' : ''}
            </div>
          )}
          {showWhy && m.role === 'assistant' && <RetrievalDetails retrieval={m.retrieval} sources={m.sources} />}
        </div>
      ))}
    </div>
  )
}

const STATE = { pending: 'In attesa di conferma', done: 'Confermato', cancelled: 'Annullato', expired: 'Scaduto', failed: 'Non riuscito' }

/** What the visitor saw under an answer (actions, migration 0036): choices, cards, the summary to confirm and its outcome. */
function MessageBlocks({ blocks }) {
  return (
    <div className="msg-blocks">
      {blocks.map((b, i) => {
        if (b.type === 'choices') return <div key={i} className="msg-choices">{(b.items || []).map((c) => <span key={c.label}>{c.label}</span>)}</div>
        if (b.type === 'card' || b.type === 'confirm') {
          return (
            <div key={i} className="msg-card">
              <b>{b.title}</b>
              {(b.lines || []).map((l) => <div key={l}>{l}</div>)}
              {b.type === 'confirm' && (
                <div className="small secondary" style={{ marginTop: 4 }}>
                  {(b.status === 'done' && b.after?.label) || STATE[b.status] || b.status}
                  {b.status === 'done' && b.after?.code_label ? ` · ${b.after.code_label}` : ''}
                </div>
              )}
            </div>
          )
        }
        return null
      })}
    </div>
  )
}
