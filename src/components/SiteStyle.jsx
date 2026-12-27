import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabase'
import { Modal } from './ui'
import { LivePreview } from '../pages/client/Appearance'
import { ColorPicker, LogoPicker } from './BrandPicker'
import {
  FIELDS, SOURCE, buildProposal, headerImage, launcherAuto, launcherFor, patchFor, readSiteStyle, saveHeaderAvatar, startState, untouched, widgetFrom,
} from '../lib/siteStyle'
import { addToKit, followerImages, kitOf, loadKitLogos, mergeKits, saveImage, saveKit, withSigs, writeKit } from '../lib/brandKit'

/**
 * "Stiamo preparando l'aspetto" → the preview already set up, chat closed and open. Everything is changed right here:
 * colour (the ones found on the site, or your own), logo (the ones found, or your own, with zoom, position, shape and
 * background), the closed chat, name, welcome and questions. mode 'create' (a new assistant) or 'settings' ("Aggiorna
 * dal sito": what is found is saved with the assistant as suggestions; nothing is applied unless ticked: where (chat,
 * report, portal) and, for the chat, which fields; the ones changed by hand stay unticked unless the user ticks them).
 *
 * onApply(patch, edit, brand) gets the patch for clients.widget and, in `brand`, the brand kit with every logo and colour
 * found (saved in wa-avatars) and the look for the report and the portal ({ color, url | logo_url, look, follow }, or
 * null when not chosen). Images are saved on confirm; nothing reaches the database before onApply.
 */
