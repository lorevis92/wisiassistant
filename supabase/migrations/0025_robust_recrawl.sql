-- =====================================================================================================================
-- WiSiAgent — 0025: RICRAWL PERIODICO ROBUSTO.
-- Idempotente; aggiunge una tabella e alcune colonne, cambia solo il valore predefinito della frequenza per i clienti
-- NUOVI (quelli esistenti restano come sono). Nessun dato esistente modificato.
--
--  - wa_crawl_exclusions: pagine escluse a mano ("Elimina e non reindicizzare più"). Il crawler non le richiede mai
--    più (mapping, crawling, ricrawl); "Ripristina" toglie la riga. Stesso accesso delle pagine (wa_can_access_client)
--  - wa_pages.auto_added_at: pagina nuova trovata e aggiunta da un ricrawl automatico ("Novità dall'ultimo aggiornamento")
--  - wa_pages.gone_checks / gone_first_at: ricrawl consecutivi in cui la pagina ha risposto 404/410 confermato.
--    Rimossa solo al secondo; azzerato appena la pagina risponde di nuovo
--  - wa_clients.news_seen_at: quando le novità sono state segnate come viste (il contatore riparte da lì)
--  - wa_clients.recrawl_frequency: predefinito 'weekly' per i nuovi clienti
-- Lo stato 'review' ("da verificare") di wa_crawl_jobs e di wa_clients.last_recrawl_status è testo libero: nessuna modifica.
-- =====================================================================================================================

create table if not exists public.wa_crawl_exclusions (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.wa_clients(id) on delete cascade,
  url text not null,
  title text,
  reason text,                         -- 'manual' (Elimina e non reindicizzare più) | 'news' (dalle novità)
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  unique (client_id, url)
);
alter table public.wa_crawl_exclusions enable row level security;
drop policy if exists wa_client_access on public.wa_crawl_exclusions;
create policy wa_client_access on public.wa_crawl_exclusions for all to authenticated
  using (public.wa_can_access_client(client_id)) with check (public.wa_can_access_client(client_id));

alter table public.wa_pages add column if not exists auto_added_at timestamptz;
alter table public.wa_pages add column if not exists gone_checks int not null default 0;
alter table public.wa_pages add column if not exists gone_first_at timestamptz;
create index if not exists wa_pages_auto_added on public.wa_pages (client_id, auto_added_at desc) where auto_added_at is not null;

alter table public.wa_clients add column if not exists news_seen_at timestamptz;
alter table public.wa_clients alter column recrawl_frequency set default 'weekly';

notify pgrst, 'reload schema';
