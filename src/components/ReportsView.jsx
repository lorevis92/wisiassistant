import { useEffect, useRef, useState } from 'react'
import { supabase, callFunction, callFunctionFile } from '../lib/supabase'
import { reportPlainText, contentToMarkdown } from '../lib/reportText'
import { KIND_LABEL, periodLabel, periodOptions } from '../lib/periods'
import ReportExamples from './ReportExamples'
import { normalizeWidget } from '../../widget/chat-ui.js'
import { StatusBadge, Toast, useToast, Modal, EmptyState, ConfirmModal, RowMenu } from './ui'
import { fmtDate, fmtDateTime, daysAgo, todayIso } from '../lib/utils'
import { REPORT_EMAIL } from '../lib/features'
import { LANGS, langName } from '../lib/lang'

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
  const [kind, setKind] = useState('monthly')
  const options = kind === 'custom' ? [] : periodOptions(kind, todayIso(), kind === 'monthly' ? 12 : kind === 'annual' ? 3 : 6)
  const [pick, setPick] = useState(null) // chosen calendar period
  const [volume, setVolume] = useState(null) // { conversations, active_days, low } of the chosen period
  const chosen = kind === 'custom' ? (range.from && range.to && range.from <= range.to ? { start: range.from, end: range.to } : null) : pick
  useEffect(() => {
    setVolume(null)
    if (!genOpen || !chosen || !client) return
    let off = false
    const t = setTimeout(() => {
      callFunction('generate-report', { mode: 'volume', client_id: client.id, period_start: chosen.start, period_end: chosen.end })
        .then((v) => { if (!off) setVolume(v) }).catch(() => {})
    }, 250)
    return () => { off = true; clearTimeout(t) }
  }, [genOpen, chosen?.start, chosen?.end, client?.id])
  const [busy, setBusy] = useState(false)
  const [tab, setTab] = useState('text') // text | preview
  const [pdf, setPdf] = useState({ url: null, loading: false, error: null, for: null })
  const [downloading, setDownloading] = useState(null) // report id
  const [mail, setMail] = useState(null) // { configured, from_configured, reason }
  const pdfUrl = useRef(null)

  const [published, setPublished] = useState(null) // report id → published_at (client portal, migration 0026); null = not available
  const [toPublish, setToPublish] = useState(null) // { report, publish: true | false } waiting for the confirmation
  const load = async () => {
    let q = supabase.from('wa_reports').select('*').order('created_at', { ascending: false }).limit(100)
    q = q.eq('client_id', client.id)
    const { data } = await q
    setReports(data || [])
    const { data: pub, error: pubErr } = await supabase.from('wa_portal_reports').select('report_id, published_at').eq('client_id', client.id)
    setPublished(pubErr ? null : Object.fromEntries((pub || []).map((p) => [p.report_id, p.published_at])))
  }
  /** "Pubblica nel portale cliente" / "Rimuovi dal portale": the client sees and downloads only published reports */
  const setPortal = async (r, publish) => {
    const { error } = publish
      ? await supabase.from('wa_portal_reports').upsert({ report_id: r.id, client_id: client.id, published_at: new Date().toISOString() }, { onConflict: 'report_id' })
      : await supabase.from('wa_portal_reports').delete().eq('report_id', r.id)
    if (error) throw new Error(error.message)
    setToPublish(null)
    setToast(publish ? 'Pubblicato nel portale cliente: il cliente può vederlo e scaricarlo' : 'Rimosso dal portale cliente')
    load()
  }
  useEffect(() => { load() }, [client?.id])
  useEffect(() => { callFunction('send-report', { mode: 'status' }).then(setMail).catch(() => setMail(null)) }, [])
  useEffect(() => () => { if (pdfUrl.current) URL.revokeObjectURL(pdfUrl.current) }, [])

  /** PDF of a report; `draft` = the text being edited (subject, body_md), used for the preview, not saved. */
  const v2 = (r) => r?.content?.version === 2
  /** body text that goes with a sectioned report's edited texts (email, "Copia testo") */
  const withBody = (r) => (v2(r) ? { ...r, body_md: contentToMarkdown(r.content) } : r)
  const fetchPdf = (r, draft) => callFunctionFile('report-pdf', { report_id: r.id, ...(draft ? { subject: draft.subject, body_md: withBody(draft).body_md, ...(v2(draft) ? { content: { text: draft.content.text, themes: draft.content.themes, examples: draft.content.examples || [] } } : {}) } : {}) })
  const setText = (k, v) => setEdit({ ...edit, content: { ...edit.content, text: { ...(edit.content.text || {}), [k]: v } } })
  const setTheme = (i, k, v) => setEdit({ ...edit, content: { ...edit.content, themes: { ...edit.content.themes, categories: edit.content.themes.categories.map((c, j) => (j === i ? { ...c, [k]: v } : c)) } } })
  const fields = (r) => { const w = withBody(r); return { subject: w.subject, body_md: w.body_md, ...(v2(r) ? { content: r.content } : {}) } }
  const download = async (r, draft) => {
    setDownloading(r.id)
    try { const { blob, filename } = await fetchPdf(r, draft); saveBlob(blob, r.status === 'draft' ? filename.replace(/\.pdf$/i, '_BOZZA.pdf') : filename) } catch (e) { setToast(`PDF non scaricato: ${e.message}`) }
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
    const text = reportPlainText(withBody(r).body_md, { title: r.subject, period: r.content?.period?.label ? `Periodo: ${r.content.period.label}` : periodText(r) })
    try { await navigator.clipboard.writeText(text); setToast('Testo del report copiato') } catch { setToast('Copia non riuscita: seleziona il testo e copialo a mano') }
  }

  const [dup, setDup] = useState(null) // reports already there for the chosen period and type
  // language of the report to generate: '' = the default (report settings, otherwise the assistant's, otherwise the owner's)
  const [genLang, setGenLang] = useState('')
  const savedLang = LANGS.some((l) => l.code === client?.report_settings?.lang) ? client.report_settings.lang : LANGS.some((l) => l.code === client?.language) ? client.language : ''
  const defaultLangText = savedLang ? langName(savedLang) : 'la lingua del titolare dell’organizzazione (assistente su automatica)'
  useEffect(() => { setDup(null) }, [kind, pick?.start, range.from, range.to, genOpen])
  /** mode: undefined → check for an existing report of the same period and type first; 'replace' → delete the existing
   *  drafts, then generate; 'anyway' → generate one more */
  const generate = async (mode) => {
    const p = kind === 'custom' ? { start: range.from, end: range.to } : pick
    if (!p) return setToast('Scegli il periodo')
    if (!mode) {
      const same = (reports || []).filter((r) => r.period_start === p.start && r.period_end === p.end && (r.kind || 'custom') === kind)
      if (same.length) return setDup(same)
    }
    setBusy(true)
    try {
      if (mode === 'replace') {
        const drafts = (dup || []).filter((r) => r.status !== 'sent').map((r) => r.id)
        if (drafts.length) { const { error } = await supabase.from('wa_reports').delete().in('id', drafts); if (error) throw new Error(error.message) }
      }
      await callFunction('generate-report', { client_id: client.id, period_start: p.start, period_end: p.end, kind, ...(genLang ? { lang: genLang } : {}) })
      setToast(mode === 'replace' ? 'Bozza sostituita con un report nuovo' : 'Report generato come bozza da approvare'); setGenOpen(false); setDup(null); load()
    } catch (e) { setToast(e.message) }
    setBusy(false)
  }
  const save = async () => {
    const patch = { ...fields(edit), ...(edit.status !== 'draft' ? { edited_at: new Date().toISOString() } : {}) }
    let { data, error } = await supabase.from('wa_reports').update(patch).eq('id', edit.id).select('*').maybeSingle()
    if (error && /edited_at/.test(error.message)) ({ data, error } = await supabase.from('wa_reports').update(fields(edit)).eq('id', edit.id).select('*').maybeSingle()) // before 0032
    if (error) return setToast(error.message)
    if (data) setEdit(data)
    setToast(edit.status === 'draft' ? 'Bozza salvata' : 'Modifiche salvate: per confermarle usa “Approva”'); load()
  }
  // ---- approval and sending (migration 0031): draft → approved → (scheduled) → sent; "Riporta in bozza" goes back
  const tz = client?.timezone || 'Europe/Rome'
  const hasFlow = !!edit && 'recipients_custom' in edit // the columns of 0031 are there
  const recips = edit ? recipientsOf(edit, client) : []
  const [need, setNeed] = useState(false) // "send" pressed without recipients: the editor asks for them
  const [plan, setPlan] = useState(null) // { date, time } while choosing when to send
  const [resend, setResend] = useState(false) // confirmation before sending an already sent report again
  useEffect(() => { setNeed(false); setPlan(null); setResend(false) }, [edit?.id])
  const update = async (patch, msg, close = false) => {
    let { data, error } = await supabase.from('wa_reports').update(patch).eq('id', edit.id).select('*').maybeSingle()
    // before migrations 0031 / 0032: approve without the dates
    if (error && /approved_at|edited_at|scheduled_at/.test(error.message) && !REPORT_EMAIL) {
      const { approved_at, edited_at, scheduled_at, ...rest } = patch; void approved_at; void edited_at; void scheduled_at
      ;({ data, error } = await supabase.from('wa_reports').update(rest).eq('id', edit.id).select('*').maybeSingle())
    }
    if (error) { setToast(/approved_at|scheduled_at|recipients_custom/.test(error.message) ? 'Esegui la migrazione 0031 per approvare e programmare i report separatamente dall’invio.' : error.message); return false }
    if (data) setEdit(data)
    if (msg) setToast(msg)
    if (close) setEdit(null)
    load(); return true
  }
  const now = () => new Date().toISOString()
  const texts = () => (editable(edit) ? fields(edit) : {})
  const approve = () => update({ ...texts(), status: 'approved', approved_at: now(), ...(REPORT_EMAIL ? { scheduled_at: null } : {}) },
    REPORT_EMAIL ? 'Report approvato: è pronto, non è stato inviato' : 'Report approvato: il PDF scaricato contiene questa versione')
  // the texts as saved, to know whether the open report has unsaved changes
  const saved = edit && (reports || []).find((r) => r.id === edit.id)
  const unsaved = !!(edit && saved && JSON.stringify(fields(edit)) !== JSON.stringify(fields(saved)))
  const backToDraft = () => update({ status: 'draft', approved_at: null, scheduled_at: null }, 'Il report è di nuovo una bozza: puoi modificarlo')
  const cancelPlan = () => update({ status: 'approved', scheduled_at: null }, 'Programmazione annullata: il report resta approvato')
  const askRecipients = () => { setNeed(true); setTab('text'); requestAnimationFrame(() => document.getElementById('report-recipient-input')?.focus()) }
  const sendNow = async (again = false) => {
    if (!recips.length) return askRecipients()
    setBusy(true)
    try {
      if (edit.status === 'draft') {
        const { error } = await supabase.from('wa_reports').update({ ...fields(edit), status: 'approved', ...(hasFlow ? { approved_at: now() } : {}) }).eq('id', edit.id)
        if (error) throw error
      }
      await callFunction('send-report', { report_id: edit.id, ...(again ? { resend: true } : {}) })
      setToast(`Report inviato a ${recips.length === 1 ? recips[0] : `${recips.length} destinatari`}, con il PDF allegato`); setEdit(null); load()
    } catch (e) { setToast(e.message); load() }
    setBusy(false); setResend(false)
  }
  const openPlan = () => {
    if (!recips.length) return askRecipients()
    setPlan(edit.scheduled_at ? partsInTz(edit.scheduled_at, tz) : defaultPlan(tz))
  }
  const confirmPlan = async () => {
    const at = zonedToUtc(plan.date, plan.time, tz)
    if (!at || at.getTime() < Date.now() + 60 * 1000) return setToast('Scegli una data e un’ora future')
    if (await update({ ...texts(), status: 'scheduled', approved_at: edit.approved_at || now(), scheduled_at: at.toISOString() },
      `Invio programmato per ${fmtInTz(at.toISOString(), tz)}`)) setPlan(null)
  }
  const saveRecipients = (list) => update({ recipients: list, recipients_custom: true })
  const resetRecipients = () => update({ recipients_custom: false }, 'Il report usa di nuovo i destinatari delle impostazioni del cliente')
  const [toDelete, setToDelete] = useState(null) // report waiting for the confirmation
  const del = async (r) => {
    const { error } = await supabase.from('wa_reports').delete().eq('id', r.id)
    if (error) throw new Error(error.message)
    setToDelete(null); setToast('Report eliminato'); load()
  }

  return (
    <div className="col" style={{ gap: 16 }}>
      <Toast msg={toast} />
      {client && (
        <div className="card tight row between wrap">
          <dl className="report-kv">
            <div><dt>Cadenza</dt><dd>{{ weekly: 'Settimanale', biweekly: 'Ogni 2 settimane', monthly: 'Mensile', quarterly: 'Trimestrale', semiannual: 'Semestrale', annual: 'Annuale' }[client.report_frequency] || 'Nessuna'}</dd></div>
            {REPORT_EMAIL && <div><dt>Destinatari</dt><dd className="mono">{(client.report_recipients || []).join(', ') || '–'}</dd></div>}
            {REPORT_EMAIL ? <div><dt>Invio</dt><dd>{client.report_auto_send ? 'Automatico' : 'Dopo la tua approvazione'}</dd></div>
              : <div><dt>Consegna</dt><dd>PDF da scaricare</dd></div>}
          </dl>
          <style>{`.report-kv{display:flex;flex-wrap:wrap;gap:8px 28px;margin:0;font-size:var(--fs-sm)}.report-kv dt{color:var(--textMuted);font-size:var(--fs-xs)}.report-kv{min-width:0}.report-kv>div{min-width:0}.report-kv dd{margin:2px 0 0;font-weight:500;overflow-wrap:anywhere}`}</style>
          <button className="btn primary" onClick={() => setGenOpen(true)}>Genera report ora</button>
        </div>
      )}
      <div className="card flush">
        {reports?.length === 0 ? <EmptyState icon="chart" title="Nessun report ancora">I report arrivano qui come bozze secondo la cadenza scelta in Impostazioni{client ? ', oppure generane uno adesso.' : '.'}</EmptyState> : (
        <div className="table-scroll">
        <table className="table stack reports-table">
          <thead><tr><th>Periodo</th><th>Oggetto</th><th>Stato</th><th className="col-actions"><span className="sr-only">Azioni</span></th></tr></thead>
          <tbody>
            {reports === null && <tr><td colSpan={4} className="empty">Caricamento…</td></tr>}
            {reports?.map((r) => {
              const sent = REPORT_EMAIL && r.status === 'sent'
              const voice = Number(r.stats?.voice_messages) || 0
              const primary = sent
                ? <button className="btn sm" disabled={downloading === r.id} onClick={() => download(r)}>{downloading === r.id ? 'PDF…' : 'Scarica PDF'}</button>
                : <button className={`btn sm ${r.status === 'draft' ? 'primary' : ''}`} onClick={() => open(r)}>{r.status === 'draft' ? 'Rivedi' : 'Apri'}</button>
              return (
                <tr key={r.id}>
                  <td className="cell-main">
                    <b style={{ color: 'var(--heading)' }}>{r.content?.period?.label || periodLabel(r.kind, r.period_start, r.period_end)}</b>
                    <div className="cell-meta">{[KIND_LABEL[r.kind] || (r.content ? '' : 'Formato precedente'), `${fmtDate(r.period_start)} → ${fmtDate(r.period_end)}`].filter(Boolean).join(' · ')}</div>
                  </td>
                  <td data-label="Oggetto">
                    <span className="clamp-2">{r.subject}</span>
                    {voice > 0 && <div className="cell-meta" title="Messaggi vocali trascritti e minuti di audio nel periodo">Vocali: {voiceStat(r.stats)}</div>}
                  </td>
                  <td data-label="Stato" className="nowrap">
                    <StatusBadge status={shownStatus(r)} />
                    {published?.[r.id] && <span className="badge green" style={{ marginLeft: 6 }} title={`Pubblicato nel portale cliente il ${fmtDateTime(published[r.id])}`}>Nel portale</span>}
                    <div className="cell-meta">{statusLine(r, client?.timezone || 'Europe/Rome')}</div>
                  </td>
                  <td className="col-actions">
                    <div className="row">
                      {primary}
                      <RowMenu label={`Altre azioni per il report ${r.content?.period?.label || ''}`.trim()} items={[
                        { label: 'Anteprima', onClick: () => open(r, 'preview') },
                        { label: 'Apri', onClick: () => open(r), hidden: !sent },
                        { label: downloading === r.id ? 'Preparazione PDF…' : r.status === 'draft' ? 'Scarica PDF (bozza)' : 'Scarica PDF', onClick: () => download(r), disabled: downloading === r.id, hidden: sent },
                        { label: 'Copia testo', onClick: () => copyText(r) },
                        { label: 'Pubblica nel portale cliente', onClick: () => setToPublish({ report: r, publish: true }), hidden: !client || !published || !!published[r.id] },
                        { label: 'Rimuovi dal portale', onClick: () => setToPublish({ report: r, publish: false }), hidden: !client || !published || !published[r.id] },
                        { label: 'Elimina', danger: true, onClick: () => setToDelete(r) },
                      ]} />
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        </div>
        )}
      </div>

      <ConfirmModal open={!!toDelete} title="Eliminare il report?" confirmLabel="Elimina" onClose={() => setToDelete(null)} onConfirm={() => del(toDelete)}>
        {toDelete && <p style={{ margin: 0 }}>Il report <b>{toDelete.content?.period?.label || periodLabel(toDelete.kind, toDelete.period_start, toDelete.period_end)}</b>{toDelete.status === 'sent' ? ', già inviato,' : ''} viene eliminato definitivamente, con i testi modificati e gli esempi approvati. Non si può annullare.</p>}
      </ConfirmModal>

      <ConfirmModal open={!!toPublish} danger={toPublish?.publish === false} title={toPublish?.publish ? 'Pubblicare nel portale cliente?' : 'Rimuovere dal portale cliente?'}
        confirmLabel={toPublish?.publish ? 'Pubblica' : 'Rimuovi'} onClose={() => setToPublish(null)} onConfirm={() => setPortal(toPublish.report, toPublish.publish)}>
        {toPublish && (toPublish.publish ? (
          <>
            <p style={{ margin: 0 }}>Il cliente potrà vedere e scaricare il PDF del report <b>{toPublish.report.content?.period?.label || periodLabel(toPublish.report.kind, toPublish.report.period_start, toPublish.report.period_end)}</b> nel portale cliente, con i testi salvati (non viene inviata nessuna email).</p>
            {toPublish.report.status === 'draft' && <div className="callout warn small" role="note" style={{ marginTop: 10 }}>È ancora una <b>bozza</b>: il cliente la vedrà così com’è salvata ora. Le modifiche che salverai dopo compariranno anche nel portale.</div>}
          </>
        ) : <p style={{ margin: 0 }}>Il report non sarà più visibile né scaricabile nel portale cliente. Il report resta qui in WiSiAgent.</p>)}
      </ConfirmModal>

      <Modal open={genOpen} title="Genera report" onClose={() => setGenOpen(false)} width={640}>
        <div className="row wrap" role="radiogroup" aria-label="Tipo di report" style={{ gap: 6, marginBottom: 12 }}>
          {Object.entries(KIND_LABEL).map(([k, l]) => (
            <button key={k} type="button" role="radio" aria-checked={kind === k} className={`btn sm ${kind === k ? 'primary' : ''}`} onClick={() => { setKind(k); setPick(null) }}>{l}</button>
          ))}
        </div>
        {kind === 'custom' ? (
          <div className="row">
            <div><label className="label">Da</label><input type="date" className="input" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} /></div>
            <div><label className="label">A</label><input type="date" className="input" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} /></div>
          </div>
        ) : (
          <div className="row wrap" role="radiogroup" aria-label="Periodo" style={{ gap: 6 }}>
            {options.map((o) => (
              <button key={o.start} type="button" role="radio" aria-checked={pick?.start === o.start} className={`chip ${pick?.start === o.start ? 'on' : ''}`} onClick={() => setPick(o)}
                style={{ cursor: 'pointer', borderColor: pick?.start === o.start ? 'var(--accent, var(--teal))' : undefined, fontWeight: pick?.start === o.start ? 600 : 400 }}>
                {o.label}{o.current ? ' (in corso)' : ''}
              </button>
            ))}
          </div>
        )}
        <div className="field" style={{ marginTop: 12, maxWidth: 360 }}>
          <label className="label" htmlFor="gen-lang">Lingua del report</label>
          <select id="gen-lang" className="select" value={genLang} onChange={(e) => setGenLang(e.target.value)}>
            <option value="">Predefinita: {defaultLangText}</option>
            {LANGS.map((l) => <option key={l.code} value={l.code}>{l.name}</option>)}
          </select>
        </div>
        <div className="hint" style={{ marginTop: 10 }}>
          Il report conta conversazioni, messaggi, feedback, canali, paesi e vocali del periodo, li confronta con il periodo precedente quando ci sono dati, classifica i temi e scrive introduzione, commenti e conclusioni a partire da questi numeri. Arriva come bozza: puoi modificare tutti i testi prima di approvarlo.
          {pick?.current ? ' Il periodo scelto non è ancora finito: i numeri arrivano fino a oggi.' : ''}
        </div>
        {volume?.low && (
          <div className="callout warn small" role="note" style={{ marginTop: 10 }}>
            <b>Pochi dati nel periodo:</b> {volume.conversations === 1 ? 'una conversazione' : `${volume.conversations} conversazioni`} in {volume.active_days === 1 ? 'un giorno' : `${volume.active_days} giorni`} di attività
            (servono almeno {volume.thresholds?.conversations || 20} conversazioni e {volume.thresholds?.days || 7} giorni per indicazioni di tendenza).
            Il report sarà breve: numeri e temi che emergono, senza priorità. Puoi attendere la fine del periodo o scegliere un periodo più ampio.
          </div>
        )}
        {volume && volume.conversations === 0 && <div className="callout small" role="note" style={{ marginTop: 10 }}>Nel periodo non ci sono conversazioni.</div>}
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}>{dup ? (
          <div className="callout warn small" role="alert" style={{ flex: 1 }}>
            <div><b>Esiste già un report per questo periodo e tipo</b> ({dup.map((r) => `${REPORT_EMAIL && r.status === 'sent' ? 'inviato' : r.status === 'approved' ? 'approvato' : 'bozza'} del ${fmtDate(r.created_at)}`).join(', ')}).</div>
            <div className="row wrap" style={{ gap: 6, marginTop: 8, justifyContent: 'flex-end' }}>
              <button type="button" className="btn sm ghost" onClick={() => setDup(null)} disabled={busy}>Annulla</button>
              <button type="button" className="btn sm" onClick={() => generate('anyway')} disabled={busy}>Genera comunque</button>
              {dup.some((r) => r.status !== 'sent') && <button type="button" className="btn sm primary" onClick={() => generate('replace')} disabled={busy}>{busy ? 'Generazione…' : dup.every((r) => r.status !== 'sent') ? 'Sostituisci la bozza' : 'Sostituisci le bozze'}</button>}
            </div>
          </div>
        ) : <button className="btn primary" disabled={busy || !chosen} onClick={() => generate()}>{busy ? 'Generazione…' : volume?.low ? 'Genera comunque' : 'Genera bozza'}</button>}</div>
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
                <button type="button" className="btn sm" disabled={downloading === edit.id} onClick={() => download(edit, edit)} title="Con i testi che vedi, anche se non ancora salvati">{downloading === edit.id ? 'Preparazione…' : edit.status === 'draft' ? 'Scarica PDF (bozza)' : 'Scarica PDF'}</button>
              </div>
            </div>
            {tab === 'text' ? (
              <>
                <div className="field"><label className="label">Oggetto email</label><input className="input" value={edit.subject || ''} onChange={(e) => setEdit({ ...edit, subject: e.target.value })} disabled={!editable(edit)} /></div>
                {v2(edit) ? <SectionsEditor report={edit} setText={setText} setTheme={setTheme} setEdit={setEdit} setToast={setToast} disabled={!editable(edit)} welcome={normalizeWidget(client?.widget).welcome} /> : (
                  <div className="field"><label className="label">Contenuto (Markdown)</label><textarea className="textarea mono" style={{ minHeight: 380 }} value={edit.body_md || ''} onChange={(e) => setEdit({ ...edit, body_md: e.target.value })} disabled={!editable(edit)} /></div>
                )}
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
            {REPORT_EMAIL ? <>
            <RecipientsEditor list={recips} custom={!!edit.recipients_custom} canEdit={hasFlow} need={need && !recips.length}
              onChange={saveRecipients} onReset={resetRecipients} clientList={client?.report_recipients || []} />
            {mail && !mail.configured && (
              <div className="callout warn small" role="note" style={{ marginBottom: 10 }}><b>Invio non disponibile.</b> {mail.reason}</div>
            )}
            {mail?.configured && !mail.from_configured && (
              <div className="callout small" role="note" style={{ marginBottom: 10 }}>{mail.reason}</div>
            )}
            <ReportState report={edit} tz={tz} />
            {plan ? (
              <div className="report-plan" role="group" aria-labelledby="report-plan-title">
                <div id="report-plan-title" className="label">Quando inviarlo</div>
                <div className="row wrap" style={{ gap: 8, alignItems: 'flex-end' }}>
                  <div><label className="label small" htmlFor="plan-date">Data</label><input id="plan-date" type="date" className="input" value={plan.date} min={partsInTz(now(), tz).date} onChange={(e) => setPlan({ ...plan, date: e.target.value })} /></div>
                  <div><label className="label small" htmlFor="plan-time">Ora</label><input id="plan-time" type="time" step="300" className="input" value={plan.time} onChange={(e) => setPlan({ ...plan, time: e.target.value })} /></div>
                  <span className="small secondary" style={{ paddingBottom: 10 }}>Fuso orario del cliente: {tz.replace(/_/g, ' ')}</span>
                </div>
                <div className="hint">Parte da solo entro 5 minuti dall’ora scelta, ai destinatari qui sopra. Finché non è partito puoi cambiare l’ora o annullare.</div>
                <div className="row wrap" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 8 }}>
                  <button type="button" className="btn ghost" onClick={() => setPlan(null)}>Annulla</button>
                  <button type="button" className="btn primary" disabled={!plan.date || !plan.time} onClick={confirmPlan}>{edit.status === 'scheduled' ? 'Cambia programmazione' : edit.status === 'draft' ? 'Approva e programma' : 'Programma l’invio'}</button>
                </div>
              </div>
            ) : resend ? (
              <div className="callout warn small" role="alertdialog" aria-labelledby="resend-title">
                <div id="resend-title"><b>Questo report è già stato inviato</b>{edit.sent_at ? ` il ${fmtInTz(edit.sent_at, tz)}` : ''}. Vuoi mandarlo di nuovo a {recips.join(', ')}?</div>
                <div className="row wrap" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 8 }}>
                  <button type="button" className="btn sm ghost" onClick={() => setResend(false)} disabled={busy}>No</button>
                  <button type="button" className="btn sm primary" onClick={() => sendNow(true)} disabled={busy}>{busy ? 'Invio…' : 'Sì, invia di nuovo'}</button>
                </div>
              </div>
            ) : (
              <div className="row wrap report-actions">
                {edit.status === 'draft' && <>
                  <button className="btn" onClick={save}>Salva bozza</button>
                  {hasFlow && <button className="btn" onClick={approve}>Approva</button>}
                  {hasFlow && <button className="btn" onClick={openPlan}>Approva e programma l’invio…</button>}
                  <button className="btn primary" disabled={busy || mail?.configured === false} title={mail?.configured === false ? mail.reason : 'Il PDF viene allegato all’email'} onClick={() => sendNow()}>{busy ? 'Invio…' : 'Approva e invia ora'}</button>
                </>}
                {['approved', 'error', 'scheduled'].includes(edit.status) && <>
                  <button className="btn ghost" onClick={backToDraft}>Riporta in bozza</button>
                  {edit.status === 'scheduled' && <button className="btn" onClick={cancelPlan}>Annulla programmazione</button>}
                  {hasFlow && <button className="btn" onClick={openPlan}>{edit.status === 'scheduled' ? 'Cambia programmazione…' : 'Programma l’invio…'}</button>}
                  <button className="btn primary" disabled={busy || mail?.configured === false} title={mail?.configured === false ? mail.reason : 'Il PDF viene allegato all’email'} onClick={() => sendNow()}>{busy ? 'Invio…' : 'Invia ora'}</button>
                </>}
                {edit.status === 'sent' && <button className="btn" disabled={busy || mail?.configured === false} onClick={() => (recips.length ? setResend(true) : askRecipients())}>Invia di nuovo…</button>}
              </div>
            )}
            </> : (
              <>
                <ApprovalState report={edit} tz={tz} unsaved={unsaved} />
                <div className="row wrap report-actions">
                  <button className="btn" onClick={save} disabled={!unsaved}>{edit.status === 'draft' ? 'Salva bozza' : 'Salva modifiche'}</button>
                  {(edit.status === 'draft' || unsaved || editedAfterApproval(edit)) && <button className="btn" onClick={approve}>{edit.status === 'draft' ? 'Approva' : 'Approva di nuovo'}</button>}
                  <button className="btn primary" disabled={downloading === edit.id} onClick={() => download(edit, edit)}>{downloading === edit.id ? 'Preparazione…' : edit.status === 'draft' ? 'Scarica PDF (bozza)' : 'Scarica PDF'}</button>
                </div>
              </>
            )}
          </>
        )}
      </Modal>
    </div>
  )
}

