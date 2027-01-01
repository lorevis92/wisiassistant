/**
 * Name, ecosystem, public address and email sender of the platform: the one place the Edge Functions read them from.
 * The domain and the sender are never written in the code: they come from the function secrets
 * (supabase secrets set ...), so changing domain is a matter of variables. Without them, the brand's own values:
 *   PUBLIC_APP_URL     public address of the app (default https://wisiagent.com): links and logo in emails
 *   REPORT_FROM_EMAIL  sender of every email sent through Resend (default "WiSiAgent <noreply@wisiagent.com>")
 * The web app has its own copy of the same settings (src/lib/brand.js: VITE_PUBLIC_APP_URL).
 */
export const BRAND = 'WiSiAgent'
export const ECOSYSTEM = 'WiSiVERSE'
export const ECOSYSTEM_URL = 'https://wisiverse.com'

export const DEFAULT_APP_URL = 'https://wisiagent.com'
export const CONTACT_EMAIL = 'mail@wisiagent.com'
export const DEFAULT_FROM = `${BRAND} <noreply@wisiagent.com>`

/** Public address of the app without the trailing slash (PUBLIC_APP_URL, otherwise https://wisiagent.com). */
export const appUrl = () => (String(Deno.env.get('PUBLIC_APP_URL') || '').trim() || DEFAULT_APP_URL).replace(/\/+$/, '')

/** Sender of the emails: REPORT_FROM_EMAIL, otherwise "WiSiAgent <noreply@wisiagent.com>" (domain verified on Resend). */
export const fromEmail = () => String(Deno.env.get('REPORT_FROM_EMAIL') || '').trim() || DEFAULT_FROM

/** The logo for emails (public/brand/wisiagent-email.png on the app). */
export const emailLogoUrl = () => `${appUrl()}/brand/wisiagent-email.png`

/**
 * The bare address of the platform sender (REPORT_FROM_EMAIL without its name), for emails sent on behalf of a
 * business: "Salone Marta" <that address>. The name shown is the business's; the address stays the platform's.
 */
export const fromAddress = () => {
  const raw = fromEmail()
  const m = raw.match(/<([^>]+)>/)
  return (m ? m[1] : raw).trim()
}
