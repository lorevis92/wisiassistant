import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase, callFunction } from '../../../lib/supabase'
import { apiConnected, apiError } from '../../../lib/integrations'
import { Registry } from './calendar'

/**
 * Integrazioni › API personalizzata (migration 0036/0038): the owner's actions on another system. The list is wa_actions
 * kind 'api' (config.items, saved with RLS); the credential of each item is saved encrypted through the `actions`
 * function (set_secret auth_<id>) and never read back: the form shows only "salvata il …". The guided form tests a
 * draft through `api_test` before it is switched on.
 *
 * Ways to start: "Incolla e ci pensiamo noi" (api_draft: the keys are taken out here, before the text leaves the
 * browser, and saved only as encrypted credentials), the templates, "Parti da zero".
 * A read action is switched on only after a successful test with at least one ticked part of the answer; actions
 * saved before this rule keep working as they are.
 * "Collegato" (here, in the page and in the catalog) needs a real, valid answer of the system: item.tested_at, set by a
 * successful test, by "Verifica collegamento" or by a call that worked in a real chat, and removed when the call changes.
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

const blank = () => ({ name: '', mode: 'read', method: 'GET', url: 'https://', when: '', auth: { type: 'none' }, params: [], fields: [] })
const draftFrom = (item, extra = {}) => ({ enabled: true, ...JSON.parse(JSON.stringify(item)), id: item.id || newId(), ...extra })
/** What is saved: not the working state of the form (test result, pasted key, notes). */
const clean = ({ _test, _secret, _notes, ...item }) => ({ ...item, params: (item.params || []).map(({ _keyEdited, _typeEdited, _fromBlank, ...p }) => p) })
/** An action that can tell the customer something: a read action needs at least one ticked part of the answer. */
const sameCall = (a, b) => {
  const k = (i) => JSON.stringify([i.url, i.method, i.mode, i.auth?.type || 'none', i.auth?.name || '', i.auth?.user || '', (i.params || []).map((p) => [p.key, p.type || 'text', p.required !== false])])
  return k(a) === k(b)
}
/**
 * The outcome of a test, strict: an HTTP 200 is not enough. A web page, an error inside the answer, or (for a read
 * action) an answer without information in JSON do not count as connected.
 */
