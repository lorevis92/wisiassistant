import { useEffect, useState } from 'react'
import { Link, Navigate, Route, Routes, useParams } from 'react-router-dom'
import { supabase, callFunction } from '../../lib/supabase'
import { APP_URL, standaloneUrl, widgetSnippet } from '../../lib/brand'
import { fmtDateTime } from '../../lib/utils'
import { Toast, useToast, Modal } from '../../components/ui'
import { INTEGRATIONS, GROUPS, STATUS, byKey, guideValues } from '../../lib/integrations'
import { IntegrationIcon } from '../../components/integrations/Art'
import { GuideVideo, GuideIntro, GuideSteps, GuideCheck, GuideTroubles, CheckResult } from '../../components/integrations/Guide'
import { useCalendarModel } from './integrations/calendar'
import { useWebhookModel } from './integrations/webhook'
import { useApiModel } from './integrations/api'
import { useShopifyModel } from './integrations/shopify'

/**
 * Integrazioni: everything that connects the assistant to the outside world, apart from its own settings.
 * Catalog of cards (status: Collegato, Da collegare, In arrivo) → one page per integration with the guide (same format
 * for all, src/lib/integrations), "Verifica collegamento", the integration's settings and "Manda la guida al cliente".
 * Where the data lives did not change: channels and their tokens in wa_clients, bookings in wa_actions (0036); only
 * the columns of each integration are written here.
 */
export default function Integrations({ client, reload }) {
  return (
    <Routes>
      <Route index element={<Catalog client={client} />} />
      <Route path=":key" element={<DetailRoute client={client} reload={reload} />} />
    </Routes>
  )
}

/** What the catalog needs to say Collegato / Da collegare without opening every integration. */
function useSummary(client) {
  const [s, setS] = useState(null)
  useEffect(() => {
    let alive = true
    const chats = () => supabase.from('wa_conversations').select('id', { count: 'exact', head: true }).eq('client_id', client.id).eq('channel', 'web')
    Promise.all([
      chats().eq('is_test', false).then((r) => (r.error ? chats() : r)), // is_test: migration 0023
      supabase.from('wa_actions').select('kind, enabled, config').eq('client_id', client.id),
    ]).then(([c, a]) => {
      if (!alive) return
      const actions = Object.fromEntries((a.error ? [] : a.data || []).map((r) => [r.kind, r]))
      setS({ client, webChats: (c.count || 0) > 0, booking: actions.booking || null, actions })
    })
    return () => { alive = false }
  }, [client])
  return s
}

function Catalog({ client }) {
  const s = useSummary(client)
  const base = `/clients/${client.id}/integrations`
  return (
    <div className="ig-page">
      <header className="ig-catalog-head">
        <h2 className="ig-title">Integrazioni</h2>
        <p className="secondary">Tutto quello che collega l’assistente al mondo: dove risponde e cosa può fare. Ogni integrazione ha la sua guida passo passo, che puoi anche mandare a un cliente.</p>
      </header>
      {GROUPS.map(([g, title, sub]) => (
        <section key={g} className="ig-group" aria-labelledby={`ig-g-${g}`}>
          <div className="ig-group-head"><h3 id={`ig-g-${g}`}>{title}</h3><span className="small secondary">{sub}</span></div>
          <div className="ig-grid">
            {INTEGRATIONS.filter((i) => i.group === g).map((i) => {
              const st = i.soon ? 'soon' : s ? i.status(s) : null
              const [label, tone] = STATUS[st] || ['…', 'muted']
              const inner = (
                <>
                  <span className="ig-icon" style={{ '--tint': i.tint || 'var(--textMuted)' }}><IntegrationIcon id={i.key} /></span>
                  <span className="ig-card-text">
                    <span className="ig-card-name">{i.name}</span>
                    <span className="ig-card-tag">{i.tagline}</span>
                  </span>
                  <span className={`badge ${tone} ig-card-status`}>{label}</span>
                </>
              )
              return st === 'soon'
                ? <div key={i.key} className="ig-card soon" aria-label={`${i.name}: in arrivo`}>{inner}</div>
                : <Link key={i.key} to={`${base}/${i.key}`} className={`ig-card${st === 'connected' ? ' on' : ''}`}>{inner}</Link>
            })}
          </div>
        </section>
      ))}
    </div>
  )
}

