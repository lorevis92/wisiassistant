-- 0034 · Eliminare un cliente (assistente) dall'organizzazione
--
--  - wa_client_deletion_summary(cliente): cosa verrà cancellato e quanti elementi sono (conversazioni, messaggi, lead,
--    pagine e contenuti indicizzati, documenti, report, portale, suggerimenti del portale, file caricati, canali).
--    Solo owner e admin dell'organizzazione del cliente.
--  - wa_delete_client(cliente, conferma): solo owner e admin, scrivendo il nome esatto del cliente. Cancella il cliente
--    e, a cascata, tutto ciò che lo riguarda (pagine, chunk, documenti, conversazioni, messaggi, lead, report, portale e
--    sue sessioni, suggerimenti, job di crawling, esclusioni, statistiche d'uso, FAQ, assegnazioni ai collaboratori).
--    Toglie anche ciò che non ha un vincolo verso il cliente: limiti di frequenza dei visitatori, tentativi di accesso
--    al portale, il cliente negli inviti in sospeso. I file nei bucket wa-documents e wa-avatars ("<client_id>/…") li
--    toglie la funzione "account" (azione delete_client), che chiama questa.
--  - Dopo l'eliminazione il link pubblico, il portale e il widget installato sul sito smettono di funzionare: lo slug
--    non esiste più.
--
-- Si può eseguire più volte.

create or replace function public.wa_can_delete_client(p_org uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select case when p_org is null then public.wa_is_admin() else public.wa_is_org_admin(p_org) end;
$$;
revoke all on function public.wa_can_delete_client(uuid) from public, anon;
grant execute on function public.wa_can_delete_client(uuid) to authenticated;

create or replace function public.wa_client_deletion_summary(p_client uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare c record; v jsonb;
begin
  select id, org_id, name, slug, channels, telegram_bot_token, whatsapp_phone_id into c from public.wa_clients where id = p_client;
  if c.id is null then raise exception 'Cliente non trovato' using errcode = '22023'; end if;
  if not public.wa_can_delete_client(c.org_id) then
    raise exception 'Solo i titolari e gli amministratori dell''organizzazione possono eliminare un cliente' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'name', c.name,
    'slug', c.slug,
    'conversations', (select count(*) from public.wa_conversations where client_id = p_client),
    'messages', (select count(*) from public.wa_messages m join public.wa_conversations v on v.id = m.conversation_id where v.client_id = p_client),
    'leads', (select count(*) from public.wa_leads where client_id = p_client),
    'pages', (select count(*) from public.wa_pages where client_id = p_client and kind = 'page'),
    'documents', (select count(*) from public.wa_pages where client_id = p_client and kind = 'document'),
    'manual', (select count(*) from public.wa_pages where client_id = p_client and kind not in ('page', 'document')),
    'chunks', (select count(*) from public.wa_chunks where client_id = p_client),
    'reports', (select count(*) from public.wa_reports where client_id = p_client),
    'portal', (select case when p.client_id is null then null else jsonb_build_object('enabled', p.enabled, 'slug', p.slug, 'has_login', p.username is not null and p.password_hash is not null) end
                 from (select 1) x left join public.wa_portals p on p.client_id = p_client),
    'portal_sessions', (select count(*) from public.wa_portal_sessions where client_id = p_client and expires_at > now()),
    'portal_suggestions', (select count(*) from public.wa_portal_suggestions where client_id = p_client),
    'files', (select count(*) from storage.objects o where o.bucket_id in ('wa-documents', 'wa-avatars') and o.name like p_client::text || '/%'),
    'collaborators', (select count(*) from public.wa_client_assignments where client_id = p_client),
    'telegram', coalesce(c.telegram_bot_token, '') <> '',
    'whatsapp', coalesce(c.whatsapp_phone_id, '') <> '',
    'channels', to_jsonb(coalesce(c.channels, '{}'::text[]))
  ) into v;
  return v;
end $$;
revoke all on function public.wa_client_deletion_summary(uuid) from public, anon;
grant execute on function public.wa_client_deletion_summary(uuid) to authenticated;

create or replace function public.wa_delete_client(p_client uuid, p_confirm text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v_org uuid; v_name text; v_slug text;
begin
  select org_id, name, slug into v_org, v_name, v_slug from public.wa_clients where id = p_client for update;
  if v_name is null then raise exception 'Cliente non trovato' using errcode = '22023'; end if;
  if not public.wa_can_delete_client(v_org) then
    raise exception 'Solo i titolari e gli amministratori dell''organizzazione possono eliminare un cliente' using errcode = '42501';
  end if;
  if lower(trim(coalesce(p_confirm, ''))) <> lower(trim(v_name)) then
    raise exception 'Per confermare scrivi esattamente il nome del cliente' using errcode = '22023';
  end if;
  -- righe che portano l'id del cliente solo nel testo o in un array (nessun vincolo verso wa_clients)
  delete from public.wa_rate_limits where key like p_client::text || ':%';
  delete from public.wa_portal_login_attempts where key = 'portal:' || p_client::text or key like 'ip:' || p_client::text || ':%';
  update public.wa_invites set client_ids = array_remove(client_ids, p_client) where p_client = any (client_ids);
  -- poi il cliente: tutto il resto se ne va a cascata (portale compreso, quindi il link del portale non apre più nulla)
  delete from public.wa_clients where id = p_client;
  return jsonb_build_object('id', p_client, 'name', v_name, 'slug', v_slug, 'org_id', v_org);
end $$;
revoke all on function public.wa_delete_client(uuid, text) from public, anon;
grant execute on function public.wa_delete_client(uuid, text) to authenticated;

-- verifica: ogni tabella che punta a wa_clients deve cancellare a cascata (altrimenti resterebbero dati orfani o
-- l'eliminazione fallirebbe). Elenca quelle che non lo fanno, se ce ne sono.
do $$
declare r record;
begin
  for r in
    select con.conrelid::regclass as tbl, con.conname
      from pg_constraint con
     where con.contype = 'f' and con.confrelid = 'public.wa_clients'::regclass and con.confdeltype not in ('c', 'n')
  loop
    raise warning 'Il vincolo % su % non cancella a cascata: l''eliminazione di un cliente con righe in questa tabella fallirà', r.conname, r.tbl;
  end loop;
end $$;
