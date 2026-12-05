import { useEffect, useRef, useState } from 'react'
import { supabase, callCrawler } from '../../lib/supabase'
import { fmtDateTime } from '../../lib/utils'
import { instructionConflicts } from '../../lib/instructions'
import Appearance from './Appearance'
import { resolveAvatar } from '../../../widget/avatars.js'
import { DEFAULT_DISCLAIMER } from '../../../widget/chat-ui.js'
import { StatusBadge, Toast, useToast } from '../../components/ui'
import { MODELS, modelKey, supportsTemperature, CHANNELS, LANGS, SPEEDS, modelSpeed, DEFAULT_MODEL, modelLabel } from '../../lib/models'
import { useFeatures } from '../../lib/features'
import { standaloneUrl, widgetSnippet } from '../../lib/brand'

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
    ...(client.report_brand !== undefined ? { report_brand: brandForm(client.report_brand) } : {}), // migration 0020 / 0021
    ...(client.report_settings !== undefined ? { report_settings: { layout: 'landscape', aspect: '16:9', ...(client.report_settings || {}), sections: sectionsForm(client.report_settings?.sections) } } : {}), // 0021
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
        ...(/^#[0-9a-f]{6}$/i.test(f.report_brand.color || '') ? { color: f.report_brand.color } : {}),
        logos: (f.report_brand.logos || []).filter((l) => l.url).slice(0, 4),
        ...(f.report_brand.cover_url ? { cover_url: f.report_brand.cover_url } : {}),
        use_org_manager: f.report_brand.use_org_manager !== false,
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
    try { await callCrawler('/recrawl', { client_id: client.id }); setToast('Aggiornamento avviato: segui l’avanzamento nella pagina Crawling') } catch { setToast('Non sono riuscito ad avviare l’aggiornamento: il servizio di lettura non risponde. Riprova tra qualche minuto.') }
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

      <InstallCard client={client} setToast={setToast} />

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
            <div className="field"><label className="label">Aggiornamento automatico dei contenuti (ricrawl)</label>
              <select className="select" value={f.recrawl_frequency} onChange={(e) => set('recrawl_frequency', e.target.value)}>
                <option value="none">Spento</option><option value="daily">Giornaliero</option><option value="weekly">Settimanale</option><option value="monthly">Mensile</option>
              </select>
              <div className="hint">
                Parte di notte (tra l’1 e le 6, ora italiana), fuori dagli orari di punta del sito, al ritmo di “Richieste al secondo”. È incrementale: rielabora solo le pagine nuove o cambiate.
                Le pagine nuove del sito (sitemap e link interni) vengono aggiunte da sole e segnalate in “Novità dall’ultimo aggiornamento”; le pagine escluse a mano o dalle regole restano escluse.
                Una pagina sparita esce solo dopo un 404/410 confermato in due aggiornamenti di fila; se non risponde per altri motivi resta l’ultimo contenuto buono.
                Se il sito non risponde o più della metà delle pagine fallisce, non viene modificato nulla e l’esecuzione è segnata “da verificare”.
                Documenti, FAQ e testi caricati a mano non vengono mai toccati; i clienti in pausa vengono saltati.
              </div>
            </div>
            {f.crawl_rps !== undefined && (
              <div className="field"><label className="label" htmlFor="crawl-rps">Richieste al secondo verso il sito</label>
                <input id="crawl-rps" className="input mono" type="number" min="0.1" max="10" step="0.1" style={{ maxWidth: 140 }} value={f.crawl_rps} onChange={(e) => set('crawl_rps', e.target.value)} />
                <div className="hint">Ritmo gentile durante il crawl (1 = una pagina al secondo). Se il sito rallenta o blocca, il crawler rallenta da solo e riprova.</div>
              </div>
            )}
            <div className="row between wrap">
              <span className="small secondary">
                Ultimo aggiornamento automatico: {client.last_recrawl_at ? fmtDateTime(client.last_recrawl_at) : 'mai'}
                {client.last_recrawl_status ? <> · <StatusBadge status={client.last_recrawl_status === 'error' ? 'failed' : client.last_recrawl_status} /></> : null}
              </span>
              <button className="btn sm" disabled={!client.domain} onClick={recrawlNow}>Esegui ora</button>
            </div>
            {['error', 'review'].includes(client.last_recrawl_status) && client.last_recrawl_error && <div className="hint" style={{ color: client.last_recrawl_status === 'error' ? 'var(--danger)' : 'var(--yellow)' }}>{client.last_recrawl_error}</div>}
          </div>
          <div className="card">
            <div className="card-title">Report periodici</div>
            <div className="grid2">
              <div className="field"><label className="label">Cadenza</label>
                <select className="select" value={f.report_frequency} onChange={(e) => set('report_frequency', e.target.value)}>
                  <option value="none">Nessuna (solo manuale)</option><option value="monthly">Mensile (il 1° del mese)</option><option value="quarterly">Trimestrale (a fine trimestre)</option><option value="semiannual">Semestrale (a fine semestre)</option><option value="annual">Annuale (a fine anno)</option><option value="weekly">Settimanale (lunedì)</option><option value="biweekly">Ogni 2 settimane</option>
                </select></div>
              <div className="field"><label className="label">Invio</label>
                <select className="select" value={f.report_auto_send ? '1' : '0'} onChange={(e) => set('report_auto_send', e.target.value === '1')}>
                  <option value="0">Dopo mia approvazione</option><option value="1">Automatico</option>
                </select></div>
            </div>
            <div className="field"><label className="label">Destinatari (separati da virgola)</label><input className="input mono" placeholder="direzione@cliente.ch, marketing@cliente.ch" value={f.report_recipients} onChange={(e) => set('report_recipients', e.target.value)} /></div>
            <div className="hint" style={{ marginTop: -4, marginBottom: 10 }}>A fine periodo il report viene creato in bozza nella pagina Report; con “Invio automatico” parte subito ai destinatari.</div>
            <ReportLayout settings={f.report_settings} onChange={(v) => set('report_settings', v)} />
            <ReportBrand client={client} brand={f.report_brand} onChange={(b) => set('report_brand', b)} setToast={setToast} />
          </div>
        </div>
      </div>
    </div>
  )
}

