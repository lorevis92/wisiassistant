-- 0033 · Più fonti per cliente (siti, sottodomini, sezioni)
--
--  - wa_clients.crawl_sources: le fonti oltre al sito principale,
--    [{"id","url","label","exclude_patterns":[],"include_patterns":[],"added_at"}]. Il sito principale (wa_clients.domain,
--    con le regole include/exclude del cliente) resta sempre la prima fonte e non sta in questo elenco.
--  - Una pagina appartiene alla fonte con lo stesso host e il percorso più lungo che la contiene; quelle che non
--    corrispondono a nessuna fonte aggiunta appartengono al sito principale: le pagine esistenti ne fanno parte da sole.
--  - wa_crawl_jobs.source_url: la fonte di un aggiornamento automatico (uno per fonte), per lo storico e le novità.
--
-- Si può eseguire più volte.

alter table public.wa_clients add column if not exists crawl_sources jsonb not null default '[]'::jsonb;
comment on column public.wa_clients.crawl_sources is 'Fonti oltre al sito principale: [{"id","url","label","exclude_patterns","include_patterns","added_at"}]';
alter table public.wa_crawl_jobs add column if not exists source_url text;
comment on column public.wa_crawl_jobs.source_url is 'Fonte controllata da questo aggiornamento automatico (null = sito principale / crawl manuale)';
