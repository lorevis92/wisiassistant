// deno-lint-ignore-file no-explicit-any
import { appUrl, fromAddress } from '../brand.ts'
import { emailStatus, sendEmail, type EmailAttachment } from '../common.ts'
import { escHtml } from '../email.ts'
import { localParts, zonedToUtc } from './time.ts'

/**
 * Booking emails in the business's name (white label): confirmation, move and cancellation to the customer, and the
 * notifications to the owner. Nothing in them names or links the platform: no platform logo, footer or link; the owner's
 * notification carries a button to the app only for recipients with an account in the client's organisation.
 *
 *  - Sender: "<business name>" <platform address>. The name is wa_actions.config.mail.from_name (default: the client's
 *    name); the address is REPORT_FROM_EMAIL's (fromAddress), the only domain verified on Resend.
 *  - Replies: the customer's go to config.mail.reply_to (default: the notification email, then the escalation email);
 *    the owner's answers to a notification go to the customer, when the customer left an email.
 *  - Look: the business's logo (wa_clients.report_brand: the client's logo) and colour (report_brand.color, else the
 *    widget colour), name as a monogram when there is no logo; button and link colours are chosen to stay readable.
 *  - The customer's email has service, date, time, code, how to move or cancel, and an .ics file for the calendar.
 *
 * Own domain (future, not built): config.mail.sender = { kind: 'own_domain', domain, address, status }. senderFor() is
 * the one place that picks the address: once a domain is verified on the email provider it returns that address
 * instead of the platform's. Today it always answers kind 'platform'.
 */

// ------------------------------------------------------------------ settings
const isEmail = (v: unknown) => /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$/.test(String(v || '').trim())
const emails = (v: unknown) => String(v || '').split(/[,;\s]+/).map((x) => x.trim()).filter(isEmail)
/** A name safe in a From header: no quotes, angle brackets or line breaks. */
const headerName = (v: unknown) => String(v || '').replace(/[\r\n"<>\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 70)

export type MailSettings = { fromName: string; replyTo: string[]; notifyTo: string[] }
export function mailSettings(client: any, config: any = {}): MailSettings {
  const m = config?.mail || {}
  const notifyTo = emails(config?.notify_email || client?.escalation_email)
  return {
    fromName: headerName(m.from_name) || headerName(client?.name) || 'Prenotazioni',
    replyTo: emails(m.reply_to).length ? emails(m.reply_to) : notifyTo,
    notifyTo,
  }
}

export type Sender = { kind: 'platform' | 'own_domain'; from: string; name: string; address: string }
/** Who the email comes from. Only the platform address exists today (see the note above for the own domain). */
export function senderFor(client: any, config: any = {}): Sender {
  const name = mailSettings(client, config).fromName
  const address = fromAddress()
  return { kind: 'platform', name, address, from: `"${name}" <${address}>` }
}

// ------------------------------------------------------------------ look
type Look = { name: string; logoUrl: string | null; accent: string; onAccent: string; link: string }
const HEX = /^#[0-9a-f]{6}$/i
const PLATFORM_DEFAULTS = new Set(['#1D1D1F', '#22E6D6']) // the widget colour nobody chose: neutral ink then
function lum(hex: string) {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
}
const contrast = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05) }
const INK = '#1D1D1F'

export function businessLook(client: any, config: any = {}): Look {
  const rb = client?.report_brand || {}
  const first = Array.isArray(rb.logos) ? (rb.logos.find((l: any) => l?.role === 'client' && l.url) || rb.logos.find((l: any) => l?.url && l.role !== 'manager')) : null
  const logo = typeof rb.logo_url === 'string' && rb.logo_url ? rb.logo_url : first?.url || null
  const w = String(client?.widget?.color || '').toUpperCase()
  const accent = HEX.test(String(rb.color || '')) ? String(rb.color).toUpperCase() : HEX.test(w) && !PLATFORM_DEFAULTS.has(w) ? w : INK
  return {
    name: mailSettings(client, config).fromName,
    logoUrl: logo && /^https:\/\//i.test(logo) ? logo : null,
    accent,
    // text on the accent: white when it reads (4.5:1), otherwise ink
    onAccent: contrast(accent, '#FFFFFF') >= 4.5 ? '#FFFFFF' : INK,
    // links on white: the accent when it reads, otherwise ink
    link: contrast(accent, '#FFFFFF') >= 4.5 ? accent : INK,
  }
}

