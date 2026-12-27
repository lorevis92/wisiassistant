import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { portalAdmin, previewApi, portalColorCss } from '../../lib/portal'
import { SurfaceLook, useSiteSuggestions } from '../../components/BrandPicker'
import { SiteUpdate } from '../../components/SiteStyle'
import { siteToast } from './Appearance'
import { addToKit, followerImages, inUse, kitOf, loadKitLogos, mergeKits, reportWith, saveImage, saveKit, writeKit } from '../../lib/brandKit'
import { Modal, Toast, useToast, EmptyState, ConfirmModal } from '../../components/ui'
import PortalApp from '../../components/portal/PortalApp'
import ErrorBoundary from '../../components/ErrorBoundary'
import { fmtDateTime } from '../../lib/utils'

/**
 * "Portale cliente" (Impostazioni dell'assistente): link, single access (username + password: hash for the login, and in clear for WiSiAgent since 0029, via the
 * portal function), branding, privacy of the conversations, preview "come lo vede il cliente", and the clients'
 * suggestions with their status. Settings are read and written only through the portal function (the table holds the
 * password and is closed to the browser); suggestions are read here directly (RLS: access to the client).
 */
const ORIGIN = typeof window !== 'undefined' ? window.location.origin : ''
const PRIVACY = [
  ['anonymized', 'Sì, anonimizzate (consigliato)', 'Email, telefoni, nomi, indirizzi, codici fiscali e numeri di pratica scritti dai visitatori vengono mascherati, con la stessa logica degli esempi nei report.'],
  ['full', 'Sì, complete', 'Il cliente vede le conversazioni come sono, con i dati personali scritti dai visitatori.'],
  ['none', 'No', 'Il cliente vede numeri, domande e risposte (anonimizzate), ma non apre le conversazioni complete.'],
]
const STATUS = [['new', 'Nuovo'], ['in_progress', 'Preso in carico'], ['resolved', 'Risolto']]

