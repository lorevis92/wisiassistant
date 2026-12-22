/**
 * Product name, ecosystem, contact and public base URL: the one place the app reads them from.
 *
 * The domain is never written in the code. It comes from the environment (Vercel → Environment Variables):
 *   VITE_PUBLIC_APP_URL   public address of the app (e.g. https://wisiagent.com). Used in the widget snippet, in every
 *                         shareable link (chat page, portal, guides, invitations) and, at build time, in the page's
 *                         canonical and social-preview tags (vite.config.js). Without it the current origin is used,
 *                         so the app keeps working on whatever domain serves it.
 *   VITE_CONTACT_EMAIL    contact address shown on the site (default ciao@wisiagent.com).
 * The Edge Functions have their own copy of the same settings (supabase/functions/_shared/brand.ts: PUBLIC_APP_URL and
 * REPORT_FROM_EMAIL).
 */
export const BRAND = 'WiSiAgent'
export const ECOSYSTEM = 'WiSiVERSE'
export const ECOSYSTEM_URL = 'https://wisiverse.com'
export const CONTACT_EMAIL = String(import.meta.env.VITE_CONTACT_EMAIL || 'ciao@wisiagent.com').trim()

export const APP_URL = String(import.meta.env.VITE_PUBLIC_APP_URL || (typeof window !== 'undefined' ? window.location.origin : ''))
  .trim().replace(/\/+$/, '')

export const standaloneUrl = (slug) => `${APP_URL}/c/${slug}`
export const widgetSnippet = (slug) => `<script src="${APP_URL}/widget.js" data-client="${slug}" async></script>`

/** Host shown in drawings and examples (e.g. "wisiagent.com/widget.js"): the configured address, or the brand domain. */
export const DISPLAY_HOST = (() => {
  try { return new URL(String(import.meta.env.VITE_PUBLIC_APP_URL || '')).host || 'wisiagent.com' } catch { return 'wisiagent.com' }
})()
