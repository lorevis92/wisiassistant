-- =====================================================================================================================
-- WiSiAgent — 0026: PORTALE CLIENTE white label, in sola lettura (uno per assistente).
-- Idempotente. Aggiunge solo tabelle nuove con prefisso wa_portal_; nessuna tabella o dato esistente viene modificato,
-- nessuna funzione o permesso esistente cambia.
--
--  - wa_portals: configurazione del portale (link, accesso, personalizzazione, privacy). Contiene l'hash della
--    password: RLS attiva SENZA policy = nessun accesso dal browser; la legge e la scrive solo la Edge Function
--    `portal` (service role), che per gli utenti WiSiAgent controlla prima wa_can_access_client.
--  - wa_portal_sessions: sessioni del portale (solo l'hash del token, con scadenza). Solo service role.
--  - wa_portal_login_attempts: tentativi di accesso falliti, per bloccare i tentativi ripetuti. Solo service role.
--  - wa_portal_reports: report pubblicati nel portale ("Pubblica nel portale cliente"). Membri con accesso al cliente.
--  - wa_portal_suggestions: "Suggerisci una miglioria" inviati dal cliente. Il cliente scrive solo passando dalla
--    funzione; i membri con accesso al cliente leggono e cambiano lo stato (nuovo, preso in carico, risolto).
-- =====================================================================================================================

create table if not exists public.wa_portals (
  client_id uuid primary key references public.wa_clients(id) on delete cascade,
  enabled boolean not null default false,
  slug text not null unique check (slug ~ '^[a-z0-9](?:[a-z0-9-]{1,58}[a-z0-9])$'),
  username text,
  password_hash text,
  password_set_at timestamptz,
  settings jsonb not null default '{}'::jsonb,   -- { name, logo_url, color, welcome, hide_brand, privacy }
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.wa_portals enable row level security;

create table if not exists public.wa_portal_sessions (
  token_hash text primary key,
  client_id uuid not null references public.wa_clients(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  last_seen_at timestamptz not null default now()
);
create index if not exists wa_portal_sessions_client on public.wa_portal_sessions (client_id);
create index if not exists wa_portal_sessions_expires on public.wa_portal_sessions (expires_at);
alter table public.wa_portal_sessions enable row level security;

create table if not exists public.wa_portal_login_attempts (
  key text primary key,                 -- "portal:<client>" o "ip:<client>:<ip>"
  failures int not null default 0,
  window_start timestamptz not null default now(),
  locked_until timestamptz
);
alter table public.wa_portal_login_attempts enable row level security;

create table if not exists public.wa_portal_reports (
  report_id uuid primary key references public.wa_reports(id) on delete cascade,
  client_id uuid not null references public.wa_clients(id) on delete cascade,
  published_at timestamptz not null default now(),
  published_by uuid default auth.uid()
);
create index if not exists wa_portal_reports_client on public.wa_portal_reports (client_id, published_at desc);
alter table public.wa_portal_reports enable row level security;
drop policy if exists wa_client_access on public.wa_portal_reports;
create policy wa_client_access on public.wa_portal_reports for all
  using (public.wa_can_access_client(client_id)) with check (public.wa_can_access_client(client_id));

create table if not exists public.wa_portal_suggestions (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.wa_clients(id) on delete cascade,
  message_id uuid references public.wa_messages(id) on delete set null,
  conversation_id uuid references public.wa_conversations(id) on delete set null,
  question text,                        -- la domanda come la vedeva il cliente (secondo la privacy del portale)
  answer text,                          -- la risposta su cui è stato scritto il suggerimento
  suggestion text not null check (char_length(suggestion) between 3 and 4000),
  status text not null default 'new' check (status in ('new', 'in_progress', 'resolved')),
  note text,                            -- nota interna di chi lo gestisce (non visibile al cliente)
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  resolved_at timestamptz
);
create index if not exists wa_portal_suggestions_client on public.wa_portal_suggestions (client_id, created_at desc);
alter table public.wa_portal_suggestions enable row level security;
-- lettura, cambio di stato ed eliminazione per chi ha accesso al cliente; l'inserimento passa solo dalla funzione
drop policy if exists wa_client_read on public.wa_portal_suggestions;
create policy wa_client_read on public.wa_portal_suggestions for select using (public.wa_can_access_client(client_id));
drop policy if exists wa_client_update on public.wa_portal_suggestions;
create policy wa_client_update on public.wa_portal_suggestions for update
  using (public.wa_can_access_client(client_id)) with check (public.wa_can_access_client(client_id));
drop policy if exists wa_client_delete on public.wa_portal_suggestions;
create policy wa_client_delete on public.wa_portal_suggestions for delete using (public.wa_can_access_client(client_id));

notify pgrst, 'reload schema';
