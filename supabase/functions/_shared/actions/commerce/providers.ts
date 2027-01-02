import { shopifyProvider } from './shopify.ts'
import type { ShopProvider } from './types.ts'

/** The shop platforms, by wa_actions.kind. WooCommerce later: its provider here, nothing else to change for the cart. */
export const SHOP_PROVIDERS: Record<string, ShopProvider> = { shopify: shopifyProvider }
export const SHOP_KINDS = Object.keys(SHOP_PROVIDERS)