export default function SiteStyleReview({ client, widget = {}, kit = null, mode = 'create', url, keep = [], onApply, onCancel, onSkip }) {
  const [p, setP] = useState(null)
  const [st, setSt] = useState(null)
  const [logos, setLogos] = useState([]) // the site's logos and icons, plus any the user uploads
  const [chosen, setChosen] = useState(null)
  const [targets, setTargets] = useState({ chat: mode === 'create', report: mode === 'create', portal: mode === 'create' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const free = useMemo(() => untouched(widget), []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let alive = true
    readSiteStyle(client.id, url || client.domain).then((res) => buildProposal(res, client.name)).then(async (prop) => {
      // the logos uploaded by hand earlier (here, in the report or in the portal) stay among the choices
      const mine = kit?.logos?.some((l) => l.kind === 'upload') ? await loadKitLogos({ logos: kit.logos.filter((l) => l.kind === 'upload') }) : []
      if (!alive) return
      if (mode === 'settings' && !prop.ok) { setP({ ok: false, failed: true, reason: prop.reason }); return }
      setP(prop); setLogos([...prop.logoOptions, ...mine]); setSt(startState(prop))
      setChosen(Object.fromEntries(FIELDS.map(([k]) => [k, mode === 'create' ? true : !!free[k]])))
    }).catch(() => { if (alive) setP({ ok: false, failed: true }) })
    return () => { alive = false }
  }, [client.id])

  const img = useMemo(() => (st ? headerImage(st, logos, p?.texts?.name) : null), [st, logos, p])

  if (!p) return <Preparing />
  if (p.failed) {
    return (
      <div className="ss-wrap">
        <div className="callout warn">{mode === 'create' ? 'Non sono riuscito a preparare l’aspetto dal sito. L’assistente parte con l’aspetto predefinito: puoi cambiarlo quando vuoi nelle impostazioni.' : `Il sito non si legge${p.reason ? ` (${lower(p.reason)})` : ''}. Loghi, colori e testi in uso restano come sono: riprova più tardi.`}</div>
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
          <button type="button" className="btn primary" onClick={mode === 'create' ? onSkip : onCancel}>{mode === 'create' ? 'Continua' : 'Chiudi'}</button>
        </div>
      </div>
    )
  }

  // a change by hand ticks that field (in settings mode) and leaves everything else as it is
  const set = (patch, fields = []) => {
    setSt((s) => ({ ...s, ...patch }))
    if (fields.length) setChosen((c) => ({ ...c, ...Object.fromEntries(fields.map((f) => [f, true])) }))
  }
  const values = widgetFrom(st, p, img)
  const previewWidget = { ...widget }
  if (targets.chat) for (const [k] of FIELDS) if (chosen?.[k]) previewWidget[k] = values[k]

  // the images are saved first; if that fails the preview stays open: try again, or go on without the logo
  const apply = async (edit = false, withoutLogo = false) => {
    setBusy(true); setError('')
    const pick = !targets.chat ? Object.fromEntries(FIELDS.map(([k]) => [k, false])) : withoutLogo ? { ...chosen, header_avatar: false } : chosen
    let final = values, brand
    try {
      if (pick.header_avatar) final = { ...values, header_avatar: await saveHeaderAvatar(client.id, { ...img, look: values.header_avatar?.look }) }
      brand = await brandFor(withoutLogo)
    } catch (e) {
      setBusy(false); setError(e.message || 'errore di rete')
      return
    }
    // "Aggiorna dal sito": the suggestions are saved now, whatever is applied (merged with the saved kit)
    if (mode === 'settings' && brand.brand_kit) {
      const { data } = await supabase.from('wa_clients').select('brand_kit').eq('id', client.id).maybeSingle()
      const k = mergeKits(brand.brand_kit, kitOf(data), keep)
      if (await writeKit(client.id, k)) brand = { ...brand, brand_kit: k }
    }
    setBusy(false)
    onApply(targets.chat ? patchFor(final, pick, widget, p.url) : {}, edit, brand)
  }
  /**
   * The kit (every logo and colour found, the uploads, a colour of your own) and the look of the report and the portal:
   * the document version of the chosen logo (the wide one when the site has it) in the chosen colour. They follow the
   * assistant when the chat takes the same look.
   */
  const brandFor = async (withoutLogo) => {
    const own = st.colorSource === SOURCE.mine ? [{ hex: st.color, source: SOURCE.mine }] : []
    const at = new Date().toISOString()
    let k = addToKit({ ...(await withSigs(kit || {})), at, url: p.url || kit?.url || null, site: { at, url: p.url || null, ok: true } }, { logos, colors: [...p.colorOptions, ...own] }, keep)
    const src = { color: st.color, header_avatar: st.logoId && !withoutLogo ? { look: { id: st.logoId } } : null }
    const f = followerImages(logos, src)
    const follow = targets.chat
    const report = targets.report ? { color: f.report.color, url: await saveImage(client.id, f.report.url, 'report-logo'), look: f.report.look, follow } : null
    const portal = targets.portal ? { color: f.portal.color, logo_url: await saveImage(client.id, f.portal.logo_url, 'portal-logo'), look: f.portal.look, follow } : null
    if (portal && follow) k = { ...k, portal: { color: portal.color, logo_url: portal.logo_url, look: portal.look } }
    return { brand_kit: await saveKit(client.id, k), report, portal }
  }
  const reset = () => { setSt(startState(p)); setLogos((l) => [...p.logoOptions, ...l.filter((x) => x.kind === 'upload')]) }

  return (
    <div className="ss-wrap">
      {!p.ok && <div className="callout warn small" style={{ marginBottom: 14 }}>{p.reason || 'Il sito non si legge.'} Ho preparato l’aspetto con i valori predefiniti: puoi cambiarlo qui o dopo, nelle impostazioni.</div>}
      <div className="ss-grid">
        <div className="ss-side">
          <ColorPicker target="chat" colors={p.colorOptions} st={st} set={set} />
          <LauncherPicker st={st} set={set} />
          <LogoPicker target="chat" st={st} set={set} logos={logos} setLogos={setLogos} img={img} name={p.texts.name} title="Logo nell’intestazione" />
          <Texts p={p} st={st} set={set} />

          {mode === 'create' && (
            <p className="small secondary ss-note ss-where">Lo stesso colore e lo stesso logo vanno anche nel <b>report</b> e nel <b>portale cliente</b>, nella versione più adatta (di solito quella larga e completa). Si possono cambiare separatamente nelle loro impostazioni.</p>
          )}
          {mode === 'settings' && (
            <fieldset className="ss-fields">
              <legend className="ss-h">Dove applicarlo</legend>
              {[['chat', 'Chat'], ['report', 'Report (PDF ed email, anche delle prenotazioni)'], ['portal', 'Portale cliente']].map(([k, label]) => (
                <label key={k} className="small"><input type="checkbox" className="checkbox" checked={targets[k]} onChange={() => setTargets({ ...targets, [k]: !targets[k] })} /> {label}</label>
              ))}
              <p className="small secondary ss-note">Loghi e colori trovati si aggiungono comunque ai suggerimenti dell’assistente, senza togliere quelli in uso o caricati a mano: li ritrovi tra le scelte di chat, report e portale. Senza spunte non cambia nient’altro.{!targets.chat && (targets.report || targets.portal) ? ' Senza la chat, report e portale prendono questo aspetto come personalizzato.' : ''}</p>
            </fieldset>
          )}
          {mode === 'settings' && targets.chat && (
            <fieldset className="ss-fields">
              <legend className="ss-h">Cosa cambiare nella chat</legend>
              {FIELDS.map(([k, label]) => (
                <label key={k} className="small"><input type="checkbox" className="checkbox" checked={!!chosen?.[k]} onChange={() => setChosen({ ...chosen, [k]: !chosen[k] })} /> {label}{!free[k] && <span className="secondary"> · modificato da te</span>}</label>
              ))}
              {FIELDS.some(([k]) => !free[k]) && <p className="small secondary ss-note">Quello che hai modificato a mano resta com’è, a meno che non lo spunti.</p>}
            </fieldset>
          )}
          {error && (
            <div className="callout warn small" role="alert">
              Il logo non si è salvato ({error}). Riprova, oppure continua: il logo si può impostare dopo, in Aspetto.
              <div className="row" style={{ gap: 8, marginTop: 8 }}>
                <button type="button" className="btn sm" disabled={busy} onClick={() => apply()}>Riprova</button>
                <button type="button" className="btn ghost sm" disabled={busy} onClick={() => apply(false, true)}>Continua senza logo</button>
              </div>
            </div>
          )}
        </div>
        <div className="ss-preview"><LivePreview client={client} widget={previewWidget} compact /></div>
      </div>

      <div className="row wrap ss-actions">
        <button type="button" className="btn ghost ss-reset" disabled={busy} onClick={reset}>Ripristina proposta</button>
        {mode === 'create' ? (
          <>
            <button type="button" className="btn ghost" disabled={busy} onClick={onSkip}>Usa l’aspetto predefinito</button>
            <button type="button" className="btn" disabled={busy} onClick={() => apply(true)}>Altre impostazioni</button>
            <button type="button" className="btn primary" disabled={busy} onClick={() => apply()}>{busy ? 'Salvo…' : 'Conferma e continua'}</button>
          </>
        ) : (
          <>
            <button type="button" className="btn ghost" disabled={busy} onClick={onCancel}>Annulla</button>
            <button type="button" className="btn primary" disabled={busy} onClick={() => apply()}>{busy ? 'Salvo…' : (targets.chat && Object.values(chosen || {}).some(Boolean)) || targets.report || targets.portal ? 'Applica' : 'Salva solo i suggerimenti'}</button>
          </>
        )}
      </div>
    </div>
  )
}

function LauncherPicker({ st, set }) {
  const auto = launcherAuto(st.color)
  const cur = st.launcher === 'auto' ? auto : st.launcher
  const opts = [['white', 'Fondo bianco'], ['color', 'Fondo colorato']]
  return (
    <section aria-labelledby="ss-launch-h">
      <h3 className="ss-h" id="ss-launch-h">Chat chiusa</h3>
      <div className="ss-launch" role="radiogroup" aria-labelledby="ss-launch-h">
        {opts.map(([k, label]) => {
          const a = launcherFor(st.color, k)
          return (
            <button key={k} type="button" role="radio" aria-checked={cur === k} className={`ss-launch-opt${cur === k ? ' on' : ''}`} onClick={() => set({ launcher: k }, ['avatar'])}>
              <span className="ss-dot" style={{ background: a.bg }} aria-hidden="true">
                <svg viewBox="0 0 64 64"><circle cx="32" cy="25" r="10" fill={a.fg} /><path d="M13 54c0-10.5 8.5-18 19-18s19 7.5 19 18z" fill={a.fg} /></svg>
              </span>
              <span className="small">{label}{k === auto ? <span className="secondary"> · consigliato</span> : null}</span>
            </button>
          )
        })}
      </div>
    </section>
  )
}

function Texts({ p, st, set }) {
  const sug = [...st.suggestions]
  while (sug.length < 3) sug.push('')
  const setSug = (i, v) => { const next = [...sug]; next[i] = v; set({ suggestions: next }, ['suggestions']) }
  return (
    <section aria-labelledby="ss-text-h" className="ss-textform">
      <h3 className="ss-h" id="ss-text-h">Testi{p.texts.lang ? ` (${p.texts.lang.toUpperCase()})` : ''}</h3>
      <label className="small" htmlFor="ss-title">Nome dell’assistente</label>
      <input id="ss-title" className="input" value={st.title} maxLength={80} onChange={(e) => set({ title: e.target.value }, ['title'])} />
      <label className="small" htmlFor="ss-welcome">Messaggio di benvenuto</label>
      <textarea id="ss-welcome" className="input" rows={2} value={st.welcome} maxLength={300} onChange={(e) => set({ welcome: e.target.value }, ['welcome'])} />
      <span className="small" id="ss-sug-l">Domande suggerite</span>
      {sug.map((q, i) => (
        <input key={i} className="input" value={q} maxLength={80} aria-labelledby="ss-sug-l" placeholder={i === 0 && !p.texts.suggestions.length ? 'Una domanda che i visitatori fanno spesso' : ''} onChange={(e) => setSug(i, e.target.value)} />
      ))}
      {sug.length < 4 && <button type="button" className="btn ghost sm ss-addq" onClick={() => set({ suggestions: [...sug, ''] })}>Aggiungi una domanda</button>}
      {p.texts.from === 'default' && <p className="small secondary ss-note">Testi semplici nella lingua del sito: non sono riuscito a scriverli dai contenuti, e senza contenuti non propongo domande.</p>}
    </section>
  )
}


function Preparing() {
  return (
    <div className="ss-wrap ss-loading" role="status" aria-live="polite">
      <div className="ss-spinner" aria-hidden="true" />
      <div>
        <b>Stiamo preparando l’aspetto dal sito…</b>
        <p className="small secondary" style={{ margin: '4px 0 0' }}>Logo, colore del marchio e testi nella lingua del sito. Bastano pochi secondi: la lettura completa del sito parte dopo.</p>
      </div>
    </div>
  )
}

/**
 * "Aggiorna dal sito", the one button for the site in Aspetto, in the report and in the portal: it reads the site again
 * (SiteStyleReview, settings mode), adds what it finds to the suggestions and lets the user choose what to apply and
 * where. Without a site it asks for the address first (kept in the kit: the crawler's address does not change). Below
 * it, the state of the automatic reading: in progress, or failed.
 *
 *  onApply(patch, brand): patch for clients.widget ({} when the chat is not ticked), brand { brand_kit, report, portal }
 */
export function SiteUpdate({ client, kit, widget, reading = false, keep = [], onApply }) {
  const known = client.domain || kit?.url || kit?.site?.url || ''
  const [open, setOpen] = useState(false)
  const [ask, setAsk] = useState(false)
  const [addr, setAddr] = useState('')
  const [url, setUrl] = useState(known)
  const go = () => {
    if (!known && !ask) { setAsk(true); return }
    if (ask) {
      const a = addr.trim()
      if (!a) return
      setUrl(/^https?:\/\//i.test(a) ? a : `https://${a}`); setAsk(false)
    } else setUrl(known)
    setOpen(true)
  }
  const failed = !reading && kit?.site && kit.site.ok === false
  return (
    <div className="bp-site">
      <div className="row wrap" style={{ gap: 8, alignItems: 'center' }}>
        {ask && (
          <form className="row" style={{ gap: 6 }} onSubmit={(e) => { e.preventDefault(); go() }}>
            <input className="input sm mono" autoFocus aria-label="Indirizzo del sito" placeholder="www.sito.it" value={addr} onChange={(e) => setAddr(e.target.value)} style={{ width: 200 }} />
            <button type="submit" className="btn sm primary" disabled={!addr.trim()}>Leggi il sito</button>
            <button type="button" className="btn ghost sm" onClick={() => setAsk(false)}>Annulla</button>
          </form>
        )}
        {!ask && <button type="button" className="btn sm" onClick={go} disabled={reading}>{reading ? 'Cerco sul sito…' : 'Aggiorna dal sito'}</button>}
        {reading && <span className="small secondary" role="status">Cerco loghi e colori sul sito: intanto puoi lavorare.</span>}
        {!reading && !known && !ask && <span className="small secondary">Nessun sito: inserisci l’indirizzo per avere loghi e colori.</span>}
      </div>
      {failed && <p className="small secondary ss-note" role="status">Il sito non si è letto{kit.site.reason ? ` (${lower(kit.site.reason)})` : ''}: loghi e colori in uso restano come sono.</p>}
      {open && (
        <Modal open title="Aggiorna dal sito" width={1040} onClose={() => setOpen(false)}>
          <SiteStyleReview client={client} widget={widget || {}} kit={kit} mode="settings" url={url} keep={keep} onCancel={() => setOpen(false)}
            onApply={(patch, _edit, brand) => { setOpen(false); onApply(patch || {}, brand || {}) }} />
        </Modal>
      )}
    </div>
  )
}

/** A reason inside a sentence: no final full stop, and a lowercase first letter (not for an acronym). */
const lower = (t) => String(t).replace(/\.$/, '').replace(/^\p{Lu}(?!\p{Lu})/u, (c) => c.toLowerCase())
