-- =====================================================================================================================
-- WiSiAgent — 0021: REPORT IN STILE PRESENTAZIONE (fase 1).
-- Idempotente, aggiunge solo colonne e una policy di storage; i report esistenti restano leggibili come prima.
--
--  - wa_reports.kind: monthly | quarterly | semiannual | annual | custom (null = report precedenti)
--  - wa_reports.content: dati e testi del report a sezioni (copertina, indice, introduzione, numeri, temi, qualità e
--    lacune, conclusioni), calcolati dai dati reali del periodo; i testi si modificano prima dell'approvazione
--  - wa_clients.report_settings: { layout: 'landscape' | 'portrait', aspect: '16:9' | '4:3', sections: [{id, enabled}] }
--  - wa_clients.report_brand (0020) si estende senza nuove colonne: { color, cover_url, logos: [{url, role, cover, footer}] }
--  - wa_clients.report_frequency accetta anche quarterly | semiannual | annual (generazione a fine periodo, in bozza)
--  - wa_organizations.report_brand: { name, logo_url, website, email } di chi gestisce il servizio, usato di default
--    nei report di tutti i clienti dell'organizzazione
--  - wa_conversations.country / country_source: paese del visitatore quando è noto (intestazioni della richiesta,
--    prefisso WhatsApp); senza dati la tabella dei paesi non compare
--  - storage wa-avatars: gli admin di un'organizzazione possono caricare il logo del gestore in "org/<org_id>/…"
-- =====================================================================================================================

alter table public.wa_reports add column if not exists kind text;
alter table public.wa_reports add column if not exists content jsonb;
comment on column public.wa_reports.kind is 'monthly | quarterly | semiannual | annual | custom; null = report precedente al formato a sezioni';
comment on column public.wa_reports.content is 'Report a sezioni (version 2): numeri, temi, qualità, testi modificabili';

alter table public.wa_clients add column if not exists report_settings jsonb not null default '{}'::jsonb;
alter table public.wa_clients add column if not exists report_brand jsonb not null default '{}'::jsonb; -- (0020)
comment on column public.wa_clients.report_settings is 'Formato e sezioni del report: {"layout":"landscape|portrait","aspect":"16:9|4:3","sections":[{"id":"intro","enabled":true}]}';

alter table public.wa_organizations add column if not exists report_brand jsonb not null default '{}'::jsonb;
comment on column public.wa_organizations.report_brand is 'Gestore del servizio nei report: {"name","logo_url","website","email"}';

alter table public.wa_conversations add column if not exists country text;
alter table public.wa_conversations add column if not exists country_source text;
comment on column public.wa_conversations.country is 'Paese del visitatore (ISO 3166-1 alpha-2) quando noto';

-- logo del gestore: cartella org/<org_id>/ del bucket pubblico wa-avatars, scrivibile solo dagli admin di quell'organizzazione
create or replace function public.wa_can_write_org_asset(p_name text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare v uuid;
begin
  if split_part(p_name, '/', 1) <> 'org' then return false; end if;
  begin v := split_part(p_name, '/', 2)::uuid; exception when others then return false; end;
  return public.wa_is_org_admin(v);
end $$;
revoke execute on function public.wa_can_write_org_asset(text) from public, anon;
grant execute on function public.wa_can_write_org_asset(text) to authenticated;

drop policy if exists wa_avatars_org_assets on storage.objects;
create policy wa_avatars_org_assets on storage.objects for all to authenticated
  using (bucket_id = 'wa-avatars' and public.wa_can_write_org_asset(name))
  with check (bucket_id = 'wa-avatars' and public.wa_can_write_org_asset(name));

notify pgrst, 'reload schema';
