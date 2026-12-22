import { useEffect, useState } from 'react'
import { supabase, callFunction } from '../../../lib/supabase'
import { apiError } from '../../../lib/integrations'
import { Registry } from './calendar'

/**
 * Integrazioni › API personalizzata (migration 0036/0038): the owner's actions on another system. The list is wa_actions
 * kind 'api' (config.items, saved with RLS); the credential of each item is saved encrypted through the `actions`
 * function (set_secret auth_<id>) and never read back: the form shows only "salvata il …". The guided form tests a
 * draft through `api_test` before it is switched on.
 */

const newId = () => Math.random().toString(36).slice(2, 8).padEnd(6, '0')
const slug = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30) || 'dato'

export const TEMPLATES = [
  {
    key: 'order', title: 'Stato di un ordine', desc: 'Legge a che punto è un ordine, chiedendo numero ed email.',
    item: {
      name: 'Stato di un ordine', mode: 'read', method: 'GET', url: 'https://tuonegozio.it/api/orders/{{numero_ordine}}',
      when: 'Quando un cliente chiede dov’è il suo ordine, a che punto è o quando arriva.',
      auth: { type: 'bearer' },
      params: [
        { key: 'numero_ordine', label: 'Numero dell’ordine', type: 'text', required: true, example: '1043' },
        { key: 'email', label: 'Email usata per l’ordine', type: 'email', required: true, example: '' },
      ],
      fields: [],
    },
  },
  {
    key: 'stock', title: 'Disponibilità di un prodotto', desc: 'Controlla se un prodotto c’è e in che quantità.',
    item: {
      name: 'Disponibilità di un prodotto', mode: 'read', method: 'GET', url: 'https://tuonegozio.it/api/products',
      when: 'Quando un cliente chiede se un prodotto è disponibile, in che taglia o colore, o quando torna.',
      auth: { type: 'header', name: 'X-Api-Key' },
      params: [{ key: 'q', label: 'Nome o codice del prodotto', type: 'text', required: true, example: 'lampada da tavolo' }],
      fields: [],
    },
  },
  {
    key: 'ticket', title: 'Apertura di un ticket', desc: 'Crea una richiesta di assistenza, dopo la conferma del cliente.',
    item: {
      name: 'Apertura di un ticket', mode: 'write', method: 'POST', url: 'https://assistenza.tuodominio.it/api/tickets',
      when: 'Quando un cliente segnala un problema con un prodotto o un servizio e vuole essere ricontattato dall’assistenza.',
      auth: { type: 'bearer' },
      params: [
        { key: 'nome', label: 'Nome', type: 'text', required: true, example: 'Maria Rossi' },
        { key: 'email', label: 'Email', type: 'email', required: true, example: '' },
        { key: 'descrizione', label: 'Descrizione del problema', type: 'text', required: true, example: 'La lampada non si accende' },
      ],
      fields: [], success_text: 'Fatto! Ho aperto la richiesta numero {{Numero ticket}}: l’assistenza ti scrive entro un giorno lavorativo.',
    },
  },
]
const blank = () => ({ name: '', mode: 'read', method: 'GET', url: 'https://', when: '', auth: { type: 'none' }, params: [{ key: 'dato', label: '', type: 'text', required: true, example: '' }], fields: [] })
const draftFrom = (item) => ({ enabled: true, ...JSON.parse(JSON.stringify(item)), id: item.id || newId() })

