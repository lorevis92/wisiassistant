// deno-lint-ignore-file no-explicit-any
import type { ToolDef } from '../common.ts'
import { mailCustomer, nt } from './mail.ts'
import { emit } from './events.ts'
import type { ActionCtx, ActionDef, ActionRow, ExecOutcome, ToolOutcome } from './index.ts'
import { langOf, t as tGeneric } from './texts.ts'
import { tm } from '../mail-texts.ts'
import type { Block } from './blocks.ts'
import { busyBetween, createEvent, deleteEvent, GcalError, updateEvent, type Busy } from './gcal.ts'
import { addDays, dayLabel, dowOf, fromMin, isYmd, localParts, normHm, shortDayLabel, toMin, validZone, zonedToUtc } from './time.ts'

/**
 * Bookings on Google Calendar (action kind 'booking'). Configured in Impostazioni › Azioni (wa_actions.config):
 *   calendar_id, timezone, services [{ id, name, minutes, price? }], hours { "0".."6": [["09:00","13:00"], …] } (0 = Sunday),
 *   buffer_minutes (pause between appointments), min_notice_minutes, max_days_ahead, slot_step_minutes,
 *   closed_dates ["2026-12-25", …], contact ('any' | 'phone' | 'email'), notify_email.
 *
 * Free time = opening hours − events in the calendar (anything not marked "Disponibile") − bookings already taken here,
 * each kept apart by the pause, from the minimum notice to the last bookable day, in the business's time zone.
 * Booking: checked again when the visitor confirms, then claimed in wa_bookings (an exclusion constraint refuses two
 * overlapping appointments even when two visitors confirm at the same instant), then written to the calendar; if the
 * calendar write fails the claim is released and nobody is told it is booked.
 * Moving or cancelling needs the booking code and the contact used (or the booking made in this same conversation).
 */

type Svc = { id: string; name: string; minutes: number; price: string }
type Cfg = {
  calendarId: string; tz: string; services: Svc[]; hours: Record<number, [number, number][]>
  buffer: number; notice: number; maxDays: number; step: number; closed: Set<string>; contact: 'any' | 'phone' | 'email'
}
const int = (v: unknown, d: number, min: number, max: number) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d }

export function settings(row: ActionRow, client: any): Cfg {
  const c = row.config || {}
  const services = (Array.isArray(c.services) ? c.services : []).map((s: any, i: number) => ({
    id: String(s?.id || `s${i + 1}`).slice(0, 40), name: String(s?.name || '').trim().slice(0, 80),
    minutes: int(s?.minutes, 30, 5, 600), price: String(s?.price || '').trim().slice(0, 40),
  })).filter((s: Svc) => s.name)
  const hours: Record<number, [number, number][]> = {}
  for (let d = 0; d < 7; d++) {
    hours[d] = (Array.isArray(c.hours?.[d]) ? c.hours[d] : []).map((iv: any) => {
      const a = normHm(iv?.[0]), b = normHm(iv?.[1])
      return a && b && toMin(a) < toMin(b) ? [toMin(a), toMin(b)] as [number, number] : null
    }).filter(Boolean) as [number, number][]
  }
  return {
    calendarId: String(c.calendar_id || '').trim(), tz: validZone(c.timezone || client.timezone), services, hours,
    buffer: int(c.buffer_minutes, 0, 0, 240), notice: int(c.min_notice_minutes, 60, 0, 60 * 24 * 30), maxDays: int(c.max_days_ahead, 60, 1, 365),
    step: int(c.slot_step_minutes, 30, 5, 240), closed: new Set((Array.isArray(c.closed_dates) ? c.closed_dates : []).filter(isYmd)),
    contact: ['phone', 'email'].includes(c.contact) ? c.contact : 'any',
  }
}

