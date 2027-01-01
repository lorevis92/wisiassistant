-- =====================================================================================================================
-- WiSiAgent — 0015: RICRAWL INCREMENTALE PER SITI GRANDI. Idempotente, non cancella né modifica dati esistenti.
-- DB condiviso: tocca solo oggetti con prefisso wa_. Nessuna modifica a permessi esistenti, cron o impostazioni globali.
--
--  - wa_crawl_job_state: lo stato di avanzamento di un crawl (coda degli URL, posizione, contatori) salvato dopo ogni
--    lotto di pagine. Se il crawler si riavvia (deploy, crash, memoria) il crawl riprende dall'ultimo lotto.
--    Usata solo dal crawler (service role): RLS attiva senza policy, nessun accesso dal browser. La riga viene
--    cancellata a fine crawl.
--  - wa_crawl_jobs: heartbeat_at (il crawler è vivo), empty_count, resumed_count (quante volte è stato ripreso),
--    duration_s (durata effettiva di lavoro, in secondi) per l'esito mostrato nella pagina del cliente.
-- Il crawler funziona anche senza questa migrazione, ma senza ripresa dopo un riavvio.
-- =====================================================================================================================

create table if not exists public.wa_crawl_job_state (
  job_id uuid primary key references public.wa_crawl_jobs(id) on delete cascade,
  updated_at timestamptz not null default now(),
  plan jsonb not null
);
alter table public.wa_crawl_job_state enable row level security;
revoke all on public.wa_crawl_job_state from anon, authenticated;

alter table public.wa_crawl_jobs add column if not exists heartbeat_at timestamptz;
alter table public.wa_crawl_jobs add column if not exists empty_count int not null default 0;
alter table public.wa_crawl_jobs add column if not exists resumed_count int not null default 0;
alter table public.wa_crawl_jobs add column if not exists duration_s int;

-- ricerca rapida dei crawl attivi (ripresa dopo un riavvio)
create index if not exists wa_crawl_jobs_active_idx on public.wa_crawl_jobs(status) where status in ('queued', 'mapping', 'running');

notify pgrst, 'reload schema';
