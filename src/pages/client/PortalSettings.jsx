import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { portalAdmin, previewApi } from '../../lib/portal'
import { Modal, Toast, useToast, EmptyState, ConfirmModal } from '../../components/ui'
import PortalApp from '../../components/portal/PortalApp'
import { fmtDateTime } from '../../lib/utils'

/**
 * "Portale cliente" (Impostazioni dell'assistente): link, single access (username + password: hash for the login, and in clear for Sardesk since 0029, via the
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

/** 16 characters, no look-alike letters (no 0/O, 1/l/I) */
function newPassword() {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
  const r = crypto.getRandomValues(new Uint32Array(16))
  return Array.from(r, (x) => abc[x % abc.length]).join('').replace(/(.{4})(?!$)/g, '$1-')
}

export default function PortalSettings({ client }) {
  const [state, setState] = useState(null) // { portal, defaults } from the function
  const [loadError, setLoadError] = useState(null)
  const [f, setF] = useState(null)
  const [password, setPassword] = useState('') // the portal password, in clear (0029): always visible and editable
  const [busy, setBusy] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [preview, setPreview] = useState(false)
  const [toast, setToast] = useToast()

  const fill = (r) => {
    setState(r)
    const p = r.portal
    setF({
      enabled: p?.enabled || false, slug: p?.slug || r.defaults.slug || '', username: p?.username || '',
      settings: { name: '', logo_url: '', color: r.defaults.color || '', welcome: '', hide_brand: false, privacy: 'anonymized', support: '', ...(p?.settings || {}) },
    })
  }
  useEffect(() => { if (state) setPassword(state.portal?.password || '') }, [state])
  useEffect(() => { portalAdmin('admin_get', { client_id: client.id }).then(fill).catch((e) => setLoadError(e.message)) }, [client.id])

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
      if (changedPassword && password.length < 10) throw new Error('La password deve avere almeno 10 caratteri.')
      const body = { client_id: client.id, ...f, ...patch, ...(changedPassword ? { password } : {}) }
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
  const canEnable = !!f.username && (password.length >= 10 || (hasPassword && !changedPassword))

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
              <input id="pt-pass" className="input mono" style={{ flex: '1 1 200px' }} type="text" autoComplete="off" spellCheck={false} value={password} onChange={(e) => setPassword(e.target.value.slice(0, 200))} placeholder={resetNeeded ? 'Scrivi una nuova password' : 'Almeno 10 caratteri'} />
              <button type="button" className="btn sm" disabled={!password} onClick={() => copy(password, 'Password')}>Copia</button>
              <button type="button" className="btn sm ghost" onClick={() => setPassword(newPassword())}>Genera</button>
            </div>
            <div className="hint">
              {password && password.length < 10 ? 'Troppo corta: almeno 10 caratteri. ' : ''}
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
              <span className="mono small">{color || 'colori Sardesk'}</span>
              {color && <button type="button" className="btn sm ghost" onClick={() => setS('color', '')}>Togli</button>}
            </div>
            <div className="hint">Nel tema chiaro e in quello scuro il colore viene schiarito o scurito quanto basta per restare leggibile.</div>
          </div>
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
            <span className="small"><b>Nascondi Sardesk</b>: nessun riferimento al marchio (testi, colori, titolo e icona della scheda del browser).</span>
          </label>
        </div>
      </div>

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

function PreviewApp({ clientId, settings }) {
  const key = JSON.stringify(settings)
  const api = useMemo(() => previewApi(clientId, settings), [clientId, key])
  return <PortalApp api={api.api} apiFile={api.apiFile} preview settingsKey={key} />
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