function DetailRoute({ client, reload }) {
  const { key } = useParams()
  const s = useSummary(client)
  const def = byKey(key)
  if (!def || def.soon) return <Navigate to={`/clients/${client.id}/integrations`} replace />
  if (!s) return <div className="card"><div className="secondary">Caricamento…</div></div>
  if (def.status(s) === 'soon') return <Navigate to={`/clients/${client.id}/integrations`} replace />
  return <Detail key={key} def={def} client={client} reload={reload} summary={s} />
}

const MODELS = {
  sito: useSiteModel,
  'pagina-chat': () => ({ loading: false }),
  telegram: useTelegramModel,
  whatsapp: useWhatsappModel,
  instagram: (client, reload, setToast) => useMetaModel(client, reload, setToast, 'instagram'),
  messenger: (client, reload, setToast) => useMetaModel(client, reload, setToast, 'messenger'),
  'google-calendar': (client, reload, setToast) => useCalendarModel(client, setToast),
  webhook: (client, reload, setToast) => useWebhookModel(client, setToast),
  api: (client, reload, setToast) => useApiModel(client, setToast),
  shopify: (client, reload, setToast) => useShopifyModel(client, setToast),
}

function Detail({ def, client, reload, summary }) {
  const [toast, setToast] = useToast()
  const server = useServerValues(client)
  const model = MODELS[def.key](client, reload, setToast)
  const [handoff, setHandoff] = useState(null)
  useEffect(() => {
    if (!def.shareable) return
    supabase.from('wa_guide_links').select('id, handoff, handoff_at').eq('client_id', client.id).eq('kind', def.key).is('revoked_at', null).not('handoff_at', 'is', null)
      .order('handoff_at', { ascending: false }).limit(1).then(({ data }) => setHandoff(data?.[0] || null))
  }, [client.id, def.key, def.shareable])

  if (model.loading) return <div className="card"><div className="secondary">Caricamento…</div></div>
  const connected = model.connected ?? def.status(summary) === 'connected'
  const [label, tone] = STATUS[connected ? 'connected' : 'todo']
  const values = guideValues({ slug: client.slug, domain: client.domain, snippet: widgetSnippet(client.slug), standalone: standaloneUrl(client.slug), server: { ...server, ...model.values } })
  const g = def.guide
  const steps = g.steps(values, 'app')
  const base = `/clients/${client.id}/integrations`

  return (
    <div className="ig-page ig-detail">
      <Toast msg={toast} />
      <Link to={base} className="ig-back">← Integrazioni</Link>
      <header className="ig-detail-head">
        <span className="ig-icon lg" style={{ '--tint': def.tint || 'var(--textMuted)' }}><IntegrationIcon id={def.key} size={28} /></span>
        <div className="ig-detail-title">
          <div className="row wrap" style={{ gap: 10 }}><h2 className="ig-title">{def.name}</h2><span className={`badge ${tone}`}>{label}</span></div>
          <p className="secondary">{def.tagline}</p>
        </div>
        {def.shareable && <ShareGuide client={client} def={def} setToast={setToast} />}
      </header>

      {model.blocked}
      {handoff && <HandoffNotice def={def} link={handoff} apply={model.applyHandoff} onDismiss={() => setHandoff(null)} />}

      <GuideVideo src={def.video || `/guide/${def.key}.mp4`} title={`come si collega ${def.name}`} />
      {g.intro ? g.intro({ base }) : <GuideIntro guide={g} />}
      <GuideSteps steps={steps} slots={model.slots} connected={connected} startOpen={!connected} progressKey={`sd-guide:${client.id}:${def.key}`} />
      {!steps.length && <div className="callout small">{g.example}</div>}
      <GuideCheck check={g.check} run={model.run} defaultInput={model.checkInput || ''} openUrl={values.standalone} />

      <section className="card ig-settings" aria-labelledby="ig-set-h">
        <h2 className="ig-h" id="ig-set-h">Impostazioni</h2>
        {model.settings || <p className="secondary small" style={{ margin: 0 }}>{model.settingsEmpty || 'Non c’è niente da impostare: funziona così com’è.'}</p>}
      </section>
      {model.extras}
      <GuideTroubles troubles={g.troubles.filter((t) => t.only !== 'public')} />
    </div>
  )
}

