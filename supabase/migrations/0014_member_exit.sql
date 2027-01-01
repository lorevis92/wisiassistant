-- =====================================================================================================================
-- WiSiAgent — 0014: USCITA DI UN UTENTE. Idempotente. Tocca solo oggetti wa_ (auth.users viene solo letto/referenziato).
--
--  1. Collegamenti ad auth.users verificati e, se mancano o sono sbagliati, ricreati: eliminando un utente da
--     Authentication spariscono le sue appartenenze (wa_org_members), le assegnazioni ai clienti
--     (wa_client_assignments) e la riga in wa_admins; i riferimenti "creato da / invitato da / accettato da" diventano
--     vuoti. Le tabelle 0006 nascevano con "create table if not exists": se esistevano già senza questi vincoli
--     (o con vincoli diversi), un utente eliminato restava nel Team come membro fantasma.
--  2. Pulizia dei fantasmi già presenti: membri e assegnazioni di utenti che non esistono più (o eliminati "soft"),
--     riferimenti orfani azzerati, inviti in sospeso per account che non esistono più revocati.
--  3. Trigger su wa_org_members: quando un membro sparisce (rimosso, uscito, account eliminato) perde anche le
--     assegnazioni ai clienti di quell'organizzazione. Se sparisce l'owner (solo eliminando l'account da Supabase:
--     dall'app è bloccato) diventa owner l'admin più anziano, così l'organizzazione non resta senza proprietario.
--  4. Funzioni:
--     - wa_remove_member(org, utente): owner e admin rimuovono un membro; un admin non rimuove l'owner; l'owner non si
--       rimuove (è sempre l'unico owner: prima passa la proprietà). Chiunque può togliere sé stesso (= lasciare).
--     - wa_leave_org(org): esci da un'organizzazione (non se sei l'owner).
--     - wa_transfer_ownership(org, utente): solo l'owner; l'altro membro diventa owner, tu diventi admin.
--     - wa_delete_org(org, conferma): solo l'owner, scrivendo il nome esatto; elimina clienti (documenti, pagine,
--       conversazioni…), membri e inviti, poi l'organizzazione. Nessun cliente resta senza organizzazione.
--     - wa_account_deletion_check(utente): solo service role (funzione "account"): dice se l'account si può eliminare.
-- I permessi esistenti (policy, ruoli, regole su inviti e clienti) non cambiano.
-- =====================================================================================================================