export function useApiModel(client, setToast) {
  const [row, setRow] = useState(undefined)
  const [noTable, setNoTable] = useState(false)
  const [items, setItems] = useState([])
  const [secrets, setSecrets] = useState({ list: [], configured: true })
  const [editing, setEditing] = useState(null) // draft item
  const [busy, setBusy] = useState('')
  const [reload, setReload] = useState(0)

  const loadSecrets = () => callFunction('actions', { mode: 'secrets', client_id: client.id, kind: 'api' })
    .then((r) => setSecrets({ list: r.secrets || [], configured: r.configured !== false })).catch(() => {})
  useEffect(() => {
    supabase.from('wa_actions').select('*').eq('client_id', client.id).eq('kind', 'api').maybeSingle().then(({ data, error }) => {
      if (error) { setNoTable(true); setRow(null); return }
      setRow(data || null); setItems(data?.config?.items || [])
    })
    loadSecrets()
  }, [client.id])

  async function persist(list, ok) {
    setBusy('save')
    const { data, error } = await supabase.from('wa_actions').upsert({
      client_id: client.id, kind: 'api', enabled: list.some((i) => i.enabled !== false), config: { ...(row?.config || {}), items: list }, updated_at: new Date().toISOString(),
    }, { onConflict: 'client_id,kind' }).select('*').single()
    setBusy('')
    if (error) { setToast(`Non salvato: ${error.message}`); return null }
    setRow(data); setItems(data.config.items || []); setReload((n) => n + 1)
    if (ok) setToast(ok)
    return data
  }
  async function saveItem(draft, secret) {
    const { _test, ...item } = draft
    const list = items.some((i) => i.id === item.id) ? items.map((i) => (i.id === item.id ? item : i)) : [...items, item]
    const data = await persist(list)
    if (!data) return false
    if (secret && item.auth?.type !== 'none') {
      try { await callFunction('actions', { mode: 'set_secret', client_id: client.id, action_id: data.id, name: `auth_${item.id}`, value: secret }) }
      catch (e) { setToast(`Azione salvata, ma la chiave no: ${e.message}`); loadSecrets(); return true }
    }
    loadSecrets()
    setToast(item.enabled !== false ? 'Salvata e attiva: provala nella scheda Prova' : 'Salvata (spenta)')
    setEditing(null)
    return true
  }
  async function removeItem(id) {
    if (!(await persist(items.filter((i) => i.id !== id), 'Azione rimossa'))) return
    callFunction('actions', { mode: 'delete_secret', client_id: client.id, action_id: row.id, name: `auth_${id}` }).then(loadSecrets).catch(() => {})
  }
  const toggle = (id) => persist(items.map((i) => (i.id === id ? { ...i, enabled: i.enabled === false } : i)), 'Salvato')
  const start = (item) => { setEditing(draftFrom(item)); setTimeout(() => document.getElementById('api-editor')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50) }

  if (row === undefined) return { loading: true }
  if (noTable) return { loading: false, blocked: <div className="callout warn">Le azioni non sono ancora attive su questo database: esegui le migrazioni <span className="mono">0036_actions.sql</span> e <span className="mono">0038_webhooks.sql</span>.</div> }

  // "Verifica collegamento": the active read-only items with their sample values
  const run = async () => {
    const list = items.filter((i) => i.enabled !== false && i.mode === 'read')
    if (!list.length) return { ok: false, code: 'none' }
    const results = []
    for (const i of list) {
      const sample = Object.fromEntries((i.params || []).map((p) => [p.key, p.example || '']))
      try { const r = await callFunction('actions', { mode: 'api_test', client_id: client.id, item_id: i.id, sample }); results.push({ name: i.name, ok: r.ok, code: r.code }) }
      catch (e) { results.push({ name: i.name, ok: false, code: 'network', detail: e.message }) }
    }
    return { ok: results.every((r) => r.ok), code: results.every((r) => r.ok) ? null : 'failed', info: { results } }
  }

  return {
    loading: false,
    connected: !!(row?.enabled && items.some((i) => i.enabled !== false)),
    run,
    slots: {
      templates: (
        <div className="api-templates">
          {TEMPLATES.map((t) => (
            <button key={t.key} type="button" className="api-template" onClick={() => start(t.item)}>
              <b>{t.title}</b><span className="small secondary">{t.desc}</span>
              <span className={`badge ${t.item.mode === 'write' ? 'yellow' : 'muted'}`}>{t.item.mode === 'write' ? 'Modifica qualcosa' : 'Solo lettura'}</span>
            </button>
          ))}
          <button type="button" className="api-template" onClick={() => start(blank())}><b>Parti da zero</b><span className="small secondary">Un sistema qualsiasi, con le sue regole.</span></button>
        </div>
      ),
    },
    settings: editing ? (
      <Wizard key={editing.id} client={client} draft={editing} secretSaved={secrets.list.find((s) => s.name === `auth_${editing.id}`)} secretsOn={secrets.configured}
        isNew={!items.some((i) => i.id === editing.id)} onCancel={() => setEditing(null)} onSave={saveItem} busy={busy === 'save'} />
    ) : (
      <>
        {!secrets.configured && <div className="callout warn small" style={{ marginBottom: 12 }}>Le chiavi d’accesso cifrate non sono ancora attive sulla piattaforma (segreto ACTIONS_SECRET_KEY): per ora puoi usare solo sistemi senza chiave.</div>}
        {!items.length ? <p className="secondary small" style={{ marginTop: 0 }}>Nessuna azione: scegli un modello al passaggio 1 della guida, oppure parti da zero.</p> : (
          <ul className="api-list">
            {items.map((i) => (
              <li key={i.id} className="api-item">
                <div style={{ minWidth: 0 }}>
                  <div className="row wrap" style={{ gap: 8 }}><b>{i.name}</b>
                    <span className={`badge ${i.mode === 'write' ? 'yellow' : 'muted'}`}>{i.mode === 'write' ? 'Modifica qualcosa' : 'Solo lettura'}</span>
                    {i.enabled === false && <span className="badge muted">Spenta</span>}
                  </div>
                  <div className="small secondary api-when">{i.when}</div>
                  <div className="small mono secondary api-url">{String(i.method).toUpperCase()} {i.url}</div>
                </div>
                <div className="row" style={{ gap: 6 }}>
                  <button type="button" className="btn sm" disabled={!!busy} onClick={() => toggle(i.id)}>{i.enabled === false ? 'Attiva' : 'Spegni'}</button>
                  <button type="button" className="btn sm" onClick={() => start(i)}>Modifica</button>
                  <button type="button" className="btn sm ghost danger" disabled={!!busy} onClick={() => removeItem(i.id)}>Rimuovi</button>
                </div>
              </li>
            ))}
          </ul>
        )}
        <button type="button" className="btn" style={{ marginTop: 8 }} onClick={() => start(blank())}>+ Nuova azione</button>
      </>
    ),
    extras: row ? <Registry client={client} reload={reload} kind="api" title="Registro delle chiamate" empty="Ancora niente: qui compare ogni chiamata fatta dall’assistente, con l’esito e, se qualcosa non va, il dettaglio tecnico." /> : null,
    applyHandoff: (h) => { if (h.api_url) start({ ...blank(), url: h.api_url, when: '', name: '' }) },
  }
}