const SECTION_IDS = ['cover', 'index', 'intro', 'numbers', 'themes', 'faq', 'quality', 'examples', 'conclusions']
const SECTION_LABEL = {
  cover: 'Copertina', index: 'Indice', intro: 'Introduzione', numbers: 'Numero di conversazioni', themes: 'Temi delle conversazioni',
  faq: 'Domande più frequenti', quality: 'Qualità e lacune', examples: 'Esempi di conversazioni', conclusions: 'Conclusioni e priorità',
}
function sectionsForm(saved) {
  const list = (Array.isArray(saved) ? saved : []).filter((x) => SECTION_IDS.includes(x?.id)).map((x) => ({ id: x.id, enabled: x.enabled !== false }))
  // a section added later (examples) goes where it belongs in the default order
  SECTION_IDS.forEach((id, k) => {
    if (list.some((x) => x.id === id)) return
    const after = SECTION_IDS.slice(k + 1).map((x) => list.findIndex((y) => y.id === x)).filter((i) => i >= 0)
    list.splice(after.length ? Math.min(...after) : list.length, 0, { id, enabled: true })
  })
  return list
}
function brandForm(rb) {
  const b = rb || {}
  const logos = Array.isArray(b.logos) ? b.logos : b.logo_url ? [{ url: b.logo_url, role: 'client', cover: true, footer: true }] : []
  return { color: b.color || '', cover_url: b.cover_url || '', logos, use_org_manager: b.use_org_manager !== false }
}

