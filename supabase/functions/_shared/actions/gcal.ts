// deno-lint-ignore-file no-explicit-any
/**
 * Google Calendar through a SERVICE ACCOUNT, without OAuth: the owner shares their calendar with the service account's
 * address ("Apportare modifiche agli eventi") and pastes the calendar id in Impostazioni › Azioni.
 * One service account for the whole platform, in the Supabase secret GOOGLE_SERVICE_ACCOUNT_JSON (the JSON key as
 * downloaded from Google Cloud, or the same in base64). Access tokens are cached per isolate until shortly before expiry.
 *
 * Errors are GcalError with a `code` the actions turn into kind words for the visitor and a clear note for the owner:
 *  not_configured (no key), no_access (calendar not shared / wrong id), read_only (shared without write rights),
 *  unavailable (Google down, timeout, anything else).
 */
export class GcalError extends Error {
  code: 'not_configured' | 'no_access' | 'read_only' | 'unavailable'
  constructor(code: GcalError['code'], message: string) { super(message); this.code = code }
}

type Sa = { client_email: string; private_key: string }
let saCache: Sa | null | undefined
export function serviceAccount(): Sa | null {
  if (saCache !== undefined) return saCache
  const raw = (Deno.env.get('GOOGLE_SERVICE_ACCOUNT_JSON') || '').trim()
  saCache = null
  if (raw) {
    try {
      const j = JSON.parse(raw.startsWith('{') ? raw : new TextDecoder().decode(Uint8Array.from(atob(raw), (c) => c.charCodeAt(0))))
      if (j.client_email && j.private_key) saCache = { client_email: j.client_email, private_key: j.private_key }
    } catch (e) { console.error('GOOGLE_SERVICE_ACCOUNT_JSON non leggibile:', (e as Error).message) }
  }
  return saCache
}

const b64url = (b: Uint8Array | string) => {
  const bytes = typeof b === 'string' ? new TextEncoder().encode(b) : b
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

let token: { value: string; exp: number } | null = null
async function accessToken() {
  if (token && Date.now() < token.exp - 60_000) return token.value
  const sa = serviceAccount()
  if (!sa) throw new GcalError('not_configured', 'Manca la chiave dell’account di servizio Google (segreto GOOGLE_SERVICE_ACCOUNT_JSON)')
  const pem = sa.private_key.replace(/\\n/g, '\n').replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0))
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'])
  const now = Math.floor(Date.now() / 1000)
  const unsigned = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(JSON.stringify({
    iss: sa.client_email, scope: 'https://www.googleapis.com/auth/calendar', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600,
  }))}`
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned)))
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${b64url(sig)}` }),
    signal: AbortSignal.timeout(10_000),
  }).catch((e) => { throw new GcalError('unavailable', `Google token: ${e.message}`) })
  const j = await r.json().catch(() => ({}))
  if (!r.ok || !j.access_token) throw new GcalError(r.status === 400 || r.status === 401 ? 'not_configured' : 'unavailable', `Google token: ${j.error_description || j.error || r.status}`)
  token = { value: j.access_token, exp: Date.now() + (Number(j.expires_in) || 3600) * 1000 }
  return token.value
}

