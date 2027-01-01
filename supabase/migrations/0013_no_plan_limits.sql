-- =====================================================================================================================
-- WiSiAgent — 0013: PIANI IN DEFINIZIONE, NESSUN LIMITE. NOMI DEI MEMBRI. Idempotente, non cancella dati.
--
--  1. Nessun limite di piano: il database non blocca più nuovi clienti (limits.clients) né nuovi inviti
--     (limits.members). I campi wa_organizations.plan e .limits restano, inutilizzati: serviranno quando i piani
--     saranno legati all'utente. Resta il blocco che impedisce di cambiarli dall'app (wa_org_plan_guard).
--  2. Creazione di organizzazioni: iscrizione libera accesa (wa_settings.public_signup) oppure amministratore della
--     piattaforma (wa_admins), e in ogni caso email verificata. Nessun limite al numero di organizzazioni: non c'è più
--     la regola "solo la prima".
--  3. wa_org_member_names(p_org): nome e cognome (metadati dell'account) dei membri che chi chiama può già vedere nel
--     Team: tutti per owner / admin, solo sé stesso per un collaboratore. Non espone altro.
-- Policy, tabelle e dati esistenti non cambiano.
-- =====================================================================================================================

-- ------------------------------------------------------------------------------ 1a. clienti: niente limite di piano
create or replace function public.wa_clients_org_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_org uuid;
begin
  if tg_op = 'INSERT' then
    if new.org_id is null and auth.uid() is not null then
      select m.org_id into v_org from public.wa_org_members m where m.user_id = auth.uid() and m.role in ('owner', 'admin');
      if (select count(*) from public.wa_org_members m where m.user_id = auth.uid() and m.role in ('owner', 'admin')) = 1 then
        new.org_id := v_org;
      end if;
    end if;
    if new.org_id is null and auth.uid() is not null then
      raise exception 'Organizzazione del cliente mancante' using errcode = '42501';
    end if;
  elsif tg_op = 'UPDATE' then
    if new.org_id is distinct from old.org_id and auth.uid() is not null then
      raise exception 'Non si può spostare un cliente in un''altra organizzazione' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;

-- ------------------------------------------------------------------------------ 1b. inviti: niente limite membri
create or replace function public.wa_create_invite(p_org uuid, p_email text, p_role text, p_client_ids uuid[] default '{}', p_days int default 7)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_role text := public.wa_org_role(p_org);
  v_email text := lower(trim(coalesce(p_email, '')));
  v_clients uuid[] := coalesce(p_client_ids, '{}');
  v_token text := public.wa_new_token();
  v_existed boolean;
  v_id uuid; v_exp timestamptz;
begin
  if auth.uid() is null or v_role is null then raise exception 'Non fai parte di questa organizzazione' using errcode = '42501'; end if;
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Email non valida' using errcode = '22023'; end if;
  if p_role not in ('admin', 'collaborator') then raise exception 'Ruolo non valido' using errcode = '22023'; end if;
  if v_role = 'collaborator' and p_role <> 'collaborator' then raise exception 'Un collaboratore può invitare solo collaboratori' using errcode = '42501'; end if;
  if exists (select 1 from public.wa_org_members m join auth.users u on u.id = m.user_id where m.org_id = p_org and lower(u.email) = v_email) then
    raise exception 'Questa persona fa già parte dell''organizzazione' using errcode = '23505';
  end if;
  if p_role = 'admin' then v_clients := '{}'; end if;
  if exists (
    select 1 from unnest(v_clients) cid
    where not exists (select 1 from public.wa_clients c where c.id = cid and c.org_id = p_org)
       or (v_role = 'collaborator' and not exists (select 1 from public.wa_client_assignments a where a.client_id = cid and a.user_id = auth.uid()))
  ) then raise exception 'Puoi assegnare solo clienti a cui hai accesso' using errcode = '42501'; end if;
  if p_role = 'collaborator' and cardinality(v_clients) = 0 then raise exception 'Scegli almeno un cliente per il collaboratore' using errcode = '22023'; end if;
  update public.wa_invites set revoked_at = now()
   where org_id = p_org and lower(email) = v_email and accepted_at is null and revoked_at is null and declined_at is null;
  -- account esistente = utente con questa email e indirizzo già confermato
  v_existed := exists (select 1 from auth.users u where lower(u.email) = v_email and u.email_confirmed_at is not null);
  v_exp := now() + make_interval(days => greatest(1, least(coalesce(p_days, 7), 30)));
  insert into public.wa_invites (org_id, email, role, client_ids, token_hash, expires_at, created_by, target_existed)
  values (p_org, v_email, p_role, (select coalesce(array_agg(distinct x), '{}') from unnest(v_clients) x), public.wa_hash_token(v_token), v_exp, auth.uid(), v_existed)
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'token', v_token, 'expires_at', v_exp, 'target_existed', v_existed);
end $$;

