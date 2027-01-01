// deno-lint-ignore-file no-explicit-any
import { accountLang, type Lang } from './langs.ts'

/**
 * The language of the people who receive an email: the one saved with their account (user_metadata.lang, read by
 * wa_user_langs, migration 0041), Italian for accounts that never chose one. Addresses without an account are not in
 * the map: the caller decides (the assistant's language, the one chosen in an invitation…).
 */
export async function accountLangs(sb: any, emails: string[]): Promise<Map<string, Lang>> {
  const list = [...new Set(emails.map((e) => String(e || '').trim().toLowerCase()).filter(Boolean))]
  const out = new Map<string, Lang>()
  if (!list.length) return out
  const { data, error } = await sb.rpc('wa_user_langs', { p_emails: list })
  if (error) { console.warn('wa_user_langs', error.message); return out } // before migration 0041: callers fall back
  for (const r of data || []) out.set(String(r.email || '').toLowerCase(), accountLang({ lang: r.lang }))
  return out
}

/** Splits recipients by language: [[lang, [emails]], …]. Addresses without an account get `fallback`. */
export async function byLanguage(sb: any, emails: string[], fallback: Lang): Promise<[Lang, string[]][]> {
  const langs = await accountLangs(sb, emails)
  const groups = new Map<Lang, string[]>()
  for (const e of emails) {
    const l = langs.get(String(e).trim().toLowerCase()) || fallback
    groups.set(l, [...(groups.get(l) || []), e])
  }
  return [...groups.entries()]
}
