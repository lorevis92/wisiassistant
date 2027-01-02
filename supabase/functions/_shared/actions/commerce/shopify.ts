// deno-lint-ignore-file no-explicit-any
import { NetError, safeFetch } from '../../net.ts'
import { type Found, type Money, type Product, type Search, ShopError, type ShopConn, type ShopInfo, type ShopProvider } from './types.ts'
import { matches, score, termsOf } from './terms.ts'

/**
 * SHOPIFY, read only (permission read_products). How the shop is connected, as Shopify asks since 1 January 2026
 * (https://shopify.dev/docs/apps/build/authentication-authorization/client-credentials-grant):
 *  - the owner creates an app for their own shop in the Dev Dashboard (dev.shopify.com), gives it only read_products,
 *    releases a version and installs it on the shop; then copies Client ID and Client secret from the app's Settings;
 *  - the server exchanges them for an access token (POST /admin/oauth/access_token, grant_type=client_credentials),
 *    valid 24 hours, kept in memory only and asked again when it runs out. The secret is encrypted (wa_action_secrets
 *    `client_secret`); the Client ID is in config.
 *  - shops that already have a custom app made in the Shopify admin before 2026 can paste its Admin API token
 *    (shpat_…) instead: config.auth 'token', secret `access_token`.
 * The token works only for shops of the same Shopify organisation as the app: that is why the app is the owner's own.
 *
 * On sale = active and published on the Online Store (publishedAt, readable with read_products). Not onlineStoreUrl:
 * Shopify leaves it empty while the shop is protected by a password, as every development store is; the product page
 * is then built from the shop's domain and the handle (https://<domain>/products/<handle>).
 *
 * config: { shop: 'negozio.myshopify.com', auth: 'client_credentials' | 'token', app_client_id, shop_name, shop_url,
 *           currency, scopes[], connected_at, capabilities }
 */

export const SHOPIFY_API_VERSION = Deno.env.get('SHOPIFY_API_VERSION') || '2026-10'
const TIMEOUT_MS = 8_000
const MAX_BYTES = 768 * 1024

