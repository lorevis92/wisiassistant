/**
 * Report periods on the calendar (same code as src/lib/periods.js, keep them in sync).
 * kind: monthly | quarterly | semiannual | annual | custom. Dates are ISO days (YYYY-MM-DD), end included.
 */
export type Kind = 'monthly' | 'quarterly' | 'semiannual' | 'annual' | 'custom'
export const KIND_LABEL: Record<string, string> = { monthly: 'Mensile', quarterly: 'Trimestrale', semiannual: 'Semestrale', annual: 'Annuale', custom: 'Periodo personalizzato' }
const MONTHS = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre']
const SPAN: Record<string, number> = { monthly: 1, quarterly: 3, semiannual: 6, annual: 12 }

const iso = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10)
const parts = (s: string) => { const [y, m, d] = s.split('-').map(Number); return { y, m: m - 1, d } }
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** The period of `kind` that contains the day `ref`. */
export function periodOf(kind: Kind, ref: string) {
  const { y, m } = parts(ref)
  const span = SPAN[kind] || 1
  const m0 = Math.floor(m / span) * span
  return { start: iso(y, m0, 1), end: iso(y, m0 + span, 0) }
}

/** "Luglio 2026", "Trimestre luglio–settembre 2026", "Semestre gennaio–giugno 2026", "Anno 2026", "3 – 20 marzo 2026" */
export function periodLabel(kind: string | null | undefined, start: string, end: string) {
  const a = parts(start), b = parts(end)
  const whole = a.d === 1 && parts(iso(b.y, b.m + 1, 0)).d === b.d
  if (whole && a.y === b.y) {
    const months = b.m - a.m + 1
    if (months === 1) return cap(`${MONTHS[a.m]} ${a.y}`)
    if (months === 12) return `Anno ${a.y}`
    const range = `${MONTHS[a.m]}–${MONTHS[b.m]} ${a.y}`
    if (months === 3 && a.m % 3 === 0) return `Trimestre ${range}`
    if (months === 6 && a.m % 6 === 0) return `Semestre ${range}`
    return cap(range)
  }
  const day = (p: { y: number; m: number; d: number }, withYear: boolean) => `${p.d} ${MONTHS[p.m]}${withYear ? ` ${p.y}` : ''}`
  if (kind === 'custom' || !whole) return a.y === b.y ? `${day(a, false)} – ${day(b, true)}` : `${day(a, true)} – ${day(b, true)}`
  return `${cap(MONTHS[a.m])} ${a.y} – ${MONTHS[b.m]} ${b.y}`
}

/** The period just before: same kind on the calendar, or the same number of days for a custom period. */
export function previousPeriod(kind: string | null | undefined, start: string, end: string) {
  const a = parts(start)
  if (kind && SPAN[kind]) return periodOf(kind as Kind, iso(a.y, a.m, 0))
  const days = Math.round((Date.UTC(parts(end).y, parts(end).m, parts(end).d) - Date.UTC(a.y, a.m, a.d)) / 86400000) + 1
  return { start: iso(a.y, a.m, a.d - days), end: iso(a.y, a.m, a.d - 1) }
}

/** Periods to pick with one click: the current one (in progress) and the last `n` complete ones, newest first. */
export function periodOptions(kind: Kind, today: string, n = 6) {
  if (!SPAN[kind]) return []
  const out: { start: string; end: string; label: string; current: boolean }[] = []
  let cur = periodOf(kind, today)
  for (let i = 0; i <= n; i++) {
    out.push({ ...cur, label: periodLabel(kind, cur.start, cur.end), current: i === 0 })
    cur = previousPeriod(kind, cur.start, cur.end)
  }
  return out
}

/** Scheduled generation (report_frequency): the period that ended yesterday, when today is the first day after it. */
export function duePeriod(frequency: string, today: string) {
  if (!SPAN[frequency]) return null
  const { y, m, d } = parts(today)
  if (d !== 1 || m % SPAN[frequency] !== 0) return null
  return periodOf(frequency as Kind, iso(y, m, 0))
}
