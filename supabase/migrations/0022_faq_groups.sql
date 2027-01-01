-- =====================================================================================================================
-- WiSiAgent — 0022: DOMANDE PIÙ FREQUENTI raggruppate per significato (report e home del cliente).
-- Idempotente, aggiunge solo due tabelle di servizio; nessun dato esistente modificato.
--
--  - wa_question_vectors: embedding di ogni domanda degli utenti, calcolato una volta sola (text-embedding-3-small) e
--    riusato per raggrupparle; si cancella da sé con il messaggio (on delete cascade)
--  - wa_faq_cache: risultato del raggruppamento per cliente e periodo (home del cliente), valido qualche ora, così
--    aprire la home non ricalcola nulla
-- Entrambe usate solo dalle Edge Functions (service role): RLS attiva senza policy = nessun accesso dal browser.
-- =====================================================================================================================

create table if not exists public.wa_question_vectors (
  message_id uuid primary key references public.wa_messages(id) on delete cascade,
  client_id uuid not null references public.wa_clients(id) on delete cascade,
  embedding vector(1536) not null,
  created_at timestamptz not null default now()
);
create index if not exists wa_question_vectors_client on public.wa_question_vectors (client_id);
alter table public.wa_question_vectors enable row level security;

create table if not exists public.wa_faq_cache (
  client_id uuid not null references public.wa_clients(id) on delete cascade,
  period_key text not null,            -- "2026-11-05..2026-12-04"
  result jsonb not null,
  created_at timestamptz not null default now(),
  primary key (client_id, period_key)
);
alter table public.wa_faq_cache enable row level security;

notify pgrst, 'reload schema';
