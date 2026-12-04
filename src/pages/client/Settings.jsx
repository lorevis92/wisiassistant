import { useState } from 'react'
import { supabase, callCrawler } from '../../lib/supabase'
import { fmtDateTime } from '../../lib/utils'
import { instructionConflicts } from '../../lib/instructions'
import Appearance from './Appearance'
import { resolveAvatar } from '../../../widget/avatars.js'
import { DEFAULT_DISCLAIMER } from '../../../widget/chat-ui.js'
import { StatusBadge, Toast, useToast } from '../../components/ui'
import { MODELS, modelKey, supportsTemperature, CHANNELS, LANGS, SPEEDS, modelSpeed, DEFAULT_MODEL, modelLabel } from '../../lib/models'
import { useFeatures } from '../../lib/features'

const DEFAULT_TZ = 'Europe/Rome'
const COMMON_TZ = ['Europe/Rome', 'Europe/Zurich', 'Europe/London', 'Europe/Paris', 'Europe/Berlin', 'Europe/Madrid', 'America/New_York', 'UTC']
/** Every IANA zone the browser knows, the usual ones first (older browsers: only those). */
const timeZones = () => {
  let all = []
  try { all = Intl.supportedValuesOf('timeZone') } catch { /* older browser */ }
  return [...COMMON_TZ, ...all.filter((z) => !COMMON_TZ.includes(z))]
}
const nowIn = (tz) => {
  try { return new Intl.DateTimeFormat('it-IT', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date()) } catch { return null }
}

const DEFAULT_INSTRUCTIONS = `Sei l'assistente virtuale di {{nome}}. Rispondi in modo cortese, chiaro e conciso, nella lingua in cui scrive l'utente.
Usa SOLO le informazioni fornite nel contesto (pagine del sito e documenti del cliente). Se la risposta non è nel contesto, dillo con onestà.
Dai sempre prima le informazioni concrete (orari, prezzi, condizioni, passaggi), poi aggiungi il link alla pagina da cui provengono.
Non inventare prezzi, date o condizioni. Non promettere cose che non sono scritte nel contesto.`