// ------------------------------------------------------------------ texts
const L: Record<string, Record<string, (...a: any[]) => string>> = {
  it: {
    title_book: () => 'Conferma la prenotazione', title_move: () => 'Conferma lo spostamento', title_cancel: () => 'Conferma la cancellazione',
    confirm: () => 'Conferma', cancel: () => 'Annulla', at: (d, h) => `${d} alle ${h}`, from_to: (d, a, b) => `${d}, ${a}–${b}`,
    booked: (s, w, c, mail) => `Fatto! Ti aspettiamo ${w} per ${s}. Il codice della prenotazione è ${c}: tienilo, serve per spostarla o cancellarla.${mail ? ' Ti ho mandato anche una conferma via email.' : ''}`,
    moved: (w, c) => `Fatto: l’appuntamento è spostato a ${w}. Il codice resta ${c}.`,
    cancelled: (w) => `Fatto: l’appuntamento di ${w} è cancellato.`,
    taken: () => 'Mi dispiace, quell’orario è stato appena occupato. Questi sono i primi orari ancora liberi:',
    taken_none: () => 'Mi dispiace, quell’orario è stato appena occupato e nei prossimi giorni non vedo altri posti liberi. Vuoi che cerchi più avanti?',
    card_booked: () => 'Prenotazione confermata', card_moved: () => 'Appuntamento spostato', card_cancelled: () => 'Appuntamento cancellato',
    code: (c) => `Codice ${c}`, was: (w) => `Prima: ${w}`,
    done_book: () => 'Confermato', done_move: () => 'Spostato', done_cancel: () => 'Cancellato', move: () => 'Sposta', drop: () => 'Cancella',
    move_msg: (c) => `Vorrei spostare la prenotazione ${c}`, drop_msg: (c) => `Vorrei cancellare la prenotazione ${c}`,
    mail_subject: (s, w) => `Prenotazione confermata: ${s}, ${w}`,
    mail_intro: (b) => `la tua prenotazione da ${b} è confermata.`,
    mail_hint: () => 'Per spostarla o cancellarla scrivi all’assistente indicando il codice della prenotazione.',
  },
  en: {
    title_book: () => 'Confirm the booking', title_move: () => 'Confirm the new time', title_cancel: () => 'Confirm the cancellation',
    confirm: () => 'Confirm', cancel: () => 'Cancel', at: (d, h) => `${d} at ${h}`, from_to: (d, a, b) => `${d}, ${a}–${b}`,
    booked: (s, w, c, mail) => `Done! See you ${w} for ${s}. Your booking code is ${c}: keep it to change or cancel the booking.${mail ? ' I’ve also sent you a confirmation by email.' : ''}`,
    moved: (w, c) => `Done: your appointment is moved to ${w}. The code is still ${c}.`,
    cancelled: (w) => `Done: your appointment on ${w} is cancelled.`,
    taken: () => 'Sorry, that time has just been taken. These are the first times still free:',
    taken_none: () => 'Sorry, that time has just been taken and I see no other free times in the next days. Shall I look further ahead?',
    card_booked: () => 'Booking confirmed', card_moved: () => 'Appointment moved', card_cancelled: () => 'Appointment cancelled',
    code: (c) => `Code ${c}`, was: (w) => `Before: ${w}`,
    done_book: () => 'Confirmed', done_move: () => 'Moved', done_cancel: () => 'Cancelled', move: () => 'Move', drop: () => 'Cancel',
    move_msg: (c) => `I'd like to move booking ${c}`, drop_msg: (c) => `I'd like to cancel booking ${c}`,
    mail_subject: (s, w) => `Booking confirmed: ${s}, ${w}`,
    mail_intro: (b) => `your booking at ${b} is confirmed.`,
    mail_hint: () => 'To change or cancel it, write to the assistant with your booking code.',
  },
  de: {
    title_book: () => 'Buchung bestätigen', title_move: () => 'Neuen Termin bestätigen', title_cancel: () => 'Stornierung bestätigen',
    confirm: () => 'Bestätigen', cancel: () => 'Abbrechen', at: (d, h) => `${d} um ${h}`, from_to: (d, a, b) => `${d}, ${a}–${b}`,
    booked: (s, w, c, mail) => `Erledigt! Wir erwarten dich ${w} für ${s}. Dein Buchungscode ist ${c}: Du brauchst ihn, um den Termin zu ändern oder abzusagen.${mail ? ' Ich habe dir auch eine Bestätigung per E-Mail geschickt.' : ''}`,
    moved: (w, c) => `Erledigt: Der Termin ist auf ${w} verschoben. Der Code bleibt ${c}.`,
    cancelled: (w) => `Erledigt: Der Termin am ${w} ist abgesagt.`,
    taken: () => 'Leider wurde diese Uhrzeit gerade vergeben. Das sind die nächsten freien Zeiten:',
    taken_none: () => 'Leider wurde diese Uhrzeit gerade vergeben, und in den nächsten Tagen sehe ich keine freien Zeiten. Soll ich später suchen?',
    card_booked: () => 'Buchung bestätigt', card_moved: () => 'Termin verschoben', card_cancelled: () => 'Termin abgesagt',
    code: (c) => `Code ${c}`, was: (w) => `Vorher: ${w}`,
    done_book: () => 'Bestätigt', done_move: () => 'Verschoben', done_cancel: () => 'Abgesagt', move: () => 'Verschieben', drop: () => 'Absagen',
    move_msg: (c) => `Ich möchte die Buchung ${c} verschieben`, drop_msg: (c) => `Ich möchte die Buchung ${c} absagen`,
    mail_subject: (s, w) => `Buchung bestätigt: ${s}, ${w}`,
    mail_intro: (b) => `deine Buchung bei ${b} ist bestätigt.`,
    mail_hint: () => 'Um sie zu ändern oder abzusagen, schreib dem Assistenten mit deinem Buchungscode.',
  },
  fr: {
    title_book: () => 'Confirmer la réservation', title_move: () => 'Confirmer le nouvel horaire', title_cancel: () => 'Confirmer l’annulation',
    confirm: () => 'Confirmer', cancel: () => 'Annuler', at: (d, h) => `${d} à ${h}`, from_to: (d, a, b) => `${d}, ${a}–${b}`,
    booked: (s, w, c, mail) => `C’est fait ! Nous t’attendons ${w} pour ${s}. Ton code de réservation est ${c} : garde-le pour modifier ou annuler.${mail ? ' Je t’ai aussi envoyé une confirmation par e-mail.' : ''}`,
    moved: (w, c) => `C’est fait : le rendez-vous est déplacé à ${w}. Le code reste ${c}.`,
    cancelled: (w) => `C’est fait : le rendez-vous du ${w} est annulé.`,
    taken: () => 'Désolé, cet horaire vient d’être pris. Voici les premiers horaires encore libres :',
    taken_none: () => 'Désolé, cet horaire vient d’être pris et je ne vois pas d’autres créneaux libres les prochains jours. Je cherche plus loin ?',
    card_booked: () => 'Réservation confirmée', card_moved: () => 'Rendez-vous déplacé', card_cancelled: () => 'Rendez-vous annulé',
    code: (c) => `Code ${c}`, was: (w) => `Avant : ${w}`,
    done_book: () => 'Confirmé', done_move: () => 'Déplacé', done_cancel: () => 'Annulé', move: () => 'Déplacer', drop: () => 'Annuler',
    move_msg: (c) => `Je voudrais déplacer la réservation ${c}`, drop_msg: (c) => `Je voudrais annuler la réservation ${c}`,
    mail_subject: (s, w) => `Réservation confirmée : ${s}, ${w}`,
    mail_intro: (b) => `ta réservation chez ${b} est confirmée.`,
    mail_hint: () => 'Pour la modifier ou l’annuler, écris à l’assistant avec ton code de réservation.',
  },
  es: {
    title_book: () => 'Confirma la reserva', title_move: () => 'Confirma el cambio de hora', title_cancel: () => 'Confirma la cancelación',
    confirm: () => 'Confirmar', cancel: () => 'Cancelar', at: (d, h) => `${d} a las ${h}`, from_to: (d, a, b) => `${d}, ${a}–${b}`,
    booked: (s, w, c, mail) => `¡Hecho! Te esperamos ${w} para ${s}. Tu código de reserva es ${c}: guárdalo, lo necesitas para cambiarla o cancelarla.${mail ? ' También te he enviado una confirmación por correo.' : ''}`,
    moved: (w, c) => `Hecho: la cita pasa a ${w}. El código sigue siendo ${c}.`,
    cancelled: (w) => `Hecho: la cita del ${w} está cancelada.`,
    taken: () => 'Lo siento, esa hora se acaba de ocupar. Estas son las primeras horas que siguen libres:',
    taken_none: () => 'Lo siento, esa hora se acaba de ocupar y no veo más huecos libres en los próximos días. ¿Busco más adelante?',
    card_booked: () => 'Reserva confirmada', card_moved: () => 'Cita cambiada', card_cancelled: () => 'Cita cancelada',
    code: (c) => `Código ${c}`, was: (w) => `Antes: ${w}`,
    done_book: () => 'Confirmada', done_move: () => 'Cambiada', done_cancel: () => 'Cancelada', move: () => 'Cambiar', drop: () => 'Cancelar',
    move_msg: (c) => `Quiero cambiar la reserva ${c}`, drop_msg: (c) => `Quiero cancelar la reserva ${c}`,
    mail_subject: (s, w) => `Reserva confirmada: ${s}, ${w}`,
    mail_intro: (b) => `tu reserva en ${b} está confirmada.`,
    mail_hint: () => 'Para cambiarla o cancelarla, escribe al asistente indicando tu código de reserva.',
  },
}
const T = (lang: string) => L[lang] || L.it