-- ------------------------------------------------------------------------------ 1+2. pulizia, poi vincoli
-- utente "vivo": esiste in auth.users e non è stato eliminato in modo soft (deleted_at, se la colonna c'è)
create or replace function public.wa_user_alive(p_user uuid) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare v boolean;
begin
  if p_user is null then return false; end if;
  begin
    execute 'select exists (select 1 from auth.users u where u.id = $1 and u.deleted_at is null)' into v using p_user;
  exception when undefined_column then
    select exists (select 1 from auth.users u where u.id = p_user) into v;
  end;
  return v;
end $$;
revoke all on function public.wa_user_alive(uuid) from public, anon, authenticated;

-- ------------------------------------------------------------------------------ 3. trigger (prima della pulizia)
create or replace function public.wa_org_members_after_delete() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_next uuid;
begin
  delete from public.wa_client_assignments where org_id = old.org_id and user_id = old.user_id;
  if old.role = 'owner'
     and exists (select 1 from public.wa_organizations o where o.id = old.org_id)
     and not exists (select 1 from public.wa_org_members m where m.org_id = old.org_id and m.role = 'owner') then
    select m.user_id into v_next from public.wa_org_members m
     where m.org_id = old.org_id and m.role = 'admin' and public.wa_user_alive(m.user_id)
     order by m.created_at, m.user_id limit 1;
    if v_next is not null then
      update public.wa_org_members set role = 'owner' where org_id = old.org_id and user_id = v_next;
      delete from public.wa_client_assignments where org_id = old.org_id and user_id = v_next;
    end if;
  end if;
  return null;
end $$;
drop trigger if exists wa_org_members_after_delete on public.wa_org_members;
create trigger wa_org_members_after_delete after delete on public.wa_org_members
  for each row execute function public.wa_org_members_after_delete();

-- fantasmi: prima gli admin/collaboratori, poi gli owner (così il trigger trova un admin vivo da promuovere)
delete from public.wa_org_members m where m.role <> 'owner' and not public.wa_user_alive(m.user_id);
delete from public.wa_org_members m where not public.wa_user_alive(m.user_id);
delete from public.wa_client_assignments a where not public.wa_user_alive(a.user_id);
delete from public.wa_admins a where not exists (select 1 from auth.users u where u.id = a.user_id);
update public.wa_org_members m set invited_by = null where invited_by is not null and not exists (select 1 from auth.users u where u.id = m.invited_by);
update public.wa_client_assignments a set assigned_by = null where assigned_by is not null and not exists (select 1 from auth.users u where u.id = a.assigned_by);
update public.wa_invites i set created_by = null where created_by is not null and not exists (select 1 from auth.users u where u.id = i.created_by);
update public.wa_invites i set accepted_by = null where accepted_by is not null and not exists (select 1 from auth.users u where u.id = i.accepted_by);
update public.wa_organizations o set created_by = null where created_by is not null and not exists (select 1 from auth.users u where u.id = o.created_by);
-- inviti in sospeso per un account che c'era (target_existed) e ora non c'è più
update public.wa_invites i set revoked_at = now()
 where i.accepted_at is null and i.revoked_at is null and i.declined_at is null and i.expires_at > now()
   and i.target_existed is true
   and not exists (select 1 from auth.users u where lower(u.email) = lower(i.email));

-- vincoli: una sola FK per colonna, verso auth.users(id), con l'azione giusta
do $$
declare r record; c record; v_ok boolean;
begin
  for r in select * from (values
      ('wa_org_members', 'user_id', 'cascade'), ('wa_client_assignments', 'user_id', 'cascade'), ('wa_admins', 'user_id', 'cascade'),
      ('wa_org_members', 'invited_by', 'set null'), ('wa_client_assignments', 'assigned_by', 'set null'),
      ('wa_invites', 'created_by', 'set null'), ('wa_invites', 'accepted_by', 'set null'), ('wa_organizations', 'created_by', 'set null')
    ) t(tbl, col, act)
  loop
    if to_regclass('public.' || r.tbl) is null then continue; end if;
    v_ok := false;
    for c in
      select k.conname, k.confdeltype
        from pg_constraint k
        join pg_attribute a on a.attrelid = k.conrelid and a.attnum = k.conkey[1]
       where k.conrelid = ('public.' || r.tbl)::regclass and k.contype = 'f' and k.confrelid = 'auth.users'::regclass
         and cardinality(k.conkey) = 1 and a.attname = r.col
    loop
      if not v_ok and c.confdeltype = (case r.act when 'cascade' then 'c' else 'n' end) then
        v_ok := true;
      else
        execute format('alter table public.%I drop constraint %I', r.tbl, c.conname);
      end if;
    end loop;
    if not v_ok then
      execute format('alter table public.%I add constraint %I foreign key (%I) references auth.users(id) on delete %s',
                     r.tbl, r.tbl || '_' || r.col || '_wa_fkey', r.col, r.act);
      raise notice 'wa 0014: vincolo % . % ricreato (on delete %)', r.tbl, r.col, r.act;
    end if;
  end loop;
end $$;

-- ------------------------------------------------------------------------------ 4a. rimuovi un membro / esci
create or replace function public.wa_remove_member(p_org uuid, p_user uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare v_me text := public.wa_org_role(p_org); v_target text;
begin
  if auth.uid() is null or v_me is null then raise exception 'Non fai parte di questa organizzazione' using errcode = '42501'; end if;
  select role into v_target from public.wa_org_members where org_id = p_org and user_id = p_user;
  if v_target is null then raise exception 'Membro non trovato' using errcode = '22023'; end if;
  if p_user = auth.uid() then
    if v_target = 'owner' then
      raise exception 'Sei l''owner: per uscire passa prima la proprietà a un altro membro oppure elimina l''organizzazione' using errcode = '42501';
    end if;
  else
    if v_me not in ('owner', 'admin') then raise exception 'Solo owner e admin rimuovono membri' using errcode = '42501'; end if;
    if v_target = 'owner' then raise exception 'L''owner non può essere rimosso: può solo passare la proprietà' using errcode = '42501'; end if;
  end if;
  -- mai l'ultimo owner (con un solo owner per organizzazione equivale a: l'owner non esce)
  if v_target = 'owner' and (select count(*) from public.wa_org_members where org_id = p_org and role = 'owner') <= 1 then
    raise exception 'Non si può rimuovere l''ultimo owner' using errcode = '42501';
  end if;
  delete from public.wa_client_assignments where org_id = p_org and user_id = p_user;
  delete from public.wa_org_members where org_id = p_org and user_id = p_user;
end $$;

create or replace function public.wa_leave_org(p_org uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform public.wa_remove_member(p_org, auth.uid());
end $$;

-- ------------------------------------------------------------------------------ 4b. passaggio di proprietà
create or replace function public.wa_transfer_ownership(p_org uuid, p_user uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if public.wa_org_role(p_org) is distinct from 'owner' then raise exception 'Solo l''owner può passare la proprietà' using errcode = '42501'; end if;
  if p_user is null or p_user = auth.uid() then raise exception 'Scegli un altro membro' using errcode = '22023'; end if;
  if not exists (select 1 from public.wa_org_members where org_id = p_org and user_id = p_user) then
    raise exception 'Può diventare owner solo un membro dell''organizzazione' using errcode = '22023';
  end if;
  if not public.wa_user_alive(p_user) then raise exception 'Questo account non esiste più' using errcode = '22023'; end if;
  update public.wa_org_members set role = 'admin' where org_id = p_org and user_id = auth.uid();
  update public.wa_org_members set role = 'owner' where org_id = p_org and user_id = p_user;
  -- l'owner vede tutti i clienti: le assegnazioni da collaboratore non servono più
  delete from public.wa_client_assignments where org_id = p_org and user_id = p_user;
end $$;

-- ------------------------------------------------------------------------------ 4c. elimina un'organizzazione
-- restituisce gli id dei clienti eliminati (la funzione "account" toglie poi i loro file dai bucket wa-)
create or replace function public.wa_delete_org(p_org uuid, p_confirm text) returns uuid[]
language plpgsql volatile security definer set search_path = '' as $$
declare v_name text; v_ids uuid[];
begin
  if public.wa_org_role(p_org) is distinct from 'owner' then raise exception 'Solo l''owner può eliminare l''organizzazione' using errcode = '42501'; end if;
  select name into v_name from public.wa_organizations where id = p_org for update;
  if v_name is null then raise exception 'Organizzazione non trovata' using errcode = '22023'; end if;
  if lower(trim(coalesce(p_confirm, ''))) <> lower(trim(v_name)) then
    raise exception 'Per confermare scrivi esattamente il nome dell''organizzazione' using errcode = '22023';
  end if;
  select coalesce(array_agg(id), '{}') into v_ids from public.wa_clients where org_id = p_org;
  -- prima i clienti (a cascata: pagine, chunk, documenti, conversazioni, messaggi, lead, report…), poi l'organizzazione
  -- (a cascata: membri, assegnazioni, inviti). wa_clients.org_id è "on delete restrict": nessun cliente resta orfano.
  delete from public.wa_clients where org_id = p_org;
  delete from public.wa_organizations where id = p_org;
  return v_ids;
end $$;

-- ------------------------------------------------------------------------------ 4d. si può eliminare l'account?
create or replace function public.wa_account_deletion_check(p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_orgs jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'name', o.name,
           'members', (select count(*) from public.wa_org_members x where x.org_id = o.id)) order by o.name), '[]'::jsonb)
    into v_orgs
    from public.wa_org_members m join public.wa_organizations o on o.id = m.org_id
   where m.user_id = p_user and m.role = 'owner';
  if jsonb_array_length(v_orgs) > 0 then
    return jsonb_build_object('ok', false, 'reason', 'owner', 'orgs', v_orgs);
  end if;
  if exists (select 1 from public.wa_admins where user_id = p_user)
     and (select count(*) from public.wa_admins a where public.wa_user_alive(a.user_id)) <= 1 then
    return jsonb_build_object('ok', false, 'reason', 'platform_admin');
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- ------------------------------------------------------------------------------ permessi sulle funzioni
revoke all on function public.wa_leave_org(uuid) from public, anon;
revoke all on function public.wa_transfer_ownership(uuid, uuid) from public, anon;
revoke all on function public.wa_delete_org(uuid, text) from public, anon;
revoke all on function public.wa_remove_member(uuid, uuid) from public, anon;
grant execute on function public.wa_leave_org(uuid) to authenticated, service_role;
grant execute on function public.wa_transfer_ownership(uuid, uuid) to authenticated, service_role;
grant execute on function public.wa_delete_org(uuid, text) to authenticated, service_role;
grant execute on function public.wa_remove_member(uuid, uuid) to authenticated, service_role;
revoke all on function public.wa_account_deletion_check(uuid) from public, anon, authenticated;
grant execute on function public.wa_account_deletion_check(uuid) to service_role;
revoke all on function public.wa_org_members_after_delete() from public, anon, authenticated;

notify pgrst, 'reload schema';