/** Format and sections of the report (wa_clients.report_settings, migration 0021). */
function ReportLayout({ settings, onChange }) {
  if (!settings) return <div className="hint">Esegui la migrazione 0021 per scegliere formato e sezioni del report.</div>
  const secs = settings.sections
  const move = (i, d) => { const n = [...secs]; const j = i + d; if (j < 0 || j >= n.length) return; [n[i], n[j]] = [n[j], n[i]]; onChange({ ...settings, sections: n }) }
  const toggle = (i) => onChange({ ...settings, sections: secs.map((x, j) => (j === i ? { ...x, enabled: !x.enabled } : x)) })
  const format = settings.layout === 'portrait' ? 'portrait' : settings.aspect === '4:3' ? '4:3' : '16:9'
  return (
    <>
      <div className="field">
        <label className="label" htmlFor="report-format">Formato del PDF</label>
        <select id="report-format" className="select" value={format} onChange={(e) => onChange({ ...settings, layout: e.target.value === 'portrait' ? 'portrait' : 'landscape', aspect: e.target.value === '4:3' ? '4:3' : '16:9' })}>
          <option value="16:9">Presentazione orizzontale 16:9 (una sezione per pagina)</option>
          <option value="4:3">Presentazione orizzontale 4:3 (una sezione per pagina)</option>
          <option value="portrait">Documento verticale A4 (più compatto)</option>
        </select>
      </div>
      <div className="field">
        <span className="label">Sezioni del report</span>
        <ul className="report-sections" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {secs.map((x, i) => (
            <li key={x.id} className="row" style={{ gap: 8, padding: '4px 0', borderBottom: '1px solid var(--border)' }}>
              <label className="row" style={{ gap: 8, flex: 1, cursor: 'pointer' }}>
                <input type="checkbox" className="checkbox" checked={x.enabled} onChange={() => toggle(i)} />
                <span className="small" style={{ opacity: x.enabled ? 1 : 0.55 }}>{SECTION_LABEL[x.id]}</span>
              </label>
              <button type="button" className="btn sm ghost" aria-label={`Sposta su ${SECTION_LABEL[x.id]}`} disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
              <button type="button" className="btn sm ghost" aria-label={`Sposta giù ${SECTION_LABEL[x.id]}`} disabled={i === secs.length - 1} onClick={() => move(i, 1)}>↓</button>
            </li>
          ))}
        </ul>
        <div className="hint">Una sezione senza dati nel periodo (per esempio i paesi o i temi) viene omessa da sola. Gli esempi di conversazioni vengono proposti in automatico e compaiono solo dopo la tua approvazione nella pagina Report.</div>
      </div>
    </>
  )
}

/**
 * Look of the report PDF and email (wa_clients.report_brand, migrations 0020 / 0021): the client's logos with their
 * role and position (cover, footer of every page), main colour, optional cover image; the service manager's logo comes
 * from the organisation (Team → Gestore del servizio) unless turned off here. PNG or JPG (what a PDF can embed),
 * stored in the public avatars bucket.
 */
