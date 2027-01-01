import { useContext, useEffect, useState } from 'react'
import { LANGS as REPORT_LANGS } from '../../lib/lang'
import { Link, UNSAFE_NavigationContext, useNavigate } from 'react-router-dom'
import { supabase, callCrawler } from '../../lib/supabase'
import { fmtDateTime } from '../../lib/utils'
import { instructionConflicts } from '../../lib/instructions'
import Appearance, { siteToast } from './Appearance'
import { SiteUpdate } from '../../components/SiteStyle'
import { resolveAvatar } from '../../../widget/avatars.js'
import { DEFAULT_DISCLAIMER } from '../../../widget/chat-ui.js'
import { StatusBadge, Toast, useToast, Modal } from '../../components/ui'
import { JobMessage } from '../../components/CrawlErrors'
import { DangerZone } from './DeleteClient'
import ClientAvatar, { AVATAR_COLS } from '../../components/ClientAvatar'
import { useAuth } from '../../lib/auth'
import { MODELS, modelKey, supportsTemperature, LANGS, SPEEDS, modelSpeed, DEFAULT_MODEL, modelLabel } from '../../lib/models'
import { useFeatures, REPORT_EMAIL } from '../../lib/features'
import { SurfaceLook, useSiteSuggestions } from '../../components/BrandPicker'
import { portalAdmin } from '../../lib/portal'
import {
  addToKit, fillOnWhite, inUse, followerImages, kitOf, loadKitLogos, mergeKits, reportLook, reportWith, saveImage, saveKit, saveReportBrand, textOnWhite, writeKit,
} from '../../lib/brandKit'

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