/** Values to copy that only the server knows (calendar address, Meta verify token, webhook addresses). */
function useServerValues(client) {
  const [v, setV] = useState({})
  useEffect(() => { callFunction('guide', { mode: 'values', client_id: client.id }).then(setV).catch(() => setV({})) }, [client.id])
  return v
}

async function saveClient(client, patch, reload, setToast, ok = 'Salvato') {
  const { error } = await supabase.from('wa_clients').update(patch).eq('id', client.id)
  if (error) { setToast(`Non salvato: ${error.message}`); return false }
  setToast(ok); reload(); return true
}

/** "Rispondi su …": the channel in wa_clients.channels, the same switch that was in Impostazioni › Canali. */
function ChannelSwitch({ client, id, label, reload, setToast }) {
  const on = (client.channels || []).includes(id)
  const [busy, setBusy] = useState(false)
  const flip = async () => {
    setBusy(true)
    const list = client.channels || ['web', 'standalone']
    await saveClient(client, { channels: on ? list.filter((c) => c !== id) : [...list, id] }, reload, setToast, on ? `Risposte su ${label} spente` : `Risposte su ${label} accese`)
    setBusy(false)
  }
  return (
    <label className="ig-switch">
      <input type="checkbox" className="checkbox" checked={on} disabled={busy} onChange={flip} />
      <span><b>Rispondi su {label}</b><span className="small secondary">{on ? 'Acceso: l’assistente risponde ai messaggi che arrivano qui.' : 'Spento: i messaggi arrivano ma l’assistente non risponde.'}</span></span>
    </label>
  )
}

// ------------------------------------------------------------------ models (one per integration)

function useSiteModel(client, reload, setToast) {
  const [domains, setDomains] = useState((client.allowed_domains || []).join('\n'))
  const [busy, setBusy] = useState(false)
  const saved = (client.allowed_domains || []).join('\n')
  const save = async () => {
    setBusy(true)
    await saveClient(client, { allowed_domains: domains.split('\n').map((x) => x.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '')).filter(Boolean) }, reload, setToast)
    setBusy(false)
  }
  return {
    loading: false,
    checkInput: (client.domain || '').replace(/^https?:\/\//, '').replace(/\/$/, ''),
    run: (url) => callFunction('guide', { mode: 'check', client_id: client.id, kind: 'sito', url }),
    settings: (
      <>
        <div className="field">
          <label className="label" htmlFor="ig-domains">Domini autorizzati (uno per riga)</label>
          <textarea id="ig-domains" className="textarea mono" style={{ minHeight: 70 }} placeholder="tuosito.it" value={domains} onChange={(e) => setDomains(e.target.value)} />
          <div className="hint">Lascia vuoto per far funzionare il widget su qualsiasi sito. Aggiungi domini solo se vuoi limitarlo a quei siti. Localhost e file:// sono sempre ammessi per i test.</div>
        </div>
        <div className="row wrap" style={{ gap: 8 }}>
          <button type="button" className="btn primary" disabled={busy || domains === saved} onClick={save}>{busy ? 'Salvo…' : 'Salva'}</button>
          <a className="btn ghost" href={standaloneUrl(client.slug)} target="_blank" rel="noopener">Apri la pagina chat</a>
        </div>
        <p className="small secondary" style={{ marginBottom: 0 }}>Colori, nome e posizione del pallino sono in Impostazioni › Aspetto del widget.</p>
      </>
    ),
  }
}

