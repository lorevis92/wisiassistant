import { useEffect, useMemo, useState } from 'react'
import { callFunction } from '../lib/supabase'
import { applyReplacements, PLACEHOLDER, TYPE_LABEL } from '../lib/anonymize'
import { Modal } from './ui'
import { fmtDateTime } from '../lib/utils'

/**
 * Conversation examples of a report, while approving it (wa_reports.content.examples, report-examples function).
 * Automatic proposal at generation (approved = false); here the administrator approves each one explicitly, edits the
 * summary, corrects the anonymisation (turn a replacement off, change its placeholder, add one), reorders, removes,
 * replaces or adds conversations of the period with filters and preview. Only approved examples reach the PDF.
 */
const CH = { web: 'Widget', standalone: 'Pagina dedicata', telegram: 'Telegram', whatsapp: 'WhatsApp', instagram: 'Instagram', messenger: 'Messenger', email: 'Email' }
const MAX = 8

/** Text with the placeholders highlighted. */
function Marked({ text }) {
  const parts = String(text || '').split(/(\[[a-zà-ù ]{3,30}\]|\[IBAN\])/gi)
  return <>{parts.map((p, i) => (/^\[[^\]]+\]$/.test(p) && Object.values(PLACEHOLDER).includes(p) ? <mark key={i} style={{ background: 'var(--yellowSoft, #fff3c4)', borderRadius: 3, padding: '0 2px' }}>{p}</mark> : <span key={i}>{p}</span>))}</>
}

function Bubbles({ messages, max = 40 }) {
  return (
    <div className="col" style={{ gap: 6 }}>
      {(messages || []).slice(0, max).map((m, i) => (
        <div key={i} style={{ alignSelf: m.role === 'user' ? 'flex-end' : 'flex-start', maxWidth: '82%', padding: '7px 10px', borderRadius: 10, fontSize: 13, lineHeight: 1.45, whiteSpace: 'pre-wrap',
          background: m.role === 'user' ? 'color-mix(in srgb, var(--ink) 7%, var(--surface))' : 'var(--surfaceAlt)', border: '1px solid var(--border)' }}>
          {m.role === 'human' && <div className="small secondary" style={{ fontWeight: 600 }}>Operatore</div>}
          <Marked text={m.text ?? m.content} />
          {m.translation && (
            <div className="small secondary" style={{ marginTop: 6, paddingTop: 6, borderTop: '1px solid var(--border)', fontStyle: 'italic' }}>
              <span style={{ fontWeight: 600, fontStyle: 'normal' }}>Traduzione: </span><Marked text={m.translation} />
            </div>
          )}
          {m.feedback === 1 && <div className="small secondary">Feedback positivo</div>}
          {m.feedback === -1 && <div className="small" style={{ color: 'var(--danger)' }}>Feedback negativo</div>}
        </div>
      ))}
    </div>
  )
}

