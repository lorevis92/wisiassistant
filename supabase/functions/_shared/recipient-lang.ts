// deno-lint-ignore-file no-explicit-any
import { accountLang, LEGACY_LANG, validLang, type Lang } from './langs.ts'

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

/** The organisation owner's account language (Italian when it cannot be read). */
export async function ownerLang(sb: any, orgId: string | null | undefined): Promise<Lang> {
  if (!orgId) return LEGACY_LANG
  try {
    const { data } = await sb.from('wa_org_members').select('email').eq('org_id', orgId).eq('role', 'owner').maybeSingle()
    if (!data?.email) return LEGACY_LANG
    return (await accountLangs(sb, [data.email])).get(String(data.email).toLowerCase()) || LEGACY_LANG
  } catch { return LEGACY_LANG }
}

/**
 * The language a client's assistant speaks to people outside the chat (report, client portal): the one the assistant
 * is fixed to (wa_clients.language); when it is "auto", the language of the organisation's owner.
 */
export async function clientLang(sb: any, client: any): Promise<Lang> {
  return validLang(client?.language) ? client.language : await ownerLang(sb, client?.org_id)
}

/**
 * The language of a new report: the one chosen when generating it, otherwise the one of the report settings
 * (report_settings.lang), otherwise the client's (clientLang).
 */
export async function reportLang(sb: any, client: any, chosen?: unknown): Promise<Lang> {
  if (validLang(chosen)) return chosen
  const saved = client?.report_settings?.lang
  return validLang(saved) ? saved : await clientLang(sb, client)
}
