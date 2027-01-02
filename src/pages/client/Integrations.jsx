import { useEffect, useState } from 'react'
import { Link, Navigate, Route, Routes, useParams } from 'react-router-dom'
import { supabase, callFunction } from '../../lib/supabase'
import { APP_URL, standaloneUrl, widgetSnippet } from '../../lib/brand'
import { fmtDateTime } from '../../lib/utils'
import { Toast, useToast, Modal } from '../../components/ui'
import { INTEGRATIONS, GROUPS, STATUS, byKey, guideValues } from '../../lib/integrations'
import { setupOf, inProgress, useSetup } from '../../lib/integrations/setup'
import { IntegrationIcon } from '../../components/integrations/Art'
import { GuideVideo, GuideTroubles, CheckResult, CopyField } from '../../components/integrations/Guide'
import { Flow, FlowIntro, DoneHead, Disconnect, Review } from '../../components/integrations/Flow'
import { useCalendarModel } from './integrations/calendar'
import { useWebhookModel } from './integrations/webhook'
import { useApiModel } from './integrations/api'
import { useShopifyModel } from './integrations/shopify'

/**
 * Integrazioni: everything that connects the assistant to the outside world, apart from its own settings.
 * Catalog of cards (Collegato, Da collegare, «Da completare: passo 3 di 5», In arrivo) → one page per integration, the
 * same for all (src/lib/integrations, src/components/integrations/Flow.jsx):
 *   1. before starting: a short explanation and «Inizia»
 *   2. the guided path: one step at a time, it moves on only when the step is really done, the last step is a real
 *      test; when it succeeds everything is saved and switched on. Where it got to is kept (wa_clients.integration_setup,
 *      migration 0042): leaving half way, the page starts again from there
 *   3. connected: what works, Impostazioni, the registry, Problemi frequenti, the steps to reread, Scollega
 * Connections made before the guided path count as connected (their own data decides), so they open at 3.
 * A model per integration (below and in ./integrations/) gives the interactive steps (flow), the test (run, finalRun),
 * what the last step switches on (finish), the settings and «Scollega» (disconnect).
 * Where the data lives did not change: channels and their tokens in wa_clients, actions in wa_actions (0036).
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
      setS({ client, webChats: (c.count || 0) > 0, booking: actions.booking || null, actions, setup: setupOf(client) })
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
        <p className="secondary">Tutto quello che collega l’assistente al mondo: dove risponde e cosa può fare. Ogni collegamento è un percorso guidato, un passo alla volta, che puoi anche mandare a un cliente.</p>
      </header>
      {GROUPS.map(([g, title, sub]) => (
        <section key={g} className="ig-group" aria-labelledby={`ig-g-${g}`}>
          <div className="ig-group-head"><h3 id={`ig-g-${g}`}>{title}</h3><span className="small secondary">{sub}</span></div>
          <div className="ig-grid">
            {INTEGRATIONS.filter((i) => i.group === g).map((i) => {
              const st = i.soon ? 'soon' : s ? i.status(s) : null
              const half = !i.soon && s && inProgress(s.setup?.[i.key]) ? s.setup[i.key] : null
              const [label, tone] = half ? [`Da completare: passo ${Math.min(half.n, half.total)} di ${half.total}`, 'yellow'] : STATUS[st] || ['…', 'muted']
              const inner = (
                <>
                  <span className="ig-icon" style={{ '--tint': i.tint || 'var(--textMuted)' }}><IntegrationIcon id={i.key} /></span>
                  <span className="ig-card-text">
                    <span className="ig-card-name">{i.name}</span>
                    <span className="ig-card-tag">{i.tagline}</span>
                  </span>
                  <span className="ig-card-foot">
                    <span className={`badge ${tone} ig-card-status`}>{label}</span>
                    {half && <span className="btn sm primary ig-card-go" aria-hidden="true">Continua</span>}
                  </span>
                </>
              )
              return st === 'soon'
                ? <div key={i.key} className="ig-card soon" aria-label={`${i.name}: in arrivo`}>{inner}</div>
                : <Link key={i.key} to={`${base}/${i.key}`} className={`ig-card${st === 'connected' && !half ? ' on' : ''}`} aria-label={half ? `${i.name}: ${label}. Continua` : undefined}>{inner}</Link>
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
  'pagina-chat': (client) => ({
    loading: false,
    summary: <CopyField label="Link della chat" value={standaloneUrl(client.slug)} />,
    links: <a className="btn primary" href={standaloneUrl(client.slug)} target="_blank" rel="noopener">Apri la pagina chat ↗</a>,
  }),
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
  const [entry, saveEntry] = useSetup(client, def.key, reload)
  const [started, setStarted] = useState(false) // «Inizia» pressed in this visit
  const [finished, setFinished] = useState(false) // the last step succeeded in this visit
  useEffect(() => {
    if (!def.shareable) return
    supabase.from('wa_guide_links').select('id, handoff, handoff_at').eq('client_id', client.id).eq('kind', def.key).is('revoked_at', null).not('handoff_at', 'is', null)
      .order('handoff_at', { ascending: false }).limit(1).then(({ data }) => setHandoff(data?.[0] || null))
  }, [client.id, def.key, def.shareable])

  if (model.loading) return <div className="card"><div className="secondary">Caricamento…</div></div>
  const values = guideValues({ slug: client.slug, domain: client.domain, snippet: widgetSnippet(client.slug), standalone: standaloneUrl(client.slug), server: { ...server, ...model.values } })
  const g = def.guide
  const steps = g.steps(values, 'app')
  const base = `/clients/${client.id}/integrations`
  const connected = (model.connected ?? def.status(summary) === 'connected') || (def.key === 'sito' && !!entry?.done)
  const flowing = steps.length > 0 && !finished && (inProgress(entry) || (started && !connected))
  const done = !flowing && (connected || finished || !steps.length)
  const [label, tone] = flowing ? [`Passo ${Math.max(1, steps.findIndex((x) => x.id === entry?.step) + 1)} di ${steps.length}`, 'yellow'] : STATUS[done ? 'connected' : 'todo']

  const go = (i) => {
    if (i < 0) return
    if (i >= steps.length) { finish(); return }
    saveEntry({ step: steps[i].id, n: i + 1, total: steps.length, done: false, at: new Date().toISOString() })
  }
  const index = Math.max(0, steps.findIndex((x) => x.id === entry?.step))
  const start = (id) => {
    setStarted(true); setFinished(false)
    const at = steps.findIndex((x) => x.id === (id || model.startAt))
    go(Math.max(0, at))
  }
  async function finish(res) {
    if (model.finish) await model.finish(res) // throws → the test step shows the error
    await saveEntry({ step: 'done', n: steps.length, total: steps.length, done: true, at: new Date().toISOString() })
    setFinished(true); setStarted(false)
    setToast(`${def.name}: collegato e attivo`)
  }
  const applyHandoff = (h) => {
    const id = model.applyHandoff?.(h)
    if (id) start(id)
  }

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
      {handoff && <HandoffNotice def={def} link={handoff} apply={model.applyHandoff ? applyHandoff : null} onDismiss={() => setHandoff(null)} />}

      {flowing && (
        <>
          <Flow steps={steps} index={index} setIndex={go} slots={model.flow} run={model.finalRun || model.run} check={steps[index]?.check || g.check} onFinish={finish} defaultInput={model.checkInput || ''} />
          <p className="small secondary flow-leave">Puoi uscire quando vuoi: quando torni riparti da questo passo.</p>
        </>
      )}

      {!flowing && !done && (
        <>
          <GuideVideo src={def.video || `/guide/${def.key}.mp4`} title={`come si collega ${def.name}`} />
          <FlowIntro guide={g} onStart={() => start()} resume={entry?.done ? 'Collega di nuovo' : null}
            extra={g.more && <details className="flow-more"><summary>Cosa fa e cosa non fa, nel dettaglio</summary>{g.more({ base })}</details>} />
        </>
      )}

      {done && (
        <>
          <DoneHead title={model.doneTitle} summary={model.summary} check={g.check} run={model.run} links={model.links}
            banner={finished ? 'Fatto: è tutto salvato e attivo.' : null} />
          {model.settings && (
            <section className="card ig-settings" aria-labelledby="ig-set-h">
              <h2 className="ig-h" id="ig-set-h">Impostazioni</h2>
              {model.settings}
            </section>
          )}
          {model.extras}
          <GuideTroubles troubles={g.troubles.filter((t) => t.only !== 'public')} />
          <Review steps={steps} />
          <Disconnect d={model.disconnect} />
        </>
      )}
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
  if (ok) setToast(ok)
  reload(); return true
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

const withChannel = (client, id) => {
  const list = client.channels || ['web', 'standalone']
  return list.includes(id) ? list : [...list, id]
}

/** The real test of a chat channel: the check of the guide, then at least one message that really arrived. */
async function channelTest(client, kind) {
  const r = await callFunction('guide', { mode: 'check', client_id: client.id, kind })
  if (!r.ok) return r
  const { count } = await supabase.from('wa_conversations').select('id', { count: 'exact', head: true }).eq('client_id', client.id).eq('channel', kind)
  return count > 0 ? r : { ok: false, code: 'no_message', info: r.info }
}