export default function Settings({ client, reload }) {
  const features = useFeatures()
  const [f, setF] = useState({
    name: client.name || '', domain: client.domain || '', slug: client.slug || '',
    model: client.model || modelKey(MODELS[0]), language: client.language || 'auto',
    ...(client.timezone !== undefined ? { timezone: client.timezone || DEFAULT_TZ } : {}), // migration 0018
    instructions: client.instructions || DEFAULT_INSTRUCTIONS.replaceAll('{{nome}}', client.name || 'questa azienda'),
    confidence_threshold: client.confidence_threshold ?? 0.35,
    temperature: client.temperature ?? 0.2,
    escalation_email: client.escalation_email || '',
    channels: client.channels || ['web', 'standalone'],
    allowed_domains: (client.allowed_domains || []).join('\n'),
    widget: {
      color: '#22E6D6', title: 'Assistente', welcome: 'Ciao! Come posso aiutarti?', suggestions: [], position: 'right', avatar_url: '', lead_capture: 'off', lead_fields: ['name', 'email'],
      teaser_text: 'Ciao! Hai bisogno di aiuto?', teaser_delay: 0, disclaimer: DEFAULT_DISCLAIMER, human_handoff: false,
      voice_input: false, voice_max_seconds: 60,
      ...(client.widget || {}),
      avatar: resolveAvatar(client.widget),
    },
    report_frequency: client.report_frequency || 'none',
    recrawl_frequency: client.recrawl_frequency || 'none',
    ...(client.crawl_rps !== undefined ? { crawl_rps: client.crawl_rps ?? 1 } : {}),
    report_recipients: (client.report_recipients || []).join(', '),
    report_auto_send: !!client.report_auto_send,
    ...(client.report_brand !== undefined ? { report_brand: { logo_url: '', color: '', ...(client.report_brand || {}) } } : {}), // migration 0020
    telegram_bot_token: client.telegram_bot_token || '',
    whatsapp_phone_id: client.whatsapp_phone_id || '',
    whatsapp_token: client.whatsapp_token || '',
    rate_limit_per_hour: client.rate_limit_per_hour ?? 60,
    status: client.status,
  })
  const [toast, setToast] = useToast()
  const [busy, setBusy] = useState(false)
  const set = (k, v) => setF({ ...f, [k]: v })
  const setW = (k, v) => setF({ ...f, widget: { ...f.widget, [k]: v } })
  const patchW = (patch) => setF((prev) => ({ ...prev, widget: { ...prev.widget, ...patch } }))

  const save = async () => {
    setBusy(true)
    const domain = f.domain.trim()
    const payload = {
      ...f,
      // the crawler and the widget domain lock need a full URL: "www.site.it" → "https://www.site.it"
      domain: domain && !/^https?:\/\//i.test(domain) ? `https://${domain}` : domain,
      allowed_domains: f.allowed_domains.split('\n').map((s) => s.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '')).filter(Boolean),
      report_recipients: f.report_recipients.split(',').map((s) => s.trim()).filter(Boolean),
      ...(f.report_brand ? { report_brand: {
        ...(f.report_brand.logo_url ? { logo_url: f.report_brand.logo_url } : {}),
        ...(/^#[0-9a-f]{6}$/i.test(f.report_brand.color || '') ? { color: f.report_brand.color } : {}),
      } } : {}),
      confidence_threshold: Number(f.confidence_threshold), temperature: Number(f.temperature), rate_limit_per_hour: Number(f.rate_limit_per_hour),
      ...(f.crawl_rps !== undefined ? { crawl_rps: Math.min(10, Math.max(0.1, Number(f.crawl_rps) || 1)) } : {}),
      widget: {
        ...f.widget,
        suggestions: (typeof f.widget.suggestions === 'string' ? f.widget.suggestions.split('\n') : f.widget.suggestions).map((s) => s.trim()).filter(Boolean),
        teaser_delay: Math.max(0, Number(f.widget.teaser_delay) || 0),
        voice_input: f.widget.voice_input === true,
        voice_max_seconds: Math.max(10, Math.min(120, Math.round(Number(f.widget.voice_max_seconds) || 60))),
        disclaimer: String(f.widget.disclaimer ?? '').trim(),
        // legacy field kept in sync for older widget builds
        avatar_url: f.widget.avatar?.kind === 'image' ? f.widget.avatar.url : '',
      },
    }
    const { error } = await supabase.from('wa_clients').update(payload).eq('id', client.id)
    setBusy(false)
    if (error) return setToast(error.message)
    setToast('Impostazioni salvate'); reload()
  }

  const recrawlNow = async () => {
    try { await callCrawler('/recrawl', { client_id: client.id }); setToast('Re-crawl avviato: segui l’avanzamento nella scheda Crawling') } catch (e) { setToast(e.message) }
  }

  // Inbox / Lead platform flags (src/lib/features.js): when off, handoff, escalation and lead capture are hidden and
  // ignored everywhere (the saved values stay, for when the functions come back)
  const handoff = features.inbox && f.widget.human_handoff === true
  const conflicts = instructionConflicts(f.instructions, handoff)

  const toggleChannel = (id) => set('channels', f.channels.includes(id) ? f.channels.filter((c) => c !== id) : [...f.channels, id])
  const fnUrl = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1`

  return (
    <div className="col" style={{ gap: 16 }}>
      <Toast msg={toast} />
      <div className="sticky-actions row between">
        <h2 style={{ fontSize: 'var(--fs-h3)' }}>Impostazioni</h2>
        <div className="row">
          <select className="select" style={{ width: 140 }} value={f.status} onChange={(e) => set('status', e.target.value)}>
            <option value="ready">Attivo</option><option value="paused">In pausa</option><option value="new">Nuovo</option>
          </select>
          <button className="btn primary" disabled={busy} onClick={save}>{busy ? 'Salvataggio…' : 'Salva tutto'}</button>
        </div>
      </div>

      <div className="grid2">
        <div className="card">
          <div className="card-title">Generale</div>
          <div className="field"><label className="label">Nome</label><input className="input" value={f.name} onChange={(e) => set('name', e.target.value)} /></div>
          <div className="field"><label className="label">Sito principale</label><input className="input mono" value={f.domain} onChange={(e) => set('domain', e.target.value)} /></div>
          <div className="field"><label className="label">Slug</label><input className="input mono" value={f.slug} onChange={(e) => set('slug', e.target.value)} /></div>
          {features.inbox && <div className="field">
            <label className="row" style={{ gap: 8, cursor: 'pointer' }}>
              <input type="checkbox" className="checkbox" checked={handoff} onChange={(e) => setW('human_handoff', e.target.checked)} />
              <span className="label" style={{ margin: 0 }}>Passaggio a operatore</span>
            </label>
            <div className="hint">
              {handoff
                ? 'Attivo: se il bot non sa rispondere o l’utente chiede una persona, la conversazione va in Inbox (con email qui sotto) e un operatore può rispondere nella chat.'
                : 'Spento (consigliato): l’assistente non propone mai di passare a un operatore né di far ricontattare. Quando non può aiutare, invita una sola volta a rivolgersi alla struttura con i contatti ufficiali indicati nelle istruzioni o nei contenuti.'}
            </div>
          </div>}
          {handoff && (
            <div className="field"><label className="label">Email per escalation</label><input className="input mono" placeholder="supporto@cliente.ch" value={f.escalation_email} onChange={(e) => set('escalation_email', e.target.value)} />
              <div className="hint">Qui arriva la cronologia delle conversazioni passate a un operatore.</div></div>
          )}
        </div>

        <div className="card">
          <div className="card-title">Intelligenza artificiale</div>
          <div className="field"><label className="label">Modello</label>
            <select className="select" value={f.model} onChange={(e) => set('model', e.target.value)}>
              {!MODELS.some((m) => modelKey(m) === f.model) && <option value={f.model}>{f.model}</option>}
              {Object.entries(SPEEDS).map(([sp, info]) => (
                <optgroup key={sp} label={`${info.label}: ${info.hint.split(':')[0]}`}>
                  {MODELS.filter((m) => m.speed === sp).map((m) => (
                    <option key={modelKey(m)} value={modelKey(m)}>{m.label} — {m.tier}{modelKey(m) === DEFAULT_MODEL ? ' (consigliato)' : ''}</option>
                  ))}
                </optgroup>
              ))}
            </select>
            {(() => {
              const sp = modelSpeed(f.model)
              const info = sp && SPEEDS[sp]
              return (
                <div className="hint">
                  {info && <><span className={`badge ${info.badge}`} style={{ marginRight: 6 }}>{info.label}</span>{info.hint.charAt(0).toUpperCase() + info.hint.slice(1)}. </>}
                  {sp !== 'fast' && <>Per risposte più rapide prova {modelLabel(DEFAULT_MODEL)}, il predefinito consigliato. </>}
                  Ogni provider richiede la propria API key nei secrets di Supabase (vedi README). Puoi cambiare modello in qualsiasi momento.
                </div>
              )
            })()}
          </div>
          <div className="grid2">
            <div className="field"><label className="label">Lingua risposte</label>
              <select className="select" value={f.language} onChange={(e) => set('language', e.target.value)}>{LANGS.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}</select></div>
            <div className="field"><label className="label">Fuso orario</label>
              <select className="select" value={f.timezone ?? DEFAULT_TZ} disabled={f.timezone === undefined} onChange={(e) => set('timezone', e.target.value)}>
                {timeZones().map((z) => <option key={z} value={z}>{z.replace(/_/g, ' ')}</option>)}
              </select>
              <div className="hint">
                {f.timezone === undefined
                  ? 'Esegui la migrazione 0018 per scegliere il fuso orario (intanto vale Europe/Rome).'
                  : <>L’assistente conosce data e ora di oggi in questo fuso (adesso: {nowIn(f.timezone) || '—'}) e le usa per orari, scadenze ed eventi, senza citarle se non servono.</>}
              </div></div>
            {supportsTemperature(f.model) && (
              <div className="field"><label className="label">Temperatura</label><input className="input mono" type="number" step="0.1" min="0" max="1" value={f.temperature} onChange={(e) => set('temperature', e.target.value)} />
                <div className="hint">Per i modelli Claude (Anthropic) e GPT-5 la temperatura non è usata.</div></div>
            )}
          </div>
          <div className="field"><label className="label">Soglia di confidenza (0–1)</label><input className="input mono" type="number" step="0.05" min="0" max="1" value={f.confidence_threshold} onChange={(e) => set('confidence_threshold', e.target.value)} />
            <div className="hint">Sotto questa similarità il bot dichiara di non avere l’informazione invece di inventare{handoff ? ' e propone il passaggio a un operatore' : ' e, se serve, indica i contatti ufficiali della struttura'}. 0.35 è un buon punto di partenza.</div></div>
        </div>
      </div>

      <div className="card">
        <div className="card-title">Istruzioni per l’assistente (descrizione)</div>
        <textarea className="textarea" style={{ minHeight: 200 }} value={f.instructions} onChange={(e) => set('instructions', e.target.value)} />
        <div className="hint">Tono, regole, cose da non dire, come usare i link, contatti ufficiali della struttura (telefono, email, orari). Le informazioni di contesto (pagine, FAQ, documenti) vengono aggiunte automaticamente con URL e sezione di ogni frammento. Le regole di base valgono per tutti i clienti e prevalgono su queste istruzioni: l’assistente risponde sempre prima con le informazioni concrete e poi indica la pagina; non risponde mai con il solo link; non propone contatti od operatori se il passaggio a operatore è spento.</div>
        {conflicts.length > 0 && (
          <div className="callout warn" style={{ marginTop: 10 }} role="note">
            <div className="small"><b>⚠ {conflicts.length === 1 ? 'Una frase contraddice' : `${conflicts.length} frasi contraddicono`} le regole di base</b> {handoff ? '' : '(passaggio a operatore spento)'}: verrà ignorata, ma è meglio toglierla o riscriverla.</div>
            <ul className="small" style={{ margin: '6px 0 0', paddingLeft: 18 }}>
              {conflicts.map((c, i) => <li key={i}>“{c.sentence}” <span className="secondary">— {c.reason}</span></li>)}
            </ul>
          </div>
        )}
      </div>

      <Appearance client={client} widget={f.widget} setWidget={patchW} setToast={setToast} />

      <div className="grid2">
        <div className="card">
          <div className="card-title">Widget e accesso</div>
          {features.leads && <div className="field"><label className="label">Raccolta lead</label>
            <select className="select" value={f.widget.lead_capture} onChange={(e) => setW('lead_capture', e.target.value)}>
              <option value="off">Disattivata</option><option value="before">Prima di iniziare la chat</option>
              <option value="after" disabled={!handoff}>Dopo il primo scambio{handoff ? '' : ' (richiede passaggio a operatore)'}</option>
            </select>
            <div className="hint">{handoff ? 'Il modulo chiede nome ed email al visitatore.' : 'Con il passaggio a operatore spento, l’assistente non chiede mai i contatti di sua iniziativa: resta solo il modulo facoltativo prima della chat.'}</div>
            {!handoff && ['after', 'escalation'].includes(f.widget.lead_capture) && <div className="hint" style={{ color: 'var(--danger)' }}>L’opzione salvata non è attiva finché il passaggio a operatore è spento.</div>}
          </div>}
          <div className="field"><label className="label">Domini autorizzati (uno per riga)</label><textarea className="textarea mono" style={{ minHeight: 70 }} value={f.allowed_domains} onChange={(e) => set('allowed_domains', e.target.value)} />
            <div className="hint">Lascia vuoto per far funzionare il widget su qualsiasi sito. Aggiungi domini solo se vuoi limitarlo a quei siti. Localhost e file:// sono sempre ammessi per i test.</div></div>
          <div className="field"><label className="label">Limite messaggi per visitatore / ora</label><input className="input mono" type="number" value={f.rate_limit_per_hour} onChange={(e) => set('rate_limit_per_hour', e.target.value)} /></div>
          <div className="field">
            <label className="row" style={{ gap: 8, cursor: 'pointer' }}>
              <input type="checkbox" className="checkbox" checked={f.widget.voice_input === true} onChange={(e) => setW('voice_input', e.target.checked)} />
              <span className="label" style={{ margin: 0 }}>Messaggi vocali</span>
            </label>
            <div className="hint">Pulsante microfono nel widget e vocali ricevuti su Telegram e WhatsApp: la voce diventa testo, in qualsiasi lingua, e l’assistente risponde per iscritto come sempre. Se è spento, il microfono non compare e i bot chiedono gentilmente di scrivere.</div>
            {f.widget.voice_input === true && (
              <div className="row wrap" style={{ gap: 8, marginTop: 8, alignItems: 'center' }}>
                <label className="small" htmlFor="voice-max">Durata massima</label>
                <input id="voice-max" className="input mono" type="number" min="10" max="120" step="5" style={{ maxWidth: 90 }} value={f.widget.voice_max_seconds} onChange={(e) => setW('voice_max_seconds', e.target.value)} />
                <span className="small secondary">secondi (10–120). Ogni visitatore può inviare al massimo il doppio di questa durata in audio al minuto, oltre al limite di messaggi per ora.</span>
              </div>
            )}
          </div>
          <div className="callout" role="note" style={{ marginTop: 4 }}>
            <div className="small"><b>Privacy</b></div>
            <ul className="small" style={{ margin: '4px 0 0', paddingLeft: 18 }}>
              <li>Le conversazioni scritte vengono salvate per lo storico, le statistiche e i report del cliente.</li>
              <li>I messaggi vocali sono trascritti da un servizio esterno (OpenAI) e non vengono conservati: dopo la trascrizione l’audio viene eliminato e resta solo il testo, con l’indicazione che era un vocale e la sua durata.</li>
            </ul>
          </div>
        </div>

        <div className="col">
          <div className="card">
            <div className="card-title">Canali</div>
            <div className="row wrap" style={{ marginBottom: 12 }}>
              {CHANNELS.map((c) => (
                <label key={c.id} className="chip" style={{ cursor: 'pointer', fontFamily: 'var(--font-ui)' }}>
                  <input type="checkbox" className="checkbox" checked={f.channels.includes(c.id)} onChange={() => toggleChannel(c.id)} /> {c.label}
                </label>
              ))}
            </div>
            <div className="field"><label className="label">Telegram bot token</label><input className="input mono" placeholder="123456:ABC…" value={f.telegram_bot_token} onChange={(e) => set('telegram_bot_token', e.target.value)} />
              <div className="hint">Crea il bot con @BotFather, incolla il token, salva, poi registra il webhook: <span className="mono">{fnUrl}/telegram-webhook?client={client.slug}</span> (comando in README).</div></div>
            <div className="field"><label className="label">WhatsApp Phone Number ID</label><input className="input mono" value={f.whatsapp_phone_id} onChange={(e) => set('whatsapp_phone_id', e.target.value)} /></div>
            <div className="field"><label className="label">WhatsApp access token</label><input className="input mono" value={f.whatsapp_token} onChange={(e) => set('whatsapp_token', e.target.value)} />
              <div className="hint">Meta Business → WhatsApp Cloud API. Webhook: <span className="mono">{fnUrl}/whatsapp-webhook?client={client.slug}</span>. Instagram/Messenger usano lo stesso endpoint quando collegati nella Meta App.</div></div>
          </div>
          <div className="card">
            <div className="card-title">Crawling</div>
            <div className="field"><label className="label">Re-crawl automatico del sito</label>
              <select className="select" value={f.recrawl_frequency} onChange={(e) => set('recrawl_frequency', e.target.value)}>
                <option value="none">Nessuno</option><option value="daily">Giornaliero</option><option value="weekly">Settimanale</option><option value="monthly">Mensile</option>
              </select>
              <div className="hint">Parte di notte (tra l’1 e le 6, ora italiana), fuori dagli orari di punta del sito, al ritmo di “Richieste al secondo”. È incrementale: rielabora solo le pagine nuove o cambiate, per le altre aggiorna la data di verifica; le pagine sparite (404/410 confermati) escono dalla base di conoscenza. Le nuove pagine vengono trovate da sitemap e link interni, nel rispetto delle regole include/exclude. Se una pagina non risponde resta l’ultimo contenuto buono. Documenti, FAQ e testi caricati a mano non vengono mai toccati; i clienti in pausa vengono saltati.</div>
            </div>
            {f.crawl_rps !== undefined && (
              <div className="field"><label className="label" htmlFor="crawl-rps">Richieste al secondo verso il sito</label>
                <input id="crawl-rps" className="input mono" type="number" min="0.1" max="10" step="0.1" style={{ maxWidth: 140 }} value={f.crawl_rps} onChange={(e) => set('crawl_rps', e.target.value)} />
                <div className="hint">Ritmo gentile durante il crawl (1 = una pagina al secondo). Se il sito rallenta o blocca, il crawler rallenta da solo e riprova.</div>
              </div>
            )}
            <div className="row between wrap">
              <span className="small secondary">
                Ultimo re-crawl: {client.last_recrawl_at ? fmtDateTime(client.last_recrawl_at) : 'mai'}
                {client.last_recrawl_status ? <> · <StatusBadge status={client.last_recrawl_status === 'error' ? 'failed' : client.last_recrawl_status} /></> : null}
              </span>
              <button className="btn sm" disabled={!client.domain} onClick={recrawlNow}>Esegui ora</button>
            </div>
            {client.last_recrawl_status === 'error' && client.last_recrawl_error && <div className="hint" style={{ color: 'var(--danger)' }}>{client.last_recrawl_error}</div>}
          </div>
          <div className="card">
            <div className="card-title">Report periodici</div>
            <div className="grid2">
              <div className="field"><label className="label">Cadenza</label>
                <select className="select" value={f.report_frequency} onChange={(e) => set('report_frequency', e.target.value)}>
                  <option value="none">Nessuna</option><option value="weekly">Settimanale (lunedì)</option><option value="biweekly">Ogni 2 settimane</option><option value="monthly">Mensile (1° del mese)</option>
                </select></div>
              <div className="field"><label className="label">Invio</label>
                <select className="select" value={f.report_auto_send ? '1' : '0'} onChange={(e) => set('report_auto_send', e.target.value === '1')}>
                  <option value="0">Dopo mia approvazione</option><option value="1">Automatico</option>
                </select></div>
            </div>
            <div className="field"><label className="label">Destinatari (separati da virgola)</label><input className="input mono" placeholder="direzione@cliente.ch, marketing@cliente.ch" value={f.report_recipients} onChange={(e) => set('report_recipients', e.target.value)} /></div>
            <ReportBrand client={client} brand={f.report_brand} onChange={(b) => set('report_brand', b)} setToast={setToast} />
          </div>
        </div>
      </div>
    </div>
  )
}

/**
 * Look of the report PDF and email (wa_clients.report_brand, migration 0020): the client's logo and main colour instead
 * of the Sardesk mark and teal. Logo: PNG or JPG (what a PDF can embed), stored in the public avatars bucket.
 */
function ReportBrand({ client, brand, onChange, setToast }) {
  const [uploading, setUploading] = useState(false)
  if (!brand) return <div className="hint">Esegui la migrazione 0020 per usare il logo e il colore del cliente nei report PDF.</div>
  const color = /^#[0-9a-f]{6}$/i.test(brand.color || '') ? brand.color : ''
  const pick = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (!['image/png', 'image/jpeg'].includes(file.type)) return setToast('Per il PDF serve un logo PNG o JPG')
    if (file.size > 2 * 1024 * 1024) return setToast('Logo troppo grande (max 2 MB)')
    setUploading(true)
    const path = `${client.id}/report-logo-${Date.now()}.${file.type === 'image/png' ? 'png' : 'jpg'}`
    const { error } = await supabase.storage.from('wa-avatars').upload(path, file, { contentType: file.type, cacheControl: '31536000', upsert: false })
    setUploading(false)
    if (error) return setToast(`Caricamento non riuscito: ${error.message}`)
    onChange({ ...brand, logo_url: supabase.storage.from('wa-avatars').getPublicUrl(path).data.publicUrl })
    setToast('Logo caricato: ricorda di salvare')
  }
  return (
    <div className="field" style={{ marginTop: 6 }}>
      <label className="label">Aspetto del report PDF ed email</label>
      <div className="row wrap" style={{ gap: 12, alignItems: 'center' }}>
        <div style={{ width: 150, height: 52, border: '1px solid var(--border)', borderRadius: 8, display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#fff', overflow: 'hidden' }}>
          {brand.logo_url ? <img src={brand.logo_url} alt="Logo del cliente" style={{ maxWidth: 138, maxHeight: 42 }} /> : <span className="small" style={{ color: '#0B1020', fontWeight: 700 }}><span style={{ color: '#07766F' }}>▲</span> Sardesk</span>}
        </div>
        <label className="btn sm" style={{ cursor: 'pointer' }}>
          {uploading ? 'Caricamento…' : brand.logo_url ? 'Cambia logo' : 'Carica logo'}
          <input type="file" accept="image/png,image/jpeg" hidden onChange={pick} disabled={uploading} />
        </label>
        {brand.logo_url && <button type="button" className="btn sm ghost" onClick={() => onChange({ ...brand, logo_url: '' })}>Togli logo</button>}
        <label className="row small" style={{ gap: 6, alignItems: 'center' }}>
          Colore principale
          <input type="color" value={color || '#07766F'} onChange={(e) => onChange({ ...brand, color: e.target.value })} aria-label="Colore principale del report" style={{ width: 40, height: 28, padding: 0, border: '1px solid var(--border)', borderRadius: 6, background: 'none' }} />
        </label>
        {color && <button type="button" className="btn sm ghost" onClick={() => onChange({ ...brand, color: '' })}>Colore Sardesk</button>}
      </div>
      <div className="hint">Senza logo e colore il report usa il marchio Sardesk. Logo PNG o JPG, meglio orizzontale su sfondo trasparente o bianco. Un colore molto chiaro viene usato solo per barre e filetti, mai per il testo, così il PDF resta leggibile in stampa.</div>
    </div>
  )
}
