import { useEffect, useRef, useState } from 'react'
import { supabase, callFunction, callFunctionFile } from '../lib/supabase'
import { reportPlainText } from '../lib/reportText'
import { StatusBadge, Toast, useToast, Modal, EmptyState } from './ui'
import { fmtDate, fmtDateTime, daysAgo, todayIso } from '../lib/utils'

/**
 * Periodic AI reports. A schedule (per client) generates a draft automatically (Supabase cron → generate-report).
 * Drafts land here; the admin edits, approves and sends (send-report via Resend). Auto-send can be enabled per client.
 * PDF (report-pdf function): the same file for the preview, the download and the email attachment. The preview uses the
 * text being edited (nothing saved). "Invia" explains why it cannot work while email is not configured (send-report
 * mode 'status').
 */
const periodText = (r) => (r.period_start && r.period_end ? `Periodo: ${fmtDate(r.period_start)} → ${fmtDate(r.period_end)}` : '')

function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url; a.download = filename
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
/** "12 · 7,5 min" from the report's stats (reports made before voice messages: "–"). */
const voiceStat = (stats) => {
  if (!stats || stats.voice_messages === undefined) return '–'
  if (!stats.voice_messages) return '0'
  return `${stats.voice_messages} · ${String(stats.voice_minutes ?? 0).replace('.', ',')} min`
}