/** The receipt a confirmed summary turns into: outcome, booking code and, while the booking stands, Sposta and Cancella. */
function receipt(lang: string, label: string, code: string, followUps: boolean) {
  return {
    label, code, code_label: T(lang).code(code),
    ...(followUps ? { actions: [{ label: T(lang).move(), value: T(lang).move_msg(code) }, { label: T(lang).drop(), value: T(lang).drop_msg(code) }] } : {}),
  }
}

// ------------------------------------------------------------------ availability
const todayIn = (tz: string) => localParts(Date.now(), tz).ymd

/** Busy intervals between two instants: the calendar's events and the bookings taken here (minus the excluded one). */
async function busy(ctx: ActionCtx, row: ActionRow, cfg: Cfg, from: number, to: number, exclude?: { bookingId?: string; eventId?: string | null }) {
  const [cal, db] = await Promise.all([
    busyBetween(cfg.calendarId, from, to),
    ctx.sb.from('wa_bookings').select('id,start_at,end_at').eq('action_id', row.id).eq('status', 'confirmed')
      .lt('start_at', new Date(to).toISOString()).gt('busy_until', new Date(from).toISOString()),
  ])
  const out: Busy[] = cal.filter((b) => !exclude?.eventId || b.id !== exclude.eventId)
  for (const b of db.data || []) if (b.id !== exclude?.bookingId) out.push({ start: Date.parse(b.start_at), end: Date.parse(b.end_at) })
  return out
}

type Day = { date: string; slots: string[] }
/** Free start times for `svc`, day by day, from `fromYmd` for `days` days. */
async function freeSlots(ctx: ActionCtx, row: ActionRow, cfg: Cfg, svc: Svc, fromYmd: string, days: number, opt: { after?: string | null; before?: string | null; exclude?: { bookingId?: string; eventId?: string | null } } = {}): Promise<Day[]> {
  const today = todayIn(cfg.tz)
  const first = fromYmd < today ? today : fromYmd
  const last = addDays(today, cfg.maxDays)
  const span = Math.max(1, Math.min(14, days))
  const winFrom = (zonedToUtc(first, '00:00', cfg.tz) ?? Date.parse(`${first}T00:00:00Z`)) - 86400e3
  const winTo = (zonedToUtc(addDays(first, span), '00:00', cfg.tz) ?? Date.parse(`${addDays(first, span)}T00:00:00Z`)) + 86400e3
  const taken = await busy(ctx, row, cfg, winFrom, winTo, opt.exclude)
  const earliest = Date.now() + cfg.notice * 60_000
  const buf = cfg.buffer * 60_000
  const dur = svc.minutes * 60_000
  const after = opt.after ? toMin(opt.after) : -1
  const before = opt.before ? toMin(opt.before) : 24 * 60 + 1
  const out: Day[] = []
  for (let i = 0; i < span; i++) {
    const ymd = addDays(first, i)
    if (ymd > last) break
    const slots: string[] = []
    if (!cfg.closed.has(ymd)) {
      for (const [open, close] of cfg.hours[dowOf(ymd)] || []) {
        for (let m = open; m + svc.minutes <= close; m += cfg.step) {
          if (m < after || m + svc.minutes > before) continue
          const s = zonedToUtc(ymd, fromMin(m), cfg.tz)
          if (s === null || s < earliest) continue
          const e = s + dur
          if (taken.some((b) => s < b.end + buf && e + buf > b.start)) continue
          slots.push(fromMin(m))
        }
      }
    }
    out.push({ date: ymd, slots })
  }
  return out
}

/** The next days with free times, looking up to `horizon` days ahead from `fromYmd`. */
async function nextFree(ctx: ActionCtx, row: ActionRow, cfg: Cfg, svc: Svc, fromYmd: string, horizon = 21, exclude?: { bookingId?: string; eventId?: string | null }) {
  const found: Day[] = []
  for (let off = 0; off < horizon && found.length < 3; off += 7) {
    const chunk = await freeSlots(ctx, row, cfg, svc, addDays(fromYmd, off), 7, { exclude })
    for (const d of chunk) if (d.slots.length && found.length < 3) found.push(d)
    if (!chunk.length) break
  }
  return found
}

function choices(days: Day[], lang: string, max = 8): Block[] {
  const multi = days.filter((d) => d.slots.length).length > 1
  const items: { label: string; value: string }[] = []
  for (const d of days) {
    const per = multi ? Math.max(2, Math.ceil(max / Math.max(1, days.filter((x) => x.slots.length).length))) : max
    for (const h of d.slots.slice(0, per)) {
      if (items.length >= max) break
      const day = dayLabel(d.date, lang)
      items.push({ label: multi ? `${shortDayLabel(d.date, lang)} · ${h}` : h, value: T(lang).at(day.charAt(0).toUpperCase() + day.slice(1), h) })
    }
  }
  return items.length ? [{ type: 'choices', items }] : []
}

