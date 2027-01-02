import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase, callFunction } from '../../../lib/supabase'
import { shopError, shopifyConnected } from '../../../lib/integrations'
import { Registry } from './calendar'

/**
 * Integrazioni › Shopify (wa_actions kind 'shopify', no migration: the table of 0036). In the guided path
 * (src/lib/integrations, steps 5–7):
 *  5. connect  address, Client ID and Client secret of the owner's Dev Dashboard app (or an Admin API token of an older
 *              custom app). `actions` shop_connect tries them, reads the shop and its permissions and saves them; the
 *              secret is encrypted on the server and never comes back here. Nothing is switched on yet.
 *  6. caps     sold-out products, how many cards (saved as they are chosen). Stato degli ordini and Acquisti in chat
 *              are shown as "In arrivo".
 *  7. the real test: shop_check must find at least one product the assistant can show; then the search is switched
 *     on. "Collegato" = switched on with a shop that answered.
 * Then: settings with "Prova una ricerca" (the cards as a visitor sees them), the registry of the searches, Scollega.
 */

const MAX = [1, 2, 3, 4]
const adminProducts = (shop) => (shop ? `https://admin.shopify.com/store/${String(shop).replace(/\.myshopify\.com$/, '')}/products` : '')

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

  const cfg = row?.config || {}
  const connected = shopifyConnected(row)
  // the test of the last step and of "Verifica di nuovo": a shop with nothing to show does not count
  const run = async () => {
    const r = await callFunction('actions', { mode: 'shop_check', client_id: client.id })
    if (!r.ok) return r
    const oos = capOf(cfg).out_of_stock
    // the server counts with the same rule as the chat (published on the Online Store, with stock unless sold-out is on)
    const n = r.info?.sellable ?? (oos ? r.info?.online : r.info?.available)
    if (!n) return { ok: false, code: 'no_products', info: { ...r.info, out_of_stock: oos, admin: adminProducts(cfg.shop) } }
    return r
  }
  const caps = capOf(cfg)
  return {
    loading: false,
    connected,
    startAt: cfg.shop ? 'connect' : undefined,
    values: { shopDomain: cfg.shop || '' },
    run,
    finish: async () => {
      const { data, error } = await supabase.from('wa_actions').update({ enabled: true, config: { ...cfg, capabilities: { ...caps, search: true } }, updated_at: new Date().toISOString() }).eq('id', row.id).select('*').single()
      if (error) throw new Error(`Non salvato: ${error.message}`)
      setRow(data)
    },
    flow: {
      connect: ({ next }) => <ShopConnect client={client} row={row} setRow={setRow} next={next} />,
      caps: ({ next }) => <ShopCaps row={row} setRow={setRow} setToast={setToast} next={next} />,
    },
    doneTitle: <>Collegato a «{cfg.shop_name || cfg.shop}»</>,
    summary: <>{cfg.password && <span className="shop-pw">Il negozio è protetto da password: i clienti vedono i prodotti in chat, ma aprendo la pagina del prodotto Shopify chiede la password finché non apri il negozio (pannello di Shopify › Negozio online › Preferenze). </span>}L’assistente cerca nel negozio e mostra fino a {caps.max_cards} {caps.max_cards === 1 ? 'prodotto' : 'prodotti'} per risposta{caps.out_of_stock ? ', anche esauriti' : ', solo disponibili'}.{caps.cart ? ' Acquisti in chat accesi: il cliente riempie il carrello in chat e paga sulla cassa di Shopify.' : ''}{caps.orders ? ' Stato degli ordini acceso: il cliente vede il suo ordine dopo un codice via email.' : ''} <span className="mono">{cfg.shop}</span></>,
    links: (
      <>
        <Link className="btn primary" to={`/clients/${client.id}/tests`}>Prova in chat</Link>
        {cfg.shop_url && <a className="btn" href={cfg.shop_url} target="_blank" rel="noopener">Apri il negozio ↗</a>}
      </>
    ),
    settings: cfg.shop ? <ShopSettings client={client} row={row} setRow={setRow} setToast={setToast} onChange={refresh} /> : null,
    extras: row ? <Registry client={client} reload={reload} kind="shopify" title="Registro" empty="Ancora niente: qui compaiono le ricerche fatte dall’assistente nel negozio, i prodotti che ha mostrato e i carrelli mandati alla cassa, con l’esito. Le conversazioni della scheda Prova non vengono registrate." /> : null,
    disconnect: cfg.shop ? {
      label: 'Scollega il negozio',
      text: 'L’assistente smette di cercare nel negozio e le credenziali vengono cancellate. Il registro resta. L’app nel Dev Dashboard resta: se vuoi, disinstallala dal pannello di Shopify.',
      run: async () => {
        try { await callFunction('actions', { mode: 'shop_disconnect', client_id: client.id }); setToast('Negozio scollegato: credenziali cancellate'); refresh() }
        catch (err) { setToast(`Non riuscito: ${err.message}`) }
      },
    } : null,
    applyHandoff: (h) => {
      if (!h.shop_domain) return null
      sessionStorage.setItem(`shop-handoff:${client.id}`, JSON.stringify({ shop: h.shop_domain, app: h.app_client_id || '' }))
      return 'connect'
    },
  }
}

