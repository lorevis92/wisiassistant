-- =====================================================================================================================
-- WiSiAgent — 0017: ESCLUSIONI AUTOMATICHE DEL MAPPING, ATTIVABILI PER CLIENTE. Idempotente, non tocca dati né permessi.
--
-- Il crawler esclude già durante il mapping (e nel crawl / re-crawl) le pagine di servizio e senza contenuto, divise in
-- regole: shop_account, theme_demo, archives, payment_outcome, helpdesk, technical (crawler/main.py → AUTO_RULES).
-- In "Regole include/exclude" ogni regola si può disattivare: qui si salvano quelle spente. Vuoto = tutte attive.
-- =====================================================================================================================

alter table public.wa_clients add column if not exists auto_exclude_off text[] not null default '{}';

comment on column public.wa_clients.auto_exclude_off is
  'Esclusioni automatiche del crawler disattivate per questo cliente (id delle regole, es. theme_demo). Vuoto = tutte attive.';

notify pgrst, 'reload schema';
