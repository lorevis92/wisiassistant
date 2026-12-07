-- 0030 · Gestore del servizio per cliente
--
--  - Il gestore del servizio nei report (nome, sito, email di contatto, logo) passa da Team (per organizzazione) a
--    Impostazioni → Report di ogni cliente: wa_clients.report_brand.manager = {"name","website","email","logo_url"}.
--  - I valori già impostati per l'organizzazione (wa_organizations.report_brand, 0021) non si perdono: diventano il
--    gestore dei clienti che non ne hanno uno proprio.
--  - wa_organizations.report_brand resta come "dati predefiniti per i nuovi clienti": un nuovo cliente dell'organizzazione
--    parte con quei dati (trigger qui sotto). Si aggiorna da un cliente con "Usa questi dati per i nuovi clienti".
--  - report_brand.use_org_manager (0021) mantiene il nome ma ora vuol dire "mostra il gestore nei report di questo cliente".
--
-- Si può eseguire più volte.

-- 1. i clienti senza gestore proprio prendono quello dell'organizzazione
update public.wa_clients c
set report_brand = coalesce(c.report_brand, '{}'::jsonb) || jsonb_build_object('manager', o.report_brand)
from public.wa_organizations o
where c.org_id = o.id
  and coalesce(o.report_brand, '{}'::jsonb) <> '{}'::jsonb
  and not (coalesce(c.report_brand, '{}'::jsonb) ? 'manager');

-- 2. un nuovo cliente parte con i dati predefiniti della sua organizzazione
create or replace function public.wa_client_default_manager()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare d jsonb;
begin
  if new.org_id is null or (coalesce(new.report_brand, '{}'::jsonb) ? 'manager') then return new; end if;
  select report_brand into d from public.wa_organizations where id = new.org_id;
  if coalesce(d, '{}'::jsonb) <> '{}'::jsonb then
    new.report_brand := coalesce(new.report_brand, '{}'::jsonb) || jsonb_build_object('manager', d);
  end if;
  return new;
end $$;

drop trigger if exists wa_client_default_manager on public.wa_clients;
create trigger wa_client_default_manager before insert on public.wa_clients
  for each row execute function public.wa_client_default_manager();

comment on column public.wa_organizations.report_brand is
  'Gestore del servizio predefinito per i nuovi clienti: {"name","logo_url","website","email"} (0030: il gestore vero è in wa_clients.report_brand.manager)';