// ------------------------------------------------------------------ the two steps inside WiSiAgent

function ShopConnect({ client, row, setRow, next }) {
  const cfg = row?.config || {}
  const handed = (() => { try { return JSON.parse(sessionStorage.getItem(`shop-handoff:${client.id}`) || 'null') } catch { return null } })()
  const [edit, setEdit] = useState(!cfg.shop || !!handed)
  const [shop, setShop] = useState(handed?.shop || cfg.shop || '')
  const [auth, setAuth] = useState(handed?.app ? 'client_credentials' : cfg.auth === 'token' ? 'token' : 'client_credentials')
  const [appId, setAppId] = useState(handed?.app || cfg.app_client_id || '')
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [res, setRes] = useState(null)
  useEffect(() => { sessionStorage.removeItem(`shop-handoff:${client.id}`); if (handed) setTimeout(() => document.getElementById('shop-secret')?.focus(), 80) }, [client.id])

  const connect = async (e) => {
    e?.preventDefault()
    setBusy(true); setRes(null)
    try {
      const r = await callFunction('actions', { mode: 'shop_connect', client_id: client.id, shop, auth, app_client_id: appId.trim(), secret: secret.trim() })
      if (r.ok) { setRow(r.row); setSecret(''); setBusy(false); next(); return }
      setRes(r)
    } catch (err) { setRes({ ok: false, code: 'unavailable', detail: err.message }) }
    setBusy(false)
  }

  if (!edit) {
    return (
      <div className="ig-inline-form">
        <div className="ig-result ok" role="status" style={{ width: '100%' }}>
          <span className="ig-result-icon" aria-hidden="true">✓</span>
          <div><b>Negozio collegato: {cfg.shop_name || cfg.shop}</b><div className="small mono">{cfg.shop}</div></div>
        </div>
        <div className="row wrap" style={{ gap: 8 }}>
          <button type="button" className="btn primary flow-main-btn" onClick={next}>Avanti</button>
          <button type="button" className="btn ghost" onClick={() => setEdit(true)}>Cambia negozio o credenziali</button>
        </div>
      </div>
    )
  }
  const canKeep = cfg.shop && cfg.auth === auth
  return (
    <form className="ig-inline-form" onSubmit={connect}>
      <div className="field">
        <label className="label" htmlFor="shop-domain">Indirizzo del negozio</label>
        <input id="shop-domain" className="input mono" autoComplete="off" spellCheck="false" placeholder="nome-negozio.myshopify.com" value={shop} onChange={(e) => setShop(e.target.value)} />
        <div className="hint">Finisce con <span className="mono">.myshopify.com</span> (pannello di Shopify › Impostazioni › Domini). Va bene anche l’indirizzo del pannello, admin.shopify.com/store/…</div>
      </div>
      {auth === 'client_credentials' ? (
        <>
          <div className="field">
            <label className="label" htmlFor="shop-app">Client ID</label>
            <input id="shop-app" className="input mono" autoComplete="off" spellCheck="false" value={appId} onChange={(e) => setAppId(e.target.value)} />
          </div>
          <div className="field">
            <label className="label" htmlFor="shop-secret">Client secret</label>
            <input id="shop-secret" className="input mono" type="password" autoComplete="new-password" spellCheck="false" placeholder={canKeep ? 'Salvato: lascia vuoto per tenerlo' : ''} value={secret} onChange={(e) => setSecret(e.target.value)} />
            <div className="hint">Lo cifriamo e lo usa solo il server: da qui non si vede più.</div>
          </div>
        </>
      ) : (
        <div className="field">
          <label className="label" htmlFor="shop-secret">Token di accesso Admin API</label>
          <input id="shop-secret" className="input mono" type="password" autoComplete="new-password" spellCheck="false" placeholder={canKeep ? 'Salvato: lascia vuoto per tenerlo' : 'shpat_…'} value={secret} onChange={(e) => setSecret(e.target.value)} />
          <div className="hint">Solo per le app personalizzate create nel pannello di Shopify prima del 2026, con il solo permesso di leggere i prodotti.</div>
        </div>
      )}
      <button type="submit" className="btn primary flow-main-btn" disabled={busy || !shop.trim() || (auth === 'client_credentials' && !appId.trim()) || (!secret.trim() && !canKeep)}>{busy ? 'Collego…' : 'Collega il negozio'}</button>
      <button type="button" className="link-btn small" onClick={() => { setAuth(auth === 'token' ? 'client_credentials' : 'token'); setRes(null) }}>
        {auth === 'token' ? 'Usa Client ID e Client secret (consigliato)' : 'Ho un’app creata prima del 2026, con un token shpat_'}
      </button>
      {res && !res.ok && <div className="ig-result ko" role="status"><span className="ig-result-icon" aria-hidden="true">!</span><div><b>Non ancora</b><div>{shopError(res)}</div>{res.detail && <details className="ig-detail"><summary>Dettaglio tecnico</summary><span className="mono">{res.detail}</span></details>}</div></div>}
    </form>
  )
}

