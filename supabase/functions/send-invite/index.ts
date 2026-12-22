// deno-lint-ignore-file no-explicit-any
import { admin, json, err, CORS, getUser, userClient, sendEmail } from '../_shared/common.ts'
import { emailHtml, emailText, escHtml, p, type EmailParts } from '../_shared/email.ts'
import { appUrl } from '../_shared/brand.ts'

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
 * Security: the caller must see the invite through RLS (org owner/admin, or the collaborator who created it) and the
 * token must match the stored hash (only who just created / renewed it has it). Links are built server side.
 */
async function sha256(s: string) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('')
}
const hasResend = () => !!Deno.env.get('RESEND_API_KEY')

/** Team invitation email (same layout as the Supabase Auth templates in docs/email-templates). */
function inviteEmail(org: string, role: string, link: string, expires: string, existing: boolean): EmailParts {
  return {
    preheader: `Entra nel team di ${org} su WiSiAgent.`,
    title: `Ti hanno invitato in ${org}`,
    body: [
      p(`Ciao, sei stato invitato a entrare in <b style="color:#1D1D1F">${escHtml(org)}</b> su WiSiAgent come <b style="color:#1D1D1F">${escHtml(role)}</b>.`),
      p(existing
        ? 'Accedi con il tuo account: trovi l’invito nella pagina iniziale, da accettare o rifiutare. Oppure apri il pulsante qui sotto.'
        : 'Crea il tuo account con questo indirizzo email: appena confermato, entri nel team.'),
    ],
    button: { label: 'Apri l’invito', url: escHtml(link) },
    note: `L’invito scade il ${escHtml(expires)}.`,
    footer: 'Hai ricevuto questa email perché qualcuno ti ha invitato su WiSiAgent. Se non te lo aspettavi, puoi ignorarla.',
  }
}

/** "Your place is ready" email for the waiting list. */
function waitlistEmail(link: string, expires: string, existing: boolean): EmailParts {
  return {
    preheader: 'Il tuo posto su WiSiAgent è pronto.',
    title: 'Il tuo posto è pronto',
    body: [
      p('Ciao, grazie per l’attesa: puoi entrare in WiSiAgent e creare il tuo assistente.'),
      p(existing
        ? 'Accedi con il tuo account: nella pagina iniziale trovi “Crea la tua organizzazione”.'
        : 'Crea il tuo account con questo indirizzo email. Dopo la conferma, crei la tua organizzazione e il primo assistente.'),
    ],
    button: { label: existing ? 'Accedi a WiSiAgent' : 'Crea il tuo account', url: escHtml(link) },
    note: `Il link vale fino al ${escHtml(expires)}.`,
    footer: 'Hai ricevuto questa email perché ti sei messo in lista d’attesa su WiSiAgent. Se non sei stato tu, puoi ignorarla.',
  }
}

async function sendWaitlist(req: Request, b: any) {
  const { data: isAdmin } = await userClient(req).rpc('wa_is_admin')
  if (isAdmin !== true) return err('Solo per gli amministratori di WiSiAgent', 403)
  const sb = admin()
  const { data: w } = await sb.from('wa_waitlist').select('id,email,invite_token_hash,invite_expires_at,invite_target_existed').eq('id', b.id).maybeSingle()
  if (!w || !w.invite_token_hash) return err('Richiesta non trovata', 404)
  if (new Date(w.invite_expires_at) <= new Date()) return err('Invito scaduto: crealo di nuovo', 400)
  if (typeof b.token !== 'string' || (await sha256(b.token)) !== w.invite_token_hash) return err('Link non valido', 403)
  const origin = req.headers.get('Origin') || ''
  const base = (appUrl() || (/^https?:\/\/[^\s/]+$/i.test(origin) ? origin : '')).replace(/\/+$/, '')
  const existing = w.invite_target_existed === true
  const link = existing ? `${base}/login` : `${base}/signup?invito=${b.token}`
  const expires = new Date(w.invite_expires_at).toLocaleDateString('it-CH')
  const record = (patch: Record<string, unknown>) => sb.from('wa_waitlist').update(patch).eq('id', w.id)
  try {
    if (hasResend()) {
      const mail = waitlistEmail(link, expires, existing)
      await sendEmail([w.email], 'Il tuo posto su WiSiAgent è pronto', emailHtml(mail), emailText(mail))
      await record({ invite_sent_at: new Date().toISOString(), invite_channel: 'resend', invite_error: null })
      return json({ sent: true, channel: 'resend' })
    }
    if (!existing) {
      const { error } = await sb.auth.admin.inviteUserByEmail(w.email, { redirectTo: base ? `${base}/welcome` : undefined, data: { invited_by_app: 'sardesk' /* internal tag, kept as it was */, waitlist: true } })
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
  const role = inv.role === 'admin' ? 'amministratore' : 'collaboratore'
  const expires = new Date(inv.expires_at).toLocaleDateString('it-CH')
  const link = `${base}/invite/${b.token}`
  const sb = admin()
  const record = (patch: Record<string, unknown>) => sb.from('wa_invites').update(patch).eq('id', inv.id)

  const viaResend = async (existing: boolean) => {
    const mail = inviteEmail(org, role, link, expires, existing)
    await sendEmail([inv.email], `Invito a ${org} su WiSiAgent`, emailHtml(mail), emailText(mail))
    await record({ email_sent_at: new Date().toISOString(), email_channel: 'resend', email_error: null })
    return json({ sent: true, channel: 'resend', in_app: existing, resend: true })
  }

  try {
    if (inv.target_existed === false) {
      // new account: Supabase Auth invitation email (template "Invite user" of the project)
      const { error } = await sb.auth.admin.inviteUserByEmail(inv.email, {
        redirectTo: base ? `${base}/welcome` : undefined,
        data: { invited_by_app: 'sardesk' /* internal tag, kept as it was */ },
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