-- ------------------------------------------------------------------------------ 2. creazione di organizzazioni
create or replace function public.wa_can_create_org() returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null
     and public.wa_my_verified_email() is not null
     and (exists (select 1 from public.wa_admins where user_id = auth.uid())
          or coalesce((select value from public.wa_settings where key = 'public_signup'), 'false'::jsonb) = 'true'::jsonb);
$$;

create or replace function public.wa_create_org(p_name text) returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_org uuid;
  v_name text := nullif(trim(coalesce(p_name, '')), '');
  v_email text := public.wa_my_verified_email();
begin
  if auth.uid() is null then raise exception 'Accedi prima' using errcode = '42501'; end if;
  if v_email is null then raise exception 'Conferma prima il tuo indirizzo email' using errcode = '42501'; end if;
  if not exists (select 1 from public.wa_admins where user_id = auth.uid())
     and coalesce((select value from public.wa_settings where key = 'public_signup'), 'false'::jsonb) <> 'true'::jsonb then
    raise exception 'L''iscrizione è solo su invito' using errcode = '42501';
  end if;
  if v_name is null then raise exception 'Nome organizzazione mancante' using errcode = '22023'; end if;
  if length(v_name) > 80 then raise exception 'Nome troppo lungo (massimo 80 caratteri)' using errcode = '22023'; end if;
  insert into public.wa_organizations (slug, name, plan, created_by)
  values (left(regexp_replace(lower(v_name), '[^a-z0-9]+', '-', 'g'), 40) || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 6), v_name, 'free', auth.uid())
  returning id into v_org;
  insert into public.wa_org_members (org_id, user_id, role, email) values (v_org, auth.uid(), 'owner', v_email);
  return v_org;
end $$;

-- the sign-up page's own function follows the same rules (no more "first organization only")
create or replace function public.wa_signup_create_org(p_name text) returns uuid
language plpgsql volatile security definer set search_path = '' as $$
begin
  return public.wa_create_org(p_name);
end $$;

-- ------------------------------------------------------------------------------ 3. nomi dei membri (Team)
create or replace function public.wa_org_member_names(p_org uuid)
returns table (user_id uuid, first_name text, last_name text, full_name text)
language sql stable security definer set search_path = '' as $$
  select u.id,
         nullif(trim(u.raw_user_meta_data ->> 'first_name'), ''),
         nullif(trim(u.raw_user_meta_data ->> 'last_name'), ''),
         nullif(trim(u.raw_user_meta_data ->> 'full_name'), '')
  from public.wa_org_members m join auth.users u on u.id = m.user_id
  where m.org_id = p_org
    and (public.wa_is_org_admin(p_org) or m.user_id = auth.uid());
$$;

do $$
declare f text;
begin
  foreach f in array array['wa_can_create_org()', 'wa_create_org(text)', 'wa_signup_create_org(text)', 'wa_org_member_names(uuid)',
                           'wa_create_invite(uuid,text,text,uuid[],int)'] loop
    execute format('revoke execute on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
end $$;

notify pgrst, 'reload schema';
