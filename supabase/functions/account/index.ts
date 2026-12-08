// deno-lint-ignore-file no-explicit-any
import { admin, json, err, CORS, getUser, userClient } from '../_shared/common.ts'

/**
 * Account and organization removal (migration 0014). Called by the app with the user's session.
 *
 *  { action: 'delete_account', confirm_email }
 *     Deletes the caller's account from Supabase Auth. The typed email must match the account's email.
 *     Blocked (409) when the caller is the owner of an organization (pass ownership or delete it first) or the last
 *     platform admin. Deleting the auth user removes, through the database constraints, every membership, client
 *     assignment and wa_admins row; pending invitations addressed to that email are revoked here.
 *
 *  { action: 'delete_org', org_id, confirm }
 *     Owner only, with the exact organization name: wa_delete_org() checks the rules and deletes clients (with
 *     documents, pages, conversations…), members, invites and the organization. Then the clients' files are removed
 *     from the wa-documents and wa-avatars buckets.
 *
 *  { action: 'delete_client', client_id, confirm }
 *     Owner or admin of the client's organization, with the exact client name: wa_delete_client() (migration 0034)
 *     deletes the client and everything about it (conversations, pages, documents, reports, portal…). Then its files
 *     are removed from the buckets and its Telegram bot stops sending messages here (webhook removed).
 */
const BUCKETS = ['wa-documents', 'wa-avatars']

async function removeClientFiles(clientIds: string[]) {
  let removed = 0, failed = 0
  for (const bucket of BUCKETS) {
    for (const id of clientIds) {
      for (let round = 0; round < 50; round++) {
        const { data, error } = await admin().storage.from(bucket).list(id, { limit: 1000 })
        if (error || !data?.length) { if (error) failed++; break }
        const paths = data.filter((f: any) => f.name).map((f: any) => `${id}/${f.name}`)
        if (!paths.length) break
        const { error: e2 } = await admin().storage.from(bucket).remove(paths)
        if (e2) { failed += paths.length; break }
        removed += paths.length
        if (data.length < 1000) break
      }
    }
  }
  return { removed, failed }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  let b: any
  try { b = await req.json() } catch { return err('JSON non valido') }
  const user = await getUser(req)
  if (!user) return err('Non autorizzato', 401)

  if (b.action === 'delete_account') {
    const email = String(user.email || '').trim().toLowerCase()
    if (!email || String(b.confirm_email || '').trim().toLowerCase() !== email) {
      return err('Per confermare scrivi esattamente la tua email', 400)
    }
    const { data: chk, error } = await admin().rpc('wa_account_deletion_check', { p_user: user.id })
    if (error) {
      console.error('wa_account_deletion_check:', error.message)
      return err('Eliminazione non disponibile: esegui la migrazione 0014_member_exit.sql', 500)
    }
    if (!chk?.ok) {
      if (chk?.reason === 'owner') {
        const names = (chk.orgs || []).map((o: any) => o.name).join(', ')
        return json({ error: `Sei l’owner di ${names}: passa la proprietà a un altro membro oppure elimina l’organizzazione, poi riprova.`, reason: 'owner', orgs: chk.orgs }, 409)
      }
      if (chk?.reason === 'platform_admin') {
        return json({ error: 'Sei l’unico amministratore della piattaforma: aggiungine un altro prima di eliminare il tuo account.', reason: 'platform_admin' }, 409)
      }
      return err('Eliminazione non consentita', 409)
    }
    const { error: de } = await admin().auth.admin.deleteUser(user.id)
    if (de) {
      console.error('deleteUser:', de.message)
      return err('Non è stato possibile eliminare l’account. Riprova tra poco.', 500)
    }
    // the person no longer exists: pending invitations to this address are revoked
    await admin().from('wa_invites').update({ revoked_at: new Date().toISOString() })
      .eq('email', email).is('accepted_at', null).is('revoked_at', null).is('declined_at', null)
      .then(() => {}, (e: any) => console.error('revoke invites:', e?.message))
    return json({ ok: true })
  }

  if (b.action === 'delete_org') {
    if (typeof b.org_id !== 'string' || !b.org_id) return err('Organizzazione mancante')
    const { data: ids, error } = await userClient(req).rpc('wa_delete_org', { p_org: b.org_id, p_confirm: String(b.confirm || '') })
    if (error) return err(error.message || 'Eliminazione non riuscita', /owner/i.test(error.message) ? 403 : 400)
    const clientIds: string[] = Array.isArray(ids) ? ids : []
    const files = await removeClientFiles(clientIds)
    return json({ ok: true, clients: clientIds.length, files })
  }

  if (b.action === 'delete_client') {
    if (typeof b.client_id !== 'string' || !b.client_id) return err('Cliente mancante')
    // read before deleting: the bot token is needed afterwards (used only once the deletion is allowed and done)
    const { data: before } = await admin().from('wa_clients').select('telegram_bot_token').eq('id', b.client_id).maybeSingle()
    const { data: done, error } = await userClient(req).rpc('wa_delete_client', { p_client: b.client_id, p_confirm: String(b.confirm || '') })
    if (error) {
      if (/function .*wa_delete_client|does not exist|schema cache/i.test(error.message)) return err('Eliminazione non disponibile: esegui la migrazione 0034_client_deletion.sql', 500)
      return err(error.message || 'Eliminazione non riuscita', /titolari|amministratori|42501/i.test(`${error.message} ${error.code}`) ? 403 : 400)
    }
    const files = await removeClientFiles([b.client_id])
    let telegram = false
    if (before?.telegram_bot_token) {
      try {
        const r = await fetch(`https://api.telegram.org/bot${before.telegram_bot_token}/deleteWebhook`)
        telegram = r.ok
      } catch (e) { console.error('telegram deleteWebhook:', (e as Error).message) }
    }
    return json({ ok: true, name: done?.name, files, telegram })
  }

  return err('Azione non valida')
})