// ------------------------------------------------------------------ layout
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"
const G = { page: '#F5F5F7', card: '#FFFFFF', border: '#E8E8ED', heading: INK, text: '#424245', muted: '#6E6E73', soft: '#F5F5F7' }

export type BizMail = {
  preheader?: string
  title: string
  intro?: string
  /** label / value rows (service, date, time…) */
  details?: [string, string][]
  /** a code shown big, with its label */
  code?: { label: string; value: string }
  /** plain paragraphs after the details */
  paras?: string[]
  button?: { label: string; url: string }
  /** small grey line at the bottom (why this email) */
  footer?: string
  lang?: string
}

export function bizHtml(m: BizMail, look: Look) {
  const e = escHtml
  const initial = (look.name.match(/[\p{L}\p{N}]/u)?.[0] || '•').toUpperCase()
  const header = look.logoUrl
    ? `<img src="${e(look.logoUrl)}" alt="${e(look.name)}" height="40" style="display:block;height:40px;width:auto;max-width:220px;border:0;font-family:${FONT};font-size:16px;font-weight:600;line-height:40px;color:${G.heading}">`
    : `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
<td width="40" height="40" align="center" valign="middle" bgcolor="${look.accent}" style="width:40px;height:40px;border-radius:12px;background-color:${look.accent};font-family:${FONT};font-size:19px;font-weight:700;line-height:40px;color:${look.onAccent}">${e(initial)}</td>
<td style="padding-left:12px;font-family:${FONT};font-size:16px;font-weight:600;color:${G.heading}">${e(look.name)}</td></tr></table>`
  const details = m.details?.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 18px;border:1px solid ${G.border};border-radius:14px">
${m.details.map(([k, v], i) => `<tr><td style="padding:12px 16px;${i ? `border-top:1px solid ${G.border};` : ''}font-family:${FONT};font-size:13px;color:${G.muted};width:34%;vertical-align:top">${e(k)}</td><td style="padding:12px 16px;${i ? `border-top:1px solid ${G.border};` : ''}font-family:${FONT};font-size:15px;font-weight:600;color:${G.heading}">${e(v)}</td></tr>`).join('\n')}
</table>` : ''
  const code = m.code
    ? `<p style="margin:0 0 6px;font-family:${FONT};font-size:13px;color:${G.muted}">${e(m.code.label)}</p>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 18px"><tr><td style="padding:10px 18px;border-radius:12px;background-color:${G.soft};border:1px solid ${G.border};font-family:'SFMono-Regular',Menlo,Consolas,monospace;font-size:22px;font-weight:700;letter-spacing:4px;color:${G.heading}">${e(m.code.value)}</td></tr></table>` : ''
  const para = (t: string) => `<p style="margin:0 0 14px;font-family:${FONT};font-size:15px;line-height:1.6;color:${G.text}">${e(t)}</p>`
  const btn = m.button
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 16px"><tr><td align="center" bgcolor="${look.accent}" style="border-radius:980px;background-color:${look.accent}">
<a href="${e(m.button.url)}" target="_blank" style="display:inline-block;padding:12px 24px;font-family:${FONT};font-size:15px;font-weight:600;line-height:1.2;color:${look.onAccent};text-decoration:none;border-radius:980px">${e(m.button.label)}</a></td></tr></table>
<p style="margin:0 0 14px;font-family:${FONT};font-size:12px;line-height:1.5;color:${G.muted};word-break:break-all"><a href="${e(m.button.url)}" style="color:${look.link}">${e(m.button.url)}</a></p>` : ''
  const pre = m.preheader ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${e(m.preheader)}&#8199;&#847;&#8199;&#847;</div>` : ''
  return `<!doctype html>
<html lang="${e(m.lang || 'it')}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"><title>${e(m.title)}</title></head>
<body style="margin:0;padding:0;background-color:${G.page}">${pre}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${G.page}" style="background-color:${G.page}"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;width:100%">
<tr><td bgcolor="${G.card}" style="background-color:${G.card};border:1px solid ${G.border};border-radius:22px;overflow:hidden">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
<tr><td height="4" bgcolor="${look.accent}" style="height:4px;line-height:4px;font-size:0;background-color:${look.accent}">&nbsp;</td></tr>
<tr><td style="padding:26px 30px 0">${header}</td></tr>
<tr><td style="padding:22px 30px 14px">
<h1 style="margin:0 0 14px;font-family:${FONT};font-size:22px;line-height:1.3;font-weight:700;letter-spacing:-0.3px;color:${G.heading}">${e(m.title)}</h1>
${m.intro ? para(m.intro) : ''}
${details}
${code}
${(m.paras || []).filter(Boolean).map(para).join('\n')}
${btn}
</td></tr></table></td></tr>
${m.footer ? `<tr><td style="padding:16px 10px 0;font-family:${FONT};font-size:12px;line-height:1.55;color:${G.muted};text-align:center">${e(m.footer)}</td></tr>` : ''}
</table></td></tr></table>
</body></html>`
}