export default function ReportsView({ client }) {
  const [reports, setReports] = useState(null)
  const [edit, setEdit] = useState(null)
  const [toast, setToast] = useToast()
  const [genOpen, setGenOpen] = useState(false)
  const [range, setRange] = useState({ from: daysAgo(7), to: todayIso() })
  const [busy, setBusy] = useState(false)
  const [tab, setTab] = useState('text') // text | preview
  const [pdf, setPdf] = useState({ url: null, loading: false, error: null, for: null })
  const [downloading, setDownloading] = useState(null) // report id
  const [mail, setMail] = useState(null) // { configured, from_configured, reason }
  const pdfUrl = useRef(null)

  const load = async () => {
    let q = supabase.from('wa_reports').select('*').order('created_at', { ascending: false }).limit(100)
    q = q.eq('client_id', client.id)
    const { data } = await q
    setReports(data || [])
  }
  useEffect(() => { load() }, [client?.id])
  useEffect(() => { callFunction('send-report', { mode: 'status' }).then(setMail).catch(() => setMail(null)) }, [])
  useEffect(() => () => { if (pdfUrl.current) URL.revokeObjectURL(pdfUrl.current) }, [])

  /** PDF of a report; `draft` = the text being edited (subject, body_md), used for the preview, not saved. */
  const fetchPdf = (r, draft) => callFunctionFile('report-pdf', { report_id: r.id, ...(draft ? { subject: draft.subject, body_md: draft.body_md } : {}) })
  const download = async (r, draft) => {
    setDownloading(r.id)
    try { const { blob, filename } = await fetchPdf(r, draft); saveBlob(blob, filename) } catch (e) { setToast(`PDF non scaricato: ${e.message}`) }
    setDownloading(null)
  }
  const preview = async (r) => {
    setPdf({ url: pdfUrl.current, loading: true, error: null, for: r.id })
    try {
      const { blob } = await fetchPdf(r, r)
      if (pdfUrl.current) URL.revokeObjectURL(pdfUrl.current)
      pdfUrl.current = URL.createObjectURL(blob)
      setPdf({ url: pdfUrl.current, loading: false, error: null, for: r.id })
    } catch (e) { setPdf({ url: null, loading: false, error: e.message, for: r.id }) }
  }
  const open = (r, which = 'text') => { setEdit(r); setTab(which); if (which === 'preview') preview(r) }
  const showTab = (which) => { setTab(which); if (which === 'preview') preview(edit) }
  const copyText = async (r) => {
    const text = reportPlainText(r.body_md, { title: r.subject, period: periodText(r) })
    try { await navigator.clipboard.writeText(text); setToast('Testo del report copiato') } catch { setToast('Copia non riuscita: seleziona il testo e copialo a mano') }
  }

  const generate = async () => {
    setBusy(true)
    try { await callFunction('generate-report', { client_id: client.id, period_start: range.from, period_end: range.to }); setToast('Report generato come bozza'); setGenOpen(false); load() } catch (e) { setToast(e.message) }
    setBusy(false)
  }
  const save = async () => {
    await supabase.from('wa_reports').update({ subject: edit.subject, body_md: edit.body_md }).eq('id', edit.id)
    setToast('Salvato'); load()
  }
  const approveAndSend = async () => {
    setBusy(true)
    try {
      await supabase.from('wa_reports').update({ subject: edit.subject, body_md: edit.body_md, status: 'approved' }).eq('id', edit.id)
      await callFunction('send-report', { report_id: edit.id })
      setToast('Report inviato con il PDF allegato'); setEdit(null); load()
    } catch (e) { setToast(e.message); load() }
    setBusy(false)
  }
  const del = async (id) => { if (confirm('Eliminare il report?')) { await supabase.from('wa_reports').delete().eq('id', id); load() } }

  return (
    <div className="col" style={{ gap: 16 }}>
      <Toast msg={toast} />
      {client && (
        <div className="card tight row between wrap">
          <dl className="report-kv">
            <div><dt>Cadenza</dt><dd>{{ weekly: 'Settimanale', biweekly: 'Ogni 2 settimane', monthly: 'Mensile' }[client.report_frequency] || 'Nessuna'}</dd></div>
            <div><dt>Destinatari</dt><dd className="mono">{(client.report_recipients || []).join(', ') || '–'}</dd></div>
            <div><dt>Invio</dt><dd>{client.report_auto_send ? 'Automatico' : 'Dopo la tua approvazione'}</dd></div>
          </dl>
          <style>{`.report-kv{display:flex;flex-wrap:wrap;gap:8px 28px;margin:0;font-size:var(--fs-sm)}.report-kv dt{color:var(--textMuted);font-size:var(--fs-xs)}.report-kv dd{margin:2px 0 0;font-weight:500}`}</style>
          <button className="btn primary" onClick={() => setGenOpen(true)}>Genera report ora</button>
        </div>
      )}
      <div className="card flush">
        {reports?.length === 0 ? <EmptyState icon="chart" title="Nessun report ancora">I report arrivano qui come bozze secondo la cadenza scelta in Impostazioni{client ? ', oppure generane uno adesso.' : '.'}</EmptyState> : (
        <table className="table">
          <thead><tr><th>Periodo</th><th>Oggetto</th><th>Vocali</th><th>Stato</th><th>Creato</th><th>Inviato</th><th></th></tr></thead>
          <tbody>
            {reports === null && <tr><td colSpan={7} className="empty">Caricamento…</td></tr>}
            {reports?.map((r) => (
              <tr key={r.id}>
                <td className="mono small">{fmtDate(r.period_start)} → {fmtDate(r.period_end)}</td>
                <td><span className="truncate" style={{ maxWidth: 360 }}>{r.subject}</span></td>
                <td className="mono small" title="Messaggi vocali trascritti e minuti di audio nel periodo">{voiceStat(r.stats)}</td>
                <td><StatusBadge status={r.status} /></td>
                <td className="mono small">{fmtDateTime(r.created_at)}</td>
                <td className="mono small">{fmtDateTime(r.sent_at)}</td>
                <td>
                  <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                    <button className="btn sm" onClick={() => open(r, 'preview')}>Anteprima</button>
                    <button className="btn sm" disabled={downloading === r.id} onClick={() => download(r)}>{downloading === r.id ? 'PDF…' : 'Scarica PDF'}</button>
                    <button className="btn sm" onClick={() => open(r)}>{r.status === 'sent' ? 'Apri' : 'Rivedi e invia'}</button>
                    <button className="btn sm danger" aria-label="Elimina il report" title="Elimina" onClick={() => del(r.id)}>Elimina</button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        )}
      </div>

      <Modal open={genOpen} title="Genera report" onClose={() => setGenOpen(false)}>
        <div className="row">
          <div><label className="label">Da</label><input type="date" className="input" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} /></div>
          <div><label className="label">A</label><input type="date" className="input" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} /></div>
        </div>
        <div className="hint">Il report analizza conversazioni, temi ricorrenti e domande senza risposta del periodo e propone contenuti da aggiungere al sito.</div>
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}><button className="btn primary" disabled={busy} onClick={generate}>{busy ? 'Generazione…' : 'Genera bozza'}</button></div>
      </Modal>

      <Modal open={!!edit} title="Report" onClose={() => setEdit(null)} width={920}>
        {edit && (
          <>
            <div className="row between wrap" style={{ gap: 8, marginBottom: 12 }}>
              <div className="tabs" role="tablist" aria-label="Vista del report">
                <button type="button" role="tab" aria-selected={tab === 'text'} className={`btn sm ${tab === 'text' ? 'primary' : ''}`} onClick={() => showTab('text')}>Testo</button>
                <button type="button" role="tab" aria-selected={tab === 'preview'} className={`btn sm ${tab === 'preview' ? 'primary' : ''}`} onClick={() => showTab('preview')} style={{ marginLeft: 6 }}>Anteprima PDF</button>
              </div>
              <div className="row" style={{ gap: 6 }}>
                <button type="button" className="btn sm" onClick={() => copyText(edit)}>Copia testo</button>
                <button type="button" className="btn sm" disabled={downloading === edit.id} onClick={() => download(edit, edit)}>{downloading === edit.id ? 'Preparazione…' : 'Scarica PDF'}</button>
              </div>
            </div>
            {tab === 'text' ? (
              <>
                <div className="field"><label className="label">Oggetto email</label><input className="input" value={edit.subject || ''} onChange={(e) => setEdit({ ...edit, subject: e.target.value })} disabled={edit.status === 'sent'} /></div>
                <div className="field"><label className="label">Contenuto (Markdown)</label><textarea className="textarea mono" style={{ minHeight: 380 }} value={edit.body_md || ''} onChange={(e) => setEdit({ ...edit, body_md: e.target.value })} disabled={edit.status === 'sent'} /></div>
              </>
            ) : (
              <div className="report-preview">
                {pdf.loading && <div className="empty">Preparazione dell’anteprima…</div>}
                {!pdf.loading && pdf.error && <div className="callout danger small" role="alert">Anteprima non disponibile: {pdf.error}</div>}
                {!pdf.loading && !pdf.error && pdf.url && pdf.for === edit.id && (
                  <>
                    <iframe title="Anteprima del PDF del report" src={`${pdf.url}#view=FitH`} style={{ width: '100%', height: '62vh', border: '1px solid var(--border)', borderRadius: 10, background: 'var(--surfaceAlt)' }} />
                    <div className="hint">Se l’anteprima non si vede (alcuni telefoni), <a href={pdf.url} target="_blank" rel="noopener">apri il PDF</a>. L’anteprima usa il testo che stai modificando, anche se non è ancora salvato.</div>
                  </>
                )}
              </div>
            )}
            <div className="small secondary" style={{ margin: '10px 0' }}>Destinatari: <span className="mono">{(edit.recipients || []).join(', ') || '— (imposta in Impostazioni → Report)'}</span></div>
            {edit.status !== 'sent' && mail && !mail.configured && (
              <div className="callout warn small" role="note" style={{ marginBottom: 10 }}><b>Invio non disponibile.</b> {mail.reason}</div>
            )}
            {edit.status !== 'sent' && mail?.configured && !mail.from_configured && (
              <div className="callout small" role="note" style={{ marginBottom: 10 }}>{mail.reason}</div>
            )}
            {edit.status !== 'sent' && (
              <div className="row" style={{ justifyContent: 'flex-end' }}>
                <button className="btn" onClick={save}>Salva bozza</button>
                <button className="btn primary" disabled={busy || !(edit.recipients || []).length || mail?.configured === false}
                  title={mail?.configured === false ? mail.reason : !(edit.recipients || []).length ? 'Aggiungi i destinatari in Impostazioni → Report' : 'Il PDF viene allegato all’email'}
                  onClick={approveAndSend}>{busy ? 'Invio…' : 'Approva e invia'}</button>
              </div>
            )}
          </>
        )}
      </Modal>
    </div>
  )
}