function useTelegramModel(client, reload, setToast) {
  const [token, setToken] = useState(client.telegram_bot_token || '')
  const [busy, setBusy] = useState('')
  const [res, setRes] = useState(null)
  const saved = client.telegram_bot_token || ''
  const check = byKey('telegram').guide.check
  const save = async () => {
    setBusy('save')
    const t = token.trim()
    const list = client.channels || ['web', 'standalone']
    // the first token switches the channel on, as ticking "Telegram" did in the old settings
    await saveClient(client, { telegram_bot_token: t, ...(!saved && t && !list.includes('telegram') ? { channels: [...list, 'telegram'] } : {}) }, reload, setToast, 'Token salvato')
    setBusy('')
  }
  const connect = async () => {
    setBusy('connect'); setRes(null)
    try {
      const r = await callFunction('guide', { mode: 'telegram_connect', client_id: client.id })
      setRes(r.ok ? await callFunction('guide', { mode: 'check', client_id: client.id, kind: 'telegram' }) : r)
    } catch (e) { setRes({ ok: false, code: 'unavailable', detail: e.message }) }
    setBusy('')
  }
  return {
    loading: false,
    run: () => callFunction('guide', { mode: 'check', client_id: client.id, kind: 'telegram' }),
    slots: {
      token: (
        <div className="ig-inline-form">
          <div className="field" style={{ marginBottom: 0 }}>
            <label className="label" htmlFor="ig-tg-token">Token del bot</label>
            <input id="ig-tg-token" className="input mono" autoComplete="off" spellCheck="false" placeholder="123456789:AAF…" value={token} onChange={(e) => setToken(e.target.value)} />
          </div>
          <button type="button" className="btn primary" disabled={!!busy || token.trim() === saved} onClick={save}>{busy === 'save' ? 'Salvo…' : 'Salva'}</button>
        </div>
      ),
      connect: (
        <div className="ig-inline-form">
          <button type="button" className="btn primary" disabled={!!busy || !saved} onClick={connect}>{busy === 'connect' ? 'Collego…' : 'Collega il bot'}</button>
          {!saved && <span className="small secondary">Prima salva il token.</span>}
          <CheckResult check={check} res={res} />
        </div>
      ),
    },
    settings: saved ? (
      <>
        <ChannelSwitch client={client} id="telegram" label="Telegram" reload={reload} setToast={setToast} />
        <p className="small secondary" style={{ marginBottom: 0 }}>I messaggi vocali si accendono in Impostazioni › Messaggi vocali. Per cambiare bot, incolla il token nuovo al passaggio 4 e premi di nuovo «Collega il bot».</p>
      </>
    ) : null,
    settingsEmpty: 'Le impostazioni compaiono qui quando hai salvato il token del bot.',
    applyHandoff: (h) => { if (h.bot_token) { setToken(h.bot_token); document.getElementById('ig-tg-token')?.focus() } },
  }
}