function ShopCaps({ row, setRow, setToast, next }) {
  const cfg = row?.config || {}
  const [cap, setCap] = useState(capOf(cfg))
  const [busy, setBusy] = useState(false)
  const extra = (cfg.scopes || []).filter((x) => x !== 'read_products')
  const go = async () => {
    setBusy(true)
    // saved as chosen; the search is switched on by the test of the next step
    const { data, error } = await supabase.from('wa_actions').update({ config: { ...cfg, capabilities: { ...cap, search: true } }, updated_at: new Date().toISOString() }).eq('id', row.id).select('*').single()
    setBusy(false)
    if (error) { setToast(`Non salvato: ${error.message}`); return }
    setRow(data); next()
  }
  return (
    <div className="ig-inline-form">
      {extra.length > 0 && (
        <div className="callout warn small" style={{ width: '100%' }}>L’app ha più permessi del necessario ({extra.join(', ')}). L’assistente usa solo la lettura dei prodotti, ma per sicurezza nel Dev Dashboard, pagina Versioni (Versions), lascia solo <span className="mono">read_products</span>, premi Rilascia (Release) e collega di nuovo.</div>
      )}
      <fieldset className="shop-caps">
        <legend className="label">L’assistente cerca e mostra i prodotti</legend>
        <label className="ig-switch"><input type="checkbox" className="checkbox" checked={cap.out_of_stock} onChange={(e) => setCap({ ...cap, out_of_stock: e.target.checked })} />
          <span><b>Mostrare anche i prodotti esauriti</b><span className="small secondary">Spento: propone solo quello che si può comprare adesso.</span></span></label>
        <div className="field" style={{ maxWidth: 560 }}>
          <label className="label" htmlFor="shop-max">Prodotti al massimo per risposta</label>
          <select id="shop-max" className="select" style={{ width: 'auto' }} value={cap.max_cards} onChange={(e) => setCap({ ...cap, max_cards: Number(e.target.value) })}>
            {MAX.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
          <div className="hint">Meglio pochi: in chat tre schede si leggono ancora bene.</div>
        </div>
        <label className="ig-switch soon" aria-disabled="true"><input type="checkbox" className="checkbox" disabled /><span><b>Stato degli ordini</b><span className="small secondary">Si accende dopo il collegamento, dalle impostazioni: serve un permesso in più sull’app.</span></span></label>
        <CartSwitch cap={cap} setCap={setCap} cfg={cfg} />
      </fieldset>
      <button type="button" className="btn primary flow-main-btn" disabled={busy} onClick={go}>{busy ? 'Salvo…' : 'Avanti'}</button>
    </div>
  )
}

const capOf = (cfg) => {
  const c = cfg?.capabilities || {}
  return { search: c.search !== false, out_of_stock: c.out_of_stock === true, max_cards: MAX.includes(Number(c.max_cards)) ? Number(c.max_cards) : 3, cart: c.cart === true, orders: c.orders === true }
}

/** Acquisti in chat: the cart filled in the chat, paid on Shopify's checkout (commerce/cart.ts). */
function CartSwitch({ cap, setCap, cfg, disabled }) {
  return (
    <>
      <label className="ig-switch"><input type="checkbox" className="checkbox" checked={cap.cart} disabled={disabled} onChange={(e) => setCap({ ...cap, cart: e.target.checked })} />
        <span><b>Acquisti in chat</b><span className="small secondary">{cap.cart
          ? 'Acceso: il cliente sceglie taglia, colore e quantità e riempie il carrello senza uscire dalla chat, poi paga sulla cassa di Shopify. Carte, indirizzi e pagamenti restano a Shopify.'
          : 'Spento: per comprare il cliente apre la pagina del prodotto.'}</span></span></label>
      {cap.cart && cfg?.password && (
        <div className="callout small" style={{ width: '100%' }}>
          <b>Negozio protetto da password.</b> Il carrello funziona, ma la cassa si apre solo dopo la password del negozio. Per provarla fino in fondo: apri il negozio nello stesso browser e inserisci la password (la trovi nel pannello di Shopify › Negozio online › Preferenze), poi in Impostazioni › Pagamenti attiva il gateway di prova di Shopify (cerca «Bogus») e paga con la carta di prova <span className="mono">1</span>, CVV di tre cifre qualsiasi e una scadenza futura.
        </div>
      )}
    </>
  )
}

// ------------------------------------------------------------------ after the connection

function ShopSettings({ client, row, setRow, setToast, onChange }) {
  const [cap, setCap] = useState(capOf(row.config))
  const [busy, setBusy] = useState('')
  const [q, setQ] = useState('')
  const [max, setMax] = useState('')
  const [found, setFound] = useState(null)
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
      <CartSwitch cap={cap} setCap={setCap} cfg={row.config} disabled={!cap.search} />
      <button type="button" className="btn primary" disabled={!!busy || same} onClick={save}>{busy === 'save' ? 'Salvo…' : 'Salva'}</button>
      <OrdersSetup client={client} row={row} setRow={setRow} setToast={setToast} onChange={onChange} />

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

/**
 * Stato degli ordini: off at first. Switching it on goes through a guided path, one step at a time, that adds the
 * permissions to the app already created and checks them (actions function, shop_orders_check).
 */
const ORDER_STEPS = [
  { t: 'Aggiungi il permesso di leggere gli ordini', b: <>Nel <a href="https://dev.shopify.com/dashboard" target="_blank" rel="noopener">Dev Dashboard ↗</a> apri la tua app › <b>Versioni</b> (Versions). In <b>Ambiti</b> (Scopes) lascia <span className="mono">read_products</span> e aggiungi <span className="mono">read_orders</span>. Solo se vuoi anche gli ordini più vecchi di 60 giorni aggiungi <span className="mono">read_all_orders</span>. Premi <b>Rilascia</b> (Release).</> },
  { t: 'Chiedi l’accesso all’email degli ordini', b: <>Sempre nell’app apri <b>Impostazioni</b> (Settings) › <b>Richieste di accesso</b> (Access requests) › <b>Dati protetti dei clienti</b> (Protected customer data access) › <b>Gestisci</b> (Manage). Richiedi il livello 1 e, nel livello 2, il campo <b>Email</b>. Per le app del tuo negozio Shopify lo concede subito. Serve solo a confrontare l’email che scrive il cliente: l’assistente non la vede.</> },
  { t: 'Aggiorna l’installazione', b: <>Nella pagina dell’app, riquadro <b>Installazioni</b> (Installs): se Shopify chiede di aggiornare o di approvare i nuovi permessi, fallo sul tuo negozio. Se non chiede niente, vai avanti.</> },
]

function OrdersSetup({ client, row, setRow, setToast, onChange }) {
  const on = row.config?.capabilities?.orders === true
  const [step, setStep] = useState(-1) // -1 closed; 0..2 the steps; 3 the check
  const [res, setRes] = useState(null)
  const [busy, setBusy] = useState(false)
  const saveOrders = async (value) => {
    setBusy(true)
    const cfg = row.config || {}
    const { data, error } = await supabase.from('wa_actions').update({ config: { ...cfg, capabilities: { ...(cfg.capabilities || {}), orders: value } }, updated_at: new Date().toISOString() }).eq('id', row.id).select('*').single()
    setBusy(false)
    if (error) { setToast(`Non salvato: ${error.message}`); return false }
    setRow(data); onChange(); setToast(value ? 'Stato degli ordini acceso' : 'Stato degli ordini spento')
    return true
  }
  const check = async () => {
    setBusy(true); setRes(null)
    try { setRes(await callFunction('actions', { mode: 'shop_orders_check', client_id: client.id })) }
    catch (err) { setRes({ ok: false, code: 'unavailable', detail: err.message }) }
    setBusy(false)
  }
  const a = res?.access
  return (
    <div className="ig-inline-form" style={{ marginTop: 18 }}>
      <label className="ig-switch"><input type="checkbox" className="checkbox" checked={on || step >= 0} disabled={busy} onChange={async (e) => {
        if (e.target.checked) { setStep(0); setRes(null) } else if (on) await saveOrders(false); else setStep(-1)
      }} />
        <span><b>Stato degli ordini</b><span className="small secondary">{on
          ? 'Acceso: il cliente chiede «dov’è il mio pacco?», conferma chi è con un codice via email e vede il suo ordine in chat.'
          : 'Spento. Per accenderlo serve un permesso in più sull’app: ti guidiamo un passo alla volta.'}</span></span></label>

      {!on && step >= 0 && step < ORDER_STEPS.length && (
        <div className="callout" style={{ width: "100%", display: "block" }}>
          <div className="small secondary">Passo {step + 1} di {ORDER_STEPS.length + 1}</div>
          <b>{ORDER_STEPS[step].t}</b>
          <div className="small" style={{ marginTop: 6 }}>{ORDER_STEPS[step].b}</div>
          <div className="row wrap" style={{ gap: 8, marginTop: 12 }}>
            <button type="button" className="btn" onClick={() => setStep(step - 1)}>{step ? 'Indietro' : 'Annulla'}</button>
            <button type="button" className="btn primary" onClick={() => { const n = step + 1; setStep(n); if (n === ORDER_STEPS.length) check() }}>L’ho fatto</button>
          </div>
        </div>
      )}

      {!on && step === ORDER_STEPS.length && (
        <div className="callout" style={{ width: "100%", display: "block" }}>
          <div className="small secondary">Passo {ORDER_STEPS.length + 1} di {ORDER_STEPS.length + 1}</div>
          <b>Controlliamo che funzioni</b>
          {busy && <div className="small secondary" style={{ marginTop: 6 }}>Controllo i permessi dell’app…</div>}
          {res && !res.ok && !a && <div className="ig-result ko" role="status"><span className="ig-result-icon" aria-hidden="true">!</span><div><b>Non ancora</b><div>{shopError(res)}</div></div></div>}
          {a && !a.read_orders && <div className="ig-result ko" role="status"><span className="ig-result-icon" aria-hidden="true">!</span><div><b>Manca read_orders</b><div>L’app non ha ancora il permesso di leggere gli ordini. Torna al passo 1, controlla di aver premuto Rilascia (Release) e, se Shopify lo chiede, aggiorna l’installazione (passo 3).</div></div></div>}
          {a?.read_orders && a.email === 'missing' && <div className="ig-result ko" role="status"><span className="ig-result-icon" aria-hidden="true">!</span><div><b>Manca l’accesso all’email degli ordini</b><div>Shopify non ci dà l’email degli ordini, quindi non possiamo confermare chi chiede. Torna al passo 2 e richiedi l’accesso ai dati protetti dei clienti (livello 1 e campo Email del livello 2). Su alcuni piani di prova Shopify non lo concede.</div></div></div>}
          {a?.read_orders && a.email !== 'missing' && (
            <div className="ig-result ok" role="status"><span className="ig-result-icon" aria-hidden="true">✓</span><div><b>Permessi a posto</b><div>
              L’app legge gli ordini {a.read_all_orders ? 'di sempre' : 'degli ultimi 60 giorni'}.
              {a.email === 'unknown' && ' Non ci sono ancora ordini per controllare l’accesso alle email: lo vedrai con il primo ordine vero.'}
              {!res.email_configured && ' Attenzione: l’invio delle email non è configurato, quindi i codici non partirebbero.'}
            </div></div></div>
          )}
          <div className="row wrap" style={{ gap: 8, marginTop: 12 }}>
            <button type="button" className="btn" disabled={busy} onClick={() => setStep(0)}>Rivedi i passi</button>
            <button type="button" className="btn" disabled={busy} onClick={check}>Controlla di nuovo</button>
            {a?.read_orders && a.email !== 'missing' && <button type="button" className="btn primary" disabled={busy} onClick={async () => { if (await saveOrders(true)) setStep(-1) }}>Accendi lo stato degli ordini</button>}
          </div>
        </div>
      )}
    </div>
  )
}