/** "negozio", "negozio.myshopify.com", "https://admin.shopify.com/store/negozio/…" → "negozio.myshopify.com" (or null). */
export function normalizeShop(raw: string): string | null {
  let s = String(raw || '').trim().toLowerCase()
  const admin = s.match(/admin\.shopify\.com\/store\/([a-z0-9][a-z0-9-]*)/)
  if (admin) s = admin[1]
  s = s.replace(/^https?:\/\//, '').replace(/[/?#].*$/, '')
  if (/^[a-z0-9][a-z0-9-]{0,60}$/.test(s)) s = `${s}.myshopify.com`
  return /^[a-z0-9][a-z0-9-]{0,60}\.myshopify\.com$/.test(s) ? s : null
}

// ------------------------------------------------------------------ access token
const tokens = new Map<string, { token: string; until: number }>()
export const forgetToken = (actionId: string) => tokens.delete(actionId)

/** The token to use: the pasted Admin API token, or a client-credentials token (cached until 5 minutes before it ends). */
async function accessToken(conn: ShopConn): Promise<string> {
  const cfg = conn.config || {}
  const secret = await conn.secret()
  if (!secret) throw new ShopError('auth', 'Manca la credenziale: collega di nuovo il negozio')
  if (cfg.auth === 'token') return secret
  const hit = tokens.get(conn.actionId)
  if (hit && hit.until > Date.now()) return hit.token
  const t = await exchange(cfg.shop, cfg.app_client_id, secret)
  tokens.set(conn.actionId, { token: t.token, until: Date.now() + Math.max(60, t.expires_in - 300) * 1000 })
  if (tokens.size > 500) tokens.delete(tokens.keys().next().value!)
  return t.token
}

/** Client ID + Client secret → access token (client credentials grant). */
export async function exchange(shop: string, clientId: string, clientSecret: string): Promise<{ token: string; scope: string; expires_in: number }> {
  if (!normalizeShop(shop)) throw new ShopError('bad_shop', 'Indirizzo del negozio non valido')
  if (!clientId || !clientSecret) throw new ShopError('auth', 'Mancano Client ID o Client secret')
  const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret }).toString()
  let r
  try {
    r = await safeFetch(`https://${shop}/admin/oauth/access_token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body, timeoutMs: TIMEOUT_MS, maxBytes: 64 * 1024 })
  } catch (e) { throw netError(e) }
  let j: any = null
  try { j = JSON.parse(r.text) } catch { /* not JSON */ }
  if (r.ok && j?.access_token) return { token: String(j.access_token), scope: String(j.scope || ''), expires_in: Number(j.expires_in) || 86399 }
  const code = String(j?.error || j?.errors || '').toLowerCase()
  if (r.status === 404) throw new ShopError('not_found', `Negozio non trovato (${shop})`)
  if (/shop_not_permitted/.test(code)) throw new ShopError('not_permitted', 'L’app non appartiene alla stessa organizzazione Shopify del negozio (shop_not_permitted)')
  if (/invalid_client|unauthorized|invalid/.test(code) || r.status === 400 || r.status === 401) throw new ShopError('auth', `Client ID o Client secret non validi, oppure app non installata sul negozio (${r.status}${code ? ` ${code}` : ''})`)
  if (r.status === 429) throw new ShopError('rate', 'Shopify: troppe richieste (429)')
  throw new ShopError('unavailable', `Shopify ha risposto ${r.status}${code ? ` ${code}` : ''}`)
}

function netError(e: unknown) {
  if (e instanceof ShopError) return e
  if (e instanceof NetError && e.code === 'timeout') return new ShopError('timeout', e.message)
  if (e instanceof NetError && e.code === 'dns') return new ShopError('not_found', 'Il negozio non esiste: controlla l’indirizzo .myshopify.com')
  return new ShopError('unavailable', (e as Error)?.message || String(e))
}

// ------------------------------------------------------------------ GraphQL Admin API
async function gql(conn: ShopConn, query: string, variables: Record<string, unknown> = {}, retried = false): Promise<any> {
  const shop = conn.config?.shop
  if (!normalizeShop(shop)) throw new ShopError('bad_shop', 'Indirizzo del negozio non valido')
  const token = await accessToken(conn)
  let r
  try {
    r = await safeFetch(`https://${shop}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`, {
      method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', 'x-shopify-access-token': token },
      body: JSON.stringify({ query, variables }), timeoutMs: TIMEOUT_MS, maxBytes: MAX_BYTES,
    })
  } catch (e) { throw netError(e) }
  if (r.status === 401 && conn.config?.auth !== 'token' && !retried) { forgetToken(conn.actionId); return gql(conn, query, variables, true) } // token ended early
  if (r.status === 401) throw new ShopError('auth', 'Accesso rifiutato (401): la credenziale non vale più')
  if (r.status === 402) throw new ShopError('unavailable', 'Il negozio non è attivo (402: pagamento del piano o negozio in pausa)')
  if (r.status === 403) throw new ShopError('scope', 'Accesso rifiutato (403): manca il permesso read_products')
  if (r.status === 404) throw new ShopError('not_found', 'Negozio o versione dell’API non trovati (404)')
  if (r.status === 429) throw new ShopError('rate', 'Shopify: troppe richieste (429)')
  if (!r.ok) throw new ShopError('unavailable', `Shopify ha risposto ${r.status}`)
  let j: any
  try { j = JSON.parse(r.text) } catch { throw new ShopError('unavailable', 'Risposta di Shopify non leggibile') }
  const errs = Array.isArray(j?.errors) ? j.errors : j?.errors ? [j.errors] : []
  if (errs.length) {
    const msg = errs.map((e: any) => e?.message || String(e)).join('; ').slice(0, 400)
    if (errs.some((e: any) => e?.extensions?.code === 'ACCESS_DENIED') || /access denied|read_products/i.test(msg)) throw new ShopError('scope', `Manca il permesso read_products: ${msg}`)
    if (errs.some((e: any) => e?.extensions?.code === 'THROTTLED')) throw new ShopError('rate', 'Shopify: troppe richieste (THROTTLED)')
    if (!j?.data) throw new ShopError('unavailable', `Shopify: ${msg}`)
  }
  return j.data
}