function useWhatsappModel(client, reload, setToast) {
  const [id, setId] = useState(client.whatsapp_phone_id || '')
  const [token, setToken] = useState(client.whatsapp_token || '')
  const [busy, setBusy] = useState(false)
  const same = id.trim() === (client.whatsapp_phone_id || '') && token.trim() === (client.whatsapp_token || '')
  const had = !!(client.whatsapp_phone_id && client.whatsapp_token)
  const save = async () => {
    setBusy(true)
    const list = client.channels || ['web', 'standalone']
    const now = id.trim() && token.trim()
    await saveClient(client, { whatsapp_phone_id: id.trim(), whatsapp_token: token.trim(), ...(!had && now && !list.includes('whatsapp') ? { channels: [...list, 'whatsapp'] } : {}) }, reload, setToast)
    setBusy(false)
  }
  return {
    loading: false,
    run: () => callFunction('guide', { mode: 'check', client_id: client.id, kind: 'whatsapp' }),
    slots: {
      creds: (
        <div className="ig-inline-form">
          <div className="field" style={{ marginBottom: 0 }}>
            <label className="label" htmlFor="ig-wa-id">ID numero di telefono</label>
            <input id="ig-wa-id" className="input mono" autoComplete="off" inputMode="numeric" value={id} onChange={(e) => setId(e.target.value)} />
          </div>
          <div className="field" style={{ marginBottom: 0 }}>
            <label className="label" htmlFor="ig-wa-token">Token permanente</label>
            <input id="ig-wa-token" className="input mono" autoComplete="off" spellCheck="false" value={token} onChange={(e) => setToken(e.target.value)} />
          </div>
          <button type="button" className="btn primary" disabled={busy || same} onClick={save}>{busy ? 'Salvo…' : 'Salva'}</button>
        </div>
      ),
    },
    settings: had ? (
      <>
        <ChannelSwitch client={client} id="whatsapp" label="WhatsApp" reload={reload} setToast={setToast} />
        <p className="small secondary" style={{ marginBottom: 0 }}>Instagram e Messenger, se li accendi, usano la stessa app Meta e lo stesso token. I messaggi vocali si accendono in Impostazioni › Messaggi vocali.</p>
      </>
    ) : null,
    settingsEmpty: 'Le impostazioni compaiono qui quando hai salvato ID del numero e token.',
    applyHandoff: (h) => { if (h.phone_id) setId(h.phone_id); if (h.token) setToken(h.token); document.getElementById('ig-wa-id')?.focus() },
  }
}

function useMetaModel(client, reload, setToast, id) {
  const name = id === 'instagram' ? 'Instagram' : 'Messenger'
  return { loading: false, settings: <ChannelSwitch client={client} id={id} label={name} reload={reload} setToast={setToast} /> }
}

// ------------------------------------------------------------------ "Manda la guida al cliente"