/** welcome: the assistant's opening message, shown as the first bubble (as in the PDF; never counted) */
export default function ReportExamples({ report, onChange, setToast, disabled, welcome }) {
  const examples = report.content?.examples || []
  const [originals, setOriginals] = useState({}) // conversation id → original messages (to recompute after edits)
  const [picker, setPicker] = useState(null) // { replace: index | null }
  const set = (list) => onChange({ ...report, content: { ...report.content, examples: list } })
  const patch = (i, p) => set(examples.map((e, j) => (j === i ? { ...e, ...p } : e)))
  const move = (i, d) => { const n = [...examples]; const j = i + d; if (j < 0 || j >= n.length) return; [n[i], n[j]] = [n[j], n[i]]; set(n) }

  const loadOriginal = async (convId) => {
    if (originals[convId]) return originals[convId]
    const r = await callFunction('report-examples', { mode: 'conversation', report_id: report.id, conversation_id: convId })
    setOriginals((o) => ({ ...o, [convId]: r.messages }))
    return r.messages
  }
  /** Replacements changed → the example's text is recomputed from the original messages. */
  const setReplacements = async (i, reps) => {
    try {
      const orig = await loadOriginal(examples[i].conversation_id)
      // the translations (conversation in another language than the report's) stay, with the replacements applied too
      const before = examples[i].messages || []
      const messages = orig.slice(0, 24).map((m, k) => ({ role: m.role, text: applyReplacements(m.content, reps).slice(0, 1500), feedback: m.feedback ?? null,
        ...(before[k]?.translation ? { translation: applyReplacements(before[k].translation, reps).slice(0, 1500) } : {}) }))
      patch(i, { replacements: reps, messages, summary: applyReplacements(examples[i].summary || '', reps) })
    } catch (e) { setToast(`Sostituzione non applicata: ${e.message}`) }
  }

  const pending = examples.filter((e) => !e.approved).length
  return (
    <div className="field">
      <div className="row between wrap" style={{ gap: 8 }}>
        <span className="label" style={{ margin: 0 }}>Esempi di conversazioni</span>
        {!disabled && examples.length < MAX && <button type="button" className="btn sm" onClick={() => setPicker({ replace: null })}>Aggiungi conversazione</button>}
      </div>
      <div className="hint">
        {examples.length
          ? <>Proposti in automatico tra le conversazioni migliori del periodo, già anonimizzati. <b>Nel PDF entrano solo quelli approvati</b>{pending ? ` (${pending} da approvare)` : ''}. Ogni esempio occupa una pagina: se è lungo, nel PDF restano gli scambi più significativi.</>
          : 'Nessuna conversazione adatta trovata in automatico (completa, con risposta e fonte, con feedback positivo o ringraziamento): la sezione non compare nel PDF. Puoi sceglierne una tra quelle del periodo.'}
      </div>
      {examples.map((ex, i) => (
        <div key={ex.id} className="card tight" style={{ marginTop: 10, borderColor: ex.approved ? 'var(--green, #16a34a)' : undefined }}>
          <div className="row between wrap" style={{ gap: 8 }}>
            <span className="small"><b>Esempio {i + 1}</b>{ex.theme ? ` · ${ex.theme}` : ''} · {CH[ex.channel] || ex.channel} · {fmtDateTime(ex.created_at)}{ex.auto ? <span className="secondary"> · proposto in automatico</span> : null}</span>
            <span className="row" style={{ gap: 6 }}>
              <label className="row small" style={{ gap: 6, fontWeight: 600 }}>
                <input type="checkbox" className="checkbox" checked={!!ex.approved} disabled={disabled} onChange={(e) => patch(i, { approved: e.target.checked })} /> Approvato per il PDF
              </label>
              {!disabled && <>
                <button type="button" className="btn sm ghost" aria-label="Sposta su" disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
                <button type="button" className="btn sm ghost" aria-label="Sposta giù" disabled={i === examples.length - 1} onClick={() => move(i, 1)}>↓</button>
                <button type="button" className="btn sm ghost" onClick={() => setPicker({ replace: i })}>Sostituisci</button>
                <button type="button" className="btn sm ghost" onClick={() => set(examples.filter((_, j) => j !== i))}>Togli</button>
              </>}
            </span>
          </div>
          <label className="label" htmlFor={`ex-sum-${ex.id}`} style={{ marginTop: 8 }}>Riassunto (sopra la conversazione)</label>
          <textarea id={`ex-sum-${ex.id}`} className="textarea" style={{ minHeight: 64 }} value={ex.summary || ''} disabled={disabled} onChange={(e) => patch(i, { summary: e.target.value })} />
          <div className="grid2" style={{ gap: 12, marginTop: 8, alignItems: 'start' }}>
            <div style={{ maxHeight: 340, overflow: 'auto', padding: 4 }}><Bubbles messages={welcome ? [{ role: 'assistant', text: welcome }, ...(ex.messages || [])] : ex.messages} /></div>
            <Replacements reps={ex.replacements || []} disabled={disabled} onChange={(reps) => setReplacements(i, reps)} />
          </div>
        </div>
      ))}
      {picker && (
        <Picker report={report} used={examples.map((e) => e.conversation_id)} replace={picker.replace} onClose={() => setPicker(null)} setToast={setToast}
          onPick={(example) => {
            const list = [...examples]
            if (picker.replace != null) list[picker.replace] = example; else list.push(example)
            set(list); setPicker(null)
            setToast('Conversazione aggiunta e anonimizzata: controlla le sostituzioni e approvala')
          }} loadOriginal={loadOriginal} />
      )}
    </div>
  )
}

