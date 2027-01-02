import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase, callFunction } from '../../../lib/supabase'
import { fmtDateTime } from '../../../lib/utils'
import { ConfirmModal } from '../../../components/ui'
import { PLANS } from '../../../lib/plans'
import { CheckResult } from '../../../components/integrations/Guide'
import { byKey } from '../../../lib/integrations'
import { useAuth } from '../../../lib/auth'

/**
 * Integrazioni › Google Calendar (migration 0036): bookings in the owner's calendar. The configuration (not secret) is
 * saved straight to wa_actions with RLS; the server-only work (calendar check, preview, cancelling) goes through the
 * `actions` function. The guide (src/lib/integrations) gets the calendar ID field as its slot; the settings below it
 * are services, hours, rules and notifications; then upcoming appointments and the registry of every operation
 * (wa_action_runs, test chats excluded).
 * Plans: bookings are included from Starter up, but no plan limit is enforced (see src/lib/plans.js).
 */

const DAYS = [[1, 'Lunedì'], [2, 'Martedì'], [3, 'Mercoledì'], [4, 'Giovedì'], [5, 'Venerdì'], [6, 'Sabato'], [0, 'Domenica']]
const DEFAULT_HOURS = { 1: [['09:00', '13:00'], ['15:00', '19:00']], 2: [['09:00', '13:00'], ['15:00', '19:00']], 3: [['09:00', '13:00'], ['15:00', '19:00']], 4: [['09:00', '13:00'], ['15:00', '19:00']], 5: [['09:00', '13:00'], ['15:00', '19:00']], 6: [['09:00', '13:00']], 0: [] }
const newId = () => `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`

function formFrom(row, client) {
  const c = row?.config || {}
  return {
    enabled: !!row?.enabled,
    calendar_id: c.calendar_id || '',
    timezone: c.timezone || client.timezone || 'Europe/Rome',
    services: Array.isArray(c.services) && c.services.length ? c.services.map((s) => ({ id: s.id || newId(), name: s.name || '', minutes: s.minutes || 30, price: s.price || '' })) : [{ id: newId(), name: '', minutes: 30, price: '' }],
    hours: Object.fromEntries(DAYS.map(([d]) => [d, Array.isArray(c.hours?.[d]) ? c.hours[d].map((iv) => [iv[0], iv[1]]) : (row ? [] : DEFAULT_HOURS[d])])),
    buffer_minutes: c.buffer_minutes ?? 0,
    min_notice_hours: c.min_notice_minutes != null ? Math.round((c.min_notice_minutes / 60) * 10) / 10 : 2,
    max_days_ahead: c.max_days_ahead ?? 60,
    slot_step_minutes: c.slot_step_minutes ?? 30,
    contact: c.contact || 'any',
    closed_dates: (c.closed_dates || []).join('\n'),
    notify_email: c.notify_email || '',
    mail_from_name: c.mail?.from_name || '',
    mail_reply_to: c.mail?.reply_to || '',
  }
}

function configFrom(f) {
  return {
    calendar_id: f.calendar_id.trim(),
    timezone: f.timezone,
    services: f.services.filter((s) => s.name.trim()).map((s) => ({ id: s.id, name: s.name.trim(), minutes: Math.max(5, Math.round(Number(s.minutes) || 30)), ...(s.price.trim() ? { price: s.price.trim() } : {}) })),
    hours: Object.fromEntries(Object.entries(f.hours).map(([d, list]) => [d, list.filter(([a, b]) => a && b && a < b)])),
    buffer_minutes: Math.max(0, Math.round(Number(f.buffer_minutes) || 0)),
    min_notice_minutes: Math.max(0, Math.round((Number(f.min_notice_hours) || 0) * 60)),
    max_days_ahead: Math.min(365, Math.max(1, Math.round(Number(f.max_days_ahead) || 60))),
    slot_step_minutes: Math.min(240, Math.max(5, Math.round(Number(f.slot_step_minutes) || 30))),
    contact: f.contact,
    closed_dates: [...new Set(f.closed_dates.split(/[\s,;]+/).map((x) => x.trim()).filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x)))].sort(),
    notify_email: f.notify_email.trim(),
    mail: { from_name: f.mail_from_name.trim(), reply_to: f.mail_reply_to.trim() },
  }
}

