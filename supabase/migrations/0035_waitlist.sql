-- =====================================================================================================================
-- WiSiAgent — 0035: LISTA D'ATTESA. Idempotente, non cancella dati.
--
--  1. wa_waitlist: le richieste lasciate dalla landing mentre l'iscrizione libera è spenta (wa_settings.public_signup).
--     Una riga per email: una nuova richiesta con la stessa email aggiorna quella esistente (requests + 1).
--     Leggibile e modificabile solo dagli amministratori della piattaforma (wa_admins, wa_is_admin()).
--  2. wa_waitlist_join(...): l'unico modo per scriverci da fuori (anon). Protezioni:
--       - campo trappola (p_trap) e tempo minimo di compilazione (p_elapsed_ms): i bot ricevono "ok" ma non salvano nulla;
--       - massimo 5 richieste all'ora per indirizzo IP e 300 all'ora in tutto (wa_check_rate_limit);
--       - risposta identica per email nuove e già presenti (non rivela chi è in lista).
--  3. wa_waitlist_invite(p_id): per l'amministratore, crea il link d'invito (valido 30 giorni; il token è salvato solo
--     come hash). La funzione send-invite (mode 'waitlist') manda l'email.
--  4. wa_waitlist_invite_email(p_token): la pagina di registrazione legge l'email dell'invito (anche a iscrizione chiusa).
--  5. Un'email invitata e confermata può creare la sua organizzazione anche a iscrizione chiusa (wa_can_create_org,
--     wa_create_org); alla creazione la richiesta risulta "Registrato".
-- =====================================================================================================================

create table if not exists public.wa_waitlist (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  kind text not null default 'business' check (kind in ('business', 'agency')),
  business_name text,
  plan text check (plan in ('free', 'business', 'agency-starter', 'agency-pro', 'agency-scale')),
  source text,
  requests int not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  invited_at timestamptz,
  invite_expires_at timestamptz,
  invite_token_hash text,
  invite_target_existed boolean,
  invite_sent_at timestamptz,
  invite_channel text,
  invite_error text,
  joined_at timestamptz
);
create unique index if not exists wa_waitlist_email_key on public.wa_waitlist (lower(email));
create index if not exists wa_waitlist_created_idx on public.wa_waitlist (created_at desc);
create index if not exists wa_waitlist_token_idx on public.wa_waitlist (invite_token_hash) where invite_token_hash is not null;

alter table public.wa_waitlist enable row level security;
drop policy if exists wa_waitlist_admin on public.wa_waitlist;
create policy wa_waitlist_admin on public.wa_waitlist for all to authenticated
  using (public.wa_is_admin()) with check (public.wa_is_admin());
revoke all on public.wa_waitlist from anon;

-- ------------------------------------------------------------------------------ 2. iscrizione alla lista (pubblica)
create or replace function public.wa_waitlist_join(
  p_email text, p_kind text, p_business_name text default null, p_plan text default null,
  p_source text default null, p_trap text default null, p_elapsed_ms int default null
) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_email text := lower(trim(coalesce(p_email, '')));
  v_kind text := case when p_kind = 'agency' then 'agency' else 'business' end;
  v_name text := nullif(left(trim(coalesce(p_business_name, '')), 80), '');
  v_plan text := case when p_plan in ('free', 'business', 'agency-starter', 'agency-pro', 'agency-scale') then p_plan end;
  v_headers json;
  v_ip text;
begin
  -- bots: trap field filled, or form sent faster than a person can type an email
  if coalesce(trim(p_trap), '') <> '' or coalesce(p_elapsed_ms, 0) < 1500 then return true; end if;
  if length(v_email) > 254 or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'Controlla l''email: sembra incompleta' using errcode = '22023';
  end if;

  begin v_headers := nullif(current_setting('request.headers', true), '')::json; exception when others then v_headers := null; end;
  v_ip := coalesce(v_headers ->> 'cf-connecting-ip', split_part(coalesce(v_headers ->> 'x-forwarded-for', ''), ',', 1), 'unknown');
  if not public.wa_check_rate_limit('waitlist:ip:' || md5(trim(v_ip)), 5)
     or not public.wa_check_rate_limit('waitlist:all', 300) then
    raise exception 'Troppe richieste in poco tempo. Riprova tra un''ora.' using errcode = 'P0001';
  end if;

  insert into public.wa_waitlist (email, kind, business_name, plan, source)
  values (v_email, v_kind, v_name, v_plan, nullif(left(coalesce(p_source, ''), 40), ''))
  on conflict (lower(email)) do update
    set kind = excluded.kind,
        business_name = coalesce(excluded.business_name, public.wa_waitlist.business_name),
        plan = coalesce(excluded.plan, public.wa_waitlist.plan),
        requests = public.wa_waitlist.requests + 1,
        updated_at = now();
  return true;
