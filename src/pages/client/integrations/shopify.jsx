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
    summary: <>{cfg.password && <span className="shop-pw">Il negozio è protetto da password: i clienti vedono i prodotti in chat, ma aprendo la pagina del prodotto Shopify chiede la password finché non apri il negozio (pannello di Shopify › Negozio online › Preferenze). </span>}L’assistente cerca nel negozio e mostra fino a {caps.max_cards} {caps.max_cards === 1 ? 'prodotto' : 'prodotti'} per risposta{caps.out_of_stock ? ', anche esauriti' : ', solo disponibili'}.{caps.cart ? ' Acquisti in chat accesi: il cliente riempie il carrello in chat e paga sulla cassa di Shopify.' : ''} <span className="mono">{cfg.shop}</span></>,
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
        <label className="ig-switch soon" aria-disabled="true"><input type="checkbox" className="checkbox" disabled /><span><b>Stato degli ordini <span className="badge muted">In arrivo</span></b><span className="small secondary">A che punto è un ordine, con numero ed email del cliente.</span></span></label>
        <CartSwitch cap={cap} setCap={setCap} cfg={cfg} />
      </fieldset>
      <button type="button" className="btn primary flow-main-btn" disabled={busy} onClick={go}>{busy ? 'Salvo…' : 'Avanti'}</button>
    </div>
  )
}

const capOf = (cfg) => {
  const c = cfg?.capabilities || {}
  return { search: c.search !== false, out_of_stock: c.out_of_stock === true, max_cards: MAX.includes(Number(c.max_cards)) ? Number(c.max_cards) : 3, cart: c.cart === true }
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
