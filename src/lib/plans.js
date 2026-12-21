/**
 * Sardesk plans: the one place their numbers live (landing page and comparison, waiting list, account settings, admin).
 * One scale for whoever uses Sardesk for their own business and whoever resells it to clients.
 * Informative only for now: the database enforces no plan limit (migration 0013), conversations and reports are not
 * counted against a quota and there are no payments yet.
 *
 *  - conversations: per month, for the whole account (on Free too: 100 in total, not per assistant)
 *  - pages: per assistant
 *  - reports: PDF reports per month (null = unlimited)
 *  - members: people on the team (null = unlimited)
 *  - portal: false (none) | 'brand' (the client's or the agency's logo and colours) | 'domain' (also on your own domain)
 *  - reportAuto: the monthly report goes to the client by itself; reportFromYou: report emails sent from your address
 *  - bookings: Google Calendar bookings, from Starter up
 *  - brand: never a "Powered by" on the assistant, on any plan, Free included
 *
 * The ids of the paid plans keep their earlier form ('agency-…'): the waiting list (migration 0035) stores them.
 * 'business' is no longer offered; requests that chose it still show its name in the admin list.
 */
export const PLANS = [
  { id: 'free', name: 'Free', price: 0, kind: 'business', assistants: 3, conversations: 100, pages: 100, reports: 1, members: 1, portal: false, bookings: false },
  { id: 'agency-starter', name: 'Starter', price: 15, kind: 'agency', assistants: 10, conversations: 1000, pages: 1000, reports: 10, members: 3, portal: 'brand', bookings: true },
  { id: 'agency-pro', name: 'Pro', price: 39, kind: 'agency', assistants: 30, conversations: 4000, pages: 3000, reports: 50, members: null, portal: 'domain', reportAuto: true, bookings: true, pick: true },
  { id: 'agency-scale', name: 'Scale', price: 99, kind: 'agency', assistants: 100, conversations: 12000, pages: 5000, reports: null, members: null, portal: 'domain', reportAuto: true, reportFromYou: true, bookings: true },
]
/**
 * Features the plans promise that do not exist yet: wherever plans are listed (landing price table and use cases,
 * Settings › Piano) they carry the "In arrivo" label. When one ships, set it to false here and the label goes away.
 */
export const SOON = { bookings: true, portalDomain: true, reportFromYou: true }
export const SOON_LABEL = 'In arrivo'
/** The cheapest plan with bookings ("Prenotazioni da Starter"). */
export const BOOKINGS_FROM = PLANS.find((p) => p.bookings)

export const PLAN_BY_ID = Object.fromEntries(PLANS.map((p) => [p.id, p]))
export const PLAN_NAME = { ...Object.fromEntries(PLANS.map((p) => [p.id, p.name])), business: 'Business (non più offerto)' }
/** The plan recommended on the landing page and used in the competitor comparison. */
export const PICK = PLANS.find((p) => p.pick)

/** What removing the "Powered by" costs elsewhere (USD per month, public prices at December 2026). */
export const COMPETITOR_UNBRAND_USD = [35, 99]

/* thousands with a dot from 1.000 up (Intl's it-IT leaves four-digit numbers ungrouped) */
export const fmtNum = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.')
const one = (n, s, p) => `${fmtNum(n)} ${n === 1 ? s : p}`

/** Short texts of each feature, shared by the plan cards and the settings table. */
export const reportsText = (p) => (p.reports == null ? 'Report PDF illimitati' : `${fmtNum(p.reports)} report PDF al mese`)
export const membersText = (p) => (p.members == null ? 'Team illimitato' : p.members === 1 ? '1 membro' : `${p.members} membri del team`)
export const portalText = (p) => (p.portal ? 'Portale per il cliente con il suo logo e i suoi colori, o i tuoi' : 'Portale per il cliente non incluso')
export const portalDomainText = 'Portale sul tuo dominio (es. assistente.tuaagenzia.com)'

/** Lines for a plan card, in Italian: { text, soon?, off? } (soon = "In arrivo", off = not included). */
export function planLines(p) {
  const out = [
    { text: one(p.assistants, 'assistente', 'assistenti') },
    { text: `${fmtNum(p.conversations)} conversazioni al mese${p.id === 'free' ? ' in tutto' : ''}` },
    { text: `${fmtNum(p.pages)} pagine per assistente` },
    { text: reportsText(p) },
    { text: portalText(p), off: !p.portal },
  ]
  if (p.portal === 'domain') out.push({ text: portalDomainText, soon: SOON.portalDomain })
  if (p.reportAuto) out.push({ text: 'Report inviato da solo al cliente, ogni mese' })
  if (p.reportFromYou) out.push({ text: 'Email dei report dal tuo indirizzo', soon: SOON.reportFromYou })
  out.push({ text: membersText(p) })
  if (p.id === 'free') out.push({ text: 'Nessun “Powered by” sul tuo assistente' })
  out.push(p.bookings ? { text: 'Prenotazioni su Google Calendar', soon: SOON.bookings } : { text: 'Prenotazioni non incluse', off: true })
  return out
}

/** Short label for a select ("Pro · €39 al mese"). */
export const planOption = (p) => `${p.name} · €${p.price} al mese`
