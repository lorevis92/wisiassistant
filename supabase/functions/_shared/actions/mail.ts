// deno-lint-ignore-file no-explicit-any
import { appUrl, fromAddress } from '../brand.ts'
import { emailStatus, sendEmail, type EmailAttachment } from '../common.ts'
import { escHtml } from '../email.ts'
import { localeOf, pickLang, type Lang } from '../langs.ts'
import { assistantLang, tm } from '../mail-texts.ts'
import { byLanguage } from '../recipient-lang.ts'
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
 * Languages: every text is in ../mail-texts.ts. The customer reads the language of the conversation; the owner's
 * notification is written in each recipient's own language (their account's, otherwise the assistant's).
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
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** Date and time of a booking in the business's time zone: "sabato 20 dicembre 2026", "11:00–11:30". */
function dateTime(b: any, lang: string) {
  const tz = b.timezone || 'Europe/Rome'
  const s = Date.parse(b.start_at), e = Date.parse(b.end_at)
  const date = new Intl.DateTimeFormat(localeOf(lang), { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(s))
  return { date: cap(date), short: localParts(s, tz).ymd, time: `${localParts(s, tz).hm}–${localParts(e, tz).hm}` }
}

/** The customer's email for a booking (built, not sent): used by the sending and by the preview in the app. */
export function customerMail(kind: CustomerKind, b: any, client: any, config: any, language: string, opts: { byOwner?: boolean } = {}) {
  const lang = pickLang(language, assistantLang(client))
  const T = (k: string, v: Record<string, unknown> = {}) => tm(lang, k, v)
  const look = businessLook(client, config)
  const ms = mailSettings(client, config)
  const reply = ms.replyTo.length > 0
  const dt = dateTime(b, lang)
  const name = String(b.customer_name || '').trim().split(/\s+/)[0] || ''
  const business = look.name
  const lower = (x: string) => x.replace(/^./, (c) => c.toLowerCase())
  const intro = `${name ? T('bk_hi_name', { name }) : T('bk_hi')} ${kind === 'cancelled' && opts.byOwner ? lower(T('bk_i_owner_cancelled', { business })) : T(`bk_i_${kind}`, { business })}`
  const subject = T(`bk_s_${kind}`, { service: b.service_name, date: dt.date })
  const mail: BizMail = {
    lang,
    preheader: subject,
    title: T(`bk_t_${kind}`),
    intro,
    details: [[T('bk_service'), b.service_name], [T('bk_date'), dt.date], [T('bk_time'), dt.time]],
    code: kind === 'cancelled' ? undefined : { label: T('bk_code'), value: b.code },
    paras: kind === 'cancelled' ? [T(reply ? 'bk_again_reply' : 'bk_again'), T('bk_ics_cancel')] : [T(reply ? 'bk_how_reply' : 'bk_how'), T('bk_ics')],
    footer: T('bk_footer', { business }),
  }
  if (kind === 'cancelled') mail.details!.push([T('bk_code'), b.code])
  const ics = bookingIcs(b, look, {
    method: kind === 'cancelled' ? 'CANCEL' : 'PUBLISH',
    summary: `${b.service_name} · ${look.name}`,
    description: `${T('bk_service')}: ${b.service_name}\n${T('bk_code')}: ${b.code}\n${T('bk_how')}`,
  })
  return {
    subject,
    html: bizHtml(mail, look), text: bizText(mail, look),
    attachments: [{ filename: T(kind === 'cancelled' ? 'bk_file_cancelled' : 'bk_file_booked'), content: ics, contentType: `text/calendar; charset=utf-8; method=${kind === 'cancelled' ? 'CANCEL' : 'PUBLISH'}` }] as EmailAttachment[],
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
/**
 * A notification to the owner, written once and read in each recipient's language: a text is either a key of
 * mail-texts.ts with its values ({ k, v }; a value can depend on the language, e.g. a date) or a plain string that is
 * already in its final language (what the customer wrote, a summary shown in the chat).
 */
export type NoticeText = string | { k: string; v?: Record<string, unknown | ((lang: Lang) => string)> }
export type OwnerNotice = { subject: NoticeText; title: NoticeText; lines: NoticeText[]; replyTo?: string | null }
export const nt = (k: string, v?: Record<string, unknown | ((lang: Lang) => string)>): NoticeText => ({ k, v })
export function noticeText(x: NoticeText | null | undefined, lang: Lang): string {
  if (!x) return ''
  if (typeof x === 'string') return x
  const v: Record<string, unknown> = {}
  for (const [k, val] of Object.entries(x.v || {})) v[k] = typeof val === 'function' ? (val as (l: Lang) => string)(lang) : val
  return tm(lang, x.k, v)
}

/** The owner's notification (built, not sent) in `lang`. withButton: the recipient has an account in the organisation. */
export function ownerMail(n: OwnerNotice, client: any, config: any, withButton: boolean, lang: Lang = assistantLang(client)) {
  const look = businessLook(client, config)
  const customer = isEmail(n.replyTo) ? String(n.replyTo).trim() : ''
  const app = appUrl()
  const title = noticeText(n.title, lang)
  const mail: BizMail = {
    lang,
    preheader: title,
    title,
    paras: [...n.lines.map((l) => noticeText(l, lang)).filter(Boolean), customer ? tm(lang, 'own_reply', { customer }) : ''],
    button: withButton && app ? { label: tm(lang, 'own_btn'), url: `${app}/clients/${client.id}/integrations/google-calendar` } : undefined,
    footer: tm(lang, 'own_footer', { business: look.name }),
  }
  return { subject: `[${look.name}] ${noticeText(n.subject, lang)}`, html: bizHtml(mail, look), text: bizText(mail, look), customer }
}

/** Addresses (lower case) of people with an account in the client's organisation. */
async function orgAccounts(sb: any, client: any): Promise<Set<string>> {
  if (!client?.org_id) return new Set()
  const { data } = await sb.from('wa_org_members').select('email').eq('org_id', client.org_id)
  return new Set((data || []).map((r: any) => String(r.email || '').trim().toLowerCase()).filter(Boolean))
}

/** Sends the owner's notification in each recipient's language: those with an account get the button, the others not. */
export async function notifyOwnerMail(sb: any, client: any, config: any, n: OwnerNotice) {
  const to = mailSettings(client, config).notifyTo
  if (!to.length || !emailStatus().configured) return
  const members = await orgAccounts(sb, client).catch(() => new Set<string>())
  const from = senderFor(client, config).from
  // one email per language (the recipient's account, otherwise the assistant's) and per button / no button
  for (const [lang, list] of await byLanguage(sb, to, assistantLang(client)).catch(() => [[assistantLang(client), to]] as [Lang, string[]][])) {
    const groups = [list.filter((x) => members.has(x.toLowerCase())), list.filter((x) => !members.has(x.toLowerCase()))]
    for (const [i, part] of groups.entries()) {
      if (!part.length) continue
      const m = ownerMail(n, client, config, i === 0, lang)
      await sendEmail(part, m.subject, m.html, m.text, [], { from, replyTo: m.customer ? [m.customer] : [] })
    }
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
