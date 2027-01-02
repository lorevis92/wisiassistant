import { useEffect, useState } from 'react'
import { supabase, callFunction } from '../../../lib/supabase'
import { fmtDateTime } from '../../../lib/utils'
import { hookError } from '../../../lib/integrations'
import { CopyField } from '../../../components/integrations/Guide'

/**
 * Integrazioni › Webhook (migration 0038): the addresses that receive the assistant's events. The list is wa_actions
 * kind 'webhook' (config.endpoints, saved with RLS); signing keys, test events, "Invia di nuovo" and the samples go
 * through the `actions` function. History: wa_webhook_deliveries (read only).
 */

export const EVENTS = [
  ['contact.created', 'Nuovo contatto', 'Un cliente lascia nome e recapito.'],
  ['booking.created', 'Prenotazione creata', 'Un cliente conferma un appuntamento.'],
  ['booking.rescheduled', 'Prenotazione spostata', 'Un appuntamento cambia orario.'],
  ['booking.cancelled', 'Prenotazione cancellata', 'Il cliente o tu cancellate un appuntamento.'],
  ['conversation.started', 'Conversazione iniziata', 'Qualcuno scrive per la prima volta.'],
  ['question.unanswered', 'Domanda senza risposta', 'L’assistente non trova la risposta.'],
  ['handoff.requested', 'Richiesta di una persona', 'Il cliente chiede di parlare con qualcuno.'],
]
const EVENT_LABEL = Object.fromEntries(EVENTS.map(([k, l]) => [k, l]))
const newId = () => Math.random().toString(36).slice(2, 8).padEnd(6, '0')
const isHttps = (u) => /^https:\/\/[^\s<>"']{4,500}$/.test(String(u || '').trim())

export function useWebhookModel(client, setToast) {
  const [row, setRow] = useState(undefined)
  const [noTable, setNoTable] = useState(false)
  const [eps, setEps] = useState([])
  const [saved, setSaved] = useState('[]')
  const [keys, setKeys] = useState({ list: [], configured: true })
  const [newKey, setNewKey] = useState(null) // { endpointId, key }: shown once
  const [quick, setQuick] = useState('')
  const [busy, setBusy] = useState('')
  const [reload, setReload] = useState(0)

  const loadKeys = () => callFunction('actions', { mode: 'secrets', client_id: client.id, kind: 'webhook' })
    .then((r) => setKeys({ list: r.secrets || [], configured: r.configured !== false })).catch(() => {})
  useEffect(() => {
    supabase.from('wa_actions').select('*').eq('client_id', client.id).eq('kind', 'webhook').maybeSingle().then(({ data, error }) => {
      if (error) { setNoTable(true); setRow(null); return }
      setRow(data || null)
      const list = data?.config?.endpoints || []
      setEps(list); setSaved(JSON.stringify(list))
    })
    loadKeys()
  }, [client.id])

  async function persist(list, ok = 'Salvato') {
    setBusy('save')
    const clean = list.map((e) => ({ id: e.id, name: (e.name || '').trim(), url: e.url.trim(), events: e.events, enabled: !!e.enabled }))
    const bad = clean.find((e) => !isHttps(e.url))
    if (bad) { setBusy(''); setToast('Ogni indirizzo deve iniziare con https://'); return null }
    const { data, error } = await supabase.from('wa_actions').upsert({
      client_id: client.id, kind: 'webhook', enabled: clean.some((e) => e.enabled), config: { ...(row?.config || {}), endpoints: clean }, updated_at: new Date().toISOString(),
    }, { onConflict: 'client_id,kind' }).select('*').single()
    setBusy('')
    if (error) { setToast(`Non salvato: ${error.message}`); return null }
    setRow(data); setEps(clean); setSaved(JSON.stringify(clean)); setToast(ok)
    // a new address gets its signing key now: shown once
    const fresh = clean.filter((e) => !keys.list.some((k) => k.name === `sign_${e.id}`))
    for (const e of fresh) await makeKey(e.id, true)
    return data
  }
  async function makeKey(endpointId, quiet) {
    try {
      const r = await callFunction('actions', { mode: 'webhook_key', client_id: client.id, endpoint_id: endpointId })
      setNewKey({ endpointId, key: r.key }); loadKeys()
    } catch (e) { if (!quiet) setToast(e.message) }
  }
  async function removeEp(id) {
    const list = eps.filter((e) => e.id !== id)
    if (await persist(list, 'Indirizzo rimosso')) {
      callFunction('actions', { mode: 'delete_secret', client_id: client.id, action_id: row.id, name: `sign_${id}` }).then(loadKeys).catch(() => {})
    }
  }
  async function addQuick() {
    if (!isHttps(quick)) { setToast('Serve un indirizzo che inizia con https://, copiato intero'); return false }
    if (await persist([...eps, { id: newId(), url: quick.trim(), events: ['contact.created'], enabled: true }], 'Indirizzo aggiunto')) { setQuick(''); return true }
    return false
  }

  if (row === undefined) return { loading: true }
  if (noTable) return { loading: false, blocked: <div className="callout warn">Le azioni non sono ancora attive su questo database: esegui le migrazioni <span className="mono">0036_actions.sql</span> e <span className="mono">0038_webhooks.sql</span>.</div> }

  const dirty = JSON.stringify(eps) !== saved
  const keyNotice = newKey && <NewKey k={newKey} ep={eps.find((e) => e.id === newKey.endpointId)} onClose={() => setNewKey(null)} />
  const runTest = async (endpointId, event) => {
    const r = await callFunction('actions', { mode: 'webhook_test', client_id: client.id, endpoint_id: endpointId, event })
    setReload((n) => n + 1)
    return { ok: !!r.ok, code: r.code || (r.ok ? null : 'failed'), info: { results: r.results || [] } }
  }

  // the last step: a real event (not a test, not the Prova tab) that arrived in the last hour
  const finalRun = async () => {
    const since = new Date(Date.now() - 60 * 60 * 1000).toISOString()
    const { data, error } = await supabase.from('wa_webhook_deliveries').select('status, last_code, last_error, code:last_code').eq('client_id', client.id)
      .eq('is_test', false).neq('status', 'simulated').gte('created_at', since).order('created_at', { ascending: false }).limit(20)
    if (error) return { ok: false, code: 'error', detail: error.message }
    if (!data?.length) return { ok: false, code: 'no_event' }
    if (data.some((d) => d.status === 'delivered')) return { ok: true }
    if (data.some((d) => ['pending', 'sending'].includes(d.status))) return { ok: false, code: 'pending' }
    return { ok: false, code: 'failed', info: { delivery: data[0] } }
  }
  const active = eps.filter((e) => e.enabled)

  return {
    loading: false,
    connected: !!(row?.enabled && eps.some((e) => e.enabled)),
    startAt: active.length ? 'add' : undefined,
    run: () => runTest(undefined, undefined),
    finalRun,
    flow: {
      add: ({ next }) => active.length ? (
        <div className="ig-inline-form">
          <div className="ig-result ok" role="status" style={{ width: '100%' }}>
            <span className="ig-result-icon" aria-hidden="true">✓</span>
            <div><b>{active.length === 1 ? 'Indirizzo aggiunto' : `${active.length} indirizzi attivi`}</b>{active.map((e) => <div key={e.id} className="small mono wh-url">{e.url}</div>)}</div>
          </div>
          {keyNotice}
          <button type="button" className="btn primary flow-main-btn" onClick={next}>Avanti</button>
        </div>
      ) : (
        <form className="ig-inline-form" onSubmit={async (e) => { e.preventDefault(); if (await addQuick()) next() }}>
          <div className="field" style={{ marginBottom: 0 }}>
            <label className="label" htmlFor="wh-quick">Indirizzo del webhook</label>
            <input id="wh-quick" className="input mono" autoComplete="off" spellCheck="false" placeholder="https://hooks.zapier.com/hooks/catch/…" value={quick} onChange={(e) => setQuick(e.target.value)} />
            {quick.trim() && !isHttps(quick) && <div className="hint" style={{ color: 'var(--danger)' }}>Deve iniziare con https:// ed essere copiato intero.</div>}
          </div>
          <button type="submit" className="btn primary flow-main-btn" disabled={!!busy || !isHttps(quick)}>{busy === 'save' ? 'Aggiungo…' : 'Aggiungi e continua'}</button>
        </form>
      ),
      test: ({ next }) => <>{keyNotice}<TestEvent eps={eps} run={runTest} next={next} /></>,
    },
    doneTitle: active.length === 1 ? 'Gli eventi arrivano al tuo indirizzo' : `Gli eventi arrivano ai tuoi ${active.length} indirizzi`,
    summary: active.map((e) => e.name || e.url.replace(/^https:\/\//, '').slice(0, 50)).join(' · '),
    disconnect: eps.length ? {
      label: 'Scollega il webhook',
      text: 'Togliamo tutti gli indirizzi e le loro chiavi di firma: non parte più nessun evento. Lo storico degli invii resta 30 giorni.',
      run: async () => {
        const ids = eps.map((e) => e.id)
        if (await persist([], 'Webhook scollegato')) {
          for (const id of ids) callFunction('actions', { mode: 'delete_secret', client_id: client.id, action_id: row.id, name: `sign_${id}` }).catch(() => {})
          loadKeys()
        }
      },
    } : null,
    settings: (
      <>
        {!keys.configured && <div className="callout warn small" style={{ marginBottom: 12 }}>Le chiavi di firma non sono ancora attive sulla piattaforma (segreto ACTIONS_SECRET_KEY): i messaggi partono lo stesso, senza firma.</div>}
        {keyNotice}
        <Endpoints eps={eps} setEps={setEps} keys={keys.list} makeKey={makeKey} remove={removeEp} />
        <div className="row wrap" style={{ gap: 8, marginTop: 12 }}>
          <button type="button" className="btn" onClick={() => setEps([...eps, { id: newId(), url: '', events: ['contact.created'], enabled: true }])}>+ Aggiungi un indirizzo</button>
          <button type="button" className="btn primary" disabled={!dirty || !!busy} onClick={() => persist(eps)}>{busy === 'save' ? 'Salvo…' : 'Salva'}</button>
          {dirty && <span className="small secondary">Modifiche non salvate.</span>}
        </div>
        <Samples />
        <Signature />
      </>
    ),
    extras: row ? <Deliveries client={client} reload={reload} onResent={() => setReload((n) => n + 1)} setToast={setToast} eps={eps} /> : null,
    applyHandoff: (h) => { if (!h.webhook_url) return null; setQuick(h.webhook_url); return 'add' },
  }
}

function NewKey({ k, ep, onClose }) {
  return (
    <div className="callout ok wh-key" role="status">
      <div style={{ flex: 1, minWidth: 0 }}>
        <b>Chiave di firma{ep?.url ? ` per ${ep.url.replace(/^https:\/\//, '').slice(0, 40)}` : ''}</b>
        <div className="small secondary" style={{ margin: '2px 0 8px' }}>Serve solo se vuoi controllare che i messaggi arrivino davvero da noi. Copiala adesso: dopo non la mostriamo più (puoi sempre generarne una nuova).</div>
        <CopyField label="Chiave di firma" value={k.key} />
      </div>
      <button type="button" className="btn sm ghost" onClick={onClose}>Ho copiato</button>
    </div>
  )
}

function Endpoints({ eps, setEps, keys, makeKey, remove }) {
  const set = (id, patch) => setEps(eps.map((e) => (e.id === id ? { ...e, ...patch } : e)))
  if (!eps.length) return <p className="secondary small" style={{ margin: 0 }}>Nessun indirizzo: aggiungine uno qui sotto.</p>
  return (
    <div className="wh-eps">
      {eps.map((e, n) => {
        const k = keys.find((x) => x.name === `sign_${e.id}`)
        return (
          <fieldset key={e.id} className="wh-ep">
            <legend className="sr-only">Indirizzo {n + 1}</legend>
            <div className="wh-ep-head">
              <label className="ig-switch" style={{ margin: 0 }}>
                <input type="checkbox" className="checkbox" checked={!!e.enabled} onChange={() => set(e.id, { enabled: !e.enabled })} />
                <span><b>{e.enabled ? 'Attivo' : 'Spento'}</b></span>
              </label>
              <button type="button" className="btn sm ghost danger" onClick={() => remove(e.id)}>Rimuovi</button>
            </div>
            <div className="grid2">
              <div className="field"><label className="label" htmlFor={`wh-url-${e.id}`}>Indirizzo (https)</label>
                <input id={`wh-url-${e.id}`} className="input mono" autoComplete="off" spellCheck="false" value={e.url} onChange={(x) => set(e.id, { url: x.target.value })} placeholder="https://…" />
                {e.url && !isHttps(e.url) && <div className="hint" style={{ color: 'var(--danger)' }}>Deve iniziare con https://</div>}
              </div>
              <div className="field"><label className="label" htmlFor={`wh-name-${e.id}`}>Nome (facoltativo)</label>
                <input id={`wh-name-${e.id}`} className="input" value={e.name || ''} onChange={(x) => set(e.id, { name: x.target.value })} placeholder="Es. Foglio contatti" /></div>
            </div>
            <div className="label" id={`wh-ev-${e.id}`}>Eventi da mandare</div>
            <div className="wh-events" role="group" aria-labelledby={`wh-ev-${e.id}`}>
              {EVENTS.map(([type, label, hint]) => (
                <label key={type} className="wh-event">
                  <input type="checkbox" className="checkbox" checked={e.events.includes(type)} onChange={() => set(e.id, { events: e.events.includes(type) ? e.events.filter((t) => t !== type) : [...e.events, type] })} />
                  <span><b>{label}</b><span className="small secondary">{hint}</span></span>
                </label>
              ))}
            </div>
            {!e.events.length && <div className="hint" style={{ color: 'var(--danger)' }}>Scegli almeno un evento, altrimenti non arriva niente.</div>}
            <div className="small secondary wh-keyline">
              Chiave di firma: {k ? <>salvata il {fmtDateTime(k.updated_at)}</> : 'non ancora creata'}
              <button type="button" className="btn sm ghost" onClick={() => makeKey(e.id)}>{k ? 'Genera una nuova chiave' : 'Crea la chiave'}</button>
            </div>
          </fieldset>
        )
      })}
    </div>
  )
}

function TestEvent({ eps, run, next }) {
  const [ep, setEp] = useState('')
  const [event, setEvent] = useState('contact.created')
  const [busy, setBusy] = useState(false)
  const [res, setRes] = useState(null)
  const active = eps.filter((e) => e.enabled)
  if (!active.length) return <div className="small secondary">Prima aggiungi un indirizzo: torna al passaggio 2.</div>
  const go = async () => {
    setBusy(true); setRes(null)
    try { setRes(await run(ep || undefined, event)) } catch (e) { setRes({ ok: false, info: { results: [{ ok: false, error: e.message }] } }) }
    setBusy(false)
  }
  return (
    <div className="ig-inline-form">
      <div className="row wrap" style={{ gap: 8, width: '100%' }}>
        {active.length > 1 && (
          <select className="select" style={{ width: 'auto' }} aria-label="Indirizzo" value={ep} onChange={(e) => setEp(e.target.value)}>
            <option value="">Tutti gli indirizzi attivi</option>
            {active.map((e) => <option key={e.id} value={e.id}>{e.name || e.url.replace(/^https:\/\//, '').slice(0, 40)}</option>)}
          </select>
        )}
        <select className="select" style={{ width: 'auto' }} aria-label="Evento di prova" value={event} onChange={(e) => setEvent(e.target.value)}>
          {EVENTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        {res?.ok && next
          ? <button type="button" className="btn primary flow-main-btn" onClick={next}>Avanti</button>
          : <button type="button" className={`btn ${next ? 'primary flow-main-btn' : 'primary'}`} disabled={busy} onClick={go}>{busy ? 'Invio…' : res && !res.ok ? 'Invia di nuovo' : 'Invia un evento di prova'}</button>}
      </div>
      {res && (
        <div className={`ig-result ${res.ok ? 'ok' : 'ko'}`} role="status">
          <span className="ig-result-icon" aria-hidden="true">{res.ok ? '✓' : '!'}</span>
          <div>
            <b>{res.ok ? 'Arrivato' : 'Non arrivato'}</b>
            {(res.info?.results || []).map((r, i) => (
              <div key={i} className="small">{r.url || 'Indirizzo'}: {r.ok ? `risposta ${r.code} in ${r.ms} ms` : hookError(r)}</div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

function Samples() {
  const [data, setData] = useState(null)
  const [cur, setCur] = useState('contact.created')
  const [open, setOpen] = useState(false)
  useEffect(() => { if (open && !data) callFunction('actions', { mode: 'webhook_samples' }).then((r) => setData(r.events || [])).catch(() => setData([])) }, [open, data])
  const ev = data?.find((e) => e.type === cur)
  return (
    <details className="wh-more" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Esempio dei dati inviati</summary>
      <p className="small secondary">Ogni evento è un POST in JSON con <code className="ig-code">id</code>, <code className="ig-code">type</code>, <code className="ig-code">created_at</code>, <code className="ig-code">test</code>, l’assistente e i dati dell’evento in <code className="ig-code">data</code>. Rispondi con un codice 2xx entro 8 secondi.</p>
      <select className="select" style={{ width: 'auto', marginBottom: 8 }} aria-label="Evento" value={cur} onChange={(e) => setCur(e.target.value)}>
        {EVENTS.map(([k, l]) => <option key={k} value={k}>{l} ({k})</option>)}
      </select>
      <pre className="json-pre">{!data ? 'Caricamento…' : ev ? JSON.stringify(ev.payload, null, 2) : '—'}</pre>
    </details>
  )
}

const VERIFY_JS = `// Node.js: controlla la firma (Standard Webhooks)
const crypto = require('crypto')
function verify(rawBody, headers, signingKey) {
  const id = headers['webhook-id'], ts = headers['webhook-timestamp']
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false // più vecchio di 5 minuti
  const key = Buffer.from(signingKey.replace(/^whsec_/, ''), 'base64')
  const expected = crypto.createHmac('sha256', key).update(\`\${id}.\${ts}.\${rawBody}\`).digest('base64')
  return headers['webhook-signature'].split(' ')
    .some((s) => s.startsWith('v1,') && crypto.timingSafeEqual(Buffer.from(s.slice(3)), Buffer.from(expected)))
}`

function Signature() {
  return (
    <details className="wh-more">
      <summary>Controllare la firma (facoltativo)</summary>
      <p className="small secondary">Ogni messaggio porta tre intestazioni: <code className="ig-code">webhook-id</code> (uguale al campo id, serve anche a riconoscere i doppioni), <code className="ig-code">webhook-timestamp</code> (secondi) e <code className="ig-code">webhook-signature</code>: <code className="ig-code">v1,</code> seguito dall’HMAC-SHA256 in base64 di <code className="ig-code">id.timestamp.corpo</code>, calcolato con la chiave di firma senza il prefisso <code className="ig-code">whsec_</code>. È lo schema di Standard Webhooks, che ha librerie pronte per molti linguaggi. Con Zapier, Make e n8n puoi anche non controllarla.</p>
      <pre className="json-pre">{VERIFY_JS}</pre>
    </details>
  )
}

const D_STATUS = {
  pending: ['In invio', 'blue'], sending: ['In invio', 'blue'], retrying: ['Nuovo tentativo programmato', 'yellow'],
  delivered: ['Consegnato', 'green'], failed: ['Non consegnato', 'red'], simulated: ['Simulato (Prova)', 'muted'],
}
function Deliveries({ client, reload, onResent, setToast, eps }) {
  const [rows, setRows] = useState(null)
  const [filter, setFilter] = useState('all')
  const [busy, setBusy] = useState('')
  const [open, setOpen] = useState(null)
  useEffect(() => {
    let q = supabase.from('wa_webhook_deliveries').select('*').eq('client_id', client.id).order('created_at', { ascending: false }).limit(100)
    if (filter === 'failed') q = q.in('status', ['failed', 'retrying'])
    else if (filter === 'delivered') q = q.eq('status', 'delivered')
    q.then(({ data, error }) => setRows(error ? 'missing' : data || []))
  }, [client.id, filter, reload])
  const resend = async (d) => {
    setBusy(d.id)
    try {
      const r = await callFunction('actions', { mode: 'webhook_resend', client_id: client.id, delivery_id: d.id })
      setToast(r.ok ? 'Inviato di nuovo: consegnato' : `Inviato di nuovo: ${hookError(r)}`)
      onResent()
    } catch (e) { setToast(e.message) }
    setBusy('')
  }
  const epName = (id, url) => { const e = eps.find((x) => x.id === id); return e?.name || (e?.url || url || '').replace(/^https:\/\//, '') }
  return (
    <section className="card" aria-labelledby="wh-log-h" style={{ marginTop: 16 }}>
      <div className="row wrap" style={{ justifyContent: 'space-between', gap: 12, marginBottom: 10 }}>
        <h2 className="card-title" id="wh-log-h" style={{ margin: 0 }}>Storico degli invii</h2>
        <select className="select" style={{ width: 'auto' }} aria-label="Filtra lo storico" value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="all">Tutti</option><option value="delivered">Consegnati</option><option value="failed">Non consegnati o da riprovare</option>
        </select>
      </div>
      {rows === 'missing' ? <div className="callout warn small">Per lo storico serve la migrazione <span className="mono">0038_webhooks.sql</span>.</div>
        : !rows ? <div className="secondary">Caricamento…</div>
          : !rows.length ? <div className="secondary small">Ancora niente: qui compare ogni evento mandato, con l’esito. Gli invii restano 30 giorni.</div> : (
            <div className="table-scroll">
              <table className="table stack">
                <thead><tr><th>Data</th><th>Evento</th><th>Indirizzo</th><th>Esito</th><th><span className="sr-only">Azioni</span></th></tr></thead>
                <tbody>
                  {rows.map((d) => {
                    const [label, tone] = D_STATUS[d.status] || [d.status, 'muted']
                    return (
                      <tr key={d.id}>
                        <td className="nowrap mono small" data-label="Data">{fmtDateTime(d.created_at)}</td>
                        <td data-label="Evento">{EVENT_LABEL[d.event] || d.event}{d.is_test && d.status !== 'simulated' && <div className="small secondary">evento di prova</div>}{d.resent_from && <div className="small secondary">inviato di nuovo</div>}</td>
                        <td data-label="Indirizzo" className="small mono wh-url">{epName(d.endpoint_id, d.url)}</td>
                        <td data-label="Esito">
                          <span className={`badge ${tone}`}>{label}</span>
                          <div className="small secondary">
                            {d.status === 'delivered' && `${d.last_code} · ${d.last_ms} ms`}
                            {(d.status === 'failed' || d.status === 'retrying') && hookError(d)}
                            {d.attempts > 1 && ` · ${d.attempts} tentativi`}
                            {d.status === 'retrying' && d.next_attempt_at && ` · prossimo alle ${new Date(d.next_attempt_at).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}`}
                          </div>
                        </td>
                        <td data-label="" className="nowrap">
                          <button type="button" className="btn sm ghost" aria-expanded={open === d.id} onClick={() => setOpen(open === d.id ? null : d.id)}>Dati</button>
                          {d.status !== 'simulated' && <button type="button" className="btn sm" disabled={busy === d.id} onClick={() => resend(d)}>{busy === d.id ? 'Invio…' : 'Invia di nuovo'}</button>}
                          {open === d.id && <pre className="json-pre wh-payload">{JSON.stringify(d.payload, null, 2)}{d.last_error ? `\n\n// ${d.last_error}` : ''}</pre>}
                        </td>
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