// ------------------------------------------------------------------ helpers
function findService(cfg: Cfg, v: unknown): Svc | null {
  const q = String(v ?? '').trim().toLowerCase()
  if (!q) return cfg.services.length === 1 ? cfg.services[0] : null
  return cfg.services.find((s) => s.id.toLowerCase() === q) || cfg.services.find((s) => s.name.toLowerCase() === q)
    || cfg.services.find((s) => s.name.toLowerCase().includes(q) || q.includes(s.name.toLowerCase())) || null
}
const svcList = (cfg: Cfg) => cfg.services.map((s) => ({ id: s.id, name: s.name, minutes: s.minutes, ...(s.price ? { price: s.price } : {}) }))
const isEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)
const phoneDigits = (v: string) => v.replace(/\D/g, '')
function contactOk(v: string, need: Cfg['contact']) {
  if (need === 'email') return isEmail(v)
  if (need === 'phone') return phoneDigits(v).length >= 6 && !/@/.test(v)
  return isEmail(v) || (phoneDigits(v).length >= 6 && !/@/.test(v))
}
function sameContact(a?: string | null, b?: string | null) {
  const x = String(a || '').trim().toLowerCase(), y = String(b || '').trim().toLowerCase()
  if (!x || !y) return false
  if (x.includes('@') || y.includes('@')) return x === y
  const dx = phoneDigits(x), dy = phoneDigits(y)
  return dx.length >= 6 && dy.length >= 6 && dx.slice(-9) === dy.slice(-9)
}
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => CODE_CHARS[b % CODE_CHARS.length]).join('')
const when = (ymd: string, hm: string, lang: string) => T(lang).at(dayLabel(ymd, lang), hm)

function bookingView(b: any, tz: string, lang: string) {
  const s = localParts(Date.parse(b.start_at), b.timezone || tz)
  return { code: b.code, service: b.service_name, date: s.ymd, time: s.hm, when: when(s.ymd, s.hm, lang), status: b.status, past: Date.parse(b.start_at) < Date.now() }
}

/** A booking the visitor may see and change: its code with the contact used, or one made in this conversation. */
async function ownBooking(ctx: ActionCtx, row: ActionRow, code: unknown, contact: unknown) {
  const c = String(code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '')
  if (c.length < 4) return { error: 'missing_code', booking: null }
  const { data: b } = await ctx.sb.from('wa_bookings').select('*').eq('action_id', row.id).eq('code', c).maybeSingle()
  if (!b) return { error: 'not_found', booking: null }
  const sameConv = ctx.conv?.id && b.conversation_id === ctx.conv.id
  const sameWa = ctx.channel === 'whatsapp' && sameContact(b.customer_contact, ctx.conv?.external_id)
  if (!sameConv && !sameWa && !sameContact(b.customer_contact, String(contact || ''))) return { error: 'not_found', booking: null } // never says "wrong contact"
  return { booking: b, error: null }
}

// ------------------------------------------------------------------ tools
const LANG = { type: 'string', description: 'Lingua in cui scrive l\'utente (it, en, de, fr, es…)' }
const TOOLS: ToolDef[] = [
  {
    name: 'check_availability',
    description: 'Cerca gli orari liberi per un servizio a partire da un giorno. Usalo sempre prima di proporre orari o di prenotare. Sotto il tuo messaggio compaiono da soli i pulsanti con gli orari.',
    parameters: {
      type: 'object',
      properties: {
        service: { type: 'string', description: 'id o nome del servizio (vedi l\'elenco dei servizi)' },
        date: { type: 'string', description: 'Primo giorno da controllare, AAAA-MM-GG' },
        days: { type: 'integer', description: 'Quanti giorni controllare a partire da date (1-7, di solito 1 se l\'utente indica un giorno preciso, altrimenti 3)' },
        time_from: { type: 'string', description: 'Facoltativo: solo orari da quest\'ora in poi, HH:MM (es. "14:00" per il pomeriggio)' },
        time_to: { type: 'string', description: 'Facoltativo: solo appuntamenti che finiscono entro quest\'ora, HH:MM' },
        language: LANG,
      },
      required: ['service', 'date'],
    },
  },
  {
    name: 'book_appointment',
    description: 'Prepara la prenotazione di un orario libero. Non prenota subito: mostra all\'utente il riepilogo da confermare. Servono servizio, giorno, ora, nome e recapito.',
    parameters: {
      type: 'object',
      properties: {
        service: { type: 'string', description: 'id o nome del servizio' },
        date: { type: 'string', description: 'AAAA-MM-GG' },
        time: { type: 'string', description: 'Ora di inizio, HH:MM, tra quelle libere' },
        customer_name: { type: 'string', description: 'Nome e cognome dell\'utente' },
        customer_contact: { type: 'string', description: 'Telefono o email dell\'utente' },
        notes: { type: 'string', description: 'Facoltativo: una nota breve dell\'utente per l\'attività' },
        language: LANG,
      },
      required: ['service', 'date', 'time', 'customer_name', 'customer_contact'],
    },
  },
  {
    name: 'find_booking',
    description: 'Trova una prenotazione esistente dal codice e dal recapito usato per prenotare (non serve per quelle prese in questa conversazione).',
    parameters: {
      type: 'object',
      properties: { booking_code: { type: 'string', description: 'Codice della prenotazione (6 caratteri)' }, customer_contact: { type: 'string', description: 'Telefono o email usati per prenotare' }, language: LANG },
      required: ['booking_code'],
    },
  },
  {
    name: 'reschedule_appointment',
    description: 'Prepara lo spostamento di una prenotazione a un nuovo orario libero (controllalo prima con check_availability). Mostra all\'utente il riepilogo da confermare.',
    parameters: {
      type: 'object',
      properties: {
        booking_code: { type: 'string', description: 'Codice della prenotazione' },
        customer_contact: { type: 'string', description: 'Telefono o email usati per prenotare (non serve per le prenotazioni di questa conversazione)' },
        new_date: { type: 'string', description: 'AAAA-MM-GG' },
        new_time: { type: 'string', description: 'HH:MM' },
        language: LANG,
      },
      required: ['booking_code', 'new_date', 'new_time'],
    },
  },
  {
    name: 'cancel_appointment',
    description: 'Prepara la cancellazione di una prenotazione. Mostra all\'utente il riepilogo da confermare.',
    parameters: {
      type: 'object',
      properties: {
        booking_code: { type: 'string', description: 'Codice della prenotazione' },
        customer_contact: { type: 'string', description: 'Telefono o email usati per prenotare (non serve per le prenotazioni di questa conversazione)' },
        language: LANG,
      },
      required: ['booking_code'],
    },
  },
]

