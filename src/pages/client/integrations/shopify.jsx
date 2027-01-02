import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase, callFunction } from '../../../lib/supabase'
import { shopError, shopifyConnected } from '../../../lib/integrations'
import { Registry } from './calendar'

/**
 * Integrazioni › Shopify (wa_actions kind 'shopify', no migration: the table of 0036). Three steps:
 *  1. Collega il negozio: address, Client ID and Client secret of the owner's Dev Dashboard app (or an Admin API token
 *     of an older custom app). `actions` shop_connect tries them, reads the shop and its permissions and saves them;
 *     the secret is encrypted on the server and never comes back here.
 *  2. Cosa può fare l'assistente: search and show products (the only capability today), sold-out products, how many
 *     cards. Stato degli ordini and Acquisti in chat are shown as "In arrivo".
 *  3. Salva: switches the assistant's shop on. "Collegato" = switched on with a shop that answered.
 * Then: "Prova una ricerca" (the cards as a visitor sees them), the registry of the searches, Scollega.
 */

const MAX = [1, 2, 3, 4]

export function useShopifyModel(client, setToast) {
  const [row, setRow] = useState(undefined)
  const [noTable, setNoTable] = useState(false)
  const [reload, setReload] = useState(0)
  useEffect(() => {
    supabase.from('wa_actions').select('*').eq('client_id', client.id).eq('kind', 'shopify').maybeSingle().then(({ data, error }) => {
      if (error) { setNoTable(true); setRow(null); return }
      setRow(data || null)
    })
  }, [client.id, reload])
  const refresh = () => setReload((n) => n + 1)

  if (row === undefined) return { loading: true }
  if (noTable) return { loading: false, blocked: <div className="callout warn">Le azioni non sono ancora attive su questo database: esegui la migrazione <span className="mono">0036_actions.sql</span>.</div> }

  const connected = shopifyConnected(row)
  return {
    loading: false,
    connected,
    values: { shopDomain: row?.config?.shop || '' },
    run: async () => {
      const r = await callFunction('actions', { mode: 'shop_check', client_id: client.id })
      return r
    },
    slots: { wizard: <ShopWizard client={client} row={row} setRow={setRow} setToast={setToast} onSaved={refresh} /> },
    settings: row?.config?.shop ? <ShopSettings client={client} row={row} setRow={setRow} setToast={setToast} onChange={refresh} /> : null,
    settingsEmpty: 'Le impostazioni compaiono qui quando il negozio è collegato (passaggio 4 della guida).',
    extras: row ? <Registry client={client} reload={reload} kind="shopify" title="Registro delle ricerche" empty="Ancora niente: qui compare ogni ricerca fatta dall’assistente nel negozio e i prodotti che ha mostrato, con l’esito. Le conversazioni della scheda Prova non vengono registrate." /> : null,
    applyHandoff: (h) => {
      if (h.shop_domain) sessionStorage.setItem(`shop-handoff:${client.id}`, JSON.stringify({ shop: h.shop_domain, app: h.app_client_id || '' }))
      document.getElementById('shop-wizard')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      window.dispatchEvent(new Event('shop-handoff'))
    },
  }
}

// ------------------------------------------------------------------ the three steps