const newToken = () => {
  const a = crypto.getRandomValues(new Uint8Array(18))
  return btoa(String.fromCharCode(...a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
const guideUrl = (token) => `${APP_URL}/guida/${token}`

function ShareGuide({ client, def, setToast }) {
  const [open, setOpen] = useState(false)
  const [link, setLink] = useState(undefined) // undefined: loading; null: none
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!open) return
    setError('')
    supabase.from('wa_guide_links').select('*').eq('client_id', client.id).eq('kind', def.key).is('revoked_at', null).order('created_at', { ascending: false }).limit(1)
      .then(({ data, error: e }) => { if (e) { setError('migration'); setLink(null) } else setLink(data?.[0] || null) })
  }, [open, client.id, def.key])
  const create = async () => {
    setBusy(true); setError('')
    const { data, error: e } = await supabase.from('wa_guide_links').insert({ client_id: client.id, kind: def.key, token: newToken() }).select('*').single()
    setBusy(false)
    if (e) setError(e.message); else setLink(data)
  }
  const revoke = async () => {
    setBusy(true)
    const { error: e } = await supabase.from('wa_guide_links').update({ revoked_at: new Date().toISOString() }).eq('id', link.id)
    setBusy(false)
    if (e) setError(e.message); else { setLink(null); setToast('Link disattivato: chi lo apre non vede più la guida') }
  }
  const url = link ? guideUrl(link.token) : ''
  const copy = async () => { try { await navigator.clipboard.writeText(url); setToast('Link copiato') } catch { setToast('Copia non riuscita: seleziona il link e copialo') } }
  const mail = link ? `mailto:?subject=${encodeURIComponent(`Collegare ${def.name} all’assistente di ${client.name}`)}&body=${encodeURIComponent(`Ciao,\nper collegare ${def.name} all’assistente ti ho preparato una guida passo passo. Non serve nessun account: apri il link e segui i passaggi.\n\n${url}\n\nGrazie!`)}` : ''
  return (
    <>
      <button type="button" className="btn" onClick={() => setOpen(true)}>Manda la guida al cliente</button>
      <Modal open={open} title="Manda la guida al cliente" onClose={() => setOpen(false)}>
        <p className="secondary" style={{ marginTop: 0 }}>Per quando l’assistente lo configuri tu ma {def.shareWhat || (def.key === 'sito' ? 'il sito' : def.key === 'google-calendar' ? 'il calendario' : def.key === 'telegram' ? 'il bot' : 'il numero')} è del tuo cliente. Il link apre una pagina con la sola guida e i dati da copiare: niente accesso all’account, alle conversazioni o alle impostazioni. {def.guide.handoff?.fields?.length ? 'Alla fine il cliente può mandarti quello che serve, e lo trovi in questa pagina.' : 'Alla fine il cliente può avvisarti che ha finito.'}</p>
        {error === 'migration' ? <div className="callout warn">Per creare i link serve la migrazione <span className="mono">0037_guide_links.sql</span>.</div>
          : link === undefined ? <div className="secondary">Caricamento…</div>
            : link ? (
              <>
                <div className="ig-share-link">
                  <code className="ig-copy-value">{url}</code>
                  <button type="button" className="btn sm primary" onClick={copy}>Copia il link</button>
                </div>
                <div className="small secondary" style={{ margin: '8px 0 14px' }}>Creato il {fmtDateTime(link.created_at)}{link.opened_at ? ` · aperto la prima volta il ${fmtDateTime(link.opened_at)}` : ' · non ancora aperto'}</div>
                <div className="row wrap" style={{ gap: 8 }}>
                  <a className="btn sm" href={mail}>Scrivi un’email</a>
                  <a className="btn sm ghost" href={url} target="_blank" rel="noopener">Apri la guida</a>
                  <button type="button" className="btn sm danger" disabled={busy} onClick={revoke}>Disattiva il link</button>
                </div>
              </>
            ) : <button type="button" className="btn primary" disabled={busy} onClick={create}>{busy ? 'Creo…' : 'Crea il link'}</button>}
        {error && error !== 'migration' && <div className="callout danger" style={{ marginTop: 12 }}>{error}</div>}
      </Modal>
    </>
  )
}

const mask = (k, v) => (/token/.test(k) && v.length > 14 ? `${v.slice(0, 10)}…${v.slice(-4)}` : v)

function HandoffNotice({ def, link, apply, onDismiss }) {
  const h = link.handoff || {}
  const fields = (def.guide.handoff?.fields || []).filter((f) => h[f.key])
  return (
    <div className="callout ok ig-handoff" role="status">
      <div>
        <b>{fields.length ? 'Il cliente ti ha mandato i dati' : 'Il cliente dice di aver finito'}</b>
        <span className="secondary"> · {fmtDateTime(link.handoff_at)}</span>
        {fields.map((f) => <div key={f.key} className="small">{f.label}: <span className="mono">{mask(f.key, h[f.key])}</span></div>)}
        {h.note && <div className="small">Nota: {h.note}</div>}
        {!fields.length && <div className="small">Premi «Verifica collegamento» per controllare.</div>}
      </div>
      <div className="row" style={{ gap: 8 }}>
        {fields.length > 0 && apply && <button type="button" className="btn sm primary" onClick={() => { apply(h); onDismiss() }}>Usa questi dati</button>}
        <button type="button" className="btn sm ghost" onClick={onDismiss}>Chiudi</button>
      </div>
    </div>
  )
}
