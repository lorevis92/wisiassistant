// deno-lint-ignore-file no-explicit-any
/**
 * NEGOZI ONLINE: the shape every shop platform shares, so the assistant's part (commerce/action.ts: tools, prompt,
 * product cards, registry, limits) is written once. A platform is a ShopProvider; today Shopify (commerce/shopify.ts).
 *
 * Adding one later:
 *  - WooCommerce: a provider with the same three reading methods (REST API /wp-json/wc/v3/products with a read-only
 *    key), registered in actions/index.ts as commerceAction(wooProvider) under kind 'woocommerce'.
 *  - Stato degli ordini: `orderStatus` below (optional). When a provider has it and the owner ticks it
 *    (capabilities.orders), action.ts adds the tool. It must check that the order belongs to whoever writes (order
 *    number AND email), and needs the platform's order-reading permission, asked for only then.
 *  - Acquisti in chat: `createCheckout` (optional): a cart / checkout link the visitor opens to pay on the shop itself.
 *    It goes through the confirmation layer (pending run, Conferma / Annulla) like every operation that changes
 *    something. Capability `checkout`.
 * Until then the capabilities exist only as "In arrivo" in the app and the tools are not offered.
 */

export type Money = { amount: number; currency: string }

export type ProductVariant = {
  id: string
  title: string
  price: Money | null
  compare_at: Money | null
  available: boolean
  options: { name: string; value: string }[]
}

/** A product as read from the shop at that moment. Never stored as the truth: prices are read again when shown. */
export type Product = {
  id: string
  title: string
  url: string                   // public product page (Shopify's, or built from the shop's domain and the handle)
  on_sale: boolean              // active and published on the Online Store sales channel (not: "has a URL")
  image: string | null
  image_alt: string | null
  description: string
  type: string
  vendor: string
  tags: string[]
  price_min: Money | null
  price_max: Money | null
  compare_at: Money | null
  available: boolean            // at least one variant can be bought
  variants: ProductVariant[]
}

export type ShopInfo = { name: string; url: string; currency: string; password?: boolean }

export type Search = { keywords?: string; max_price?: number | null; min_price?: number | null; limit?: number }
/**
 * A search's answer. products: what matches (already only products on sale); alternatives: when nothing matches the
 * words, a few other products of the shop on sale, so the assistant can say so and propose something real.
 */
export type Found = { shop: ShopInfo; products: Product[]; alternatives?: Product[]; matched: 'shop' | 'local' | 'none' | 'all' }

/** Errors with a code the app and the assistant understand; `detail` is for the owner only. */
export class ShopError extends Error {
  constructor(public code: 'bad_shop' | 'auth' | 'scope' | 'not_permitted' | 'not_found' | 'unavailable' | 'timeout' | 'rate' | 'secrets_off', message: string) { super(message) }
}

export type ShopConn = { actionId: string; config: any; secret: () => Promise<string | null> }

export interface ShopProvider {
  kind: string                  // wa_actions.kind
  label: string                 // "Shopify"
  /** the shop and the access it really has: name, address, currency, granted permissions */
  info(conn: ShopConn): Promise<ShopInfo & { scopes: string[] }>
  search(conn: ShopConn, q: Search): Promise<Found>
  byIds(conn: ShopConn, ids: string[]): Promise<{ shop: ShopInfo; products: Product[] }>
  // later (see above): orderStatus?(conn, { order, email }) and createCheckout?(conn, lines)
}

/** What the owner chose in step 2 ("Cosa può fare l'assistente"). */
export type Capabilities = { search: boolean; out_of_stock: boolean; max_cards: number; orders: false; checkout: false }
export function capabilitiesOf(config: any): Capabilities {
  const c = config?.capabilities || {}
  const n = Number(c.max_cards)
  return { search: c.search !== false, out_of_stock: c.out_of_stock === true, max_cards: n >= 1 && n <= 4 ? Math.round(n) : 3, orders: false, checkout: false }
}

/**
 * THE rule for what the assistant may show, the same for the chat, "Prova una ricerca" and the check in the app:
 * published on the Online Store and, unless the owner wants sold-out products too, with at least one variant to buy.
 */
export const sellable = (p: Product, cap: { out_of_stock: boolean }) => p.on_sale && (cap.out_of_stock || p.available)