const API = 'https://www.googleapis.com/calendar/v3'
async function call(method: string, path: string, body?: unknown, query?: Record<string, string>) {
  const url = `${API}${path}${query ? `?${new URLSearchParams(query)}` : ''}`
  const r = await fetch(url, {
    method, headers: { Authorization: `Bearer ${await accessToken()}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(12_000),
  }).catch((e) => { throw new GcalError('unavailable', `Google Calendar: ${e.message}`) })
  if (r.status === 204) return null
  const j = await r.json().catch(() => ({}))
  if (!r.ok) {
    const msg = `Google Calendar ${r.status}: ${j.error?.message || r.statusText}`
    if (r.status === 404) throw new GcalError('no_access', msg)
    if (r.status === 403 && /writer|permission|forbidden|access/i.test(msg) && method !== 'GET') throw new GcalError('read_only', msg)
    if (r.status === 403 || r.status === 401) throw new GcalError('no_access', msg)
    throw new GcalError('unavailable', msg)
  }
  return j
}
const cal = (id: string) => `/calendars/${encodeURIComponent(id)}`

export type Busy = { start: number; end: number; id?: string }

/**
 * Busy times between two instants: every event that blocks time (not cancelled, not marked "Disponibile"), all-day
 * events included when they block. Events list (not freeBusy) so a booking being moved can leave out its own event.
 */
export async function busyBetween(calendarId: string, from: number, to: number): Promise<Busy[]> {
  const out: Busy[] = []
  let pageToken = ''
  for (let page = 0; page < 5; page++) {
    const j = await call('GET', `${cal(calendarId)}/events`, undefined, {
      timeMin: new Date(from).toISOString(), timeMax: new Date(to).toISOString(), singleEvents: 'true', orderBy: 'startTime', maxResults: '250',
      fields: 'items(id,status,transparency,start,end),nextPageToken', ...(pageToken ? { pageToken } : {}),
    })
    for (const e of j?.items || []) {
      if (e.status === 'cancelled' || e.transparency === 'transparent') continue
      const s = e.start?.dateTime ? Date.parse(e.start.dateTime) : e.start?.date ? Date.parse(`${e.start.date}T00:00:00Z`) : NaN
      const en = e.end?.dateTime ? Date.parse(e.end.dateTime) : e.end?.date ? Date.parse(`${e.end.date}T00:00:00Z`) : NaN
      // all-day events: the date is the business's day; widened by 14 h either side so every zone's day is covered
      if (Number.isFinite(s) && Number.isFinite(en)) out.push(e.start?.date ? { start: s - 14 * 3600e3, end: en + 14 * 3600e3, id: e.id } : { start: s, end: en, id: e.id })
    }
    pageToken = j?.nextPageToken || ''
    if (!pageToken) break
  }
  return out
}

export type EventInput = { summary: string; description: string; start: number; end: number; timezone: string; bookingId: string }
const eventBody = (e: EventInput) => ({
  summary: e.summary, description: e.description,
  start: { dateTime: new Date(e.start).toISOString(), timeZone: e.timezone },
  end: { dateTime: new Date(e.end).toISOString(), timeZone: e.timezone },
  extendedProperties: { private: { sardesk_booking: e.bookingId } }, // key kept: events already in calendars carry it
  reminders: { useDefault: true },
})
export async function createEvent(calendarId: string, e: EventInput) {
  const j = await call('POST', `${cal(calendarId)}/events`, eventBody(e), { sendUpdates: 'none' })
  return String(j?.id || '')
}
export async function updateEvent(calendarId: string, eventId: string, e: EventInput) {
  await call('PATCH', `${cal(calendarId)}/events/${encodeURIComponent(eventId)}`, eventBody(e), { sendUpdates: 'none' })
}
export async function deleteEvent(calendarId: string, eventId: string) {
  try { await call('DELETE', `${cal(calendarId)}/events/${encodeURIComponent(eventId)}`, undefined, { sendUpdates: 'none' }) }
  catch (e) { if (!(e instanceof GcalError && /Calendar (404|410):/.test(e.message))) throw e } // already gone
}

/**
 * Connection check for the owner (Impostazioni › Azioni › Verifica): reads the calendar, then writes and deletes a
 * one-minute test event a year from now, so a calendar shared "read only" is caught before a visitor finds out.
 */
export async function checkCalendar(calendarId: string) {
  const meta = await call('GET', cal(calendarId))
  const at = Date.now() + 365 * 86400e3
  const id = await createEvent(calendarId, { summary: 'WiSiAgent: verifica collegamento', description: 'Evento di prova, viene cancellato subito.', start: at, end: at + 60_000, timezone: 'UTC', bookingId: 'check' })
  if (id) await deleteEvent(calendarId, id)
  return { name: String(meta?.summary || ''), timezone: String(meta?.timeZone || '') }
}
