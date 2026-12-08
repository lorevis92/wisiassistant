/**
 * Sardesk plans: the one place their numbers live (landing page, waiting list, account settings, admin).
 * Informative only for now: the database enforces no plan limit (migration 0013), conversations are not counted
 * against a quota and there are no payments yet.
 *
 *  - conversations: per month, for the whole account (on Free too: 100 in total, not per assistant)
 *  - pages: per assistant
 *  - brand: never a "Powered by" on the assistant, on any plan, Free included
 */
export const PLANS = [
  { id: 'free', name: 'Free', price: 0, kind: 'business', assistants: 3, conversations: 100, pages: 100, bookings: false },
  { id: 'business', name: 'Business', price: 10, kind: 'business', assistants: 1, conversations: 1000, pages: 200, bookings: 'soon', trialDays: 14,
    note: 'Le prenotazioni arrivano presto: chi sceglie Business ora le avrà senza costi aggiuntivi.' },
  { id: 'agency-starter', name: 'Agency Starter', price: 15, kind: 'agency', assistants: 10, conversations: 1000, pages: 1000, members: 3 },
  { id: 'agency-pro', name: 'Agency Pro', price: 39, kind: 'agency', assistants: 30, conversations: 4000, pages: 3000, members: null, pick: true },
  { id: 'agency-scale', name: 'Agency Scale', price: 99, kind: 'agency', assistants: 100, conversations: 12000, pages: 5000, members: null },
]
export const PLAN_BY_ID = Object.fromEntries(PLANS.map((p) => [p.id, p]))
export const PLAN_NAME = Object.fromEntries(PLANS.map((p) => [p.id, p.name]))

/** What removing the "Powered by" costs elsewhere (USD per month, public prices at December 2026). */
export const COMPETITOR_UNBRAND_USD = [35, 99]

/* thousands with a dot from 1.000 up (Intl's it-IT leaves four-digit numbers ungrouped) */
export const fmtNum = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.')
const one = (n, s, p) => `${fmtNum(n)} ${n === 1 ? s : p}`

/** Lines for a plan card, in Italian: { text, soon?, off? } (soon = "In arrivo", off = not included). */
export function planLines(p) {
  const out = []
  if (p.id === 'business') out.push({ text: 'Prenotazioni su Google Calendar', soon: true })
  out.push({ text: one(p.assistants, 'assistente', 'assistenti') })
  out.push({ text: `${fmtNum(p.conversations)} conversazioni al mese${p.id === 'free' ? ' in tutto' : ''}` })
  out.push({ text: p.assistants === 1 ? `${fmtNum(p.pages)} pagine` : `${fmtNum(p.pages)} pagine per assistente` })
  if (p.id === 'free') {
    out.push({ text: 'Nessun “Powered by” sul tuo assistente' })
    out.push({ text: 'Prenotazioni non incluse', off: true })
  }
  if (p.id === 'business') out.push({ text: `Prova gratuita di ${p.trialDays} giorni` })
  if (p.kind === 'agency') {
    out.push({ text: 'Portale clienti e report PDF' })
    out.push({ text: p.members ? `${p.members} membri del team` : 'Team illimitato' })
  }
  return out
}

/** Short label for a select ("Business · €10 · prova di 14 giorni"). */
export const planOption = (p) => `${p.name} · €${p.price}${p.trialDays ? ` · prova di ${p.trialDays} giorni` : ''}`