const WEEK = ['domenica', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato']

export const bookingAction: ActionDef = {
  kind: 'booking',
  label: 'Prenotazioni con Google Calendar',

  tools(row, ctx) {
    const cfg = settings(row, ctx.client)
    return cfg.calendarId && cfg.services.length ? TOOLS : []
  },

  async prompt(row, ctx) {
    const cfg = settings(row, ctx.client)
    if (!cfg.calendarId || !cfg.services.length) return ''
    const hours = [1, 2, 3, 4, 5, 6, 0].map((d) => `${WEEK[d]}: ${cfg.hours[d]?.length ? cfg.hours[d].map(([a, b]) => `${fromMin(a)}–${fromMin(b)}`).join(', ') : 'chiuso'}`).join('; ')
    const today = todayIn(cfg.tz)
    const closed = [...cfg.closed].filter((d) => d >= today).sort().slice(0, 12)
    let mine = ''
    if (ctx.conv?.id) {
      const { data } = await ctx.sb.from('wa_bookings').select('code,service_name,start_at,timezone,status').eq('action_id', row.id).eq('conversation_id', ctx.conv.id).order('start_at').limit(5)
      if (data?.length) mine = `\n- Prenotazioni fatte in questa conversazione (per queste non serve chiedere il recapito): ${data.map((b: any) => { const v = bookingView(b, cfg.tz, 'it'); return `${v.code}, ${v.service}, ${v.when} (${v.status === 'confirmed' ? (v.past ? 'passata' : 'confermata') : 'cancellata'})` }).join('; ')}.`
    }
    const need = cfg.contact === 'phone' ? 'un numero di telefono' : cfg.contact === 'email' ? 'un indirizzo email' : 'un recapito (telefono o email)'
    return `PRENOTAZIONI (azione attiva: puoi controllare gli orari liberi, prenotare, spostare e cancellare appuntamenti):
- Servizi prenotabili: ${cfg.services.map((s) => `"${s.name}" (id ${s.id}, ${s.minutes} minuti${s.price ? `, ${s.price}` : ''})`).join('; ')}. Se l'utente non dice quale servizio vuole e ce n'è più di uno, chiediglielo.
- Orari in cui si prendono appuntamenti (fuso ${cfg.tz}): ${hours}.${closed.length ? `\n- Giorni di chiusura: ${closed.join(', ')}.` : ''}
- Si prenota con almeno ${cfg.notice >= 60 ? `${Math.round(cfg.notice / 60 * 10) / 10} ore` : `${cfg.notice} minuti`} di anticipo e al massimo ${cfg.maxDays} giorni da oggi.
- Per prenotare servono il nome e ${need} dell'utente.
- Dopo la conferma l'utente riceve un codice di prenotazione: per spostare o cancellare servono il codice e il recapito usato.${mine}`
  },

  async call(name, a, row, ctx): Promise<ToolOutcome> {
    const cfg = settings(row, ctx.client)
    const lang = langOf(a.language, ctx.client)
    const fail = (reason: string, extra: Record<string, unknown> = {}) => ({ result: { ok: false, reason, ...extra } })
    try {
      if (name === 'check_availability') {
        const svc = findService(cfg, a.service)
        if (!svc) return fail('unknown_service', { services: svcList(cfg) })
        const from = isYmd(a.date) ? a.date : todayIn(cfg.tz)
        const days = await freeSlots(ctx, row, cfg, svc, from, int(a.days, 3, 1, 7), { after: normHm(a.time_from), before: normHm(a.time_to) })
        const free = days.filter((d) => d.slots.length)
        const view = (d: Day) => ({ date: d.date, day: dayLabel(d.date, lang), slots: d.slots.slice(0, 16), more: Math.max(0, d.slots.length - 16) })
        if (!free.length) {
          const next = await nextFree(ctx, row, cfg, svc, addDays(days.length ? days[days.length - 1].date : from, 1))
          return {
            result: { ok: true, timezone: cfg.tz, service: svc.name, minutes: svc.minutes, requested: days.map((d) => ({ date: d.date, day: dayLabel(d.date, lang), slots: [] })), none_free: true, next_available: next.map(view) },
            blocks: choices(next, lang),
          }
        }
        return { result: { ok: true, timezone: cfg.tz, service: svc.name, minutes: svc.minutes, days: days.map(view) }, blocks: choices(free, lang) }
      }

      if (name === 'book_appointment') {
        const svc = findService(cfg, a.service)
        if (!svc) return fail('unknown_service', { services: svcList(cfg) })
        const time = normHm(a.time)
        if (!isYmd(a.date) || !time) return fail('invalid_date_or_time', { note: 'Date AAAA-MM-GG e ore HH:MM.' })
        const nameV = String(a.customer_name || '').trim().slice(0, 120)
        const contact = String(a.customer_contact || '').trim().slice(0, 160)
        if (!nameV) return fail('missing_name')
        if (!contactOk(contact, cfg.contact)) return fail('invalid_contact', { needed: cfg.contact })
        if (ctx.conv?.id && !ctx.isTest) {
          const { count } = await ctx.sb.from('wa_bookings').select('id', { count: 'exact', head: true }).eq('action_id', row.id).eq('conversation_id', ctx.conv.id).eq('status', 'confirmed').gt('start_at', new Date().toISOString())
          if ((count || 0) >= 3) return fail('too_many_bookings', { note: 'Questa conversazione ha già 3 appuntamenti in programma.' })
        }
        const [day] = await freeSlots(ctx, row, cfg, svc, a.date, 1)
        if (!day || day.date !== a.date || !day.slots.includes(time)) {
          const alt = day?.slots.length ? [day] : await nextFree(ctx, row, cfg, svc, addDays(a.date, 1))
          return { result: { ok: false, reason: 'not_available', note: 'Quell\'orario non è libero (o è fuori orario).', alternatives: alt.map((d) => ({ date: d.date, day: dayLabel(d.date, lang), slots: d.slots.slice(0, 8) })) }, blocks: choices(alt, lang) }
        }
        const start = zonedToUtc(a.date, time, cfg.tz)!
        const end = start + svc.minutes * 60_000
        const endHm = localParts(end, cfg.tz).hm
        const notes = String(a.notes || '').trim().slice(0, 300)
        return {
          result: { ok: true },
          pending: {
            operation: 'book', language: lang, title: T(lang).title_book(), confirm: T(lang).confirm(), cancel: T(lang).cancel(),
            lines: [`${svc.name}${svc.price ? ` · ${svc.price}` : ''}`, T(lang).from_to(cap(dayLabel(a.date, lang)), time, endHm), nameV, contact, ...(notes ? [notes] : [])],
            input: { service_id: svc.id, service_name: svc.name, minutes: svc.minutes, date: a.date, time, tz: cfg.tz, notes },
            customer_name: nameV, customer_contact: contact,
          },
        }
      }

      if (name === 'find_booking') {
        const r = await ownBooking(ctx, row, a.booking_code, a.customer_contact)
        if (!r.booking) return fail(String(r.error), { note: 'Nessuna prenotazione con questo codice e questo recapito.' })
        return { result: { ok: true, booking: bookingView(r.booking, cfg.tz, lang) } }
      }

      if (name === 'reschedule_appointment' || name === 'cancel_appointment') {
        const r = await ownBooking(ctx, row, a.booking_code, a.customer_contact)
        if (!r.booking) return fail(String(r.error), { note: 'Nessuna prenotazione con questo codice e questo recapito.' })
        const b = r.booking
        if (b.status !== 'confirmed') return fail('already_cancelled')
        if (Date.parse(b.start_at) < Date.now()) return fail('in_the_past')
        const was = bookingView(b, cfg.tz, lang)
        if (name === 'cancel_appointment') {
          return {
            result: { ok: true },
            pending: {
              operation: 'cancel', language: lang, title: T(lang).title_cancel(), confirm: T(lang).confirm(), cancel: T(lang).cancel(),
              lines: [b.service_name, cap(was.when), T(lang).code(b.code)], input: { booking_id: b.id, code: b.code }, customer_name: b.customer_name, customer_contact: b.customer_contact,
            },
          }
        }
        const time = normHm(a.new_time)
        if (!isYmd(a.new_date) || !time) return fail('invalid_date_or_time')
        const svc = findService(cfg, b.service_id) || { id: b.service_id, name: b.service_name, minutes: Math.round((Date.parse(b.end_at) - Date.parse(b.start_at)) / 60_000), price: '' }
        const exclude = { bookingId: b.id, eventId: b.calendar_event_id }
        const [day] = await freeSlots(ctx, row, cfg, svc, a.new_date, 1, { exclude })
        if (!day || day.date !== a.new_date || !day.slots.includes(time)) {
          const alt = day?.slots.length ? [day] : await nextFree(ctx, row, cfg, svc, addDays(a.new_date, 1), 21, exclude)
          return { result: { ok: false, reason: 'not_available', alternatives: alt.map((d) => ({ date: d.date, day: dayLabel(d.date, lang), slots: d.slots.slice(0, 8) })) }, blocks: choices(alt, lang) }
        }
        const start = zonedToUtc(a.new_date, time, cfg.tz)!
        const endHm = localParts(start + svc.minutes * 60_000, cfg.tz).hm
        return {
          result: { ok: true },
          pending: {
            operation: 'reschedule', language: lang, title: T(lang).title_move(), confirm: T(lang).confirm(), cancel: T(lang).cancel(),
            lines: [b.service_name, T(lang).from_to(cap(dayLabel(a.new_date, lang)), time, endHm), T(lang).was(was.when), T(lang).code(b.code)],
            input: { booking_id: b.id, code: b.code, date: a.new_date, time, minutes: svc.minutes, tz: cfg.tz },
            customer_name: b.customer_name, customer_contact: b.customer_contact,
          },
        }
      }
      return fail('unknown_tool')
    } catch (e) {
      // the visitor's model gets a reason, never the technical message (that is logged)
      console.error(`booking ${name}`, (e as Error).message)
      return fail(e instanceof GcalError && e.code !== 'unavailable' ? 'calendar_not_ready' : 'system_error', { note: 'Problema tecnico: segui la regola 6 delle azioni.' })
    }
  },

  async execute(run, row, ctx): Promise<ExecOutcome> {
    const cfg = settings(row, ctx.client)
    const i = run.input || {}
    const lang = langOf(i.language, ctx.client)
    const failText = tGeneric(lang, run.customer_contact ? 'failed_known' : 'failed')
    const who = [run.customer_name, run.customer_contact].filter(Boolean).join(' · ')
    const fail = (code: string, error: string, extra: Partial<ExecOutcome> = {}): ExecOutcome => ({
      ok: false, code, error, text: failText,
      notify: { subject: nt('n_failed_subject'), title: nt('n_failed_title', { customer: run.customer_name || ((l: string) => tm(l, 'n_a_customer')) }), lines: [opLabel(run.operation), ...(run.summary?.lines || []), nt('n_reason', { error }), nt('n_call_back')] },
      ...extra,
    } as ExecOutcome)

    try {
      if (run.operation === 'book') {
        const svc = findService(cfg, i.service_id) || { id: i.service_id, name: i.service_name, minutes: Number(i.minutes) || 30, price: '' }
        const [day] = await freeSlots(ctx, row, cfg, svc, i.date, 1)
        if (day?.date !== i.date || !day.slots.includes(i.time)) return await slotTaken(ctx, row, cfg, svc, i.date, lang, undefined)
        const start = zonedToUtc(i.date, i.time, cfg.tz)!
        const end = start + svc.minutes * 60_000
        const w = when(i.date, i.time, lang)
        if (ctx.isTest) {
          emit(ctx.sb, ctx.client, 'booking.created', bookingEvent({ code: 'PROVA', service_name: svc.name, start_at: new Date(start).toISOString(), end_at: new Date(end).toISOString(), timezone: cfg.tz, customer_name: run.customer_name, customer_contact: run.customer_contact, notes: i.notes, conversation_id: run.conversation_id }, { channel: ctx.channel }), { isTest: true })
          return { ok: true, text: tGeneric(lang, 'test'), after: receipt(lang, T(lang).done_book(), 'PROVA', false), result: { simulated: true } }
        }

        let booking: any = null
        for (let k = 0; k < 3 && !booking; k++) {
          const ins = await ctx.sb.from('wa_bookings').insert({
            client_id: ctx.client.id, action_id: row.id, run_id: run.id, conversation_id: run.conversation_id, code: newCode(),
            service_id: svc.id, service_name: svc.name, start_at: new Date(start).toISOString(), end_at: new Date(end).toISOString(),
            busy_until: new Date(end + cfg.buffer * 60_000).toISOString(), timezone: cfg.tz,
            customer_name: run.customer_name, customer_contact: run.customer_contact, notes: i.notes || null,
          }).select('*').single()
          if (!ins.error) booking = ins.data
          else if (ins.error.code === '23P01') return await slotTaken(ctx, row, cfg, svc, i.date, lang, undefined) // someone else, same instant
          else if (ins.error.code !== '23505') throw new Error(`wa_bookings: ${ins.error.message}`)
        }
        if (!booking) throw new Error('wa_bookings: codice non disponibile')
        try {
          const eventId = await createEvent(cfg.calendarId, eventFor(ctx, booking))
          await ctx.sb.from('wa_bookings').update({ calendar_event_id: eventId }).eq('id', booking.id)
        } catch (e) {
          await ctx.sb.from('wa_bookings').delete().eq('id', booking.id) // not in the calendar: the time is released
          throw e
        }
        emit(ctx.sb, ctx.client, 'booking.created', bookingEvent(booking, { channel: ctx.channel }))
        const mailed = await mailCustomer('booked', booking, ctx.client, row.config, lang).catch((e) => { console.error('booking mail', e.message); return false })
        return {
          ok: true, text: T(lang).booked(svc.name, w, booking.code, mailed),
          after: receipt(lang, T(lang).done_book(), booking.code, true),
          result: { booking_id: booking.id, code: booking.code, start: booking.start_at, end: booking.end_at, customer_email: mailed },
          notify: { subject: nt('n_booked_subject'), title: nt('n_booked_title', { customer: someone(run.customer_name), service: svc.name }), lines: [nt('n_when', { when: (l: string) => when(i.date, i.time, l) }), nt('n_who', { who }), nt('n_code', { code: booking.code }), i.notes ? nt('n_notes', { notes: i.notes }) : ''], replyTo: booking.customer_contact },
        }
      }

      const { data: b } = await ctx.sb.from('wa_bookings').select('*').eq('id', i.booking_id).eq('action_id', row.id).maybeSingle()
      if (!b || b.status !== 'confirmed') return fail('gone', 'La prenotazione non esiste più o è già cancellata', { text: tGeneric(lang, 'already_closed') })
      const was = bookingView(b, cfg.tz, lang)

      if (run.operation === 'reschedule') {
        const svc = findService(cfg, b.service_id) || { id: b.service_id, name: b.service_name, minutes: Number(i.minutes) || 30, price: '' }
        const exclude = { bookingId: b.id, eventId: b.calendar_event_id }
        const [day] = await freeSlots(ctx, row, cfg, svc, i.date, 1, { exclude })
        if (day?.date !== i.date || !day.slots.includes(i.time)) return await slotTaken(ctx, row, cfg, svc, i.date, lang, exclude)
        const w = when(i.date, i.time, lang)
        if (ctx.isTest) return { ok: true, text: tGeneric(lang, 'test'), after: receipt(lang, T(lang).done_move(), b.code, false), result: { simulated: true } }
        const start = zonedToUtc(i.date, i.time, cfg.tz)!
        const end = start + svc.minutes * 60_000
        const prev = { start_at: b.start_at, end_at: b.end_at, busy_until: b.busy_until }
        const next = { start_at: new Date(start).toISOString(), end_at: new Date(end).toISOString(), busy_until: new Date(end + cfg.buffer * 60_000).toISOString(), timezone: cfg.tz, updated_at: new Date().toISOString() }
        const up = await ctx.sb.from('wa_bookings').update(next).eq('id', b.id).eq('status', 'confirmed').select('*').single()
        if (up.error?.code === '23P01') return await slotTaken(ctx, row, cfg, svc, i.date, lang, exclude)
        if (up.error) throw new Error(`wa_bookings: ${up.error.message}`)
        try {
          if (b.calendar_event_id) await updateEvent(cfg.calendarId, b.calendar_event_id, eventFor(ctx, up.data))
          else await ctx.sb.from('wa_bookings').update({ calendar_event_id: await createEvent(cfg.calendarId, eventFor(ctx, up.data)) }).eq('id', b.id)
        } catch (e) {
          await ctx.sb.from('wa_bookings').update(prev).eq('id', b.id) // calendar unchanged: keep the old time
          throw e
        }
        emit(ctx.sb, ctx.client, 'booking.rescheduled', bookingEvent(up.data, { previous_start: prev.start_at, channel: ctx.channel }))
        await mailCustomer('moved', up.data, ctx.client, row.config, lang).catch((e) => console.error('booking mail', e.message))
        return {
          ok: true, text: T(lang).moved(w, b.code),
          after: receipt(lang, T(lang).done_move(), b.code, true),
          result: { booking_id: b.id, code: b.code, from: prev.start_at, to: next.start_at },
          notify: { subject: nt('n_moved_subject'), title: nt('n_moved_title', { customer: someone(b.customer_name) }), lines: [nt('n_move_line', { service: b.service_name, from: (l: string) => bookingView(b, cfg.tz, l).when, to: (l: string) => when(i.date, i.time, l) }), nt('n_who', { who }), nt('n_code', { code: b.code })], replyTo: b.customer_contact },
        }
      }

      if (run.operation === 'cancel') {
        if (ctx.isTest) return { ok: true, text: tGeneric(lang, 'test'), after: receipt(lang, T(lang).done_cancel(), b.code, false), result: { simulated: true } }
        await ctx.sb.from('wa_bookings').update({ status: 'cancelled', cancelled_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('id', b.id)
        let calendarNote = '', calendarError = ''
        if (b.calendar_event_id) {
          try { await deleteEvent(cfg.calendarId, b.calendar_event_id) }
          catch (e) { calendarError = (e as Error).message; calendarNote = tm('it', 'n_calendar_left', { error: calendarError }); console.error('booking cancel event', calendarError) }
        }
        emit(ctx.sb, ctx.client, 'booking.cancelled', bookingEvent(b, { cancelled_by: 'customer', channel: ctx.channel }))
        await mailCustomer('cancelled', b, ctx.client, row.config, lang).catch((e) => console.error('booking mail', e.message))
        return {
          ok: true, text: T(lang).cancelled(was.when),
          after: receipt(lang, T(lang).done_cancel(), b.code, false),
          result: { booking_id: b.id, code: b.code, ...(calendarNote ? { warning: calendarNote } : {}) },
          notify: { subject: nt('n_cancelled_subject'), title: nt('n_cancelled_title', { customer: someone(b.customer_name) }), lines: [nt('n_cancel_line', { service: b.service_name, when: (l: string) => bookingView(b, cfg.tz, l).when }), nt('n_who', { who }), nt('n_code', { code: b.code }), calendarError ? nt('n_calendar_left', { error: calendarError }) : ''], replyTo: b.customer_contact },
        }
      }
      return fail('unknown_operation', `Operazione sconosciuta: ${run.operation}`)
    } catch (e) {
      return fail(e instanceof GcalError ? `calendar_${e.code}` : 'system_error', (e as Error).message || String(e))
    }
  },
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
/** A booking as the webhook events carry it. */
const bookingEvent = (b: any, extra: Record<string, unknown> = {}) => ({
  code: b.code, service: b.service_name, start: b.start_at, end: b.end_at, timezone: b.timezone, customer_name: b.customer_name || null,
  customer_contact: b.customer_contact || null, notes: b.notes || null, conversation_id: b.conversation_id || null, ...extra,
})
const opLabel = (op: string) => (['book', 'reschedule', 'cancel'].includes(op) ? nt(`n_op_${op}`) : op)
/** The customer's name in a notification, or "A customer" in the reader's language. */
const someone = (name: unknown) => String(name || '').trim() || ((l: string) => tm(l, 'n_customer'))

/** The time was taken between the summary and the confirmation: the visitor gets the next free times right away. */
async function slotTaken(ctx: ActionCtx, row: ActionRow, cfg: Cfg, svc: Svc, ymd: string, lang: string, exclude?: { bookingId?: string; eventId?: string | null }): Promise<ExecOutcome> {
  let alt: Day[] = []
  try {
    const [day] = await freeSlots(ctx, row, cfg, svc, ymd, 1, { exclude })
    alt = day?.slots.length ? [day] : await nextFree(ctx, row, cfg, svc, addDays(ymd, 1), 21, exclude)
  } catch { /* no alternatives */ }
  return { ok: false, code: 'slot_taken', error: 'Orario occupato nel frattempo', text: alt.length ? T(lang).taken() : T(lang).taken_none(), blocks: choices(alt, lang) }
}

function eventFor(ctx: ActionCtx, b: any) {
  return {
    summary: `${b.service_name} · ${b.customer_name || 'Cliente'}`,
    description: [`Prenotato tramite l'assistente di ${ctx.client.name}.`, b.customer_name ? `Cliente: ${b.customer_name}` : '', b.customer_contact ? `Recapito: ${b.customer_contact}` : '', b.notes ? `Note: ${b.notes}` : '', `Codice prenotazione: ${b.code}`].filter(Boolean).join('\n'),
    start: Date.parse(b.start_at), end: Date.parse(b.end_at), timezone: b.timezone, bookingId: b.id,
  }
}

/** Free times preview for the owner (Impostazioni › Azioni › Anteprima): the same engine the assistant uses. */
export async function previewSlots(sb: any, client: any, row: ActionRow, serviceId?: string) {
  const cfg = settings(row, client)
  const svc = findService(cfg, serviceId) || cfg.services[0]
  if (!svc) return { service: null, days: [] }
  const ctx: ActionCtx = { sb, client, conv: null, channel: 'web', isTest: true, messageId: null, blocks: [] }
  const days = await freeSlots(ctx, row, cfg, svc, todayIn(cfg.tz), 7)
  return { service: svc, timezone: cfg.tz, days: days.map((d) => ({ date: d.date, day: dayLabel(d.date, 'it'), slots: d.slots })) }
}

/** Owner cancels from the app: same as the visitor's cancellation, logged with source 'owner'. */
export async function ownerCancel(sb: any, client: any, row: ActionRow, bookingId: string) {
  const cfg = settings(row, client)
  const { data: b } = await sb.from('wa_bookings').select('*').eq('id', bookingId).eq('action_id', row.id).maybeSingle()
  if (!b) throw Object.assign(new Error('Prenotazione non trovata'), { status: 404 })
  if (b.status !== 'confirmed') return { ok: true, already: true }
  await sb.from('wa_bookings').update({ status: 'cancelled', cancelled_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('id', b.id)
  let warning: string | null = null
  if (b.calendar_event_id) {
    try { await deleteEvent(cfg.calendarId, b.calendar_event_id) }
    catch (e) { warning = `L'evento nel calendario non è stato cancellato: toglilo a mano (${(e as Error).message}).` }
  }
  // the customer hears it from the business, in the language of the booking's conversation when known
  let lang = langOf(null, client)
  if (b.run_id) {
    const { data: r } = await sb.from('wa_action_runs').select('input').eq('id', b.run_id).maybeSingle()
    lang = langOf(r?.input?.language, client)
  }
  emit(sb, client, 'booking.cancelled', bookingEvent(b, { cancelled_by: 'owner' }))
  const mailed = await mailCustomer('cancelled', b, client, row.config, lang, { byOwner: true }).catch((e) => { console.error('booking mail', e.message); return false })
  await sb.from('wa_action_runs').insert({
    client_id: client.id, action_id: row.id, kind: 'booking', operation: 'cancel', conversation_id: b.conversation_id, status: 'done', source: 'owner',
    summary: { title: 'Cancellata dal titolare', lines: [b.service_name, bookingView(b, cfg.tz, 'it').when, `Codice ${b.code}`] },
    input: { booking_id: b.id, code: b.code }, result: { booking_id: b.id, ...(warning ? { warning } : {}) },
    customer_name: b.customer_name, customer_contact: b.customer_contact, decided_at: new Date().toISOString(), finished_at: new Date().toISOString(),
  })
  return { ok: true, warning, customer_mailed: mailed }
}