// ------------------------------------------------------------------ the guided form

const STEPS = ['Nome e uso', 'Indirizzo', 'Accesso', 'Dati da chiedere', 'Prova', 'Conferma']
const AUTH = [
  ['none', 'Nessuna chiave', ''],
  ['bearer', 'Token (Authorization: Bearer)', 'Il caso più comune: la documentazione parla di «Bearer token» o «API token».'],
  ['header', 'Chiave in un’intestazione', 'Per esempio X-Api-Key: la documentazione dice il nome esatto.'],
  ['basic', 'Nome utente e password', 'Autenticazione «Basic»: il nome utente qui, la password nel campo della chiave.'],
  ['query', 'Chiave nell’indirizzo', 'Per esempio ?api_key=…: meno sicuro, usalo solo se il sistema non offre altro.'],
]
const TYPES = [['text', 'Testo'], ['email', 'Email'], ['phone', 'Telefono'], ['number', 'Numero'], ['date', 'Data']]

function Wizard({ client, draft, secretSaved, secretsOn, isNew, onCancel, onSave, busy }) {
  const [d, setD] = useState(draft)
  const [step, setStep] = useState(0)
  const [secret, setSecret] = useState('')
  const set = (patch) => setD((x) => ({ ...x, ...patch }))
  const setParam = (i, patch) => set({ params: d.params.map((p, j) => (j === i ? { ...p, ...patch } : p)) })

  const placeholders = [...String(d.url).matchAll(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g)].map((m) => m[1])
  const unknown = placeholders.filter((k) => !d.params.some((p) => p.key === k))
  const problems = [
    !d.name.trim() && [0, 'Dai un nome all’azione.'],
    d.when.trim().length < 12 && [0, 'Spiega quando usarla, con una frase.'],
    !/^https:\/\/[^\s]{4,}/.test(d.url) && [1, 'L’indirizzo deve iniziare con https://.'],
    unknown.length && [1, `Nell’indirizzo ci sono ${unknown.map((k) => `{{${k}}}`).join(', ')}, ma tra i dati da chiedere no.`],
    d.auth?.type === 'header' && !/^[A-Za-z0-9-]{1,60}$/.test(d.auth.name || '') && [2, 'Scrivi il nome dell’intestazione (es. X-Api-Key).'],
    d.auth?.type === 'query' && !/^[A-Za-z0-9_.-]{1,60}$/.test(d.auth.name || '') && [2, 'Scrivi il nome del parametro (es. api_key).'],
    d.auth?.type !== 'none' && !secret && !secretSaved && [2, 'Incolla la chiave d’accesso.'],
    d.params.some((p) => !p.label.trim()) && [3, 'Ogni dato da chiedere ha bisogno di una descrizione.'],
    new Set(d.params.map((p) => p.key)).size !== d.params.length && [3, 'Due dati hanno lo stesso nome tecnico.'],
  ].filter(Boolean)
  const stepProblems = (i) => problems.filter(([s]) => s === i).map(([, t]) => t)

  return (
    <div id="api-editor" className="api-wizard">
      <div className="api-wizard-head">
        <h3 className="act-h" style={{ margin: 0 }}>{isNew ? 'Nuova azione' : `Modifica: ${draft.name}`}</h3>
        <button type="button" className="btn sm ghost" onClick={onCancel}>Annulla</button>
      </div>
      <ol className="api-steps" aria-label="Passaggi">
        {STEPS.map((s, i) => (
          <li key={s}><button type="button" className={`api-step${i === step ? ' on' : ''}${stepProblems(i).length ? ' warn' : ''}`} aria-current={i === step ? 'step' : undefined} onClick={() => setStep(i)}><span>{i + 1}</span>{s}</button></li>
        ))}
      </ol>

      <div className="api-panel">
        {step === 0 && (
          <>
            <div className="field"><label className="label" htmlFor="api-name">Nome</label>
              <input id="api-name" className="input" maxLength={80} value={d.name} onChange={(e) => set({ name: e.target.value })} placeholder="Es. Stato di un ordine" /></div>
            <div className="field"><label className="label" htmlFor="api-when">Quando usarla</label>
              <textarea id="api-when" className="textarea" style={{ minHeight: 70 }} maxLength={500} value={d.when} onChange={(e) => set({ when: e.target.value })} placeholder="Quando un cliente chiede dov’è il suo ordine o quando arriva." />
              <div className="hint">Con parole tue, come lo spiegheresti a un collaboratore. L’assistente la usa solo in questi casi.</div></div>
            <div className="label" id="api-mode-l">Cosa fa</div>
            <div className="api-modes" role="radiogroup" aria-labelledby="api-mode-l">
              {[['read', 'Solo lettura', 'Legge informazioni (stato di un ordine, disponibilità). Parte subito, senza conferma.'], ['write', 'Modifica qualcosa', 'Crea o cambia dati (un ticket, una richiesta). Il cliente vede sempre il riepilogo e conferma prima.']].map(([k, t, h]) => (
                <label key={k} className={`api-mode${d.mode === k ? ' on' : ''}`}>
                  <input type="radio" name="api-mode" checked={d.mode === k} onChange={() => set({ mode: k, method: k === 'write' && d.method === 'GET' ? 'POST' : k === 'read' && d.method === 'POST' ? 'GET' : d.method })} />
                  <span><b>{t}</b><span className="small secondary">{h}</span></span>
                </label>
              ))}
            </div>
          </>
        )}

        {step === 1 && (
          <>
            <div className="api-url-row">
              <div className="field"><label className="label" htmlFor="api-method">Metodo</label>
                <select id="api-method" className="select" value={d.method} onChange={(e) => set({ method: e.target.value })}>
                  {['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((m) => <option key={m}>{m}</option>)}
                </select></div>
              <div className="field" style={{ flex: 1 }}><label className="label" htmlFor="api-url">Indirizzo</label>
                <input id="api-url" className="input mono" autoComplete="off" spellCheck="false" value={d.url} onChange={(e) => set({ url: e.target.value.trim() })} placeholder="https://tuonegozio.it/api/orders/{{numero_ordine}}" /></div>
            </div>
            <p className="small secondary" style={{ marginTop: 0 }}>
              Metti tra doppie graffe le parti che cambiano, con il nome di un dato da chiedere: <code className="ig-code">{'{{numero_ordine}}'}</code>. I dati che non sono nell’indirizzo partono {['GET', 'DELETE'].includes(d.method) ? <>come parametri dell’indirizzo (<code className="ig-code">?email=…</code>)</> : 'nel corpo della richiesta, in JSON'}. Sono ammessi solo indirizzi https raggiungibili da internet.
            </p>
          </>
        )}

        {step === 2 && (
          <>
            <div className="field"><label className="label" htmlFor="api-auth">Come si accede</label>
              <select id="api-auth" className="select" value={d.auth?.type || 'none'} onChange={(e) => set({ auth: { ...d.auth, type: e.target.value } })}>
                {AUTH.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
              {AUTH.find(([k]) => k === d.auth?.type)?.[2] && <div className="hint">{AUTH.find(([k]) => k === d.auth?.type)[2]}</div>}</div>
            {(d.auth?.type === 'header' || d.auth?.type === 'query') && (
              <div className="field"><label className="label" htmlFor="api-auth-name">{d.auth.type === 'header' ? 'Nome dell’intestazione' : 'Nome del parametro'}</label>
                <input id="api-auth-name" className="input mono" value={d.auth.name || ''} onChange={(e) => set({ auth: { ...d.auth, name: e.target.value.trim() } })} placeholder={d.auth.type === 'header' ? 'X-Api-Key' : 'api_key'} /></div>
            )}
            {d.auth?.type === 'basic' && (
              <div className="field"><label className="label" htmlFor="api-auth-user">Nome utente</label>
                <input id="api-auth-user" className="input mono" autoComplete="off" value={d.auth.user || ''} onChange={(e) => set({ auth: { ...d.auth, user: e.target.value } })} /></div>
            )}
            {d.auth?.type !== 'none' && (
              <div className="field"><label className="label" htmlFor="api-secret">{d.auth?.type === 'basic' ? 'Password' : 'Chiave d’accesso'}</label>
                <input id="api-secret" className="input mono" type="password" autoComplete="new-password" spellCheck="false" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={secretSaved ? `Salvata (${secretSaved.hint}): lascia vuoto per non cambiarla` : 'Incolla qui'} />
                <div className="hint">La salviamo cifrata. Dopo il salvataggio non la vede più nessuno: né tu da qui, né l’assistente, né il registro.{!secretsOn && ' Attenzione: le chiavi cifrate non sono ancora attive sulla piattaforma.'}</div></div>
            )}
          </>
        )}

        {step === 3 && (
          <>
            <div className="callout small" style={{ marginBottom: 12 }}>
              <b>Proteggi i dati dei clienti.</b> Chiedi sempre due dati che solo il cliente conosce insieme (es. numero d’ordine <i>ed</i> email) e fai controllare al tuo sistema che corrispondano: mai solo uno dei due. Non chiedere più del necessario.
            </div>
            <div className="api-params">
              {d.params.map((p, i) => (
                <fieldset key={i} className="api-param">
                  <legend className="sr-only">Dato {i + 1}</legend>
                  <div className="field"><label className="label" htmlFor={`api-pl-${i}`}>Cosa chiedere al cliente</label>
                    <input id={`api-pl-${i}`} className="input" value={p.label} onChange={(e) => setParam(i, { label: e.target.value, ...(p._keyEdited ? {} : { key: slug(e.target.value) }) })} placeholder="Es. Numero dell’ordine" /></div>
                  <div className="field"><label className="label" htmlFor={`api-pk-${i}`}>Nome tecnico</label>
                    <input id={`api-pk-${i}`} className="input mono" value={p.key} onChange={(e) => setParam(i, { key: e.target.value.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 40), _keyEdited: true })} />
                    <div className="hint">Come lo chiama il sistema.</div></div>
                  <div className="field"><label className="label" htmlFor={`api-pt-${i}`}>Tipo</label>
                    <select id={`api-pt-${i}`} className="select" value={p.type || 'text'} onChange={(e) => setParam(i, { type: e.target.value })}>{TYPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
                  <div className="field"><label className="label" htmlFor={`api-pe-${i}`}>Esempio per la prova</label>
                    <input id={`api-pe-${i}`} className="input" value={p.example || ''} onChange={(e) => setParam(i, { example: e.target.value })} placeholder="Un caso vero" /></div>
                  <div className="api-param-end">
                    <label className="small"><input type="checkbox" className="checkbox" checked={p.required !== false} onChange={() => setParam(i, { required: p.required === false })} /> Obbligatorio</label>
                    <button type="button" className="btn sm ghost danger" disabled={d.params.length < 2} onClick={() => set({ params: d.params.filter((_, j) => j !== i) })}>Togli</button>
                  </div>
                </fieldset>
              ))}
            </div>
            <button type="button" className="btn sm" onClick={() => set({ params: [...d.params, { key: `dato_${d.params.length + 1}`, label: '', type: 'text', required: true, example: '' }] })}>+ Aggiungi un dato</button>
            <p className="small secondary">Gli esempi servono alla prova e a «Verifica collegamento»: non li vede l’assistente.</p>
          </>
        )}

        {step === 4 && <TestStep client={client} d={d} set={set} secret={secret} />}

        {step === 5 && (
          <>
            {d.mode === 'write' && (
              <div className="field"><label className="label" htmlFor="api-ok">Messaggio dopo la conferma (facoltativo)</label>
                <textarea id="api-ok" className="textarea" style={{ minHeight: 60 }} maxLength={400} value={d.success_text || ''} onChange={(e) => set({ success_text: e.target.value })} placeholder="Fatto! Ho aperto la richiesta numero {{Numero ticket}}." />
                <div className="hint">Lo legge il cliente dopo aver premuto Conferma. Tra doppie graffe puoi usare il nome di una parte della risposta scelta nella prova{(d.fields || []).length ? `: ${d.fields.map((f) => `{{${f.label}}}`).join(', ')}` : ''}.</div></div>
            )}
            <dl className="api-summary small">
              <dt>Nome</dt><dd>{d.name || '—'}</dd>
              <dt>Quando</dt><dd>{d.when || '—'}</dd>
              <dt>Tipo</dt><dd>{d.mode === 'write' ? 'Modifica qualcosa: il cliente conferma sempre prima' : 'Solo lettura'}</dd>
              <dt>Indirizzo</dt><dd className="mono">{d.method} {d.url}</dd>
              <dt>Chiede</dt><dd>{d.params.map((p) => p.label).filter(Boolean).join(', ') || '—'}</dd>
              <dt>Può usare</dt><dd>{(d.fields || []).map((f) => f.label).join(', ') || <span style={{ color: 'var(--danger)' }}>niente: scegli le parti della risposta al passaggio 5</span>}</dd>
            </dl>
            {problems.length > 0 && <div className="callout warn small" role="alert"><b>Da sistemare:</b><ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{problems.map(([s, t]) => <li key={t}>{t} <button type="button" className="link-btn" onClick={() => setStep(s)}>Passaggio {s + 1}</button></li>)}</ul></div>}
          </>
        )}
      </div>

      {stepProblems(step).length > 0 && step !== 5 && <div className="small" style={{ color: 'var(--danger)', marginTop: 8 }}>{stepProblems(step).join(' ')}</div>}
      <div className="row wrap" style={{ gap: 8, marginTop: 14 }}>
        {step > 0 && <button type="button" className="btn" onClick={() => setStep(step - 1)}>Indietro</button>}
        {step < 5 && <button type="button" className="btn primary" onClick={() => setStep(step + 1)}>Avanti</button>}
        {step === 5 && <>
          <button type="button" className="btn primary" disabled={busy || problems.length > 0} onClick={() => onSave({ ...d, enabled: true }, secret)}>{busy ? 'Salvo…' : 'Salva e attiva'}</button>
          <button type="button" className="btn" disabled={busy || problems.length > 0} onClick={() => onSave({ ...d, enabled: false }, secret)}>Salva spenta</button>
        </>}
      </div>
    </div>
  )
}

function TestStep({ client, d, set, secret }) {
  const [sample, setSample] = useState(() => Object.fromEntries(d.params.map((p) => [p.key, p.example || ''])))
  const [question, setQuestion] = useState('')
  const [sure, setSure] = useState(false)
  const [busy, setBusy] = useState(false)
  const [res, setRes] = useState(d._test || null)
  const chosen = new Map((d.fields || []).map((f) => [f.path, f.label]))
  const go = async () => {
    setBusy(true); setRes(null)
    try {
      const { _test, ...item } = d
      const r = await callFunction('actions', { mode: 'api_test', client_id: client.id, item: { ...item, params: d.params.map(({ _keyEdited, ...p }) => p) }, sample, secret: secret || undefined, confirm_write: sure, question: question || undefined })
      setRes(r); set({ _test: r })
    } catch (e) { setRes({ ok: false, code: 'network', error: e.message }) }
    setBusy(false)
  }
  const toggleField = (path, sampleValue) => {
    const fields = d.fields || []
    if (chosen.has(path)) set({ fields: fields.filter((f) => f.path !== path) })
    else set({ fields: [...fields, { path, label: labelFor(path, sampleValue) }] })
  }
  const relabel = (path, label) => set({ fields: (d.fields || []).map((f) => (f.path === path ? { ...f, label: label.slice(0, 60) } : f)) })
  return (
    <>
      <div className="grid2">
        {d.params.map((p) => (
          <div key={p.key} className="field"><label className="label" htmlFor={`api-s-${p.key}`}>{p.label || p.key}</label>
            <input id={`api-s-${p.key}`} className="input" value={sample[p.key] || ''} onChange={(e) => setSample({ ...sample, [p.key]: e.target.value })} /></div>
        ))}
      </div>
      <div className="field"><label className="label" htmlFor="api-q">Domanda di un cliente (facoltativa)</label>
        <input id="api-q" className="input" value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="Dov’è il mio ordine?" /></div>
      {d.mode === 'write' && (
        <label className="small api-sure"><input type="checkbox" className="checkbox" checked={sure} onChange={() => setSure(!sure)} /> Ho capito: questa prova manda davvero la richiesta al sistema (per esempio apre un ticket vero). Usa dati di prova.</label>
      )}
      <button type="button" className="btn primary" disabled={busy || (d.mode === 'write' && !sure)} onClick={go}>{busy ? 'Provo…' : 'Prova'}</button>

      {res && (
        <div className="api-result">
          <div className={`ig-result ${res.ok ? 'ok' : 'ko'}`} role="status">
            <span className="ig-result-icon" aria-hidden="true">{res.ok ? '✓' : '!'}</span>
            <div>
              <b>{res.ok ? `Risposta ricevuta${res.status ? ` (${res.status}, ${res.ms} ms)` : ''}` : 'Non funziona ancora'}</b>
              {!res.ok && <div>{res.code === 'sample' ? `Completa i dati di esempio${res.missing?.length ? `: ${res.missing.join(', ')}` : ''}${res.invalid?.length ? ` (non validi: ${res.invalid.join(', ')})` : ''}.` : res.code === 'needs_confirm' ? 'Spunta la conferma qui sopra.' : apiError(res)}</div>}
              {res.request && <div className="small mono secondary">{res.request.method} {res.request.url}</div>}
              {!res.ok && res.error && <details className="ig-detail"><summary>Dettaglio tecnico</summary><span className="mono">{res.error}</span></details>}
            </div>
          </div>
          {res.paths?.length > 0 && (
            <>
              <div className="label" style={{ marginTop: 12 }}>Parti della risposta che l’assistente può usare</div>
              <p className="small secondary" style={{ marginTop: 0 }}>Spunta solo quello che serve al cliente. Il resto l’assistente non lo vede.</p>
              <ul className="api-paths">
                {res.paths.map((x) => (
                  <li key={x.path}>
                    <label><input type="checkbox" className="checkbox" checked={chosen.has(x.path)} onChange={() => toggleField(x.path, x.sample)} /> <span className="mono">{x.path}</span> <span className="secondary">{x.sample}</span></label>
                    {chosen.has(x.path) && <input className="input sm" aria-label={`Come chiamarlo: ${x.path}`} value={chosen.get(x.path)} onChange={(e) => relabel(x.path, e.target.value)} />}
                  </li>
                ))}
              </ul>
            </>
          )}
          {res.ok && !res.paths?.length && <p className="small secondary">La risposta non è in JSON: l’assistente non ne userà nessuna parte. {d.mode === 'write' ? 'Per un’azione che modifica qualcosa può bastare: il cliente legge il messaggio di conferma.' : ''}</p>}
          {res.body && <details className="wh-more"><summary>Risposta ricevuta</summary><pre className="json-pre">{res.body}</pre></details>}
          {res.says && <div className="api-says"><span className="small secondary">Cosa direbbe l’assistente (con le parti spuntate alla prova)</span><p>{res.says}</p></div>}
          {res.ok && (d.fields || []).length > 0 && !res.says && <p className="small secondary">Ripeti la prova dopo aver scelto le parti per vedere cosa risponderebbe l’assistente.</p>}
        </div>
      )}
    </>
  )
}
const labelFor = (path, sample) => {
  const last = String(path).split('.').pop().replace(/\[\]$/, '').replace(/_/g, ' ')
  return last ? last.charAt(0).toUpperCase() + last.slice(1) : String(sample || 'Dato').slice(0, 20)
}
