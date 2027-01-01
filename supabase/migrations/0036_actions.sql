-- =====================================================================================================================
-- WiSiAgent — 0036: AZIONI. L'assistente fa operazioni concrete durante la conversazione (tool calling del modello).
-- Idempotente e compatibile: solo tabelle nuove con prefisso wa_action / wa_bookings e UNA colonna nuova, facoltativa,
-- in wa_messages (blocks). Nessuna tabella o colonna esistente viene cancellata o rinominata; gli assistenti senza
-- azioni attive si comportano esattamente come prima.
--
--  - wa_actions: le azioni di ogni assistente (una per tipo: 'booking' oggi; in futuro webhook, negozio, pagamenti…),
--    con interruttore e configurazione non segreta. Membri con accesso al cliente: lettura e scrittura.
--  - wa_action_secrets: credenziali dei servizi esterni, cifrate (AES-GCM) dalla Edge Function `actions` con il segreto
--    ACTIONS_SECRET_KEY. RLS attiva SENZA policy: nessun accesso dal browser, nemmeno in lettura.
--  - wa_action_runs: il registro. Ogni operazione con effetti reali passa da qui: prima 'pending' (in attesa della
--    conferma del visitatore), poi 'running' → 'done' / 'failed', oppure 'cancelled' / 'expired' / 'superseded'.
--    Il passaggio pending → running è atomico: una conferma ripetuta (doppio clic, "sì" mandato due volte) non esegue
--    l'operazione due volte. idem_key impedisce due richieste uguali nella stessa conversazione.
--    Membri con accesso al cliente: sola lettura (scrive solo il server).
--  - wa_bookings: gli appuntamenti presi dall'assistente. Il vincolo di esclusione impedisce due appuntamenti confermati
--    che si sovrappongono sullo stesso calendario (pausa tra appuntamenti compresa: busy_until = fine + pausa).
--    Membri con accesso al cliente: sola lettura (spostare e cancellare passa dalla funzione, che aggiorna il calendario).
--  - wa_messages.blocks: messaggi ricchi del widget (pulsanti, schede, riquadro di conferma), null per tutti gli altri.
-- =====================================================================================================================

create extension if not exists btree_gist;

create table if not exists public.wa_actions (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.wa_clients(id) on delete cascade,
  kind text not null check (kind ~ '^[a-z][a-z0-9_]{1,40}$'),
  enabled boolean not null default false,
  config jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (client_id, kind)
);
alter table public.wa_actions enable row level security;
drop policy if exists wa_client_access on public.wa_actions;
create policy wa_client_access on public.wa_actions for all
  using (public.wa_can_access_client(client_id)) with check (public.wa_can_access_client(client_id));

create table if not exists public.wa_action_secrets (
  action_id uuid not null references public.wa_actions(id) on delete cascade,
  name text not null check (name ~ '^[a-z][a-z0-9_]{1,40}$'),
  sealed text not null,          -- 'v1:' + base64(iv ‖ testo cifrato)
  hint text,                     -- ultime 4 cifre, per riconoscerla nell'app
  updated_at timestamptz not null default now(),
  primary key (action_id, name)
);
alter table public.wa_action_secrets enable row level security;

create table if not exists public.wa_action_runs (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.wa_clients(id) on delete cascade,
  action_id uuid references public.wa_actions(id) on delete set null,
  kind text not null,
  operation text not null,                 -- book | reschedule | cancel | contact …
  conversation_id uuid references public.wa_conversations(id) on delete set null,
  message_id uuid,                         -- il messaggio con il riquadro di conferma
  status text not null default 'pending'
    check (status in ('pending', 'running', 'done', 'failed', 'cancelled', 'expired', 'superseded')),
  source text not null default 'assistant', -- assistant | owner
  summary jsonb,                           -- { title, lines[] } come lo ha visto il visitatore
  input jsonb not null default '{}'::jsonb,
  result jsonb,
  error text,                              -- dettaglio tecnico, solo per il titolare
  customer_name text,
  customer_contact text,
  idem_key text unique,
  is_test boolean not null default false,
  created_at timestamptz not null default now(),
  expires_at timestamptz,
  decided_at timestamptz,
  finished_at timestamptz
);
create index if not exists wa_action_runs_client on public.wa_action_runs (client_id, created_at desc);
create index if not exists wa_action_runs_pending on public.wa_action_runs (conversation_id) where status = 'pending';
alter table public.wa_action_runs enable row level security;
drop policy if exists wa_client_read on public.wa_action_runs;
create policy wa_client_read on public.wa_action_runs for select using (public.wa_can_access_client(client_id));

create table if not exists public.wa_bookings (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.wa_clients(id) on delete cascade,
  action_id uuid not null references public.wa_actions(id) on delete cascade,
  run_id uuid references public.wa_action_runs(id) on delete set null,
  conversation_id uuid references public.wa_conversations(id) on delete set null,
  code text not null unique,
  service_id text,
  service_name text,
  start_at timestamptz not null,
  end_at timestamptz not null,
  busy_until timestamptz not null,         -- fine + pausa tra appuntamenti
  timezone text not null,
  customer_name text,
  customer_contact text,
  notes text,
  status text not null default 'confirmed' check (status in ('confirmed', 'cancelled')),
  calendar_event_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  cancelled_at timestamptz,
  check (end_at > start_at and busy_until >= end_at)
);
do $$ begin
  alter table public.wa_bookings add constraint wa_bookings_no_overlap
    exclude using gist (action_id with =, tstzrange(start_at, busy_until, '[)') with &&) where (status = 'confirmed');
exception when duplicate_object or duplicate_table then null; end $$;
create index if not exists wa_bookings_client on public.wa_bookings (client_id, start_at);
create index if not exists wa_bookings_conv on public.wa_bookings (conversation_id);
alter table public.wa_bookings enable row level security;
drop policy if exists wa_client_read on public.wa_bookings;
create policy wa_client_read on public.wa_bookings for select using (public.wa_can_access_client(client_id));

alter table public.wa_messages add column if not exists blocks jsonb;

notify pgrst, 'reload schema';