/** What still keeps the action from working, in the owner's words. */
function missing(cfg) {
  const out = []
  if (!cfg.calendar_id) out.push('l’ID del calendario')
  if (!cfg.services.length) out.push('almeno un servizio')
  if (!Object.values(cfg.hours).some((l) => l.length)) out.push('almeno un giorno con gli orari')
  return out
}


const GCAL = byKey('google-calendar').guide.check
/** The `actions` check answer in the guide's terms ({ ok, code, info, detail }). */
const asCheck = (r) => (r.ok ? { ok: true, info: { name: r.name, timezone: r.timezone } } : { ok: false, code: r.code || 'unavailable', detail: r.detail || r.message })

export function useCalendarModel(client, setToast) {
  const [row, setRow] = useState(undefined) // undefined: loading; null: never configured
  const [noTable, setNoTable] = useState(false)
  const [f, setF] = useState(null)
  const [saved, setSaved] = useState(null)
  const [info, setInfo] = useState(null)
  const [busy, setBusy] = useState('')
  const [slotRes, setSlotRes] = useState(null)
  const [preview, setPreview] = useState(null)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)

  useEffect(() => {
    supabase.from('wa_actions').select('*').eq('client_id', client.id).eq('kind', 'booking').maybeSingle().then(({ data, error: e }) => {
      if (e) { setNoTable(true); setRow(null); return }
      setRow(data || null)
      const form = formFrom(data, client)
      setF(form); setSaved(form)
    })
    callFunction('actions', { mode: 'info', client_id: client.id }).then(setInfo).catch(() => setInfo({ error: true }))
  }, [client.id])

  const dirty = useMemo(() => f && saved && JSON.stringify(f) !== JSON.stringify(saved), [f, saved])
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }))

  async function save(nextEnabled = row?.enabled ?? false, form = f) {
    setError('')
    const cfg = configFrom(form)
    const miss = missing(cfg)
    if (nextEnabled && miss.length) { setError(`Per attivare le prenotazioni manca ${miss.join(', ')}.`); return false }
    setBusy('save')
    // keys of config.mail this form does not edit (the future own-domain sender) are kept
    const payload = { client_id: client.id, kind: 'booking', enabled: nextEnabled, config: { ...cfg, mail: { ...(row?.config?.mail || {}), ...cfg.mail } }, updated_at: new Date().toISOString() }
    const { data, error: e } = await supabase.from('wa_actions').upsert(payload, { onConflict: 'client_id,kind' }).select('*').single()
    setBusy('')
    if (e) { setError(`Non salvato: ${e.message}`); return false }
    setRow(data)
    const next = formFrom(data, client)
    setF(next); setSaved(next)
    setToast(nextEnabled ? 'Salvato: l’assistente può prendere prenotazioni' : 'Salvato')
    return true
  }

  async function run(id = f?.calendar_id) {
    const cal = String(id || '').trim()
    if (!cal) return { ok: false, code: 'no_id' }
    return asCheck(await callFunction('actions', { mode: 'check', client_id: client.id, calendar_id: cal }))
  }

  /** The guide's step 5: save the ID (the rest of the configuration as it is) and check it straight away. */
  async function saveAndCheck() {
    setSlotRes(null)
    if (!f.calendar_id.trim()) { setSlotRes({ ok: false, code: 'no_id' }); return null }
    if (dirty && !(await save(row?.enabled ?? false))) return null
    setBusy('check')
    let r
    try { r = await run() } catch (e) { r = { ok: false, code: 'unavailable', detail: e.message } }
    setSlotRes(r); setBusy('')
    return r
  }

  async function showPreview() {
    if (dirty) { setError('Salva prima le modifiche: l’anteprima usa la configurazione salvata.'); return }
    setBusy('preview'); setPreview(null)
    try { setPreview(await callFunction('actions', { mode: 'preview', client_id: client.id })) }
    catch (e) { setPreview({ error: e.message }) }
    setBusy('')
  }

  if (row === undefined || !f) return { loading: true }
  if (noTable) return { loading: false, blocked: <div className="callout warn">Le prenotazioni non sono ancora attive su questo database: esegui la migrazione <span className="mono">0036_actions.sql</span>.</div> }

  const cfg = configFrom(f)
  const miss = missing(cfg)
  const linked = !!row?.config?.calendar_id

  const slot = ({ next }) => (
    <form className="ig-inline-form" onSubmit={async (e) => { e.preventDefault(); const r = await saveAndCheck(); if (r?.ok) next() }}>
      <div className="field" style={{ marginBottom: 0 }}>
        <label className="label" htmlFor="act-cal">ID calendario</label>
        <input id="act-cal" className="input mono" placeholder="esempio@group.calendar.google.com" value={f.calendar_id} onChange={(e) => { set('calendar_id', e.target.value); setSlotRes(null) }} />
      </div>
      <button type="submit" className="btn primary flow-main-btn" disabled={!!busy || !f.calendar_id.trim()}>{busy === 'check' || busy === 'save' ? 'Controllo…' : 'Controlla e continua'}</button>
      <CheckResult check={GCAL} res={slotRes} />
    </form>
  )
  const rules = ({ next }) => (
    <div className="ig-inline-form cal-rules">
      <h3 className="act-h" style={{ marginTop: 0 }}>Servizi</h3>
      <Services f={f} set={set} />
      <h3 className="act-h">Orari in cui prendi appuntamenti</h3>
      <Hours f={f} set={set} />
      {error && <div className="callout danger small" role="alert">{error}</div>}
      <button type="button" className="btn primary flow-main-btn" disabled={!!busy}
        onClick={async () => { setError(''); if (miss.length) { setError(`Manca ${miss.join(', ')}.`); return } if (!dirty || await save(row?.enabled ?? false)) next() }}>{busy === 'save' ? 'Salvo…' : 'Avanti'}</button>
    </div>
  )

  const settings = linked ? (
    <CalendarSettings {...{ client, f, set, row, miss, dirty, busy, error, info, preview, save, showPreview }} />
  ) : null

  const extras = row ? (
    <>
      <Bookings client={client} reload={reload} onChange={() => setReload((n) => n + 1)} setToast={setToast} />
      <Registry client={client} reload={reload} kind="booking" />
    </>
  ) : null

  return {
    loading: false,
    connected: !!(row?.enabled && row?.config?.calendar_id),
    values: { service_account: info?.service_account || '' },
    startAt: linked ? 'paste' : undefined,
    flow: { calendar: slot, rules },
    run: (input) => run(input || f.calendar_id),
    // the last step: the calendar answers and the configuration is complete; then bookings are switched on
    finalRun: async () => {
      const m = missing(configFrom(saved))
      if (m.length) return { ok: false, code: 'incomplete', info: { missing: m } }
      return run(saved.calendar_id)
    },
    finish: async () => { if (!(await save(true, saved))) throw new Error('Non siamo riusciti ad attivare le prenotazioni: riprova.') },
    doneTitle: 'Le prenotazioni sono attive',
    summary: <>L’assistente propone gli orari liberi del calendario e scrive gli appuntamenti. <span className="mono">{row?.config?.calendar_id}</span></>,
    links: <Link className="btn primary" to={`/clients/${client.id}/tests`}>Prova in chat</Link>,
    settings,
    extras,
    disconnect: linked ? {
      label: 'Scollega il calendario',
      text: 'L’assistente smette di prendere prenotazioni e dimentica l’ID del calendario. Servizi, orari e appuntamenti già presi restano. Per togliere del tutto l’accesso, in Google Calendar smetti di condividere il calendario con l’indirizzo dell’assistente.',
      run: () => save(false, { ...saved, calendar_id: '' }),
    } : null,
    applyHandoff: (h) => { if (!h.calendar_id) return null; set('calendar_id', h.calendar_id); setSlotRes(null); return 'paste' },
  }
}