/** A step's answer as a small panel, with the fix in words. */
const StepResult = ({ kind, res }) => <CheckResult check={byKey(kind).guide.check} res={res} />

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
  const host = (client.domain || '').replace(/^https?:\/\//, '').replace(/\/$/, '')
  return {
    loading: false,
    checkInput: host,
    run: (url) => callFunction('guide', { mode: 'check', client_id: client.id, kind: 'sito', url: url || host }),
    doneTitle: 'Il pallino della chat è sul sito',
    summary: 'Chi visita il sito può scrivere all’assistente da ogni pagina.',
    links: host ? <a className="btn primary" href={`https://${host}`} target="_blank" rel="noopener">Apri il sito ↗</a> : null,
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
        <CopyField label="Codice dell’assistente" value={widgetSnippet(client.slug)} long />
        <p className="small secondary" style={{ marginBottom: 0 }}>Colori, nome e posizione del pallino sono in Impostazioni › Aspetto del widget.</p>
      </>
    ),
  }
}

function useTelegramModel(client, reload, setToast) {
  const saved = client.telegram_bot_token || ''
  const [bot, setBot] = useState('')
  useEffect(() => {
    if (!saved) return
    callFunction('guide', { mode: 'check', client_id: client.id, kind: 'telegram' }).then((r) => setBot(r.info?.bot?.username || '')).catch(() => {})
  }, [client.id, saved])
  const on = (client.channels || []).includes('telegram')
  return {
    loading: false,
    connected: !!saved && on,
    startAt: saved ? 'paste' : undefined,
    values: { bot_url: bot ? `https://t.me/${bot}` : '' },
    run: () => callFunction('guide', { mode: 'check', client_id: client.id, kind: 'telegram' }),
    finalRun: () => channelTest(client, 'telegram'),
    flow: {
      token: ({ next }) => <TgToken client={client} saved={saved} reload={reload} setToast={setToast} next={next} />,
      connect: ({ next }) => <TgConnect client={client} reload={reload} setToast={setToast} next={next} onBot={setBot} />,
    },
    doneTitle: bot ? <>Il bot @{bot} risponde</> : 'Il bot risponde',
    links: bot ? <a className="btn primary" href={`https://t.me/${bot}`} target="_blank" rel="noopener">Apri il bot ↗</a> : null,
    settings: (
      <>
        <ChannelSwitch client={client} id="telegram" label="Telegram" reload={reload} setToast={setToast} />
        <p className="small secondary" style={{ marginBottom: 0 }}>I messaggi vocali si accendono in Impostazioni › Messaggi vocali. Per cambiare bot, scollegalo qui sotto e collegalo di nuovo con il token nuovo.</p>
      </>
    ),
    disconnect: {
      label: 'Scollega il bot',
      text: 'L’assistente smette di rispondere su Telegram e il token viene cancellato. Il bot resta tuo su Telegram; le conversazioni restano.',
      run: async () => {
        // best effort: Telegram stops sending the bot's messages here (the owner's own bot and token)
        if (saved) { try { await fetch(`https://api.telegram.org/bot${saved}/deleteWebhook`) } catch { /* offline: nothing */ } }
        await saveClient(client, { telegram_bot_token: '', channels: (client.channels || []).filter((c) => c !== 'telegram') }, reload, setToast, 'Bot scollegato')
      },
    },
    applyHandoff: (h) => { if (h.bot_token) { sessionStorage.setItem(`tg-handoff:${client.id}`, h.bot_token); return 'paste' } return null },
  }
}

