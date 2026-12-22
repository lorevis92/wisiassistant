-- =====================================================================================================================
-- WiSiAgent — PRIMO AMMINISTRATORE E PRIMA ORGANIZZAZIONE. Da eseguire DOPO 01_schema.sql, nel SQL Editor.
--
-- Prima: crea il tuo utente in Authentication → Users → Add user → Create new user (email + password,
-- spunta "Auto Confirm User"). Poi scrivi la stessa email nella riga segnata "← la tua email" (e, se vuoi, il nome
-- dell'organizzazione) ed esegui.
--
-- Cosa fa (idempotente):
--   - ti rende amministratore della piattaforma (wa_admins): puoi creare altre organizzazioni dalla home;
--   - ti rende owner dell'organizzazione creata da 01_schema.sql (slug 'sardesk'), con il nome scelto.
-- Altri amministratori della piattaforma, in futuro:
--   insert into public.wa_admins (user_id) select id from auth.users where lower(email) = lower('altra@email');
-- =====================================================================================================================

do $$
declare
  v_email text := lower(trim('TUA_EMAIL'));   -- ← la tua email
  v_org_name text := 'WiSiAgent';            -- ← nome della prima organizzazione
  v_user uuid;
  v_org uuid;
begin
  select id into v_user from auth.users where lower(email) = v_email;
  if v_user is null then
    raise exception 'Utente % non trovato: crealo prima in Authentication → Users → Add user (con "Auto Confirm User")', v_email;
  end if;

  insert into public.wa_admins (user_id) values (v_user) on conflict (user_id) do nothing;

  select id into v_org from public.wa_organizations where slug = 'sardesk';
  if v_org is null then
    insert into public.wa_organizations (slug, name, plan, created_by) values ('sardesk', v_org_name, 'internal', v_user) returning id into v_org;
  else
    update public.wa_organizations set name = v_org_name, created_by = coalesce(created_by, v_user) where id = v_org;
  end if;

  insert into public.wa_org_members (org_id, user_id, role, email) values (v_org, v_user, 'owner', v_email)
  on conflict (org_id, user_id) do update set role = 'owner';

  raise notice 'Fatto: % è amministratore della piattaforma e owner di "%".', v_email, v_org_name;
end $$;
