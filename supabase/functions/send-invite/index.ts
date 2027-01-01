// deno-lint-ignore-file no-explicit-any
import { admin, json, err, CORS, getUser, userClient, sendEmail } from '../_shared/common.ts'
import { emailHtml, emailText, escHtml, p, type EmailParts } from '../_shared/email.ts'
import { appUrl } from '../_shared/brand.ts'
import { LEGACY_LANG, pickLang, type Lang } from '../_shared/langs.ts'
import { mailDate, tm } from '../_shared/mail-texts.ts'
import { accountLangs } from '../_shared/recipient-lang.ts'

/**
 * Delivers an invitation (migration 0007). The Team page calls it right after creating / renewing an invite.
 *
 *  { mode: 'status' }        → { resend: boolean }  (tells the invite dialog whether Resend is configured)
 *  { invite_id, token }      → sends the email:
 *     - no account for that email (target_existed = false): Supabase Auth invite (inviteUserByEmail, no setup needed).
 *       The person sets a password on /welcome; once the email is verified they join automatically (wa_claim_invites).
 *     - account already there (target_existed = true): email via Resend if configured; in any case the invite is shown
 *       in the app ("Inviti ricevuti") with Accept / Decline.
 *     If the Supabase invite fails (e.g. an unconfirmed account already exists) Resend is used when configured.
 *
 *  { mode: 'waitlist', id, token } → invitation for someone on the waiting list (migration 0035), platform admins only:
 *     - Resend configured: email with a link to /signup?invito=… (or to the sign-in page if the address already has an
 *       account; that account can now create its organization).
 *     - no Resend and no account yet: Supabase Auth invite (inviteUserByEmail → /welcome, then "Crea la tua
 *       organizzazione" on the home page).
 *     - otherwise not sent: the admin copies the link from the page.
 *
 * Language (migration 0041): a person who already has an account gets the email in their own language; a new person
 * gets the one chosen by who invites (b.lang, stored in wa_invites.lang; the dialog proposes the inviter's own), also
 * for the Supabase "Invite user" template (user_metadata.lang). The waiting list uses the browser language saved when
 * the person joined (wa_waitlist.lang); entries from before have none and get Italian.
 *
 * Security: the caller must see the invite through RLS (org owner/admin, or the collaborator who created it) and the
 * token must match the stored hash (only who just created / renewed it has it). Links are built server side.
 */
async function sha256(s: string) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('')
}
const hasResend = () => !!Deno.env.get('RESEND_API_KEY')

/** Team invitation email (same layout as the Supabase Auth templates in docs/email-templates). */
function inviteEmail(lang: Lang, org: string, role: string, link: string, expires: string, existing: boolean): EmailParts {
  const b = (s: string) => `<b style="color:#1D1D1F">${escHtml(s)}</b>`
  return {
    lang,
    preheader: tm(lang, 'team_pre', { org }),
    title: tm(lang, 'team_title', { org }),
    body: [
      p(tm(lang, 'team_p1', { org: b(org), role: b(role) })),
      p(tm(lang, existing ? 'team_p2_existing' : 'team_p2_new')),
    ],
    button: { label: tm(lang, 'team_btn'), url: escHtml(link) },
    note: escHtml(tm(lang, 'team_note', { date: expires })),
    footer: tm(lang, 'invite_footer'),
  }
}

/** "Your place is ready" email for the waiting list. */
function waitlistEmail(lang: Lang, link: string, expires: string, existing: boolean): EmailParts {
  return {
    lang,
    preheader: tm(lang, 'wait_pre'),
    title: tm(lang, 'wait_title'),
    body: [p(tm(lang, 'wait_p1')), p(tm(lang, existing ? 'wait_p2_existing' : 'wait_p2_new'))],
    button: { label: tm(lang, existing ? 'wait_btn_existing' : 'wait_btn_new'), url: escHtml(link) },
    note: escHtml(tm(lang, 'wait_note', { date: expires })),
    footer: tm(lang, 'wait_footer'),
  }
}