function TgToken({ client, saved, reload, setToast, next }) {
  const [token, setToken] = useState(() => sessionStorage.getItem(`tg-handoff:${client.id}`) || saved)
  const [busy, setBusy] = useState(false)
  const [res, setRes] = useState(null)
  useEffect(() => { sessionStorage.removeItem(`tg-handoff:${client.id}`) }, [client.id])
  const t = token.trim()
  const go = async (e) => {
    e.preventDefault()
    if (t === saved && saved) { next(); return }
    if (!/^\d{4,15}:[A-Za-z0-9_-]{20,80}$/.test(t)) { setRes({ ok: false, code: 'bad_token' }); return }
    setBusy(true); setRes(null)
    const okSave = await saveClient(client, { telegram_bot_token: t, channels: withChannel(client, 'telegram') }, reload, setToast, null)
    if (!okSave) { setBusy(false); return }
    let r
    try { r = await callFunction('guide', { mode: 'check', client_id: client.id, kind: 'telegram' }) } catch (err) { r = { ok: false, code: 'unavailable', detail: err.message } }
    setBusy(false)
    // the token is right when Telegram knows it: the bot is connected at the next step
    if (r.ok || ['no_webhook', 'other_webhook', 'off', 'errors'].includes(r.code)) next(); else setRes(r)
  }
  return (
    <form className="ig-inline-form" onSubmit={go}>
      <div className="field" style={{ marginBottom: 0 }}>
        <label className="label" htmlFor="ig-tg-token">Token del bot</label>
        <input id="ig-tg-token" className="input mono" autoComplete="off" spellCheck="false" placeholder="123456789:AAF…" value={token} onChange={(e) => { setToken(e.target.value); setRes(null) }} />
      </div>
      <button type="submit" className="btn primary flow-main-btn" disabled={busy || !t}>{busy ? 'Controllo…' : t === saved && saved ? 'Avanti' : 'Controlla il token'}</button>
      <StepResult kind="telegram" res={res} />
    </form>
  )
}

