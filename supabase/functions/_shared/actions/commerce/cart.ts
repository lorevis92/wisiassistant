// deno-lint-ignore-file no-explicit-any
import type { CartBlock, CartLine } from '../blocks.ts'
import { norm, stem } from './terms.ts'
import { type Money, type Product, type ProductVariant, ShopError, type ShopConn, type ShopProvider } from './types.ts'

/**
 * ACQUISTI IN CHAT: the visitor's cart, the same for every shop platform (only ShopProvider.cartUrl differs).
 *
 * The cart lives on our server (wa_carts, migration 0043): variants, quantities and the last price read from the shop.
 * On the widget and the chat page it is found by cart_key (a random code kept in the visitor's browser: it survives a
 * reload and a later visit, whatever the conversation); on Telegram and WhatsApp by the conversation. The visitor fills
 * it with the buttons (product detail in the chat → chat function, mode 'cart') or in words (tool <kind>_cart).
 *
 * "Vai alla cassa": prices and availability are read again from the shop first; if something changed the visitor is
 * told and the cart is updated, nothing is opened. Otherwise the platform's own link opens its checkout with the cart
 * ready (Shopify: cart permalink). Cards, addresses and payments stay on the shop: they never pass through here.
 * Every cart sent to the checkout is in the registry (wa_action_runs, operation 'checkout').
 */

export const MAX_LINES = 20
export const MAX_QTY = 99
const CART_KEY = /^[A-Za-z0-9_-]{16,64}$/
export const validKey = (k: unknown) => (typeof k === 'string' && CART_KEY.test(k) ? k : null)

export type Line = {
  variant_id: string; product_id: string; qty: number
  title: string; variant: string; price: Money | null; image: string | null; url: string; available: boolean
}
export type Cart = { id: string; client_id: string; action_id: string | null; kind: string; cart_key: string | null; conversation_id: string | null; items: Line[]; checked_out_at: string | null; is_test: boolean }
export type Where = { clientId: string; cartKey?: string | null; convId?: string | null; isTest?: boolean }

// ------------------------------------------------------------------ storage
export async function findCart(sb: any, w: Where): Promise<Cart | null> {
  const key = validKey(w.cartKey)
  if (key) {
    const { data } = await sb.from('wa_carts').select('*').eq('cart_key', key).eq('client_id', w.clientId).maybeSingle()
    if (data) {
      // the same visitor in a new conversation: the cart follows
      if (w.convId && data.conversation_id !== w.convId) { await sb.from('wa_carts').update({ conversation_id: w.convId }).eq('id', data.id); data.conversation_id = w.convId }
      return data
    }
    return null
  }
  if (!w.convId) return null
  const { data } = await sb.from('wa_carts').select('*').eq('client_id', w.clientId).eq('conversation_id', w.convId).order('updated_at', { ascending: false }).limit(1).maybeSingle()
  return data || null
}

async function ensureCart(sb: any, w: Where, row: { id: string; kind: string }): Promise<Cart> {
  const found = await findCart(sb, w)
  if (found) return found
  const { data, error } = await sb.from('wa_carts').insert({
    client_id: w.clientId, action_id: row.id, kind: row.kind, cart_key: validKey(w.cartKey), conversation_id: w.convId || null, items: [], is_test: !!w.isTest,
  }).select('*').single()
  if (error) {
    // two requests at once for the same browser: the other one created it
    const again = await findCart(sb, w)
    if (again) return again
    throw new Error(`carrello: ${error.message}`)
  }
  return data
}

async function saveItems(sb: any, cart: Cart, items: Line[], extra: Record<string, unknown> = {}) {
  cart.items = items
  await sb.from('wa_carts').update({ items, updated_at: new Date().toISOString(), ...extra }).eq('id', cart.id)
}

// ------------------------------------------------------------------ variants
// "nere" = "Nero", "bianche" = "Bianco", "grigie" = "Grigio": the same word in another gender or number
const loose = (w: string) => (w.length >= 4 ? w.replace(/(he|hi)$/, '').replace(/[aeiou]$/, '') : w)
const same = (a: string, b: string) => { const x = norm(a).trim(), y = norm(b).trim(); return x === y || (x.length >= 4 && y.length >= 4 && (stem(x) === stem(y) || loose(x) === loose(y))) }
const realOptions = (p: Product) => {
  const names: string[] = []
  for (const v of p.variants) for (const o of v.options) if (o.name && !/^title$/i.test(o.name) && !names.includes(o.name)) names.push(o.name)
  return p.variants.length <= 1 ? [] : names
}
export const variantLabel = (v: ProductVariant) => v.options.filter((o) => !/^title$/i.test(o.name) && !/^default title$/i.test(o.value)).map((o) => o.value).join(' / ')

