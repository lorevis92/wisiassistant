/**
 * Name, ecosystem, public address and email sender of the platform: the one place the Edge Functions read them from.
 * The domain and the sender are never written in the code: they come from the function secrets
 * (supabase secrets set ...), so changing domain is a matter of variables:
 *   PUBLIC_APP_URL     public address of the app, e.g. https://wisiagent.com (links in emails, logo in emails)
 *   REPORT_FROM_EMAIL  sender of every email sent through Resend, e.g. "WiSiAgent <ciao@wisiagent.com>"
 * The web app has its own copy of the same settings (src/lib/brand.js: VITE_PUBLIC_APP_URL).
 */
export const BRAND = 'WiSiAgent'
export const ECOSYSTEM = 'WiSiVERSE'
export const ECOSYSTEM_URL = 'https://wisiverse.com'

/** Public address of the app without the trailing slash, or '' when not configured. */
export const appUrl = () => String(Deno.env.get('PUBLIC_APP_URL') || '').trim().replace(/\/+$/, '')

/** Sender of the emails; without REPORT_FROM_EMAIL, Resend's test sender (delivers only to the Resend account). */
export const fromEmail = () => String(Deno.env.get('REPORT_FROM_EMAIL') || '').trim() || `${BRAND} <onboarding@resend.dev>`

/** The logo for emails (public/brand/wisiagent-email.png on the app), or '' when the address is not configured. */
export const emailLogoUrl = () => (appUrl() ? `${appUrl()}/brand/wisiagent-email.png` : '')

/**
 * The bare address of the platform sender (REPORT_FROM_EMAIL without its name), for emails sent on behalf of a
 * business: "Salone Marta" <that address>. The name shown is the business's; the address stays the platform's.
 */
export const fromAddress = () => {
  const raw = fromEmail()
  const m = raw.match(/<([^>]+)>/)
  return (m ? m[1] : raw).trim()
}