function TgConnect({ client, reload, setToast, next, onBot }) {
  const [busy, setBusy] = useState(false)
  const [res, setRes] = useState(null)
  const go = async () => {
    setBusy(true); setRes(null)
    let r
    try {
      if (!(client.channels || []).includes('telegram')) await saveClient(client, { channels: withChannel(client, 'telegram') }, reload, setToast, null)
      const c = await callFunction('guide', { mode: 'telegram_connect', client_id: client.id })
      r = c.ok ? await callFunction('guide', { mode: 'check', client_id: client.id, kind: 'telegram' }) : c
    } catch (e) { r = { ok: false, code: 'unavailable', detail: e.message } }
    setBusy(false)
    if (r.info?.bot?.username) onBot(r.info.bot.username)
    if (r.ok || r.code === 'errors') next(); else setRes(r)
  }
  return (
    <div className="ig-inline-form">
      <button type="button" className="btn primary flow-main-btn" disabled={busy} onClick={go}>{busy ? 'Collego…' : 'Collega il bot'}</button>
      <StepResult kind="telegram" res={res} />
    </div>
  )
}

function useWhatsappModel(client, reload, setToast) {
  const had = !!(client.whatsapp_phone_id && client.whatsapp_token)
  const on = (client.channels || []).includes('whatsapp')
  return {
    loading: false,
    connected: had && on,
    startAt: had ? 'paste' : undefined,
    run: () => callFunction('guide', { mode: 'check', client_id: client.id, kind: 'whatsapp' }),
    finalRun: () => channelTest(client, 'whatsapp'),
    flow: { creds: ({ next }) => <WaCreds client={client} reload={reload} setToast={setToast} next={next} /> },
    doneTitle: 'Il numero WhatsApp risponde',
    settings: (
      <>
        <ChannelSwitch client={client} id="whatsapp" label="WhatsApp" reload={reload} setToast={setToast} />
        <p className="small secondary" style={{ marginBottom: 0 }}>Instagram e Messenger, se li accendi, usano la stessa app su Meta for Developers e lo stesso token. I messaggi vocali si accendono in Impostazioni › Messaggi vocali.</p>
      </>
    ),
    disconnect: {
      label: 'Scollega il numero',
      text: 'L’assistente smette di rispondere su WhatsApp e ID e token vengono cancellati da qui. Il numero e l’app su Meta for Developers restano tuoi; le conversazioni restano.',
      run: () => saveClient(client, { whatsapp_phone_id: '', whatsapp_token: '', channels: (client.channels || []).filter((c) => c !== 'whatsapp') }, reload, setToast, 'Numero scollegato'),
    },
    applyHandoff: (h) => { if (h.phone_id || h.token) { sessionStorage.setItem(`wa-handoff:${client.id}`, JSON.stringify(h)); return 'paste' } return null },
  }
}