/** The options of a product with, for each value, whether a variant with it can be bought. */
export function optionGroups(p: Product) {
  return realOptions(p).map((name) => {
    const values: { v: string; ok: boolean }[] = []
    for (const v of p.variants) {
      const val = v.options.find((o) => o.name === name)?.value
      if (!val) continue
      const cur = values.find((x) => x.v === val)
      if (cur) cur.ok = cur.ok || v.available; else values.push({ v: val, ok: v.available })
    }
    return { name, values }
  })
}

export type Pick = { ok: true; variant: ProductVariant } | { ok: false; reason: 'missing_options'; missing: { name: string; values: string[] }[] } | { ok: false; reason: 'sold_out' | 'no_variant'; variant?: string; available: string[] }

/**
 * The variant the visitor means: by id (buttons) or by option values in words ({Taglia: "M", Colore: "nera"}, or
 * "nera M"). Nothing is ever chosen for the visitor: a missing size or colour comes back as `missing`, to be asked.
 */
export function pickVariant(p: Product, want: { variant_id?: string; options?: Record<string, string>; text?: string }): Pick {
  const buyable = p.variants.filter((v) => v.available).map(variantLabel).filter(Boolean).slice(0, 20)
  if (want.variant_id) {
    const v = p.variants.find((x) => x.id === want.variant_id)
    if (!v) return { ok: false, reason: 'no_variant', available: buyable }
    return v.available ? { ok: true, variant: v } : { ok: false, reason: 'sold_out', variant: variantLabel(v), available: buyable }
  }
  const names = realOptions(p)
  if (!names.length) {
    const v = p.variants[0]
    if (!v) return { ok: false, reason: 'no_variant', available: [] }
    return v.available ? { ok: true, variant: v } : { ok: false, reason: 'sold_out', variant: '', available: [] }
  }
  // each option: a value named for it, or any of its values found in the free text
  const words = norm([want.text || '', ...Object.values(want.options || {})].join(' ')).split(/\s+/).filter(Boolean)
  const chosen: Record<string, string> = {}
  for (const name of names) {
    const given = Object.entries(want.options || {}).find(([k]) => same(k, name))?.[1]
    const values = [...new Set(p.variants.map((v) => v.options.find((o) => o.name === name)?.value).filter(Boolean) as string[])]
    const hit = given ? values.find((x) => same(x, given)) : undefined
    const inText = hit || values.find((x) => { const t = norm(x).trim(); return t && (words.includes(t) || words.some((w) => same(w, t)) || (t.includes(' ') && norm(want.text || '').includes(t))) })
    if (inText) chosen[name] = inText
  }
  const missing = names.filter((n) => !chosen[n]).map((name) => ({ name, values: optionGroups(p).find((g) => g.name === name)!.values.filter((x) => x.ok).map((x) => x.v) }))
  if (missing.length) return { ok: false, reason: 'missing_options', missing }
  const v = p.variants.find((x) => names.every((n) => x.options.find((o) => o.name === n)?.value === chosen[n]))
  if (!v) return { ok: false, reason: 'no_variant', variant: Object.values(chosen).join(' / '), available: buyable }
  return v.available ? { ok: true, variant: v } : { ok: false, reason: 'sold_out', variant: variantLabel(v), available: buyable }
}

const lineOf = (p: Product, v: ProductVariant, qty: number): Line => ({
  variant_id: v.id, product_id: p.id, qty, title: p.title, variant: variantLabel(v), price: v.price,
  image: v.image || p.image, url: p.url, available: v.available,
})

// ------------------------------------------------------------------ operations
export type Ctx = { sb: any; provider: ShopProvider; conn: ShopConn; row: { id: string; kind: string; config: any }; where: Where }

export async function getCart(c: Ctx) { return await findCart(c.sb, c.where) }