/** The anonymisation of one example: what was replaced, by what; each one can be turned off, changed or added. */
function Replacements({ reps, onChange, disabled }) {
  const [add, setAdd] = useState({ original: '', type: 'name' })
  const update = (i, p) => onChange(reps.map((r, j) => (j === i ? { ...r, ...p } : r)))
  return (
    <div>
      <div className="small" style={{ fontWeight: 600, marginBottom: 4 }}>Dati personali sostituiti ({reps.filter((r) => r.enabled !== false).length})</div>
      {!reps.length && <div className="small secondary">Nessun dato personale riconosciuto. Se ne vedi uno nella conversazione, aggiungilo qui sotto.</div>}
      <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {reps.map((r, i) => (
          <li key={`${r.original}-${i}`} className="row wrap" style={{ gap: 6, padding: '3px 0', borderBottom: '1px solid var(--border)', alignItems: 'center' }}>
            <input type="checkbox" className="checkbox" aria-label={`Sostituisci ${r.original}`} checked={r.enabled !== false} disabled={disabled} onChange={(e) => update(i, { enabled: e.target.checked })} />
            <span className="mono small" style={{ textDecoration: r.enabled === false ? 'line-through' : 'none', minWidth: 0, overflowWrap: 'anywhere', flex: '1 1 120px' }}>{r.original}</span>
            <span className="small secondary">→</span>
            <select className="select" style={{ width: 'auto', padding: '2px 6px', fontSize: 12 }} aria-label="Segnaposto" value={r.type || 'other'} disabled={disabled}
              onChange={(e) => update(i, { type: e.target.value, placeholder: PLACEHOLDER[e.target.value] })}>
              {Object.keys(PLACEHOLDER).map((t) => <option key={t} value={t}>{PLACEHOLDER[t]}</option>)}
            </select>
            {!r.auto && !disabled && <button type="button" className="btn sm ghost" onClick={() => onChange(reps.filter((_, j) => j !== i))}>Togli</button>}
          </li>
        ))}
      </ul>
      {!disabled && (
        <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
          <input className="input" style={{ flex: '1 1 140px', padding: '4px 8px' }} placeholder="Testo da sostituire" aria-label="Testo da sostituire" value={add.original} onChange={(e) => setAdd({ ...add, original: e.target.value })} />
          <select className="select" style={{ width: 'auto', padding: '4px 6px' }} aria-label="Tipo di dato" value={add.type} onChange={(e) => setAdd({ ...add, type: e.target.value })}>
            {Object.keys(TYPE_LABEL).map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
          </select>
          <button type="button" className="btn sm" disabled={add.original.trim().length < 2}
            onClick={() => { onChange([...reps, { original: add.original.trim(), type: add.type, placeholder: PLACEHOLDER[add.type], enabled: true, auto: false }]); setAdd({ original: '', type: add.type }) }}>Aggiungi</button>
        </div>
      )}
      <div className="hint">Togli la spunta per lasciare un dato che non è personale (per esempio il recapito pubblico di un ufficio).</div>
    </div>
  )
}

/** All the conversations of the period, best first, with filters (theme, feedback, channel) and a preview. */
function Picker({ report, used, replace, onClose, onPick, setToast, loadOriginal }) {
  const [data, setData] = useState(null)
  const [f, setF] = useState({ theme: '', feedback: '', channel: '', suitable: false, q: '' })
  const [sel, setSel] = useState(null)
  const [preview, setPreview] = useState(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    callFunction('report-examples', { mode: 'candidates', report_id: report.id }).then(setData).catch((e) => { setToast(e.message); onClose() })
  }, [report.id])
  useEffect(() => {
    if (!sel) return
    setPreview(null)
    loadOriginal(sel.id).then(setPreview).catch((e) => setToast(e.message))
  }, [sel?.id])
  const list = useMemo(() => (data?.candidates || []).filter((c) =>
    (!f.theme || (f.theme === '—' ? !c.theme : c.theme === f.theme))
    && (!f.feedback || (f.feedback === 'up' ? c.up > 0 : f.feedback === 'down' ? c.down > 0 : !c.up && !c.down))
    && (!f.channel || c.channel === f.channel)
    && (!f.suitable || c.suitable)
    && (!f.q || c.first.toLowerCase().includes(f.q.toLowerCase()))), [data, f])
  const channels = [...new Set((data?.candidates || []).map((c) => c.channel))]
  const take = async () => {
    setBusy(true)
    try { const r = await callFunction('report-examples', { mode: 'example', report_id: report.id, conversation_id: sel.id }); onPick(r.example) } catch (e) { setToast(e.message) }
    setBusy(false)
  }
  return (
    <Modal open title={replace != null ? `Sostituisci l’esempio ${replace + 1}` : 'Aggiungi una conversazione'} onClose={onClose} width={1040}>
      <div className="row wrap" style={{ gap: 8, marginBottom: 10 }}>
        <select className="select" style={{ width: 'auto' }} aria-label="Tema" value={f.theme} onChange={(e) => setF({ ...f, theme: e.target.value })}>
          <option value="">Tutti i temi</option>{(data?.themes || []).map((t) => <option key={t} value={t}>{t}</option>)}<option value="—">Senza tema</option>
        </select>
        <select className="select" style={{ width: 'auto' }} aria-label="Feedback" value={f.feedback} onChange={(e) => setF({ ...f, feedback: e.target.value })}>
          <option value="">Qualsiasi feedback</option><option value="up">Feedback positivo</option><option value="down">Feedback negativo</option><option value="none">Senza feedback</option>
        </select>
        <select className="select" style={{ width: 'auto' }} aria-label="Canale" value={f.channel} onChange={(e) => setF({ ...f, channel: e.target.value })}>
          <option value="">Tutti i canali</option>{channels.map((c) => <option key={c} value={c}>{CH[c] || c}</option>)}
        </select>
        <input className="input" style={{ width: 200 }} placeholder="Cerca nella prima domanda" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />
        <label className="row small" style={{ gap: 6 }}><input type="checkbox" className="checkbox" checked={f.suitable} onChange={(e) => setF({ ...f, suitable: e.target.checked })} /> solo adatte</label>
      </div>
      <div className="grid2" style={{ gap: 12, alignItems: 'start' }}>
        <div style={{ maxHeight: '56vh', overflow: 'auto', border: '1px solid var(--border)', borderRadius: 8 }}>
          {!data && <div className="empty">Caricamento…</div>}
          {data && !list.length && <div className="empty">Nessuna conversazione con questi filtri.</div>}
          {list.slice(0, 300).map((c) => (
            <button key={c.id} type="button" onClick={() => setSel(c)} disabled={used.includes(c.id)}
              style={{ display: 'block', width: '100%', textAlign: 'left', padding: '8px 10px', borderBottom: '1px solid var(--border)', background: sel?.id === c.id ? 'var(--surfaceAlt)' : 'transparent', opacity: used.includes(c.id) ? 0.5 : 1 }}>
              <div className="small secondary">{fmtDateTime(c.created_at)} · {CH[c.channel] || c.channel} · {c.messages} messaggi{c.theme ? ` · ${c.theme}` : ''}{used.includes(c.id) ? ' · già negli esempi' : ''}</div>
              <div className="small" style={{ margin: '2px 0' }}>{c.first || '—'}</div>
              <div className="row wrap" style={{ gap: 4 }}>
                {c.suitable && <span className="badge green">adatta</span>}
                {c.source && <span className="badge">con fonte</span>}
                {c.up > 0 && <span className="badge green">feedback positivo</span>}
                {c.thanks && <span className="badge">ringraziamento</span>}
                {c.down > 0 && <span className="badge yellow">feedback negativo</span>}
                {c.no_answer > 0 && <span className="badge yellow">senza risposta</span>}
                {c.error && <span className="badge yellow">errore</span>}
              </div>
            </button>
          ))}
          {list.length > 300 && <div className="small secondary" style={{ padding: 8 }}>Mostrate le prime 300: usa i filtri per restringere.</div>}
        </div>
        <div>
          {!sel && <div className="small secondary">Scegli una conversazione per vederla. I dati personali vengono sostituiti quando la aggiungi.</div>}
          {sel && (
            <>
              <div style={{ maxHeight: '48vh', overflow: 'auto', padding: 4 }}>{preview ? <Bubbles messages={preview} /> : <div className="empty">Caricamento…</div>}</div>
              <div className="row" style={{ justifyContent: 'flex-end', marginTop: 8 }}>
                <button type="button" className="btn primary" disabled={busy || !preview} onClick={take}>{busy ? 'Anonimizzazione…' : replace != null ? 'Usa al posto dell’esempio' : 'Aggiungi come esempio'}</button>
              </div>
            </>
          )}
        </div>
      </div>
    </Modal>
  )
}