const PRODUCT = `id title handle status publishedAt vendor productType tags onlineStoreUrl description(truncateAt: 240)
  featuredMedia { preview { image { url(transform: { maxWidth: 480, maxHeight: 480 }) altText } } }
  priceRangeV2 { minVariantPrice { amount currencyCode } maxVariantPrice { amount currencyCode } }
  variants(first: 20) { nodes { id title price compareAtPrice availableForSale selectedOptions { name value } } }`
// one product in full (cards, detail in the chat, cart): more photos, every variant with its own photo
const PRODUCT_FULL = PRODUCT.replace('variants(first: 20) { nodes { id title', 'media(first: 6) { nodes { preview { image { url(transform: { maxWidth: 900, maxHeight: 900 }) } } } }\n  variants(first: 50) { nodes { id title image { url(transform: { maxWidth: 480, maxHeight: 480 }) }')
const SHOP = `shop { name currencyCode primaryDomain { url } }`

const money = (m: any, currency?: string): Money | null => {
  if (m == null) return null
  const amount = Number(typeof m === 'object' ? m.amount : m)
  if (!Number.isFinite(amount)) return null
  return { amount, currency: String((typeof m === 'object' && m.currencyCode) || currency || '') }
}
function toProduct(p: any, shop: ShopInfo): Product {
  const currency = shop.currency
  const variants = (p?.variants?.nodes || []).map((v: any) => ({
    id: String(v.id), title: String(v.title || ''), price: money(v.price, currency), compare_at: money(v.compareAtPrice, currency),
    available: v.availableForSale === true, options: (v.selectedOptions || []).map((o: any) => ({ name: String(o.name || ''), value: String(o.value || '') })),
    image: v.image?.url && /^https:\/\//.test(v.image.url) ? String(v.image.url) : null,
  }))
  const images = (p?.media?.nodes || []).map((m: any) => m?.preview?.image?.url).filter((u: any) => typeof u === 'string' && /^https:\/\//.test(u)).slice(0, 6)
  const min = money(p?.priceRangeV2?.minVariantPrice, currency)
  // the highest compare-at price of the variants that cost the minimum: "was 39,90 €" next to "29,90 €"
  const cheapest = variants.filter((v: any) => v.price && min && v.price.amount === min.amount)
  const was = cheapest.map((v: any) => v.compare_at).filter((c: any) => c && min && c.amount > min.amount).sort((a: any, b: any) => b.amount - a.amount)[0] || null
  const img = p?.featuredMedia?.preview?.image
  return {
    id: String(p.id), title: String(p.title || ''),
    url: p.onlineStoreUrl ? String(p.onlineStoreUrl) : p.handle ? `${shop.url.replace(/\/+$/, '')}/products/${encodeURIComponent(String(p.handle))}` : shop.url,
    on_sale: p.status === 'ACTIVE' && !!p.publishedAt,
    image: img?.url && /^https:\/\//.test(img.url) ? String(img.url) : null, image_alt: img?.altText ? String(img.altText) : null,
    ...(images.length ? { images } : {}),
    description: String(p.description || '').replace(/\s+/g, ' ').trim(), type: String(p.productType || ''), vendor: String(p.vendor || ''),
    tags: Array.isArray(p.tags) ? p.tags.map(String).slice(0, 12) : [],
    price_min: min, price_max: money(p?.priceRangeV2?.maxVariantPrice, currency), compare_at: was,
    available: variants.some((v: any) => v.available), variants,
  }
}
const shopOf = (d: any, conn: ShopConn): ShopInfo => ({
  name: String(d?.shop?.name || conn.config?.shop_name || ''),
  url: String(d?.shop?.primaryDomain?.url || conn.config?.shop_url || `https://${conn.config?.shop}`),
  currency: String(d?.shop?.currencyCode || conn.config?.currency || 'EUR'),
})

/**
 * Shopify's search terms: each stem as a prefix ("felp*" finds Felpa and Felpe) joined by OR, with its synonyms
 * (terms.ts), only active products published on the Online Store, price limits. No product words: every product.
 */
export function searchQuery(q: Search) {
  const t = termsOf(String(q.keywords || '').replace(/[()":\\*]/g, ' '))
  const parts = [t.stems.length ? `(${t.stems.map((x) => `${x}*`).join(' OR ')})` : '', 'status:active', 'published_status:online_store_channel']
  if (q.max_price != null && Number.isFinite(q.max_price) && q.max_price > 0) parts.push(`price:<=${Number(q.max_price)}`)
  if (q.min_price != null && Number.isFinite(q.min_price) && q.min_price > 0) parts.push(`price:>=${Number(q.min_price)}`)
  return { query: parts.filter(Boolean).join(' '), relevance: t.stems.length > 0, terms: t }
}

const inPrice = (p: Product, q: Search) => {
  const v = p.price_min?.amount
  if (v == null) return true
  if (q.max_price && v > q.max_price) return false
  if (q.min_price && (p.price_max?.amount ?? v) < q.min_price) return false
  return true
}
/** A failure of the search itself (syntax, a filter the shop does not know): the local matching takes over. */
const soft = (e: unknown) => e instanceof ShopError && e.code === 'unavailable'

/**
 * Whether the online store asks for a password (every development store, and shops not yet opened): the storefront
 * sends visitors to /password. Only a notice for the owner: the products are shown in chat all the same. undefined =
 * could not tell.
 */
async function passwordProtected(shop: string): Promise<boolean | undefined> {
  if (!normalizeShop(shop)) return undefined
  try {
    const r = await safeFetch(`https://${shop}/`, { headers: { accept: 'text/html' }, timeoutMs: 5_000, maxBytes: 512 * 1024 })
    return /^\/password\/?$/.test(new URL(r.url).pathname) || /form_type"?\s*value="storefront_password"/.test(r.text)
  } catch (e) {
    // a full home page (too big for the small password page) is an open store
    return e instanceof NetError && e.code === 'too_big' ? false : undefined
  }
}

/**
 * The shop's plan (Shop.plan: publicDisplayName "Trial", "Inactive", "Paused"…, partnerDevelopment), read apart so
 * that a shop refusing it does not break the connection. A shop on a free trial or without a plan can show
 * "This store is not yet configured to accept orders" at the checkout: Shopify gives no field that says it for sure,
 * so this is only a notice for the owner.
 */
async function planOf(conn: ShopConn): Promise<{ plan?: string; partner?: boolean }> {
  try {
    const d = await gql(conn, `{ shop { plan { publicDisplayName partnerDevelopment } } }`)
    const p = d?.shop?.plan
    return p ? { plan: String(p.publicDisplayName || ''), partner: p.partnerDevelopment === true } : {}
  } catch { return {} }
}

/**
 * What the app may read for Stato degli ordini (the check of the guided steps in the app): read_orders (last 60
 * days), read_all_orders (older ones, optional) and the protected customer data that gives the order's email
 * (without it Shopify answers null). A new token first, so permissions added a minute ago count.
 */
export async function ordersAccess(conn: ShopConn) {
  forgetToken(conn.actionId)
  const d = await gql(conn, `{ currentAppInstallation { accessScopes { handle } } }`)
  const scopes: string[] = (d?.currentAppInstallation?.accessScopes || []).map((s: any) => String(s.handle))
  const out = { scopes, read_orders: scopes.includes('read_orders') || scopes.includes('write_orders'), read_all_orders: scopes.includes('read_all_orders'), orders: 0, email: 'unknown' as 'ok' | 'missing' | 'unknown', detail: '' }
  if (!out.read_orders) return out
  try {
    const o = await gql(conn, `{ orders(first: 5, sortKey: CREATED_AT, reverse: true) { nodes { id email } } }`)
    const nodes = o?.orders?.nodes || []
    out.orders = nodes.length
    if (nodes.length) out.email = nodes.some((n: any) => n?.email) ? 'ok' : 'missing'
  } catch (e) {
    out.detail = (e as Error).message.slice(0, 300)
    out.email = /protected customer data|not approved|customer object/i.test(out.detail) ? 'missing' : 'unknown'
  }
  return out
}

export const shopifyProvider: ShopProvider = {
  kind: 'shopify',
  label: 'Shopify',

  async info(conn) {
    const d = await gql(conn, `{ ${SHOP} currentAppInstallation { accessScopes { handle } } products(first: 1) { nodes { id } } }`)
    return { ...shopOf(d, conn), password: await passwordProtected(conn.config?.shop), ...(await planOf(conn)), scopes: (d?.currentAppInstallation?.accessScopes || []).map((s: any) => String(s.handle)) }
  },

  async search(conn, q): Promise<Found> {
    const { query, relevance, terms } = searchQuery(q)
    const n = Math.min(Math.max(Number(q.limit) || 20, 1), 30)
    const read = async (qq: string, rel: boolean, count: number) => {
      const d = await gql(conn, `query($q: String!, $n: Int!) { ${SHOP} products(first: $n, query: $q, sortKey: ${rel ? 'RELEVANCE' : 'UPDATED_AT'}${rel ? '' : ', reverse: true'}) { nodes { ${PRODUCT} } } }`, { q: qq, n: count })
      const shop = shopOf(d, conn)
      return { shop, products: (d?.products?.nodes || []).map((p: any) => toProduct(p, shop)).filter((p: Product) => p.on_sale) as Product[] }
    }
    // the most recent active products, published or not (the rule is applied here): the catalogue of a small shop
    const recent = () => read('status:active', false, 50)

    let shop: ShopInfo | null = null
    let found: Product[] = []
    try { const r = await read(query, relevance, n); shop = r.shop; found = r.products } catch (e) { if (!soft(e)) throw e }
    if (!relevance) {
      if (found.length) return { shop: shop!, products: found, matched: 'all' }
      const r = await recent() // a shop that does not know the published_status filter
      return { shop: r.shop, products: r.products.filter((p) => inPrice(p, q)).slice(0, n), matched: 'all' }
    }
    if (found.length >= 3) return { shop: shop!, products: found, matched: 'shop' }
    // too little from Shopify's own search: the same words matched here, on the shop's recent products
    const r = await recent()
    const local = r.products.filter((p) => inPrice(p, q) && matches(p, terms) && !found.some((f) => f.id === p.id)).sort((a, b) => score(b, terms) - score(a, terms))
    const all = [...found, ...local].slice(0, n)
    if (all.length) return { shop: shop || r.shop, products: all, matched: found.length ? 'shop' : 'local' }
    return { shop: shop || r.shop, products: [], alternatives: r.products.filter((p) => inPrice(p, q)).slice(0, 6), matched: 'none' }
  },

  async byIds(conn, ids) {
    const list = [...new Set(ids.filter((id) => /^gid:\/\/shopify\/Product\/\d+$/.test(id)))].slice(0, 12)
    if (!list.length) return { shop: shopOf(null, conn), products: [] }
    const d = await gql(conn, `query($ids: [ID!]!) { ${SHOP} nodes(ids: $ids) { ... on Product { ${PRODUCT_FULL} } } }`, { ids: list })
    const shop = shopOf(d, conn)
    return { shop, products: (d?.nodes || []).filter((p: any) => p?.id && p.status === 'ACTIVE').map((p: any) => toProduct(p, shop)) }
  },

  async findOrder(conn, number, email) {
    const raw = String(number || '').trim().replace(/\s+/g, '').slice(0, 40)
    const mail = String(email || '').trim().toLowerCase()
    if (!raw || !mail) return null
    const bare = raw.replace(/^#/, '')
    const names = [...new Set([raw, `#${bare}`, bare])]
    const q = names.map((n) => `name:${JSON.stringify(n)}`).join(' OR ')
    const d = await gql(conn, `query($q: String!) { orders(first: 5, query: $q, sortKey: CREATED_AT, reverse: true) { nodes { id name email } } }`, { q })
    const same = (a: string) => String(a || '').trim().replace(/^#/, '').toLowerCase() === bare.toLowerCase()
    const hit = (d?.orders?.nodes || []).find((o: any) => same(o.name) && String(o.email || '').trim().toLowerCase() === mail)
    return hit ? String(hit.id) : null
  },

  async readOrder(conn, ref) {
    if (!/^gid:\/\/shopify\/Order\/\d+$/.test(ref)) return null
    const d = await gql(conn, `query($id: ID!) { order(id: $id) {
      name createdAt cancelledAt displayFinancialStatus displayFulfillmentStatus
      totalPriceSet { presentmentMoney { amount currencyCode } }
      lineItems(first: 20) { nodes { title variantTitle quantity image { url(transform: { maxWidth: 160, maxHeight: 160 }) } } }
      fulfillments(first: 5) { status displayStatus estimatedDeliveryAt createdAt trackingInfo(first: 3) { company url } }
    } }`, { id: ref })
    const o = d?.order
    if (!o) return null
    const fs = [...(o.fulfillments || [])].filter((f: any) => f && f.status !== 'CANCELLED' && f.status !== 'ERROR').sort((a: any, b: any) => String(b.createdAt).localeCompare(String(a.createdAt)))
    const f = fs[0]
    const t = (f?.trackingInfo || []).find((x: any) => x?.url || x?.company) || null
    return {
      name: String(o.name || ''), created_at: String(o.createdAt || ''), cancelled: !!o.cancelledAt,
      financial: String(o.displayFinancialStatus || ''), fulfillment: String(o.displayFulfillmentStatus || ''),
      shipment: f ? { status: String(f.displayStatus || f.status || ''), carrier: String(t?.company || ''), url: t?.url && /^https:\/\//.test(t.url) ? String(t.url) : null, eta: f.estimatedDeliveryAt ? String(f.estimatedDeliveryAt) : null } : null,
      total: money(o.totalPriceSet?.presentmentMoney),
      lines: (o.lineItems?.nodes || []).map((l: any) => ({ title: String(l.title || ''), variant: /^default title$/i.test(String(l.variantTitle || '')) ? '' : String(l.variantTitle || ''), qty: Number(l.quantity) || 1, image: l.image?.url && /^https:\/\//.test(l.image.url) ? String(l.image.url) : null })),
    }
  },

  /**
   * Cart permalink (shopify.dev, "Create cart permalinks"): https://<shop>.myshopify.com/cart/<variant id>:<quantity>,…
   * opens Shopify's checkout with those variants. Numeric variant ids (the number at the end of the gid). No API
   * permission needed. It cannot pass a storefront password: on a protected shop the visitor sees the password page.
   */
  cartUrl(conn, lines) {
    const shop = normalizeShop(conn.config?.shop)
    const parts = lines.map((l) => ({ id: String(l.variant_id).match(/(\d+)$/)?.[1], qty: Math.min(Math.max(Math.round(Number(l.qty) || 0), 1), 99) })).filter((l) => l.id)
    if (!shop || !parts.length) throw new ShopError('unavailable', 'Carrello vuoto o negozio non collegato')
    return `https://${shop}/cart/${parts.map((l) => `${l.id}:${l.qty}`).join(',')}?attributes[Canale]=${encodeURIComponent('Assistente in chat')}`
  },
}