end $$;
revoke execute on function public.wa_waitlist_join(text, text, text, text, text, text, int) from public;
grant execute on function public.wa_waitlist_join(text, text, text, text, text, text, int) to anon, authenticated;

-- ------------------------------------------------------------------------------ 3. invito (amministratore)
create or replace function public.wa_waitlist_invite(p_id uuid, p_days int default 30) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_token text := public.wa_new_token();
  v_row public.wa_waitlist;
  v_existed boolean;
  v_exp timestamptz := now() + make_interval(days => greatest(1, least(coalesce(p_days, 30), 60)));
begin
  if not public.wa_is_admin() then raise exception 'Solo per gli amministratori di WiSiAgent' using errcode = '42501'; end if;
  select * into v_row from public.wa_waitlist where id = p_id;
  if not found then raise exception 'Richiesta non trovata' using errcode = 'P0002'; end if;
  v_existed := exists (select 1 from auth.users u where lower(u.email) = lower(v_row.email) and u.email_confirmed_at is not null);
  update public.wa_waitlist
     set invited_at = now(), invite_expires_at = v_exp, invite_token_hash = public.wa_hash_token(v_token),
         invite_target_existed = v_existed, invite_sent_at = null, invite_channel = null, invite_error = null, updated_at = now()
   where id = p_id;
  return jsonb_build_object('id', p_id, 'email', v_row.email, 'token', v_token, 'expires_at', v_exp, 'target_existed', v_existed);
end $$;
revoke execute on function public.wa_waitlist_invite(uuid, int) from public, anon;
grant execute on function public.wa_waitlist_invite(uuid, int) to authenticated;

-- ------------------------------------------------------------------------------ 4. email dell'invito (registrazione)
create or replace function public.wa_waitlist_invite_email(p_token text) returns text
language sql stable security definer set search_path = '' as $$
  select w.email from public.wa_waitlist w
   where p_token is not null and length(p_token) between 16 and 200
     and w.invite_token_hash = public.wa_hash_token(p_token)
     and w.invite_expires_at > now()
   limit 1;
$$;
revoke execute on function public.wa_waitlist_invite_email(text) from public;
grant execute on function public.wa_waitlist_invite_email(text) to anon, authenticated;

-- an email invited from the waiting list (invite still valid, or already used to create an organization)
create or replace function public.wa_waitlist_invited(p_email text) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_email is not null and exists (
    select 1 from public.wa_waitlist w
     where lower(w.email) = lower(p_email) and w.invited_at is not null
       and (w.invite_expires_at > now() or w.joined_at is not null));
$$;
revoke execute on function public.wa_waitlist_invited(text) from public, anon;
grant execute on function public.wa_waitlist_invited(text) to authenticated, service_role;

-- ------------------------------------------------------------------------------ 5. creazione dell'organizzazione
create or replace function public.wa_can_create_org() returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null
     and public.wa_my_verified_email() is not null
     and (exists (select 1 from public.wa_admins where user_id = auth.uid())
          or coalesce((select value from public.wa_settings where key = 'public_signup'), 'false'::jsonb) = 'true'::jsonb
          or public.wa_waitlist_invited(public.wa_my_verified_email()));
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
     and coalesce((select value from public.wa_settings where key = 'public_signup'), 'false'::jsonb) <> 'true'::jsonb
     and not public.wa_waitlist_invited(v_email) then
    raise exception 'L''iscrizione è solo su invito' using errcode = '42501';
  end if;
  if v_name is null then raise exception 'Nome organizzazione mancante' using errcode = '22023'; end if;
  if length(v_name) > 80 then raise exception 'Nome troppo lungo (massimo 80 caratteri)' using errcode = '22023'; end if;
  insert into public.wa_organizations (slug, name, plan, created_by)
  values (left(regexp_replace(lower(v_name), '[^a-z0-9]+', '-', 'g'), 40) || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 6), v_name, 'free', auth.uid())
  returning id into v_org;
  insert into public.wa_org_members (org_id, user_id, role, email) values (v_org, auth.uid(), 'owner', v_email);
  update public.wa_waitlist set joined_at = coalesce(joined_at, now()), updated_at = now() where lower(email) = v_email;
  return v_org;
end $$;
