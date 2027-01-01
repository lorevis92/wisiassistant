-- =====================================================================================================================
-- WiSiAgent — 0041: LINGUA DELL'UTENTE PER LE EMAIL (italiano, inglese, tedesco, francese, spagnolo).
-- Idempotente. Non cambia i dati esistenti: aggiunge due colonne vuote, una funzione e un trigger.
--
-- La lingua di un account sta nei suoi dati (auth.users.raw_user_meta_data ->> 'lang'), come nome e cognome: la app
-- la scrive alla registrazione (lingua del browser, inglese se non è tra le cinque) e dal profilo. Gli account creati
-- prima non ce l'hanno: restano in italiano (anche i modelli email di Supabase usano l'italiano quando manca).
--
--   1. wa_invites.lang   lingua scelta da chi invita (la usa send-invite per l'email d'invito); vuota = italiano
--   2. wa_waitlist.lang  lingua del browser di chi si mette in lista d'attesa (Accept-Language, letto dal trigger);
--                        vuota per chi c'era già = italiano
--   3. wa_user_langs()   per le funzioni (solo service role): la lingua degli account di una lista di indirizzi
-- =====================================================================================================================

alter table public.wa_invites add column if not exists lang text;
alter table public.wa_invites drop constraint if exists wa_invites_lang_check;
alter table public.wa_invites add constraint wa_invites_lang_check check (lang is null or lang ~ '^[a-z]{2}$');
comment on column public.wa_invites.lang is 'Lingua dell''email d''invito (it, en, de, fr, es), scelta da chi invita; vuota = italiano';

alter table public.wa_waitlist add column if not exists lang text;
alter table public.wa_waitlist drop constraint if exists wa_waitlist_lang_check;
alter table public.wa_waitlist add constraint wa_waitlist_lang_check check (lang is null or lang ~ '^[a-z]{2}$');
comment on column public.wa_waitlist.lang is 'Lingua del browser al momento dell''iscrizione (it, en, de, fr, es); vuota = italiano';

-- the browser's language when someone joins the waiting list (the request headers PostgREST passes to the function)
create or replace function public.wa_waitlist_lang() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_headers json;
  v_part text;
  v_code text;
begin
  if new.lang is not null then return new; end if;
  begin v_headers := nullif(current_setting('request.headers', true), '')::json; exception when others then v_headers := null; end;
  if v_headers is null then return new; end if;
  foreach v_part in array string_to_array(lower(coalesce(v_headers ->> 'accept-language', '')), ',') loop
    v_code := left(trim(split_part(v_part, ';', 1)), 2);
    if v_code in ('it', 'en', 'de', 'fr', 'es') then new.lang := v_code; return new; end if;
  end loop;
  new.lang := 'en';
  return new;
end $$;

drop trigger if exists wa_waitlist_lang on public.wa_waitlist;
create trigger wa_waitlist_lang before insert on public.wa_waitlist for each row execute function public.wa_waitlist_lang();

-- language of the accounts among some addresses (null = never chosen: the functions read it as Italian)
create or replace function public.wa_user_langs(p_emails text[])
returns table (email text, lang text)
language sql stable security definer set search_path = '' as $$
  select lower(u.email)::text, nullif(u.raw_user_meta_data ->> 'lang', '')
  from auth.users u
  where lower(u.email) in (select lower(trim(x)) from unnest(coalesce(p_emails, '{}'::text[])) as x)
$$;
revoke all on function public.wa_user_langs(text[]) from public, anon, authenticated;
grant execute on function public.wa_user_langs(text[]) to service_role;
