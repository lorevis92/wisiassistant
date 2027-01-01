/**
 * The user's language: one setting for the emails today and, soon, for the whole site and app (the site is not
 * translated yet). The list and the rules are shared with the Edge Functions (supabase/functions/_shared/langs.ts).
 *
 *  - saved with the account: Supabase Auth user_metadata.lang (profileOf().lang in lib/auth.jsx);
 *  - a new account takes the browser's language at sign-up (English when it is not one of ours: langMetadata());
 *  - it changes from Impostazioni → Profilo;
 *  - an account created before the languages has none and stays in Italian until it is changed.
 */
import { LANGS, DEFAULT_LANG, LEGACY_LANG, accountLang, pickLang, preferredLang, validLang } from '../../supabase/functions/_shared/langs.ts'

export { LANGS, DEFAULT_LANG, LEGACY_LANG, accountLang, pickLang, validLang }

/** The browser's language among ours, English otherwise. */
export const browserLang = () => {
  if (typeof navigator === 'undefined') return DEFAULT_LANG
  return preferredLang(navigator.languages?.length ? navigator.languages : [navigator.language || ''])
}
/** Metadata for a new account: its language (the browser's). */
export const langMetadata = () => ({ lang: browserLang() })
/** The name of a language in that language ("Deutsch"). */
export const langName = (code) => (LANGS.find((l) => l.code === code) || LANGS[0]).name