const TEXTS = [
  ['intro', 'Introduzione', 'Sintesi del periodo: di cosa hanno chiesto gli utenti, in modo concreto.'],
  ['numbers', 'Numero di conversazioni: commento', 'Commento ai numeri e al confronto con il periodo precedente (i numeri nel PDF sono calcolati e non si modificano).'],
  ['themes', 'Temi: commento', 'Cosa indicano i temi principali.'],
  ['faq', 'Domande più frequenti: commento', 'Cosa indicano le domande che ricorrono (i gruppi, i conteggi e le percentuali sono calcolati e non si modificano).'],
  ['quality', 'Qualità e lacune', 'Risposte con fonte, domande senza risposta, rimandi agli uffici, contenuti mancanti.'],
  ['conclusions', 'Conclusioni e priorità', 'Cosa emerge e cosa migliorare nel periodo successivo.'],
]

/** Editable texts of a sectioned report; the figures stay as computed. */
function SectionsEditor({ report, setText, setTheme, setEdit, setToast, disabled, welcome }) {
  const t = report.content?.text || {}
  const cats = report.content?.themes?.categories || []
  return (
    <div className="col" style={{ gap: 4 }}>
      <div className="hint" style={{ marginTop: 0 }}><b>Lingua del report: {langName(report.content?.lang || 'it')}</b> (testi, titoli, grafici e PDF). Testi generati dai dati di {report.content?.period?.label || 'questo periodo'}: puoi correggerli prima dell’approvazione. Markdown semplice: **grassetto**, elenchi con “- ”, link [testo](https://…).</div>
      <TextCheck check={report.content?.text_check} />
      {TEXTS.map(([k, label, hint]) => (
        <div className="field" key={k}>
          <label className="label" htmlFor={`rt-${k}`}>{label}</label>
          <textarea id={`rt-${k}`} className="textarea" style={{ minHeight: k === 'conclusions' || k === 'quality' ? 150 : 100 }} value={t[k] || ''} onChange={(e) => setText(k, e.target.value)} disabled={disabled} />
          <div className="hint">{hint}{!t[k] ? ' Vuoto: la parte di testo non compare nel PDF.' : ''}</div>
        </div>
      ))}
      <ReportExamples report={report} onChange={setEdit} setToast={setToast} disabled={disabled} welcome={welcome} />
      {cats.length > 0 && (
        <div className="field">
          <label className="label">Temi (nome e descrizione; le percentuali sono calcolate)</label>
          {cats.map((c, i) => (
            <div key={i} className="row wrap" style={{ gap: 8, marginBottom: 6, alignItems: 'flex-start' }}>
              <input className="input" style={{ flex: '1 1 180px' }} aria-label={`Nome del tema ${i + 1}`} value={c.name} onChange={(e) => setTheme(i, 'name', e.target.value)} disabled={disabled} />
              <input className="input" style={{ flex: '3 1 320px' }} aria-label={`Descrizione del tema ${i + 1}`} value={c.description} onChange={(e) => setTheme(i, 'description', e.target.value)} disabled={disabled} />
              <span className="mono small" style={{ alignSelf: 'center', minWidth: 52, textAlign: 'right' }}>{String(c.pct).replace('.', ',')}%</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/** What the automatic check did on the generated texts (report-text.ts): only for the administrator, never in the PDF. */
function TextCheck({ check }) {
  if (!check) return null
  const removed = check.removed || []
  if (!check.low && !removed.length && !check.regenerated) return null
  return (
    <div className="callout small" role="note" style={{ margin: '6px 0 10px' }}>
      {check.low && <div><b>Periodo con pochi dati:</b> testi brevi, senza priorità; in fondo alle conclusioni c’è una frase sul campione limitato.</div>}
      {(removed.length > 0 || check.regenerated) && (
        <details style={{ marginTop: check.low ? 6 : 0 }}>
          <summary style={{ cursor: 'pointer' }}>
            Controllo automatico: {check.regenerated ? 'testi riscritti una volta' : ''}{check.regenerated && removed.length ? ', ' : ''}{removed.length ? `${removed.length} ${removed.length === 1 ? 'frase tolta' : 'frasi tolte'}` : ''} perché parlavano del report, della piattaforma o di dati non presenti, o erano priorità senza un esempio concreto
          </summary>
          {removed.length > 0 && (
            <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
              {removed.map((x, i) => <li key={i}>“{x.sentence.replace(/^\s*([-*+]|\d+[.)])\s+/, '')}” <span className="secondary">({x.why})</span></li>)}
            </ul>
          )}
        </details>
      )}
    </div>
  )
}

// ------------------------------------------------------------------ approval and sending (migration 0031)
/** Who receives the report: the ones chosen for it, otherwise the client's current ones (as send-report does). */
function recipientsOf(r, client) {
  const list = r?.recipients_custom ? r.recipients : client?.report_recipients
  return [...new Set((list || []).map((x) => String(x || '').trim()).filter(Boolean))]
}
/** Wall-clock date and time in a time zone → the instant (two passes settle daylight-saving changes). */
function zonedToUtc(date, time, tz) {
  const [y, m, d] = String(date).split('-').map(Number), [hh, mm] = String(time).split(':').map(Number)
  if (!y || !m || !d || Number.isNaN(hh) || Number.isNaN(mm)) return null
  const wall = Date.UTC(y, m - 1, d, hh, mm)
  let t = wall
  for (let i = 0; i < 2; i++) {
    const p = partsInTz(new Date(t).toISOString(), tz)
    const [py, pm, pd] = p.date.split('-').map(Number), [ph, pmi] = p.time.split(':').map(Number)
    t += wall - Date.UTC(py, pm - 1, pd, ph, pmi) // move by the gap between the wanted and the shown wall-clock time
  }
  return new Date(t)
}
function partsInTz(iso, tz) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  const p = Object.fromEntries(f.formatToParts(new Date(iso)).map((x) => [x.type, x.value]))
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` }
}
const defaultPlan = (tz) => { const t = partsInTz(new Date(Date.now() + 86400000).toISOString(), tz); return { date: t.date, time: '09:00' } }
function fmtInTz(iso, tz) {
  try { return new Intl.DateTimeFormat('it-IT', { timeZone: tz, day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(iso)) } catch { return fmtDateTime(iso) }
}
/** The line under the status badge in the list. */
function statusLine(r, tz) {
  if (!REPORT_EMAIL) {
    if (r.status === 'draft') return `Creato ${fmtDateTime(r.created_at)}`
    if (editedAfterApproval(r)) return 'Modificato dopo l’approvazione'
    return r.approved_at ? `Approvato il ${fmtInTz(r.approved_at, tz)}` : 'Approvato'
  }
  if (r.status === 'sent' && r.sent_at) return `Inviato il ${fmtInTz(r.sent_at, tz)}`
  if (r.status === 'scheduled' && r.scheduled_at) return `Parte il ${fmtInTz(r.scheduled_at, tz)}`
  if (r.status === 'sending') return 'In invio adesso'
  if (r.status === 'error') return r.error ? `Non inviato: ${r.error}` : 'Invio non riuscito'
  if (r.status === 'approved') return r.approved_at ? `Approvato il ${fmtInTz(r.approved_at, tz)}, non inviato` : 'Approvato, non inviato'
  return `Creato ${fmtDateTime(r.created_at)}`
}
/** Where the report stands, above the actions. */
function ReportState({ report: r, tz }) {
  if (r.status === 'draft') return null
  const text = statusLine(r, tz)
  return <div className={`callout small ${r.status === 'error' ? 'warn' : ''}`} role="status" style={{ marginBottom: 10 }}><StatusBadge status={r.status} /> <span style={{ marginLeft: 6 }}>{text}{r.status !== 'sent' && r.status !== 'sending' ? '. I testi si modificano dopo “Riporta in bozza”.' : ''}</span></div>
}
const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/
/**
 * Recipients of this report, changeable here: add (Enter, comma or "Aggiungi", several pasted at once) and remove; the
 * change is saved at once and applies only to this report. "Usa quelli del cliente" goes back to Impostazioni → Report.
 */
function RecipientsEditor({ list, custom, canEdit, need, onChange, onReset, clientList }) {
  const [text, setText] = useState('')
  const [bad, setBad] = useState('')
  const add = () => {
    const parts = text.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean)
    if (!parts.length) return
    const wrong = parts.filter((x) => !EMAIL_RE.test(x))
    if (wrong.length) return setBad(`Indirizzo non valido: ${wrong.join(', ')}`)
    setBad(''); setText('')
    onChange([...new Set([...list, ...parts])])
  }
  return (
    <div className={`report-recipients ${need ? 'need' : ''}`}>
      <div className="row between wrap" style={{ gap: 6 }}>
        <span className="label" id="report-recipients-label" style={{ margin: 0 }}>Destinatari</span>
        <span className="small secondary">{custom ? 'scelti per questo report' : 'quelli delle impostazioni del cliente'}{custom && <> · <button type="button" className="linklike" onClick={onReset}>usa quelli del cliente{clientList.length ? ` (${clientList.length})` : ''}</button></>}</span>
      </div>
      {list.length > 0 ? (
        <ul className="recipient-chips" aria-labelledby="report-recipients-label">
          {list.map((e) => (
            <li key={e} className="chip">
              <span className="mono">{e}</span>
              {canEdit && <button type="button" className="chip-x" aria-label={`Togli ${e}`} onClick={() => onChange(list.filter((x) => x !== e))}>×</button>}
            </li>
          ))}
        </ul>
      ) : <p className={`small ${need ? '' : 'secondary'}`} role={need ? 'alert' : undefined} style={{ margin: '6px 0' }}>{need ? <b>Mancano i destinatari: aggiungine almeno uno qui sotto, poi invia.</b> : 'Nessun destinatario.'}</p>}
      {canEdit ? (
        <div className="row wrap" style={{ gap: 6 }}>
          <input id="report-recipient-input" className="input mono" type="email" multiple placeholder="nome@cliente.ch" aria-label="Aggiungi un destinatario" value={text}
            onChange={(e) => { setText(e.target.value); setBad('') }} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add() } }} style={{ flex: '1 1 220px' }} />
          <button type="button" className="btn sm" onClick={add} disabled={!text.trim()}>Aggiungi</button>
        </div>
      ) : <div className="hint">Esegui la migrazione 0031 per scegliere i destinatari di un singolo report; intanto vale l’elenco in Impostazioni → Report.</div>}
      {bad && <div className="hint" role="alert" style={{ color: 'var(--danger)' }}>{bad}</div>}
    </div>
  )
}

// ------------------------------------------------------------------ without sending (REPORT_EMAIL off)
/** Texts can be changed: only drafts while sending is on; always while it is off (an approved report is approved again). */
const editable = (r) => (REPORT_EMAIL ? r.status === 'draft' : true)
/** The status shown: with sending off there is no "Programmato" or "Inviato", only Bozza and Approvato. */
const shownStatus = (r) => (REPORT_EMAIL || r.status === 'draft' ? r.status : 'approved')
const editedAfterApproval = (r) => !!(r.approved_at && r.edited_at && r.edited_at > r.approved_at)
/** Where an open report stands while sending is off. */
function ApprovalState({ report: r, tz, unsaved }) {
  const text = r.status === 'draft'
    ? 'Bozza: il PDF scaricato porta “_BOZZA” nel nome del file.'
    : editedAfterApproval(r) ? `Modificato dopo l’approvazione${r.approved_at ? ` del ${fmtInTz(r.approved_at, tz)}` : ''}: “Approva di nuovo” lo conferma.`
      : `Approvato${r.approved_at ? ` il ${fmtInTz(r.approved_at, tz)}` : ''}. I testi restano modificabili: dopo una modifica “Approva di nuovo” lo conferma.`
  return (
    <div className={`callout small ${editedAfterApproval(r) ? 'warn' : ''}`} role="status" style={{ margin: '10px 0' }}>
      <StatusBadge status={shownStatus(r)} /> <span style={{ marginLeft: 6 }}>{text}{unsaved ? ' Ci sono modifiche non salvate.' : ''}</span>
    </div>
  )
}