function ShopWizard({ client, row, setRow, setToast, onSaved }) {
  const cfg = row?.config || {}
  const [step, setStep] = useState(cfg.shop ? (row?.enabled ? 0 : 2) : 1) // 0 = done (summary)
  const [shop, setShop] = useState(cfg.shop || '')
  const [auth, setAuth] = useState(cfg.auth === 'token' ? 'token' : 'client_credentials')
  const [appId, setAppId] = useState(cfg.app_client_id || '')
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [res, setRes] = useState(null)
  const [cap, setCap] = useState(capOf(cfg))
  // disconnected from the settings: back to the first step
  useEffect(() => { if (!cfg.shop) setStep(1) }, [cfg.shop])

  // data the shop owner sent back from the public guide ("Usa questi dati")
  useEffect(() => {
    const take = () => {
      try {
        const h = JSON.parse(sessionStorage.getItem(`shop-handoff:${client.id}`) || 'null')
        if (!h) return
        sessionStorage.removeItem(`shop-handoff:${client.id}`)
        setStep(1); setShop(h.shop || ''); if (h.app) { setAuth('client_credentials'); setAppId(h.app) }
        setTimeout(() => document.getElementById('shop-secret')?.focus(), 80)
      } catch { /* nothing */ }
    }
    take()
    window.addEventListener('shop-handoff', take)
    return () => window.removeEventListener('shop-handoff', take)
  }, [client.id])

  const connect = async (e) => {
    e?.preventDefault()
    setBusy(true); setRes(null)
    try {
      const r = await callFunction('actions', { mode: 'shop_connect', client_id: client.id, shop, auth, app_client_id: appId.trim(), secret: secret.trim() })
      setRes(r)
      if (r.ok) { setRow(r.row); setSecret(''); setStep(2) }
    } catch (err) { setRes({ ok: false, code: 'unavailable', detail: err.message }) }
    setBusy(false)
  }
  const save = async () => {
    setBusy(true)
    const { data, error } = await supabase.from('wa_actions').update({ enabled: cap.search, config: { ...(row.config || {}), capabilities: cap }, updated_at: new Date().toISOString() }).eq('id', row.id).select('*').single()
    setBusy(false)
    if (error) { setToast(`Non salvato: ${error.message}`); return }
    setRow(data); setStep(0); onSaved()
    setToast(cap.search ? 'Salvato: l’assistente ora cerca nel negozio' : 'Salvato (ricerca dei prodotti spenta)')
  }

  if (step === 0 && cfg.shop) {
    return (
      <div className="ig-inline-form shop-done" id="shop-wizard">
        <div><b>Collegato a {cfg.shop_name || cfg.shop}</b> <span className="small secondary mono">{cfg.shop}</span></div>
        <div className="small secondary">L’assistente cerca e mostra i prodotti. Cosa può fare lo cambi nelle Impostazioni qui sotto.</div>
        <div className="row wrap" style={{ gap: 8 }}>
          <Link className="btn sm primary" to={`/clients/${client.id}/tests`}>Prova in chat</Link>
          <button type="button" className="btn sm" onClick={() => { setStep(1); setRes(null) }}>Cambia negozio o credenziali</button>
        </div>
      </div>
    )
  }

  return (
    <div className="shop-wizard" id="shop-wizard">
      <ol className="shop-steps" aria-label="Collegamento in tre passi">
        {['Collega il negozio', 'Cosa può fare', 'Salva'].map((t, i) => (
          <li key={t} className={step === i + 1 ? 'on' : step > i + 1 || (step === 0) ? 'done' : ''} aria-current={step === i + 1 ? 'step' : undefined}>
            <span className="shop-step-n" aria-hidden="true">{step > i + 1 ? '✓' : i + 1}</span>{t}
          </li>
        ))}
      </ol>

      {step === 1 && (
        <form className="ig-inline-form" onSubmit={connect}>
          <div className="field">
            <label className="label" htmlFor="shop-domain">Indirizzo del negozio</label>
            <input id="shop-domain" className="input mono" autoComplete="off" spellCheck="false" placeholder="nome-negozio.myshopify.com" value={shop} onChange={(e) => setShop(e.target.value)} />
            <div className="hint">Quello che finisce con <span className="mono">.myshopify.com</span>: lo trovi in Shopify in Impostazioni › Domini. Va bene anche l’indirizzo del pannello (admin.shopify.com/store/…).</div>
          </div>
          <div className="seg" role="radiogroup" aria-label="Tipo di credenziali">
            <label><input type="radio" name="shop-auth" checked={auth === 'client_credentials'} onChange={() => setAuth('client_credentials')} /> App del Dev Dashboard <span className="small secondary">(consigliato)</span></label>
            <label><input type="radio" name="shop-auth" checked={auth === 'token'} onChange={() => setAuth('token')} /> Ho già un token Admin API (shpat_…)</label>
          </div>
          {auth === 'client_credentials' ? (
            <>
              <div className="field">
                <label className="label" htmlFor="shop-app">Client ID</label>
                <input id="shop-app" className="input mono" autoComplete="off" spellCheck="false" value={appId} onChange={(e) => setAppId(e.target.value)} />
              </div>
              <div className="field">
                <label className="label" htmlFor="shop-secret">Client secret</label>
                <input id="shop-secret" className="input mono" type="password" autoComplete="new-password" spellCheck="false" placeholder={cfg.shop && cfg.auth !== 'token' ? 'Salvato: lascia vuoto per tenerlo' : ''} value={secret} onChange={(e) => setSecret(e.target.value)} />
                <div className="hint">Lo cifriamo e lo usa solo il server: non lo vede più nessuno, nemmeno tu da qui.</div>
              </div>
            </>
          ) : (
            <div className="field">
              <label className="label" htmlFor="shop-secret">Token di accesso Admin API</label>
              <input id="shop-secret" className="input mono" type="password" autoComplete="new-password" spellCheck="false" placeholder={cfg.shop && cfg.auth === 'token' ? 'Salvato: lascia vuoto per tenerlo' : 'shpat_…'} value={secret} onChange={(e) => setSecret(e.target.value)} />
              <div className="hint">Solo per le app personalizzate create nel pannello di Shopify prima del 2026. Deve avere solo il permesso di lettura dei prodotti.</div>
            </div>
          )}
          <div className="row wrap" style={{ gap: 8 }}>
            <button type="submit" className="btn primary" disabled={busy || !shop.trim() || (auth === 'client_credentials' && !appId.trim()) || (!secret.trim() && !(cfg.shop && cfg.auth === auth))}>{busy ? 'Collego…' : 'Collega il negozio'}</button>
            {cfg.shop && <button type="button" className="btn ghost" onClick={() => setStep(row?.enabled ? 0 : 2)}>Annulla</button>}
          </div>
          {res && !res.ok && <div className="ig-result ko" role="status"><span className="ig-result-icon" aria-hidden="true">!</span><div><b>Non ancora</b><div>{shopError(res)}</div>{res.detail && <details className="ig-detail"><summary>Dettaglio tecnico</summary><span className="mono">{res.detail}</span></details>}</div></div>}
        </form>
      )}

      {step === 2 && (
        <div className="ig-inline-form">
          {res?.ok && (
            <div className="ig-result ok" role="status" style={{ width: '100%' }}>
              <span className="ig-result-icon" aria-hidden="true">✓</span>
              <div><b>Negozio collegato: {res.info?.name}</b><div className="small">Permessi dell’app: {(res.info?.scopes || []).join(', ') || 'read_products'}.</div></div>
            </div>
          )}
          {(res?.info?.extra?.length > 0 || (!res && (cfg.scopes || []).some((s) => s !== 'read_products'))) && (
            <div className="callout warn small" style={{ width: '100%' }}>L’app ha più permessi del necessario ({(res?.info?.extra || (cfg.scopes || []).filter((s) => s !== 'read_products')).join(', ')}). L’assistente usa solo la lettura dei prodotti, ma per sicurezza nel Dev Dashboard lascia solo <span className="mono">read_products</span>, rilascia una nuova versione e collega di nuovo.</div>
          )}
          <fieldset className="shop-caps">
            <legend className="label">Cosa può fare l’assistente</legend>
            <label className="ig-switch"><input type="checkbox" className="checkbox" checked={cap.search} onChange={(e) => setCap({ ...cap, search: e.target.checked })} />
              <span><b>Cercare e mostrare i prodotti</b><span className="small secondary">Capisce richieste come «un regalo sotto i 50 euro» e propone pochi prodotti adatti, con foto, prezzo, disponibilità e varianti lette dal negozio in quel momento.</span></span></label>
            <label className="ig-switch"><input type="checkbox" className="checkbox" checked={cap.out_of_stock} disabled={!cap.search} onChange={(e) => setCap({ ...cap, out_of_stock: e.target.checked })} />
              <span><b>Mostrare anche i prodotti esauriti</b><span className="small secondary">Spento: propone solo quello che si può comprare adesso.</span></span></label>
            <div className="field" style={{ maxWidth: 560 }}>
              <label className="label" htmlFor="shop-max">Prodotti al massimo per risposta</label>
              <select id="shop-max" className="select" style={{ width: 'auto' }} value={cap.max_cards} disabled={!cap.search} onChange={(e) => setCap({ ...cap, max_cards: Number(e.target.value) })}>
                {MAX.map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
              <div className="hint">Meglio pochi: in chat tre schede si leggono ancora bene.</div>
            </div>
            <label className="ig-switch soon" aria-disabled="true"><input type="checkbox" className="checkbox" disabled /><span><b>Stato degli ordini <span className="badge muted">In arrivo</span></b><span className="small secondary">A che punto è un ordine, con numero ed email del cliente.</span></span></label>
            <label className="ig-switch soon" aria-disabled="true"><input type="checkbox" className="checkbox" disabled /><span><b>Acquisti in chat <span className="badge muted">In arrivo</span></b><span className="small secondary">Il carrello pronto da pagare sul negozio, dopo la conferma del cliente.</span></span></label>
          </fieldset>
          <button type="button" className="btn primary" onClick={() => setStep(3)}>Avanti</button>
        </div>
      )}

      {step === 3 && (
        <div className="ig-inline-form">
          <div>
            <b>Riepilogo</b>
            <ul className="small shop-summary">
              <li>Negozio: {cfg.shop_name || cfg.shop} <span className="mono secondary">{cfg.shop}</span></li>
              <li>{cap.search ? `Cerca e mostra fino a ${cap.max_cards} ${cap.max_cards === 1 ? 'prodotto' : 'prodotti'} per risposta${cap.out_of_stock ? ', anche esauriti' : ', solo disponibili'}` : 'Ricerca dei prodotti spenta'}</li>
              <li>Solo lettura: l’assistente non modifica niente nel negozio.</li>
            </ul>
          </div>
          <div className="row wrap" style={{ gap: 8 }}>
            <button type="button" className="btn ghost" onClick={() => setStep(2)}>Indietro</button>
            <button type="button" className="btn primary" disabled={busy} onClick={save}>{busy ? 'Salvo…' : 'Salva'}</button>
          </div>
        </div>
      )}
    </div>
  )
}

const capOf = (cfg) => {
  const c = cfg?.capabilities || {}
  return { search: c.search !== false, out_of_stock: c.out_of_stock === true, max_cards: MAX.includes(Number(c.max_cards)) ? Number(c.max_cards) : 3 }
}

// ------------------------------------------------------------------ after the connection

function ShopSettings({ client, row, setRow, setToast, onChange }) {
  const [cap, setCap] = useState(capOf(row.config))
  const [busy, setBusy] = useState('')
  const [q, setQ] = useState('')
  const [max, setMax] = useState('')
  const [found, setFound] = useState(null)
  const [confirmOff, setConfirmOff] = useState(false)
  useEffect(() => { setCap(capOf(row.config)) }, [row])
  const same = JSON.stringify(cap) === JSON.stringify(capOf(row.config))
  const save = async () => {
    setBusy('save')
    const { data, error } = await supabase.from('wa_actions').update({ enabled: cap.search, config: { ...(row.config || {}), capabilities: cap }, updated_at: new Date().toISOString() }).eq('id', row.id).select('*').single()
    setBusy('')
    if (error) { setToast(`Non salvato: ${error.message}`); return }
    setRow(data); onChange(); setToast('Salvato')
  }
  const search = async (e) => {
    e.preventDefault()
    setBusy('search'); setFound(null)
    try { setFound(await callFunction('actions', { mode: 'shop_search', client_id: client.id, keywords: q, max_price: max ? Number(String(max).replace(',', '.')) : null })) }
    catch (err) { setFound({ ok: false, code: 'unavailable', detail: err.message }) }
    setBusy('')
  }
  const disconnect = async () => {
    setBusy('off')
    try { await callFunction('actions', { mode: 'shop_disconnect', client_id: client.id }); setToast('Negozio scollegato: credenziali cancellate'); onChange() }
    catch (err) { setToast(`Non riuscito: ${err.message}`) }
    setBusy(''); setConfirmOff(false)
  }
  return (
    <>
      <div className="small secondary" style={{ marginBottom: 12 }}>Negozio: <b>{row.config.shop_name || row.config.shop}</b> · <span className="mono">{row.config.shop}</span>{row.config.shop_url && <> · <a href={row.config.shop_url} target="_blank" rel="noopener">apri il negozio</a></>}</div>
      <label className="ig-switch"><input type="checkbox" className="checkbox" checked={cap.search} onChange={(e) => setCap({ ...cap, search: e.target.checked })} />
        <span><b>Cercare e mostrare i prodotti</b><span className="small secondary">{cap.search ? 'Acceso: l’assistente cerca nel negozio quando un cliente chiede un prodotto o un consiglio.' : 'Spento: l’assistente non cerca nel negozio.'}</span></span></label>
      <label className="ig-switch"><input type="checkbox" className="checkbox" checked={cap.out_of_stock} disabled={!cap.search} onChange={(e) => setCap({ ...cap, out_of_stock: e.target.checked })} />
        <span><b>Mostrare anche i prodotti esauriti</b><span className="small secondary">Spento: propone solo quello che si può comprare adesso.</span></span></label>
      <div className="field" style={{ maxWidth: 560 }}>
        <label className="label" htmlFor="shop-max-s">Prodotti al massimo per risposta</label>
        <select id="shop-max-s" className="select" style={{ width: 'auto' }} value={cap.max_cards} disabled={!cap.search} onChange={(e) => setCap({ ...cap, max_cards: Number(e.target.value) })}>
          {MAX.map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </div>
      <button type="button" className="btn primary" disabled={!!busy || same} onClick={save}>{busy === 'save' ? 'Salvo…' : 'Salva'}</button>

      <form className="ig-inline-form" style={{ marginTop: 18 }} onSubmit={search}>
        <b>Prova una ricerca</b>
        <div className="small secondary">Cerchiamo nel negozio come farebbe l’assistente e ti mostriamo le schede che vedrebbe il cliente.</div>
        <div className="row wrap" style={{ gap: 8, width: '100%' }}>
          <input className="input" style={{ flex: '2 1 200px' }} aria-label="Parole da cercare" placeholder="es. candela, tazza, maglione" value={q} onChange={(e) => setQ(e.target.value)} />
          <input className="input" style={{ flex: '1 1 110px' }} aria-label="Prezzo massimo" inputMode="decimal" placeholder="Fino a (€)" value={max} onChange={(e) => setMax(e.target.value)} />
          <button type="submit" className="btn" disabled={!!busy}>{busy === 'search' ? 'Cerco…' : 'Cerca'}</button>
        </div>
        {found && !found.ok && <div className="ig-result ko" role="status"><span className="ig-result-icon" aria-hidden="true">!</span><div><b>Il negozio non risponde</b><div>{shopError(found)}</div>{found.detail && <details className="ig-detail"><summary>Dettaglio tecnico</summary><span className="mono">{found.detail}</span></details>}</div></div>}
        {found?.ok && !found.found && <div className="small">Nessun prodotto trovato{cap.out_of_stock ? '' : ' tra quelli disponibili'}. Prova altre parole, o lascia vuoto per vedere gli ultimi prodotti.</div>}
        {found?.ok && found.found > 0 && <ProductCards block={found.block} />}
      </form>

      <div style={{ marginTop: 18 }}>
        {!confirmOff ? <button type="button" className="btn ghost danger" onClick={() => setConfirmOff(true)}>Scollega il negozio</button> : (
          <div className="callout warn small">
            L’assistente smette di cercare nel negozio e le credenziali vengono cancellate. Il registro resta.
            <div className="row" style={{ gap: 8, marginTop: 8 }}>
              <button type="button" className="btn sm danger" disabled={busy === 'off'} onClick={disconnect}>{busy === 'off' ? 'Scollego…' : 'Scollega'}</button>
              <button type="button" className="btn sm ghost" onClick={() => setConfirmOff(false)}>Annulla</button>
            </div>
          </div>
        )}
      </div>
    </>
  )
}

/** The cards as the widget draws them (widget/chat-ui.js .prod), for the test search. */
export function ProductCards({ block }) {
  return (
    <div className="shop-cards">
      {(block?.items || []).map((p) => (
        <div key={p.id} className={`shop-card${p.available === false ? ' out' : ''}`}>
          <div className="shop-card-ph">{p.image ? <img src={p.image} alt={p.alt || p.title} loading="lazy" referrerPolicy="no-referrer" /> : null}</div>
          <div className="shop-card-info">
            <b className="shop-card-name">{p.title}</b>
            <div className="shop-card-price"><b>{p.price}</b>{p.was && <s className="secondary">{p.was}</s>}</div>
            <div className="small shop-card-stock">{p.stock}</div>
            {(p.options || []).map((o) => <div key={o.name} className="small secondary">{o.name}: {o.values.map((x, i) => <span key={x.v}>{i ? ', ' : ''}{x.ok ? x.v : <s>{x.v}</s>}</span>)}</div>)}
          </div>
          <a className="btn sm primary shop-card-go" href={p.url} target="_blank" rel="noopener">{p.button} ↗</a>
        </div>
      ))}
    </div>
  )
}