function CalendarSettings({ client, f, set, row, miss, dirty, busy, error, info, preview, save, showPreview }) {
  const starter = PLANS.find((p) => p.bookings)
  return (
    <>
      <div className="ig-settings-head">
        <div className="small secondary">Le prenotazioni sono incluse da {starter?.name || 'Starter'} in su (i limiti dei piani non sono ancora attivi).</div>
        <div className="row" style={{ gap: 10 }}>
          <span className={`badge ${row?.enabled ? 'green' : miss.length ? 'yellow' : 'muted'}`}>{row?.enabled ? 'Prenotazioni attive' : miss.length ? 'Da completare' : 'Spente'}</span>
          <button type="button" className={`btn sm ${row?.enabled ? '' : 'primary'}`} disabled={!!busy} onClick={() => save(!row?.enabled)}>
            {row?.enabled ? 'Disattiva' : 'Attiva'}
          </button>
        </div>
      </div>
<h3 className="act-h">Servizi</h3>
      <Services f={f} set={set} />

      <h3 className="act-h">Orari in cui prendi appuntamenti</h3>
      <Hours f={f} set={set} />
      <div className="field" style={{ marginTop: 12 }}>
        <label className="label" htmlFor="act-closed">Giorni di chiusura (uno per riga, AAAA-MM-GG)</label>
        <textarea id="act-closed" className="textarea mono" style={{ minHeight: 64 }} placeholder="2026-12-25" value={f.closed_dates} onChange={(e) => set('closed_dates', e.target.value)} />
        <div className="hint">Anche ferie e giornate piene: basta un evento nel calendario che non sia segnato come “Disponibile” e l’assistente non propone quegli orari.</div>
      </div>

      <h3 className="act-h">Regole</h3>
      <div className="grid2">
        <div className="field"><label className="label" htmlFor="act-buf">Pausa tra un appuntamento e l’altro (minuti)</label><input id="act-buf" className="input mono" type="number" min="0" step="5" value={f.buffer_minutes} onChange={(e) => set('buffer_minutes', e.target.value)} /></div>
        <div className="field"><label className="label" htmlFor="act-notice">Anticipo minimo (ore)</label><input id="act-notice" className="input mono" type="number" min="0" step="0.5" value={f.min_notice_hours} onChange={(e) => set('min_notice_hours', e.target.value)} />
          <div className="hint">Es. 2: alle 10:00 il primo orario prenotabile è alle 12:00.</div></div>
        <div className="field"><label className="label" htmlFor="act-step">Orari proposti ogni (minuti)</label><input id="act-step" className="input mono" type="number" min="5" step="5" value={f.slot_step_minutes} onChange={(e) => set('slot_step_minutes', e.target.value)} /></div>
        <div className="field"><label className="label" htmlFor="act-max">Prenotabile fino a (giorni da oggi)</label><input id="act-max" className="input mono" type="number" min="1" max="365" value={f.max_days_ahead} onChange={(e) => set('max_days_ahead', e.target.value)} /></div>
        <div className="field"><label className="label" htmlFor="act-contact">Recapito da chiedere</label>
          <select id="act-contact" className="select" value={f.contact} onChange={(e) => set('contact', e.target.value)}>
            <option value="any">Telefono o email</option><option value="phone">Solo telefono</option><option value="email">Solo email</option>
          </select>
          <div className="hint">Se il cliente lascia un’email, riceve anche la conferma per email.</div></div>
        <div className="field"><label className="label" htmlFor="act-tz">Fuso orario</label><input id="act-tz" className="input mono" value={f.timezone} onChange={(e) => set('timezone', e.target.value)} />
          <div className="hint">Di solito quello dell’assistente ({client.timezone || 'Europe/Rome'}).</div></div>
      </div>

      <h3 className="act-h">Email delle prenotazioni</h3>
      <p className="small secondary" style={{ margin: '0 0 12px', maxWidth: 620 }}>
        Conferme, spostamenti e cancellazioni partono a nome dell’attività, con il suo logo e i suoi colori, senza il nostro nome. Al cliente arriva anche il file per aggiungere l’appuntamento al calendario.
      </p>
      <div className="grid2">
        <div className="field"><label className="label" htmlFor="act-from">Nome del mittente</label>
          <input id="act-from" className="input" maxLength={70} placeholder={client.name} value={f.mail_from_name} onChange={(e) => set('mail_from_name', e.target.value)} />
          <div className="hint">Il nome che il cliente vede nella casella di posta. Vuoto: {client.name}.</div></div>
        <div className="field"><label className="label" htmlFor="act-reply">Email per le risposte</label>
          <input id="act-reply" className="input mono" placeholder={f.notify_email || client.escalation_email || 'info@tuaattivita.it'} value={f.mail_reply_to} onChange={(e) => set('mail_reply_to', e.target.value)} />
          <div className="hint">Se il cliente risponde, la risposta arriva qui.{!f.mail_reply_to && (f.notify_email || client.escalation_email) ? ` Vuoto: ${f.notify_email || client.escalation_email}.` : ''}</div></div>
      </div>
      <div className="field"><label className="label" htmlFor="act-mail">Email per le notifiche</label>
        <input id="act-mail" className="input mono" placeholder={client.escalation_email || 'tu@tuaattivita.it'} value={f.notify_email} onChange={(e) => set('notify_email', e.target.value)} />
        <div className="hint">
          {info?.email?.configured === false ? 'L’invio delle email non è ancora configurato sulla piattaforma: le prenotazioni funzionano lo stesso e le trovi qui sotto.' : 'Ti scriviamo a ogni prenotazione, spostamento, cancellazione o operazione non riuscita. Rispondendo alla notifica scrivi direttamente al cliente, se ha lasciato un’email.'}
          {!f.notify_email && client.escalation_email ? ` Vuoto: usiamo ${client.escalation_email}.` : ''}
        </div>
      </div>
      <MailPreview client={client} f={f} />

      {error && <div className="callout danger" role="alert" style={{ marginBottom: 12 }}>{error}</div>}
      <div className="row wrap" style={{ gap: 8 }}>
        <button type="button" className="btn primary" disabled={!dirty || !!busy} onClick={() => save(row?.enabled ?? false)}>{busy === 'save' ? 'Salvo…' : 'Salva'}</button>
        <button type="button" className="btn" disabled={!row || !!busy} onClick={showPreview}>{busy === 'preview' ? 'Cerco…' : 'Vedi i prossimi orari liberi'}</button>
        {!row?.enabled && !miss.length && !dirty && <span className="small secondary">Configurazione pronta: premi Attiva quando vuoi.</span>}
      </div>
      {preview && (
        <div className="callout" style={{ marginTop: 12 }}>
          {preview.error ? preview.error : !preview.service ? 'Aggiungi almeno un servizio.' : (
            <>
              <div style={{ marginBottom: 6 }}>Orari liberi per <b>{preview.service.name}</b> ({preview.service.minutes} min), come li vede l’assistente:</div>
              {preview.days.map((d) => <div key={d.date} className="small"><b>{d.day}</b>: {d.slots.length ? d.slots.join(', ') : <span className="secondary">nessun orario libero</span>}</div>)}
            </>
          )}
        </div>
      )}
      <p className="small secondary" style={{ marginTop: 12 }}>Puoi provarle nella scheda <b>Prova</b>: lì gli orari sono veri, ma le prenotazioni sono simulate e non finiscono nel calendario.</p>
    </>
  )
}