// open sections of each client's settings, for this browser tab until a reload
const openSections = new Map()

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
    widget: {
      color: '#1D1D1F', title: 'Assistente', welcome: 'Ciao! Come posso aiutarti?', suggestions: [], position: 'right', avatar_url: '', lead_capture: 'off', lead_fields: ['name', 'email'],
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
    ...(client.brand_kit !== undefined ? { brand_kit: kitOf(client) } : {}), // migration 0039
    ...(client.report_settings !== undefined ? { report_settings: { layout: 'landscape', aspect: '16:9', ...(client.report_settings || {}), sections: sectionsForm(client.report_settings?.sections) } } : {}), // 0021
    rate_limit_per_hour: client.rate_limit_per_hour ?? 60,
    status: client.status,
  })
  // the saved values, to show which sections have unsaved changes
  const [base, setBase] = useState(f)
  // open sections: none, or only the one a link points to (…/settings#installazione, #report); on a phone one at a time
  // coming back from another tab: the sections that were open stay open (the page scrolls back to where it was)
  const [open, setOpen] = useState(() => new Set(SECTION_TITLE[window.location.hash.slice(1)] ? [window.location.hash.slice(1)] : openSections.get(client.id) || []))
  const [seen, setSeen] = useState(() => new Set(open))
  useEffect(() => { openSections.set(client.id, [...open]) }, [open, client.id])
  const navigate = useNavigate()
  useEffect(() => {
    const id = window.location.hash.slice(1)
    // installation and channels moved to Integrazioni: old links still land in the right place
    if (MOVED[id]) { navigate(`/clients/${client.id}/integrations${MOVED[id]}`, { replace: true }); return }
    if (SECTION_TITLE[id]) document.getElementById(id)?.scrollIntoView({ block: 'start' })
  }, [])
  const toggle = (id) => {
    const narrow = window.matchMedia(narrowQuery).matches
    setOpen((prev) => {
      if (prev.has(id)) { const n = new Set(prev); n.delete(id); return n }
      return narrow ? new Set([id]) : new Set([...prev, id])
    })
    setSeen((prev) => new Set([...prev, id]))
    // on a phone the section above closes: bring the one just opened to the top
    if (narrow) requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ block: 'start' }))
  }
  const [toast, setToast] = useToast()
  const [busy, setBusy] = useState(false)
  const set = (k, v) => setF({ ...f, [k]: v })
  const { isOrgAdmin } = useAuth()
  // the organisation's manager defaults for new clients (wa_organizations.report_brand): null = not loaded / none
  const [orgDefault, setOrgDefault] = useState(null)
  const [asDefault, setAsDefault] = useState(false)
  useEffect(() => {
    if (!client.org_id || client.report_brand === undefined) return
    supabase.from('wa_organizations').select('report_brand').eq('id', client.org_id).maybeSingle().then(({ data, error }) => {
      if (error) return
      const d = data?.report_brand || {}
      setOrgDefault(d)
      // before migration 0030 a client has no manager of its own and its reports use the organisation's: show those
      const fill = (prev) => (prev.report_brand && !prev.report_brand.managerOwn ? { ...prev, report_brand: { ...prev.report_brand, manager: managerForm({ ...prev.report_brand.manager, ...d }) } } : prev)
      setF(fill); setBase(fill)
    })
  }, [client.org_id])
  const setW = (k, v) => setF({ ...f, widget: { ...f.widget, [k]: v } })
  const patchW = (patch) => setF((prev) => ({ ...prev, widget: { ...prev.widget, ...patch } }))
  // logos and colours of the site as suggestions: read once in the background when there are none yet (nothing in use
  // changes), and "Aggiorna dal sito" (Aspetto and Report) to read again and choose what to apply and where
  const keep = inUse({ widget: f.widget, report_brand: f.report_brand }, f.brand_kit)
  const reading = useSiteSuggestions(client, f.brand_kit, (k) => setF((x) => ({ ...x, brand_kit: x.brand_kit ? mergeKits(x.brand_kit, k, keep) : k })), keep)
  const onBrand = (b) => setF((x) => ({
    ...x,
    ...(b.brand_kit && x.brand_kit !== undefined ? { brand_kit: mergeKits(b.brand_kit, x.brand_kit, keep) } : {}),
    ...(b.report && x.report_brand ? { report_brand: reportWith(x.report_brand, b.report) } : {}),
    ...(b.portal ? { _portal: b.portal } : {}),
  }))
  const siteButton = f.brand_kit ? (
    <SiteUpdate client={client} kit={f.brand_kit} widget={f.widget} reading={reading} keep={keep}
      onApply={(patch, brand) => { if (Object.keys(patch).length) patchW(patch); onBrand(brand); setToast(siteToast(patch, brand)) }} />
  ) : null

  // first the images (logos composed here, the report's and the portal's while they follow the assistant), then the rest
  const save = async () => {
    setBusy(true)
    let g
    try { g = await prepareBrand(client.id, f, base) } catch (e) { setBusy(false); return setToast(`Immagini non salvate: ${e.message}. Riprova.`) }
    setF(g)
    return saveWith(g)
  }
  const saveWith = async (f) => {
    const snap = f
    const domain = f.domain.trim()
    const payload = {
      ...f,
      // the crawler and the widget domain lock need a full URL: "www.site.it" → "https://www.site.it"
      domain: domain && !/^https?:\/\//i.test(domain) ? `https://${domain}` : domain,
      report_recipients: f.report_recipients.split(',').map((s) => s.trim()).filter(Boolean),
      ...(f.report_brand ? { report_brand: {
        // follows the assistant's look (migration 0039): its colour and logo come with each change of the chat
        ...(f.report_brand.follow ? { follow: true } : {}),
        ...(/^#[0-9a-f]{6}$/i.test(f.report_brand.color || '') ? { color: f.report_brand.color } : {}),
        logos: (f.report_brand.logos || []).filter((l) => l.url).slice(0, 4),
        ...(f.report_brand.cover_url ? {
          cover_url: f.report_brand.cover_url,
          cover_fit: f.report_brand.cover_fit === 'cover' ? 'cover' : 'contain',
          ...(f.report_brand.cover_fit === 'cover' ? { cover_focus: f.report_brand.cover_focus || 'center' } : {}),
          cover_bg: f.report_brand.cover_bg === 'blur' && f.report_brand.cover_blur_url ? 'blur' : 'color',
          ...(f.report_brand.cover_blur_url ? { cover_blur_url: f.report_brand.cover_blur_url } : {}),
        } : {}),
        use_org_manager: f.report_brand.use_org_manager !== false,
        // the client's own service manager (migration 0030); written once it has one or something is filled in
        ...(f.report_brand.managerOwn || Object.keys(cleanManager(f.report_brand.manager)).length ? { manager: cleanManager(f.report_brand.manager) } : {}),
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
    delete payload.brand_kit; delete payload._portal
    const { error } = await supabase.from('wa_clients').update(payload).eq('id', client.id)
    if (error) { setBusy(false); return setToast(error.message) }
    // the brand kit apart (a database without migration 0039 saves the rest), merged with the saved one: another page
    // (the portal) may have added logos meanwhile
    let kitNote = ''
    if (f.brand_kit) {
      const { data: cur } = await supabase.from('wa_clients').select('brand_kit').eq('id', client.id).maybeSingle()
      if (!(await writeKit(client.id, mergeKits(f.brand_kit, cur?.brand_kit, inUse({ widget: f.widget, report_brand: f.report_brand }, f.brand_kit))))) kitNote = ' (loghi e colori trovati non salvati: esegui la migrazione 0039_brand_kit.sql)'
    }
    if (f._portal) {
      try { await applyPortal(client.id, f._portal) } catch (e) { kitNote += ` · portale non aggiornato: ${e.message}` }
    }
    const fresh = { ...snap, _portal: undefined }
    setF((x) => ({ ...x, _portal: undefined }))
    setBase(fresh)
    if (asDefault && f.report_brand && client.org_id) {
      const d = cleanManager(f.report_brand.manager)
      const { error: e2 } = await supabase.from('wa_organizations').update({ report_brand: d }).eq('id', client.org_id)
      setBusy(false)
      if (e2) return setToast(`Impostazioni salvate, ma non i dati predefiniti per i nuovi clienti: ${e2.message}`)
      setOrgDefault(d); setAsDefault(false)
      setToast('Impostazioni salvate; i nuovi clienti partiranno con questo gestore del servizio'); return reload()
    }
    setBusy(false)
    setToast(`Impostazioni salvate${kitNote}`); reload()
  }

  const recrawlNow = async () => {
    try { await callCrawler('/recrawl', { client_id: client.id }); setToast('Aggiornamento avviato: segui l’avanzamento nella pagina Crawling') } catch { setToast('Non sono riuscito ad avviare l’aggiornamento: il servizio di lettura non risponde. Riprova tra qualche minuto.') }
  }

  // Inbox / Lead platform flags (src/lib/features.js): when off, handoff, escalation and lead capture are hidden and
  // ignored everywhere (the saved values stay, for when the functions come back)
  const handoff = features.inbox && f.widget.human_handoff === true
  const conflicts = instructionConflicts(f.instructions, handoff)


  const dirty = Object.fromEntries(SECTIONS.map(([id]) => [id, sectionDirty(id, f, base) || (id === 'report' && asDefault)]))
  const anyDirty = Object.values(dirty).some(Boolean) || f.status !== base.status
  useLeaveGuard(anyDirty)
  const sec = (id) => ({ id, title: SECTION_TITLE[id], open: open.has(id), seen: seen.has(id), dirty: dirty[id], onToggle: () => toggle(id) })
  const freq = { none: 'spento', daily: 'giornaliero', weekly: 'settimanale', monthly: 'mensile' }
  const recipients = f.report_recipients.split(',').map((s) => s.trim()).filter(Boolean).length

  return (
    <div className="col settings-page" style={{ gap: 12 }}>
      <Toast msg={toast} />
      <div className="sticky-actions set-save row between">
        <h2 style={{ fontSize: 'var(--fs-h3)' }}>Impostazioni</h2>
        <div className="row">
          {anyDirty && <span className="small set-unsaved" role="status"><span className="set-dirty" aria-hidden="true" />Modifiche non salvate</span>}
          <select className="select" style={{ width: 140 }} aria-label="Stato dell’assistente" value={f.status} onChange={(e) => set('status', e.target.value)}>
            <option value="ready">Attivo</option><option value="paused">In pausa</option><option value="new">Nuovo</option>
          </select>
          <button className="btn primary" disabled={busy} onClick={save}>{busy ? 'Salvataggio…' : 'Salva tutto'}</button>
        </div>
      </div>
      <p className="small secondary set-moved">Qui c’è l’assistente: cosa sa, come parla, come appare, in che lingua. Sito, Telegram, WhatsApp e Google Calendar sono in <Link to={`/clients/${client.id}/integrations`}>Integrazioni</Link>.</p>

      <Section {...sec('generale')} summary={[f.name || 'Senza nome', (f.domain || '').replace(/^https?:\/\//, '').replace(/\/$/, '') || null, features.inbox ? `Operatore: ${handoff ? 'attivo' : 'spento'}` : null, `Limite: ${f.rate_limit_per_hour} messaggi all’ora`].filter(Boolean).join(' · ')}>
        <div className="grid2">
          <div className="field"><label className="label">Nome</label><input className="input" value={f.name} onChange={(e) => set('name', e.target.value)} /></div>
          <div className="field"><label className="label">Sito principale</label><input className="input mono" value={f.domain} onChange={(e) => set('domain', e.target.value)} /></div>
          <div className="field"><label className="label">Slug</label><input className="input mono" value={f.slug} onChange={(e) => set('slug', e.target.value)} /></div>
        </div>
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
        {features.leads && <div className="field"><label className="label">Raccolta lead</label>
          <select className="select" value={f.widget.lead_capture} onChange={(e) => setW('lead_capture', e.target.value)}>
            <option value="off">Disattivata</option><option value="before">Prima di iniziare la chat</option>
            <option value="after" disabled={!handoff}>Dopo il primo scambio{handoff ? '' : ' (richiede passaggio a operatore)'}</option>
          </select>
          <div className="hint">{handoff ? 'Il modulo chiede nome ed email al visitatore.' : 'Con il passaggio a operatore spento, l’assistente non chiede mai i contatti di sua iniziativa: resta solo il modulo facoltativo prima della chat.'}</div>
          {!handoff && ['after', 'escalation'].includes(f.widget.lead_capture) && <div className="hint" style={{ color: 'var(--danger)' }}>L’opzione salvata non è attiva finché il passaggio a operatore è spento.</div>}
        </div>}
        <div className="field"><label className="label">Limite messaggi per visitatore / ora</label><input className="input mono" type="number" style={{ maxWidth: 160 }} value={f.rate_limit_per_hour} onChange={(e) => set('rate_limit_per_hour', e.target.value)} /></div>
      </Section>

      <Section {...sec('intelligenza-artificiale')} summary={`Modello: ${modelLabel(f.model)} · Lingua: ${(LANGS.find((l) => l.id === f.language)?.label || f.language).toLowerCase()}`}>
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
          <div className="field"><label className="label">Soglia di confidenza (0–1)</label><input className="input mono" type="number" step="0.05" min="0" max="1" value={f.confidence_threshold} onChange={(e) => set('confidence_threshold', e.target.value)} />
            <div className="hint">Sotto questa similarità il bot dichiara di non avere l’informazione invece di inventare{handoff ? ' e propone il passaggio a un operatore' : ' e, se serve, indica i contatti ufficiali della struttura'}. 0.35 è un buon punto di partenza.</div></div>
        </div>
        <div className="field">
          <label className="label">Istruzioni per l’assistente (descrizione)</label>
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
      </Section>

      <Section {...sec('aspetto')} summary={<><span className="set-swatch" style={{ background: /^#[0-9a-f]{3,8}$/i.test(f.widget.color || '') ? f.widget.color : 'transparent' }} aria-hidden="true" />{`Nome: ${f.widget.title || '—'} · Tema: ${{ auto: 'automatico', light: 'chiaro', dark: 'scuro' }[f.widget.theme || 'auto'] || 'automatico'} · Pallino a ${f.widget.position === 'left' ? 'sinistra' : 'destra'}`}</>}>
        <Appearance client={client} widget={f.widget} setWidget={patchW} setToast={setToast} bare
          kit={f.brand_kit} setKit={f.brand_kit ? (k) => setF((x) => ({ ...x, brand_kit: k })) : null}
          onBrand={onBrand} reading={reading} keep={keep} />
      </Section>

      <Section {...sec('voce')} summary={`Vocali: ${f.widget.voice_input === true ? `sì, fino a ${f.widget.voice_max_seconds} secondi` : 'no'}`}>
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
      </Section>

      <Section {...sec('crawling')} summary={`Aggiornamento automatico: ${freq[f.recrawl_frequency] || f.recrawl_frequency} · Ultimo: ${client.last_recrawl_at ? fmtDateTime(client.last_recrawl_at) : 'mai'}`}>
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
        {['error', 'review'].includes(client.last_recrawl_status) && client.last_recrawl_error && <JobMessage msg={client.last_recrawl_error} className="hint" color={client.last_recrawl_status === 'error' ? 'var(--danger)' : 'var(--yellow)'} />}
      </Section>

      <Section {...sec('report')} summary={REPORT_EMAIL
        ? `Cadenza: ${REPORT_FREQ[f.report_frequency] || f.report_frequency} · ${recipients ? `${recipients} destinatar${recipients === 1 ? 'io' : 'i'}` : 'nessun destinatario'} · Invio ${f.report_auto_send ? 'automatico' : 'dopo approvazione'}`
        : `Cadenza: ${REPORT_FREQ[f.report_frequency] || f.report_frequency} · ${f.report_settings?.layout === 'portrait' ? 'PDF A4 verticale' : `PDF orizzontale ${f.report_settings?.aspect === '4:3' ? '4:3' : '16:9'}`}`}>
        <div className="grid2">
          <div className="field"><label className="label">Cadenza</label>
            <select className="select" value={f.report_frequency} onChange={(e) => set('report_frequency', e.target.value)}>
              <option value="none">Nessuna (solo manuale)</option><option value="monthly">Mensile (il 1° del mese)</option><option value="quarterly">Trimestrale (a fine trimestre)</option><option value="semiannual">Semestrale (a fine semestre)</option><option value="annual">Annuale (a fine anno)</option><option value="weekly">Settimanale (lunedì)</option><option value="biweekly">Ogni 2 settimane</option>
            </select></div>
          {/* sending by email is behind the internal switch REPORT_EMAIL (off for now): the saved values stay */}
          {REPORT_EMAIL && <div className="field"><label className="label">Invio</label>
            <select className="select" value={f.report_auto_send ? '1' : '0'} onChange={(e) => set('report_auto_send', e.target.value === '1')}>
              <option value="0">Dopo mia approvazione</option><option value="1">Automatico</option>
            </select></div>}
        </div>
        {REPORT_EMAIL && <div className="field"><label className="label">Destinatari (separati da virgola)</label><input className="input mono" placeholder="direzione@cliente.ch, marketing@cliente.ch" value={f.report_recipients} onChange={(e) => set('report_recipients', e.target.value)} /></div>}
        <div className="hint" style={{ marginTop: -4, marginBottom: 10 }}>{REPORT_EMAIL
          ? 'A fine periodo il report viene creato in bozza nella pagina Report; con “Invio automatico” parte subito ai destinatari.'
          : 'A fine periodo il report viene creato in bozza nella pagina Report: lo rivedi, lo approvi e scarichi il PDF.'}</div>
        <ReportLayout settings={f.report_settings} onChange={(v) => set('report_settings', v)} />
        {f.report_brand && (
          <ReportLookCard site={siteButton} kit={f.brand_kit} widget={f.widget} brand={f.report_brand} settings={f.report_settings} clientName={f.name}
            onChange={(v, add) => setF((x) => ({
              ...x,
              report_brand: reportWith(x.report_brand, v),
              ...(x.brand_kit ? { brand_kit: addToKit(x.brand_kit, add) } : {}),
            }))} />
        )}
        <ReportBrand client={client} brand={f.report_brand} onChange={(b) => set('report_brand', b)} setToast={setToast} settings={f.report_settings} clientName={f.name} hasKit={!!f.brand_kit} />
        <ReportManager client={client} brand={f.report_brand} onChange={(b) => set('report_brand', b)} setToast={setToast}
          orgDefault={orgDefault} canSetDefault={isOrgAdmin && !!client.org_id} asDefault={asDefault} setAsDefault={setAsDefault} />
      </Section>
      <DangerZone client={client} reload={reload} setToast={setToast} />
    </div>
  )
}

const SECTIONS = [
  ['generale', 'Generale'], ['intelligenza-artificiale', 'Intelligenza artificiale'],
  ['aspetto', 'Aspetto del widget'], ['voce', 'Messaggi vocali'], ['crawling', 'Crawling'], ['report', 'Report periodici'],
]
const SECTION_TITLE = Object.fromEntries(SECTIONS)
/** Sections that became integrations: …/settings#installazione → Integrazioni › Sul tuo sito. */
const MOVED = { installazione: '/sito', canali: '' }
const REPORT_FREQ = { none: 'solo manuale', monthly: 'mensile', quarterly: 'trimestrale', semiannual: 'semestrale', annual: 'annuale', weekly: 'settimanale', biweekly: 'ogni 2 settimane' }
// which form values each section holds ("w:" = inside widget); "aspetto" holds every other widget value
const SECTION_KEYS = {
  generale: ['name', 'domain', 'slug', 'escalation_email', 'w:human_handoff', 'rate_limit_per_hour', 'w:lead_capture', 'w:lead_fields'],
  'intelligenza-artificiale': ['model', 'language', 'timezone', 'temperature', 'confidence_threshold', 'instructions'],
  voce: ['w:voice_input', 'w:voice_max_seconds'],
  crawling: ['recrawl_frequency', 'crawl_rps'],
  report: ['report_frequency', 'report_auto_send', 'report_recipients', 'report_settings', 'report_brand'],
}
const OTHER_W = Object.values(SECTION_KEYS).flat().filter((k) => k.startsWith('w:')).map((k) => k.slice(2))
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
function sectionDirty(id, f, base) {
  if (id === 'aspetto') {
    const keys = new Set([...Object.keys(f.widget || {}), ...Object.keys(base.widget || {})].filter((k) => !OTHER_W.includes(k)))
    return [...keys].some((k) => !same(f.widget?.[k], base.widget?.[k]))
  }
  return SECTION_KEYS[id].some((k) => (k.startsWith('w:') ? !same(f.widget?.[k.slice(2)], base.widget?.[k.slice(2)]) : !same(f[k], base[k])))
}

/** One settings section: a button with title, unsaved-changes dot and (closed) a one-line summary; the body is built on
 *  first opening and then only hidden, so the live preview and unsaved values stay. */
function Section({ id, title, summary, open, seen, dirty, onToggle, children }) {
  return (
    <section className={`set-sec ${open ? 'open' : ''}`} id={id} aria-labelledby={`${id}-h`}>
      <h3 className="set-sec-h" id={`${id}-h`}>
        <button type="button" className="set-sec-btn" aria-expanded={open} aria-controls={`${id}-body`} onClick={onToggle}>
          <span className="set-sec-text">
            <span className="set-sec-title">{title}{dirty && <span className="set-dirty" title="Modifiche non salvate"><span className="sr-only"> (modifiche non salvate)</span></span>}</span>
            {!open && summary && <span className="set-sec-sum">{summary}</span>}
          </span>
          <svg className="set-sec-chev" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
        </button>
      </h3>
      <div id={`${id}-body`} className="set-sec-body" hidden={!open}>{(open || seen) && children}</div>
    </section>
  )
}

/** Asks before leaving with unsaved changes: closing or reloading the tab, and links / navigation inside the app. */
function useLeaveGuard(dirty) {
  const { navigator } = useContext(UNSAFE_NavigationContext)
  useEffect(() => {
    if (!dirty) return
    const onUnload = (e) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', onUnload)
    const { push, replace } = navigator
    const ask = (fn) => (...args) => { if (window.confirm('Ci sono modifiche non salvate nelle impostazioni. Vuoi uscire senza salvarle?')) fn.apply(navigator, args) }
    navigator.push = ask(push); navigator.replace = ask(replace)
    return () => { window.removeEventListener('beforeunload', onUnload); navigator.push = push; navigator.replace = replace }
  }, [dirty, navigator])
}

const narrowQuery = '(max-width: 700px)'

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
  const m = b.manager && typeof b.manager === 'object' ? b.manager : null
  return {
    color: b.color || '', cover_url: b.cover_url || '', logos,
    cover_fit: b.cover_fit === 'cover' ? 'cover' : 'contain', cover_focus: b.cover_focus || 'center',
    cover_bg: b.cover_bg === 'blur' ? 'blur' : 'color', cover_blur_url: b.cover_blur_url || '', use_org_manager: b.use_org_manager !== false,
    follow: b.follow === true,
    manager: managerForm(m), managerOwn: !!m,
  }
}
const MANAGER_FIELDS = [['name', 'Nome'], ['website', 'Sito'], ['email', 'Email di contatto'], ['logos', 'Loghi']]
const MAX_MANAGER_LOGOS = 4
/** The manager's logos, in order: the list, or the older single logo_url as the first and only one. */
const managerLogos = (m) => (Array.isArray(m?.logos) ? m.logos : m?.logo_url ? [m.logo_url] : []).filter((u) => typeof u === 'string' && u).slice(0, MAX_MANAGER_LOGOS)
function managerForm(m) {
  return { name: m?.name || '', website: m?.website || '', email: m?.email || '', logos: managerLogos(m) }
}
/** Only the filled-in manager fields, trimmed; logo_url (the first logo) is kept for older readers. */
function cleanManager(m) {
  const out = Object.fromEntries(['name', 'website', 'email'].map((k) => [k, String(m?.[k] || '').trim()]).filter(([, v]) => v))
  const logos = managerLogos(m)
  return logos.length ? { ...out, logos, logo_url: logos[0] } : out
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
        <label className="label" htmlFor="report-lang">Lingua del report</label>
        <select id="report-lang" className="select" value={REPORT_LANGS.some((l) => l.code === settings.lang) ? settings.lang : ''} onChange={(e) => onChange({ ...settings, lang: e.target.value || null })}>
          <option value="">Come l’assistente</option>
          {REPORT_LANGS.map((l) => <option key={l.code} value={l.code}>{l.name}</option>)}
        </select>
        <div className="hint">Testi, titoli, grafici, date e numeri del report e del PDF. “Come l’assistente”: la lingua impostata per l’assistente; se è su automatica, quella del titolare dell’organizzazione. Si può cambiare anche quando generi un report. Quelli già generati restano nella loro lingua.</div>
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
 * role and position (cover, footer of every page), main colour, optional cover image. The service manager is in
 * ReportManager below. PNG or JPG (what a PDF can embed), stored in the public avatars bucket.
 */
function ReportBrand({ client, brand, onChange, setToast, settings, clientName, hasKit }) {
  const [uploading, setUploading] = useState(null)
  if (!brand) return <div className="hint">Esegui la migrazione 0020 per usare loghi e colore del cliente nei report PDF.</div>
  const color = /^#[0-9a-f]{6}$/i.test(brand.color || '') ? brand.color : ''
  const logos = brand.logos || []
  const upload = async (file, kind, quiet = false) => {
    if (!file) return null
    if (!['image/png', 'image/jpeg'].includes(file.type)) { setToast('Serve un’immagine PNG o JPG (anche con sfondo trasparente)'); return null }
    if (file.size > 2 * 1024 * 1024) { setToast('Immagine troppo grande (max 2 MB)'); return null }
    setUploading(kind)
    const path = `${client.id}/report-${kind}-${Date.now()}.${file.type === 'image/png' ? 'png' : 'jpg'}`
    const { error } = await supabase.storage.from('wa-avatars').upload(path, file, { contentType: file.type, cacheControl: '31536000', upsert: false })
    setUploading(null)
    if (error) { setToast(`Caricamento non riuscito: ${error.message}`); return null }
    if (!quiet) setToast('Immagine caricata: ricorda di salvare')
    return supabase.storage.from('wa-avatars').getPublicUrl(path).data.publicUrl
  }
  const addLogo = async (e) => {
    const f = e.target.files?.[0]; e.target.value = ''
    const url = await upload(f, 'logo')
    if (url) onChange({ ...brand, logos: [...logos, { url, role: logos.some((l) => l.role === 'client') ? 'other' : 'client', cover: true, footer: true }] })
  }
  const setLogo = (i, patch) => onChange({ ...brand, logos: logos.map((l, j) => (j === i ? { ...l, ...patch } : l)), ...('url' in patch || 'role' in patch ? { follow: false } : {}) })
  // a new cover also gets its blurred copy right away (for "Adatta" with the blurred background)
  const pickCover = async (e) => {
    const f = e.target.files?.[0]; e.target.value = ''
    const url = await upload(f, 'cover')
    if (!url) return
    let blurUrl = ''
    try { blurUrl = (await upload(await makeBlur(f), 'coverblur', true)) || '' } catch { /* the colour background still works */ }
    onChange({ ...brand, cover_url: url, cover_blur_url: blurUrl, ...(!blurUrl && brand.cover_bg === 'blur' ? { cover_bg: 'color' } : {}) })
  }
  // an older cover without its blurred copy: made when that background is chosen
  const makeBlurFor = async () => {
    setUploading('coverblur')
    try {
      const url = await upload(await makeBlur(brand.cover_url), 'coverblur', true)
      if (url) onChange({ ...brand, cover_bg: 'blur', cover_blur_url: url })
    } catch { setToast('Non riesco a preparare la versione sfocata: resta il colore principale') }
    setUploading(null)
  }
  return (
    <div className="field" style={{ marginTop: 6 }}>
      <span className="label">{hasKit ? 'Altri loghi e immagine di copertina' : 'Loghi e aspetto del report (PDF ed email)'}</span>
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
          <button type="button" className="btn sm ghost" onClick={() => onChange({ ...brand, logos: logos.filter((_, j) => j !== i), ...(l.role === 'client' ? { follow: false } : {}) })}>Togli</button>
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
        {brand.cover_url && <><img src={brand.cover_url} alt="Immagine di copertina" style={{ height: 36, borderRadius: 6 }} /><button type="button" className="btn sm ghost" onClick={() => onChange({ ...brand, cover_url: '', cover_blur_url: '' })}>Togli immagine</button></>}
        {!hasKit && <label className="row small" style={{ gap: 6, alignItems: 'center' }}>
          Colore principale
          <input type="color" value={color || '#07766F'} onChange={(e) => onChange({ ...brand, color: e.target.value })} aria-label="Colore principale del report" style={{ width: 40, height: 28, padding: 0, border: '1px solid var(--border)', borderRadius: 6, background: 'none' }} />
        </label>}
        {color && <button type="button" className="btn sm ghost" onClick={() => onChange({ ...brand, color: '', follow: false })}>Colore WiSiAgent</button>}
      </div>
      <div className="hint">Loghi e immagine: PNG o JPG fino a 2 MB, anche con sfondo trasparente; i loghi orizzontali rendono meglio. Senza loghi e colore il report usa il marchio WiSiAgent. Un colore molto chiaro viene usato solo per barre e filetti, mai per il testo.</div>
      <CoverFit brand={brand} onChange={onChange} settings={settings} clientName={clientName} makeBlurFor={makeBlurFor} busy={uploading === 'coverblur'} />
    </div>
  )
}

const COVER_FOCUS = [['center', 'Centro'], ['top', 'Alto'], ['bottom', 'Basso'], ['left', 'Sinistra'], ['right', 'Destra']]
const FOCUS_CSS = { center: 'center', top: 'center top', bottom: 'center bottom', left: 'left center', right: 'right center' }

/** A small blurred copy of an image (JPG), to fill the room around a whole cover image. Shrinking to a few pixels and
 *  enlarging again blurs in every browser (canvas filters are not everywhere). */
async function makeBlur(source) {
  const blob = source instanceof Blob ? source : await fetch(source, { mode: 'cors' }).then((r) => { if (!r.ok) throw new Error('download'); return r.blob() })
  const bmp = await createImageBitmap(blob)
  const steps = [[16, 16 * bmp.height / bmp.width], [64, 64 * bmp.height / bmp.width], [480, 480 * bmp.height / bmp.width]]
  let prev = bmp
  for (const [w, h] of steps) {
    const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h))
    const ctx = c.getContext('2d'); ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(prev, 0, 0, c.width, c.height)
    prev = c
  }
  return await new Promise((res, rej) => prev.toBlob((b) => (b ? res(new File([b], 'cover-blur.jpg', { type: 'image/jpeg' })) : rej(new Error('blur'))), 'image/jpeg', 0.82))
}

/** How the cover image fits its space in the PDF, with a small live preview of the cover. */
function CoverFit({ brand, onChange, settings, clientName, makeBlurFor, busy }) {
  const fit = brand.cover_fit === 'cover' ? 'cover' : 'contain'
  const bg = brand.cover_bg === 'blur' ? 'blur' : 'color'
  return (
    <div className="cover-fit">
      {brand.cover_url && (
        <div className="cover-fit-controls">
          <fieldset className="apply-fieldset">
            <legend className="label">Immagine di copertina</legend>
            <div className="tabs" role="radiogroup" aria-label="Come adattare l’immagine di copertina">
              {[['contain', 'Adatta (immagine intera)'], ['cover', 'Riempi (può tagliare)']].map(([k, l]) => (
                <button key={k} type="button" role="radio" aria-checked={fit === k} className={`tab ${fit === k ? 'active' : ''}`} onClick={() => onChange({ ...brand, cover_fit: k })}>{l}</button>
              ))}
            </div>
          </fieldset>
          {fit === 'contain' ? (
            <div className="field">
              <label className="label" htmlFor="cover-bg">Intorno all’immagine</label>
              <select id="cover-bg" className="select" style={{ width: 'auto' }} value={bg} disabled={busy}
                onChange={(e) => (e.target.value === 'blur' && !brand.cover_blur_url ? makeBlurFor() : onChange({ ...brand, cover_bg: e.target.value }))}>
                <option value="color">Colore principale del report</option>
                <option value="blur">La stessa immagine, sfocata</option>
              </select>
              {busy && <div className="hint">Preparo la versione sfocata…</div>}
            </div>
          ) : (
            <div className="field">
              <label className="label" htmlFor="cover-focus">Parte da tenere in vista</label>
              <select id="cover-focus" className="select" style={{ width: 'auto' }} value={brand.cover_focus || 'center'} onChange={(e) => onChange({ ...brand, cover_focus: e.target.value })}>
                {COVER_FOCUS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
              <div className="hint">Il resto dell’immagine, sul lato opposto, può essere tagliato.</div>
            </div>
          )}
        </div>
      )}
      <CoverPreview brand={brand} settings={settings} clientName={clientName} />
    </div>
  )
}

/** The cover as the PDF draws it (same proportions as report-pdf-v2.ts), with stand-in lines for the text. */
function CoverPreview({ brand, settings, clientName }) {
  const portrait = settings?.layout === 'portrait'
  const [W, H] = portrait ? [595, 842] : settings?.aspect === '4:3' ? [800, 600] : [960, 540]
  const pw = portrait ? 170 : 280
  const k = pw / W
  const accent0 = /^#[0-9a-f]{6}$/i.test(brand.color || '') ? brand.color : '#C4261C'
  // as the PDF: bands in the colour (a very light one darkened to show), the name in it only when it reads on white
  const accent = fillOnWhite(accent0)
  const nameColor = textOnWhite(accent0)
  const img = brand.cover_url
  const fit = brand.cover_fit === 'cover' ? 'cover' : 'contain'
  const area = portrait ? { left: 0, top: 8 * k, width: pw, height: (H * 0.42 - 8) * k } : { left: W * 0.62 * k, top: 8 * k, width: W * 0.38 * k, height: (H - 8) * k }
  const coverLogos = (brand.logos || []).filter((l) => l.url && l.cover !== false).map((l) => l.url)
  const mLogos = brand.use_org_manager !== false && !(brand.logos || []).some((l) => l.role === 'manager') ? (brand.manager?.logos || []) : []
  const lh = (portrait ? 40 : 46) * k
  const cx = (portrait ? 50 : 64) * k
  return (
    <figure className="cover-preview" style={{ margin: 0 }}>
      <div className="cover-preview-page" style={{ width: pw, height: H * k, background: img ? '#fff' : '#F4F6FA' }} role="img"
        aria-label={`Anteprima della copertina (${portrait ? 'A4 verticale' : settings?.aspect === '4:3' ? '4:3' : '16:9'})`}>
        {img ? (
          <div className="cover-preview-area" style={{ ...area, background: fit === 'contain' && brand.cover_bg !== 'blur' ? accent : '#fff' }}>
            {fit === 'contain' && brand.cover_bg === 'blur' && <img src={brand.cover_blur_url || img} alt="" className="cover-preview-blur" />}
            <img src={img} alt="" style={{ objectFit: fit, objectPosition: fit === 'cover' ? FOCUS_CSS[brand.cover_focus || 'center'] : 'center' }} />
          </div>
        ) : !portrait && <div className="cover-preview-area" style={{ ...area, top: 0, height: H * k, background: accent, opacity: 0.12 }} />}
        <div style={{ position: 'absolute', left: 0, top: 0, width: '100%', height: 8 * k, background: accent }} />
        {[...coverLogos, ...mLogos].length > 0 && (
          <div className={`cover-preview-logos ${img && portrait ? 'plate' : ''}`} style={{ left: cx, top: 40 * k, height: lh, maxWidth: (portrait ? W : W * 0.62) * k - cx - 58 * k }}>
            {[...coverLogos, ...mLogos].map((u, i) => <img key={i} src={u} alt="" style={{ height: lh }} />)}
          </div>
        )}
        <div className="cover-preview-text" style={{ left: cx, top: (portrait ? H * 0.5 - 28 : H * 0.38 - 34) * k, width: ((portrait ? W : W * 0.62) - cx / k - 58) * k }}>
          <span style={{ fontSize: Math.max(6, (portrait ? 28 : 34) * k), color: '#0B1020' }}>Report Assistente Virtuale</span>
          <span style={{ fontSize: Math.max(6, (portrait ? 28 : 34) * k), color: nameColor }}>{clientName || 'Cliente'}</span>
          <i style={{ background: accent }} />
        </div>
      </div>
      <figcaption className="hint">Anteprima della copertina nel formato scelto. Testo e loghi restano sempre fuori dall’immagine o su un fondo bianco.</figcaption>
    </figure>
  )
}

/**
 * Who manages the service, in this client's reports (wa_clients.report_brand.manager, migration 0030): name, website,
 * contact email, logo, on the cover and in the footer of the PDF. Can be left out of this client's reports, copied to
 * other clients of the organisation (ApplyManager) and kept as the defaults for new clients (wa_organizations.report_brand).
 */
function ReportManager({ client, brand, onChange, setToast, orgDefault, canSetDefault, asDefault, setAsDefault }) {
  const [busy, setBusy] = useState(false)
  const [applying, setApplying] = useState(false)
  if (!brand) return null
  const m = brand.manager
  const show = brand.use_org_manager !== false
  const setM = (patch) => onChange({ ...brand, manager: { ...m, ...patch } })
  const logos = m.logos || []
  const setLogos = (l) => setM({ logos: l })
  // at = index to replace; undefined = add at the end
  const upload = async (e, at) => {
    const file = e.target.files?.[0]; e.target.value = ''
    if (!file) return
    if (!['image/png', 'image/jpeg'].includes(file.type)) return setToast('Serve un logo PNG o JPG (anche con sfondo trasparente)')
    if (file.size > 2 * 1024 * 1024) return setToast('Logo troppo grande (max 2 MB)')
    setBusy(true)
    const path = `${client.id}/report-manager-${Date.now()}.${file.type === 'image/png' ? 'png' : 'jpg'}`
    const { error } = await supabase.storage.from('wa-avatars').upload(path, file, { contentType: file.type, cacheControl: '31536000', upsert: false })
    setBusy(false)
    if (error) return setToast(`Caricamento non riuscito: ${error.message}`)
    const url = supabase.storage.from('wa-avatars').getPublicUrl(path).data.publicUrl
    setLogos(at === undefined ? [...logos, url].slice(0, MAX_MANAGER_LOGOS) : logos.map((u, i) => (i === at ? url : u)))
    setToast('Logo caricato: ricorda di salvare')
  }
  const mine = cleanManager(m)
  const def = orgDefault ? cleanManager(orgDefault) : null
  const same = def && JSON.stringify(def) === JSON.stringify(mine)
  return (
    <div className="field report-manager">
      <span className="label">Gestore del servizio nei report</span>
      <div className="hint" style={{ marginTop: 0, marginBottom: 10 }}>Chi gestisce l’assistente per questo cliente: nome e loghi vanno nella copertina e nel piè di pagina del PDF, sito ed email in fondo al report.</div>
      <label className="row small" style={{ gap: 6, marginBottom: 10 }}>
        <input type="checkbox" className="checkbox" checked={show} onChange={(e) => onChange({ ...brand, use_org_manager: e.target.checked })} />
        Mostra nome e loghi del gestore nei report di questo cliente
      </label>
      <fieldset disabled={!show} style={{ border: 0, padding: 0, margin: 0, opacity: show ? 1 : 0.55 }}>
        <div className="grid2">
          <div className="field"><label className="label" htmlFor="mb-name">Nome</label><input id="mb-name" className="input" value={m.name} onChange={(e) => setM({ name: e.target.value })} /></div>
          <div className="field"><label className="label" htmlFor="mb-web">Sito</label><input id="mb-web" className="input" placeholder="https://…" value={m.website} onChange={(e) => setM({ website: e.target.value })} /></div>
          <div className="field"><label className="label" htmlFor="mb-email">Email di contatto</label><input id="mb-email" className="input" type="email" value={m.email} onChange={(e) => setM({ email: e.target.value })} /></div>
        </div>
        <div className="field">
          <span className="label" id="mb-logos">Loghi del gestore <span className="secondary">({logos.length} di {MAX_MANAGER_LOGOS})</span></span>
          {logos.length > 0 && (
            <ol className="manager-logos" aria-labelledby="mb-logos">
              {logos.map((u, i) => (
                <li key={`${u}-${i}`}>
                  <span className="manager-logo-n" aria-hidden="true">{i + 1}</span>
                  <div className="logo-box"><img src={u} alt={`Logo ${i + 1} del gestore`} /></div>
                  <div className="row wrap manager-logo-actions">
                    <button type="button" className="btn sm ghost" aria-label={`Sposta prima il logo ${i + 1}`} disabled={i === 0} onClick={() => { const n = [...logos]; [n[i - 1], n[i]] = [n[i], n[i - 1]]; setLogos(n) }}>↑</button>
                    <button type="button" className="btn sm ghost" aria-label={`Sposta dopo il logo ${i + 1}`} disabled={i === logos.length - 1} onClick={() => { const n = [...logos]; [n[i + 1], n[i]] = [n[i], n[i + 1]]; setLogos(n) }}>↓</button>
                    <label className="btn sm" style={{ cursor: 'pointer' }}>Sostituisci<input type="file" accept="image/png,image/jpeg" hidden onChange={(e) => upload(e, i)} disabled={busy || !show} /></label>
                    <button type="button" className="btn sm ghost" onClick={() => setLogos(logos.filter((_, j) => j !== i))}>Togli</button>
                  </div>
                </li>
              ))}
            </ol>
          )}
          {logos.length < MAX_MANAGER_LOGOS && (
            <label className="btn sm" style={{ cursor: 'pointer', marginTop: logos.length ? 8 : 0 }}>{busy ? 'Caricamento…' : 'Aggiungi logo'}<input type="file" accept="image/png,image/jpeg" hidden onChange={(e) => upload(e)} disabled={busy || !show} /></label>
          )}
          <div className="hint">PNG o JPG fino a 2 MB, anche con sfondo trasparente. Nel PDF compaiono in quest’ordine, uno accanto all’altro, alla stessa altezza.</div>
        </div>
        {brand.logos?.some((l) => l.role === 'manager') && <div className="hint">Nei loghi qui sopra c’è già un logo “Gestore del servizio”: nel report si usa quello al posto di questi.</div>}
      </fieldset>
      {client.org_id && (
        <div className="report-manager-org">
          <button type="button" className="btn sm" onClick={() => setApplying(true)}>Applica ad altri clienti…</button>
          {canSetDefault && (
            <label className="row small" style={{ gap: 6, alignItems: 'flex-start' }}>
              <input type="checkbox" className="checkbox" checked={asDefault} onChange={(e) => setAsDefault(e.target.checked)} style={{ marginTop: 2 }} />
              <span>Usa questi dati per i nuovi clienti dell’organizzazione <span className="secondary">
                ({def === null ? 'si applica con Salva tutto' : same ? 'già così' : Object.keys(def).length ? `ora partono con ${def.name || 'un altro gestore'}` : 'ora partono senza gestore'}; vale con Salva tutto)
              </span></span>
            </label>
          )}
        </div>
      )}
      {applying && <ApplyManager client={client} manager={m} saved={brandForm(client.report_brand).manager} onClose={() => setApplying(false)} setToast={setToast} />}
    </div>
  )
}

/**
 * "Applica ad altri clienti": copies this client's manager (all of it or only some fields, such as the logo) to the
 * organisation's clients the user picks; a summary of what changes comes before the confirmation. Each client keeps
 * the rest of its report look. Clients the user cannot change are reported, not hidden.
 */
function ApplyManager({ client, manager, saved, onClose, setToast }) {
  const [others, setOthers] = useState(null)
  const [fields, setFields] = useState(() => Object.fromEntries(MANAGER_FIELDS.map(([k]) => [k, true])))
  const [picked, setPicked] = useState({})
  const [step, setStep] = useState('pick')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState([])
  const src = cleanManager(manager)
  useEffect(() => {
    let live = true
    Promise.all([
      supabase.from('wa_clients').select(`id,name,report_brand,${AVATAR_COLS}`).eq('org_id', client.org_id).neq('id', client.id).order('name'),
      supabase.from('wa_organizations').select('report_brand').eq('id', client.org_id).maybeSingle(),
    ]).then(([{ data, error }, { data: o }]) => {
      if (!live) return
      if (error) { setToast(`Non riesco a leggere i clienti: ${error.message}`); return onClose() }
      // a client without a manager of its own (before 0030) shows the organisation's, as its reports do
      setOthers((data || []).map((c) => ({ ...c, cur: cleanManager(c.report_brand?.manager || o?.report_brand || {}) })))
    })
    return () => { live = false }
  }, [client.id])
  const keys = MANAGER_FIELDS.map(([k]) => k).filter((k) => fields[k])
  const changesOf = (c) => keys.filter((k) => JSON.stringify(c.cur[k] || '') !== JSON.stringify(src[k] || ''))
  const rows = (others || []).map((c) => ({ ...c, changes: changesOf(c) }))
  const can = rows.filter((c) => c.changes.length)
  const chosen = can.filter((c) => picked[c.id])
  const allOn = can.length > 0 && chosen.length === can.length
  const unsaved = JSON.stringify(cleanManager(saved)) !== JSON.stringify(src)
  const label = (k) => MANAGER_FIELDS.find(([x]) => x === k)[1]
  const val = (k, v) => (k === 'logos'
    ? (v?.length ? <span className="apply-logos">{v.map((u, i) => <img key={i} src={u} alt={`logo ${i + 1}`} className="apply-logo" />)}</span> : <i>nessuno</i>)
    : v || <i>vuoto</i>)

  const apply = async () => {
    setBusy(true)
    const bad = []
    await Promise.all(chosen.map(async (c) => {
      const rb = c.report_brand || {}
      const next = { ...c.cur }
      for (const k of keys) { if (src[k]) next[k] = src[k]; else delete next[k] }
      if (next.logos?.length) next.logo_url = next.logos[0]; else delete next.logo_url
      const { data, error } = await supabase.from('wa_clients').update({ report_brand: { ...rb, manager: next } }).eq('id', c.id).select('id')
      if (error || !data?.length) bad.push(c.name)
    }))
    setBusy(false)
    if (bad.length) { setFailed(bad); setStep('done'); return }
    setToast(`Gestore del servizio applicato a ${chosen.length} ${chosen.length === 1 ? 'cliente' : 'clienti'}`); onClose()
  }

  return (
    <Modal open title="Applica ad altri clienti" onClose={busy ? undefined : onClose} width={620}>
      {others === null ? <p className="small secondary">Carico i clienti…</p> : step === 'done' ? (
        <>
          <div className="callout warn" role="alert">
            <div className="small">{chosen.length - failed.length > 0 ? `Applicato a ${chosen.length - failed.length} clienti. ` : ''}Non applicato a: {failed.join(', ')}. Probabilmente non hai i permessi per modificarli: chiedi a un amministratore dell’organizzazione.</div>
          </div>
          <div className="row" style={{ justifyContent: 'flex-end', marginTop: 14 }}><button className="btn primary" onClick={onClose}>Chiudi</button></div>
        </>
      ) : step === 'pick' ? (
        <>
          {unsaved && <div className="callout" role="note" style={{ marginBottom: 12 }}><div className="small">Copio i dati come li vedi ora. Per questo cliente valgono solo dopo <b>Salva tutto</b>.</div></div>}
          <fieldset className="apply-fieldset">
            <legend className="label">Cosa copiare</legend>
            <div className="row wrap" style={{ gap: 14 }}>
              {MANAGER_FIELDS.map(([k, l]) => (
                <label key={k} className="row small" style={{ gap: 6 }}>
                  <input type="checkbox" className="checkbox" checked={fields[k]} onChange={(e) => setFields({ ...fields, [k]: e.target.checked })} />
                  {l}{!src[k] && <span className="secondary"> ({k === 'logos' ? 'nessuno: li toglie' : 'vuoto: lo toglie'})</span>}
                </label>
              ))}
              <button type="button" className="btn sm ghost" onClick={() => setFields(Object.fromEntries(MANAGER_FIELDS.map(([k]) => [k, k === 'logos'])))}>Solo i loghi</button>
            </div>
          </fieldset>
          <fieldset className="apply-fieldset">
            <legend className="label">A quali clienti</legend>
            {rows.length === 0 ? <p className="small secondary">Non ci sono altri clienti nell’organizzazione.</p> : (
              <>
                <label className="row small apply-all">
                  <input type="checkbox" className="checkbox" checked={allOn} disabled={!can.length}
                    onChange={(e) => setPicked(e.target.checked ? Object.fromEntries(can.map((c) => [c.id, true])) : {})} />
                  <b>Tutti quelli da aggiornare ({can.length})</b>
                </label>
                <ul className="apply-list">
                  {rows.map((c) => (
                    <li key={c.id}>
                      <label className="row small" style={{ gap: 8, opacity: c.changes.length ? 1 : 0.6 }}>
                        <input type="checkbox" className="checkbox" disabled={!c.changes.length} checked={!!picked[c.id] && c.changes.length > 0}
                          onChange={(e) => setPicked({ ...picked, [c.id]: e.target.checked })} />
                        <ClientAvatar client={c} size={22} />
                        <span className="apply-name">{c.name}</span>
                        <span className="secondary">{c.changes.length ? `cambia: ${c.changes.map(label).join(', ').toLowerCase()}` : 'già uguale'}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </fieldset>
          <div className="row wrap" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
            <button className="btn ghost" onClick={onClose}>Annulla</button>
            <button className="btn primary" disabled={!chosen.length || !keys.length} onClick={() => setStep('review')}>Rivedi le modifiche ({chosen.length})</button>
          </div>
        </>
      ) : (
        <>
          <p className="small" style={{ marginTop: 0 }}>Ecco cosa cambia. Il resto dell’aspetto dei report di ogni cliente resta com’è.</p>
          <ul className="apply-review">
            {chosen.map((c) => (
              <li key={c.id}>
                <div className="apply-name"><b>{c.name}</b></div>
                <dl>
                  {c.changes.map((k) => (
                    <div key={k}><dt>{label(k)}</dt><dd><span className="apply-old">{val(k, c.cur[k])}</span> <span aria-hidden="true">→</span><span className="sr-only">diventa</span> {val(k, src[k])}</dd></div>
                  ))}
                </dl>
              </li>
            ))}
          </ul>
          <div className="row wrap" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
            <button className="btn ghost" disabled={busy} onClick={() => setStep('pick')}>Indietro</button>
            <button className="btn primary" disabled={busy} onClick={apply}>{busy ? 'Applico…' : `Applica a ${chosen.length} ${chosen.length === 1 ? 'cliente' : 'clienti'}`}</button>
          </div>
        </>
      )}
    </Modal>
  )
}

/** How to put the assistant on the client's site (moved here from the Panoramica). */

/**
 * Before saving: the images composed in the page become our copies (wa-avatars), and the report and the portal that
 * follow the assistant get its colour and the document version of its logo again when the chat's look changed (or
 * when "Usa lo stesso aspetto dell'assistente" was just chosen). Places customised by hand are left as they are.
 */
async function prepareBrand(clientId, f, base) {
  const out = { ...f }
  const hv = out.widget?.header_avatar
  if (String(hv?.url || '').startsWith('data:')) out.widget = { ...out.widget, header_avatar: { ...hv, url: await saveImage(clientId, hv.url, 'site-logo') } }
  const kit = out.brand_kit
  if (kit) {
    const changed = JSON.stringify(out.widget?.color) !== JSON.stringify(base.widget?.color) || JSON.stringify(out.widget?.header_avatar) !== JSON.stringify(base.widget?.header_avatar)
    const reportFollows = out.report_brand?.follow === true
    const reportNow = reportFollows && (changed || base.report_brand?.follow !== true)
    const portalNow = (kit.portal && changed) || out._portal?.follow === true
    if (reportNow || portalNow) {
      // a header image uploaded by hand (Aspetto) is a logo of the kit too
      const h = out.widget?.header_avatar
      const extra = h?.kind === 'image' && h.url && !h.look && !(kit.logos || []).some((l) => l.url === h.url) ? [{ url: h.url, kind: 'upload', source: 'caricato da te', score: 99 }] : []
      const logos = await loadKitLogos(kit, extra)
      const fi = followerImages(logos, out.widget)
      if (reportNow) out.report_brand = reportWith(out.report_brand, { ...fi.report, follow: true })
      out.brand_kit = addToKit({ ...kit, portal: fi.portal }, { logos: logos.filter((l) => extra.some((e) => e.url === l.url)) })
    }
    out.brand_kit = await saveKit(clientId, out.brand_kit)
  }
  if (out.report_brand) out.report_brand = await saveReportBrand(clientId, out.report_brand)
  if (out._portal) out._portal = { ...out._portal, logo_url: await saveImage(clientId, out._portal.logo_url, 'portal-logo') }
  return out
}

/** "Riprendi stile dal sito" → portal: it follows the assistant again, or takes the look as its own. */
async function applyPortal(clientId, look) {
  const r = await portalAdmin('admin_get', { client_id: clientId })
  const p = r.portal
  if (!p && look.follow) return // a portal not created yet already starts with the assistant's look
  const settings = { ...(p?.settings || {}), follow: !!look.follow, ...(look.follow ? {} : { color: look.color, logo_url: look.logo_url || '', look: look.look }) }
  await portalAdmin('admin_save', { client_id: clientId, enabled: p?.enabled || false, slug: p?.slug || r.defaults.slug, username: p?.username || '', settings })
}

/** Logo and colour of the report (PDF, report emails, booking emails), with the cover and an inner page as preview. */
export function ReportLookCard({ kit, widget, brand, settings, clientName, onChange, site = null }) {
  const value = reportLook(brand)
  if (!kit) {
    return <div className="hint">Esegui la migrazione 0039_brand_kit.sql per scegliere logo e colore del report tra quelli trovati sul sito.</div>
  }
  const withLook = (shown) => {
    const logos = [...(brand.logos || [])]
    const i = logos.findIndex((l) => l.role === 'client')
    if (shown.url) { if (i >= 0) logos[i] = { ...logos[i], url: shown.url }; else logos.unshift({ url: shown.url, role: 'client', cover: true, footer: true }) }
    else if (i >= 0) logos.splice(i, 1)
    return { ...brand, color: shown.color, logos }
  }
  return (
    <div className="field" style={{ marginTop: 6 }}>
      <div className="row between wrap" style={{ gap: 8, alignItems: 'flex-start' }}>
        <span className="label">Logo e colore del report</span>
        {site}
      </div>
      <SurfaceLook target="report" kit={kit} widget={widget} value={value} onChange={onChange}
        intro={!value.follow && !value.color ? <p className="small secondary ss-note">Ora il report usa i colori WiSiAgent: scegli un colore per usare quello del cliente.</p> : null}
        preview={(shown) => (
          <div className="bp-pages">
            <CoverPreview brand={withLook(shown)} settings={settings} clientName={clientName} />
            <InnerPreview brand={withLook(shown)} settings={settings} clientName={clientName} />
          </div>
        )} />
      <div className="hint">Lo stesso logo e colore vanno nel PDF, nelle email dei report e in quelle delle prenotazioni. Un colore molto chiaro viene scurito quanto basta per le barre dei grafici e non si usa mai per il testo.</div>
    </div>
  )
}

/** An inner page as the PDF draws it (report-pdf-v2.ts): section title, figures, a chart, the footer with the logos. */
function InnerPreview({ brand, settings, clientName }) {
  const portrait = settings?.layout === 'portrait'
  const [W, H] = portrait ? [595, 842] : settings?.aspect === '4:3' ? [800, 600] : [960, 540]
  const pw = portrait ? 170 : 280
  const k = pw / W
  const accent = /^#[0-9a-f]{6}$/i.test(brand.color || '') ? brand.color : '#C4261C'
  const fill = fillOnWhite(accent)
  const text = textOnWhite(accent)
  const foot = (brand.logos || []).filter((l) => l.url && l.footer !== false).map((l) => l.url).slice(0, 3)
  const bars = [62, 88, 45, 100, 73, 54, 81]
  const mx = (portrait ? 50 : 64) * k
  return (
    <figure className="cover-preview" style={{ margin: 0 }}>
      <div className="cover-preview-page inner-preview" style={{ width: pw, height: H * k }} role="img" aria-label="Anteprima di una pagina interna del report">
        <div className="ip-title" style={{ left: mx, top: 34 * k }}>
          <i style={{ background: fill, height: 22 * k }} /><span style={{ fontSize: Math.max(7, 22 * k) }}>Numero di conversazioni</span>
        </div>
        <div className="ip-tiles" style={{ left: mx, right: mx, top: 84 * k, height: 70 * k }}>
          {['Conversazioni', 'Messaggi', 'Risolte'].map((t, i) => (
            <div key={t}><i style={{ background: fill }} /><span style={{ fontSize: Math.max(5, 9 * k) }}>{t}</span><b style={{ fontSize: Math.max(7, 22 * k) }}>{[128, 342, '86%'][i]}</b></div>
          ))}
        </div>
        <div className="ip-chart" style={{ left: mx, right: mx, top: 176 * k, bottom: 80 * k }}>
          {bars.map((v, i) => <span key={i} style={{ height: `${v}%`, background: fill }} />)}
        </div>
        <div className="ip-link" style={{ left: mx, bottom: 58 * k, fontSize: Math.max(5, 10 * k), color: text }}>Vai alla pagina del sito</div>
        <div className="ip-foot" style={{ left: mx, right: mx, bottom: 14 * k, height: 26 * k }}>
          {foot.length ? foot.map((u, i) => <img key={i} src={u} alt="" style={{ height: 18 * k }} />) : <span style={{ fontSize: Math.max(5, 8 * k) }}>{clientName}</span>}
          <span style={{ marginLeft: 'auto', fontSize: Math.max(5, 8.5 * k) }}>3</span>
        </div>
      </div>
      <figcaption className="hint">Una pagina interna: titoli, grafici e link nel colore scelto, leggibili anche con colori molto chiari o molto scuri.</figcaption>
    </figure>
  )
}
