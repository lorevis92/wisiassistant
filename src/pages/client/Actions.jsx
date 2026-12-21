import { useEffect, useMemo, useState } from 'react'
import { supabase, callFunction } from '../../lib/supabase'
import { fmtDateTime } from '../../lib/utils'
import { Toast, useToast, ConfirmModal } from '../../components/ui'
import { PLANS } from '../../lib/plans'

/**
 * Impostazioni › Azioni (migration 0036): what the assistant can DO besides answering. Each action is switched on,
 * configured and switched off here; the configuration (not secret) is saved straight to wa_actions with RLS, the
 * server-only work (calendar check, preview, cancelling) goes through the `actions` function.
 * Below: upcoming appointments and the registry of every operation (wa_action_runs), test chats excluded.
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

export default function Actions({ client }) {
  const [row, setRow] = useState(undefined) // undefined: loading; null: never configured
  const [noTable, setNoTable] = useState(false)
  const [f, setF] = useState(null)
  const [saved, setSaved] = useState(null)
  const [info, setInfo] = useState(null)
  const [busy, setBusy] = useState('')
  const [check, setCheck] = useState(null)
  const [preview, setPreview] = useState(null)
  const [error, setError] = useState('')
  const [toast, setToast] = useToast()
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

  async function save(nextEnabled = f.enabled) {
    setError('')
    const cfg = configFrom(f)
    const miss = missing(cfg)
    if (nextEnabled && miss.length) { setError(`Per attivare le prenotazioni manca ${miss.join(', ')}.`); return }
    setBusy('save')
    const payload = { client_id: client.id, kind: 'booking', enabled: nextEnabled, config: cfg, updated_at: new Date().toISOString() }
    const { data, error: e } = await supabase.from('wa_actions').upsert(payload, { onConflict: 'client_id,kind' }).select('*').single()
    setBusy('')
    if (e) { setError(`Non salvato: ${e.message}`); return }
    setRow(data)
    const form = formFrom(data, client)
    setF(form); setSaved(form)
    setToast(nextEnabled ? 'Salvato: l’assistente può prendere prenotazioni' : 'Salvato')
  }

  async function verify() {
    setBusy('check'); setCheck(null)
    try { setCheck(await callFunction('actions', { mode: 'check', client_id: client.id, calendar_id: f.calendar_id })) }
    catch (e) { setCheck({ ok: false, message: e.message }) }
    setBusy('')
  }

  async function showPreview() {
    if (dirty) { setError('Salva prima le modifiche: l’anteprima usa la configurazione salvata.'); return }
    setBusy('preview'); setPreview(null)
    try { setPreview(await callFunction('actions', { mode: 'preview', client_id: client.id })) }
    catch (e) { setPreview({ error: e.message }) }
    setBusy('')
  }

  if (row === undefined || !f) return <div className="card"><div className="secondary">Caricamento…</div></div>
  if (noTable) return <div className="callout warn">Le azioni non sono ancora attive su questo database: esegui la migrazione <span className="mono">0036_actions.sql</span>.</div>

  const cfg = configFrom(f)
  const miss = missing(cfg)
  const starter = PLANS.find((p) => p.bookings)
  const sa = info?.service_account

  return (
    <div className="actions-page">
      <Toast msg={toast} />
      <p className="secondary" style={{ margin: '0 0 16px', maxWidth: '70ch' }}>
        Oltre a rispondere, l’assistente può fare operazioni concrete per i tuoi clienti. Prima di ogni operazione mostra un riepilogo e aspetta la conferma del cliente; se qualcosa non va, si scusa e propone di lasciare i contatti. Tutto finisce nel registro qui sotto.
      </p>

      <section className="card" aria-labelledby="act-booking-h">
        <div className="row wrap" style={{ justifyContent: 'space-between', gap: 12 }}>
          <div>
            <h2 className="card-title" id="act-booking-h" style={{ marginBottom: 4 }}>Prenotazioni con Google Calendar</h2>
            <div className="small secondary">Controlla gli orari liberi, prenota, sposta e cancella appuntamenti nel tuo calendario. Incluse da {starter?.name || 'Starter'} in su (i limiti dei piani non sono ancora attivi).</div>
          </div>
          <div className="row" style={{ gap: 10 }}>
            <span className={`badge ${row?.enabled ? 'green' : miss.length ? 'yellow' : 'muted'}`}>{row?.enabled ? 'Attiva' : miss.length ? 'Da completare' : 'Spenta'}</span>
            <button type="button" className={`btn sm ${row?.enabled ? '' : 'primary'}`} disabled={!!busy} onClick={() => { set('enabled', !row?.enabled); save(!row?.enabled) }}>
              {row?.enabled ? 'Disattiva' : 'Attiva'}
            </button>
          </div>
        </div>

        <h3 className="act-h">1. Collega il calendario</h3>
        {info?.service_account === null && <div className="callout warn" style={{ marginBottom: 12 }}>Il collegamento con Google non è ancora configurato sulla piattaforma (manca il segreto <span className="mono">GOOGLE_SERVICE_ACCOUNT_JSON</span>).</div>}
        <ol className="act-steps small">
          <li>Apri Google Calendar sul computer, passa sul calendario da usare e scegli <b>Impostazioni e condivisione</b>.</li>
          <li>In <b>Condividi con persone e gruppi specifici</b> aggiungi questo indirizzo con il permesso <b>Apportare modifiche agli eventi</b>:
            {sa ? <span className="act-copy"><span className="mono">{sa}</span><button type="button" className="btn sm" onClick={() => { navigator.clipboard?.writeText(sa); setToast('Indirizzo copiato') }}>Copia</button></span> : <span className="secondary"> {info ? '(non disponibile)' : '…'}</span>}
          </li>
          <li>Più in basso, in <b>Integra calendario</b>, copia l’<b>ID calendario</b> e incollalo qui.</li>
        </ol>
        <div className="row wrap" style={{ gap: 8, alignItems: 'flex-end' }}>
          <div className="field" style={{ flex: '1 1 320px', marginBottom: 0 }}>
            <label className="label" htmlFor="act-cal">ID calendario</label>
            <input id="act-cal" className="input mono" placeholder="esempio@group.calendar.google.com" value={f.calendar_id} onChange={(e) => { set('calendar_id', e.target.value); setCheck(null) }} />
          </div>
          <button type="button" className="btn" disabled={!f.calendar_id.trim() || !!busy} onClick={verify}>{busy === 'check' ? 'Verifico…' : 'Verifica collegamento'}</button>
        </div>
        {check && (
          <div className={`callout ${check.ok ? 'ok' : 'danger'}`} style={{ marginTop: 10 }} role="status">
            {check.ok ? <>Collegato{check.name ? <> a <b>{check.name}</b></> : ''}: l’assistente può leggere e scrivere gli eventi.{check.timezone && check.timezone !== f.timezone ? <> Il calendario usa il fuso {check.timezone}, l’assistente {f.timezone}: va bene così, gli orari vengono convertiti.</> : ''}</> : <>{check.message}{check.detail ? <div className="small secondary mono" style={{ marginTop: 4 }}>{check.detail}</div> : null}</>}
          </div>
        )}

        <h3 className="act-h">2. Servizi</h3>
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

        <h3 className="act-h">3. Orari in cui prendi appuntamenti</h3>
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
        <div className="field" style={{ marginTop: 12 }}>
          <label className="label" htmlFor="act-closed">Giorni di chiusura (uno per riga, AAAA-MM-GG)</label>
          <textarea id="act-closed" className="textarea mono" style={{ minHeight: 64 }} placeholder="2026-12-25" value={f.closed_dates} onChange={(e) => set('closed_dates', e.target.value)} />
          <div className="hint">Anche ferie e giornate piene: basta un evento nel calendario che non sia segnato come “Disponibile” e l’assistente non propone quegli orari.</div>
        </div>

        <h3 className="act-h">4. Regole</h3>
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

        <h3 className="act-h">5. Notifiche</h3>
        <div className="field"><label className="label" htmlFor="act-mail">Email per le notifiche</label>
          <input id="act-mail" className="input mono" placeholder={client.escalation_email || 'tu@tuaattivita.it'} value={f.notify_email} onChange={(e) => set('notify_email', e.target.value)} />
          <div className="hint">
            {info?.email?.configured === false ? 'L’invio delle email non è ancora configurato sulla piattaforma: le prenotazioni funzionano lo stesso e le trovi qui sotto.' : 'Ti scriviamo a ogni prenotazione, spostamento, cancellazione o operazione non riuscita.'}
            {!f.notify_email && client.escalation_email ? ` Vuoto: usiamo ${client.escalation_email}.` : ''}
          </div>
        </div>

        {error && <div className="callout danger" role="alert" style={{ marginBottom: 12 }}>{error}</div>}
        <div className="row wrap" style={{ gap: 8 }}>
          <button type="button" className="btn primary" disabled={!dirty || !!busy} onClick={() => save()}>{busy === 'save' ? 'Salvo…' : 'Salva'}</button>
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
      </section>

      <Bookings client={client} reload={reload} onChange={() => setReload((n) => n + 1)} setToast={setToast} />
      <Registry client={client} reload={reload} />
      <Coming />
    </div>
  )
}

function Bookings({ client, reload, onChange, setToast }) {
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
      setToast(r.warning || 'Appuntamento cancellato')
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
        {cancel && <p>{cancel.service_name}, {when(cancel)}, {cancel.customer_name}. L’evento viene tolto anche dal calendario. Il cliente non viene avvisato in automatico: scrivigli tu ({cancel.customer_contact}).</p>}
      </ConfirmModal>
    </section>
  )
}

const OPS = { book: 'Prenotazione', reschedule: 'Spostamento', cancel: 'Cancellazione', contact: 'Richiesta di contatto' }
const STATUS = {
  pending: ['In attesa di conferma', 'yellow'], running: ['In corso', 'blue'], done: ['Fatta', 'green'], failed: ['Non riuscita', 'red'],
  cancelled: ['Annullata dal cliente', 'muted'], expired: ['Scaduta senza conferma', 'muted'], superseded: ['Sostituita da un’altra richiesta', 'muted'],
}
function Registry({ client, reload }) {
  const [runs, setRuns] = useState(null)
  const [filter, setFilter] = useState('all')
  useEffect(() => {
    let q = supabase.from('wa_action_runs').select('*').eq('client_id', client.id).eq('is_test', false).order('created_at', { ascending: false }).limit(200)
    if (filter === 'done') q = q.eq('status', 'done')
    else if (filter === 'failed') q = q.eq('status', 'failed')
    else q = q.neq('status', 'superseded')
    q.then(({ data, error }) => setRuns(error ? [] : data || []))
  }, [client.id, filter, reload])
  return (
    <section className="card" aria-labelledby="act-log-h" style={{ marginTop: 16 }}>
      <div className="row wrap" style={{ justifyContent: 'space-between', gap: 12, marginBottom: 10 }}>
        <h2 className="card-title" id="act-log-h" style={{ margin: 0 }}>Registro delle azioni</h2>
        <select className="select" style={{ width: 'auto' }} aria-label="Filtra il registro" value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="all">Tutte</option><option value="done">Fatte</option><option value="failed">Non riuscite</option>
        </select>
      </div>
      {!runs ? <div className="secondary">Caricamento…</div> : !runs.length ? <div className="secondary small">Ancora niente: qui compaiono tutte le operazioni chieste all’assistente, anche quelle annullate o non riuscite.</div> : (
        <div className="table-scroll">
          <table className="table stack">
            <thead><tr><th>Data</th><th>Operazione</th><th>Cliente</th><th>Dettagli</th><th>Esito</th></tr></thead>
            <tbody>
              {runs.map((r) => {
                const [label, tone] = STATUS[r.status] || [r.status, 'muted']
                return (
                  <tr key={r.id}>
                    <td className="nowrap mono small" data-label="Data">{fmtDateTime(r.created_at)}</td>
                    <td data-label="Operazione">{OPS[r.operation] || r.operation}{r.source === 'owner' && <div className="small secondary">dal titolare</div>}</td>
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

const COMING = [
  ['Webhook e API personalizzate', 'L’assistente chiama i tuoi sistemi: gestionale, CRM, moduli.'],
  ['Prodotti e ordini', 'Shopify e WooCommerce: disponibilità, stato dell’ordine, spedizione.'],
  ['Pagamenti con Stripe', 'Link di pagamento e caparre direttamente in chat.'],
  ['Rimborsi con la tua approvazione', 'L’assistente prepara la richiesta, tu la approvi.'],
  ['File e foto', 'Ricevere e inviare documenti e immagini nella conversazione.'],
]
function Coming() {
  return (
    <section className="card" aria-labelledby="act-soon-h" style={{ marginTop: 16 }}>
      <h2 className="card-title" id="act-soon-h">Prossime azioni</h2>
      <div className="act-soon">
        {COMING.map(([t, d]) => (
          <div key={t} className="act-soon-item"><b>{t}</b> <span className="badge muted">In arrivo</span><div className="small secondary">{d}</div></div>
        ))}
      </div>
    </section>
  )
}