function Services({ f, set }) {
  return (
      <div className="act-services">
        {f.services.map((s, i) => (
          <div key={s.id} className="act-service">
            <input className="input" aria-label="Nome del servizio" placeholder="Es. Taglio e piega" value={s.name} onChange={(e) => set('services', f.services.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
            <label className="act-inline"><input className="input mono" type="number" min="5" step="5" aria-label="Durata in minuti" value={s.minutes} onChange={(e) => set('services', f.services.map((x, j) => (j === i ? { ...x, minutes: e.target.value } : x)))} /> min</label>
            <input className="input" aria-label="Prezzo (facoltativo)" placeholder="Prezzo (facoltativo)" value={s.price} onChange={(e) => set('services', f.services.map((x, j) => (j === i ? { ...x, price: e.target.value } : x)))} />
            <button type="button" className="btn sm ghost" aria-label={`Togli ${s.name || 'il servizio'}`} disabled={f.services.length === 1} onClick={() => set('services', f.services.filter((_, j) => j !== i))}>Togli</button>
          </div>
        ))}
        <button type="button" className="btn sm" onClick={() => set('services', [...f.services, { id: newId(), name: '', minutes: 30, price: '' }])}>Aggiungi un servizio</button>
      </div>
  )
}

function Hours({ f, set }) {
  return (
      <div className="act-hours">
        {DAYS.map(([d, label]) => {
          const list = f.hours[d] || []
          const setList = (l) => set('hours', { ...f.hours, [d]: l })
          return (
            <div key={d} className="act-day">
              <label className="row" style={{ gap: 8, minWidth: 130 }}>
                <input type="checkbox" className="checkbox" checked={list.length > 0} onChange={(e) => setList(e.target.checked ? [['09:00', '13:00']] : [])} />
                <span>{label}</span>
              </label>
              {list.length === 0 ? <span className="secondary small">Chiuso</span> : (
                <div className="row wrap" style={{ gap: 10 }}>
                  {list.map(([a, b], k) => (
                    <span key={k} className="act-iv">
                      <input className="input mono" type="time" aria-label={`${label}, dalle`} value={a} onChange={(e) => setList(list.map((iv, j) => (j === k ? [e.target.value, iv[1]] : iv)))} />
                      <span aria-hidden="true">–</span>
                      <input className="input mono" type="time" aria-label={`${label}, alle`} value={b} onChange={(e) => setList(list.map((iv, j) => (j === k ? [iv[0], e.target.value] : iv)))} />
                      {k > 0 && <button type="button" className="btn sm ghost" onClick={() => setList(list.filter((_, j) => j !== k))}>Togli</button>}
                    </span>
                  ))}
                  {list.length < 3 && <button type="button" className="btn sm ghost" onClick={() => setList([...list, ['15:00', '19:00']])}>Aggiungi una fascia</button>}
                </div>
              )}
            </div>
          )
        })}
      </div>
  )
}

/** The booking emails as they would leave, with the values typed (saved or not), and "Invia una prova". */
function MailPreview({ client, f }) {
  const { session } = useAuth()
  const [open, setOpen] = useState(false)
  const [which, setWhich] = useState('customer')
  const [data, setData] = useState(null)
  const [to, setTo] = useState(session?.user?.email || '')
  const [state, setState] = useState({ busy: '', msg: '', error: '' })
  const mail = { from_name: f.mail_from_name, reply_to: f.mail_reply_to }

  async function load() {
    setState({ busy: 'preview', msg: '', error: '' })
    try { setData(await callFunction('actions', { mode: 'mail_preview', client_id: client.id, mail, notify_email: f.notify_email })); setOpen(true); setState({ busy: '', msg: '', error: '' }) }
    catch (e) { setState({ busy: '', msg: '', error: e.message }) }
  }
  async function test() {
    setState({ busy: 'test', msg: '', error: '' })
    try {
      await callFunction('actions', { mode: 'mail_test', client_id: client.id, to: to.trim(), mail, notify_email: f.notify_email })
      setState({ busy: '', msg: `Inviate a ${to.trim()}: la conferma per il cliente e la notifica per te.`, error: '' })
    } catch (e) { setState({ busy: '', msg: '', error: e.message }) }
  }
  const cur = data?.[which]
  return (
    <div className="mail-prev">
      <div className="row wrap" style={{ gap: 8 }}>
        <button type="button" className="btn" disabled={!!state.busy} onClick={load}>{state.busy === 'preview' ? 'Preparo…' : open ? 'Aggiorna l’anteprima' : 'Vedi l’anteprima'}</button>
        <input className="input mono" style={{ maxWidth: 260 }} aria-label="Indirizzo per la prova" placeholder="tu@esempio.it" value={to} onChange={(e) => setTo(e.target.value)} />
        <button type="button" className="btn" disabled={!!state.busy || !to.trim()} onClick={test}>{state.busy === 'test' ? 'Invio…' : 'Invia una prova'}</button>
      </div>
      {state.msg && <div className="small" role="status" style={{ marginTop: 8 }}>{state.msg}</div>}
      {state.error && <div className="callout danger" role="alert" style={{ marginTop: 8 }}>{state.error}</div>}
      {open && data && (
        <div className="mail-prev-box">
          <div className="tabs" role="tablist" aria-label="Quale email">
            <button type="button" role="tab" aria-selected={which === 'customer'} className={`tab${which === 'customer' ? ' active' : ''}`} onClick={() => setWhich('customer')}>Al cliente</button>
            <button type="button" role="tab" aria-selected={which === 'owner'} className={`tab${which === 'owner' ? ' active' : ''}`} onClick={() => setWhich('owner')}>Notifica per te</button>
          </div>
          <dl className="mail-prev-head small">
            <dt>Da</dt><dd className="mono">{data.from}</dd>
            <dt>Risposte a</dt><dd className="mono">{which === 'owner' ? 'l’email del cliente, se l’ha lasciata' : data.reply_to.length ? data.reply_to.join(', ') : <span className="secondary">nessun indirizzo: aggiungi l’email per le risposte o per le notifiche</span>}</dd>
            <dt>Oggetto</dt><dd>{cur.subject}</dd>
            {which === 'customer' && <><dt>Allegato</dt><dd>appuntamento.ics (per aggiungerlo al calendario)</dd></>}
          </dl>
          <iframe title={which === 'customer' ? 'Anteprima dell’email al cliente' : 'Anteprima della notifica'} srcDoc={cur.html} sandbox="" className="mail-prev-frame" />
          <div className="small secondary">Esempio con una prenotazione inventata. Il pulsante verso l’app compare solo a chi ha un account nella tua organizzazione.</div>
        </div>
      )}
    </div>
  )
}

export function Bookings({ client, reload, onChange, setToast }) {
  const [list, setList] = useState(null)
  const [cancel, setCancel] = useState(null)
  useEffect(() => {
    supabase.from('wa_bookings').select('*').eq('client_id', client.id).eq('status', 'confirmed').gte('end_at', new Date().toISOString()).order('start_at').limit(100)
      .then(({ data, error }) => setList(error ? [] : data || []))
  }, [client.id, reload])
  async function doCancel() {
    const b = cancel
    setCancel(null)
    try {
      const r = await callFunction('actions', { mode: 'cancel_booking', client_id: client.id, booking_id: b.id })
      setToast(r.warning || (r.customer_mailed ? 'Appuntamento cancellato: il cliente è stato avvisato per email' : 'Appuntamento cancellato'))
      onChange()
    } catch (e) { setToast(`Non cancellato: ${e.message}`) }
  }
  const when = (b) => new Intl.DateTimeFormat('it-IT', { timeZone: b.timezone, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(b.start_at))
  return (
    <section className="card" aria-labelledby="act-next-h" style={{ marginTop: 16 }}>
      <h2 className="card-title" id="act-next-h">Prossimi appuntamenti</h2>
      {!list ? <div className="secondary">Caricamento…</div> : !list.length ? <div className="secondary small">Nessun appuntamento in programma preso dall’assistente.</div> : (
        <div className="table-scroll">
          <table className="table stack">
            <thead><tr><th>Quando</th><th>Servizio</th><th>Cliente</th><th>Codice</th><th><span className="sr-only">Azioni</span></th></tr></thead>
            <tbody>
              {list.map((b) => (
                <tr key={b.id}>
                  <td className="nowrap" data-label="Quando">{when(b)}</td>
                  <td data-label="Servizio">{b.service_name}</td>
                  <td data-label="Cliente">{b.customer_name}<div className="small secondary mono">{b.customer_contact}</div>{b.notes && <div className="small secondary">{b.notes}</div>}</td>
                  <td className="mono" data-label="Codice">{b.code}</td>
                  <td><button type="button" className="btn sm" onClick={() => setCancel(b)}>Cancella</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ConfirmModal open={!!cancel} title="Cancellare l’appuntamento?" confirmLabel="Cancella appuntamento" onConfirm={doCancel} onClose={() => setCancel(null)}>
        {cancel && <p>{cancel.service_name}, {when(cancel)}, {cancel.customer_name}. L’evento viene tolto anche dal calendario. {/@/.test(cancel.customer_contact || '') ? `Il cliente riceve un’email di cancellazione a nome dell’attività (${cancel.customer_contact}).` : `Il cliente non ha lasciato un’email: avvisalo tu (${cancel.customer_contact || 'nessun recapito'}).`}</p>}
      </ConfirmModal>
    </section>
  )
}

const OPS = { book: 'Prenotazione', reschedule: 'Spostamento', cancel: 'Cancellazione', contact: 'Richiesta di contatto', read: 'Lettura', call: 'Operazione', search: 'Ricerca prodotti', show: 'Prodotti mostrati', checkout: 'Carrello alla cassa', order_code: 'Stato ordine: codice chiesto', order_view: 'Stato ordine mostrato' }
const STATUS = {
  pending: ['In attesa di conferma', 'yellow'], running: ['In corso', 'blue'], done: ['Fatta', 'green'], failed: ['Non riuscita', 'red'],
  cancelled: ['Annullata dal cliente', 'muted'], expired: ['Scaduta senza conferma', 'muted'], superseded: ['Sostituita da un’altra richiesta', 'muted'],
}
/** The log of wa_action_runs, of one kind of action ('booking', 'api'), or of all when kind is not given. */
export function Registry({ client, reload, kind, title = 'Registro delle azioni', empty }) {
  const [runs, setRuns] = useState(null)
  const [filter, setFilter] = useState('all')
  useEffect(() => {
    let q = supabase.from('wa_action_runs').select('*').eq('client_id', client.id).eq('is_test', false).order('created_at', { ascending: false }).limit(200)
    if (kind) q = q.eq('kind', kind)
    if (filter === 'done') q = q.eq('status', 'done')
    else if (filter === 'failed') q = q.eq('status', 'failed')
    else q = q.neq('status', 'superseded')
    q.then(({ data, error }) => setRuns(error ? [] : data || []))
  }, [client.id, filter, reload, kind])
  return (
    <section className="card" aria-labelledby="act-log-h" style={{ marginTop: 16 }}>
      <div className="row wrap" style={{ justifyContent: 'space-between', gap: 12, marginBottom: 10 }}>
        <h2 className="card-title" id="act-log-h" style={{ margin: 0 }}>{title}</h2>
        <select className="select" style={{ width: 'auto' }} aria-label="Filtra il registro" value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="all">Tutte</option><option value="done">Fatte</option><option value="failed">Non riuscite</option>
        </select>
      </div>
      {!runs ? <div className="secondary">Caricamento…</div> : !runs.length ? <div className="secondary small">{empty || 'Ancora niente: qui compaiono tutte le operazioni chieste all’assistente, anche quelle annullate o non riuscite.'}</div> : (
        <div className="table-scroll">
          <table className="table stack">
            <thead><tr><th>Data</th><th>Operazione</th><th>Cliente</th><th>Dettagli</th><th>Esito</th></tr></thead>
            <tbody>
              {runs.map((r) => {
                const [label, tone] = STATUS[r.status] || [r.status, 'muted']
                return (
                  <tr key={r.id}>
                    <td className="nowrap mono small" data-label="Data">{fmtDateTime(r.created_at)}</td>
                    <td data-label="Operazione">{r.kind === 'api' ? (r.summary?.title || r.input?.item_name || OPS[r.operation]) : (OPS[r.operation] || r.operation)}{r.source === 'owner' && <div className="small secondary">dal titolare</div>}</td>
                    <td data-label="Cliente">{r.customer_name || '—'}{r.customer_contact && <div className="small secondary mono">{r.customer_contact}</div>}</td>
                    <td data-label="Dettagli" className="small">
                      {(r.summary?.lines || []).filter((l) => l !== r.customer_name && l !== r.customer_contact).join(' · ') || r.input?.request || '—'}
                      {r.result?.code && <div className="secondary">Codice {r.result.code}</div>}
                      {r.result?.warning && <div style={{ color: 'var(--danger)' }}>{r.result.warning}</div>}
                      {r.error && <details><summary className="secondary">Dettaglio tecnico</summary><div className="mono">{r.error}</div></details>}
                    </td>
                    <td data-label="Esito"><span className={`badge ${tone}`}>{label}</span></td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

