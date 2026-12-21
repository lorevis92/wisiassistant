// deno-lint-ignore-file no-explicit-any
/**
 * Credentials of external services used by actions (API keys of a webhook, a shop, a payment provider…): stored in
 * wa_action_secrets, encrypted with AES-GCM. The key comes from the Supabase secret ACTIONS_SECRET_KEY (any long random
 * string: it is hashed to 256 bits), so the database alone, a backup or a leaked row never reveals them. They are
 * written by the `actions` function and read only by the server while an action runs; the app sees only a hint.
 * The first action (Google Calendar bookings) needs none: the calendar is shared with the platform's service account.
 */
let keyCache: CryptoKey | null = null
async function key() {
  if (keyCache) return keyCache
  const raw = Deno.env.get('ACTIONS_SECRET_KEY') || ''
  if (raw.length < 16) throw new Error('Manca il segreto ACTIONS_SECRET_KEY (almeno 16 caratteri casuali)')
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw))
  keyCache = await crypto.subtle.importKey('raw', digest, 'AES-GCM', false, ['encrypt', 'decrypt'])
  return keyCache
}
export const secretsConfigured = () => (Deno.env.get('ACTIONS_SECRET_KEY') || '').length >= 16

const toB64 = (b: Uint8Array) => { let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s) }

export async function seal(plain: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await key(), new TextEncoder().encode(plain)))
  const out = new Uint8Array(iv.length + ct.length)
  out.set(iv); out.set(ct, iv.length)
  return `v1:${toB64(out)}`
}

export async function unseal(sealed: string) {
  if (!sealed.startsWith('v1:')) throw new Error('Formato del segreto sconosciuto')
  const all = Uint8Array.from(atob(sealed.slice(3)), (c) => c.charCodeAt(0))
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: all.subarray(0, 12) }, await key(), all.subarray(12))
  return new TextDecoder().decode(pt)
}

export async function saveSecret(sb: any, actionId: string, name: string, value: string) {
  const v = String(value || '')
  const { error } = await sb.from('wa_action_secrets').upsert({ action_id: actionId, name, sealed: await seal(v), hint: v.length > 8 ? `…${v.slice(-4)}` : '…', updated_at: new Date().toISOString() })
  if (error) throw new Error(error.message)
}

/** The decrypted secret, or null when not set. Server only. */
export async function readSecret(sb: any, actionId: string, name: string) {
  const { data } = await sb.from('wa_action_secrets').select('sealed').eq('action_id', actionId).eq('name', name).maybeSingle()
  return data?.sealed ? await unseal(data.sealed) : null
}