/** Adds a variant (or more of it). */
export async function addToCart(c: Ctx, productId: string, want: { variant_id?: string; options?: Record<string, string>; text?: string }, qty = 1) {
  const { products } = await c.provider.byIds(c.conn, [productId])
  const p = products[0]
  if (!p || !p.on_sale) return { ok: false as const, reason: 'not_on_sale' as const }
  const pick = pickVariant(p, want)
  if (!pick.ok) return { ...pick, product: p }
  const cart = await ensureCart(c.sb, c.where, c.row)
  const items = [...(cart.items || [])]
  const n = Math.min(Math.max(Math.round(qty) || 1, 1), MAX_QTY)
  const i = items.findIndex((l) => l.variant_id === pick.variant.id)
  if (i >= 0) items[i] = { ...lineOf(p, pick.variant, Math.min(items[i].qty + n, MAX_QTY)) }
  else {
    if (items.length >= MAX_LINES) return { ok: false as const, reason: 'full' as const }
    items.push(lineOf(p, pick.variant, n))
  }
  await saveItems(c.sb, cart, items)
  return { ok: true as const, cart, added: items.find((l) => l.variant_id === pick.variant.id)!, product: p }
}

/** New quantity of a line (0 = take it away). */
export async function setQty(c: Ctx, variantId: string, qty: number) {
  const cart = await findCart(c.sb, c.where)
  if (!cart) return { ok: false as const, reason: 'empty' as const }
  const n = Math.min(Math.max(Math.round(Number(qty)) || 0, 0), MAX_QTY)
  const had = cart.items.find((l) => l.variant_id === variantId)
  if (!had) return { ok: false as const, reason: 'not_in_cart' as const, cart }
  const items = n ? cart.items.map((l) => (l.variant_id === variantId ? { ...l, qty: n } : l)) : cart.items.filter((l) => l.variant_id !== variantId)
  await saveItems(c.sb, cart, items)
  return { ok: true as const, cart, line: had, qty: n }
}

export async function clearCart(c: Ctx) {
  const cart = await findCart(c.sb, c.where)
  if (cart) await saveItems(c.sb, cart, [])
  return { ok: true as const, cart }
}

/**
 * Reads every line again from the shop: price, availability, still on sale. The cart is updated; `changes` says
 * what changed, in words for the visitor (Italian here; the assistant says it in the visitor's language).
 */
export async function refreshCart(c: Ctx, cart: Cart, fmt: (m: Money | null) => string) {
  const changes: { kind: 'price' | 'sold_out' | 'gone'; title: string; before?: string; now?: string }[] = []
  if (!cart.items.length) return { cart, changes }
  const { products } = await c.provider.byIds(c.conn, cart.items.map((l) => l.product_id))
  const byId = new Map(products.map((p) => [p.id, p]))
  const items: Line[] = []
  for (const l of cart.items) {
    const p = byId.get(l.product_id)
    const v = p?.variants.find((x) => x.id === l.variant_id)
    const name = `${l.title}${l.variant ? ` (${l.variant})` : ''}`
    if (!p || !p.on_sale || !v) { changes.push({ kind: 'gone', title: name }); continue }
    if (!v.available) { if (l.available) changes.push({ kind: 'sold_out', title: name }) } // told once
    else if (l.price && v.price && Math.abs(l.price.amount - v.price.amount) > 0.004) changes.push({ kind: 'price', title: name, before: fmt(l.price), now: fmt(v.price) })
    items.push({ ...lineOf(p, v, l.qty) })
  }
  // sold-out lines stay visible (the visitor sees them) but do not go to the checkout
  await saveItems(c.sb, cart, items)
  return { cart, changes }
}

/**
 * "Vai alla cassa": read again, then the checkout link, or the changes to tell the visitor first (nothing opened).
 * `force`: the visitor has seen the changes and goes on anyway (only what can be bought goes to the checkout).
 */