export default function PortalSettings({ client }) {
  const [state, setState] = useState(null) // { portal, defaults } from the function
  const [loadError, setLoadError] = useState(null)
  const [f, setF] = useState(null)
  const [password, setPassword] = useState('') // the portal password, in clear (0029): always visible and editable
  const [busy, setBusy] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [preview, setPreview] = useState(false)
  const [toast, setToast] = useToast()
  const [kit, setKit] = useState(() => kitOf(client)) // migration 0036: the logos and colours of the assistant

  const fill = (r) => {
    setState(r)
    const p = r.portal
    setF({
      enabled: p?.enabled || false, slug: p?.slug || r.defaults.slug || '', username: p?.username || '',
      settings: { name: '', logo_url: '', color: r.defaults.color || '', welcome: '', hide_brand: false, privacy: 'anonymized', support: '', follow: !!r.defaults.follow, look: null, ...(p?.settings || {}) },
    })
  }
  useEffect(() => { if (state) setPassword(state.portal?.password || '') }, [state])
  useEffect(() => { portalAdmin('admin_get', { client_id: client.id }).then(fill).catch((e) => setLoadError(e.message)) }, [client.id])

  // the site's logos and colours as suggestions, read once in the background (see Settings)
  const keep = inUse({ widget: client.widget, report_brand: client.report_brand, portal: f?.settings }, kit)
  const reading = useSiteSuggestions(client, kit, (k) => setKit((x) => (x ? mergeKits(x, k, keep) : k)), keep)
  /**
   * "Aggiorna dal sito" from here: the portal's look goes into this page (saved with "Salva"); chat and report, when
   * ticked, are saved right away on the assistant, since their settings are on another page.
   */
  const fromSite = async (patch, brand) => {
    if (brand.brand_kit) setKit((x) => (x ? mergeKits(brand.brand_kit, x, keep) : brand.brand_kit))
    if (brand.portal) setF((x) => ({ ...x, settings: { ...x.settings, follow: !!brand.portal.follow, ...(brand.portal.follow ? {} : { color: brand.portal.color, logo_url: brand.portal.logo_url, look: brand.portal.look }) } }))
    if (brand.portal?.follow && brand.brand_kit?.portal) setKit((x) => ({ ...x, portal: brand.brand_kit.portal }))
    if (Object.keys(patch).length || brand.report) {
      const { data: cur, error } = await supabase.from('wa_clients').select('widget,report_brand').eq('id', client.id).maybeSingle()
      const upd = {
        ...(Object.keys(patch).length ? { widget: { ...(cur?.widget || {}), ...patch } } : {}),
        ...(brand.report && cur && cur.report_brand !== undefined ? { report_brand: reportWith(cur.report_brand, brand.report) } : {}),
      }
      const e2 = error || (await supabase.from('wa_clients').update(upd).eq('id', client.id)).error
      if (e2) return setToast(`Chat e report non aggiornati: ${e2.message}`)
      const where = [Object.keys(patch).length && 'chat', brand.report && 'report'].filter(Boolean).join(' e ')
      return setToast(`${where[0].toUpperCase()}${where.slice(1)} aggiornat${where.includes(' e ') ? 'i' : 'o'}${brand.portal ? '; il portale si salva con “Salva”' : ''}`)
    }
    setToast(brand.portal ? 'Aspetto del sito applicato al portale: controlla l’anteprima e salva' : siteToast({}, {}))
  }
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }))
  const setS = (k, v) => setF((x) => ({ ...x, settings: { ...x.settings, [k]: v } }))
  const link = f ? `${ORIGIN}/p/${f.slug || '…'}` : ''
  const hasPassword = state?.portal?.has_password
  const savedPassword = state?.portal?.password || ''
  const resetNeeded = !!state?.portal?.password_reset && !password
  const changedPassword = password !== savedPassword
  const dirty = useMemo(() => {
    if (!state || !f) return false
    const p = state.portal
    return !p || p.enabled !== f.enabled || p.slug !== f.slug || (p.username || '') !== f.username || JSON.stringify(p.settings) !== JSON.stringify(f.settings) || changedPassword
  }, [state, f, changedPassword])

  const save = async (patch = {}) => {
    setBusy(true)
    try {
      if (changedPassword && !password) throw new Error('Scrivi una password: l’accesso al portale è sempre con nome utente e password.')
      // the logo composed here becomes our copy; while the portal follows the assistant its look is refreshed in the kit
      let settings = f.settings
      if (String(settings.logo_url || '').startsWith('data:')) settings = { ...settings, logo_url: await saveImage(client.id, settings.logo_url, 'portal-logo') }
      if (kit) {
        let k = kit
        if (settings.follow) {
          const { data: cur } = await supabase.from('wa_clients').select('widget').eq('id', client.id).maybeSingle()
          k = { ...k, portal: followerImages(await loadKitLogos(k), cur?.widget || client.widget || {}).portal }
        }
        if (JSON.stringify(k) !== JSON.stringify(kitOf(client))) {
          k = await saveKit(client.id, k)
          const { data: saved } = await supabase.from('wa_clients').select('brand_kit').eq('id', client.id).maybeSingle()
          await writeKit(client.id, mergeKits(k, saved?.brand_kit))
          setKit(k)
        }
      }
      const body = { client_id: client.id, ...f, settings, ...patch, ...(changedPassword ? { password } : {}) }
      const r = await portalAdmin('admin_save', body)
      fill(r)
      setToast(changedPassword ? 'Salvato. La nuova password vale da subito: chi era dentro deve accedere di nuovo' : 'Portale salvato')
    } catch (e) { setToast(e.message) }
    setBusy(false)
  }
  const copy = async (text, what) => { try { await navigator.clipboard.writeText(text); setToast(`${what} copiat${what === 'Password' ? 'a' : 'o'}`) } catch { setToast('Copia non riuscita: seleziona il testo e copialo') } }
  const upload = async (e) => {
    const file = e.target.files?.[0]; e.target.value = ''
    if (!file) return
    if (!['image/png', 'image/jpeg', 'image/svg+xml', 'image/webp'].includes(file.type)) return setToast('Serve un’immagine PNG, JPG, SVG o WebP')
    if (file.size > 2 * 1024 * 1024) return setToast('Immagine troppo grande (max 2 MB)')
    setUploading(true)
    const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/svg+xml': 'svg', 'image/webp': 'webp' }[file.type]
    const path = `${client.id}/portal-logo-${Date.now()}.${ext}`
    const { error } = await supabase.storage.from('wa-avatars').upload(path, file, { contentType: file.type, cacheControl: '31536000', upsert: false })
    setUploading(false)
    if (error) return setToast(`Caricamento non riuscito: ${error.message}`)
    setS('logo_url', supabase.storage.from('wa-avatars').getPublicUrl(path).data.publicUrl)
    setToast('Logo caricato: ricorda di salvare')
  }

  if (loadError) {
    return <div className="callout danger" role="alert">Portale cliente non disponibile: {loadError}. Se non l’hai ancora fatto, esegui la migrazione <span className="mono">0026_client_portal.sql</span> e pubblica la funzione <span className="mono">portal</span>.</div>
  }
  if (!f) return <div className="empty">Caricamento…</div>
  const color = /^#[0-9a-f]{6}$/i.test(f.settings.color || '') ? f.settings.color : ''
  const canEnable = !!f.username && (!!password || (hasPassword && !changedPassword))

  return (
    <div className="col" style={{ gap: 16 }}>
      <Toast msg={toast} />
      <div className="sticky-actions row between wrap">
        <div className="row wrap" style={{ gap: 10 }}>
          <h2 style={{ fontSize: 'var(--fs-h3)' }}>Portale cliente</h2>
          <span className={`badge ${state.portal?.enabled ? 'green' : 'muted'}`}>{state.portal?.enabled ? 'Attivo' : 'Non attivo'}</span>
        </div>
        <div className="row wrap" style={{ gap: 8 }}>
          <button type="button" className="btn" onClick={() => setPreview(true)}>Anteprima come lo vede il cliente</button>
          <button type="button" className="btn primary" disabled={busy || !dirty} onClick={() => save()}>{busy ? 'Salvataggio…' : 'Salva'}</button>
        </div>
      </div>
      <p className="secondary small" style={{ margin: 0 }}>
        Un portale in sola lettura da condividere con il cliente di questo assistente: andamento, domande frequenti, soddisfazione, domande senza risposta, report pubblicati da te.
        Il cliente può solo suggerire migliorie alle risposte; non vede e non può modificare istruzioni, pagine, modello o impostazioni.
      </p>

      <div className="grid2">
        <div className="card">
          <div className="card-title">Link e accesso</div>
          <label className="row" style={{ gap: 8, cursor: canEnable ? 'pointer' : 'not-allowed', marginBottom: 12 }}>
            <input type="checkbox" className="checkbox" checked={f.enabled} disabled={!canEnable && !f.enabled} onChange={(e) => set('enabled', e.target.checked)} />
            <span className="label" style={{ margin: 0 }}>Portale attivo</span>
          </label>
          {!canEnable && <div className="hint" style={{ marginTop: -6, marginBottom: 10 }}>Per attivarlo imposta nome utente e password.</div>}
          <div className="field">
            <label className="label" htmlFor="pt-slug">Indirizzo del portale</label>
            <div className="input-prefix">
              <span className="mono small secondary">{ORIGIN.replace(/^https?:\/\//, '')}/p/</span>
              <input id="pt-slug" className="input mono" value={f.slug} onChange={(e) => set('slug', e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 60))} />
            </div>
            <div className="hint">Lettere minuscole, numeri e trattini. Cambiandolo, il link vecchio smette di funzionare.</div>
          </div>
          <div className="row wrap" style={{ gap: 8 }}>
            <button type="button" className="btn sm" onClick={() => copy(link, 'Link')} disabled={!f.slug}>Copia link</button>
            {state.portal?.enabled && state.portal.slug === f.slug && <a className="btn sm ghost" href={`/p/${f.slug}`} target="_blank" rel="noopener">Apri il portale</a>}
          </div>

          <div className="field" style={{ marginTop: 16 }}>
            <label className="label" htmlFor="pt-user">Nome utente</label>
            <div className="row wrap" style={{ gap: 8 }}>
              <input id="pt-user" className="input mono" style={{ flex: '1 1 200px' }} autoComplete="off" value={f.username} onChange={(e) => set('username', e.target.value.replace(/\s/g, '').slice(0, 60))} placeholder="es. comune-esempio" />
              <button type="button" className="btn sm" disabled={!f.username} onClick={() => copy(f.username, 'Nome utente')}>Copia</button>
            </div>
            <div className="hint">Un solo accesso per portale: chi ha link, nome utente e password entra.</div>
          </div>
          <div className="field">
            <label className="label" htmlFor="pt-pass">
              Password {resetNeeded && <span className="badge yellow" style={{ marginLeft: 6 }}>Da reimpostare</span>}
            </label>
            <div className="row wrap" style={{ gap: 8 }}>
              {/* in clear on purpose: whoever manages the client reads it and passes it on (0029) */}
              <input id="pt-pass" className="input mono" style={{ flex: '1 1 200px' }} type="text" autoComplete="off" spellCheck={false} value={password} onChange={(e) => setPassword(e.target.value.slice(0, 200))} placeholder={resetNeeded ? 'Scrivi una nuova password' : 'Scrivi la password'} />
              <button type="button" className="btn sm" disabled={!password} onClick={() => copy(password, 'Password')}>Copia</button>
            </div>
            <div className="hint">
              {resetNeeded
                ? 'La password attuale è stata salvata prima che fosse leggibile qui: funziona ancora, ma per vederla scrivine una nuova e salva.'
                : `Sempre visibile qui, a chi gestisce questo cliente. Per cambiarla scrivi la nuova e salva.${hasPassword ? ' Salvando una password nuova, chi è dentro al portale deve accedere di nuovo.' : ''}`}
              {state.portal?.password_set_at && !resetNeeded && !changedPassword ? ` Impostata il ${fmtDateTime(state.portal.password_set_at)}.` : ''}
            </div>
          </div>
          {state.portal?.active_sessions > 0 && <div className="small muted">Sessioni aperte ora: {state.portal.active_sessions} (scadono dopo 12 ore).</div>}
          <div className="hint">Dopo 5 tentativi sbagliati dallo stesso indirizzo (25 in tutto) la pagina di accesso non accetta altri tentativi per 15 minuti e invita a rivolgersi al “Contatto per assistenza”. Salvando una password nuova il blocco si toglie subito.</div>
        </div>

        <div className="card">
          <div className="card-title">Aspetto</div>
          <div className="field">
            <label className="label" htmlFor="pt-name">Nome del portale</label>
            <input id="pt-name" className="input" value={f.settings.name} maxLength={80} onChange={(e) => setS('name', e.target.value)} placeholder={state.defaults.name} />
          </div>
          {!kit && (<>
            <div className="field">
              <span className="label">Logo</span>
              <div className="row wrap" style={{ gap: 10 }}>
                {f.settings.logo_url && <div className="portal-logo-box"><img src={f.settings.logo_url} alt="Logo del portale" /></div>}
                <label className="btn sm" style={{ cursor: 'pointer' }}>
                  {uploading ? 'Caricamento…' : f.settings.logo_url ? 'Cambia logo' : 'Carica logo'}
                  <input type="file" accept="image/png,image/jpeg,image/svg+xml,image/webp" hidden onChange={upload} disabled={uploading} />
                </label>
                {f.settings.logo_url && <button type="button" className="btn sm ghost" onClick={() => setS('logo_url', '')}>Togli</button>}
              </div>
            </div>
            <div className="field">
              <span className="label">Colore principale</span>
              <div className="row wrap" style={{ gap: 8 }}>
                <input type="color" value={color || '#07766F'} onChange={(e) => setS('color', e.target.value)} aria-label="Colore principale del portale" style={{ width: 44, height: 32, padding: 0, border: '1px solid var(--border)', borderRadius: 6, background: 'none' }} />
                <span className="mono small">{color || 'colori WiSiAgent'}</span>
                {color && <button type="button" className="btn sm ghost" onClick={() => setS('color', '')}>Togli</button>}
              </div>
              <div className="hint">Nel tema chiaro e in quello scuro il colore viene schiarito o scurito quanto basta per restare leggibile.</div>
            </div>
          </>)}
          <div className="field">
            <label className="label" htmlFor="pt-welcome">Testo di benvenuto</label>
            <textarea id="pt-welcome" className="textarea" rows={3} maxLength={1200} value={f.settings.welcome} onChange={(e) => setS('welcome', e.target.value)} placeholder="Benvenuti nel portale dell’assistente virtuale…" />
            <div className="hint">Compare nella pagina di accesso e in alto nel portale. Link con [testo](https://…).</div>
          </div>
          <div className="field">
            <label className="label" htmlFor="pt-support">Contatto per assistenza</label>
            <input id="pt-support" className="input" maxLength={160} value={f.settings.support || ''} onChange={(e) => setS('support', e.target.value)} placeholder="Es. assistenza@agenzia.it oppure 070 123 4567" />
            <div className="hint">Compare nella pagina di accesso: “Problemi di accesso? Scrivi o chiama: …”. Un’email o un numero diventano un link.</div>
          </div>
          <label className="row" style={{ gap: 8 }}>
            <input type="checkbox" className="checkbox" checked={f.settings.hide_brand} onChange={(e) => setS('hide_brand', e.target.checked)} />
            <span className="small"><b>Nascondi WiSiAgent</b>: nessun riferimento al marchio (testi, colori, titolo e icona della scheda del browser).</span>
          </label>
        </div>
      </div>

      {kit && (
        <div className="card">
          <div className="row between wrap" style={{ gap: 8, alignItems: 'flex-start' }}>
            <div className="card-title">Logo e colore del portale</div>
            <SiteUpdate client={client} kit={kit} widget={client.widget || {}} reading={reading} keep={keep} onApply={fromSite} />
          </div>
          <SurfaceLook target="portal" kit={kit} widget={client.widget || {}}
            value={f.settings.follow ? { color: kit.portal?.color || client.widget?.color, url: kit.portal?.logo_url || '', look: kit.portal?.look || null, follow: true } : { color: f.settings.color, url: f.settings.logo_url, look: f.settings.look, follow: false }}
            onChange={(v, add) => {
              setF((x) => ({ ...x, settings: { ...x.settings, follow: v.follow, ...(v.follow ? {} : { color: v.color, logo_url: v.url, look: v.look }) } }))
              if (add.logos.length || add.colors.length) setKit((k) => addToKit(k, add))
            }}
            preview={(shown) => <PortalMock name={f.settings.name || state.defaults.name} color={shown.color} logo={shown.url} />} />
          <div className="hint">Nel tema chiaro e in quello scuro il colore viene schiarito o scurito quanto basta per restare leggibile. Si salva con “Salva”.</div>
        </div>
      )}

      <div className="card">
        <div className="card-title">Privacy: mostra le conversazioni</div>
        <div className="col" style={{ gap: 8 }} role="radiogroup" aria-label="Mostra le conversazioni">
          {PRIVACY.map(([id, label, hint]) => (
            <label key={id} className="row" style={{ gap: 10, alignItems: 'flex-start', cursor: 'pointer' }}>
              <input type="radio" name="pt-privacy" checked={f.settings.privacy === id} onChange={() => setS('privacy', id)} style={{ marginTop: 4 }} />
              <span><b className="small">{label}</b><div className="hint" style={{ marginTop: 2 }}>{hint}</div></span>
            </label>
          ))}
        </div>
        <div className="hint">Le domande nelle liste (frequenti, senza risposta, risposte deboli) sono sempre anonimizzate, tranne con “Sì, complete”. Le conversazioni di prova (scheda Prova) non compaiono mai.</div>
      </div>

      <Suggestions client={client} setToast={setToast} />

      <div className="card">
        <div className="card-title">Report nel portale</div>
        <p className="card-sub" style={{ margin: 0 }}>Il cliente vede e scarica solo i report che pubblichi tu: nella pagina <Link to={`/clients/${client.id}/reports`}>Report</Link>, menu di ogni report → “Pubblica nel portale cliente”. Nessuna email automatica.</p>
      </div>

      <Modal open={preview} title="Anteprima: come lo vede il cliente" onClose={() => setPreview(false)} width={1120}>
        {preview && (
          <>
            <div className="callout small" role="note" style={{ marginBottom: 12 }}>Dati veri del cliente, con l’aspetto e la privacy che stai impostando (anche se non ancora salvati). L’invio dei suggerimenti è disattivato.</div>
            <div className="portal-preview"><PreviewApp clientId={client.id} settings={f.settings} /></div>
          </>
        )}
      </Modal>
    </div>
  )
}

/** The portal's main screen in miniature, with the colour as the portal uses it (portalColorCss) in the current theme. */
export function PortalMock({ name, color, logo }) {
  const css = portalColorCss(color, '.pmock')
  return (
    <figure style={{ margin: 0 }}>
      {css && <style>{css}</style>}
      <div className="pmock" role="img" aria-label="Anteprima della schermata principale del portale">
        <div className="pmock-head">
          {logo && <img src={logo} alt="" />}
          <div><b>{name}</b><span>Contenuti dell’assistente aggiornati il 2 dicembre</span></div>
        </div>
        <div className="pmock-tabs"><span className="on">Panoramica</span><span>Conversazioni</span><span>Domande</span><span>Report</span></div>
        <div className="pmock-chips"><span className="on">30 giorni</span><span>90 giorni</span><span>Anno</span></div>
        <div className="pmock-kpis">
          {[['Conversazioni', '128'], ['Domande con risposta', '91%'], ['Soddisfazione', '4,6']].map(([k, v]) => <div key={k}><span>{k}</span><b>{v}</b></div>)}
        </div>
        <div className="pmock-chart">{[40, 62, 35, 80, 55, 92, 70, 48, 66, 85].map((h, i) => <span key={i} style={{ height: `${h}%` }} />)}</div>
        <div className="pmock-btn"><span>Scarica il report</span></div>
      </div>
      <figcaption className="hint">La schermata principale, nel tema in uso qui.</figcaption>
    </figure>
  )
}

function PreviewApp({ clientId, settings }) {
  const key = JSON.stringify(settings)
  const api = useMemo(() => previewApi(clientId, settings), [clientId, key])
  return <ErrorBoundary resetKey={key}><PortalApp api={api.api} apiFile={api.apiFile} preview settingsKey={key} /></ErrorBoundary>
}

/** "Suggerimenti dei clienti": what the client wrote from the portal, with its status. */
function Suggestions({ client, setToast }) {
  const [list, setList] = useState(null)
  const [error, setError] = useState(null)
  const [filter, setFilter] = useState('open') // open | all | resolved
  const [toDelete, setToDelete] = useState(null)
  const load = async () => {
    const { data, error: e } = await supabase.from('wa_portal_suggestions').select('*').eq('client_id', client.id).order('created_at', { ascending: false }).limit(300)
    if (e) return setError(e.message)
    setList(data || [])
  }
  useEffect(() => { load() }, [client.id])
  const setStatus = async (s, status) => {
    const now = new Date().toISOString()
    const { error: e } = await supabase.from('wa_portal_suggestions').update({ status, updated_at: now, resolved_at: status === 'resolved' ? now : null }).eq('id', s.id)
    if (e) return setToast(e.message)
    setToast(status === 'resolved' ? 'Segnato come risolto: il cliente lo vede nel portale' : 'Stato aggiornato')
    load()
  }
  const del = async (s) => {
    const { error: e } = await supabase.from('wa_portal_suggestions').delete().eq('id', s.id)
    if (e) throw new Error(e.message)
    setToDelete(null); setToast('Suggerimento eliminato'); load()
  }
  const counts = { new: 0, in_progress: 0, resolved: 0 }
  for (const s of list || []) counts[s.status] = (counts[s.status] || 0) + 1
  const shown = (list || []).filter((s) => (filter === 'all' ? true : filter === 'resolved' ? s.status === 'resolved' : s.status !== 'resolved'))

  return (
    <div className="card">
      <div className="row between wrap" style={{ gap: 8, marginBottom: 6 }}>
        <div className="card-title" style={{ margin: 0 }}>Suggerimenti dei clienti {counts.new > 0 && <span className="badge yellow" style={{ marginLeft: 6 }}>{counts.new} nuovi</span>}</div>
        <div className="row wrap" style={{ gap: 6 }} role="radiogroup" aria-label="Filtro">
          {[['open', `Da gestire (${counts.new + counts.in_progress})`], ['resolved', `Risolti (${counts.resolved})`], ['all', 'Tutti']].map(([id, l]) => (
            <button key={id} type="button" role="radio" aria-checked={filter === id} className={`chip ${filter === id ? 'on' : ''}`} onClick={() => setFilter(id)}>{l}</button>
          ))}
        </div>
      </div>
      <p className="card-sub">Arrivano da “Suggerisci una miglioria” nel portale. Il cliente vede lo stato di ciascuno; la nota interna resta qui.</p>
      {error && <div className="callout danger small" role="alert">Elenco non disponibile: {error}</div>}
      {!list && !error && <div className="empty">Caricamento…</div>}
      {list && !shown.length && <EmptyState icon="chat" title={filter === 'resolved' ? 'Nessun suggerimento risolto' : 'Nessun suggerimento da gestire'}>I suggerimenti scritti dal cliente nel portale compaiono qui.</EmptyState>}
      <div className="col" style={{ gap: 10 }}>
        {shown.map((s) => (
          <article key={s.id} className="sug-item">
            <div className="row between wrap" style={{ gap: 8 }}>
              <span className="small muted">{fmtDateTime(s.created_at)}</span>
              <div className="row wrap" style={{ gap: 6 }}>
                <select className="select" style={{ width: 'auto', padding: '4px 28px 4px 10px', fontSize: 13 }} aria-label="Stato del suggerimento" value={s.status} onChange={(e) => setStatus(s, e.target.value)}>
                  {STATUS.map(([id, l]) => <option key={id} value={id}>{l}</option>)}
                </select>
                {s.conversation_id && <Link className="btn sm ghost" to={`/clients/${client.id}/conversations?c=${s.conversation_id}`}>Apri la conversazione</Link>}
                <button type="button" className="btn sm ghost" onClick={() => setToDelete(s)} aria-label="Elimina il suggerimento">Elimina</button>
              </div>
            </div>
            <div className="sug-text">{s.suggestion}</div>
            {(s.question || s.answer) && (
              <details className="small">
                <summary className="secondary" style={{ cursor: 'pointer' }}>Domanda e risposta su cui è stato scritto</summary>
                {s.question && <div style={{ marginTop: 6 }}><b>Domanda:</b> {s.question}</div>}
                {s.answer && <div style={{ marginTop: 4, whiteSpace: 'pre-wrap' }}><b>Risposta:</b> {s.answer}</div>}
              </details>
            )}
            <Note s={s} setToast={setToast} />
          </article>
        ))}
      </div>
      <ConfirmModal open={!!toDelete} title="Eliminare il suggerimento?" confirmLabel="Elimina" onClose={() => setToDelete(null)} onConfirm={() => del(toDelete)}>
        <p style={{ margin: 0 }}>Il suggerimento sparisce anche dal portale del cliente. Non si può annullare. Se è stato gestito, puoi invece segnarlo come “Risolto”.</p>
      </ConfirmModal>
    </div>
  )
}

function Note({ s, setToast }) {
  const [v, setV] = useState(s.note || '')
  const [open, setOpen] = useState(!!s.note)
  const save = async () => {
    if ((s.note || '') === v) return
    const { error } = await supabase.from('wa_portal_suggestions').update({ note: v.slice(0, 2000) || null, updated_at: new Date().toISOString() }).eq('id', s.id)
    setToast(error ? error.message : 'Nota salvata')
  }
  if (!open) return <button type="button" className="btn sm ghost" style={{ alignSelf: 'flex-start' }} onClick={() => setOpen(true)}>Aggiungi nota interna</button>
  return <textarea className="textarea small" rows={2} value={v} onChange={(e) => setV(e.target.value)} onBlur={save} placeholder="Nota interna (il cliente non la vede)" aria-label="Nota interna" />
}
