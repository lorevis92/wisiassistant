/**
 * The languages of WiSiAgent: one list for the web app (src/lib/lang.js imports this file) and the Edge Functions.
 * To add a language: one line here, then its block in mail-texts.ts (copy the English one and translate it).
 *
 * The user's language is saved with the account (Supabase Auth user_metadata.lang): a new account takes the
 * browser's at sign-up (English when the browser's is not one of these), it changes from the profile, and an account
 * created before the languages has none and stays in Italian (LEGACY_LANG) until it is changed.
 * No Deno or browser API here: the same file runs in both.
 */
export const LANGS = [
  { code: 'it', name: 'Italiano', locale: 'it-IT' },
  { code: 'en', name: 'English', locale: 'en-GB' },
  { code: 'de', name: 'Deutsch', locale: 'de-DE' },
  { code: 'fr', name: 'Français', locale: 'fr-FR' },
  { code: 'es', name: 'Español', locale: 'es-ES' },
] as const
export type Lang = typeof LANGS[number]['code']
export const LANG_CODES: string[] = LANGS.map((l) => l.code)
/** A browser language we do not have. */
export const DEFAULT_LANG: Lang = 'en'
/** An account without a saved language (created before the languages existed). */
export const LEGACY_LANG: Lang = 'it'

export const validLang = (v: unknown): v is Lang => LANG_CODES.includes(String(v || ''))
/** The two-letter code of v when it is one of ours ("de-CH" → "de"), otherwise fallback. */
export const pickLang = (v: unknown, fallback: Lang = DEFAULT_LANG): Lang => {
  const c = String(v || '').trim().slice(0, 2).toLowerCase()
  return validLang(c) ? c : fallback
}
export const localeOf = (lang: unknown) => (LANGS.find((l) => l.code === lang) || LANGS[0]).locale
/** The language saved on an account (user_metadata), Italian for the accounts that never chose one. */
export const accountLang = (meta: any): Lang => pickLang(meta?.lang, LEGACY_LANG)
/** First of our languages in an Accept-Language header or a navigator.languages list, otherwise English. */
export function preferredLang(list: string | readonly string[] | null | undefined): Lang {
  const items = Array.isArray(list) ? list : String(list || '').split(',').map((s) => s.split(';')[0])
  for (const it of items) { const c = String(it || '').trim().slice(0, 2).toLowerCase(); if (validLang(c)) return c }
  return DEFAULT_LANG
}