function ReportBrand({ client, brand, onChange, setToast }) {
  const [uploading, setUploading] = useState(null)
  if (!brand) return <div className="hint">Esegui la migrazione 0020 per usare loghi e colore del cliente nei report PDF.</div>
  const color = /^#[0-9a-f]{6}$/i.test(brand.color || '') ? brand.color : ''
  const logos = brand.logos || []
  const upload = async (file, kind) => {
    if (!file) return null
    if (!['image/png', 'image/jpeg'].includes(file.type)) { setToast('Serve un’immagine PNG o JPG (anche con sfondo trasparente)'); return null }
    if (file.size > 2 * 1024 * 1024) { setToast('Immagine troppo grande (max 2 MB)'); return null }
    setUploading(kind)
    const path = `${client.id}/report-${kind}-${Date.now()}.${file.type === 'image/png' ? 'png' : 'jpg'}`
    const { error } = await supabase.storage.from('wa-avatars').upload(path, file, { contentType: file.type, cacheControl: '31536000', upsert: false })
    setUploading(null)
    if (error) { setToast(`Caricamento non riuscito: ${error.message}`); return null }
    setToast('Immagine caricata: ricorda di salvare')
    return supabase.storage.from('wa-avatars').getPublicUrl(path).data.publicUrl
  }
  const addLogo = async (e) => {
    const f = e.target.files?.[0]; e.target.value = ''
    const url = await upload(f, 'logo')
    if (url) onChange({ ...brand, logos: [...logos, { url, role: logos.some((l) => l.role === 'client') ? 'other' : 'client', cover: true, footer: true }] })
  }
  const setLogo = (i, patch) => onChange({ ...brand, logos: logos.map((l, j) => (j === i ? { ...l, ...patch } : l)) })
  const pickCover = async (e) => { const f = e.target.files?.[0]; e.target.value = ''; const url = await upload(f, 'cover'); if (url) onChange({ ...brand, cover_url: url }) }
  return (
    <div className="field" style={{ marginTop: 6 }}>
      <span className="label">Loghi e aspetto del report (PDF ed email)</span>
      {logos.map((l, i) => (
        <div key={l.url} className="row wrap" style={{ gap: 10, alignItems: 'center', padding: '6px 0', borderBottom: '1px solid var(--border)' }}>
          <div style={{ width: 120, height: 44, border: '1px solid var(--border)', borderRadius: 8, display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#fff' }}>
            <img src={l.url} alt="" style={{ maxWidth: 108, maxHeight: 36 }} />
          </div>
          <select className="select" style={{ width: 'auto' }} aria-label="Di chi è il logo" value={l.role} onChange={(e) => setLogo(i, { role: e.target.value })}>
            <option value="client">Cliente</option><option value="manager">Gestore del servizio</option><option value="other">Altro (partner, ente)</option>
          </select>
          <label className="row small" style={{ gap: 4 }}><input type="checkbox" className="checkbox" checked={l.cover !== false} onChange={(e) => setLogo(i, { cover: e.target.checked })} /> copertina</label>
          <label className="row small" style={{ gap: 4 }}><input type="checkbox" className="checkbox" checked={l.footer !== false} onChange={(e) => setLogo(i, { footer: e.target.checked })} /> piè di pagina</label>
          <button type="button" className="btn sm ghost" onClick={() => onChange({ ...brand, logos: logos.filter((_, j) => j !== i) })}>Togli</button>
        </div>
      ))}
      <div className="row wrap" style={{ gap: 10, alignItems: 'center', marginTop: 8 }}>
        {logos.length < 4 && (
          <label className="btn sm" style={{ cursor: 'pointer' }}>
            {uploading === 'logo' ? 'Caricamento…' : 'Aggiungi logo'}
            <input type="file" accept="image/png,image/jpeg" hidden onChange={addLogo} disabled={!!uploading} />
          </label>
        )}
        <label className="btn sm" style={{ cursor: 'pointer' }}>
          {uploading === 'cover' ? 'Caricamento…' : brand.cover_url ? 'Cambia immagine di copertina' : 'Immagine di copertina'}
          <input type="file" accept="image/png,image/jpeg" hidden onChange={pickCover} disabled={!!uploading} />
        </label>
        {brand.cover_url && <><img src={brand.cover_url} alt="Immagine di copertina" style={{ height: 36, borderRadius: 6 }} /><button type="button" className="btn sm ghost" onClick={() => onChange({ ...brand, cover_url: '' })}>Togli immagine</button></>}
        <label className="row small" style={{ gap: 6, alignItems: 'center' }}>
          Colore principale
          <input type="color" value={color || '#07766F'} onChange={(e) => onChange({ ...brand, color: e.target.value })} aria-label="Colore principale del report" style={{ width: 40, height: 28, padding: 0, border: '1px solid var(--border)', borderRadius: 6, background: 'none' }} />
        </label>
        {color && <button type="button" className="btn sm ghost" onClick={() => onChange({ ...brand, color: '' })}>Colore Sardesk</button>}
      </div>
      <label className="row small" style={{ gap: 6, marginTop: 8 }}>
        <input type="checkbox" className="checkbox" checked={brand.use_org_manager !== false} onChange={(e) => onChange({ ...brand, use_org_manager: e.target.checked })} />
        Usa il logo e il nome del gestore del servizio impostati per l’organizzazione (Team → Gestore del servizio), se qui non c’è un logo “Gestore”
      </label>
      <div className="hint">Loghi e immagine: PNG o JPG fino a 2 MB, anche con sfondo trasparente; i loghi orizzontali rendono meglio. Senza loghi e colore il report usa il marchio Sardesk. Un colore molto chiaro viene usato solo per barre e filetti, mai per il testo.</div>
    </div>
  )
}

/** How to put the assistant on the client's site (moved here from the Panoramica). */
function InstallCard({ client, setToast }) {
  const embed = widgetSnippet(client.slug)
  const copy = async () => { try { await navigator.clipboard.writeText(embed); setToast('Codice copiato') } catch { setToast('Copia non riuscita: seleziona il testo e copialo') } }
  const ref = useRef(null)
  // reached from "Da vedere" (…/settings#installazione): bring the card into view
  useEffect(() => { if (window.location.hash === '#installazione') ref.current?.scrollIntoView({ block: 'start' }) }, [])
  return (
    <div className="card" id="installazione" ref={ref} style={{ scrollMarginTop: 90 }}>
      <div className="card-title">Installazione nel sito</div>
      <p className="card-sub">Inserisci questo codice prima di <span className="mono">&lt;/body&gt;</span> in ogni pagina del sito. Funziona su qualsiasi sito, a meno che tu non limiti i domini in “Domini autorizzati”, più sotto.</p>
      <div className="code">{embed}</div>
      <div className="row wrap" style={{ marginTop: 12 }}>
        <button type="button" className="btn sm" onClick={copy}>Copia il codice</button>
        <a className="btn sm ghost" href={standaloneUrl(client.slug)} target="_blank" rel="noopener">Apri la pagina chat</a>
      </div>
    </div>
  )
}