async function sendWaitlist(req: Request, b: any) {
  const { data: isAdmin } = await userClient(req).rpc('wa_is_admin')
  if (isAdmin !== true) return err('Solo per gli amministratori di WiSiAgent', 403)
  const sb = admin()
  let { data: w, error: we } = await sb.from('wa_waitlist').select('id,email,lang,invite_token_hash,invite_expires_at,invite_target_existed').eq('id', b.id).maybeSingle()
  if (we && /lang/.test(we.message)) ({ data: w } = await sb.from('wa_waitlist').select('id,email,invite_token_hash,invite_expires_at,invite_target_existed').eq('id', b.id).maybeSingle()) // before 0041
  if (!w || !w.invite_token_hash) return err('Richiesta non trovata', 404)
  if (new Date(w.invite_expires_at) <= new Date()) return err('Invito scaduto: crealo di nuovo', 400)
  if (typeof b.token !== 'string' || (await sha256(b.token)) !== w.invite_token_hash) return err('Link non valido', 403)
  const origin = req.headers.get('Origin') || ''
  const base = (appUrl() || (/^https?:\/\/[^\s/]+$/i.test(origin) ? origin : '')).replace(/\/+$/, '')
  const existing = w.invite_target_existed === true
  const link = existing ? `${base}/login` : `${base}/signup?invito=${b.token}`
  // an account keeps its own language; otherwise the browser's when they joined (Italian for older entries)
  const lang: Lang = (existing ? (await accountLangs(sb, [w.email])).get(String(w.email).toLowerCase()) : undefined) || pickLang((w as any).lang, LEGACY_LANG)
  const expires = mailDate(w.invite_expires_at, lang)
  const record = (patch: Record<string, unknown>) => sb.from('wa_waitlist').update(patch).eq('id', w.id)
  try {
    if (hasResend()) {
      const mail = waitlistEmail(lang, link, expires, existing)
      await sendEmail([w.email], tm(lang, 'wait_subject'), emailHtml(mail), emailText(mail))
      await record({ invite_sent_at: new Date().toISOString(), invite_channel: 'resend', invite_error: null })
      return json({ sent: true, channel: 'resend' })
    }
    if (!existing) {
      const { error } = await sb.auth.admin.inviteUserByEmail(w.email, { redirectTo: base ? `${base}/welcome` : undefined, data: { invited_by_app: 'sardesk' /* internal tag, kept as it was */, waitlist: true, lang } })
      if (!error) {
        await record({ invite_sent_at: new Date().toISOString(), invite_channel: 'supabase', invite_error: null })
        return json({ sent: true, channel: 'supabase' })
      }
      await record({ invite_error: error.message })
      return json({ sent: false, reason: error.message })
    }
    await record({ invite_error: 'Resend non configurato' })
    return json({ sent: false, reason: 'Resend non configurato' })
  } catch (e) {
    await record({ invite_error: (e as Error).message })
    return json({ sent: false, reason: (e as Error).message })
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  let b: any
  try { b = await req.json() } catch { return err('JSON non valido') }
  const user = await getUser(req)
  if (!user) return err('Non autorizzato', 401)
  if (b.mode === 'status') return json({ resend: hasResend() })
  if (b.mode === 'waitlist') return await sendWaitlist(req, b)

  const { data: inv } = await userClient(req).from('wa_invites')
    .select('id,email,role,token_hash,expires_at,accepted_at,revoked_at,declined_at,target_existed,org:wa_organizations(name)')
    .eq('id', b.invite_id).maybeSingle()
  if (!inv) return err('Invito non trovato', 404)
  if (inv.accepted_at || inv.revoked_at || inv.declined_at || new Date(inv.expires_at) <= new Date()) return err('Invito non più valido', 400)
  if (typeof b.token !== 'string' || (await sha256(b.token)) !== inv.token_hash) return err('Link non valido', 403)

  const origin = req.headers.get('Origin') || ''
  const base = (appUrl() || (/^https?:\/\/[^\s/]+$/i.test(origin) ? origin : '')).replace(/\/+$/, '')
  const org = (inv as any).org?.name || 'WiSiAgent'
  const link = `${base}/invite/${b.token}`
  const sb = admin()
  const record = (patch: Record<string, unknown>) => sb.from('wa_invites').update(patch).eq('id', inv.id)
  // the language chosen in the invite dialog (kept on the invite), Italian when none was given
  const chosen: Lang = pickLang(b.lang, LEGACY_LANG)
  if (b.lang) { const { error } = await record({ lang: chosen }); if (error && !/lang/.test(error.message)) console.warn('invite lang', error.message) }

  const viaResend = async (existing: boolean) => {
    const lang = (existing ? (await accountLangs(sb, [inv.email])).get(String(inv.email).toLowerCase()) : undefined) || chosen
    const role = tm(lang, inv.role === 'admin' ? 'role_admin' : 'role_member')
    const mail = inviteEmail(lang, org, role, link, mailDate(inv.expires_at, lang), existing)
    await sendEmail([inv.email], tm(lang, 'team_subject', { org }), emailHtml(mail), emailText(mail))
    await record({ email_sent_at: new Date().toISOString(), email_channel: 'resend', email_error: null })
    return json({ sent: true, channel: 'resend', in_app: existing, resend: true })
  }

  try {
    if (inv.target_existed === false) {
      // new account: Supabase Auth invitation email (template "Invite user" of the project)
      const { error } = await sb.auth.admin.inviteUserByEmail(inv.email, {
        redirectTo: base ? `${base}/welcome` : undefined,
        data: { invited_by_app: 'sardesk' /* internal tag, kept as it was */, lang: chosen },
      })
      if (!error) {
        await record({ email_sent_at: new Date().toISOString(), email_channel: 'supabase', email_error: null })
        return json({ sent: true, channel: 'supabase', in_app: false, resend: hasResend() })
      }
      console.warn('inviteUserByEmail failed:', error.message)
      if (hasResend()) return await viaResend(false)
      await record({ email_error: error.message })
      return json({ sent: false, channel: null, in_app: false, resend: false, reason: error.message })
    }
    // existing account: in-app notification is always there; email only with Resend
    if (hasResend()) return await viaResend(true)
    await record({ email_error: 'Resend non configurato' })
    return json({ sent: false, channel: null, in_app: true, resend: false, reason: 'Resend non configurato' })
  } catch (e) {
    await record({ email_error: (e as Error).message })
    return json({ sent: false, channel: null, in_app: inv.target_existed === true, resend: hasResend(), reason: (e as Error).message })
  }
})
