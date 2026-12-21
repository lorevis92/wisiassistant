/**
 * Wall-clock time in a time zone ↔ instants, without libraries (Intl only). Every booking is reasoned in the business's
 * zone ("sabato alle 10:00" in Europe/Rome) and stored as an instant (timestamptz); daylight-saving changes are handled
 * per slot: a local time that does not exist (the hour skipped in spring) is never offered.
 */
export const DEFAULT_TZ = 'Europe/Rome'

export function validZone(tz?: string | null) {
  const z = String(tz || '').trim()
  if (!z) return DEFAULT_TZ
  try { new Intl.DateTimeFormat('en-US', { timeZone: z }); return z } catch { return DEFAULT_TZ }
}

const fmtCache = new Map<string, Intl.DateTimeFormat>()
function partsFmt(tz: string) {
  let f = fmtCache.get(tz)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short' })
    fmtCache.set(tz, f)
  }
  return f
}
const DOW: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }
const pad = (n: number) => String(n).padStart(2, '0')

/** The instant `t` (ms) as wall-clock parts in `tz`: ymd "2026-12-23", hm "10:30", dow 0 = Sunday. */
export function localParts(t: number, tz: string) {
  const o: Record<string, string> = {}
  for (const p of partsFmt(tz).formatToParts(new Date(t))) o[p.type] = p.value
  const hour = o.hour === '24' ? '00' : o.hour
  return { ymd: `${o.year}-${o.month}-${o.day}`, hm: `${hour}:${o.minute}`, dow: DOW[o.weekday] ?? 0, sec: Number(o.second) || 0 }
}

/** Offset of `tz` from UTC at the instant `t`, in ms. */
function offsetAt(t: number, tz: string) {
  const p = localParts(t, tz)
  const [y, m, d] = p.ymd.split('-').map(Number)
  const [H, M] = p.hm.split(':').map(Number)
  return Date.UTC(y, m - 1, d, H, M, p.sec) - Math.floor(t / 1000) * 1000
}

/** "2026-12-23" + "10:30" in `tz` → instant (ms), or null when that local time does not exist (DST gap). */
export function zonedToUtc(ymd: string, hm: string, tz: string): number | null {
  const [y, m, d] = ymd.split('-').map(Number)
  const [H, M] = hm.split(':').map(Number)
  if (![y, m, d, H, M].every(Number.isFinite)) return null
  const wall = Date.UTC(y, m - 1, d, H, M)
  let t = wall - offsetAt(wall, tz)
  t = wall - offsetAt(t, tz)
  const back = localParts(t, tz)
  return back.ymd === ymd && back.hm === `${pad(H)}:${pad(M)}` ? t : null
}

/** Day of the week of a calendar date (0 = Sunday), independent of zones. */
export const dowOf = (ymd: string) => { const [y, m, d] = ymd.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).getUTCDay() }
/** Calendar date + n days. */
export const addDays = (ymd: string, n: number) => {
  const [y, m, d] = ymd.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
}
/** "09:30" → 570 */
export const toMin = (hm: string) => { const [h, m] = String(hm).split(':').map(Number); return h * 60 + m }
export const fromMin = (n: number) => `${pad(Math.floor(n / 60))}:${pad(n % 60)}`
export const isYmd = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`))
export const isHm = (v: unknown) => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v)
/** "9:30", "9.30", "09:30:00" → "09:30" (null if not a time). */
export function normHm(v: unknown) {
  const m = String(v ?? '').trim().match(/^(\d{1,2})[:.h](\d{2})/)
  if (!m) return null
  const s = `${m[1].padStart(2, '0')}:${m[2]}`
  return isHm(s) ? s : null
}

const LOCALE: Record<string, string> = { it: 'it-IT', en: 'en-GB', de: 'de-DE', fr: 'fr-FR', es: 'es-ES' }
export const localeOf = (lang?: string) => LOCALE[String(lang || 'it').slice(0, 2)] || 'it-IT'

/** "martedì 23 dicembre" (with the year when it is not the current one) */
export function dayLabel(ymd: string, lang?: string, withYear = false) {
  const [y, m, d] = ymd.split('-').map(Number)
  return new Intl.DateTimeFormat(localeOf(lang), { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', ...(withYear ? { year: 'numeric' } : {}) }).format(new Date(Date.UTC(y, m - 1, d, 12)))
}
/** "mar 23 dic" */
export function shortDayLabel(ymd: string, lang?: string) {
  const [y, m, d] = ymd.split('-').map(Number)
  return new Intl.DateTimeFormat(localeOf(lang), { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(Date.UTC(y, m - 1, d, 12))).replace(/\./g, '')
}