export async function checkout(c: Ctx, fmt: (m: Money | null) => string, opts: { force?: boolean } = {}) {
  const cart = await findCart(c.sb, c.where)
  if (!cart || !cart.items.length) return { ok: false as const, reason: 'empty' as const }
  const { changes } = await refreshCart(c, cart, fmt)
  const buy = cart.items.filter((l) => l.available)
  if (!buy.length) return { ok: false as const, reason: 'nothing_available' as const, cart, changes }
  if (changes.length && !opts.force) return { ok: false as const, reason: 'changed' as const, cart, changes }
  if (!c.provider.cartUrl) throw new ShopError('unavailable', 'Questa piattaforma non ha ancora la cassa dalla chat')
  const url = c.provider.cartUrl(c.conn, buy.map((l) => ({ variant_id: l.variant_id, qty: l.qty })))
  await c.sb.from('wa_carts').update({ checked_out_at: new Date().toISOString() }).eq('id', cart.id)
  return { ok: true as const, cart, url, lines: buy, changes }
}

/** The total of what can be bought (the price of every line × quantity), in the cart's currency. */
export function totalOf(items: Line[]): Money | null {
  const buy = items.filter((l) => l.available && l.price)
  if (!buy.length) return null
  return { amount: Math.round(buy.reduce((n, l) => n + l.price!.amount * l.qty, 0) * 100) / 100, currency: buy[0].price!.currency }
}
export const countOf = (items: Line[]) => items.reduce((n, l) => n + l.qty, 0)

const CART_TX: Record<string, Record<string, string>> = {
  it: { title: 'Il tuo carrello', note: 'Spedizione e tasse si calcolano alla cassa.', go: 'Vai alla cassa', out: 'Esaurito', empty: 'Il carrello è vuoto.' },
  en: { title: 'Your cart', note: 'Shipping and taxes are calculated at checkout.', go: 'Go to checkout', out: 'Sold out', empty: 'Your cart is empty.' },
  de: { title: 'Dein Warenkorb', note: 'Versand und Steuern werden an der Kasse berechnet.', go: 'Zur Kasse', out: 'Ausverkauft', empty: 'Dein Warenkorb ist leer.' },
  fr: { title: 'Ton panier', note: 'Livraison et taxes calculées au paiement.', go: 'Passer à la caisse', out: 'Épuisé', empty: 'Ton panier est vide.' },
  es: { title: 'Tu carrito', note: 'El envío y los impuestos se calculan al pagar.', go: 'Ir a la caja', out: 'Agotado', empty: 'Tu carrito está vacío.' },
}
export const cartTx = (lang: string) => CART_TX[lang] || CART_TX.it

/** The cart as a block (widget: a card with "Vai alla cassa"; Telegram / WhatsApp: text with the link). */
export function cartBlock(items: Line[], lang: string, fmt: (m: Money | null) => string, checkoutUrl?: string | null): CartBlock {
  const tx = cartTx(lang)
  const lines: CartLine[] = items.map((l) => ({
    id: l.variant_id, title: l.title, variant: l.variant, qty: l.qty, image: l.image, available: l.available,
    price: fmt(l.price), total: l.price ? fmt({ amount: Math.round(l.price.amount * l.qty * 100) / 100, currency: l.price.currency }) : '',
  }))
  return {
    type: 'cart', title: tx.title, count: countOf(items.filter((l) => l.available)), items: lines, total: fmt(totalOf(items)), note: tx.note,
    button: tx.go, empty: tx.empty, out: tx.out, ...(checkoutUrl ? { checkout_url: checkoutUrl } : {}),
  }
}

/** Registry row for a cart sent to the checkout (not in Prova). */
export function logCheckout(sb: any, w: { clientId: string; actionId: string; kind: string; convId: string | null; isTest: boolean }, lines: Line[], total: string, source: 'chat' | 'widget') {
  if (w.isTest) return
  const now = new Date().toISOString()
  sb.from('wa_action_runs').insert({
    client_id: w.clientId, action_id: w.actionId, kind: w.kind, operation: 'checkout', conversation_id: w.convId, status: 'done',
    summary: { title: 'Carrello mandato alla cassa', lines: [...lines.slice(0, 6).map((l) => `${l.qty} × ${l.title}${l.variant ? ` (${l.variant})` : ''}`), total ? `Totale ${total} (spedizione e tasse alla cassa)` : ''].filter(Boolean) },
    input: { lines: lines.map((l) => ({ variant_id: l.variant_id, qty: l.qty })), from: source }, result: { total }, decided_at: now, finished_at: now,
  }).then(({ error }: any) => { if (error) console.error('checkout log', error.message) })
}