function WaCreds({ client, reload, setToast, next }) {
  const h = (() => { try { return JSON.parse(sessionStorage.getItem(`wa-handoff:${client.id}`) || '{}') } catch { return {} } })()
  const [id, setId] = useState(h.phone_id || client.whatsapp_phone_id || '')
  const [token, setToken] = useState(h.token || client.whatsapp_token || '')
  const [busy, setBusy] = useState(false)
  const [res, setRes] = useState(null)
  useEffect(() => { sessionStorage.removeItem(`wa-handoff:${client.id}`) }, [client.id])
  const go = async (e) => {
    e.preventDefault()
    setBusy(true); setRes(null)
    const same = id.trim() === (client.whatsapp_phone_id || '') && token.trim() === (client.whatsapp_token || '')
    if (!same || !(client.channels || []).includes('whatsapp')) {
      if (!(await saveClient(client, { whatsapp_phone_id: id.trim(), whatsapp_token: token.trim(), channels: withChannel(client, 'whatsapp') }, reload, setToast, null))) { setBusy(false); return }
    }
    let r
    try { r = await callFunction('guide', { mode: 'check', client_id: client.id, kind: 'whatsapp' }) } catch (err) { r = { ok: false, code: 'unavailable', detail: err.message } }
    setBusy(false)
    if (r.ok || r.code === 'off') next(); else setRes(r)
  }
  return (
    <form className="ig-inline-form" onSubmit={go}>
      <div className="field" style={{ marginBottom: 0 }}>
        <label className="label" htmlFor="ig-wa-id">ID numero di telefono</label>
        <input id="ig-wa-id" className="input mono" autoComplete="off" inputMode="numeric" value={id} onChange={(e) => { setId(e.target.value); setRes(null) }} />
      </div>
      <div className="field" style={{ marginBottom: 0 }}>
        <label className="label" htmlFor="ig-wa-token">Token permanente</label>
        <input id="ig-wa-token" className="input mono" autoComplete="off" spellCheck="false" value={token} onChange={(e) => { setToken(e.target.value); setRes(null) }} />
      </div>
      <button type="submit" className="btn primary flow-main-btn" disabled={busy || !id.trim() || !token.trim()}>{busy ? 'Controllo…' : 'Controlla e continua'}</button>
      <StepResult kind="whatsapp" res={res} />
    </form>
  )
}

function useMetaModel(client, reload, setToast, id) {
  const name = id === 'instagram' ? 'Instagram' : 'Messenger'
  return { loading: false, doneTitle: `${name} è acceso`, settings: <ChannelSwitch client={client} id={id} label={name} reload={reload} setToast={setToast} /> }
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
        {!fields.length && <div className="small">Apri il percorso guidato per controllare che funzioni.</div>}
      </div>
      <div className="row" style={{ gap: 8 }}>
        {fields.length > 0 && apply && <button type="button" className="btn sm primary" onClick={() => { apply(h); onDismiss() }}>Usa questi dati</button>}
        <button type="button" className="btn sm ghost" onClick={onDismiss}>Chiudi</button>
      </div>
    </div>
  )
}
