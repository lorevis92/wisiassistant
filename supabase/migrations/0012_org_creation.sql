-- =====================================================================================================================
-- WiSiAgent — 0012: "+ NUOVA ORGANIZZAZIONE" DALLA HOME. Idempotente, non tocca tabelle, policy né dati.
--
-- Aggiunge due funzioni che mettono in un posto solo le regole già decise su chi può creare un'organizzazione:
--   - amministratore della piattaforma (riga in wa_admins, gestita solo da SQL Editor): sempre;
--   - chiunque altro: solo con l'iscrizione libera accesa (wa_settings.public_signup), email verificata e nessuna
--     organizzazione di cui fa già parte (stesse condizioni di wa_signup_create_org, migrazione 0007, che resta com'è).
-- Chi crea diventa owner. Piano 'free' e limiti predefiniti, come sempre.
--
--   wa_can_create_org()       → true / false: la home mostra la card "+ Nuova organizzazione" solo se true
--   wa_create_org(p_name)     → id della nuova organizzazione
--
-- Senza questa migrazione l'app usa le regole di prima: la creazione resta possibile solo con l'iscrizione libera
-- accesa e solo a chi non fa ancora parte di un'organizzazione.
-- Ritorno indietro: drop function public.wa_create_org(text); drop function public.wa_can_create_org();
-- =====================================================================================================================

create or replace function public.wa_can_create_org() returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and (
    exists (select 1 from public.wa_admins where user_id = auth.uid())
    or (
      coalesce((select value from public.wa_settings where key = 'public_signup'), 'false'::jsonb) = 'true'::jsonb
      and public.wa_my_verified_email() is not null
      and not exists (select 1 from public.wa_org_members where user_id = auth.uid())
    )
  );
$$;

create or replace function public.wa_create_org(p_name text) returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_org uuid;
  v_name text := nullif(trim(coalesce(p_name, '')), '');
  v_email text;
begin
  if auth.uid() is null then raise exception 'Accedi prima' using errcode = '42501'; end if;
  -- everyone but platform admins: exactly the sign-up rules (public_signup on, verified email, first organization)
  if not exists (select 1 from public.wa_admins where user_id = auth.uid()) then
    return public.wa_signup_create_org(p_name);
  end if;
  if v_name is null then raise exception 'Nome organizzazione mancante' using errcode = '22023'; end if;
  if length(v_name) > 80 then raise exception 'Nome troppo lungo (massimo 80 caratteri)' using errcode = '22023'; end if;
  select email into v_email from auth.users where id = auth.uid();
  insert into public.wa_organizations (slug, name, plan, created_by)
  values (left(regexp_replace(lower(v_name), '[^a-z0-9]+', '-', 'g'), 40) || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 6), v_name, 'free', auth.uid())
  returning id into v_org;
  insert into public.wa_org_members (org_id, user_id, role, email) values (v_org, auth.uid(), 'owner', v_email);
  return v_org;
end $$;

revoke execute on function public.wa_can_create_org() from public, anon;
grant execute on function public.wa_can_create_org() to authenticated, service_role;
revoke execute on function public.wa_create_org(text) from public, anon;
grant execute on function public.wa_create_org(text) to authenticated, service_role;

notify pgrst, 'reload schema';