export function judge(r, mode) {
  if (!r?.ok) return r
  const no = (code) => ({ ...r, ok: false, code, error: String(r.body || '').replace(/\s+/g, ' ').slice(0, 300) || 'HTTP 200, risposta vuota' })
  const filled = (r.paths || []).filter((x) => x.sample && x.sample !== '(vuoto)')
  if (/^\s*<(!doctype|html|\?xml|head|body)/i.test(r.body || '')) return no('web_page')
  if (filled.some((x) => (/^(error|errors)([.[]|$)/i.test(x.path) && !/^(false|0|null)$/i.test(x.sample)) || (/^(ok|success)$/i.test(x.path) && x.sample === 'false'))) return no('answer_error')
  if (mode !== 'write' && !filled.length) return no(r.paths?.length || /^\s*($|[[{])/.test(r.body || '') ? 'empty' : 'not_json')
  return r
}
const canSay = (i) => i.mode === 'write' || (i.fields || []).length > 0

export function useApiModel(client, setToast) {
  const [row, setRow] = useState(undefined)
  const [noTable, setNoTable] = useState(false)
  const [items, setItems] = useState([])
  const [secrets, setSecrets] = useState({ list: [], configured: true })
  const [editing, setEditing] = useState(null) // draft item
  const [busy, setBusy] = useState('')
  const [reload, setReload] = useState(0)
  const [justSaved, setJustSaved] = useState(null) // name of the action just switched on: "provala subito in chat"

  const loadSecrets = () => callFunction('actions', { mode: 'secrets', client_id: client.id, kind: 'api' })
    .then((r) => setSecrets({ list: r.secrets || [], configured: r.configured !== false })).catch(() => {})
  useEffect(() => {
    supabase.from('wa_actions').select('*').eq('client_id', client.id).eq('kind', 'api').maybeSingle().then(({ data, error }) => {
      if (error) { setNoTable(true); setRow(null); return }
      setRow(data || null); setItems(data?.config?.items || [])
      if (data) proveFromChats(data)
    })
    loadSecrets()
  }, [client.id])

  // an action never tested here, but that already worked in a real chat, is connected too
  async function proveFromChats(r) {
    const list = r.config?.items || []
    if (!list.some((i) => !i.tested_at && i.enabled !== false)) return
    const { data: runs } = await supabase.from('wa_action_runs').select('input, finished_at').eq('client_id', client.id).eq('kind', 'api').eq('status', 'done').eq('is_test', false)
      .order('finished_at', { ascending: false }).limit(200)
    const proof = (i) => (runs || []).find((x) => x.input?.item_id === i.id && x.finished_at && (!i.changed_at || x.finished_at > i.changed_at))?.finished_at
    const next = list.map((i) => { const at = i.tested_at ? null : proof(i); return at ? { ...i, tested_at: at } : i })
    if (next.every((i, n) => i === list[n])) return
    // only if nobody saved in the meantime
    const { data } = await supabase.from('wa_actions').update({ config: { ...r.config, items: next } }).eq('id', r.id).eq('updated_at', r.updated_at).select('*').maybeSingle()
    if (data) { setRow(data); setItems(data.config.items || []) }
  }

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
    const item = clean(draft)
    const before = items.find((i) => i.id === item.id)
    if (draft._test?.ok) item.tested_at = new Date().toISOString()
    else if (!before || secret || !sameCall(before, item)) { delete item.tested_at; item.changed_at = new Date().toISOString() }
    const list = items.some((i) => i.id === item.id) ? items.map((i) => (i.id === item.id ? item : i)) : [...items, item]
    const data = await persist(list)
    if (!data) return false
    if (secret && item.auth?.type !== 'none') {
      try { await callFunction('actions', { mode: 'set_secret', client_id: client.id, action_id: data.id, name: `auth_${item.id}`, value: secret }) }
      catch (e) {
        // without its key the saved action cannot answer: not connected
        const { tested_at: _t, ...unproved } = item
        await persist(list.map((i) => (i.id === item.id ? { ...unproved, changed_at: new Date().toISOString() } : i)))
        setToast(`Azione salvata, ma la chiave no: ${e.message}`); loadSecrets(); return true
      }
    }
    loadSecrets()
    setToast(item.enabled !== false ? 'Salvata e attiva' : 'Salvata (spenta)')
    setJustSaved(item.enabled !== false ? item.name : null)
    setEditing(null)
    return true
  }
  async function removeItem(id) {
    if (!(await persist(items.filter((i) => i.id !== id), 'Azione rimossa'))) return
    callFunction('actions', { mode: 'delete_secret', client_id: client.id, action_id: row.id, name: `auth_${id}` }).then(loadSecrets).catch(() => {})
  }
  const start = (item, extra) => { setJustSaved(null); setEditing(draftFrom(item, extra)); setTimeout(() => document.getElementById('api-editor')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50) }
  const toggle = (i) => {
    // a read action with nothing ticked could only say "I cannot find it": go to the ticks instead of switching it on
    if (i.enabled === false && !canSay(i)) { setToast('Prima scegli cosa può dire l’assistente: fai la prova e spunta le informazioni'); start(i); return }
    persist(items.map((x) => (x.id === i.id ? { ...x, enabled: x.enabled === false } : x)), 'Salvato')
  }
  if (row === undefined) return { loading: true }
  if (noTable) return { loading: false, blocked: <div className="callout warn">Le azioni non sono ancora attive su questo database: esegui le migrazioni <span className="mono">0036_actions.sql</span> e <span className="mono">0038_webhooks.sql</span>.</div> }

  // "Verifica collegamento": the active read-only items with their sample values
  const run = async () => {
    const list = items.filter((i) => i.enabled !== false && i.mode === 'read')
    if (!list.length) return { ok: false, code: 'none' }
    const results = []
    for (const i of list) {
      const sample = Object.fromEntries((i.params || []).map((p) => [p.key, p.example || '']))
      try { const r = judge(await callFunction('actions', { mode: 'api_test', client_id: client.id, item_id: i.id, sample }), i.mode); results.push({ id: i.id, name: i.name, ok: r.ok, code: r.code, error: r.error }) }
      catch (e) { results.push({ name: i.name, ok: false, code: 'network', detail: e.message }) }
    }
    const proved = new Set(results.filter((r) => r.ok).map((r) => r.id))
    if (items.some((i) => proved.has(i.id) && !i.tested_at)) await persist(items.map((i) => (proved.has(i.id) ? { ...i, tested_at: new Date().toISOString() } : i)))
    return { ok: results.every((r) => r.ok), code: results.every((r) => r.ok) ? null : 'failed', info: { results } }
  }

  const live = items.filter((i) => i.enabled !== false)
  // the last step: the read actions answer with their examples; a write action counts once its real test worked
  const finalRun = async () => {
    if (live.some((i) => i.mode === 'read')) return run()
    const proved = live.filter((i) => i.tested_at)
    return proved.length ? { ok: true, info: { results: proved.map((i) => ({ name: i.name, ok: true })) } } : { ok: false, code: 'none' }
  }
  const wizard = (onDone, onBack) => (
    <Wizard key={editing.id} client={client} draft={editing} saved={items.find((i) => i.id === editing.id) || null} secretSaved={secrets.list.find((s) => s.name === `auth_${editing.id}`)} secretsOn={secrets.configured}
      onCancel={() => { setEditing(null); onBack?.() }} onSave={async (d, sec) => { const ok = await saveItem(d, sec); if (ok) onDone?.() }} busy={busy === 'save'} />
  )

  return {
    loading: false,
    connected: apiConnected(row),
    startAt: items.length ? 'build' : undefined,
    run,
    finalRun,
    flow: {
      templates: ({ next }) => <StartOptions client={client} onStart={(item, extra) => { start(item, extra); next() }} />,
      build: ({ next, back }) => editing ? wizard(next, back) : (
        <div className="ig-inline-form">
          {live.length ? (
            <>
              <div className="small">{live.length === 1 ? 'Azione attiva:' : 'Azioni attive:'} {live.map((i) => <b key={i.id}>«{i.name}» </b>)}</div>
              <div className="row wrap" style={{ gap: 8 }}>
                <button type="button" className="btn primary flow-main-btn" onClick={next}>Avanti</button>
                {items.map((i) => <button key={i.id} type="button" className="btn sm" onClick={() => start(i)}>Modifica «{i.name}»</button>)}
              </div>
            </>
          ) : (
            <>
              <div className="small secondary">{items.length ? 'Nessuna azione è ancora attiva.' : 'Prima scegli da dove partire.'}</div>
              <div className="row wrap" style={{ gap: 8 }}>
                {items.map((i) => <button key={i.id} type="button" className="btn sm primary" onClick={() => start(i)}>Completa «{i.name}»</button>)}
                <button type="button" className="btn sm" onClick={back}>Scegli da dove partire</button>
              </div>
            </>
          )}
        </div>
      ),
    },
    doneTitle: live.length === 1 ? <>L’azione «{live[0].name}» è attiva</> : `${live.length} azioni attive`,
    summary: 'L’assistente usa il tuo sistema mentre risponde. Le azioni che modificano qualcosa chiedono sempre conferma al cliente.',
    links: <Link className="btn primary" to={`/clients/${client.id}/tests`}>Prova in chat</Link>,
    disconnect: live.length ? {
      label: 'Spegni tutte le azioni',
      text: 'L’assistente smette di chiamare il tuo sistema. Le azioni e le chiavi restano salvate: puoi riaccenderle una per una dalle Impostazioni.',
      run: () => persist(items.map((i) => ({ ...i, enabled: false })), 'Azioni spente'),
    } : null,
    settings: editing ? wizard() : (
      <>
        {justSaved && (
          <div className="callout small api-saved" role="status">
            <b>«{justSaved}» è attiva.</b> Provala subito: apri la chat di prova e chiedi come farebbe un cliente.
            <Link className="btn sm primary" to={`/clients/${client.id}/tests`}>Prova in chat</Link>
          </div>
        )}
        {!secrets.configured && <div className="callout warn small" style={{ marginBottom: 12 }}>Le chiavi d’accesso cifrate non sono ancora attive sulla piattaforma (segreto ACTIONS_SECRET_KEY): per ora puoi usare solo sistemi senza chiave.</div>}
        {!items.length ? <p className="secondary small" style={{ marginTop: 0 }}>Nessuna azione: premi «Nuova azione».</p> : (
          <ul className="api-list" id="api-list">
            {items.map((i) => (
              <li key={i.id} className="api-item">
                <div style={{ minWidth: 0 }}>
                  <div className="row wrap" style={{ gap: 8 }}><b>{i.name}</b>
                    <span className={`badge ${i.mode === 'write' ? 'yellow' : 'muted'}`}>{i.mode === 'write' ? 'Modifica qualcosa' : 'Solo lettura'}</span>
                    {i.enabled === false ? <span className="badge muted">Spenta</span>
                      : i.tested_at ? <span className="badge green">Collegato</span>
                        : <span className="badge yellow" title="Il sistema non ha ancora dato una risposta valida a questa azione">Da verificare</span>}
                  </div>
                  <div className="small secondary api-when">{i.when}</div>
                  <div className="small mono secondary api-url">{String(i.method).toUpperCase()} {i.url}</div>
                  {i.enabled !== false && !canSay(i) && (
                    <div className="small api-item-warn">
                      Non può dire niente ai clienti: nessuna informazione è spuntata. <button type="button" className="link-btn" onClick={() => start(i)}>Scegli cosa può dire</button>
                    </div>
                  )}
                </div>
                <div className="row" style={{ gap: 6 }}>
                  <button type="button" className="btn sm" disabled={!!busy} onClick={() => toggle(i)}>{i.enabled === false ? 'Attiva' : 'Spegni'}</button>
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
    extras: row ? <Registry client={client} reload={reload} kind="api" title="Registro delle chiamate" empty="Ancora niente: qui compare ogni chiamata fatta dall’assistente, con l’esito e, se qualcosa non va, il motivo." /> : null,
    applyHandoff: (h) => { if (!h.api_url) return null; start({ ...blank(), url: normalizeUrl(h.api_url, { finish: true }), when: '', name: '' }); return 'build' },
  }
}

// ------------------------------------------------------------------ where to start

function StartOptions({ client, onStart }) {
  const [paste, setPaste] = useState(false)
  return (
    <div className="api-start">
      <div className="api-templates">
        <button type="button" className={`api-template api-template-main${paste ? ' on' : ''}`} aria-expanded={paste} onClick={() => setPaste(!paste)}>
          <b>Incolla e ci pensiamo noi</b><span className="small secondary">Incolla un esempio di chiamata o un pezzo di documentazione e scrivi cosa deve fare l’assistente: compiliamo noi i passaggi.</span>
        </button>
        {TEMPLATES.map((t) => (
          <button key={t.key} type="button" className="api-template" onClick={() => onStart(t.item)}>
            <b>{t.title}</b><span className="small secondary">{t.desc}</span>
            <span className={`badge ${t.item.mode === 'write' ? 'yellow' : 'muted'}`}>{t.item.mode === 'write' ? 'Modifica qualcosa' : 'Solo lettura'}</span>
          </button>
        ))}
        <button type="button" className="api-template" onClick={() => onStart(blank())}><b>Parti da zero</b><span className="small secondary">Un sistema qualsiasi: compili tu ogni passaggio.</span></button>
      </div>
      {paste && <PasteForm client={client} onDone={(item, extra) => { setPaste(false); onStart(item, extra) }} />}
    </div>
  )
}

/**
 * Keys out of a pasted text, in the browser: the text sent to the model has «CHIAVE» in their place, the key goes to the
 * form's key field and, on save, to the encrypted credentials. Also says how the system is accessed.
 */
export function extractKeys(text) {
  let t = String(text || '')
  let secret = ''
  let auth = null
  const take = (value, a) => {
    if (!value || value.length < 4 || value === '«CHIAVE»') return
    if (!secret) { secret = value; auth = a }
    t = t.split(value).join('«CHIAVE»')
  }
  let m = t.match(/authorization\s*[:=]\s*["']?\s*bearer\s+([^\s"'\\]+)/i)
  if (m) take(m[1], { type: 'bearer' })
  m = t.match(/authorization\s*[:=]\s*["']?\s*basic\s+([A-Za-z0-9+/=]{6,})/i)
  if (m) {
    let user = ''
    let pass = m[1]
    try { const dec = atob(m[1]); if (dec.includes(':')) { user = dec.slice(0, dec.indexOf(':')); pass = dec.slice(dec.indexOf(':') + 1) } } catch { /* not base64 */ }
    t = t.split(m[1]).join('«CHIAVE»')
    if (!secret) { secret = pass; auth = { type: 'basic', user } }
  }
  m = t.match(/(?:\s-u|--user)\s+["']?([^:\s"']+):([^\s"']+)/)
  if (m) take(m[2], { type: 'basic', user: m[1] })
  for (const h of [...t.matchAll(/([A-Za-z][A-Za-z0-9-]*(?:api[-_]?key|apikey|token|secret|key))["']?\s*:\s*["']?([^\s"'\\,}]{6,})/gi)]) {
    if (/^authorization$/i.test(h[1])) continue
    take(h[2], { type: 'header', name: h[1] })
  }
  for (const q of [...t.matchAll(/[?&]((?:api[-_]?key|apikey|key|token|access_token|auth))=([^&\s"'#]{6,})/gi)]) take(q[2], { type: 'query', name: q[1] })
  // anything else that looks like a key (long, letters and digits): out, even when it is not clear where it goes
  for (const k of [...t.matchAll(/\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{32,}\b/g)]) take(k[0], null)
  return { text: t, secret, auth }
}

function PasteForm({ client, onDone }) {
  const [text, setText] = useState('')
  const [goal, setGoal] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const found = text ? extractKeys(text).secret : ''
  const go = async () => {
    setBusy(true); setError('')
    const k = extractKeys(text)
    try {
      const r = await callFunction('actions', { mode: 'api_draft', client_id: client.id, text: k.text, goal })
      if (!r.ok) {
        setError(r.code === 'no_model' ? 'Scegli prima il modello dell’assistente nelle Impostazioni.' : 'Non siamo riusciti a capire il testo. Incolla un esempio di chiamata completo, con l’indirizzo https://, oppure parti da un modello.')
        setBusy(false); return
      }
      const item = { ...r.item, url: normalizeUrl(r.item.url, { finish: true }) }
      // the way in found here wins over the model's guess: the model never saw the key
      if (k.auth && (!item.auth || item.auth.type === 'none' || k.auth.type === item.auth.type)) item.auth = { ...item.auth, ...k.auth }
      onDone(item, { _secret: k.secret, _notes: r.notes || '' })
    } catch (e) { setError(`Non riuscito: ${e.message}`) }
    setBusy(false)
  }
  return (
    <div className="api-paste">
      <div className="field"><label className="label" htmlFor="api-paste-text">Esempio di chiamata o documentazione</label>
        <textarea id="api-paste-text" className="textarea mono" style={{ minHeight: 120 }} maxLength={12000} value={text} onChange={(e) => setText(e.target.value)} spellCheck="false"
          placeholder={'curl https://tuonegozio.it/api/orders/1043?email=maria@esempio.it \\\n  -H "Authorization: Bearer …"'} />
        <div className="hint">{found ? 'C’è una chiave: la togliamo prima di leggere il testo. La trovi al passaggio Accesso, pronta per essere salvata cifrata.' : 'Se il testo contiene una chiave, la togliamo prima di leggerlo e la salviamo solo cifrata.'}</div></div>
      <div className="field"><label className="label" htmlFor="api-paste-goal">Cosa deve fare l’assistente</label>
        <input id="api-paste-goal" className="input" maxLength={600} value={goal} onChange={(e) => setGoal(e.target.value)} placeholder="Dire ai clienti a che punto è il loro ordine, chiedendo numero ed email" /></div>
      {error && <div className="small" role="alert" style={{ color: 'var(--danger)', marginBottom: 8 }}>{error}</div>}
      <button type="button" className="btn primary" disabled={busy || text.trim().length < 10} onClick={go}>{busy ? 'Compilo i passaggi…' : 'Compila i passaggi'}</button>
    </div>
  )
}

// ------------------------------------------------------------------ addresses

/** Pasted addresses: one https:// only; on leaving the field, spaces trimmed and https:// added to a bare name. */
export function normalizeUrl(v, { finish = false } = {}) {
  let u = String(v || '').replace(/^\s+/, '')
  u = u.replace(/^(?:https?:?\/*\s*)+(?=https?:\/\/)/i, '') // "https://https://x", "https:// https://x"
  u = u.replace(/^https:\/\/https?\/\/+/i, 'https://') // "https://https//x"
  if (finish) {
    u = u.trim()
    if (u && !/^[a-z]+:\/\//i.test(u) && /^[^\s/:]+\.[^\s/]+/.test(u)) u = `https://${u}`
  }
  return u
}
const PRIVATE_NAME = /(^|\.)(localhost|local|internal|intranet|lan|home|corp|localdomain)$/i
const privateIp = (h) => /^(10\.|127\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(h) || /^(::1$|f[cd][0-9a-f]{2}:|fe80:)/i.test(h)
/** What is wrong with an address, in plain words (null = looks fine). The server checks again when it calls. */
export function urlProblem(raw) {
  const u = String(raw || '').trim()
  if (!u || /^https?:\/\/?$/i.test(u)) return 'Incolla l’indirizzo del sistema, per esempio https://tuonegozio.it/api/orders/{{numero_ordine}}.'
  if (/\s/.test(u)) return 'Nell’indirizzo c’è uno spazio: copialo di nuovo, intero, dalla documentazione.'
  if (/^http:\/\//i.test(u)) return 'L’indirizzo inizia con http://: serve la versione sicura. Scrivi https:// al posto di http://.'
  if (!/^https:\/\//i.test(u)) return 'L’indirizzo deve iniziare con https://.'
  if ((u.match(/\{\{/g) || []).length !== (u.match(/\}\}/g) || []).length || /\{\{[^}]*\{|\}[^{]*\}\}/.test(u.replace(/\{\{\s*[a-zA-Z0-9_]+\s*\}\}/g, '')) || /\{\{(?![\sa-zA-Z0-9_]+\}\})/.test(u)) {
    return 'Le parti che cambiano vanno tra doppie graffe, con un nome senza spazi né accenti: {{numero_ordine}}.'
  }
  let host = ''
  try { host = new URL(u.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, 'x')).hostname.replace(/^\[|\]$/g, '') } catch { return 'L’indirizzo non è scritto bene: controlla di averlo copiato intero.' }
  if (!host) return 'Dopo https:// manca il nome del sito.'
  if (PRIVATE_NAME.test(host) || privateIp(host)) return `«${host}» è un indirizzo di una rete interna: l’assistente lavora da internet e non può raggiungerlo. Serve un indirizzo pubblico, protetto da una chiave.`
  if (!host.includes('.') && !host.includes(':')) return `Dopo https:// serve il nome completo del sito, con il dominio: per esempio tuonegozio.it, non «${host}».`
  return null
}

/** {{…}} shown as a blank the assistant fills in with what the customer writes. */
function BlankExample({ url, params }) {
  const own = /\{\{\s*[a-zA-Z0-9_]+\s*\}\}/.test(url) && !urlProblem(url)
  const shown = own ? url : 'https://tuonegozio.it/api/orders/{{numero_ordine}}'
  const key = (shown.match(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/) || [])[1] || 'numero_ordine'
  const p0 = own ? params.find((p) => p.key === key) : null
  const value = p0?.example || (key === 'numero_ordine' ? '1043' : 'ABC123')
  const parts = shown.split(/(\{\{\s*[a-zA-Z0-9_]+\s*\}\})/)
  const isSlot = (x) => /^\{\{/.test(x)
  return (
    <figure className="api-blank">
      <div className="api-blank-row"><span className="api-blank-k">Indirizzo</span>
        <code className="api-blank-url">{parts.map((x, i) => (isSlot(x) ? <span key={i} className="api-blank-slot">{x}</span> : x))}</code></div>
      <div className="api-blank-row"><span className="api-blank-k">Il cliente scrive</span><span className="api-blank-chat">«Il mio ordine è il <b>{value}</b>»</span></div>
      <div className="api-blank-row"><span className="api-blank-k">L’assistente chiama</span>
        <code className="api-blank-url">{parts.map((x, i) => (isSlot(x) ? <span key={i} className="api-blank-filled">{x.includes(key) ? value : '…'}</span> : x))}</code></div>
      <figcaption className="small secondary">Tra doppie graffe c’è un posto vuoto: l’assistente lo riempie con il dato scritto dal cliente. Il nome tra le graffe è quello di un dato del passaggio «Dati da chiedere».</figcaption>
    </figure>
  )
}

// ------------------------------------------------------------------ the guided form: one thing at a time
//  1. Cosa deve fare     name, when, what it does
//  2. Collega            the address and "Collega": the blanks become questions for the customer, the system is called at
//                        once (a write action shows what would be sent and asks first, or skips), the key field appears
//                        only when the system asks for one
//  3. Cosa può vedere il cliente   ticks + the example answer, one button "Salva e attiva"
// Method, technical names and types are in "Avanzate", filled in by the app. Saved actions open here in the same form.

const AUTH = [
  ['none', 'Nessuna chiave'],
  ['bearer', 'Token (il caso più comune)'],
  ['header', 'Chiave con un nome, per esempio X-Api-Key'],
  ['basic', 'Nome utente e password'],
  ['query', 'Chiave dentro l’indirizzo (?api_key=…)'],
]
const TYPES = [['text', 'Testo'], ['email', 'Email'], ['phone', 'Telefono'], ['number', 'Numero'], ['date', 'Data']]
const guessType = (label) => (/e-?mail/i.test(label) ? 'email' : /telefono|cellulare|phone/i.test(label) ? 'phone' : /\bdata\b|\bgiorno\b/i.test(label) ? 'date' : 'text')
const blanksOf = (url) => [...new Set([...String(url).matchAll(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g)].map((m) => m[1]))]
const urlParams = (url) => { try { return [...new URL(String(url).replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, 'x')).searchParams.keys()] } catch { return [] } }

/** Every blank of the address has its question; questions added for a blank that is gone (and never filled in) go. */
function syncParams(d, url) {
  const blanks = blanksOf(url)
  const have = new Set(d.params.map((p) => p.key))
  const kept = d.params.filter((p) => blanks.includes(p.key) || p.label.trim() || p.example || !p._fromBlank)
  const added = blanks.filter((k) => !have.has(k)).map((k) => ({ key: k, label: labelOfKey(k), type: guessType(k), required: true, example: '', _fromBlank: true }))
  // the empty question of a new action ("dato") gives way to the first blank
  const rest = added.length ? kept.filter((p) => !(p.key === 'dato' && !p.label.trim() && !p.example)) : kept
  return [...rest, ...added]
}
const KEY_LABEL = [
  [/ordin|order/i, 'Numero dell’ordine'], [/prodott|product|sku|articol/i, 'Codice del prodotto'], [/ticket|richiest/i, 'Numero della richiesta'],
  [/prenot|booking|reserv/i, 'Numero della prenotazione'], [/e-?mail/i, 'Email'], [/tele|phone|cell/i, 'Telefono'], [/client|customer|user|utent/i, 'Codice cliente'],
]
const labelOfKey = (k) => KEY_LABEL.find(([re]) => re.test(k))?.[1] || ''

/**
 * An address pasted with a real value inside (…/orders/1043, ?email=maria@…): the part that probably changes for every
 * customer, to turn into a question. Null when there is none, or the address already has blanks.
 */
function variablePart(url, dismissed) {
  if (blanksOf(url).length || urlProblem(url)) return null
  let u
  try { u = new URL(url) } catch { return null }
  const segs = u.pathname.split('/').filter(Boolean)
  for (let i = segs.length - 1; i >= 0; i--) {
    const s = decodeURIComponent(segs[i]).replace(/\.(json|xml)$/i, '')
    if (dismissed.includes(s) || /^v\d+(\.\d+)?$/i.test(s) || s.length > 60) continue
    if (/^\d{2,}$/.test(s) || /^(?=.*\d)[A-Za-z0-9_-]{3,}$/.test(s) || /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(s)) {
      const prev = segs[i - 1] || ''
      const label = labelOfKey(prev) || 'Codice'
      return { kind: 'path', index: i, value: s, key: slug(label === 'Codice' ? 'codice' : label.replace(/^(numero|codice) (dell’|del |della )?/i, '$1_')), label }
    }
  }
  for (const [name, value] of u.searchParams) {
    if (!value || dismissed.includes(value) || /key|token|secret|auth|sign/i.test(name)) continue
    return { kind: 'query', name, value, key: name.replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 40), label: labelOfKey(name) || name.charAt(0).toUpperCase() + name.slice(1) }
  }
  return null
}
function acceptVariable(d, v) {
  const u = new URL(d.url)
  let url
  if (v.kind === 'path') {
    const segs = u.pathname.split('/')
    let n = -1
    const ext = (decodeURIComponent(u.pathname.split('/').filter(Boolean)[v.index]).match(/\.(json|xml)$/i) || [''])[0]
    url = `${u.origin}${segs.map((s) => (s && ++n === v.index ? `{{${v.key}}}${ext}` : s)).join('/')}${u.search}`
  } else {
    u.searchParams.delete(v.name)
    url = u.toString()
  }
  const params = d.params.filter((p) => !(p.key === 'dato' && !p.label.trim() && !p.example) && p.key !== v.key)
  return { url, params: [...params, { key: v.key, label: v.label, type: guessType(`${v.label} ${v.name || ''}`), required: true, example: v.value }] }
}

function Wizard({ client, draft, saved, secretSaved, secretsOn, onCancel, onSave, busy }) {
  const [d, setD] = useState(() => ({ ...draft, params: syncParams(draft, draft.url) }))
  const [stage, setStage] = useState(saved ? 1 : 0)
  const [secret, setSecret] = useState(draft._secret || '')
  const [connecting, setConnecting] = useState(false)
  const [sendPreview, setSendPreview] = useState(false) // a write action: what would be sent, before sending it
  const [skipped, setSkipped] = useState(false)
  const [askKey, setAskKey] = useState(draft.auth?.type && draft.auth.type !== 'none')
  const [dismissed, setDismissed] = useState([])
  const [msg, setMsg] = useState('')
  // a change to the call (address, method, access, data) means the last test no longer counts
  const set = (patch) => setD((x) => ({ ...x, ...patch, ...(['method', 'mode', 'auth', 'params'].some((k) => k in patch) ? { _test: null } : {}) }))
  const setParam = (i, patch) => set({ params: d.params.map((p, j) => (j === i ? { ...p, ...patch } : p)) })
  // a new address means a new connection: the last test no longer counts
  const setUrl = (url) => setD((x) => (x.url === url ? x : { ...x, url, params: syncParams(x, url), _test: null }))
  const res = d._test || null

  // a saved read action opens already connected: it is called again with its example values
  const autoRan = useRef(false)
  useEffect(() => {
    if (autoRan.current || !saved) return
    autoRan.current = true
    if (d.mode === 'write') setStage(2)
    else if (d.params.every((p) => p.required === false || p.example)) connect()
  }, [])

  const whatOk = d.name.trim() && d.when.trim().length >= 12
  const badUrl = urlProblem(d.url)
  const variable = !badUrl ? variablePart(d.url, dismissed) : null
  const missing = () => {
    if (badUrl) return badUrl
    const q = d.params.find((p) => !p.label.trim())
    if (q) return `Scrivi cosa deve chiedere l’assistente al cliente per «${q.key}».`
    const e = d.params.find((p) => p.required !== false && !String(p.example || '').trim())
    if (e) return `Scrivi un valore vero di esempio per «${e.label}»: serve per collegarsi.`
    if (new Set(d.params.map((p) => p.key)).size !== d.params.length) return 'Due dati hanno lo stesso nome tecnico: cambiane uno in «Avanzate».'
    if (askKey && d.auth?.type === 'header' && !/^[A-Za-z0-9-]{1,60}$/.test(d.auth.name || '')) return 'Scrivi il nome della chiave come lo scrive la documentazione (es. X-Api-Key).'
    if (askKey && d.auth?.type === 'query' && !/^[A-Za-z0-9_.-]{1,60}$/.test(d.auth.name || '')) return 'Scrivi il nome del parametro della chiave (es. api_key).'
    if (askKey && d.auth?.type !== 'none' && !secret && !secretSaved) return 'Incolla la chiave d’accesso.'
    return ''
  }

  async function connect(confirmWrite = false) {
    const m = missing()
    setMsg(m)
    if (m) return
    if (d.mode === 'write' && !confirmWrite) { setSendPreview(true); return }
    setConnecting(true); setSendPreview(false); setSkipped(false)
    const sample = Object.fromEntries(d.params.map((p) => [p.key, p.example || '']))
    const { _test, _secret, _notes, ...item } = d
    const auth = askKey ? d.auth : { type: 'none' }
    let r
    try {
      r = await callFunction('actions', { mode: 'api_test', client_id: client.id, item: { ...item, auth, params: d.params.map(({ _keyEdited, _typeEdited, _fromBlank, ...p }) => p) }, sample, secret: secret || undefined, confirm_write: confirmWrite })
      r = judge(r, d.mode)
    } catch (e) { r = { ok: false, code: 'network', error: e.message } }
    setConnecting(false)
    let fields = d.fields || []
    if (r.ok && !fields.length && r.paths?.length) fields = suggest(r.paths, valuesOf(r)).map((x) => ({ path: x.path, label: labelFor(x.path, x.sample) }))
    setD((x) => ({ ...x, auth, _test: r, fields }))
    if (r.ok) { setMsg(''); setStage(2); return }
    // the system wants a key: the field appears here, with where to find it
    if (/^http_(401|403)$/.test(String(r.code))) {
      if (!askKey || !d.auth?.type || d.auth.type === 'none') { setAskKey(true); setD((x) => ({ ...x, auth: { type: 'bearer' } })) }
      setMsg(secret || secretSaved ? 'Il sistema non accetta questa chiave: controlla di averla copiata intera e che il tipo di accesso sia giusto (in «Avanzate»).' : 'Il sistema chiede una chiave d’accesso: incollala qui sotto e premi di nuovo «Collega».')
      return
    }
    setMsg(connectError(r))
  }

  const sampleUrl = (() => {
    const vals = Object.fromEntries(d.params.map((p) => [p.key, p.example || '']))
    const used = new Set(blanksOf(d.url))
    let u = d.url.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, k) => encodeURIComponent(vals[k] || ''))
    const rest = d.params.filter((p) => !used.has(p.key) && p.example)
    if (['GET', 'DELETE'].includes(d.method) && rest.length) u += (u.includes('?') ? '&' : '?') + rest.map((p) => `${p.key}=${encodeURIComponent(p.example)}`).join('&')
    return { url: u, body: ['GET', 'DELETE'].includes(d.method) ? null : JSON.stringify(Object.fromEntries(rest.map((p) => [p.key, p.example])), null, 2) }
  })()

  const canSave = d.mode === 'write' ? true : !!res?.ok && (d.fields || []).length > 0
  const saveWhy = d.mode === 'read' && !canSave ? (!res?.ok ? 'Prima serve un collegamento riuscito.' : 'Spunta almeno un’informazione: senza spunte l’assistente non può rispondere ai clienti.') : ''

  return (
    <div id="api-editor" className="api-wizard">
      <div className="api-wizard-head">
        <h3 className="act-h" style={{ margin: 0 }}>{saved ? `Modifica: ${saved.name}` : 'Nuova azione'}</h3>
        <button type="button" className="btn sm ghost" onClick={onCancel}>Annulla</button>
      </div>
      {draft._notes !== undefined && (
        <div className="callout small" style={{ marginBottom: 12 }}>
          <b>Abbiamo compilato tutto da quello che hai incollato.</b> Controlla e premi «Continua».{draft._notes ? ` ${draft._notes}` : ''}
          {draft._secret ? ' La chiave che avevi incollato è pronta: la salviamo cifrata.' : ''}
        </div>
      )}

      <ol className="api-flow">
        {/* 1. what it must do */}
        <li className={`api-flow-step${stage === 0 ? ' on' : ' done'}`}>
          <div className="api-flow-head"><span className="api-flow-n">1</span><h4>Cosa deve fare</h4>
            {stage > 0 && <button type="button" className="link-btn" onClick={() => setStage(0)}>Modifica</button>}</div>
          {stage > 0 ? <p className="small secondary api-flow-sum"><b>{d.name}</b> · {d.when}</p> : (
            <div className="api-flow-body">
              <div className="field"><label className="label" htmlFor="api-name">Nome</label>
                <input id="api-name" className="input" maxLength={80} value={d.name} onChange={(e) => set({ name: e.target.value })} placeholder="Stato di un ordine" />
                <div className="hint">Lo vedi solo tu, nell’elenco e nel registro.</div></div>
              <div className="field"><label className="label" htmlFor="api-when">Quando usarla</label>
                <textarea id="api-when" className="textarea" style={{ minHeight: 70 }} maxLength={500} value={d.when} onChange={(e) => set({ when: e.target.value })} placeholder="Quando un cliente chiede dov’è il suo ordine, a che punto è o quando arriva." />
                <div className="hint">Con parole tue, come lo spiegheresti a un collaboratore. L’assistente la usa solo in questi casi.</div></div>
              <div className="api-modes" role="radiogroup" aria-label="Cosa fa">
                {[['read', 'Legge e risponde', 'Cerca un’informazione (stato di un ordine, disponibilità) e la dice al cliente.'], ['write', 'Crea o modifica qualcosa', 'Apre un ticket, registra una richiesta. Il cliente vede sempre il riepilogo e conferma prima.']].map(([k, t, h]) => (
                  <label key={k} className={`api-mode${d.mode === k ? ' on' : ''}`}>
                    <input type="radio" name="api-mode" checked={d.mode === k} onChange={() => set({ mode: k, method: k === 'write' && d.method === 'GET' ? 'POST' : k === 'read' && d.method !== 'GET' ? 'GET' : d.method, _test: null })} />
                    <span><b>{t}</b><span className="small secondary">{h}</span></span>
                  </label>
                ))}
              </div>
              {!whatOk && (d.name || d.when) && <div className="small" style={{ color: 'var(--danger)', marginTop: 8 }}>{!d.name.trim() ? 'Dai un nome all’azione.' : 'Spiega quando usarla, con una frase.'}</div>}
              <button type="button" className="btn primary" style={{ marginTop: 12 }} disabled={!whatOk} onClick={() => setStage(Math.max(1, res?.ok ? 2 : 1))}>Continua</button>
            </div>
          )}
        </li>

        {/* 2. connect */}
        {stage >= 1 && (
          <li className={`api-flow-step${stage === 1 ? ' on' : ' done'}`}>
            <div className="api-flow-head"><span className="api-flow-n">2</span><h4>Collega</h4>
              {stage > 1 && <button type="button" className="link-btn" onClick={() => setStage(1)}>Modifica</button>}</div>
            {stage > 1 ? <p className="small secondary api-flow-sum">{res?.ok ? <span className="badge green">Collegato</span> : <span className="badge muted">{skipped ? 'Prova saltata' : 'Senza prova'}</span>} <span className="mono">{d.url}</span></p> : (
              <div className="api-flow-body">
                <div className="field"><label className="label" htmlFor="api-url">Indirizzo del sistema</label>
                  <input id="api-url" className="input mono" autoComplete="off" spellCheck="false" value={d.url}
                    onChange={(e) => setUrl(normalizeUrl(e.target.value))} onBlur={() => setUrl(normalizeUrl(d.url, { finish: true }))}
                    onPaste={(e) => {
                      // a whole address pasted over the "https://" already in the field
                      const pasted = e.clipboardData.getData('text')
                      if (/^\s*https?:\/\//i.test(pasted) && (!d.url.trim() || /^https?:\/\/$/i.test(d.url.trim()))) { e.preventDefault(); setUrl(normalizeUrl(pasted, { finish: true })) }
                    }}
                    aria-describedby="api-url-hint" placeholder="https://tuonegozio.it/api/orders/{{numero_ordine}}" />
                  <div className="hint" id="api-url-hint">Lo trovi nella documentazione del sistema, spesso con il nome «endpoint». Le parti che cambiano per ogni cliente vanno tra doppie graffe, per esempio {'{{numero_ordine}}'}.</div>
                  {badUrl && d.url.trim().length > 8 && <div className="small" role="alert" style={{ color: 'var(--danger)', marginTop: 4 }}>{badUrl}</div>}
                </div>

                {variable && (
                  <div className="callout small api-variable">
                    Nell’indirizzo c’è <b className="mono">{variable.value}</b>: sembra un dato che cambia per ogni cliente. Lo facciamo chiedere dall’assistente?
                    <div className="row wrap" style={{ gap: 6, marginTop: 6 }}>
                      <button type="button" className="btn sm primary" onClick={() => setD((x) => { const a = acceptVariable(x, variable); return { ...x, ...a, _test: null } })}>Sì, chiedilo al cliente</button>
                      <button type="button" className="btn sm" onClick={() => setDismissed([...dismissed, variable.value])}>No, resta sempre così</button>
                    </div>
                  </div>
                )}

                {d.params.length > 0 && (
                  <div className="api-asks">
                    {blanksOf(d.url).length > 0 && <BlankExample url={d.url} params={d.params} />}
                    {d.params.map((p, i) => (
                      <fieldset key={i} className="api-ask">
                        <legend className="sr-only">Dato {p.key}</legend>
                        <div className="field"><label className="label" htmlFor={`api-pl-${i}`}>Cosa deve chiedere l’assistente al cliente?</label>
                          <input id={`api-pl-${i}`} className="input" value={p.label} placeholder="Il numero dell’ordine"
                            onChange={(e) => setParam(i, { label: e.target.value, ...(p._typeEdited ? {} : { type: guessType(e.target.value) }), ...(blanksOf(d.url).includes(p.key) || p._keyEdited ? {} : { key: slug(e.target.value) }) })} /></div>
                        <div className="field"><label className="label" htmlFor={`api-pe-${i}`}>Scrivi un valore vero di esempio</label>
                          <input id={`api-pe-${i}`} className="input" value={p.example || ''} onChange={(e) => setParam(i, { example: e.target.value })} placeholder={p.type === 'email' ? 'maria@esempio.it' : p.type === 'phone' ? '333 1234567' : p.type === 'date' ? '2027-03-15' : '1043'} /></div>
                        {!blanksOf(d.url).includes(p.key) && <button type="button" className="btn sm ghost danger api-ask-x" onClick={() => set({ params: d.params.filter((_, j) => j !== i) })} aria-label={`Togli ${p.label || p.key}`}>Togli</button>}
                      </fieldset>
                    ))}
                  </div>
                )}
                <button type="button" className="link-btn small" onClick={() => set({ params: [...d.params, { key: `dato_${d.params.length + 1}`, label: '', type: 'text', required: true, example: '' }] })}>+ Chiedi un altro dato al cliente</button>
                {d.mode === 'read' && d.params.length === 1 && /ordin|order|prenot|booking|client|customer/i.test(`${d.url} ${d.params[0].label}`) && (
                  <p className="small secondary api-privacy">Fai chiedere due dati insieme, per esempio numero d’ordine <i>ed</i> email, e fai controllare al tuo sistema che corrispondano: è più difficile leggere l’ordine di un altro. Non è una verifica dell’identità: i dati personali vanno comunque lasciati senza spunta.</p>
                )}

                {askKey && (
                  <div className="api-key">
                    <div className="field"><label className="label" htmlFor="api-secret">{d.auth?.type === 'basic' ? 'Password' : 'Chiave d’accesso'}</label>
                      <input id="api-secret" className="input mono" type="password" autoComplete="new-password" spellCheck="false" value={secret} onChange={(e) => { setSecret(e.target.value); setD((x) => ({ ...x, _test: null })) }} placeholder={secretSaved ? `Salvata (${secretSaved.hint}): lascia vuoto per non cambiarla` : 'Incolla qui la chiave'} />
                      <div className="hint">La trovi nel pannello del tuo sistema, di solito in <b>Impostazioni › API</b>, <b>Sviluppatori</b> o <b>Integrazioni</b>, con il nome «API key», «token» o «chiave API». Se il sistema l’ha fatto qualcun altro, chiedila a lui. La salviamo cifrata: dopo non la vede più nessuno, nemmeno l’assistente.{!secretsOn && ' Attenzione: le chiavi cifrate non sono ancora attive sulla piattaforma.'}</div></div>
                    {d.auth?.type === 'basic' && (
                      <div className="field"><label className="label" htmlFor="api-auth-user">Nome utente</label>
                        <input id="api-auth-user" className="input mono" autoComplete="off" value={d.auth.user || ''} onChange={(e) => set({ auth: { ...d.auth, user: e.target.value } })} /></div>
                    )}
                    {(d.auth?.type === 'header' || d.auth?.type === 'query') && (
                      <div className="field"><label className="label" htmlFor="api-auth-name">{d.auth.type === 'header' ? 'Nome della chiave, come lo scrive la documentazione' : 'Nome del parametro'}</label>
                        <input id="api-auth-name" className="input mono" value={d.auth.name || ''} onChange={(e) => set({ auth: { ...d.auth, name: e.target.value.trim() } })} placeholder={d.auth.type === 'header' ? 'X-Api-Key' : 'api_key'} /></div>
                    )}
                  </div>
                )}

                <Advanced d={d} set={set} setParam={setParam} askKey={askKey} setAskKey={setAskKey} />

                {sendPreview ? (
                  <div className="callout small api-send">
                    <b>Questa azione crea o modifica qualcosa nel tuo sistema.</b> Per collegarla mandiamo una richiesta vera con i valori di esempio: potrebbe creare davvero, per esempio, un ticket. Verrebbe inviato:
                    <pre className="json-pre" style={{ margin: '6px 0' }}>{`${d.method} ${sampleUrl.url}${sampleUrl.body ? `\n\n${sampleUrl.body}` : ''}`}</pre>
                    <div className="row wrap" style={{ gap: 6 }}>
                      <button type="button" className="btn sm primary" disabled={connecting} onClick={() => connect(true)}>{connecting ? 'Invio…' : 'Invia la richiesta di prova'}</button>
                      <button type="button" className="btn sm" onClick={() => { setSendPreview(false); setSkipped(true); setMsg(''); setStage(2) }}>Salta la prova</button>
                    </div>
                  </div>
                ) : (
                  <button type="button" className="btn primary" style={{ marginTop: 12 }} disabled={connecting} onClick={() => connect()}>{connecting ? 'Mi collego…' : 'Collega'}</button>
                )}
                {msg && <div className="small api-connect-msg" role="alert">{msg}</div>}
                {res && !res.ok && res.error && <details className="ig-detail small"><summary>Dettaglio tecnico</summary><span className="mono">{res.request ? `${res.request.method} ${res.request.url} → ` : ''}{res.error}</span></details>}
              </div>
            )}
          </li>
        )}

        {/* 3. what the customer can see */}
        {stage >= 2 && (
          <li className="api-flow-step on">
            <div className="api-flow-head"><span className="api-flow-n">3</span><h4>{d.mode === 'write' && !res?.paths?.length ? 'Cosa legge il cliente' : 'Cosa può vedere il cliente?'}</h4></div>
            <div className="api-flow-body">
              <SeeStep client={client} d={d} set={set} skipped={skipped} saved={saved} />
              {saveWhy && <div className="small api-connect-msg">{saveWhy}</div>}
              <button type="button" className="btn primary" style={{ marginTop: 14 }} disabled={busy || !canSave} onClick={() => onSave({ ...d, auth: askKey ? d.auth : { type: 'none' }, enabled: true }, askKey ? secret : '')}>{busy ? 'Salvo…' : 'Salva e attiva'}</button>
            </div>
          </li>
        )}
      </ol>
    </div>
  )
}

/** Method, technical names, types and the way in: filled in by the app, changed only if the documentation says so. */
function Advanced({ d, set, setParam, askKey, setAskKey }) {
  return (
    <details className="api-advanced">
      <summary>Avanzate</summary>
      <div className="grid2">
        <div className="field"><label className="label" htmlFor="api-method">Metodo</label>
          <select id="api-method" className="select" value={d.method} onChange={(e) => set({ method: e.target.value, _test: null })}>
            {['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((m) => <option key={m}>{m}</option>)}
          </select>
          <div className="hint">Scelto da «Cosa fa»: GET per leggere, POST per creare.</div></div>
        <div className="field"><label className="label" htmlFor="api-auth">Accesso</label>
          <select id="api-auth" className="select" value={askKey ? d.auth?.type || 'bearer' : 'none'} onChange={(e) => { setAskKey(e.target.value !== 'none'); set({ auth: { ...d.auth, type: e.target.value } }) }}>
            {AUTH.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          <div className="hint">Di solito lo capiamo noi quando ci colleghiamo.</div></div>
      </div>
      {d.params.map((p, i) => (
        <div key={i} className="grid2 api-adv-param">
          <div className="field"><label className="label" htmlFor={`api-pk-${i}`}>Nome tecnico di «{p.label || p.key}»</label>
            <input id={`api-pk-${i}`} className="input mono" value={p.key} disabled={blanksOf(d.url).includes(p.key)} onChange={(e) => setParam(i, { key: e.target.value.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 40), _keyEdited: true })} />
            <div className="hint">{blanksOf(d.url).includes(p.key) ? 'È il nome tra le graffe nell’indirizzo.' : ['GET', 'DELETE'].includes(d.method) ? 'Parte in fondo all’indirizzo, come ?nome=valore.' : 'Parte nel corpo della richiesta, in JSON.'}</div></div>
          <div className="field"><label className="label" htmlFor={`api-pt-${i}`}>Tipo</label>
            <select id={`api-pt-${i}`} className="select" value={p.type || 'text'} onChange={(e) => setParam(i, { type: e.target.value, _typeEdited: true })}>{TYPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
            <label className="small" style={{ display: 'flex', gap: 6, marginTop: 6 }}><input type="checkbox" className="checkbox" checked={p.required !== false} onChange={() => setParam(i, { required: p.required === false })} /> Da chiedere sempre</label></div>
        </div>
      ))}
    </details>
  )
}

/** A failed connection in one plain sentence: what to correct. */
function connectError(r) {
  const c = String(r.code || '')
  if (c === 'sample') return `Scrivi un valore vero di esempio${r.missing?.length ? ` per: ${r.missing.join(', ')}` : ''}${r.invalid?.length ? ` (da ricontrollare: ${r.invalid.join(', ')})` : ''}.`
  if (c === 'web_page') return 'L’indirizzo ha risposto con una pagina web, non con dati: spesso è la pagina di accesso o del sito. Cerca nella documentazione l’indirizzo dell’API.'
  if (c === 'not_json') return 'Il sistema ha risposto, ma non in JSON: l’assistente non può leggere la risposta. Cerca nella documentazione un indirizzo che risponda in JSON.'
  if (c === 'empty') return 'Il sistema ha risposto senza informazioni: prova con un altro valore di esempio che sai esistere.'
  if (c === 'answer_error') return 'Il sistema ha risposto segnalando un errore: lo leggi in «Dettaglio tecnico».'
  if (c === 'http_404') return 'Con questo valore di esempio il sistema non ha trovato niente: controlla l’indirizzo nella documentazione o prova con un altro valore che sai esistere.'
  if (c === 'http_400' || c === 'http_422') return 'Il sistema non ha accettato i valori di esempio: controlla che siano scritti come li vuole (in «Avanzate» trovi i nomi tecnici).'
  if (c === 'http_405') return 'Il sistema non accetta questo metodo: cambialo in «Avanzate» come dice la documentazione.'
  return `${apiError(r).replace(/^./, (x) => x.toUpperCase())}.`
}

function SeeStep({ client, d, set, skipped, saved }) {
  const res = d._test || null
  const chosen = new Map((d.fields || []).map((f) => [f.path, f.label]))
  const values = valuesOf(res)
  const toggleField = (path) => {
    const fields = d.fields || []
    if (chosen.has(path)) set({ fields: fields.filter((f) => f.path !== path) })
    else set({ fields: [...fields, { path, label: labelFor(path, values[path]) }] })
  }
  const relabel = (path, label) => set({ fields: (d.fields || []).map((f) => (f.path === path ? { ...f, label: label.slice(0, 60) } : f)) })
  const successBox = d.mode === 'write' && (
    <div className="field" style={{ marginTop: 12 }}><label className="label" htmlFor="api-ok">Messaggio per il cliente dopo la conferma (facoltativo)</label>
      <textarea id="api-ok" className="textarea" style={{ minHeight: 60 }} maxLength={400} value={d.success_text || ''} onChange={(e) => set({ success_text: e.target.value })} placeholder="Fatto! Ho aperto la tua richiesta: l’assistenza ti scrive entro un giorno lavorativo." />
      <div className="hint">Prima di inviare, il cliente vede sempre il riepilogo e preme Conferma.{(d.fields || []).length ? ` Tra doppie graffe puoi usare: ${d.fields.map((f) => `{{${f.label}}}`).join(', ')}.` : ''}</div></div>
  )

  if (!res?.ok) {
    return (
      <>
        {skipped ? <p className="small" style={{ marginTop: 0 }}>Prova saltata: la prima richiesta vera partirà da una chat, dopo la conferma del cliente. Il risultato lo trovi nel registro.</p>
          : saved && (saved.fields || []).length ? <p className="small" style={{ marginTop: 0 }}>Può dire: {saved.fields.map((f) => f.label).join(', ')}. Per cambiarlo, premi «Modifica» su Collega e poi «Collega».</p> : null}
        {successBox}
      </>
    )
  }
  if (!res.paths?.length) {
    return (
      <>
        <p className="small" style={{ marginTop: 0 }}>Il sistema ha risposto, ma senza informazioni in JSON. Per un’azione che crea qualcosa va bene: il cliente legge il messaggio qui sotto.</p>
        {successBox}
      </>
    )
  }
  const personal = (d.fields || []).filter((f) => isPersonal(f.path, values[f.path]))
  const reserved = res.paths.length - [...chosen.keys()].filter((p) => res.paths.some((x) => x.path === p)).length
  return (
    <>
      <p className="small" style={{ marginTop: 0 }}>Il sistema ha risposto. Spunta quello che l’assistente può dire ai clienti: il resto resta riservato e l’assistente non lo vede. Senza spunte non può rispondere.</p>
      <div className="api-see">
        <div>
          <ul className="api-fields">
            {res.paths.map((x) => {
              const on = chosen.has(x.path)
              const id = `api-f-${x.path.replace(/[^a-zA-Z0-9]/g, '_')}`
              return (
                <li key={x.path} className={on ? 'on' : ''}>
                  <input id={id} type="checkbox" className="checkbox" checked={on} onChange={() => toggleField(x.path)} />
                  <span className="api-field-name">
                    {on ? <input className="input sm" aria-label={`Nome per i clienti di ${x.path}`} value={chosen.get(x.path)} onChange={(e) => relabel(x.path, e.target.value)} />
                      : <label htmlFor={id}>{labelFor(x.path, values[x.path])}</label>}
                    <span className="mono api-field-path">{x.path}</span>
                  </span>
                  <span className="api-field-value">{values[x.path] || x.sample || '—'}</span>
                </li>
              )
            })}
          </ul>
          <div role="status">
            {personal.length > 0 && (
              <div className="callout warn small api-personal">
                <b>{personal.length === 1 ? `«${personal[0].label || personal[0].path}» sembra un dato personale.` : `Sembrano dati personali: ${personal.map((f) => `«${f.label || f.path}»`).join(', ')}.`}</b> L’assistente non verifica chi scrive: potrebbe leggerlo un’altra persona. Meglio togliere la spunta.
              </div>
            )}
          </div>
          <p className="small secondary" style={{ margin: '6px 0 0' }}>{reserved > 0 ? `Resta riservato: ${reserved === 1 ? 'un’informazione' : `${reserved} informazioni`}.` : 'Hai spuntato tutto.'}</p>
          {res.body && <details className="wh-more"><summary>Risposta completa ricevuta</summary><pre className="json-pre">{res.body}</pre></details>}
        </div>
        <Preview client={client} d={d} values={values} />
      </div>
      {successBox}
    </>
  )
}

// ------------------------------------------------------------------ reading the answer

/** Value at a path of the answer ("order.status", "items[].name"), as the server reads it (_shared/actions/api.ts). */
function getPath(obj, path) {
  const parts = String(path || '').split('.').filter(Boolean)
  let cur = [obj]
  for (const raw of parts) {
    const m = raw.match(/^([^[\]]*)((?:\[\d*\])*)$/)
    if (!m) return undefined
    const next = []
    for (const c of cur) {
      let vs = [m[1] ? c?.[m[1]] : c]
      for (const i of [...m[2].matchAll(/\[(\d*)\]/g)].map((x) => x[1])) vs = vs.flatMap((x) => (Array.isArray(x) ? (i === '' ? x : [x[Number(i)]]) : []))
      next.push(...vs)
    }
    cur = next.filter((x) => x !== undefined)
    if (!cur.length) return undefined
  }
  return path.includes('[]') ? cur : cur[0]
}
const show = (v) => {
  if (v === null || v === undefined) return ''
  if (Array.isArray(v)) return v.slice(0, 10).map(show).filter(Boolean).join(', ')
  if (typeof v === 'object') return JSON.stringify(v).slice(0, 300)
  return String(v).trim().slice(0, 300)
}
/** Every value of an answer as the assistant would read it, by path. */
function valuesOf(r) {
  if (!r?.paths?.length) return {}
  let json = null
  try { json = JSON.parse(r.body) } catch { return Object.fromEntries(r.paths.map((x) => [x.path, x.sample])) }
  return Object.fromEntries(r.paths.map((x) => [x.path, show(getPath(json, x.path))]))
}

// what usually helps a customer, and what is never offered ticked (personal, internal or secret)
const USEFUL = /(status|stato|state|stage|fase|tracking|track|carrier|corriere|courier|shipp|spedi|deliver|consegn|eta$|arriv|availab|disponib|in_stock|stock|quantit|qty|price|prezzo|total|totale|amount|importo|size|taglia|color|colore|date|data|title|titolo|product|prodotto|description|descrizione|number|numero|ticket)/i
const PRIVATE = /(e-?mail|phone|tel|mobile|cell|address|indirizz|street|civico|zip|postal|city|citta|città|province|country|first_?name|last_?name|surname|cognome|nome|full_?name|customer|cliente|user|utente|birth|nascita|iban|card|carta|cvv|fiscal|tax|vat|piva|partita|token|secret|password|passw|key|auth|session|cookie|internal|interno|notes?$|cost|costo|margin|supplier|fornitore|created_by|updated_by|hash|signature|uuid|(^|[._])id$|_id$)/i
const looksPersonal = (v) => /@[^\s]+\./.test(String(v)) || /^\+?[\d\s-]{9,}$/.test(String(v).trim())
// ticked by the owner: words of the path (customer.firstName → customer, first, name) or values that are about a person
const PERSONAL_WORD = /^(e?mail|phone|telephone|telefono|tel|mobile|cell|cellulare|address(es)?|indirizz[oi]|street|civico|zip|postal|postcode|cap|birth|birthday|birthdate|nascita|dob|surname|lastname|firstname|fullname|cognome|nominativo|customer|client|cliente|user|username|utente|patient|paziente|iban|card|carta|cvv|fiscal|fiscale|ssn|passport|password|subscriptions?|abbonament[oi]|invoices?|fattur[ae]|billing)$/
const PERSONAL_VALUE = /@[^\s]+\.|^\+\d[\d\s().-]{7,}$|^[A-Z]{6}\d{2}[A-Z]\d{2}[A-Z]\d{3}[A-Z]$|^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/i
export function isPersonal(path, value) {
  const words = String(path).replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-zà-ù0-9]+/).filter(Boolean)
  const pair = / (first|last|full|family|middle) name /.test(` ${words.join(' ')} `) || / codice fiscale | vat number | partita iva /.test(` ${words.join(' ')} `)
  return pair || words.some((w) => PERSONAL_WORD.test(w)) || PERSONAL_VALUE.test(String(value ?? '').trim())
}
/** The parts offered ticked after the first test: useful, never personal or reserved, at most six. */
function suggest(paths, values) {
  return paths.filter((x) => {
    const p = String(x.path).replace(/\[\]/g, '')
    const v = values[x.path] ?? x.sample
    return USEFUL.test(p.split('.').pop()) && !PRIVATE.test(p) && v && v !== '(vuoto)' && !looksPersonal(v)
  }).slice(0, 6)
}

/** The example answer under the ticks: at once from the ticked values, then in the assistant's own words. */
function Preview({ client, d, values }) {
  const fields = Object.fromEntries((d.fields || []).map((f) => [f.label || f.path, values[f.path] || '']).filter(([, v]) => v))
  const key = JSON.stringify(fields)
  const [says, setSays] = useState({ key: null, text: '' })
  const [loading, setLoading] = useState(false)
  const seq = useRef(0)
  useEffect(() => {
    const n = ++seq.current
    setLoading(true)
    const t = setTimeout(() => {
      callFunction('actions', { mode: 'api_says', client_id: client.id, item: { name: d.name, when: d.when, mode: d.mode }, fields, question: d._test?._question || undefined })
        .then((r) => { if (n === seq.current) setSays({ key, text: r.says || '' }) })
        .catch(() => {})
        .finally(() => { if (n === seq.current) setLoading(false) })
    }, 600)
    return () => clearTimeout(t)
  }, [key])
  const none = !Object.keys(fields).length
  const quick = none
    ? 'Mi dispiace, in questo momento non riesco a recuperare questa informazione. Se vuoi, lasciami nome e recapito e ti ricontattiamo.'
    : `Ecco cosa ho trovato: ${Object.entries(fields).map(([k, v]) => `${k.toLowerCase()} ${v}`).join(', ')}.`
  const text = says.key === key && says.text ? says.text : quick
  return (
    <div className={`api-says${none ? ' none' : ''}`} aria-live="polite">
      <span className="small secondary">{none ? 'Senza spunte l’assistente risponderebbe così' : 'Cosa risponderebbe l’assistente'}{loading ? ' · aggiorno…' : ''}</span>
      <p>{text}</p>
    </div>
  )
}

const labelFor = (path, sample) => {
  const last = String(path).split('.').pop().replace(/\[\]$/, '').replace(/[_-]/g, ' ')
  return last ? last.charAt(0).toUpperCase() + last.slice(1) : String(sample || 'Dato').slice(0, 20)
}