export function bizText(m: BizMail, look: Look) {
  return [
    look.name, '', m.title, '',
    m.intro || '',
    ...(m.details || []).map(([k, v]) => `${k}: ${v}`),
    m.code ? `${m.code.label}: ${m.code.value}` : '',
    '', ...(m.paras || []).filter(Boolean).flatMap((x) => [x, '']),
    m.button ? `${m.button.label}: ${m.button.url}` : '',
    m.footer ? `\n${m.footer}` : '',
  ].filter((x, i, a) => !(x === '' && a[i - 1] === '')).join('\n').trim()
}

// ------------------------------------------------------------------ calendar file (.ics)
const icsEsc = (s: string) => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n')
const icsTime = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
/** Lines longer than 75 bytes folded as RFC 5545 asks. */
function fold(line: string) {
  const bytes = new TextEncoder()
  if (bytes.encode(line).length <= 75) return line
  const out: string[] = []
  let cur = ''
  for (const ch of line) {
    if (bytes.encode(cur + ch).length > (out.length ? 74 : 75)) { out.push(cur); cur = '' }
    cur += ch
  }
  out.push(cur)
  return out.join('\r\n ')
}
/** The appointment as a calendar file: PUBLISH to add or update it (same UID, higher SEQUENCE), CANCEL to remove it. */
export function bookingIcs(b: any, look: Look, opts: { method: 'PUBLISH' | 'CANCEL'; summary: string; description: string }) {
  const seq = Math.max(0, Math.floor((Date.parse(b.updated_at || b.created_at || '') || 0) / 1000) - 1_700_000_000)
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', `PRODID:-//${icsEsc(look.name)}//Prenotazioni//IT`, 'CALSCALE:GREGORIAN', `METHOD:${opts.method}`,
    'BEGIN:VEVENT',
    `UID:${b.id}@booking`,
    `SEQUENCE:${seq}`,
    `DTSTAMP:${icsTime(Date.now())}`,
    `DTSTART:${icsTime(Date.parse(b.start_at))}`,
    `DTEND:${icsTime(Date.parse(b.end_at))}`,
    `SUMMARY:${icsEsc(opts.summary)}`,
    `DESCRIPTION:${icsEsc(opts.description)}`,
    `STATUS:${opts.method === 'CANCEL' ? 'CANCELLED' : 'CONFIRMED'}`,
    'TRANSP:OPAQUE',
    ...(opts.method === 'CANCEL' ? [] : ['BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsEsc(opts.summary)}`, 'TRIGGER:-PT2H', 'END:VALARM']),
    'END:VEVENT', 'END:VCALENDAR',
  ]
  return new TextEncoder().encode(lines.map(fold).join('\r\n') + '\r\n')
}

// ------------------------------------------------------------------ customer emails
export type CustomerKind = 'booked' | 'moved' | 'cancelled'
const LOCALE: Record<string, string> = { it: 'it-IT', en: 'en-GB', de: 'de-DE', fr: 'fr-FR' }
const CM: Record<string, Record<string, (...a: any[]) => string>> = {
  it: {
    s_booked: (s, d) => `Prenotazione confermata: ${s}, ${d}`, s_moved: (s, d) => `Appuntamento spostato: ${s}, ${d}`, s_cancelled: (s, d) => `Appuntamento cancellato: ${s}, ${d}`,
    t_booked: () => 'La tua prenotazione è confermata', t_moved: () => 'Il tuo appuntamento è stato spostato', t_cancelled: () => 'Il tuo appuntamento è cancellato',
    hi: (n) => (n ? `Ciao ${n},` : 'Ciao,'),
    i_booked: (b) => `ecco il riepilogo del tuo appuntamento da ${b}.`, i_moved: (b) => `il tuo appuntamento da ${b} ha un nuovo orario.`, i_cancelled: (b) => `il tuo appuntamento da ${b} è stato cancellato.`,
    service: () => 'Servizio', date: () => 'Data', time: () => 'Ora', code: () => 'Codice della prenotazione',
    how: (reply) => `Per spostarla o cancellarla ${reply ? 'rispondi a questa email oppure ' : ''}scrivi all’assistente sul nostro sito indicando il codice della prenotazione.`,
    ics: () => 'In allegato trovi il file per aggiungere l’appuntamento al tuo calendario.',
    ics_cancel: () => 'Se l’avevi aggiunto al calendario, apri l’allegato per toglierlo.',
    again: (reply) => `Se vuoi un nuovo appuntamento ${reply ? 'rispondi a questa email oppure ' : ''}scrivi all’assistente sul nostro sito.`,
    footer: (b) => `${b} · Hai ricevuto questa email per una prenotazione fatta con questo indirizzo.`,
    owner_cancelled: (b) => `${b} ha dovuto cancellare il tuo appuntamento. Ci scusiamo per l’inconveniente.`,
  },
  en: {
    s_booked: (s, d) => `Booking confirmed: ${s}, ${d}`, s_moved: (s, d) => `Appointment moved: ${s}, ${d}`, s_cancelled: (s, d) => `Appointment cancelled: ${s}, ${d}`,
    t_booked: () => 'Your booking is confirmed', t_moved: () => 'Your appointment has been moved', t_cancelled: () => 'Your appointment is cancelled',
    hi: (n) => (n ? `Hi ${n},` : 'Hi,'),
    i_booked: (b) => `here is the summary of your appointment at ${b}.`, i_moved: (b) => `your appointment at ${b} has a new time.`, i_cancelled: (b) => `your appointment at ${b} has been cancelled.`,
    service: () => 'Service', date: () => 'Date', time: () => 'Time', code: () => 'Booking code',
    how: (reply) => `To move or cancel it, ${reply ? 'reply to this email or ' : ''}write to the assistant on our website with your booking code.`,
    ics: () => 'The attached file adds the appointment to your calendar.',
    ics_cancel: () => 'If you added it to your calendar, open the attachment to remove it.',
    again: (reply) => `For a new appointment, ${reply ? 'reply to this email or ' : ''}write to the assistant on our website.`,
    footer: (b) => `${b} · You received this email for a booking made with this address.`,
    owner_cancelled: (b) => `${b} had to cancel your appointment. We apologise for the inconvenience.`,
  },
  de: {
    s_booked: (s, d) => `Buchung bestätigt: ${s}, ${d}`, s_moved: (s, d) => `Termin verschoben: ${s}, ${d}`, s_cancelled: (s, d) => `Termin abgesagt: ${s}, ${d}`,
    t_booked: () => 'Deine Buchung ist bestätigt', t_moved: () => 'Dein Termin wurde verschoben', t_cancelled: () => 'Dein Termin ist abgesagt',
    hi: (n) => (n ? `Hallo ${n},` : 'Hallo,'),
    i_booked: (b) => `hier ist die Übersicht deines Termins bei ${b}.`, i_moved: (b) => `dein Termin bei ${b} hat eine neue Uhrzeit.`, i_cancelled: (b) => `dein Termin bei ${b} wurde abgesagt.`,
    service: () => 'Leistung', date: () => 'Datum', time: () => 'Uhrzeit', code: () => 'Buchungscode',
    how: (reply) => `Um ihn zu verschieben oder abzusagen, ${reply ? 'antworte auf diese E-Mail oder ' : ''}schreib dem Assistenten auf unserer Website mit deinem Buchungscode.`,
    ics: () => 'Mit der angehängten Datei fügst du den Termin deinem Kalender hinzu.',
    ics_cancel: () => 'Wenn du ihn in deinen Kalender eingetragen hast, öffne den Anhang, um ihn zu entfernen.',
    again: (reply) => `Für einen neuen Termin ${reply ? 'antworte auf diese E-Mail oder ' : ''}schreib dem Assistenten auf unserer Website.`,
    footer: (b) => `${b} · Du erhältst diese E-Mail wegen einer Buchung mit dieser Adresse.`,
    owner_cancelled: (b) => `${b} musste deinen Termin leider absagen. Entschuldige die Unannehmlichkeiten.`,
  },
  fr: {
    s_booked: (s, d) => `Réservation confirmée : ${s}, ${d}`, s_moved: (s, d) => `Rendez-vous déplacé : ${s}, ${d}`, s_cancelled: (s, d) => `Rendez-vous annulé : ${s}, ${d}`,
    t_booked: () => 'Ta réservation est confirmée', t_moved: () => 'Ton rendez-vous a été déplacé', t_cancelled: () => 'Ton rendez-vous est annulé',
    hi: (n) => (n ? `Bonjour ${n},` : 'Bonjour,'),
    i_booked: (b) => `voici le récapitulatif de ton rendez-vous chez ${b}.`, i_moved: (b) => `ton rendez-vous chez ${b} a un nouvel horaire.`, i_cancelled: (b) => `ton rendez-vous chez ${b} a été annulé.`,
    service: () => 'Prestation', date: () => 'Date', time: () => 'Heure', code: () => 'Code de réservation',
    how: (reply) => `Pour le déplacer ou l’annuler, ${reply ? 'réponds à cet e-mail ou ' : ''}écris à l’assistant sur notre site avec ton code de réservation.`,
    ics: () => 'Le fichier joint ajoute le rendez-vous à ton calendrier.',
    ics_cancel: () => 'Si tu l’avais ajouté à ton calendrier, ouvre la pièce jointe pour le retirer.',
    again: (reply) => `Pour un nouveau rendez-vous, ${reply ? 'réponds à cet e-mail ou ' : ''}écris à l’assistant sur notre site.`,
    footer: (b) => `${b} · Tu as reçu cet e-mail pour une réservation faite avec cette adresse.`,
    owner_cancelled: (b) => `${b} a dû annuler ton rendez-vous. Nous nous excusons pour la gêne occasionnée.`,
  },
}
const CMT = (lang: string) => CM[lang] || CM.it
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** Date and time of a booking in the business's time zone: "sabato 20 dicembre 2026", "11:00–11:30". */
function dateTime(b: any, lang: string) {
  const tz = b.timezone || 'Europe/Rome'
  const s = Date.parse(b.start_at), e = Date.parse(b.end_at)
  const date = new Intl.DateTimeFormat(LOCALE[lang] || 'it-IT', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(s))
  return { date: cap(date), short: localParts(s, tz).ymd, time: `${localParts(s, tz).hm}–${localParts(e, tz).hm}` }
}

/** The customer's email for a booking (built, not sent): used by the sending and by the preview in the app. */
export function customerMail(kind: CustomerKind, b: any, client: any, config: any, lang: string, opts: { byOwner?: boolean } = {}) {
  const L = CMT(lang)
  const look = businessLook(client, config)
  const ms = mailSettings(client, config)
  const reply = ms.replyTo.length > 0
  const dt = dateTime(b, lang)
  const name = String(b.customer_name || '').trim().split(/\s+/)[0] || ''
  const intro = `${L.hi(name)} ${kind === 'cancelled' && opts.byOwner ? L.owner_cancelled(look.name).replace(/^./, (c) => c.toLowerCase()) : L[`i_${kind}`](look.name)}`
  const mail: BizMail = {
    lang,
    preheader: L[`s_${kind}`](b.service_name, dt.date),
    title: L[`t_${kind}`](),
    intro,
    details: [[L.service(), b.service_name], [L.date(), dt.date], [L.time(), dt.time]],
    code: kind === 'cancelled' ? undefined : { label: L.code(), value: b.code },
    paras: kind === 'cancelled' ? [L.again(reply), L.ics_cancel()] : [L.how(reply), L.ics()],
    footer: L.footer(look.name),
  }
  if (kind === 'cancelled') mail.details!.push([L.code(), b.code])
  const ics = bookingIcs(b, look, {
    method: kind === 'cancelled' ? 'CANCEL' : 'PUBLISH',
    summary: `${b.service_name} · ${look.name}`,
    description: `${L.service()}: ${b.service_name}\n${L.code()}: ${b.code}\n${L.how(false)}`,
  })
  return {
    subject: L[`s_${kind}`](b.service_name, dt.date),
    html: bizHtml(mail, look), text: bizText(mail, look),
    attachments: [{ filename: kind === 'cancelled' ? 'annullamento.ics' : 'appuntamento.ics', content: ics, contentType: `text/calendar; charset=utf-8; method=${kind === 'cancelled' ? 'CANCEL' : 'PUBLISH'}` }] as EmailAttachment[],
    look,
  }
}

/** Sends the customer's email when the contact is an email and sending is set up. True when sent. */
export async function mailCustomer(kind: CustomerKind, b: any, client: any, config: any, lang: string, opts: { byOwner?: boolean } = {}) {
  if (!isEmail(b?.customer_contact) || !emailStatus().configured) return false
  const m = customerMail(kind, b, client, config, lang, opts)
  const ms = mailSettings(client, config)
  await sendEmail([String(b.customer_contact).trim()], m.subject, m.html, m.text, m.attachments, { from: senderFor(client, config).from, replyTo: ms.replyTo })
  return true
}

// ------------------------------------------------------------------ owner notifications
export type OwnerNotice = { subject: string; title: string; lines: string[]; replyTo?: string | null }

/** The owner's notification (built, not sent). withButton: the recipient has an account in the organisation. */
export function ownerMail(n: OwnerNotice, client: any, config: any, withButton: boolean) {
  const look = businessLook(client, config)
  const customer = isEmail(n.replyTo) ? String(n.replyTo).trim() : ''
  const app = appUrl()
  const mail: BizMail = {
    preheader: n.title,
    title: n.title,
    paras: [...n.lines.filter(Boolean), customer ? `Rispondi a questa email per scrivere direttamente al cliente (${customer}).` : ''],
    button: withButton && app ? { label: 'Apri le prenotazioni', url: `${app}/clients/${client.id}/integrations/google-calendar` } : undefined,
    footer: `Ricevi questa email perché è l’indirizzo per le notifiche delle prenotazioni di ${look.name}.`,
  }
  return { subject: `[${look.name}] ${n.subject}`, html: bizHtml(mail, look), text: bizText(mail, look), customer }
}

/** Addresses (lower case) of people with an account in the client's organisation. */
async function orgAccounts(sb: any, client: any): Promise<Set<string>> {
  if (!client?.org_id) return new Set()
  const { data } = await sb.from('wa_org_members').select('email').eq('org_id', client.org_id)
  return new Set((data || []).map((r: any) => String(r.email || '').trim().toLowerCase()).filter(Boolean))
}

/** Sends the owner's notification: recipients with an account get the version with the button, the others without. */
export async function notifyOwnerMail(sb: any, client: any, config: any, n: OwnerNotice) {
  const to = mailSettings(client, config).notifyTo
  if (!to.length || !emailStatus().configured) return
  const members = await orgAccounts(sb, client).catch(() => new Set<string>())
  const groups = [to.filter((x) => members.has(x.toLowerCase())), to.filter((x) => !members.has(x.toLowerCase()))]
  const from = senderFor(client, config).from
  for (const [i, list] of groups.entries()) {
    if (!list.length) continue
    const m = ownerMail(n, client, config, i === 0)
    await sendEmail(list, m.subject, m.html, m.text, [], { from, replyTo: m.customer ? [m.customer] : [] })
  }
}

// ------------------------------------------------------------------ preview and test (Integrazioni › Google Calendar)
/** A made-up booking for the preview: the first service, tomorrow at 10:00 in the business's time zone. */
export function sampleBooking(config: any, tz: string) {
  const svc = (Array.isArray(config?.services) && config.services[0]) || { name: 'Taglio e piega', minutes: 45 }
  const ymd = localParts(Date.now() + 86_400_000, tz).ymd
  const start = zonedToUtc(ymd, '10:00', tz) ?? Date.now() + 86_400_000
  return {
    id: '00000000-0000-4000-8000-000000000000', code: 'AB12CD', service_name: String(svc.name || 'Servizio'),
    start_at: new Date(start).toISOString(), end_at: new Date(start + (Number(svc.minutes) || 30) * 60_000).toISOString(),
    timezone: tz, customer_name: 'Maria Rossi', customer_contact: 'maria.rossi@example.com', created_at: new Date().toISOString(),
  }
}
