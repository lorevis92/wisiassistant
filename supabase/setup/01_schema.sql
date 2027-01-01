-- =====================================================================================================================
-- WiSiAgent — SCHEMA COMPLETO per un progetto Supabase VUOTO (generato da scripts/build-schema.mjs, non modificare a mano)
--
-- Contiene, nell'ordine, le migrazioni 0001 → 0041 di supabase/migrations: estensioni (vector, pgcrypto, pg_cron,
-- pg_net), tabelle wa_, funzioni, trigger, policy RLS, realtime, bucket di storage wa-documents (privato) e wa-avatars
-- (pubblico) con le loro policy, impostazioni iniziali in wa_settings (iscrizione libera spenta, Inbox e Lead spenti) e
-- il job pg_cron senza segreti wa_ratelimit_cleanup.
-- NON contiene: i job pg_cron con segreti (setup/02_cron.sql) e il primo amministratore (setup/03_first_admin.sql).
--
-- Uso: SQL Editor del nuovo progetto → incolla tutto → Run. Idempotente: si può rieseguire.
-- Nota: crea anche l'organizzazione "WiSiAgent" (slug interno storico 'sardesk', nome rinominabile; vuota, senza membri): 03_first_admin.sql ti rende owner.
-- =====================================================================================================================

-- =====================================================================================================================
-- >>> 0001_init.sql
-- =====================================================================================================================
-- WISI Assistant — schema iniziale
-- Eseguire in Supabase → SQL Editor (oppure `supabase db push`). Idempotente.
--
-- DB CONDIVISO ("wisinvaders"): tutti gli oggetti di questa app hanno prefisso wa_ (bucket: wa-documents).
-- Questa migration crea/sostituisce/elimina SOLO oggetti con prefisso wa_ e non tocca tabelle, funzioni
-- o policy di altre app. Le estensioni sono solo "create if not exists".

create extension if not exists vector;
create extension if not exists pgcrypto;
create extension if not exists pg_cron;
create extension if not exists pg_net;

-- ============================================================ CLIENTS
create table if not exists public.wa_clients (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  name text not null,
  slug text not null unique,
  domain text,
  status text not null default 'new', -- new | mapping | crawling | indexing | ready | paused | error
  -- AI
  model text not null default 'anthropic/claude-haiku-5-5', -- provider/model-id (vedi src/lib/models.js)
  language text not null default 'auto',
  instructions text,
  confidence_threshold numeric not null default 0.35,
  temperature numeric not null default 0.2,
  -- crawling
  include_patterns text[] not null default '{}',
  exclude_patterns text[] not null default '{}',
  last_crawl_at timestamptz,
  -- channels & widget
  channels text[] not null default '{web,standalone}',
  allowed_domains text[] not null default '{}',
  widget jsonb not null default '{}'::jsonb,
  rate_limit_per_hour int not null default 60,
  escalation_email text,
  telegram_bot_token text,
  whatsapp_phone_id text,
  whatsapp_token text,
  -- reports
  report_frequency text not null default 'none', -- none | weekly | biweekly | monthly
  report_recipients text[] not null default '{}',
  report_auto_send boolean not null default false,
  last_report_at timestamptz
);

-- ============================================================ PAGES (site pages + manual docs/faq/text)
create table if not exists public.wa_pages (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.wa_clients(id) on delete cascade,
  created_at timestamptz not null default now(),
  url text not null,            -- page URL, or wisi://doc/<id> for manual content
  title text,
  kind text not null default 'page', -- page | document | faq | text
  status text not null default 'pending', -- pending | ok | failed | empty
  enabled boolean not null default true,
  chunk_count int not null default 0,
  word_count int not null default 0,
  content_hash text,
  error text,
  storage_path text,
  link text,                    -- link to propose for manual content
  last_crawled_at timestamptz,
  unique (client_id, url)
);
create index if not exists wa_pages_client_idx on public.wa_pages(client_id);

-- ============================================================ CHUNKS (pgvector)
create table if not exists public.wa_chunks (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.wa_clients(id) on delete cascade,
  page_id uuid not null references public.wa_pages(id) on delete cascade,
  idx int not null,
  content text not null,
  url text not null,           -- page URL
  anchor text,                 -- #section-id when available → url#anchor
  heading_path text,           -- "H1 > H2 > H3"
  title text,
  embedding vector(1536),
  token_count int
);
create index if not exists wa_chunks_client_idx on public.wa_chunks(client_id);
create index if not exists wa_chunks_page_idx on public.wa_chunks(page_id);
-- HNSW works well up to millions of rows; cosine distance
create index if not exists wa_chunks_embedding_idx on public.wa_chunks using hnsw (embedding vector_cosine_ops);

-- ============================================================ CRAWL JOBS
create table if not exists public.wa_crawl_jobs (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.wa_clients(id) on delete cascade,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  status text not null default 'queued', -- queued | running | done | error | cancelled
  total_count int not null default 0,
  done_count int not null default 0,
  error_count int not null default 0,
  current_url text,
  error text
);
create index if not exists wa_crawl_jobs_client_idx on public.wa_crawl_jobs(client_id, created_at desc);

-- ============================================================ CONVERSATIONS / MESSAGES
create table if not exists public.wa_conversations (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.wa_clients(id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  channel text not null default 'web', -- web | standalone | telegram | whatsapp | instagram | messenger | email
  external_id text,            -- telegram chat id / whatsapp wa_id / ...
  status text not null default 'open', -- open | resolved | escalated | human
  escalation_reason text,
  visitor_id text,
  visitor_label text,
  page_url text,
  lead_name text,
  lead_email text,
  lead_phone text,
  last_message text,
  message_count int not null default 0,
  language text
);
create index if not exists wa_conversations_client_idx on public.wa_conversations(client_id, created_at desc);
create index if not exists wa_conversations_status_idx on public.wa_conversations(status);
create index if not exists wa_conversations_external_idx on public.wa_conversations(client_id, channel, external_id);

create table if not exists public.wa_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.wa_conversations(id) on delete cascade,
  created_at timestamptz not null default now(),
  role text not null, -- user | assistant | human
  content text not null,
  sources jsonb,       -- [{url, anchor, title, heading_path, score}]
  no_answer boolean not null default false, -- set on the USER message when the bot had no confident answer
  feedback smallint,   -- 1 | -1
  model text,
  tokens_in int,
  tokens_out int
);
create index if not exists wa_messages_conv_idx on public.wa_messages(conversation_id, created_at);

-- keep conversation summary fields in sync
create or replace function public.wa_on_message_insert() returns trigger language plpgsql as $$
begin
  update public.wa_conversations
     set last_message = left(new.content, 200),
         message_count = message_count + 1,
         updated_at = now()
   where id = new.conversation_id;
  return new;
end $$;
drop trigger if exists wa_messages_after_insert on public.wa_messages;
create trigger wa_messages_after_insert after insert on public.wa_messages for each row execute function public.wa_on_message_insert();

-- ============================================================ LEADS
create table if not exists public.wa_leads (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.wa_clients(id) on delete cascade,
  conversation_id uuid references public.wa_conversations(id) on delete set null,
  created_at timestamptz not null default now(),
  name text, email text, phone text, channel text
);
create index if not exists wa_leads_client_idx on public.wa_leads(client_id, created_at desc);

-- ============================================================ REPORTS
create table if not exists public.wa_reports (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.wa_clients(id) on delete cascade,
  created_at timestamptz not null default now(),
  period_start date not null,
  period_end date not null,
  subject text,
  body_md text,
  stats jsonb,
  recipients text[] not null default '{}',
  status text not null default 'draft', -- draft | approved | sent | error
  sent_at timestamptz,
  error text
);
create index if not exists wa_reports_client_idx on public.wa_reports(client_id, created_at desc);

-- ============================================================ RATE LIMIT (per visitor / hour)
create table if not exists public.wa_rate_limits (
  key text primary key,
  window_start timestamptz not null,
  count int not null default 0
);

-- ============================================================ RPC: vector search
create or replace function public.wa_match_chunks(
  p_client_id uuid,
  p_embedding vector(1536),
  p_match_count int default 8,
  p_min_similarity float default 0.0
) returns table (
  id uuid, page_id uuid, content text, url text, anchor text, heading_path text, title text, similarity float
) language sql stable as $$
  select c.id, c.page_id, c.content, c.url, c.anchor, c.heading_path, c.title,
         1 - (c.embedding <=> p_embedding) as similarity
    from public.wa_chunks c
    join public.wa_pages p on p.id = c.page_id
   where c.client_id = p_client_id
     and p.enabled = true
     and 1 - (c.embedding <=> p_embedding) >= p_min_similarity
   order by c.embedding <=> p_embedding
   limit p_match_count;
$$;

-- ============================================================ RPC: rate limit check (returns true if allowed)
create or replace function public.wa_check_rate_limit(p_key text, p_limit int) returns boolean language plpgsql as $$
declare r record;
begin
  select * into r from public.wa_rate_limits where key = p_key for update;
  if not found then
    insert into public.wa_rate_limits(key, window_start, count) values (p_key, now(), 1);
    return true;
  end if;
  if r.window_start < now() - interval '1 hour' then
    update public.wa_rate_limits set window_start = now(), count = 1 where key = p_key;
    return true;
  end if;
  if r.count >= p_limit then return false; end if;
  update public.wa_rate_limits set count = count + 1 where key = p_key;
  return true;
end $$;

-- ============================================================ VIEW: stats per client (dashboard)
-- security_invoker: la vista rispetta le RLS delle tabelle sottostanti (solo admin)
create or replace view public.wa_client_stats with (security_invoker = true) as
select c.id as client_id,
  (select count(*) from public.wa_pages p where p.client_id = c.id and p.status = 'ok' and p.enabled) as pages_indexed,
  (select coalesce(sum(p.chunk_count),0) from public.wa_pages p where p.client_id = c.id and p.enabled) as chunks,
  (select count(*) from public.wa_conversations v where v.client_id = c.id and v.created_at > now() - interval '30 days') as conversations_30d,
  (select count(*) from public.wa_messages m join public.wa_conversations v on v.id = m.conversation_id where v.client_id = c.id and m.created_at > now() - interval '30 days') as messages_30d,
  (select count(*) from public.wa_conversations v where v.client_id = c.id and v.status in ('escalated','human')) as open_escalations,
  (select count(*) from public.wa_leads l where l.client_id = c.id) as leads,
  (select case when count(*) = 0 then null else round(100.0 * count(*) filter (where v.status not in ('escalated','human')) / count(*)) end
     from public.wa_conversations v where v.client_id = c.id and v.created_at > now() - interval '30 days') as resolution_rate
from public.wa_clients c;

-- ============================================================ updated_at
create or replace function public.wa_touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;
drop trigger if exists wa_clients_touch on public.wa_clients;
create trigger wa_clients_touch before update on public.wa_clients for each row execute function public.wa_touch_updated_at();

-- ============================================================ ADMINS
-- Solo gli utenti in wa_admins accedono ai dati di WISI Assistant. Gli altri utenti di auth.users
-- (che appartengono ad altre app del DB condiviso) non vedono nulla.
create table if not exists public.wa_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.wa_admins enable row level security; -- nessuna policy: si legge solo via wa_is_admin() o service role

create or replace function public.wa_is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.wa_admins where user_id = auth.uid());
$$;
revoke execute on function public.wa_is_admin() from public, anon;
grant execute on function public.wa_is_admin() to authenticated, service_role;


-- RPC usate solo dalle edge functions (service role): niente accesso anonimo
revoke execute on function public.wa_match_chunks(uuid, vector, int, float) from public, anon;
revoke execute on function public.wa_check_rate_limit(text, int) from public, anon;

-- ============================================================ RLS
-- Accesso completo solo agli admin (wa_is_admin()). Public (anon) has NO direct table access:
-- the widget / standalone page / channels go only through the edge functions (service role).
alter table public.wa_clients enable row level security;
alter table public.wa_pages enable row level security;
alter table public.wa_chunks enable row level security;
alter table public.wa_crawl_jobs enable row level security;
alter table public.wa_conversations enable row level security;
alter table public.wa_messages enable row level security;
alter table public.wa_leads enable row level security;
alter table public.wa_reports enable row level security;
alter table public.wa_rate_limits enable row level security;

do $$
declare t text;
begin
  foreach t in array array['wa_clients','wa_pages','wa_chunks','wa_crawl_jobs','wa_conversations','wa_messages','wa_leads','wa_reports','wa_rate_limits'] loop
    execute format('drop policy if exists wa_admin_all on public.%I', t);
    execute format('create policy wa_admin_all on public.%I for all to authenticated using (public.wa_is_admin()) with check (public.wa_is_admin())', t);
  end loop;
end $$;

-- ============================================================ REALTIME
do $$ begin
  alter publication supabase_realtime add table public.wa_clients;
exception when others then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.wa_pages;
exception when others then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.wa_crawl_jobs;
exception when others then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.wa_conversations;
exception when others then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.wa_messages;
exception when others then null; end $$;

-- ============================================================ STORAGE (wa-documents bucket, private)
insert into storage.buckets (id, name, public) values ('wa-documents', 'wa-documents', false) on conflict (id) do nothing;
drop policy if exists wa_documents_admin on storage.objects;
create policy wa_documents_admin on storage.objects for all to authenticated
  using (bucket_id = 'wa-documents' and public.wa_is_admin())
  with check (bucket_id = 'wa-documents' and public.wa_is_admin());

-- =====================================================================================================================
-- >>> 0003_recrawl.sql
-- =====================================================================================================================
-- Re-crawl automatico dei siti dei clienti.
-- Idempotente. DB condiviso: tocca solo oggetti con prefisso wa_.
--
-- Ogni cliente ha una frequenza (none | daily | weekly | monthly) impostabile in Impostazioni → Crawling.
-- Ogni giorno alle 02:30 UTC pg_cron chiama il crawler (POST /recrawl/scheduled): il crawler decide quali clienti
-- sono da aggiornare, rimappa il sito, applica le regole include/exclude, indicizza le pagine nuove, ri-embedda solo
-- quelle cambiate (content_hash) e disattiva quelle sparite (status 'gone'). Documenti, FAQ e testi manuali
-- (kind <> 'page') non vengono mai toccati.
--
-- PRIMA di eseguire la parte cron: sostituisci <CRAWLER_URL> (es. https://wisi-crawler.up.railway.app)
-- e <CRAWLER_SECRET> (lo stesso valore della variabile CRAWLER_SECRET del servizio crawler su Railway).

-- ------------------------------------------------------------ clients: frequenza ed esito ultimo re-crawl
alter table public.wa_clients add column if not exists recrawl_frequency text not null default 'none'; -- none | daily | weekly | monthly
alter table public.wa_clients add column if not exists last_recrawl_at timestamptz;
alter table public.wa_clients add column if not exists last_recrawl_status text;   -- running | done | error | skipped
alter table public.wa_clients add column if not exists last_recrawl_error text;
alter table public.wa_clients add column if not exists last_recrawl_job_id uuid;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'wa_clients_recrawl_frequency_chk') then
    alter table public.wa_clients add constraint wa_clients_recrawl_frequency_chk
      check (recrawl_frequency in ('none', 'daily', 'weekly', 'monthly'));
  end if;
end $$;

-- ------------------------------------------------------------ crawl jobs: storico esecuzioni con esito
alter table public.wa_crawl_jobs add column if not exists trigger text not null default 'manual'; -- manual | scheduled | manual_recrawl
alter table public.wa_crawl_jobs add column if not exists mapped_count int;
alter table public.wa_crawl_jobs add column if not exists new_count int not null default 0;
alter table public.wa_crawl_jobs add column if not exists updated_count int not null default 0;
alter table public.wa_crawl_jobs add column if not exists unchanged_count int not null default 0;
alter table public.wa_crawl_jobs add column if not exists removed_count int not null default 0;
alter table public.wa_crawl_jobs add column if not exists summary text;
-- status ora può valere anche: mapping | skipped

-- =====================================================================================================================
-- >>> 0004_widget_avatars.sql
-- =====================================================================================================================
-- Immagini profilo del widget (pallino + testata), caricate da Impostazioni → Aspetto.
-- Idempotente. DB condiviso: tocca solo il bucket wa-avatars e le sue policy (prefisso wa_).
--
-- Bucket pubblico in lettura: il widget sui siti dei clienti mostra l'immagine tramite URL pubblico
-- (/storage/v1/object/public/wa-avatars/<client_id>/avatar-<timestamp>.webp), senza login.
-- Scrittura, modifica e cancellazione solo per gli admin (public.wa_is_admin()).
-- Le immagini vengono già ritagliate quadrate e ridimensionate a 256 px nel pannello admin.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('wa-avatars', 'wa-avatars', true, 2097152, array['image/webp', 'image/png', 'image/jpeg'])
on conflict (id) do update
  set public = true,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists wa_avatars_admin_select on storage.objects;
create policy wa_avatars_admin_select on storage.objects for select to authenticated
  using (bucket_id = 'wa-avatars' and public.wa_is_admin());

drop policy if exists wa_avatars_admin_insert on storage.objects;
create policy wa_avatars_admin_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'wa-avatars' and public.wa_is_admin());

drop policy if exists wa_avatars_admin_update on storage.objects;
create policy wa_avatars_admin_update on storage.objects for update to authenticated
  using (bucket_id = 'wa-avatars' and public.wa_is_admin())
  with check (bucket_id = 'wa-avatars' and public.wa_is_admin());

drop policy if exists wa_avatars_admin_delete on storage.objects;
create policy wa_avatars_admin_delete on storage.objects for delete to authenticated
  using (bucket_id = 'wa-avatars' and public.wa_is_admin());

-- =====================================================================================================================
-- >>> 0005_schema_recovery.sql
-- =====================================================================================================================
-- =====================================================================================================
-- WISI Assistant — RECUPERO SCHEMA (allinea il database al codice in un solo passaggio)
--
-- Quando usarlo: se in produzione mancano migrazioni (es. errore "Could not find the 'recrawl_frequency'
-- column of 'wa_clients' in the schema cache"). Riunisce 0001 + 0003 + 0004 (e la parte di 0002 che non
-- richiede segreti) in forma idempotente: si può eseguire anche più volte, su un DB vuoto, parziale o già a posto.
--
-- Come: Supabase → SQL Editor → incolla tutto → Run.
--
-- Sicurezza dati: non cancella né riscrive dati. Crea solo ciò che manca (IF NOT EXISTS), aggiunge colonne
-- mancanti con valori di default, sostituisce funzioni / viste / policy / trigger con la versione attuale.
-- DB condiviso: tocca solo oggetti con prefisso wa_ (bucket wa-documents, wa-avatars).
--
-- NON incluso (richiede valori segreti, vedi 0002_cron.sql e 0003_recrawl.sql): i job pg_cron `wa_reports`
-- (report automatici) e `wa_recrawl` (re-crawl automatico). Senza di essi l'app funziona; mancano solo le
-- esecuzioni pianificate.
-- =====================================================================================================

-- ------------------------------------------------------------------------------ estensioni
create extension if not exists vector;
create extension if not exists pgcrypto;
create extension if not exists pg_cron;
create extension if not exists pg_net;

-- ------------------------------------------------------------------------------ tabelle (forma minima)
-- Se una tabella esiste già non viene toccata qui; le colonne mancanti si aggiungono più sotto.
create table if not exists public.wa_clients (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text not null unique
);
create table if not exists public.wa_pages (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.wa_clients(id) on delete cascade,
  url text not null
);
create table if not exists public.wa_chunks (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.wa_clients(id) on delete cascade,
  page_id uuid not null references public.wa_pages(id) on delete cascade,
  idx int not null default 0,
  content text not null default '',
  url text not null default ''
);
create table if not exists public.wa_crawl_jobs (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.wa_clients(id) on delete cascade
);
create table if not exists public.wa_conversations (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.wa_clients(id) on delete cascade
);
create table if not exists public.wa_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.wa_conversations(id) on delete cascade,
  role text not null default 'user',
  content text not null default ''
);
create table if not exists public.wa_leads (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.wa_clients(id) on delete cascade
);
create table if not exists public.wa_reports (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.wa_clients(id) on delete cascade,
  period_start date not null default current_date,
  period_end date not null default current_date
);
create table if not exists public.wa_rate_limits (
  key text primary key,
  window_start timestamptz not null default now(),
  count int not null default 0
);
create table if not exists public.wa_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

-- ------------------------------------------------------------------------------ colonne (tutte quelle usate dal codice)
-- wa_clients
alter table public.wa_clients add column if not exists created_at timestamptz not null default now();
alter table public.wa_clients add column if not exists updated_at timestamptz not null default now();
alter table public.wa_clients add column if not exists domain text;
alter table public.wa_clients add column if not exists status text not null default 'new';
alter table public.wa_clients add column if not exists model text not null default 'anthropic/claude-haiku-5-5';
alter table public.wa_clients add column if not exists language text not null default 'auto';
alter table public.wa_clients add column if not exists instructions text;
alter table public.wa_clients add column if not exists confidence_threshold numeric not null default 0.35;
alter table public.wa_clients add column if not exists temperature numeric not null default 0.2;
alter table public.wa_clients add column if not exists include_patterns text[] not null default '{}';
alter table public.wa_clients add column if not exists exclude_patterns text[] not null default '{}';
alter table public.wa_clients add column if not exists last_crawl_at timestamptz;
alter table public.wa_clients add column if not exists channels text[] not null default '{web,standalone}';
alter table public.wa_clients add column if not exists allowed_domains text[] not null default '{}';
alter table public.wa_clients add column if not exists widget jsonb not null default '{}'::jsonb;
alter table public.wa_clients add column if not exists rate_limit_per_hour int not null default 60;
alter table public.wa_clients add column if not exists escalation_email text;
alter table public.wa_clients add column if not exists telegram_bot_token text;
alter table public.wa_clients add column if not exists whatsapp_phone_id text;
alter table public.wa_clients add column if not exists whatsapp_token text;
alter table public.wa_clients add column if not exists report_frequency text not null default 'none';
alter table public.wa_clients add column if not exists report_recipients text[] not null default '{}';
alter table public.wa_clients add column if not exists report_auto_send boolean not null default false;
alter table public.wa_clients add column if not exists last_report_at timestamptz;
-- (0003) re-crawl automatico
alter table public.wa_clients add column if not exists recrawl_frequency text not null default 'none';
alter table public.wa_clients add column if not exists last_recrawl_at timestamptz;
alter table public.wa_clients add column if not exists last_recrawl_status text;
alter table public.wa_clients add column if not exists last_recrawl_error text;
alter table public.wa_clients add column if not exists last_recrawl_job_id uuid;
-- widget: mai NULL (il widget legge colori, avatar, testi da qui)
update public.wa_clients set widget = '{}'::jsonb where widget is null or jsonb_typeof(widget) <> 'object';

-- wa_pages
alter table public.wa_pages add column if not exists created_at timestamptz not null default now();
alter table public.wa_pages add column if not exists title text;
alter table public.wa_pages add column if not exists kind text not null default 'page';
alter table public.wa_pages add column if not exists status text not null default 'pending';
alter table public.wa_pages add column if not exists enabled boolean not null default true;
alter table public.wa_pages add column if not exists chunk_count int not null default 0;
alter table public.wa_pages add column if not exists word_count int not null default 0;
alter table public.wa_pages add column if not exists content_hash text;
alter table public.wa_pages add column if not exists error text;
alter table public.wa_pages add column if not exists storage_path text;
alter table public.wa_pages add column if not exists link text;
alter table public.wa_pages add column if not exists last_crawled_at timestamptz;

-- wa_chunks
alter table public.wa_chunks add column if not exists anchor text;
alter table public.wa_chunks add column if not exists heading_path text;
alter table public.wa_chunks add column if not exists title text;
alter table public.wa_chunks add column if not exists embedding vector(1536);
alter table public.wa_chunks add column if not exists token_count int;

-- wa_crawl_jobs
alter table public.wa_crawl_jobs add column if not exists created_at timestamptz not null default now();
alter table public.wa_crawl_jobs add column if not exists started_at timestamptz;
alter table public.wa_crawl_jobs add column if not exists finished_at timestamptz;
alter table public.wa_crawl_jobs add column if not exists status text not null default 'queued';
alter table public.wa_crawl_jobs add column if not exists total_count int not null default 0;
alter table public.wa_crawl_jobs add column if not exists done_count int not null default 0;
alter table public.wa_crawl_jobs add column if not exists error_count int not null default 0;
alter table public.wa_crawl_jobs add column if not exists current_url text;
alter table public.wa_crawl_jobs add column if not exists error text;
-- (0003) storico esecuzioni
alter table public.wa_crawl_jobs add column if not exists trigger text not null default 'manual';
alter table public.wa_crawl_jobs add column if not exists mapped_count int;
alter table public.wa_crawl_jobs add column if not exists new_count int not null default 0;
alter table public.wa_crawl_jobs add column if not exists updated_count int not null default 0;
alter table public.wa_crawl_jobs add column if not exists unchanged_count int not null default 0;
alter table public.wa_crawl_jobs add column if not exists removed_count int not null default 0;
alter table public.wa_crawl_jobs add column if not exists summary text;

-- wa_conversations
alter table public.wa_conversations add column if not exists created_at timestamptz not null default now();
alter table public.wa_conversations add column if not exists updated_at timestamptz not null default now();
alter table public.wa_conversations add column if not exists channel text not null default 'web';
alter table public.wa_conversations add column if not exists external_id text;
alter table public.wa_conversations add column if not exists status text not null default 'open';
alter table public.wa_conversations add column if not exists escalation_reason text;
alter table public.wa_conversations add column if not exists visitor_id text;
alter table public.wa_conversations add column if not exists visitor_label text;
alter table public.wa_conversations add column if not exists page_url text;
alter table public.wa_conversations add column if not exists lead_name text;
alter table public.wa_conversations add column if not exists lead_email text;
alter table public.wa_conversations add column if not exists lead_phone text;
alter table public.wa_conversations add column if not exists last_message text;
alter table public.wa_conversations add column if not exists message_count int not null default 0;
alter table public.wa_conversations add column if not exists language text;

-- wa_messages
alter table public.wa_messages add column if not exists created_at timestamptz not null default now();
alter table public.wa_messages add column if not exists sources jsonb;
alter table public.wa_messages add column if not exists no_answer boolean not null default false;
alter table public.wa_messages add column if not exists feedback smallint;
alter table public.wa_messages add column if not exists model text;
alter table public.wa_messages add column if not exists tokens_in int;
alter table public.wa_messages add column if not exists tokens_out int;

-- wa_leads
alter table public.wa_leads add column if not exists conversation_id uuid references public.wa_conversations(id) on delete set null;
alter table public.wa_leads add column if not exists created_at timestamptz not null default now();
alter table public.wa_leads add column if not exists name text;
alter table public.wa_leads add column if not exists email text;
alter table public.wa_leads add column if not exists phone text;
alter table public.wa_leads add column if not exists channel text;

-- wa_reports
alter table public.wa_reports add column if not exists created_at timestamptz not null default now();
alter table public.wa_reports add column if not exists subject text;
alter table public.wa_reports add column if not exists body_md text;
alter table public.wa_reports add column if not exists stats jsonb;
alter table public.wa_reports add column if not exists recipients text[] not null default '{}';
alter table public.wa_reports add column if not exists status text not null default 'draft';
alter table public.wa_reports add column if not exists sent_at timestamptz;
alter table public.wa_reports add column if not exists error text;

-- ------------------------------------------------------------------------------ vincoli e indici
-- unicità (client_id, url): serve all'upsert del crawler (on_conflict=client_id,url)
do $$ begin
  if not exists (
    select 1 from pg_index i
    where i.indrelid = 'public.wa_pages'::regclass and i.indisunique
      and (select array_agg(a.attname::text order by a.attname) from pg_attribute a
           where a.attrelid = i.indrelid and a.attnum = any(i.indkey)) = array['client_id', 'url']
  ) then
    create unique index wa_pages_client_url_uniq on public.wa_pages(client_id, url);
  end if;
end $$;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'wa_clients_recrawl_frequency_chk') then
    update public.wa_clients set recrawl_frequency = 'none' where recrawl_frequency not in ('none', 'daily', 'weekly', 'monthly');
    alter table public.wa_clients add constraint wa_clients_recrawl_frequency_chk
      check (recrawl_frequency in ('none', 'daily', 'weekly', 'monthly'));
  end if;
end $$;

create index if not exists wa_pages_client_idx on public.wa_pages(client_id);
create index if not exists wa_chunks_client_idx on public.wa_chunks(client_id);
create index if not exists wa_chunks_page_idx on public.wa_chunks(page_id);
create index if not exists wa_chunks_embedding_idx on public.wa_chunks using hnsw (embedding vector_cosine_ops);
create index if not exists wa_crawl_jobs_client_idx on public.wa_crawl_jobs(client_id, created_at desc);
create index if not exists wa_conversations_client_idx on public.wa_conversations(client_id, created_at desc);
create index if not exists wa_conversations_status_idx on public.wa_conversations(status);
create index if not exists wa_conversations_external_idx on public.wa_conversations(client_id, channel, external_id);
create index if not exists wa_messages_conv_idx on public.wa_messages(conversation_id, created_at);
create index if not exists wa_leads_client_idx on public.wa_leads(client_id, created_at desc);
create index if not exists wa_reports_client_idx on public.wa_reports(client_id, created_at desc);

-- ------------------------------------------------------------------------------ funzioni e trigger
create or replace function public.wa_on_message_insert() returns trigger language plpgsql as $$
begin
  update public.wa_conversations
     set last_message = left(new.content, 200),
         message_count = message_count + 1,
         updated_at = now()
   where id = new.conversation_id;
  return new;
end $$;
drop trigger if exists wa_messages_after_insert on public.wa_messages;
create trigger wa_messages_after_insert after insert on public.wa_messages for each row execute function public.wa_on_message_insert();

create or replace function public.wa_touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;
drop trigger if exists wa_clients_touch on public.wa_clients;
create trigger wa_clients_touch before update on public.wa_clients for each row execute function public.wa_touch_updated_at();

create or replace function public.wa_match_chunks(
  p_client_id uuid,
  p_embedding vector(1536),
  p_match_count int default 8,
  p_min_similarity float default 0.0
) returns table (
  id uuid, page_id uuid, content text, url text, anchor text, heading_path text, title text, similarity float
) language sql stable as $$
  select c.id, c.page_id, c.content, c.url, c.anchor, c.heading_path, c.title,
         1 - (c.embedding <=> p_embedding) as similarity
    from public.wa_chunks c
    join public.wa_pages p on p.id = c.page_id
   where c.client_id = p_client_id
     and p.enabled = true
     and 1 - (c.embedding <=> p_embedding) >= p_min_similarity
   order by c.embedding <=> p_embedding
   limit p_match_count;
$$;

create or replace function public.wa_check_rate_limit(p_key text, p_limit int) returns boolean language plpgsql as $$
declare r record;
begin
  select * into r from public.wa_rate_limits where key = p_key for update;
  if not found then
    insert into public.wa_rate_limits(key, window_start, count) values (p_key, now(), 1);
    return true;
  end if;
  if r.window_start < now() - interval '1 hour' then
    update public.wa_rate_limits set window_start = now(), count = 1 where key = p_key;
    return true;
  end if;
  if r.count >= p_limit then return false; end if;
  update public.wa_rate_limits set count = count + 1 where key = p_key;
  return true;
end $$;

alter table public.wa_admins enable row level security;
create or replace function public.wa_is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.wa_admins where user_id = auth.uid());
$$;

revoke execute on function public.wa_is_admin() from public, anon;
grant execute on function public.wa_is_admin() to authenticated, service_role;
revoke execute on function public.wa_match_chunks(uuid, vector, int, float) from public, anon;
revoke execute on function public.wa_check_rate_limit(text, int) from public, anon;
grant execute on function public.wa_match_chunks(uuid, vector, int, float) to service_role;
grant execute on function public.wa_check_rate_limit(text, int) to service_role;


-- ------------------------------------------------------------------------------ vista statistiche (dashboard)
create or replace view public.wa_client_stats with (security_invoker = true) as
select c.id as client_id,
  (select count(*) from public.wa_pages p where p.client_id = c.id and p.status = 'ok' and p.enabled) as pages_indexed,
  (select coalesce(sum(p.chunk_count),0) from public.wa_pages p where p.client_id = c.id and p.enabled) as chunks,
  (select count(*) from public.wa_conversations v where v.client_id = c.id and v.created_at > now() - interval '30 days') as conversations_30d,
  (select count(*) from public.wa_messages m join public.wa_conversations v on v.id = m.conversation_id where v.client_id = c.id and m.created_at > now() - interval '30 days') as messages_30d,
  (select count(*) from public.wa_conversations v where v.client_id = c.id and v.status in ('escalated','human')) as open_escalations,
  (select count(*) from public.wa_leads l where l.client_id = c.id) as leads,
  (select case when count(*) = 0 then null else round(100.0 * count(*) filter (where v.status not in ('escalated','human')) / count(*)) end
     from public.wa_conversations v where v.client_id = c.id and v.created_at > now() - interval '30 days') as resolution_rate
from public.wa_clients c;

-- ------------------------------------------------------------------------------ RLS: accesso solo agli admin
-- (widget, pagina standalone e canali passano dalle Edge Functions con service role)
do $$
declare t text;
begin
  foreach t in array array['wa_clients','wa_pages','wa_chunks','wa_crawl_jobs','wa_conversations','wa_messages','wa_leads','wa_reports','wa_rate_limits'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists wa_admin_all on public.%I', t);
    execute format('create policy wa_admin_all on public.%I for all to authenticated using (public.wa_is_admin()) with check (public.wa_is_admin())', t);
  end loop;
end $$;

-- ------------------------------------------------------------------------------ realtime (aggiornamenti live in dashboard)
do $$
declare t text;
begin
  foreach t in array array['wa_clients','wa_pages','wa_crawl_jobs','wa_conversations','wa_messages'] loop
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      begin
        execute format('alter publication supabase_realtime add table public.%I', t);
      exception when others then raise notice 'realtime: % non aggiunta (%)', t, sqlerrm;
      end;
    end if;
  end loop;
end $$;

-- ------------------------------------------------------------------------------ storage
-- wa-documents: privato, documenti caricati in Knowledge
insert into storage.buckets (id, name, public) values ('wa-documents', 'wa-documents', false) on conflict (id) do nothing;
drop policy if exists wa_documents_admin on storage.objects;
create policy wa_documents_admin on storage.objects for all to authenticated
  using (bucket_id = 'wa-documents' and public.wa_is_admin())
  with check (bucket_id = 'wa-documents' and public.wa_is_admin());

-- (0004) wa-avatars: pubblico in lettura (immagini del widget), scrittura solo admin
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('wa-avatars', 'wa-avatars', true, 2097152, array['image/webp', 'image/png', 'image/jpeg'])
on conflict (id) do update
  set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
drop policy if exists wa_avatars_admin_select on storage.objects;
create policy wa_avatars_admin_select on storage.objects for select to authenticated
  using (bucket_id = 'wa-avatars' and public.wa_is_admin());
drop policy if exists wa_avatars_admin_insert on storage.objects;
create policy wa_avatars_admin_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'wa-avatars' and public.wa_is_admin());
drop policy if exists wa_avatars_admin_update on storage.objects;
create policy wa_avatars_admin_update on storage.objects for update to authenticated
  using (bucket_id = 'wa-avatars' and public.wa_is_admin())
  with check (bucket_id = 'wa-avatars' and public.wa_is_admin());
drop policy if exists wa_avatars_admin_delete on storage.objects;
create policy wa_avatars_admin_delete on storage.objects for delete to authenticated
  using (bucket_id = 'wa-avatars' and public.wa_is_admin());

-- ------------------------------------------------------------------------------ cron senza segreti (0002)
do $$ begin
  if exists (select 1 from cron.job where jobname = 'wa_ratelimit_cleanup') then
    perform cron.unschedule('wa_ratelimit_cleanup');
  end if;
  perform cron.schedule('wa_ratelimit_cleanup', '15 3 * * *', $c$ delete from public.wa_rate_limits where window_start < now() - interval '2 hours'; $c$);
exception when others then raise notice 'pg_cron non disponibile: %', sqlerrm;
end $$;

-- ------------------------------------------------------------------------------ verifica + cache dello schema
do $$
declare missing text;
begin
  select string_agg(c, ', ') into missing from unnest(array['recrawl_frequency','last_recrawl_at','last_recrawl_status','last_recrawl_error','last_recrawl_job_id','widget']) c
  where not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'wa_clients' and column_name = c);
  if missing is not null then raise exception 'Colonne ancora mancanti in wa_clients: %', missing; end if;
  raise notice 'WISI Assistant: schema allineato.';
end $$;

-- PostgREST (API di Supabase) ricarica lo schema: sparisce l'errore "... in the schema cache"

-- =====================================================================================================================
-- >>> 0006_organizations.sql
-- =====================================================================================================================
-- =====================================================================================================================
-- WiSiAgent — 0006: ORGANIZZAZIONI, RUOLI, INVITI E CONTROLLI DI ACCESSO
--
-- Cosa fa (idempotente: si può eseguire più volte, non cancella dati):
--   1. nuove tabelle: wa_organizations, wa_org_members (owner / admin / collaborator), wa_client_assignments,
--      wa_invites, wa_settings (impostazioni globali, es. iscrizione libera)
--   2. wa_clients.org_id: ogni cliente appartiene a un'organizzazione
--   3. funzioni di accesso (security definer, senza ricorsioni): wa_is_member, wa_org_role, wa_is_org_admin,
--      wa_can_access_client, wa_can_access_conversation, wa_can_access_storage_path
--   4. RLS riscritta su TUTTE le tabelle wa_ e sui bucket wa-documents / wa-avatars
--   5. funzioni per team e inviti (le uniche vie per cambiare membri, ruoli, assegnazioni, inviti)
--   6. migrazione dati: organizzazione "WiSiAgent", amministratori attuali (wa_admins) → owner + admin,
--      tutti i clienti esistenti → organizzazione WiSiAgent
--
-- DB condiviso: tocca solo oggetti con prefisso wa_ (e le policy wa_ sui bucket wa-).
-- Ritorno indietro: supabase/migrations/0006_organizations_rollback.sql
-- =====================================================================================================================

-- ------------------------------------------------------------------------------ 1. tabelle
create table if not exists public.wa_organizations (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name text not null,
  -- piano e limiti: per i pagamenti futuri. null = nessun limite. Li cambia solo il service role / SQL Editor.
  plan text not null default 'free',
  limits jsonb not null default '{"clients": null, "messages_per_month": null, "members": null}'::jsonb,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.wa_org_members (
  org_id uuid not null references public.wa_organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('owner', 'admin', 'collaborator')),
  email text,                                   -- copia per mostrarla nel Team (auth.users non è leggibile dal client)
  invited_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (org_id, user_id)
);
-- un solo owner per organizzazione
create unique index if not exists wa_org_members_one_owner on public.wa_org_members (org_id) where role = 'owner';
create index if not exists wa_org_members_user on public.wa_org_members (user_id);

create table if not exists public.wa_client_assignments (
  client_id uuid not null references public.wa_clients(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  org_id uuid not null references public.wa_organizations(id) on delete cascade,
  assigned_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (client_id, user_id)
);
create index if not exists wa_client_assignments_user on public.wa_client_assignments (user_id);
create index if not exists wa_client_assignments_org on public.wa_client_assignments (org_id);

create table if not exists public.wa_invites (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.wa_organizations(id) on delete cascade,
  email text not null,
  role text not null check (role in ('admin', 'collaborator')),
  client_ids uuid[] not null default '{}',
  token_hash text not null unique,              -- sha256 del token: il link in chiaro si vede solo alla creazione
  expires_at timestamptz not null,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  accepted_at timestamptz,
  accepted_by uuid references auth.users(id) on delete set null,
  revoked_at timestamptz
);
create index if not exists wa_invites_org on public.wa_invites (org_id);

create table if not exists public.wa_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);
-- iscrizione libera: spenta (solo su invito). Per attivarla: update public.wa_settings set value = 'true' where key = 'public_signup';
insert into public.wa_settings (key, value) values ('public_signup', 'false'::jsonb) on conflict (key) do nothing;

-- ------------------------------------------------------------------------------ 2. cliente → organizzazione
alter table public.wa_clients add column if not exists org_id uuid references public.wa_organizations(id) on delete restrict;
create index if not exists wa_clients_org on public.wa_clients (org_id);

-- ------------------------------------------------------------------------------ 3. funzioni di accesso
-- security definer + search_path vuoto: leggono le tabelle senza passare dalla RLS (niente ricorsioni).
create or replace function public.wa_org_role(p_org uuid) returns text
language sql stable security definer set search_path = '' as $$
  select role from public.wa_org_members where org_id = p_org and user_id = auth.uid();
$$;

create or replace function public.wa_is_member(p_org uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.wa_org_members where org_id = p_org and user_id = auth.uid());
$$;

create or replace function public.wa_is_org_admin(p_org uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.wa_org_members where org_id = p_org and user_id = auth.uid() and role in ('owner', 'admin'));
$$;

-- owner/admin dell'organizzazione del cliente, oppure collaboratore a cui il cliente è assegnato
create or replace function public.wa_can_access_client(p_client uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from public.wa_clients c
    join public.wa_org_members m on m.org_id = c.org_id and m.user_id = auth.uid()
    where c.id = p_client
      and (m.role in ('owner', 'admin')
           or exists (select 1 from public.wa_client_assignments a where a.client_id = c.id and a.user_id = auth.uid()))
  );
$$;

create or replace function public.wa_can_access_conversation(p_conversation uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.wa_conversations v where v.id = p_conversation and public.wa_can_access_client(v.client_id));
$$;

-- file nei bucket: il primo segmento del percorso è l'id del cliente ("<client_id>/file.pdf")
create or replace function public.wa_can_access_storage_path(p_name text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare v uuid;
begin
  begin v := split_part(p_name, '/', 1)::uuid; exception when others then return false; end;
  return public.wa_can_access_client(v);
end $$;

-- compatibilità: chi è in wa_admins oppure owner/admin di un'organizzazione (le nuove policy non la usano)
create or replace function public.wa_is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.wa_admins where user_id = auth.uid())
      or exists (select 1 from public.wa_org_members where user_id = auth.uid() and role in ('owner', 'admin'));
$$;

-- ------------------------------------------------------------------------------ trigger di protezione
-- wa_clients: org_id impostato in automatico se manca (utente admin di una sola organizzazione), mai spostato
-- da un utente; limite clienti del piano.
create or replace function public.wa_clients_org_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_org uuid; v_lim int; v_n int;
begin
  if tg_op = 'INSERT' then
    if new.org_id is null and auth.uid() is not null then
      select m.org_id into v_org from public.wa_org_members m where m.user_id = auth.uid() and m.role in ('owner', 'admin');
      if (select count(*) from public.wa_org_members m where m.user_id = auth.uid() and m.role in ('owner', 'admin')) = 1 then
        new.org_id := v_org;
      end if;
    end if;
    if new.org_id is null and auth.uid() is not null then
      raise exception 'Organizzazione del cliente mancante' using errcode = '42501';
    end if;
    if new.org_id is not null then
      select (o.limits ->> 'clients')::int into v_lim from public.wa_organizations o where o.id = new.org_id;
      if v_lim is not null then
        select count(*) into v_n from public.wa_clients c where c.org_id = new.org_id;
        if v_n >= v_lim then raise exception 'Limite clienti del piano raggiunto (%)', v_lim using errcode = '42501'; end if;
      end if;
    end if;
  elsif tg_op = 'UPDATE' then
    if new.org_id is distinct from old.org_id and auth.uid() is not null then
      raise exception 'Non si può spostare un cliente in un''altra organizzazione' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists wa_clients_org_guard on public.wa_clients;
create trigger wa_clients_org_guard before insert or update on public.wa_clients for each row execute function public.wa_clients_org_guard();

-- wa_organizations: piano e limiti cambiano solo da SQL Editor / service role (pagamenti futuri)
create or replace function public.wa_org_plan_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is not null and (new.plan is distinct from old.plan or new.limits is distinct from old.limits
                                 or new.slug is distinct from old.slug or new.id is distinct from old.id) then
    raise exception 'Piano e limiti non sono modificabili da qui' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists wa_org_plan_guard on public.wa_organizations;
create trigger wa_org_plan_guard before update on public.wa_organizations for each row execute function public.wa_org_plan_guard();

-- ------------------------------------------------------------------------------ 4. RLS
alter table public.wa_organizations enable row level security;
alter table public.wa_org_members enable row level security;
alter table public.wa_client_assignments enable row level security;
alter table public.wa_invites enable row level security;
alter table public.wa_settings enable row level security;
alter table public.wa_admins enable row level security;

drop policy if exists wa_org_select on public.wa_organizations;
create policy wa_org_select on public.wa_organizations for select to authenticated using (public.wa_is_member(id));
drop policy if exists wa_org_update on public.wa_organizations;
create policy wa_org_update on public.wa_organizations for update to authenticated
  using (public.wa_is_org_admin(id)) with check (public.wa_is_org_admin(id));

-- membri: owner/admin vedono tutto il team, un collaboratore solo la propria riga. Scritture solo via funzioni.
drop policy if exists wa_members_select on public.wa_org_members;
create policy wa_members_select on public.wa_org_members for select to authenticated
  using (user_id = auth.uid() or public.wa_is_org_admin(org_id));

drop policy if exists wa_assign_select on public.wa_client_assignments;
create policy wa_assign_select on public.wa_client_assignments for select to authenticated
  using (user_id = auth.uid() or public.wa_is_org_admin(org_id));

drop policy if exists wa_invites_select on public.wa_invites;
create policy wa_invites_select on public.wa_invites for select to authenticated
  using (public.wa_is_org_admin(org_id) or (created_by = auth.uid() and public.wa_is_member(org_id)));

drop policy if exists wa_settings_select on public.wa_settings;
create policy wa_settings_select on public.wa_settings for select to anon, authenticated using (true);

-- clienti
drop policy if exists wa_admin_all on public.wa_clients;
drop policy if exists wa_clients_select on public.wa_clients;
drop policy if exists wa_clients_insert on public.wa_clients;
drop policy if exists wa_clients_update on public.wa_clients;
drop policy if exists wa_clients_delete on public.wa_clients;
create policy wa_clients_select on public.wa_clients for select to authenticated using (public.wa_can_access_client(id));
create policy wa_clients_insert on public.wa_clients for insert to authenticated with check (public.wa_is_org_admin(org_id));
create policy wa_clients_update on public.wa_clients for update to authenticated
  using (public.wa_can_access_client(id)) with check (public.wa_can_access_client(id));
create policy wa_clients_delete on public.wa_clients for delete to authenticated using (public.wa_is_org_admin(org_id));

-- tabelle con client_id: accesso = accesso al cliente
do $$
declare t text;
begin
  foreach t in array array['wa_pages','wa_chunks','wa_crawl_jobs','wa_conversations','wa_leads','wa_reports'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists wa_admin_all on public.%I', t);
    execute format('drop policy if exists wa_client_access on public.%I', t);
    execute format('create policy wa_client_access on public.%I for all to authenticated using (public.wa_can_access_client(client_id)) with check (public.wa_can_access_client(client_id))', t);
  end loop;
end $$;

-- messaggi: tramite la conversazione
alter table public.wa_messages enable row level security;
drop policy if exists wa_admin_all on public.wa_messages;
drop policy if exists wa_client_access on public.wa_messages;
create policy wa_client_access on public.wa_messages for all to authenticated
  using (public.wa_can_access_conversation(conversation_id)) with check (public.wa_can_access_conversation(conversation_id));

-- rate limit: solo service role (Edge Functions)
alter table public.wa_rate_limits enable row level security;
drop policy if exists wa_admin_all on public.wa_rate_limits;

-- storage: percorsi "<client_id>/…"
drop policy if exists wa_documents_admin on storage.objects;
drop policy if exists wa_documents_access on storage.objects;
create policy wa_documents_access on storage.objects for all to authenticated
  using (bucket_id = 'wa-documents' and public.wa_can_access_storage_path(name))
  with check (bucket_id = 'wa-documents' and public.wa_can_access_storage_path(name));
drop policy if exists wa_avatars_admin_select on storage.objects;
drop policy if exists wa_avatars_admin_insert on storage.objects;
drop policy if exists wa_avatars_admin_update on storage.objects;
drop policy if exists wa_avatars_admin_delete on storage.objects;
drop policy if exists wa_avatars_access on storage.objects;
create policy wa_avatars_access on storage.objects for all to authenticated
  using (bucket_id = 'wa-avatars' and public.wa_can_access_storage_path(name))
  with check (bucket_id = 'wa-avatars' and public.wa_can_access_storage_path(name));

-- ------------------------------------------------------------------------------ 5. funzioni per team e inviti
-- token: due uuid v4 (generatore casuale sicuro) → 64 caratteri esadecimali; in tabella solo lo sha256
create or replace function public.wa_new_token() returns text
language sql volatile set search_path = '' as $$
  select replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
$$;
create or replace function public.wa_hash_token(p_token text) returns text
language sql immutable set search_path = '' as $$
  select encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex');
$$;

-- crea un invito. owner/admin: ruolo admin o collaboratore, qualsiasi cliente dell'organizzazione.
-- collaboratore: solo ruolo collaboratore e solo clienti assegnati anche a lui.
create or replace function public.wa_create_invite(p_org uuid, p_email text, p_role text, p_client_ids uuid[] default '{}', p_days int default 7)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_role text := public.wa_org_role(p_org);
  v_email text := lower(trim(coalesce(p_email, '')));
  v_clients uuid[] := coalesce(p_client_ids, '{}');
  v_token text := public.wa_new_token();
  v_lim int; v_n int; v_id uuid; v_exp timestamptz;
begin
  if auth.uid() is null or v_role is null then raise exception 'Non fai parte di questa organizzazione' using errcode = '42501'; end if;
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Email non valida' using errcode = '22023'; end if;
  if p_role not in ('admin', 'collaborator') then raise exception 'Ruolo non valido' using errcode = '22023'; end if;
  if v_role = 'collaborator' and p_role <> 'collaborator' then raise exception 'Un collaboratore può invitare solo collaboratori' using errcode = '42501'; end if;
  if exists (select 1 from public.wa_org_members m join auth.users u on u.id = m.user_id where m.org_id = p_org and lower(u.email) = v_email) then
    raise exception 'Questa persona fa già parte dell''organizzazione' using errcode = '23505';
  end if;
  if p_role = 'admin' then v_clients := '{}'; end if;  -- gli admin vedono già tutti i clienti
  -- i clienti devono essere dell'organizzazione e, per un collaboratore, assegnati anche a lui
  if exists (
    select 1 from unnest(v_clients) cid
    where not exists (select 1 from public.wa_clients c where c.id = cid and c.org_id = p_org)
       or (v_role = 'collaborator' and not exists (select 1 from public.wa_client_assignments a where a.client_id = cid and a.user_id = auth.uid()))
  ) then raise exception 'Puoi assegnare solo clienti a cui hai accesso' using errcode = '42501'; end if;
  if p_role = 'collaborator' and cardinality(v_clients) = 0 then raise exception 'Scegli almeno un cliente per il collaboratore' using errcode = '22023'; end if;
  -- limite membri del piano (membri + inviti in sospeso)
  select (o.limits ->> 'members')::int into v_lim from public.wa_organizations o where o.id = p_org;
  if v_lim is not null then
    select (select count(*) from public.wa_org_members where org_id = p_org)
         + (select count(*) from public.wa_invites where org_id = p_org and accepted_at is null and revoked_at is null and expires_at > now()) into v_n;
    if v_n >= v_lim then raise exception 'Limite membri del piano raggiunto (%)', v_lim using errcode = '42501'; end if;
  end if;
  -- un solo invito valido per email: i precedenti vengono revocati
  update public.wa_invites set revoked_at = now()
   where org_id = p_org and lower(email) = v_email and accepted_at is null and revoked_at is null;
  v_exp := now() + make_interval(days => greatest(1, least(coalesce(p_days, 7), 30)));
  insert into public.wa_invites (org_id, email, role, client_ids, token_hash, expires_at, created_by)
  values (p_org, v_email, p_role, (select coalesce(array_agg(distinct x), '{}') from unnest(v_clients) x), public.wa_hash_token(v_token), v_exp, auth.uid())
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'token', v_token, 'expires_at', v_exp);
end $$;

-- nuovo link (il vecchio smette di funzionare) e nuova scadenza
create or replace function public.wa_renew_invite(p_invite uuid, p_days int default 7)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare i public.wa_invites; v_token text := public.wa_new_token(); v_exp timestamptz;
begin
  select * into i from public.wa_invites where id = p_invite;
  if i.id is null or not (public.wa_is_org_admin(i.org_id) or (i.created_by = auth.uid() and public.wa_is_member(i.org_id))) then
    raise exception 'Invito non trovato' using errcode = '42501';
  end if;
  if i.accepted_at is not null then raise exception 'Invito già accettato' using errcode = '22023'; end if;
  v_exp := now() + make_interval(days => greatest(1, least(coalesce(p_days, 7), 30)));
  update public.wa_invites set token_hash = public.wa_hash_token(v_token), expires_at = v_exp, revoked_at = null where id = p_invite;
  return jsonb_build_object('id', p_invite, 'token', v_token, 'expires_at', v_exp);
end $$;

create or replace function public.wa_revoke_invite(p_invite uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare i public.wa_invites;
begin
  select * into i from public.wa_invites where id = p_invite;
  if i.id is null or not (public.wa_is_org_admin(i.org_id) or (i.created_by = auth.uid() and public.wa_is_member(i.org_id))) then
    raise exception 'Invito non trovato' using errcode = '42501';
  end if;
  update public.wa_invites set revoked_at = now() where id = p_invite and accepted_at is null;
end $$;

-- informazioni pubbliche su un invito (pagina del link, anche senza login)
create or replace function public.wa_invite_info(p_token text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare i public.wa_invites; v_org text;
begin
  select * into i from public.wa_invites where token_hash = public.wa_hash_token(p_token);
  if i.id is null then return jsonb_build_object('status', 'not_found'); end if;
  select name into v_org from public.wa_organizations where id = i.org_id;
  return jsonb_build_object(
    'status', case when i.accepted_at is not null then 'used' when i.revoked_at is not null then 'revoked' when i.expires_at <= now() then 'expired' else 'valid' end,
    'org_name', v_org, 'email', i.email, 'role', i.role, 'client_count', cardinality(i.client_ids), 'expires_at', i.expires_at);
end $$;

-- accetta: l'utente collegato (con la stessa email dell'invito) entra nell'organizzazione con quel ruolo
create or replace function public.wa_accept_invite(p_token text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare i public.wa_invites; v_email text; v_cur text; v_creator_role text;
begin
  if auth.uid() is null then raise exception 'Accedi per accettare l''invito' using errcode = '42501'; end if;
  select * into i from public.wa_invites where token_hash = public.wa_hash_token(p_token) for update;
  if i.id is null or i.revoked_at is not null then raise exception 'Invito non valido o revocato' using errcode = '22023'; end if;
  if i.accepted_at is not null then raise exception 'Questo invito è già stato usato' using errcode = '22023'; end if;
  if i.expires_at <= now() then raise exception 'Invito scaduto: chiedi un nuovo link' using errcode = '22023'; end if;
  select lower(email) into v_email from auth.users where id = auth.uid();
  if v_email is distinct from lower(i.email) then
    raise exception 'Questo invito è per %: accedi con quell''indirizzo', i.email using errcode = '42501';
  end if;

  select role into v_cur from public.wa_org_members where org_id = i.org_id and user_id = auth.uid();
  if v_cur is null then
    insert into public.wa_org_members (org_id, user_id, role, email, invited_by) values (i.org_id, auth.uid(), i.role, v_email, i.created_by);
    v_cur := i.role;
  elsif v_cur = 'collaborator' and i.role = 'admin' then
    update public.wa_org_members set role = 'admin' where org_id = i.org_id and user_id = auth.uid();
    v_cur := 'admin';
  end if;

  if v_cur = 'collaborator' then
    -- se l'invito viene da un collaboratore, solo i clienti che ha ancora lui
    select role into v_creator_role from public.wa_org_members where org_id = i.org_id and user_id = i.created_by;
    insert into public.wa_client_assignments (client_id, user_id, org_id, assigned_by)
    select c.id, auth.uid(), i.org_id, i.created_by
    from public.wa_clients c
    where c.id = any (i.client_ids) and c.org_id = i.org_id
      and (v_creator_role in ('owner', 'admin')
           or exists (select 1 from public.wa_client_assignments a where a.client_id = c.id and a.user_id = i.created_by))
    on conflict (client_id, user_id) do nothing;
  end if;

  update public.wa_invites set accepted_at = now(), accepted_by = auth.uid() where id = i.id;
  return jsonb_build_object('org_id', i.org_id, 'role', v_cur);
end $$;

-- ruolo di un membro: solo owner/admin; l'owner non si tocca
create or replace function public.wa_set_member_role(p_org uuid, p_user uuid, p_role text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare v_target text;
begin
  if not public.wa_is_org_admin(p_org) then raise exception 'Solo owner e admin gestiscono il team' using errcode = '42501'; end if;
  if p_role not in ('admin', 'collaborator') then raise exception 'Ruolo non valido' using errcode = '22023'; end if;
  select role into v_target from public.wa_org_members where org_id = p_org and user_id = p_user;
  if v_target is null then raise exception 'Membro non trovato' using errcode = '22023'; end if;
  if v_target = 'owner' then raise exception 'L''owner non può essere declassato' using errcode = '42501'; end if;
  update public.wa_org_members set role = p_role where org_id = p_org and user_id = p_user;
end $$;

-- rimozione: owner/admin rimuovono chiunque tranne l'owner; chiunque (non owner) può uscire da solo
create or replace function public.wa_remove_member(p_org uuid, p_user uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare v_target text;
begin
  if not (public.wa_is_org_admin(p_org) or p_user = auth.uid()) then raise exception 'Solo owner e admin rimuovono membri' using errcode = '42501'; end if;
  select role into v_target from public.wa_org_members where org_id = p_org and user_id = p_user;
  if v_target is null then raise exception 'Membro non trovato' using errcode = '22023'; end if;
  if v_target = 'owner' then raise exception 'L''owner non può essere rimosso' using errcode = '42501'; end if;
  delete from public.wa_client_assignments where org_id = p_org and user_id = p_user;
  delete from public.wa_org_members where org_id = p_org and user_id = p_user;
end $$;

-- clienti assegnati a un collaboratore (sostituisce l'elenco): solo owner/admin
create or replace function public.wa_set_client_assignments(p_org uuid, p_user uuid, p_client_ids uuid[]) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if not public.wa_is_org_admin(p_org) then raise exception 'Solo owner e admin assegnano i clienti' using errcode = '42501'; end if;
  if not exists (select 1 from public.wa_org_members where org_id = p_org and user_id = p_user and role = 'collaborator') then
    raise exception 'Si assegnano clienti solo ai collaboratori' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(coalesce(p_client_ids, '{}')) cid where not exists (select 1 from public.wa_clients c where c.id = cid and c.org_id = p_org)) then
    raise exception 'Cliente non dell''organizzazione' using errcode = '42501';
  end if;
  delete from public.wa_client_assignments where org_id = p_org and user_id = p_user and not (client_id = any (coalesce(p_client_ids, '{}')));
  insert into public.wa_client_assignments (client_id, user_id, org_id, assigned_by)
  select distinct cid, p_user, p_org, auth.uid() from unnest(coalesce(p_client_ids, '{}')) cid
  on conflict (client_id, user_id) do nothing;
end $$;

-- iscrizione libera (se attivata in wa_settings): chi si iscrive crea la propria organizzazione e ne è owner
create or replace function public.wa_signup_create_org(p_name text) returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare v_org uuid; v_email text; v_name text := nullif(trim(coalesce(p_name, '')), '');
begin
  if auth.uid() is null then raise exception 'Accedi prima' using errcode = '42501'; end if;
  if coalesce((select value from public.wa_settings where key = 'public_signup'), 'false'::jsonb) <> 'true'::jsonb then
    raise exception 'L''iscrizione è solo su invito' using errcode = '42501';
  end if;
  if exists (select 1 from public.wa_org_members where user_id = auth.uid()) then raise exception 'Fai già parte di un''organizzazione' using errcode = '23505'; end if;
  if v_name is null then raise exception 'Nome organizzazione mancante' using errcode = '22023'; end if;
  select email into v_email from auth.users where id = auth.uid();
  insert into public.wa_organizations (slug, name, plan, created_by)
  values (left(regexp_replace(lower(v_name), '[^a-z0-9]+', '-', 'g'), 40) || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 6), v_name, 'free', auth.uid())
  returning id into v_org;
  insert into public.wa_org_members (org_id, user_id, role, email) values (v_org, auth.uid(), 'owner', v_email);
  return v_org;
end $$;

-- permessi di esecuzione
do $$
declare f text;
begin
  foreach f in array array[
    'wa_org_role(uuid)', 'wa_is_member(uuid)', 'wa_is_org_admin(uuid)', 'wa_can_access_client(uuid)', 'wa_can_access_conversation(uuid)',
    'wa_can_access_storage_path(text)', 'wa_is_admin()', 'wa_create_invite(uuid,text,text,uuid[],int)', 'wa_renew_invite(uuid,int)',
    'wa_revoke_invite(uuid)', 'wa_accept_invite(text)', 'wa_set_member_role(uuid,uuid,text)', 'wa_remove_member(uuid,uuid)',
    'wa_set_client_assignments(uuid,uuid,uuid[])', 'wa_signup_create_org(text)', 'wa_new_token()', 'wa_hash_token(text)'] loop
    execute format('revoke execute on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
  revoke execute on function public.wa_new_token() from authenticated;
  revoke execute on function public.wa_invite_info(text) from public;
  grant execute on function public.wa_invite_info(text) to anon, authenticated, service_role;
end $$;

-- ------------------------------------------------------------------------------ 6. migrazione dati
do $$
declare v_org uuid; v_owner uuid;
begin
  insert into public.wa_organizations (slug, name, plan) values ('sardesk', 'WiSiAgent', 'internal') on conflict (slug) do nothing;
  select id into v_org from public.wa_organizations where slug = 'sardesk';

  -- tutti gli attuali amministratori diventano admin dell'organizzazione…
  insert into public.wa_org_members (org_id, user_id, role, email)
  select v_org, a.user_id, 'admin', u.email
  from public.wa_admins a join auth.users u on u.id = a.user_id
  on conflict (org_id, user_id) do nothing;

  -- …e il primo in ordine di creazione è l'owner (se l'organizzazione non ne ha ancora uno)
  if not exists (select 1 from public.wa_org_members where org_id = v_org and role = 'owner') then
    select a.user_id into v_owner from public.wa_admins a
    join public.wa_org_members m on m.user_id = a.user_id and m.org_id = v_org
    order by a.created_at, a.user_id limit 1;
    if v_owner is not null then
      update public.wa_org_members set role = 'owner' where org_id = v_org and user_id = v_owner;
    end if;
  end if;

  -- tutti i clienti senza organizzazione → WiSiAgent
  update public.wa_clients set org_id = v_org where org_id is null;
end $$;

-- ora ogni cliente ha un'organizzazione
alter table public.wa_clients alter column org_id set not null;

-- controllo finale
do $$
declare v_org uuid; n_members int; n_owner int; n_clients int; n_orphans int;
begin
  select id into v_org from public.wa_organizations where slug = 'sardesk';
  select count(*), count(*) filter (where role = 'owner') into n_members, n_owner from public.wa_org_members where org_id = v_org;
  select count(*) into n_clients from public.wa_clients where org_id = v_org;
  select count(*) into n_orphans from public.wa_admins a where not exists (select 1 from public.wa_org_members m where m.user_id = a.user_id);
  raise notice 'WiSiAgent: organizzazione pronta. Membri: % (owner: %), clienti: %, amministratori senza organizzazione: %', n_members, n_owner, n_clients, n_orphans;
end $$;

-- =====================================================================================================================
-- >>> 0007_invite_flow.sql
-- =====================================================================================================================
-- =====================================================================================================================
-- WiSiAgent — 0007: NUOVO FLUSSO INVITI E ISCRIZIONE (richiede 0006; idempotente, non cancella dati)
--
--  - wa_invites: target_existed (all'invio esisteva già un account confermato con quell'email?), declined_at, stato
--    dell'email (email_sent_at, email_channel, email_error)
--  - account NUOVO (target_existed = false): appena la persona accede con l'email verificata entra da sola
--    nell'organizzazione (wa_claim_invites, chiamata dal pannello a ogni accesso)
--  - account ESISTENTE (target_existed = true): l'invito compare in "Inviti ricevuti" con Accetta / Rifiuta
--    (wa_my_invites, wa_respond_invite)
--  - ogni ingresso (automatico, accettazione, link) richiede email VERIFICATA e uguale a quella invitata
--  - wa_signup_create_org resta l'unico modo di creare un'organizzazione: solo con iscrizione libera accesa e solo
--    su richiesta esplicita (pulsante "Crea la tua organizzazione")
-- Nessun oggetto fuori dal prefisso wa_ viene creato o modificato (auth.users viene solo letto).
-- =====================================================================================================================

alter table public.wa_invites add column if not exists target_existed boolean;
alter table public.wa_invites add column if not exists declined_at timestamptz;
alter table public.wa_invites add column if not exists email_sent_at timestamptz;
alter table public.wa_invites add column if not exists email_channel text;   -- 'supabase' | 'resend'
alter table public.wa_invites add column if not exists email_error text;
create index if not exists wa_invites_email on public.wa_invites (lower(email));

-- email dell'utente collegato, solo se verificata (null altrimenti)
create or replace function public.wa_my_verified_email() returns text
language sql stable security definer set search_path = '' as $$
  select lower(email) from auth.users where id = auth.uid() and email_confirmed_at is not null;
$$;

-- stato di un invito (anche per la pagina Team)
create or replace function public.wa_invite_status(i public.wa_invites) returns text
language sql stable set search_path = '' as $$
  select case
    when i.accepted_at is not null then 'accepted'
    when i.declined_at is not null then 'declined'
    when i.revoked_at is not null then 'revoked'
    when i.expires_at <= now() then 'expired'
    else 'pending' end;
$$;

-- ingresso nell'organizzazione da un invito (interna: la usano solo le funzioni qui sotto, già controllate)
create or replace function public.wa_join_invite(p_invite uuid, p_user uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare i public.wa_invites; v_email text; v_cur text; v_creator_role text;
begin
  select * into i from public.wa_invites where id = p_invite for update;
  if i.id is null or public.wa_invite_status(i) <> 'pending' then raise exception 'Invito non più valido' using errcode = '22023'; end if;
  select lower(email) into v_email from auth.users where id = p_user and email_confirmed_at is not null;
  if v_email is null then raise exception 'Conferma prima il tuo indirizzo email' using errcode = '42501'; end if;
  if v_email <> lower(i.email) then raise exception 'Questo invito è per %: accedi con quell''indirizzo', i.email using errcode = '42501'; end if;

  select role into v_cur from public.wa_org_members where org_id = i.org_id and user_id = p_user;
  if v_cur is null then
    insert into public.wa_org_members (org_id, user_id, role, email, invited_by) values (i.org_id, p_user, i.role, v_email, i.created_by);
    v_cur := i.role;
  elsif v_cur = 'collaborator' and i.role = 'admin' then
    update public.wa_org_members set role = 'admin' where org_id = i.org_id and user_id = p_user;
    v_cur := 'admin';
  end if;

  if v_cur = 'collaborator' then
    -- se l'invito viene da un collaboratore, solo i clienti che ha ancora lui
    select role into v_creator_role from public.wa_org_members where org_id = i.org_id and user_id = i.created_by;
    insert into public.wa_client_assignments (client_id, user_id, org_id, assigned_by)
    select c.id, p_user, i.org_id, i.created_by
    from public.wa_clients c
    where c.id = any (i.client_ids) and c.org_id = i.org_id
      and (v_creator_role in ('owner', 'admin')
           or exists (select 1 from public.wa_client_assignments a where a.client_id = c.id and a.user_id = i.created_by))
    on conflict (client_id, user_id) do nothing;
  end if;

  update public.wa_invites set accepted_at = now(), accepted_by = p_user where id = i.id;
  return jsonb_build_object('org_id', i.org_id, 'role', v_cur);
end $$;

-- crea un invito (stesse regole della 0006) + registra se l'account esiste già
create or replace function public.wa_create_invite(p_org uuid, p_email text, p_role text, p_client_ids uuid[] default '{}', p_days int default 7)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_role text := public.wa_org_role(p_org);
  v_email text := lower(trim(coalesce(p_email, '')));
  v_clients uuid[] := coalesce(p_client_ids, '{}');
  v_token text := public.wa_new_token();
  v_existed boolean;
  v_lim int; v_n int; v_id uuid; v_exp timestamptz;
begin
  if auth.uid() is null or v_role is null then raise exception 'Non fai parte di questa organizzazione' using errcode = '42501'; end if;
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Email non valida' using errcode = '22023'; end if;
  if p_role not in ('admin', 'collaborator') then raise exception 'Ruolo non valido' using errcode = '22023'; end if;
  if v_role = 'collaborator' and p_role <> 'collaborator' then raise exception 'Un collaboratore può invitare solo collaboratori' using errcode = '42501'; end if;
  if exists (select 1 from public.wa_org_members m join auth.users u on u.id = m.user_id where m.org_id = p_org and lower(u.email) = v_email) then
    raise exception 'Questa persona fa già parte dell''organizzazione' using errcode = '23505';
  end if;
  if p_role = 'admin' then v_clients := '{}'; end if;
  if exists (
    select 1 from unnest(v_clients) cid
    where not exists (select 1 from public.wa_clients c where c.id = cid and c.org_id = p_org)
       or (v_role = 'collaborator' and not exists (select 1 from public.wa_client_assignments a where a.client_id = cid and a.user_id = auth.uid()))
  ) then raise exception 'Puoi assegnare solo clienti a cui hai accesso' using errcode = '42501'; end if;
  if p_role = 'collaborator' and cardinality(v_clients) = 0 then raise exception 'Scegli almeno un cliente per il collaboratore' using errcode = '22023'; end if;
  select (o.limits ->> 'members')::int into v_lim from public.wa_organizations o where o.id = p_org;
  if v_lim is not null then
    select (select count(*) from public.wa_org_members where org_id = p_org)
         + (select count(*) from public.wa_invites i where i.org_id = p_org and public.wa_invite_status(i) = 'pending') into v_n;
    if v_n >= v_lim then raise exception 'Limite membri del piano raggiunto (%)', v_lim using errcode = '42501'; end if;
  end if;
  update public.wa_invites set revoked_at = now()
   where org_id = p_org and lower(email) = v_email and accepted_at is null and revoked_at is null and declined_at is null;
  -- account esistente = utente con questa email e indirizzo già confermato
  v_existed := exists (select 1 from auth.users u where lower(u.email) = v_email and u.email_confirmed_at is not null);
  v_exp := now() + make_interval(days => greatest(1, least(coalesce(p_days, 7), 30)));
  insert into public.wa_invites (org_id, email, role, client_ids, token_hash, expires_at, created_by, target_existed)
  values (p_org, v_email, p_role, (select coalesce(array_agg(distinct x), '{}') from unnest(v_clients) x), public.wa_hash_token(v_token), v_exp, auth.uid(), v_existed)
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'token', v_token, 'expires_at', v_exp, 'target_existed', v_existed);
end $$;

create or replace function public.wa_renew_invite(p_invite uuid, p_days int default 7)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare i public.wa_invites; v_token text := public.wa_new_token(); v_exp timestamptz;
begin
  select * into i from public.wa_invites where id = p_invite;
  if i.id is null or not (public.wa_is_org_admin(i.org_id) or (i.created_by = auth.uid() and public.wa_is_member(i.org_id))) then
    raise exception 'Invito non trovato' using errcode = '42501';
  end if;
  if i.accepted_at is not null then raise exception 'Invito già accettato' using errcode = '22023'; end if;
  v_exp := now() + make_interval(days => greatest(1, least(coalesce(p_days, 7), 30)));
  update public.wa_invites set token_hash = public.wa_hash_token(v_token), expires_at = v_exp, revoked_at = null, declined_at = null,
    email_sent_at = null, email_channel = null, email_error = null,
    target_existed = exists (select 1 from auth.users u where lower(u.email) = lower(i.email) and u.email_confirmed_at is not null)
  where id = p_invite;
  return jsonb_build_object('id', p_invite, 'token', v_token, 'expires_at', v_exp);
end $$;

-- link copiato: come prima, ma serve l'email verificata
create or replace function public.wa_accept_invite(p_token text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare i public.wa_invites;
begin
  if auth.uid() is null then raise exception 'Accedi per accettare l''invito' using errcode = '42501'; end if;
  select * into i from public.wa_invites where token_hash = public.wa_hash_token(p_token);
  if i.id is null then raise exception 'Invito non valido' using errcode = '22023'; end if;
  case public.wa_invite_status(i)
    when 'accepted' then raise exception 'Questo invito è già stato usato' using errcode = '22023';
    when 'declined' then raise exception 'Questo invito è stato rifiutato' using errcode = '22023';
    when 'revoked' then raise exception 'Invito revocato' using errcode = '22023';
    when 'expired' then raise exception 'Invito scaduto: chiedi un nuovo link' using errcode = '22023';
    else null;
  end case;
  return public.wa_join_invite(i.id, auth.uid());
end $$;

create or replace function public.wa_invite_info(p_token text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare i public.wa_invites; v_org text; v_st text;
begin
  select * into i from public.wa_invites where token_hash = public.wa_hash_token(p_token);
  if i.id is null then return jsonb_build_object('status', 'not_found'); end if;
  select name into v_org from public.wa_organizations where id = i.org_id;
  v_st := public.wa_invite_status(i);
  return jsonb_build_object('status', case v_st when 'accepted' then 'used' when 'pending' then 'valid' else v_st end,
    'org_name', v_org, 'email', i.email, 'role', i.role, 'client_count', cardinality(i.client_ids), 'expires_at', i.expires_at);
end $$;

-- inviti ricevuti dall'utente collegato (email verificata), ancora da decidere
create or replace function public.wa_my_invites() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', i.id, 'org_id', i.org_id, 'org_name', o.name, 'role', i.role, 'client_count', cardinality(i.client_ids),
    'invited_by', (select m.email from public.wa_org_members m where m.org_id = i.org_id and m.user_id = i.created_by),
    'expires_at', i.expires_at, 'created_at', i.created_at) order by i.created_at desc), '[]'::jsonb)
  from public.wa_invites i join public.wa_organizations o on o.id = i.org_id
  where lower(i.email) = public.wa_my_verified_email()
    and public.wa_invite_status(i) = 'pending'
    and not exists (select 1 from public.wa_org_members m where m.org_id = i.org_id and m.user_id = auth.uid());
$$;

-- Accetta / Rifiuta un invito ricevuto
create or replace function public.wa_respond_invite(p_invite uuid, p_accept boolean) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare i public.wa_invites; v_email text := public.wa_my_verified_email();
begin
  if auth.uid() is null then raise exception 'Accedi prima' using errcode = '42501'; end if;
  if v_email is null then raise exception 'Conferma prima il tuo indirizzo email' using errcode = '42501'; end if;
  select * into i from public.wa_invites where id = p_invite;
  if i.id is null or lower(i.email) <> v_email then raise exception 'Invito non trovato' using errcode = '22023'; end if;
  if public.wa_invite_status(i) <> 'pending' then raise exception 'Invito non più valido' using errcode = '22023'; end if;
  if p_accept then return public.wa_join_invite(i.id, auth.uid()); end if;
  update public.wa_invites set declined_at = now() where id = i.id;
  return jsonb_build_object('declined', true);
end $$;

-- ingresso automatico per chi è stato invitato quando non aveva un account: chiamata dal pannello a ogni accesso
create or replace function public.wa_claim_invites() returns int
language plpgsql volatile security definer set search_path = '' as $$
declare v_email text := public.wa_my_verified_email(); r record; n int := 0;
begin
  if auth.uid() is null or v_email is null then return 0; end if;
  for r in
    select i.id from public.wa_invites i
    where lower(i.email) = v_email and i.target_existed = false and public.wa_invite_status(i) = 'pending'
      and not exists (select 1 from public.wa_org_members m where m.org_id = i.org_id and m.user_id = auth.uid())
    order by i.created_at
  loop
    begin
      perform public.wa_join_invite(r.id, auth.uid());
      n := n + 1;
    exception when others then raise notice 'wa_claim_invites: %', sqlerrm;
    end;
  end loop;
  return n;
end $$;

-- iscrizione libera: crea un'organizzazione SOLO su richiesta esplicita, con email verificata
create or replace function public.wa_signup_create_org(p_name text) returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare v_org uuid; v_email text := public.wa_my_verified_email(); v_name text := nullif(trim(coalesce(p_name, '')), '');
begin
  if auth.uid() is null then raise exception 'Accedi prima' using errcode = '42501'; end if;
  if coalesce((select value from public.wa_settings where key = 'public_signup'), 'false'::jsonb) <> 'true'::jsonb then
    raise exception 'L''iscrizione è solo su invito' using errcode = '42501';
  end if;
  if v_email is null then raise exception 'Conferma prima il tuo indirizzo email' using errcode = '42501'; end if;
  if exists (select 1 from public.wa_org_members where user_id = auth.uid()) then raise exception 'Fai già parte di un''organizzazione' using errcode = '23505'; end if;
  if v_name is null then raise exception 'Nome organizzazione mancante' using errcode = '22023'; end if;
  insert into public.wa_organizations (slug, name, plan, created_by)
  values (left(regexp_replace(lower(v_name), '[^a-z0-9]+', '-', 'g'), 40) || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 6), v_name, 'free', auth.uid())
  returning id into v_org;
  insert into public.wa_org_members (org_id, user_id, role, email) values (v_org, auth.uid(), 'owner', v_email);
  return v_org;
end $$;

-- permessi
do $$
declare f text;
begin
  foreach f in array array['wa_my_verified_email()', 'wa_create_invite(uuid,text,text,uuid[],int)', 'wa_renew_invite(uuid,int)',
    'wa_accept_invite(text)', 'wa_my_invites()', 'wa_respond_invite(uuid,boolean)', 'wa_claim_invites()', 'wa_signup_create_org(text)'] loop
    execute format('revoke execute on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
  -- interna: nessun accesso diretto dal client
  revoke execute on function public.wa_join_invite(uuid, uuid) from public, anon, authenticated;
  grant execute on function public.wa_join_invite(uuid, uuid) to service_role;
  revoke execute on function public.wa_invite_status(public.wa_invites) from public, anon;
  grant execute on function public.wa_invite_status(public.wa_invites) to authenticated, service_role;
  revoke execute on function public.wa_invite_info(text) from public;
  grant execute on function public.wa_invite_info(text) to anon, authenticated, service_role;
end $$;

-- inviti già esistenti (creati con la 0006): vanno accettati esplicitamente, come prima
update public.wa_invites set target_existed = true where target_existed is null;

-- =====================================================================================================================
-- >>> 0008_email_checks.sql
-- =====================================================================================================================
-- =====================================================================================================================
-- WiSiAgent — 0008: CONTROLLI SULL'EMAIL (registrazione e inviti). Richiede 0006 e 0007. Idempotente, non tocca dati.
--
--  - wa_email_has_account(email): true/false, solo per il service role (Edge Function check-email, con limiti per IP
--    e globali). Conta gli account con email confermata: un account mai confermato può ripetere la registrazione
--    (Supabase rimanda l'email di conferma).
--  - wa_invite_preview(org, email): per chi può invitare in quell'organizzazione, dice subito nella finestra d'invito
--    'member' (già nel team) | 'existing' (ha già un account: vedrà l'invito nell'app) | 'new' (partirà l'email
--    d'iscrizione). Stessa regola di wa_create_invite (0007). Limite: 120 controlli all'ora per utente.
-- auth.users viene solo letto.
-- =====================================================================================================================

create or replace function public.wa_email_has_account(p_email text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from auth.users u where lower(u.email) = lower(trim(coalesce(p_email, ''))) and u.email_confirmed_at is not null);
$$;
revoke execute on function public.wa_email_has_account(text) from public, anon, authenticated;
grant execute on function public.wa_email_has_account(text) to service_role;

create or replace function public.wa_invite_preview(p_org uuid, p_email text) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare v_email text := lower(trim(coalesce(p_email, '')));
begin
  if auth.uid() is null or not public.wa_is_member(p_org) then raise exception 'Non fai parte di questa organizzazione' using errcode = '42501'; end if;
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then return 'invalid'; end if;
  if not public.wa_check_rate_limit('invite-preview:' || auth.uid()::text, 120) then
    raise exception 'Troppi controlli: riprova tra poco' using errcode = '54000';
  end if;
  if exists (select 1 from public.wa_org_members m join auth.users u on u.id = m.user_id where m.org_id = p_org and lower(u.email) = v_email) then
    return 'member';
  end if;
  return case when exists (select 1 from auth.users u where lower(u.email) = v_email and u.email_confirmed_at is not null) then 'existing' else 'new' end;
end $$;
revoke execute on function public.wa_invite_preview(uuid, text) from public, anon;
grant execute on function public.wa_invite_preview(uuid, text) to authenticated, service_role;

-- =====================================================================================================================
-- >>> 0009_retrieval.sql
-- =====================================================================================================================
-- =====================================================================================================================
-- WiSiAgent — 0009: RECUPERO DEI CONTENUTI (ricerca ibrida), "Perché ha risposto così", domande di prova.
-- Richiede 0006. Idempotente, non cancella dati.
--
--  - wa_chunks.fts: indice per parole chiave (titolo pagina + sezione + testo), configurazione 'simple' (multilingua)
--  - wa_hybrid_search(): ricerca semantica (embedding) + per parole chiave, fuse con Reciprocal Rank Fusion.
--    Nessuna soglia che scarta frammenti: decide il punteggio, il modello vede i migliori.
--  - wa_messages.retrieval: per ogni risposta, domanda usata per la ricerca, frammenti e pagine recuperati con i
--    punteggi (vista "Perché ha risposto così")
--  - wa_eval_questions: domande di prova per cliente, con le informazioni attese e l'ultimo esito
-- =====================================================================================================================

-- ------------------------------------------------------------------------------ indice per parole chiave
do $$
begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'wa_chunks' and column_name = 'fts') then
    alter table public.wa_chunks add column fts tsvector
      generated always as (to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(heading_path, '') || ' ' || coalesce(content, ''))) stored;
  end if;
end $$;
create index if not exists wa_chunks_fts_idx on public.wa_chunks using gin (fts);

-- domanda → tsquery in OR, parole ≥ 3 lettere senza le più comuni, con prefisso (prezzo/prezzi, orario/orari…)
create or replace function public.wa_keyword_query(p_text text) returns tsquery
language plpgsql immutable set search_path = '' as $$
declare v text;
begin
  select string_agg(distinct case when length(w) >= 5 then left(w, greatest(4, length(w) - 2)) || ':*' else w end, ' | ')
    into v
  from regexp_split_to_table(lower(coalesce(p_text, '')), '[^[:alnum:]]+') w
  where length(w) >= 3
    and w not in ('che','per','con','una','uno','gli','del','della','delle','dei','degli','nel','nella','sono','come','cosa','quale','quali',
                  'quando','dove','perche','anche','alla','alle','agli','dal','dalla','non','più','piu','posso','potete','avete','vostro','vostra',
                  'the','and','for','you','are','what','how','can','with','your','der','die','das','und','ist','wie','was','les','des','est','une','pour','vous')
    and w !~ '^[0-9]{1,2}$';
  if v is null then return null; end if;
  return to_tsquery('simple', v);
exception when others then
  return null;
end $$;

-- ricerca ibrida: top-N semantico + top-N parole chiave, fusi con RRF (k = 60)
create or replace function public.wa_hybrid_search(
  p_client_id uuid,
  p_embedding vector(1536),
  p_query text,
  p_match_count int default 12
) returns table (
  id uuid, page_id uuid, idx int, content text, url text, anchor text, heading_path text, title text, kind text,
  similarity float, keyword_rank float, score float
) language sql stable set search_path = public, extensions as $$
  with q as (select public.wa_keyword_query(p_query) as tsq),
  vec as (
    select c.id, row_number() over (order by c.embedding <=> p_embedding) as r, 1 - (c.embedding <=> p_embedding) as sim
    from public.wa_chunks c join public.wa_pages p on p.id = c.page_id
    where c.client_id = p_client_id and p.enabled = true and c.embedding is not null
    order by c.embedding <=> p_embedding
    limit 40
  ),
  kw as (
    select c.id, row_number() over (order by ts_rank_cd(c.fts, q.tsq) desc) as r, ts_rank_cd(c.fts, q.tsq) as kr
    from public.wa_chunks c join public.wa_pages p on p.id = c.page_id, q
    where c.client_id = p_client_id and p.enabled = true and q.tsq is not null and c.fts @@ q.tsq
    order by ts_rank_cd(c.fts, q.tsq) desc
    limit 40
  ),
  fused as (
    select coalesce(vec.id, kw.id) as id,
           coalesce(1.0 / (60 + vec.r), 0) + coalesce(1.0 / (60 + kw.r), 0) as score,
           vec.sim, kw.kr
    from vec full outer join kw on kw.id = vec.id
  )
  select c.id, c.page_id, c.idx, c.content, c.url, c.anchor, c.heading_path, c.title, p.kind,
         coalesce(f.sim, 1 - (c.embedding <=> p_embedding)) as similarity, coalesce(f.kr, 0) as keyword_rank, f.score
  from fused f join public.wa_chunks c on c.id = f.id join public.wa_pages p on p.id = c.page_id
  order by f.score desc
  limit p_match_count;
$$;
revoke execute on function public.wa_hybrid_search(uuid, vector, text, int) from public, anon, authenticated;
grant execute on function public.wa_hybrid_search(uuid, vector, text, int) to service_role;
revoke execute on function public.wa_keyword_query(text) from public, anon;
grant execute on function public.wa_keyword_query(text) to authenticated, service_role;

-- ------------------------------------------------------------------------------ "Perché ha risposto così"
alter table public.wa_messages add column if not exists retrieval jsonb;

-- ------------------------------------------------------------------------------ domande di prova
create table if not exists public.wa_eval_questions (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.wa_clients(id) on delete cascade,
  question text not null,
  expected text,            -- informazioni che la risposta deve contenere (separate da virgola), facoltativo
  expected_url text,        -- pagina che dovrebbe essere linkata, facoltativo
  last_run_at timestamptz,
  last_answer text,
  last_pass boolean,
  last_details jsonb,
  created_at timestamptz not null default now()
);
create index if not exists wa_eval_questions_client on public.wa_eval_questions (client_id);
alter table public.wa_eval_questions enable row level security;
drop policy if exists wa_client_access on public.wa_eval_questions;
create policy wa_client_access on public.wa_eval_questions for all to authenticated
  using (public.wa_can_access_client(client_id)) with check (public.wa_can_access_client(client_id));

-- =====================================================================================================================
-- >>> 0010_crawl_robustness.sql
-- =====================================================================================================================
-- =====================================================================================================================
-- WiSiAgent — 0010: CRAWL PIÙ ROBUSTO. Idempotente, non cancella dati.
--
--  - wa_pages.last_error / last_failed_at: l'ultimo tentativo fallito di una pagina già indicizzata. Il contenuto e i
--    frammenti restano attivi; la pagina mostra "Ultimo tentativo fallito" con il motivo. Si azzera al successo.
--  - wa_clients.crawl_rps: richieste al secondo verso il sito del cliente durante il crawl (default 1, da 0.1 a 10).
-- Il crawler funziona anche senza questa migrazione (scrive il motivo nel campo error), ma senza i due campi una
-- pagina fallita non si distingue bene da una pagina con contenuto.
-- =====================================================================================================================

alter table public.wa_pages add column if not exists last_error text;
alter table public.wa_pages add column if not exists last_failed_at timestamptz;

alter table public.wa_clients add column if not exists crawl_rps numeric not null default 1;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'wa_clients_crawl_rps_range') then
    alter table public.wa_clients add constraint wa_clients_crawl_rps_range check (crawl_rps >= 0.1 and crawl_rps <= 10);
  end if;
end $$;

-- pagine segnate "failed" in passato ma che hanno ancora frammenti: tornano "ok" con il motivo come ultimo tentativo
update public.wa_pages
   set status = 'ok', last_error = coalesce(last_error, error), last_failed_at = coalesce(last_failed_at, last_crawled_at), error = null
 where kind = 'page' and status = 'failed' and chunk_count > 0;

-- =====================================================================================================================
-- >>> 0011_feature_flags.sql
-- =====================================================================================================================
-- =====================================================================================================================
-- WiSiAgent — 0011: INTERRUTTORI DI PIATTAFORMA PER INBOX E LEAD. Idempotente, non tocca tabelle né dati esistenti.
--
--  inbox_enabled  → scheda Inbox, passaggio a operatore, escalation (email e Inbox), risposte degli operatori
--  leads_enabled  → scheda Lead, modulo di raccolta contatti nel widget e nella pagina chat
--
-- Spenti di default. Valgono per tutta la piattaforma (tutte le organizzazioni) e si cambiano SOLO da qui, dal SQL
-- Editor: wa_settings è leggibile dall'app ma nessun utente può scriverla (nessuna policy di scrittura, migrazione 0006).
-- Conversazioni, lead, escalation e risposte degli operatori già salvati restano nel database; le impostazioni dei
-- clienti (passaggio a operatore, raccolta lead) restano salvate e tornano attive quando si riaccende l'interruttore.
--
-- Riattivare (effetto entro ~30 secondi nelle funzioni, al prossimo caricamento nel pannello):
--   update public.wa_settings set value = 'true'::jsonb, updated_at = now() where key = 'inbox_enabled';
--   update public.wa_settings set value = 'true'::jsonb, updated_at = now() where key = 'leads_enabled';
-- Spegnere di nuovo: stessa istruzione con 'false'::jsonb.
-- Senza questa migrazione le funzioni restano comunque nascoste (riga mancante = spento).
-- =====================================================================================================================

insert into public.wa_settings (key, value) values ('inbox_enabled', 'false'::jsonb) on conflict (key) do nothing;
insert into public.wa_settings (key, value) values ('leads_enabled', 'false'::jsonb) on conflict (key) do nothing;

-- =====================================================================================================================
-- >>> 0012_org_creation.sql
-- =====================================================================================================================
-- =====================================================================================================================
-- WiSiAgent — 0012: "+ NUOVA ORGANIZZAZIONE" DALLA HOME. Idempotente, non tocca tabelle, policy né dati.
--
-- Aggiunge due funzioni che mettono in un posto solo le regole già decise su chi può creare un'organizzazione:
--   - amministratore della piattaforma (riga in wa_admins, gestita solo da SQL Editor): sempre;
--   - chiunque altro: solo con l'iscrizione libera accesa (wa_settings.public_signup), email verificata e nessuna
--     organizzazione di cui fa già parte (stesse condizioni di wa_signup_create_org, migrazione 0007, che resta com'è).
-- Chi crea diventa owner. Piano 'free' e limiti predefiniti, come sempre.
--
--   wa_can_create_org()       → true / false: la home mostra la card "+ Nuova organizzazione" solo se true
--   wa_create_org(p_name)     → id della nuova organizzazione
--
-- Senza questa migrazione l'app usa le regole di prima: la creazione resta possibile solo con l'iscrizione libera
-- accesa e solo a chi non fa ancora parte di un'organizzazione.
-- Ritorno indietro: drop function public.wa_create_org(text); drop function public.wa_can_create_org();
-- =====================================================================================================================

create or replace function public.wa_can_create_org() returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and (
    exists (select 1 from public.wa_admins where user_id = auth.uid())
    or (
      coalesce((select value from public.wa_settings where key = 'public_signup'), 'false'::jsonb) = 'true'::jsonb
      and public.wa_my_verified_email() is not null
      and not exists (select 1 from public.wa_org_members where user_id = auth.uid())
    )
  );
$$;

create or replace function public.wa_create_org(p_name text) returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_org uuid;
  v_name text := nullif(trim(coalesce(p_name, '')), '');
  v_email text;
begin
  if auth.uid() is null then raise exception 'Accedi prima' using errcode = '42501'; end if;
  -- everyone but platform admins: exactly the sign-up rules (public_signup on, verified email, first organization)
  if not exists (select 1 from public.wa_admins where user_id = auth.uid()) then
    return public.wa_signup_create_org(p_name);
  end if;
  if v_name is null then raise exception 'Nome organizzazione mancante' using errcode = '22023'; end if;
  if length(v_name) > 80 then raise exception 'Nome troppo lungo (massimo 80 caratteri)' using errcode = '22023'; end if;
  select email into v_email from auth.users where id = auth.uid();
  insert into public.wa_organizations (slug, name, plan, created_by)
  values (left(regexp_replace(lower(v_name), '[^a-z0-9]+', '-', 'g'), 40) || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 6), v_name, 'free', auth.uid())
  returning id into v_org;
  insert into public.wa_org_members (org_id, user_id, role, email) values (v_org, auth.uid(), 'owner', v_email);
  return v_org;
end $$;

revoke execute on function public.wa_can_create_org() from public, anon;
grant execute on function public.wa_can_create_org() to authenticated, service_role;
revoke execute on function public.wa_create_org(text) from public, anon;
grant execute on function public.wa_create_org(text) to authenticated, service_role;

-- =====================================================================================================================
-- >>> 0013_no_plan_limits.sql
-- =====================================================================================================================
-- =====================================================================================================================
-- WiSiAgent — 0013: PIANI IN DEFINIZIONE, NESSUN LIMITE. NOMI DEI MEMBRI. Idempotente, non cancella dati.
--
--  1. Nessun limite di piano: il database non blocca più nuovi clienti (limits.clients) né nuovi inviti
--     (limits.members). I campi wa_organizations.plan e .limits restano, inutilizzati: serviranno quando i piani
--     saranno legati all'utente. Resta il blocco che impedisce di cambiarli dall'app (wa_org_plan_guard).
--  2. Creazione di organizzazioni: iscrizione libera accesa (wa_settings.public_signup) oppure amministratore della
--     piattaforma (wa_admins), e in ogni caso email verificata. Nessun limite al numero di organizzazioni: non c'è più
--     la regola "solo la prima".
--  3. wa_org_member_names(p_org): nome e cognome (metadati dell'account) dei membri che chi chiama può già vedere nel
--     Team: tutti per owner / admin, solo sé stesso per un collaboratore. Non espone altro.
-- Policy, tabelle e dati esistenti non cambiano.
-- =====================================================================================================================

-- ------------------------------------------------------------------------------ 1a. clienti: niente limite di piano
create or replace function public.wa_clients_org_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_org uuid;
begin
  if tg_op = 'INSERT' then
    if new.org_id is null and auth.uid() is not null then
      select m.org_id into v_org from public.wa_org_members m where m.user_id = auth.uid() and m.role in ('owner', 'admin');
      if (select count(*) from public.wa_org_members m where m.user_id = auth.uid() and m.role in ('owner', 'admin')) = 1 then
        new.org_id := v_org;
      end if;
    end if;
    if new.org_id is null and auth.uid() is not null then
      raise exception 'Organizzazione del cliente mancante' using errcode = '42501';
    end if;
  elsif tg_op = 'UPDATE' then
    if new.org_id is distinct from old.org_id and auth.uid() is not null then
      raise exception 'Non si può spostare un cliente in un''altra organizzazione' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;

-- ------------------------------------------------------------------------------ 1b. inviti: niente limite membri
create or replace function public.wa_create_invite(p_org uuid, p_email text, p_role text, p_client_ids uuid[] default '{}', p_days int default 7)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_role text := public.wa_org_role(p_org);
  v_email text := lower(trim(coalesce(p_email, '')));
  v_clients uuid[] := coalesce(p_client_ids, '{}');
  v_token text := public.wa_new_token();
  v_existed boolean;
  v_id uuid; v_exp timestamptz;
begin
  if auth.uid() is null or v_role is null then raise exception 'Non fai parte di questa organizzazione' using errcode = '42501'; end if;
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Email non valida' using errcode = '22023'; end if;
  if p_role not in ('admin', 'collaborator') then raise exception 'Ruolo non valido' using errcode = '22023'; end if;
  if v_role = 'collaborator' and p_role <> 'collaborator' then raise exception 'Un collaboratore può invitare solo collaboratori' using errcode = '42501'; end if;
  if exists (select 1 from public.wa_org_members m join auth.users u on u.id = m.user_id where m.org_id = p_org and lower(u.email) = v_email) then
    raise exception 'Questa persona fa già parte dell''organizzazione' using errcode = '23505';
  end if;
  if p_role = 'admin' then v_clients := '{}'; end if;
  if exists (
    select 1 from unnest(v_clients) cid
    where not exists (select 1 from public.wa_clients c where c.id = cid and c.org_id = p_org)
       or (v_role = 'collaborator' and not exists (select 1 from public.wa_client_assignments a where a.client_id = cid and a.user_id = auth.uid()))
  ) then raise exception 'Puoi assegnare solo clienti a cui hai accesso' using errcode = '42501'; end if;
  if p_role = 'collaborator' and cardinality(v_clients) = 0 then raise exception 'Scegli almeno un cliente per il collaboratore' using errcode = '22023'; end if;
  update public.wa_invites set revoked_at = now()
   where org_id = p_org and lower(email) = v_email and accepted_at is null and revoked_at is null and declined_at is null;
  -- account esistente = utente con questa email e indirizzo già confermato
  v_existed := exists (select 1 from auth.users u where lower(u.email) = v_email and u.email_confirmed_at is not null);
  v_exp := now() + make_interval(days => greatest(1, least(coalesce(p_days, 7), 30)));
  insert into public.wa_invites (org_id, email, role, client_ids, token_hash, expires_at, created_by, target_existed)
  values (p_org, v_email, p_role, (select coalesce(array_agg(distinct x), '{}') from unnest(v_clients) x), public.wa_hash_token(v_token), v_exp, auth.uid(), v_existed)
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'token', v_token, 'expires_at', v_exp, 'target_existed', v_existed);
end $$;

-- ------------------------------------------------------------------------------ 2. creazione di organizzazioni
create or replace function public.wa_can_create_org() returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null
     and public.wa_my_verified_email() is not null
     and (exists (select 1 from public.wa_admins where user_id = auth.uid())
          or coalesce((select value from public.wa_settings where key = 'public_signup'), 'false'::jsonb) = 'true'::jsonb);
$$;

create or replace function public.wa_create_org(p_name text) returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_org uuid;
  v_name text := nullif(trim(coalesce(p_name, '')), '');
  v_email text := public.wa_my_verified_email();
begin
  if auth.uid() is null then raise exception 'Accedi prima' using errcode = '42501'; end if;
  if v_email is null then raise exception 'Conferma prima il tuo indirizzo email' using errcode = '42501'; end if;
  if not exists (select 1 from public.wa_admins where user_id = auth.uid())
     and coalesce((select value from public.wa_settings where key = 'public_signup'), 'false'::jsonb) <> 'true'::jsonb then
    raise exception 'L''iscrizione è solo su invito' using errcode = '42501';
  end if;
  if v_name is null then raise exception 'Nome organizzazione mancante' using errcode = '22023'; end if;
  if length(v_name) > 80 then raise exception 'Nome troppo lungo (massimo 80 caratteri)' using errcode = '22023'; end if;
  insert into public.wa_organizations (slug, name, plan, created_by)
  values (left(regexp_replace(lower(v_name), '[^a-z0-9]+', '-', 'g'), 40) || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 6), v_name, 'free', auth.uid())
  returning id into v_org;
  insert into public.wa_org_members (org_id, user_id, role, email) values (v_org, auth.uid(), 'owner', v_email);
  return v_org;
end $$;

-- the sign-up page's own function follows the same rules (no more "first organization only")
create or replace function public.wa_signup_create_org(p_name text) returns uuid
language plpgsql volatile security definer set search_path = '' as $$
begin
  return public.wa_create_org(p_name);
end $$;

-- ------------------------------------------------------------------------------ 3. nomi dei membri (Team)
create or replace function public.wa_org_member_names(p_org uuid)
returns table (user_id uuid, first_name text, last_name text, full_name text)
language sql stable security definer set search_path = '' as $$
  select u.id,
         nullif(trim(u.raw_user_meta_data ->> 'first_name'), ''),
         nullif(trim(u.raw_user_meta_data ->> 'last_name'), ''),
         nullif(trim(u.raw_user_meta_data ->> 'full_name'), '')
  from public.wa_org_members m join auth.users u on u.id = m.user_id
  where m.org_id = p_org
    and (public.wa_is_org_admin(p_org) or m.user_id = auth.uid());
$$;

do $$
declare f text;
begin
  foreach f in array array['wa_can_create_org()', 'wa_create_org(text)', 'wa_signup_create_org(text)', 'wa_org_member_names(uuid)',
                           'wa_create_invite(uuid,text,text,uuid[],int)'] loop
    execute format('revoke execute on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
end $$;

-- =====================================================================================================================
-- >>> 0014_member_exit.sql
-- =====================================================================================================================
-- =====================================================================================================================
-- WiSiAgent — 0014: USCITA DI UN UTENTE. Idempotente. Tocca solo oggetti wa_ (auth.users viene solo letto/referenziato).
--
--  1. Collegamenti ad auth.users verificati e, se mancano o sono sbagliati, ricreati: eliminando un utente da
--     Authentication spariscono le sue appartenenze (wa_org_members), le assegnazioni ai clienti
--     (wa_client_assignments) e la riga in wa_admins; i riferimenti "creato da / invitato da / accettato da" diventano
--     vuoti. Le tabelle 0006 nascevano con "create table if not exists": se esistevano già senza questi vincoli
--     (o con vincoli diversi), un utente eliminato restava nel Team come membro fantasma.
--  2. Pulizia dei fantasmi già presenti: membri e assegnazioni di utenti che non esistono più (o eliminati "soft"),
--     riferimenti orfani azzerati, inviti in sospeso per account che non esistono più revocati.
--  3. Trigger su wa_org_members: quando un membro sparisce (rimosso, uscito, account eliminato) perde anche le
--     assegnazioni ai clienti di quell'organizzazione. Se sparisce l'owner (solo eliminando l'account da Supabase:
--     dall'app è bloccato) diventa owner l'admin più anziano, così l'organizzazione non resta senza proprietario.
--  4. Funzioni:
--     - wa_remove_member(org, utente): owner e admin rimuovono un membro; un admin non rimuove l'owner; l'owner non si
--       rimuove (è sempre l'unico owner: prima passa la proprietà). Chiunque può togliere sé stesso (= lasciare).
--     - wa_leave_org(org): esci da un'organizzazione (non se sei l'owner).
--     - wa_transfer_ownership(org, utente): solo l'owner; l'altro membro diventa owner, tu diventi admin.
--     - wa_delete_org(org, conferma): solo l'owner, scrivendo il nome esatto; elimina clienti (documenti, pagine,
--       conversazioni…), membri e inviti, poi l'organizzazione. Nessun cliente resta senza organizzazione.
--     - wa_account_deletion_check(utente): solo service role (funzione "account"): dice se l'account si può eliminare.
-- I permessi esistenti (policy, ruoli, regole su inviti e clienti) non cambiano.
-- =====================================================================================================================

-- ------------------------------------------------------------------------------ 1+2. pulizia, poi vincoli
-- utente "vivo": esiste in auth.users e non è stato eliminato in modo soft (deleted_at, se la colonna c'è)
create or replace function public.wa_user_alive(p_user uuid) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare v boolean;
begin
  if p_user is null then return false; end if;
  begin
    execute 'select exists (select 1 from auth.users u where u.id = $1 and u.deleted_at is null)' into v using p_user;
  exception when undefined_column then
    select exists (select 1 from auth.users u where u.id = p_user) into v;
  end;
  return v;
end $$;
revoke all on function public.wa_user_alive(uuid) from public, anon, authenticated;

-- ------------------------------------------------------------------------------ 3. trigger (prima della pulizia)
create or replace function public.wa_org_members_after_delete() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_next uuid;
begin
  delete from public.wa_client_assignments where org_id = old.org_id and user_id = old.user_id;
  if old.role = 'owner'
     and exists (select 1 from public.wa_organizations o where o.id = old.org_id)
     and not exists (select 1 from public.wa_org_members m where m.org_id = old.org_id and m.role = 'owner') then
    select m.user_id into v_next from public.wa_org_members m
     where m.org_id = old.org_id and m.role = 'admin' and public.wa_user_alive(m.user_id)
     order by m.created_at, m.user_id limit 1;
    if v_next is not null then
      update public.wa_org_members set role = 'owner' where org_id = old.org_id and user_id = v_next;
      delete from public.wa_client_assignments where org_id = old.org_id and user_id = v_next;
    end if;
  end if;
  return null;
end $$;
drop trigger if exists wa_org_members_after_delete on public.wa_org_members;
create trigger wa_org_members_after_delete after delete on public.wa_org_members
  for each row execute function public.wa_org_members_after_delete();

-- fantasmi: prima gli admin/collaboratori, poi gli owner (così il trigger trova un admin vivo da promuovere)
delete from public.wa_org_members m where m.role <> 'owner' and not public.wa_user_alive(m.user_id);
delete from public.wa_org_members m where not public.wa_user_alive(m.user_id);
delete from public.wa_client_assignments a where not public.wa_user_alive(a.user_id);
delete from public.wa_admins a where not exists (select 1 from auth.users u where u.id = a.user_id);
update public.wa_org_members m set invited_by = null where invited_by is not null and not exists (select 1 from auth.users u where u.id = m.invited_by);
update public.wa_client_assignments a set assigned_by = null where assigned_by is not null and not exists (select 1 from auth.users u where u.id = a.assigned_by);
update public.wa_invites i set created_by = null where created_by is not null and not exists (select 1 from auth.users u where u.id = i.created_by);
update public.wa_invites i set accepted_by = null where accepted_by is not null and not exists (select 1 from auth.users u where u.id = i.accepted_by);
update public.wa_organizations o set created_by = null where created_by is not null and not exists (select 1 from auth.users u where u.id = o.created_by);
-- inviti in sospeso per un account che c'era (target_existed) e ora non c'è più
update public.wa_invites i set revoked_at = now()
 where i.accepted_at is null and i.revoked_at is null and i.declined_at is null and i.expires_at > now()
   and i.target_existed is true
   and not exists (select 1 from auth.users u where lower(u.email) = lower(i.email));

-- vincoli: una sola FK per colonna, verso auth.users(id), con l'azione giusta
do $$
declare r record; c record; v_ok boolean;
begin
  for r in select * from (values
      ('wa_org_members', 'user_id', 'cascade'), ('wa_client_assignments', 'user_id', 'cascade'), ('wa_admins', 'user_id', 'cascade'),
      ('wa_org_members', 'invited_by', 'set null'), ('wa_client_assignments', 'assigned_by', 'set null'),
      ('wa_invites', 'created_by', 'set null'), ('wa_invites', 'accepted_by', 'set null'), ('wa_organizations', 'created_by', 'set null')
    ) t(tbl, col, act)
  loop
    if to_regclass('public.' || r.tbl) is null then continue; end if;
    v_ok := false;
    for c in
      select k.conname, k.confdeltype
        from pg_constraint k
        join pg_attribute a on a.attrelid = k.conrelid and a.attnum = k.conkey[1]
       where k.conrelid = ('public.' || r.tbl)::regclass and k.contype = 'f' and k.confrelid = 'auth.users'::regclass
         and cardinality(k.conkey) = 1 and a.attname = r.col
    loop
      if not v_ok and c.confdeltype = (case r.act when 'cascade' then 'c' else 'n' end) then
        v_ok := true;
      else
        execute format('alter table public.%I drop constraint %I', r.tbl, c.conname);
      end if;
    end loop;
    if not v_ok then
      execute format('alter table public.%I add constraint %I foreign key (%I) references auth.users(id) on delete %s',
                     r.tbl, r.tbl || '_' || r.col || '_wa_fkey', r.col, r.act);
      raise notice 'wa 0014: vincolo % . % ricreato (on delete %)', r.tbl, r.col, r.act;
    end if;
  end loop;
end $$;

-- ------------------------------------------------------------------------------ 4a. rimuovi un membro / esci
create or replace function public.wa_remove_member(p_org uuid, p_user uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare v_me text := public.wa_org_role(p_org); v_target text;
begin
  if auth.uid() is null or v_me is null then raise exception 'Non fai parte di questa organizzazione' using errcode = '42501'; end if;
  select role into v_target from public.wa_org_members where org_id = p_org and user_id = p_user;
  if v_target is null then raise exception 'Membro non trovato' using errcode = '22023'; end if;
  if p_user = auth.uid() then
    if v_target = 'owner' then
      raise exception 'Sei l''owner: per uscire passa prima la proprietà a un altro membro oppure elimina l''organizzazione' using errcode = '42501';
    end if;
  else
    if v_me not in ('owner', 'admin') then raise exception 'Solo owner e admin rimuovono membri' using errcode = '42501'; end if;
    if v_target = 'owner' then raise exception 'L''owner non può essere rimosso: può solo passare la proprietà' using errcode = '42501'; end if;
  end if;
  -- mai l'ultimo owner (con un solo owner per organizzazione equivale a: l'owner non esce)
  if v_target = 'owner' and (select count(*) from public.wa_org_members where org_id = p_org and role = 'owner') <= 1 then
    raise exception 'Non si può rimuovere l''ultimo owner' using errcode = '42501';
  end if;
  delete from public.wa_client_assignments where org_id = p_org and user_id = p_user;
  delete from public.wa_org_members where org_id = p_org and user_id = p_user;
end $$;

create or replace function public.wa_leave_org(p_org uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform public.wa_remove_member(p_org, auth.uid());
end $$;

-- ------------------------------------------------------------------------------ 4b. passaggio di proprietà
create or replace function public.wa_transfer_ownership(p_org uuid, p_user uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if public.wa_org_role(p_org) is distinct from 'owner' then raise exception 'Solo l''owner può passare la proprietà' using errcode = '42501'; end if;
  if p_user is null or p_user = auth.uid() then raise exception 'Scegli un altro membro' using errcode = '22023'; end if;
  if not exists (select 1 from public.wa_org_members where org_id = p_org and user_id = p_user) then
    raise exception 'Può diventare owner solo un membro dell''organizzazione' using errcode = '22023';
  end if;
  if not public.wa_user_alive(p_user) then raise exception 'Questo account non esiste più' using errcode = '22023'; end if;
  update public.wa_org_members set role = 'admin' where org_id = p_org and user_id = auth.uid();
  update public.wa_org_members set role = 'owner' where org_id = p_org and user_id = p_user;
  -- l'owner vede tutti i clienti: le assegnazioni da collaboratore non servono più
  delete from public.wa_client_assignments where org_id = p_org and user_id = p_user;
end $$;

-- ------------------------------------------------------------------------------ 4c. elimina un'organizzazione
-- restituisce gli id dei clienti eliminati (la funzione "account" toglie poi i loro file dai bucket wa-)
create or replace function public.wa_delete_org(p_org uuid, p_confirm text) returns uuid[]
language plpgsql volatile security definer set search_path = '' as $$
declare v_name text; v_ids uuid[];
begin
  if public.wa_org_role(p_org) is distinct from 'owner' then raise exception 'Solo l''owner può eliminare l''organizzazione' using errcode = '42501'; end if;
  select name into v_name from public.wa_organizations where id = p_org for update;
  if v_name is null then raise exception 'Organizzazione non trovata' using errcode = '22023'; end if;
  if lower(trim(coalesce(p_confirm, ''))) <> lower(trim(v_name)) then
    raise exception 'Per confermare scrivi esattamente il nome dell''organizzazione' using errcode = '22023';
  end if;
  select coalesce(array_agg(id), '{}') into v_ids from public.wa_clients where org_id = p_org;
  -- prima i clienti (a cascata: pagine, chunk, documenti, conversazioni, messaggi, lead, report…), poi l'organizzazione
  -- (a cascata: membri, assegnazioni, inviti). wa_clients.org_id è "on delete restrict": nessun cliente resta orfano.
  delete from public.wa_clients where org_id = p_org;
  delete from public.wa_organizations where id = p_org;
  return v_ids;
end $$;

-- ------------------------------------------------------------------------------ 4d. si può eliminare l'account?
create or replace function public.wa_account_deletion_check(p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_orgs jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'name', o.name,
           'members', (select count(*) from public.wa_org_members x where x.org_id = o.id)) order by o.name), '[]'::jsonb)
    into v_orgs
    from public.wa_org_members m join public.wa_organizations o on o.id = m.org_id
   where m.user_id = p_user and m.role = 'owner';
  if jsonb_array_length(v_orgs) > 0 then
    return jsonb_build_object('ok', false, 'reason', 'owner', 'orgs', v_orgs);
  end if;
  if exists (select 1 from public.wa_admins where user_id = p_user)
     and (select count(*) from public.wa_admins a where public.wa_user_alive(a.user_id)) <= 1 then
    return jsonb_build_object('ok', false, 'reason', 'platform_admin');
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- ------------------------------------------------------------------------------ permessi sulle funzioni
revoke all on function public.wa_leave_org(uuid) from public, anon;
revoke all on function public.wa_transfer_ownership(uuid, uuid) from public, anon;
revoke all on function public.wa_delete_org(uuid, text) from public, anon;
revoke all on function public.wa_remove_member(uuid, uuid) from public, anon;
grant execute on function public.wa_leave_org(uuid) to authenticated, service_role;
grant execute on function public.wa_transfer_ownership(uuid, uuid) to authenticated, service_role;
grant execute on function public.wa_delete_org(uuid, text) to authenticated, service_role;
grant execute on function public.wa_remove_member(uuid, uuid) to authenticated, service_role;
revoke all on function public.wa_account_deletion_check(uuid) from public, anon, authenticated;
grant execute on function public.wa_account_deletion_check(uuid) to service_role;
revoke all on function public.wa_org_members_after_delete() from public, anon, authenticated;

-- =====================================================================================================================
-- >>> 0015_incremental_recrawl.sql
-- =====================================================================================================================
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

-- =====================================================================================================================
-- >>> 0016_client_insert_returning.sql
-- =====================================================================================================================
-- =====================================================================================================================
-- WiSiAgent — 0016: CREAZIONE CLIENTE DALL'APP. Idempotente, non tocca dati. Stessi permessi di prima.
--
-- L'app crea un cliente con insert … returning (supabase.from('wa_clients').insert(…).select()). La policy di lettura
-- usava solo wa_can_access_client(id), che cerca il cliente nella tabella: dentro lo stesso comando la riga appena
-- inserita non è ancora visibile, quindi il "returning" veniva rifiutato ("new row violates row-level security policy").
-- La policy ora accetta anche owner/admin dell'organizzazione della riga (wa_is_org_admin(org_id)): è esattamente chi
-- già vedeva il cliente tramite wa_can_access_client, quindi nessuno ottiene accessi nuovi.
-- =====================================================================================================================

drop policy if exists wa_clients_select on public.wa_clients;
create policy wa_clients_select on public.wa_clients for select to authenticated
  using (public.wa_is_org_admin(org_id) or public.wa_can_access_client(id));

-- =====================================================================================================================
-- >>> 0017_map_rules.sql
-- =====================================================================================================================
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

-- =====================================================================================================================
-- >>> 0018_time_awareness.sql
-- =====================================================================================================================
-- =====================================================================================================================
-- WiSiAgent — 0018: L'ASSISTENTE CONOSCE IL TEMPO.
-- Richiede 0009. Idempotente, aggiunge solo colonne (nessun dato esistente modificato) e ricrea la funzione di ricerca.
--
--  - wa_clients.timezone: fuso orario del cliente (default Europe/Rome), per la data e l'ora di oggi nel prompt
--  - wa_pages: date della pagina salvate dal crawler
--      published_at / published_source  data di pubblicazione dichiarata dal sito (jsonld | meta | html | url)
--      modified_at  / modified_source   data di ultima modifica dichiarata (jsonld | meta | html | sitemap | header)
--      estimated_date / estimated_date_text  solo se il sito non dichiara nulla: la data più significativa citata nel
--                                        testo ("data stimata"), con il testo come compare nella pagina
--  - wa_hybrid_search(): restituisce anche le date della pagina e accetta p_recency (0 = nessun effetto): per le
--    domande sensibili al tempo dà un leggero vantaggio ai contenuti recenti, senza escludere quelli vecchi
-- =====================================================================================================================

alter table public.wa_clients add column if not exists timezone text not null default 'Europe/Rome';
comment on column public.wa_clients.timezone is 'Fuso orario IANA del cliente (es. Europe/Rome): data e ora di oggi passate all''assistente';

alter table public.wa_pages add column if not exists published_at timestamptz;
alter table public.wa_pages add column if not exists published_source text;
alter table public.wa_pages add column if not exists modified_at timestamptz;
alter table public.wa_pages add column if not exists modified_source text;
alter table public.wa_pages add column if not exists estimated_date date;
alter table public.wa_pages add column if not exists estimated_date_text text;
comment on column public.wa_pages.published_at is 'Data di pubblicazione dichiarata dal sito (metadati, JSON-LD, indirizzo)';
comment on column public.wa_pages.modified_at is 'Data di ultima modifica dichiarata dal sito (metadati, JSON-LD, sitemap, Last-Modified)';
comment on column public.wa_pages.estimated_date is 'Data stimata dal testo, solo quando il sito non dichiara date';

-- the return type changes (page dates): the old signature is dropped and recreated; callers passing 4 arguments keep working
drop function if exists public.wa_hybrid_search(uuid, vector, text, int);
drop function if exists public.wa_hybrid_search(uuid, vector, text, int, float);
create or replace function public.wa_hybrid_search(
  p_client_id uuid,
  p_embedding vector(1536),
  p_query text,
  p_match_count int default 12,
  p_recency float default 0
) returns table (
  id uuid, page_id uuid, idx int, content text, url text, anchor text, heading_path text, title text, kind text,
  similarity float, keyword_rank float, score float,
  published_at timestamptz, modified_at timestamptz, published_source text, modified_source text,
  estimated_date date, estimated_date_text text
) language sql stable set search_path = public, extensions as $$
  with q as (select public.wa_keyword_query(p_query) as tsq),
  vec as (
    select c.id, row_number() over (order by c.embedding <=> p_embedding) as r, 1 - (c.embedding <=> p_embedding) as sim
    from public.wa_chunks c join public.wa_pages p on p.id = c.page_id
    where c.client_id = p_client_id and p.enabled = true and c.embedding is not null
    order by c.embedding <=> p_embedding
    limit 40
  ),
  kw as (
    select c.id, row_number() over (order by ts_rank_cd(c.fts, q.tsq) desc) as r, ts_rank_cd(c.fts, q.tsq) as kr
    from public.wa_chunks c join public.wa_pages p on p.id = c.page_id, q
    where c.client_id = p_client_id and p.enabled = true and q.tsq is not null and c.fts @@ q.tsq
    order by ts_rank_cd(c.fts, q.tsq) desc
    limit 40
  ),
  fused as (
    select coalesce(vec.id, kw.id) as id,
           coalesce(1.0 / (60 + vec.r), 0) + coalesce(1.0 / (60 + kw.r), 0) as score,
           vec.sim, kw.kr
    from vec full outer join kw on kw.id = vec.id
  )
  -- recency: up to +p_recency on the fused score for a page dated today, fading over ~6 months; undated pages and
  -- p_recency = 0 → score unchanged. Future dates (upcoming events) count as fresh.
  select c.id, c.page_id, c.idx, c.content, c.url, c.anchor, c.heading_path, c.title, p.kind,
         coalesce(f.sim, 1 - (c.embedding <=> p_embedding)) as similarity, coalesce(f.kr, 0) as keyword_rank,
         f.score * (1 + case
           when p_recency > 0 and coalesce(p.modified_at, p.published_at, p.estimated_date::timestamptz) is not null
           then p_recency * exp(-greatest(extract(epoch from (now() - coalesce(p.modified_at, p.published_at, p.estimated_date::timestamptz))) / 86400.0, 0) / 180.0)
           else 0 end) as score,
         p.published_at, p.modified_at, p.published_source, p.modified_source, p.estimated_date, p.estimated_date_text
  from fused f join public.wa_chunks c on c.id = f.id join public.wa_pages p on p.id = c.page_id
  order by 12 desc
  limit p_match_count;
$$;
revoke execute on function public.wa_hybrid_search(uuid, vector, text, int, float) from public, anon, authenticated;
grant execute on function public.wa_hybrid_search(uuid, vector, text, int, float) to service_role;

-- =====================================================================================================================
-- >>> 0019_voice_messages.sql
-- =====================================================================================================================
-- =====================================================================================================================
-- WiSiAgent — 0019: MESSAGGI VOCALI (la voce diventa testo; l'assistente risponde per iscritto).
-- Idempotente, aggiunge solo colonne e una funzione; nessun dato esistente modificato.
--
--  - wa_messages.input_type: 'voice' per i messaggi dell'utente arrivati come vocale (null = scritto)
--  - wa_messages.audio_seconds: durata del vocale trascritto (statistiche e costi). L'audio NON viene conservato:
--    dopo la trascrizione resta solo il testo (wa_messages.content)
--  - wa_check_audio_budget(): secondi di audio per visitatore al minuto (contro abusi e costi), sulla stessa tabella
--    wa_rate_limits dei limiti dei messaggi, con chiavi "audio:…"
-- Le impostazioni (attivazione, durata massima) stanno in wa_clients.widget (voice_input, voice_max_seconds): nessuna
-- colonna nuova per il cliente.
-- =====================================================================================================================

alter table public.wa_messages add column if not exists input_type text;
alter table public.wa_messages add column if not exists audio_seconds numeric(8, 2);
comment on column public.wa_messages.input_type is 'voice = messaggio vocale trascritto (l''audio non viene conservato); null = scritto';
comment on column public.wa_messages.audio_seconds is 'Durata del messaggio vocale in secondi';

-- true = the seconds fit in the visitor's budget for the current minute (and are counted); false = over budget
create or replace function public.wa_check_audio_budget(p_key text, p_seconds int, p_limit int) returns boolean
language plpgsql set search_path = '' as $$
declare r record;
begin
  select * into r from public.wa_rate_limits where key = p_key for update;
  if not found then
    if p_seconds > p_limit then return false; end if;
    insert into public.wa_rate_limits(key, window_start, count) values (p_key, now(), p_seconds);
    return true;
  end if;
  if r.window_start < now() - interval '1 minute' then
    if p_seconds > p_limit then return false; end if;
    update public.wa_rate_limits set window_start = now(), count = p_seconds where key = p_key;
    return true;
  end if;
  if r.count + p_seconds > p_limit then return false; end if;
  update public.wa_rate_limits set count = count + p_seconds where key = p_key;
  return true;
end $$;
revoke execute on function public.wa_check_audio_budget(text, int, int) from public, anon, authenticated;
grant execute on function public.wa_check_audio_budget(text, int, int) to service_role;

-- =====================================================================================================================
-- >>> 0020_report_brand.sql
-- =====================================================================================================================
-- =====================================================================================================================
-- WiSiAgent — 0020: ASPETTO DEI REPORT (PDF ed email).
-- Idempotente, aggiunge solo una colonna; i report (wa_reports) e la loro logica non cambiano.
--
--  - wa_clients.report_brand: { logo_url, color } del cliente per il PDF e per l'email dei report.
--    Vuoto = marchio WiSiAgent. Il logo deve essere PNG o JPG (formati che un PDF può incorporare).
-- =====================================================================================================================

alter table public.wa_clients add column if not exists report_brand jsonb not null default '{}'::jsonb;
comment on column public.wa_clients.report_brand is 'Aspetto dei report PDF/email: {"logo_url": "https://…png|jpg", "color": "#rrggbb"}; vuoto = WiSiAgent';

-- =====================================================================================================================
-- >>> 0021_reports_v2.sql
-- =====================================================================================================================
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

-- =====================================================================================================================
-- >>> 0022_faq_groups.sql
-- =====================================================================================================================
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

-- =====================================================================================================================
-- >>> 0023_test_conversations.sql
-- =====================================================================================================================
-- =====================================================================================================================
-- WiSiAgent — 0023: CONVERSAZIONI DI PROVA separate dai dati reali.
-- Idempotente; aggiunge una colonna, ricrea la vista delle statistiche (stesse colonne + due nuove in fondo) e un job
-- pg_cron senza segreti. Nessun dato esistente modificato: prima di questa migrazione la scheda Prova non salvava
-- conversazioni, quindi tutte quelle già presenti restano reali (is_test = false).
--
--  - wa_conversations.is_test: conversazione fatta nella scheda Prova (chat di prova e test automatici). Esclusa da
--    dashboard, panoramica, Conversazioni (salvo il filtro "Prove"), Inbox, report, domande frequenti, limiti di
--    richieste, notifiche, escalation e lead
--  - wa_client_stats: conteggi senza prove; in più tokens_30d (uso reale) e test_tokens_30d (costo delle prove, a parte)
--  - wa_test_cleanup: ogni notte elimina le conversazioni di prova più vecchie di 30 giorni (messaggi in cascata)
-- =====================================================================================================================

alter table public.wa_conversations add column if not exists is_test boolean not null default false;
comment on column public.wa_conversations.is_test is 'Conversazione della scheda Prova: esclusa da statistiche, report, Inbox e conteggi; eliminata dopo 30 giorni';
create index if not exists wa_conversations_client_test_idx on public.wa_conversations (client_id, is_test, created_at desc);

create or replace view public.wa_client_stats with (security_invoker = true) as
select c.id as client_id,
  (select count(*) from public.wa_pages p where p.client_id = c.id and p.status = 'ok' and p.enabled) as pages_indexed,
  (select coalesce(sum(p.chunk_count),0) from public.wa_pages p where p.client_id = c.id and p.enabled) as chunks,
  (select count(*) from public.wa_conversations v where v.client_id = c.id and not v.is_test and v.created_at > now() - interval '30 days') as conversations_30d,
  (select count(*) from public.wa_messages m join public.wa_conversations v on v.id = m.conversation_id where v.client_id = c.id and not v.is_test and m.created_at > now() - interval '30 days') as messages_30d,
  (select count(*) from public.wa_conversations v where v.client_id = c.id and not v.is_test and v.status in ('escalated','human')) as open_escalations,
  (select count(*) from public.wa_leads l where l.client_id = c.id
     and not exists (select 1 from public.wa_conversations v where v.id = l.conversation_id and v.is_test)) as leads,
  (select case when count(*) = 0 then null else round(100.0 * count(*) filter (where v.status not in ('escalated','human')) / count(*)) end
     from public.wa_conversations v where v.client_id = c.id and not v.is_test and v.created_at > now() - interval '30 days') as resolution_rate,
  (select coalesce(sum(coalesce(m.tokens_in, 0) + coalesce(m.tokens_out, 0)), 0) from public.wa_messages m join public.wa_conversations v on v.id = m.conversation_id
     where v.client_id = c.id and not v.is_test and m.created_at > now() - interval '30 days') as tokens_30d,
  (select coalesce(sum(coalesce(m.tokens_in, 0) + coalesce(m.tokens_out, 0)), 0) from public.wa_messages m join public.wa_conversations v on v.id = m.conversation_id
     where v.client_id = c.id and v.is_test and m.created_at > now() - interval '30 days') as test_tokens_30d
from public.wa_clients c;

do $$ begin
  if exists (select 1 from cron.job where jobname = 'wa_test_cleanup') then
    perform cron.unschedule('wa_test_cleanup');
  end if;
  perform cron.schedule('wa_test_cleanup', '40 3 * * *', $c$ delete from public.wa_conversations where is_test and created_at < now() - interval '30 days'; $c$);
exception when others then raise notice 'pg_cron non disponibile: %', sqlerrm;
end $$;

-- =====================================================================================================================
-- >>> 0024_usage_log.sql
-- =====================================================================================================================
-- =====================================================================================================================
-- WiSiAgent — 0024: COSTO DEI CALCOLI DI SERVIZIO separato dalle conversazioni.
-- Idempotente; aggiunge una tabella e una colonna in fondo alla vista delle statistiche. Nessun dato modificato.
--
--  - wa_usage_log: token usati da calcoli che non sono conversazioni (per ora il raggruppamento delle domande
--    frequenti: titoli dei gruppi con un modello piccolo fisso + embeddings delle domande nuove), con l'origine
--    (home o report). Scritta solo dalle Edge Functions; leggibile da chi ha accesso al cliente
--  - wa_client_stats: + faq_tokens_30d (stessa vista di 0023, colonna nuova in fondo)
-- =====================================================================================================================

create table if not exists public.wa_usage_log (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.wa_clients(id) on delete cascade,
  kind text not null,                 -- 'faq'
  model text,                         -- model of the text call (embeddings: text-embedding-3-small)
  tokens_in int not null default 0,
  tokens_out int not null default 0,
  embedding_tokens int not null default 0,
  meta jsonb,                         -- { source: 'home' | 'report', period, questions, new_questions }
  created_at timestamptz not null default now()
);
create index if not exists wa_usage_log_client on public.wa_usage_log (client_id, created_at desc);
alter table public.wa_usage_log enable row level security;
drop policy if exists wa_usage_log_read on public.wa_usage_log;
create policy wa_usage_log_read on public.wa_usage_log for select to authenticated using (public.wa_can_access_client(client_id));

create or replace view public.wa_client_stats with (security_invoker = true) as
select c.id as client_id,
  (select count(*) from public.wa_pages p where p.client_id = c.id and p.status = 'ok' and p.enabled) as pages_indexed,
  (select coalesce(sum(p.chunk_count),0) from public.wa_pages p where p.client_id = c.id and p.enabled) as chunks,
  (select count(*) from public.wa_conversations v where v.client_id = c.id and not v.is_test and v.created_at > now() - interval '30 days') as conversations_30d,
  (select count(*) from public.wa_messages m join public.wa_conversations v on v.id = m.conversation_id where v.client_id = c.id and not v.is_test and m.created_at > now() - interval '30 days') as messages_30d,
  (select count(*) from public.wa_conversations v where v.client_id = c.id and not v.is_test and v.status in ('escalated','human')) as open_escalations,
  (select count(*) from public.wa_leads l where l.client_id = c.id
     and not exists (select 1 from public.wa_conversations v where v.id = l.conversation_id and v.is_test)) as leads,
  (select case when count(*) = 0 then null else round(100.0 * count(*) filter (where v.status not in ('escalated','human')) / count(*)) end
     from public.wa_conversations v where v.client_id = c.id and not v.is_test and v.created_at > now() - interval '30 days') as resolution_rate,
  (select coalesce(sum(coalesce(m.tokens_in, 0) + coalesce(m.tokens_out, 0)), 0) from public.wa_messages m join public.wa_conversations v on v.id = m.conversation_id
     where v.client_id = c.id and not v.is_test and m.created_at > now() - interval '30 days') as tokens_30d,
  (select coalesce(sum(coalesce(m.tokens_in, 0) + coalesce(m.tokens_out, 0)), 0) from public.wa_messages m join public.wa_conversations v on v.id = m.conversation_id
     where v.client_id = c.id and v.is_test and m.created_at > now() - interval '30 days') as test_tokens_30d,
  (select coalesce(sum(u.tokens_in + u.tokens_out + u.embedding_tokens), 0) from public.wa_usage_log u
     where u.client_id = c.id and u.kind = 'faq' and u.created_at > now() - interval '30 days') as faq_tokens_30d
from public.wa_clients c;

-- =====================================================================================================================
-- >>> 0025_robust_recrawl.sql
-- =====================================================================================================================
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

-- =====================================================================================================================
-- >>> 0026_client_portal.sql
-- =====================================================================================================================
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

-- =====================================================================================================================
-- >>> 0027_attention_signals.sql
-- =====================================================================================================================
-- =====================================================================================================================
-- WiSiAgent — 0027: COSE DA VEDERE nella Panoramica del cliente e nella home "Le tue organizzazioni".
-- Idempotente. Solo funzioni nuove, in sola lettura; nessuna tabella, dato, policy o funzione esistente cambia.
--
--  - wa_is_referral(text): la risposta rimanda agli uffici? Stessa regola delle domande frequenti (_shared/faq.ts,
--    REFERRAL): parole come contattare, rivolgersi, ufficio, sportello, telefono, chiamare, recarsi; i titoli dei link
--    ("Orari degli uffici") non contano.
--  - wa_client_attention(client, giorni): per la Panoramica, sulle conversazioni reali (mai le prove, 0023), nel
--    periodo e nel periodo precedente della stessa durata: conversazioni, domande, domande senza contenuto trovato
--    (no_answer), domande rimandate agli uffici (la prima risposta dell'assistente dopo la domanda rimanda agli uffici
--    e la domanda non è senza risposta), data della prima conversazione, e le ultime 50 domande di ciascun elenco con
--    la conversazione. Solo per chi ha accesso al cliente (wa_can_access_client), altrimenti null.
--  - wa_org_signals(): per la home, una riga per organizzazione dell'utente, contando solo i clienti che può vedere:
--    clienti (assistenti), aggiornamenti automatici da verificare o non riusciti, report in bozza, suggerimenti nuovi
--    dal portale cliente (0026).
-- =====================================================================================================================

create or replace function public.wa_is_referral(p text) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(
    regexp_replace(p, '\[([^\]]{1,160})\]\((https?://[^\s)]+)\)', ' ', 'g')
      ~* '\m(contatt\w*|rivolg\w*|uffic\w*|sportell\w*|telefon\w*|chiam\w*|recarsi|recati)\M',
    false);
$$;

create or replace function public.wa_client_attention(p_client uuid, p_days int default 30) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  n int := greatest(1, least(coalesce(p_days, 30), 365));
  t0 timestamptz := now() - make_interval(days => n);
  t1 timestamptz := now() - make_interval(days => 2 * n);
  res jsonb;
begin
  if not public.wa_can_access_client(p_client) then return null; end if;

  with q as (
    select m.id, m.conversation_id, m.content, m.created_at, m.no_answer,
      (select a.content from public.wa_messages a
        where a.conversation_id = m.conversation_id and a.role = 'assistant' and a.created_at >= m.created_at
        order by a.created_at limit 1) as answer
    from public.wa_messages m
    join public.wa_conversations v on v.id = m.conversation_id
    where v.client_id = p_client and not v.is_test and m.role = 'user' and m.created_at > t1
  ), f as (
    select q.id, q.conversation_id, left(regexp_replace(q.content, '\s+', ' ', 'g'), 300) as text, q.created_at,
      q.created_at > t0 as cur, q.no_answer,
      (not q.no_answer and public.wa_is_referral(q.answer)) as referral
    from q
  )
  select jsonb_build_object(
    'days', n,
    'questions', count(*) filter (where cur),
    'questions_prev', count(*) filter (where not cur),
    'no_answer', count(*) filter (where cur and no_answer),
    'no_answer_prev', count(*) filter (where not cur and no_answer),
    'referrals', count(*) filter (where cur and referral),
    'referrals_prev', count(*) filter (where not cur and referral),
    'recent_no_answer', coalesce((select jsonb_agg(jsonb_build_object('conversation_id', x.conversation_id, 'created_at', x.created_at, 'text', x.text) order by x.created_at desc)
        from (select * from f where f.cur and f.no_answer order by f.created_at desc limit 50) x), '[]'::jsonb),
    'recent_referrals', coalesce((select jsonb_agg(jsonb_build_object('conversation_id', x.conversation_id, 'created_at', x.created_at, 'text', x.text) order by x.created_at desc)
        from (select * from f where f.cur and f.referral order by f.created_at desc limit 50) x), '[]'::jsonb)
  ) into res from f;

  return res || jsonb_build_object(
    'conversations', (select count(*) from public.wa_conversations v where v.client_id = p_client and not v.is_test and v.created_at > t0),
    'conversations_prev', (select count(*) from public.wa_conversations v where v.client_id = p_client and not v.is_test and v.created_at > t1 and v.created_at <= t0),
    'first_conversation_at', (select min(v.created_at) from public.wa_conversations v where v.client_id = p_client and not v.is_test)
  );
end;
$$;

create or replace function public.wa_org_signals()
returns table (org_id uuid, clients int, recrawl_review int, recrawl_error int, draft_reports int, new_suggestions int)
language sql stable security definer set search_path = '' as $$
  select c.org_id,
    count(*)::int,
    count(*) filter (where c.last_recrawl_status = 'review')::int,
    count(*) filter (where c.last_recrawl_status = 'error')::int,
    coalesce(sum((select count(*) from public.wa_reports r where r.client_id = c.id and r.status = 'draft')), 0)::int,
    coalesce(sum((select count(*) from public.wa_portal_suggestions s where s.client_id = c.id and s.status = 'new')), 0)::int
  from public.wa_clients c
  where c.org_id in (select m.org_id from public.wa_org_members m where m.user_id = auth.uid())
    and public.wa_can_access_client(c.id)
  group by c.org_id;
$$;

revoke all on function public.wa_client_attention(uuid, int) from public, anon;
revoke all on function public.wa_org_signals() from public, anon;
grant execute on function public.wa_client_attention(uuid, int) to authenticated;
grant execute on function public.wa_org_signals() to authenticated;
grant execute on function public.wa_is_referral(text) to authenticated;

-- =====================================================================================================================
-- >>> 0028_attention_items.sql
-- =====================================================================================================================
-- =====================================================================================================================
-- WiSiAgent — 0028: "DA VEDERE" CON UN SOLO SIGNIFICATO, sulla home e nella Panoramica del cliente.
-- Idempotente. Solo funzioni nuove, in sola lettura; nessuna tabella, dato, policy o funzione esistente cambia.
-- Richiede 0025 (pagine aggiunte dall'aggiornamento automatico), 0026 (suggerimenti dal portale) e 0027 (wa_is_referral).
--
--  - wa_question_key(text): la stessa domanda scritta in modo diverso solo per maiuscole, accenti, punteggiatura o
--    spazi ha la stessa chiave. Stessa regola del pannello (Overview.jsx, groupQuestions).
--  - wa_attention(cliente facoltativo): una riga per ogni cosa da vedere, per cliente, con quante sono. Senza
--    cliente: tutti i clienti delle organizzazioni dell'utente che può vedere (home); con il cliente: solo quello
--    (Panoramica). Le voci, nell'ordine:
--      install             l'assistente non ha mai avuto una conversazione reale (mai le prove, 0023)
--      recrawl_error       l'ultimo aggiornamento automatico non è riuscito
--      recrawl_review      l'ultimo aggiornamento automatico è da verificare
--      draft_reports       report in bozza da approvare
--      new_suggestions     suggerimenti nuovi dal portale cliente
--      no_answer           domande senza contenuto trovato, ultimi 30 giorni
--      new_pages           pagine nuove aggiunte dall'aggiornamento automatico, non ancora segnate come viste
--      repeated_referrals  domande rimandate agli uffici che si ripetono (stessa domanda almeno 2 volte in 30 giorni):
--                          n = quante domande diverse si ripetono; una domanda rimandata una sola volta non conta
--    Solo per chi ha accesso al cliente (wa_can_access_client).
-- =====================================================================================================================

create or replace function public.wa_question_key(p text) returns text
language sql immutable set search_path = '' as $$
  select btrim(regexp_replace(
    translate(lower(coalesce(p, '')), 'àáâäãèéêëìíîïòóôöõùúûüçñ', 'aaaaaeeeeiiiiooooouuuucn'),
    '[^a-z0-9]+', ' ', 'g'));
$$;

create or replace function public.wa_attention(p_client uuid default null)
returns table (org_id uuid, client_id uuid, client_name text, kind text, n int, rank int)
language sql stable security definer set search_path = '' as $$
  with cl as (
    select c.id, c.org_id, c.name, c.last_recrawl_status, c.news_seen_at
    from public.wa_clients c
    where (p_client is null or c.id = p_client)
      and (p_client is not null or c.org_id in (select m.org_id from public.wa_org_members m where m.user_id = auth.uid()))
      and public.wa_can_access_client(c.id)
  ), q as (
    select m.conversation_id, v.client_id, coalesce(m.no_answer, false) as no_answer,
      (not coalesce(m.no_answer, false) and public.wa_is_referral(
        (select a.content from public.wa_messages a
          where a.conversation_id = m.conversation_id and a.role = 'assistant' and a.created_at >= m.created_at
          order by a.created_at limit 1))) as referral,
      public.wa_question_key(m.content) as k
    from cl
    join public.wa_conversations v on v.client_id = cl.id and not v.is_test
    join public.wa_messages m on m.conversation_id = v.id and m.role = 'user' and m.created_at > now() - interval '30 days'
  ), items as (
    select cl.org_id, cl.id, cl.name, 'install'::text as kind, 1 as n, 1 as rank from cl
      where not exists (select 1 from public.wa_conversations v where v.client_id = cl.id and not v.is_test)
    union all
    select cl.org_id, cl.id, cl.name, 'recrawl_error', 1, 2 from cl where cl.last_recrawl_status = 'error'
    union all
    select cl.org_id, cl.id, cl.name, 'recrawl_review', 1, 3 from cl where cl.last_recrawl_status = 'review'
    union all
    select cl.org_id, cl.id, cl.name, 'draft_reports', count(*)::int, 4
      from cl join public.wa_reports r on r.client_id = cl.id and r.status = 'draft' group by cl.org_id, cl.id, cl.name
    union all
    select cl.org_id, cl.id, cl.name, 'new_suggestions', count(*)::int, 5
      from cl join public.wa_portal_suggestions s on s.client_id = cl.id and s.status = 'new' group by cl.org_id, cl.id, cl.name
    union all
    select cl.org_id, cl.id, cl.name, 'no_answer', count(*)::int, 6
      from cl join q on q.client_id = cl.id and q.no_answer group by cl.org_id, cl.id, cl.name
    union all
    select cl.org_id, cl.id, cl.name, 'new_pages', count(*)::int, 7
      from cl join public.wa_pages p on p.client_id = cl.id and p.kind = 'page' and p.enabled and p.auto_added_at is not null
        and (cl.news_seen_at is null or p.auto_added_at > cl.news_seen_at)
      group by cl.org_id, cl.id, cl.name
    union all
    select x.org_id, x.id, x.name, 'repeated_referrals', count(*)::int, 8
      from (select cl.org_id, cl.id, cl.name, q.k from cl join q on q.client_id = cl.id and q.referral and q.k <> ''
            group by cl.org_id, cl.id, cl.name, q.k having count(*) >= 2) x
      group by x.org_id, x.id, x.name
  )
  select i.org_id, i.id, i.name, i.kind, i.n, i.rank from items i order by i.rank, i.name;
$$;

revoke all on function public.wa_attention(uuid) from public, anon;
grant execute on function public.wa_attention(uuid) to authenticated;
grant execute on function public.wa_question_key(text) to authenticated;

-- =====================================================================================================================
-- >>> 0029_portal_password_visible.sql
-- =====================================================================================================================
-- =====================================================================================================================
-- WiSiAgent — 0029: PASSWORD DEL PORTALE CLIENTE LEGGIBILE IN WISIAGENT.
-- Idempotente. Una sola colonna nuova; nessun dato, policy o funzione esistente cambia.
--
--  - wa_portals.password_plain: la password del portale in chiaro, così che in Impostazioni → Portale cliente sia
--    sempre visibile e copiabile. Scelta voluta: il portale è in sola lettura e l'accesso lo comunichiamo noi.
--    La tabella resta chiusa al browser (RLS attiva senza policy, 0026): la legge solo la Edge Function `portal`
--    (service role), e solo per i membri con accesso al cliente (wa_can_access_client).
--  - L'accesso continua a essere verificato con password_hash. Le password impostate prima di questa migrazione
--    non hanno la copia in chiaro: in WiSiAgent risultano "Da reimpostare" finché non se ne scrive una nuova.
-- =====================================================================================================================

alter table public.wa_portals add column if not exists password_plain text;

-- =====================================================================================================================
-- >>> 0030_client_report_manager.sql
-- =====================================================================================================================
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

-- =====================================================================================================================
-- >>> 0031_report_approval_schedule.sql
-- =====================================================================================================================
-- 0031 · Report: approvazione separata dall'invio, invio programmato, destinatari attuali
--
--  - wa_reports.recipients_custom: false (predefinito) = il report usa i destinatari ATTUALI del cliente
--    (wa_clients.report_recipients) al momento dell'invio; true = destinatari scelti per questo singolo report
--    (wa_reports.recipients). Prima i destinatari venivano copiati alla creazione del report e non si aggiornavano più:
--    un report creato quando il cliente non ne aveva restava senza destinatari.
--  - Stati (wa_reports.status): draft | approved | scheduled | sending | sent | error.
--    approved_at = quando è stato approvato; scheduled_at = quando deve partire (status scheduled).
--  - Job pg_cron wa_report_sends: ogni 5 minuti chiama send-report { mode: 'due' }, che invia i report programmati
--    arrivati all'ora. Viene creato copiando indirizzo e chiave dal job wa_reports già esistente (02_cron.sql), quindi
--    non servono segreti qui; se wa_reports non c'è, un avviso dice di eseguire supabase/setup/02_cron.sql.
--
-- Si può eseguire più volte.

alter table public.wa_reports add column if not exists recipients_custom boolean not null default false;
alter table public.wa_reports add column if not exists approved_at timestamptz;
alter table public.wa_reports add column if not exists scheduled_at timestamptz;
create index if not exists wa_reports_scheduled_idx on public.wa_reports(scheduled_at) where status = 'scheduled';

comment on column public.wa_reports.status is 'draft | approved | scheduled (scheduled_at) | sending | sent (sent_at) | error';
comment on column public.wa_reports.recipients_custom is 'true = destinatari scelti per questo report (recipients); false = quelli attuali del cliente';

-- i report già approvati prima di questa migrazione
update public.wa_reports set approved_at = coalesce(sent_at, created_at) where status in ('approved', 'sent') and approved_at is null;

do $$
declare cmd text;
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise notice 'pg_cron non attivo: l''invio programmato dei report non partirà da solo (vedi supabase/setup/02_cron.sql)';
    return;
  end if;
  select command into cmd from cron.job where jobname = 'wa_reports';
  if cmd is null then
    raise notice 'Job wa_reports non trovato: esegui supabase/setup/02_cron.sql, che crea anche wa_report_sends';
    return;
  end if;
  cmd := replace(cmd, '/functions/v1/generate-report', '/functions/v1/send-report');
  cmd := regexp_replace(cmd, '''mode''\s*,\s*''scheduled''', '''mode'', ''due''');
  if position('/functions/v1/send-report' in cmd) = 0 or position('''due''' in cmd) = 0 then
    raise notice 'Non riesco a ricavare il job wa_report_sends da wa_reports: crealo con supabase/setup/02_cron.sql';
    return;
  end if;
  perform cron.unschedule('wa_report_sends') where exists (select 1 from cron.job where jobname = 'wa_report_sends');
  perform cron.schedule('wa_report_sends', '*/5 * * * *', cmd);
  raise notice 'Job wa_report_sends creato: ogni 5 minuti invia i report programmati';
end $$;

-- =====================================================================================================================
-- >>> 0032_report_edited_at.sql
-- =====================================================================================================================
-- 0032 · Report modificato dopo l'approvazione
--
--  - wa_reports.edited_at: quando i testi sono stati salvati l'ultima volta. Un report approvato resta modificabile;
--    se edited_at è dopo approved_at (0031) il pannello mostra "Modificato dopo l'approvazione" e "Approva" lo conferma
--    di nuovo. Il PDF scaricato usa sempre i testi salvati per ultimi.
--
-- Si può eseguire più volte. Richiede la 0031 (approved_at); se manca, la aggiunge qui.

alter table public.wa_reports add column if not exists approved_at timestamptz;
alter table public.wa_reports add column if not exists edited_at timestamptz;
comment on column public.wa_reports.edited_at is 'Ultimo salvataggio dei testi; dopo approved_at = modificato dopo l''approvazione';

-- =====================================================================================================================
-- >>> 0033_crawl_sources.sql
-- =====================================================================================================================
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

-- =====================================================================================================================
-- >>> 0034_client_deletion.sql
-- =====================================================================================================================
-- 0034 · Eliminare un cliente (assistente) dall'organizzazione
--
--  - wa_client_deletion_summary(cliente): cosa verrà cancellato e quanti elementi sono (conversazioni, messaggi, lead,
--    pagine e contenuti indicizzati, documenti, report, portale, suggerimenti del portale, file caricati, canali).
--    Solo owner e admin dell'organizzazione del cliente.
--  - wa_delete_client(cliente, conferma): solo owner e admin, scrivendo il nome esatto del cliente. Cancella il cliente
--    e, a cascata, tutto ciò che lo riguarda (pagine, chunk, documenti, conversazioni, messaggi, lead, report, portale e
--    sue sessioni, suggerimenti, job di crawling, esclusioni, statistiche d'uso, FAQ, assegnazioni ai collaboratori).
--    Toglie anche ciò che non ha un vincolo verso il cliente: limiti di frequenza dei visitatori, tentativi di accesso
--    al portale, il cliente negli inviti in sospeso. I file nei bucket wa-documents e wa-avatars ("<client_id>/…") li
--    toglie la funzione "account" (azione delete_client), che chiama questa.
--  - Dopo l'eliminazione il link pubblico, il portale e il widget installato sul sito smettono di funzionare: lo slug
--    non esiste più.
--
-- Si può eseguire più volte.

create or replace function public.wa_can_delete_client(p_org uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select case when p_org is null then public.wa_is_admin() else public.wa_is_org_admin(p_org) end;
$$;
revoke all on function public.wa_can_delete_client(uuid) from public, anon;
grant execute on function public.wa_can_delete_client(uuid) to authenticated;

create or replace function public.wa_client_deletion_summary(p_client uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare c record; v jsonb;
begin
  select id, org_id, name, slug, channels, telegram_bot_token, whatsapp_phone_id into c from public.wa_clients where id = p_client;
  if c.id is null then raise exception 'Cliente non trovato' using errcode = '22023'; end if;
  if not public.wa_can_delete_client(c.org_id) then
    raise exception 'Solo i titolari e gli amministratori dell''organizzazione possono eliminare un cliente' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'name', c.name,
    'slug', c.slug,
    'conversations', (select count(*) from public.wa_conversations where client_id = p_client),
    'messages', (select count(*) from public.wa_messages m join public.wa_conversations v on v.id = m.conversation_id where v.client_id = p_client),
    'leads', (select count(*) from public.wa_leads where client_id = p_client),
    'pages', (select count(*) from public.wa_pages where client_id = p_client and kind = 'page'),
    'documents', (select count(*) from public.wa_pages where client_id = p_client and kind = 'document'),
    'manual', (select count(*) from public.wa_pages where client_id = p_client and kind not in ('page', 'document')),
    'chunks', (select count(*) from public.wa_chunks where client_id = p_client),
    'reports', (select count(*) from public.wa_reports where client_id = p_client),
    'portal', (select case when p.client_id is null then null else jsonb_build_object('enabled', p.enabled, 'slug', p.slug, 'has_login', p.username is not null and p.password_hash is not null) end
                 from (select 1) x left join public.wa_portals p on p.client_id = p_client),
    'portal_sessions', (select count(*) from public.wa_portal_sessions where client_id = p_client and expires_at > now()),
    'portal_suggestions', (select count(*) from public.wa_portal_suggestions where client_id = p_client),
    'files', (select count(*) from storage.objects o where o.bucket_id in ('wa-documents', 'wa-avatars') and o.name like p_client::text || '/%'),
    'collaborators', (select count(*) from public.wa_client_assignments where client_id = p_client),
    'telegram', coalesce(c.telegram_bot_token, '') <> '',
    'whatsapp', coalesce(c.whatsapp_phone_id, '') <> '',
    'channels', to_jsonb(coalesce(c.channels, '{}'::text[]))
  ) into v;
  return v;
end $$;
revoke all on function public.wa_client_deletion_summary(uuid) from public, anon;
grant execute on function public.wa_client_deletion_summary(uuid) to authenticated;

create or replace function public.wa_delete_client(p_client uuid, p_confirm text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v_org uuid; v_name text; v_slug text;
begin
  select org_id, name, slug into v_org, v_name, v_slug from public.wa_clients where id = p_client for update;
  if v_name is null then raise exception 'Cliente non trovato' using errcode = '22023'; end if;
  if not public.wa_can_delete_client(v_org) then
    raise exception 'Solo i titolari e gli amministratori dell''organizzazione possono eliminare un cliente' using errcode = '42501';
  end if;
  if lower(trim(coalesce(p_confirm, ''))) <> lower(trim(v_name)) then
    raise exception 'Per confermare scrivi esattamente il nome del cliente' using errcode = '22023';
  end if;
  -- righe che portano l'id del cliente solo nel testo o in un array (nessun vincolo verso wa_clients)
  delete from public.wa_rate_limits where key like p_client::text || ':%';
  delete from public.wa_portal_login_attempts where key = 'portal:' || p_client::text or key like 'ip:' || p_client::text || ':%';
  update public.wa_invites set client_ids = array_remove(client_ids, p_client) where p_client = any (client_ids);
  -- poi il cliente: tutto il resto se ne va a cascata (portale compreso, quindi il link del portale non apre più nulla)
  delete from public.wa_clients where id = p_client;
  return jsonb_build_object('id', p_client, 'name', v_name, 'slug', v_slug, 'org_id', v_org);
end $$;
revoke all on function public.wa_delete_client(uuid, text) from public, anon;
grant execute on function public.wa_delete_client(uuid, text) to authenticated;

-- verifica: ogni tabella che punta a wa_clients deve cancellare a cascata (altrimenti resterebbero dati orfani o
-- l'eliminazione fallirebbe). Elenca quelle che non lo fanno, se ce ne sono.
do $$
declare r record;
begin
  for r in
    select con.conrelid::regclass as tbl, con.conname
      from pg_constraint con
     where con.contype = 'f' and con.confrelid = 'public.wa_clients'::regclass and con.confdeltype not in ('c', 'n')
  loop
    raise warning 'Il vincolo % su % non cancella a cascata: l''eliminazione di un cliente con righe in questa tabella fallirà', r.conname, r.tbl;
  end loop;
end $$;

-- =====================================================================================================================
-- >>> 0035_waitlist.sql
-- =====================================================================================================================
-- =====================================================================================================================
-- WiSiAgent — 0035: LISTA D'ATTESA. Idempotente, non cancella dati.
--
--  1. wa_waitlist: le richieste lasciate dalla landing mentre l'iscrizione libera è spenta (wa_settings.public_signup).
--     Una riga per email: una nuova richiesta con la stessa email aggiorna quella esistente (requests + 1).
--     Leggibile e modificabile solo dagli amministratori della piattaforma (wa_admins, wa_is_admin()).
--  2. wa_waitlist_join(...): l'unico modo per scriverci da fuori (anon). Protezioni:
--       - campo trappola (p_trap) e tempo minimo di compilazione (p_elapsed_ms): i bot ricevono "ok" ma non salvano nulla;
--       - massimo 5 richieste all'ora per indirizzo IP e 300 all'ora in tutto (wa_check_rate_limit);
--       - risposta identica per email nuove e già presenti (non rivela chi è in lista).
--  3. wa_waitlist_invite(p_id): per l'amministratore, crea il link d'invito (valido 30 giorni; il token è salvato solo
--     come hash). La funzione send-invite (mode 'waitlist') manda l'email.
--  4. wa_waitlist_invite_email(p_token): la pagina di registrazione legge l'email dell'invito (anche a iscrizione chiusa).
--  5. Un'email invitata e confermata può creare la sua organizzazione anche a iscrizione chiusa (wa_can_create_org,
--     wa_create_org); alla creazione la richiesta risulta "Registrato".
-- =====================================================================================================================

create table if not exists public.wa_waitlist (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  kind text not null default 'business' check (kind in ('business', 'agency')),
  business_name text,
  plan text check (plan in ('free', 'business', 'agency-starter', 'agency-pro', 'agency-scale')),
  source text,
  requests int not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  invited_at timestamptz,
  invite_expires_at timestamptz,
  invite_token_hash text,
  invite_target_existed boolean,
  invite_sent_at timestamptz,
  invite_channel text,
  invite_error text,
  joined_at timestamptz
);
create unique index if not exists wa_waitlist_email_key on public.wa_waitlist (lower(email));
create index if not exists wa_waitlist_created_idx on public.wa_waitlist (created_at desc);
create index if not exists wa_waitlist_token_idx on public.wa_waitlist (invite_token_hash) where invite_token_hash is not null;

alter table public.wa_waitlist enable row level security;
drop policy if exists wa_waitlist_admin on public.wa_waitlist;
create policy wa_waitlist_admin on public.wa_waitlist for all to authenticated
  using (public.wa_is_admin()) with check (public.wa_is_admin());
revoke all on public.wa_waitlist from anon;

-- ------------------------------------------------------------------------------ 2. iscrizione alla lista (pubblica)
create or replace function public.wa_waitlist_join(
  p_email text, p_kind text, p_business_name text default null, p_plan text default null,
  p_source text default null, p_trap text default null, p_elapsed_ms int default null
) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_email text := lower(trim(coalesce(p_email, '')));
  v_kind text := case when p_kind = 'agency' then 'agency' else 'business' end;
  v_name text := nullif(left(trim(coalesce(p_business_name, '')), 80), '');
  v_plan text := case when p_plan in ('free', 'business', 'agency-starter', 'agency-pro', 'agency-scale') then p_plan end;
  v_headers json;
  v_ip text;
begin
  -- bots: trap field filled, or form sent faster than a person can type an email
  if coalesce(trim(p_trap), '') <> '' or coalesce(p_elapsed_ms, 0) < 1500 then return true; end if;
  if length(v_email) > 254 or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'Controlla l''email: sembra incompleta' using errcode = '22023';
  end if;

  begin v_headers := nullif(current_setting('request.headers', true), '')::json; exception when others then v_headers := null; end;
  v_ip := coalesce(v_headers ->> 'cf-connecting-ip', split_part(coalesce(v_headers ->> 'x-forwarded-for', ''), ',', 1), 'unknown');
  if not public.wa_check_rate_limit('waitlist:ip:' || md5(trim(v_ip)), 5)
     or not public.wa_check_rate_limit('waitlist:all', 300) then
    raise exception 'Troppe richieste in poco tempo. Riprova tra un''ora.' using errcode = 'P0001';
  end if;

  insert into public.wa_waitlist (email, kind, business_name, plan, source)
  values (v_email, v_kind, v_name, v_plan, nullif(left(coalesce(p_source, ''), 40), ''))
  on conflict (lower(email)) do update
    set kind = excluded.kind,
        business_name = coalesce(excluded.business_name, public.wa_waitlist.business_name),
        plan = coalesce(excluded.plan, public.wa_waitlist.plan),
        requests = public.wa_waitlist.requests + 1,
        updated_at = now();
  return true;
end $$;
revoke execute on function public.wa_waitlist_join(text, text, text, text, text, text, int) from public;
grant execute on function public.wa_waitlist_join(text, text, text, text, text, text, int) to anon, authenticated;

-- ------------------------------------------------------------------------------ 3. invito (amministratore)
create or replace function public.wa_waitlist_invite(p_id uuid, p_days int default 30) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_token text := public.wa_new_token();
  v_row public.wa_waitlist;
  v_existed boolean;
  v_exp timestamptz := now() + make_interval(days => greatest(1, least(coalesce(p_days, 30), 60)));
begin
  if not public.wa_is_admin() then raise exception 'Solo per gli amministratori di WiSiAgent' using errcode = '42501'; end if;
  select * into v_row from public.wa_waitlist where id = p_id;
  if not found then raise exception 'Richiesta non trovata' using errcode = 'P0002'; end if;
  v_existed := exists (select 1 from auth.users u where lower(u.email) = lower(v_row.email) and u.email_confirmed_at is not null);
  update public.wa_waitlist
     set invited_at = now(), invite_expires_at = v_exp, invite_token_hash = public.wa_hash_token(v_token),
         invite_target_existed = v_existed, invite_sent_at = null, invite_channel = null, invite_error = null, updated_at = now()
   where id = p_id;
  return jsonb_build_object('id', p_id, 'email', v_row.email, 'token', v_token, 'expires_at', v_exp, 'target_existed', v_existed);
end $$;
revoke execute on function public.wa_waitlist_invite(uuid, int) from public, anon;
grant execute on function public.wa_waitlist_invite(uuid, int) to authenticated;

-- ------------------------------------------------------------------------------ 4. email dell'invito (registrazione)
create or replace function public.wa_waitlist_invite_email(p_token text) returns text
language sql stable security definer set search_path = '' as $$
  select w.email from public.wa_waitlist w
   where p_token is not null and length(p_token) between 16 and 200
     and w.invite_token_hash = public.wa_hash_token(p_token)
     and w.invite_expires_at > now()
   limit 1;
$$;
revoke execute on function public.wa_waitlist_invite_email(text) from public;
grant execute on function public.wa_waitlist_invite_email(text) to anon, authenticated;

-- an email invited from the waiting list (invite still valid, or already used to create an organization)
create or replace function public.wa_waitlist_invited(p_email text) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_email is not null and exists (
    select 1 from public.wa_waitlist w
     where lower(w.email) = lower(p_email) and w.invited_at is not null
       and (w.invite_expires_at > now() or w.joined_at is not null));
$$;
revoke execute on function public.wa_waitlist_invited(text) from public, anon;
grant execute on function public.wa_waitlist_invited(text) to authenticated, service_role;

-- ------------------------------------------------------------------------------ 5. creazione dell'organizzazione
create or replace function public.wa_can_create_org() returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null
     and public.wa_my_verified_email() is not null
     and (exists (select 1 from public.wa_admins where user_id = auth.uid())
          or coalesce((select value from public.wa_settings where key = 'public_signup'), 'false'::jsonb) = 'true'::jsonb
          or public.wa_waitlist_invited(public.wa_my_verified_email()));
$$;

create or replace function public.wa_create_org(p_name text) returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_org uuid;
  v_name text := nullif(trim(coalesce(p_name, '')), '');
  v_email text := public.wa_my_verified_email();
begin
  if auth.uid() is null then raise exception 'Accedi prima' using errcode = '42501'; end if;
  if v_email is null then raise exception 'Conferma prima il tuo indirizzo email' using errcode = '42501'; end if;
  if not exists (select 1 from public.wa_admins where user_id = auth.uid())
     and coalesce((select value from public.wa_settings where key = 'public_signup'), 'false'::jsonb) <> 'true'::jsonb
     and not public.wa_waitlist_invited(v_email) then
    raise exception 'L''iscrizione è solo su invito' using errcode = '42501';
  end if;
  if v_name is null then raise exception 'Nome organizzazione mancante' using errcode = '22023'; end if;
  if length(v_name) > 80 then raise exception 'Nome troppo lungo (massimo 80 caratteri)' using errcode = '22023'; end if;
  insert into public.wa_organizations (slug, name, plan, created_by)
  values (left(regexp_replace(lower(v_name), '[^a-z0-9]+', '-', 'g'), 40) || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 6), v_name, 'free', auth.uid())
  returning id into v_org;
  insert into public.wa_org_members (org_id, user_id, role, email) values (v_org, auth.uid(), 'owner', v_email);
  update public.wa_waitlist set joined_at = coalesce(joined_at, now()), updated_at = now() where lower(email) = v_email;
  return v_org;
end $$;

-- =====================================================================================================================
-- >>> 0036_actions.sql
-- =====================================================================================================================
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

-- =====================================================================================================================
-- >>> 0037_guide_links.sql
-- =====================================================================================================================
-- =====================================================================================================================
-- WiSiAgent — 0037: LINK ALLE GUIDE DELLE INTEGRAZIONI ("Manda la guida al cliente").
-- Idempotente e compatibile: una sola tabella nuova. Nessuna tabella o colonna esistente cambia.
--
--  - wa_guide_links: un link pubblico (/guida/<token>) con la sola guida di un'integrazione di un assistente, per quando
--    un'agenzia configura l'assistente ma il calendario, il bot o il sito sono del cliente. Chi apre il link non entra
--    nell'account e non vede niente dell'assistente oltre alla guida e ai dati da copiare (codice del sito, indirizzi).
--    Alla fine della guida il cliente può mandare indietro quello che serve (ID del calendario, token del bot…) o dire
--    che ha finito: finisce in `handoff` e lo vede solo chi ha accesso al cliente, che decide se usarlo.
--    La pagina pubblica legge e scrive solo attraverso la Edge Function `guide` (service role).
--    Membri con accesso al cliente: lettura e scrittura (creano e disattivano i link dall'app).
-- =====================================================================================================================

create table if not exists public.wa_guide_links (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.wa_clients(id) on delete cascade,
  kind text not null check (kind ~ '^[a-z][a-z0-9-]{1,40}$'),
  token text not null unique check (length(token) >= 20),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  opened_at timestamptz,
  handoff jsonb,
  handoff_at timestamptz
);
create index if not exists wa_guide_links_client_idx on public.wa_guide_links(client_id, kind);
alter table public.wa_guide_links enable row level security;
drop policy if exists wa_client_access on public.wa_guide_links;
create policy wa_client_access on public.wa_guide_links for all
  using (public.wa_can_access_client(client_id)) with check (public.wa_can_access_client(client_id));

-- =====================================================================================================================
-- >>> 0038_webhooks.sql
-- =====================================================================================================================
-- =====================================================================================================================
-- WiSiAgent — 0038: WEBHOOK e API PERSONALIZZATA (Integrazioni), sul sistema di Azioni della 0036.
-- Idempotente e compatibile: UNA tabella nuova (wa_webhook_deliveries) e due job pianificati. Nessuna tabella o colonna
-- esistente viene cancellata o rinominata; gli assistenti esistenti non cambiano.
--
--  - La configurazione sta nelle righe di wa_actions già esistenti come tipo: kind 'webhook' (config.endpoints: indirizzi
--    ed eventi) e kind 'api' (config.items: le azioni del titolare). Le credenziali (chiave di firma dei webhook, token
--    delle API) stanno in wa_action_secrets, cifrate, senza accesso dal browser (0036).
--  - wa_webhook_deliveries: lo storico degli invii dei webhook. Una riga per evento e indirizzo: in attesa, consegnato,
--    nuovo tentativo programmato, non consegnato, simulato (chat di Prova). Membri con accesso al cliente: sola lettura
--    (scrive solo il server). Le righe più vecchie di 30 giorni vengono cancellate ogni notte.
--  - wa_webhook_retries: ogni minuto la funzione `actions` (mode webhook_retry) riprova gli invii non riusciti
--    (dopo 1, 5, 30 minuti, 2 e 6 ore). Il job si ricava da wa_reports, che contiene già indirizzo e chiave del progetto
--    (supabase/setup/02_cron.sql); se manca, eseguire quel file.
--  - Le registrazioni delle chiamate alle API (solo lettura e modifiche) vanno in wa_action_runs, con kind 'api'.
-- =====================================================================================================================

create table if not exists public.wa_webhook_deliveries (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.wa_clients(id) on delete cascade,
  action_id uuid references public.wa_actions(id) on delete cascade,
  endpoint_id text not null,
  url text,                                 -- indirizzo senza query string, per lo storico
  event text not null,                      -- contact.created, booking.created, …
  event_id text not null,                   -- uguale nei nuovi invii dello stesso evento (header webhook-id)
  payload jsonb not null,
  status text not null default 'pending'
    check (status in ('pending', 'sending', 'retrying', 'delivered', 'failed', 'simulated')),
  attempts int not null default 0,
  next_attempt_at timestamptz,
  last_code int,
  last_error text,
  last_ms int,
  is_test boolean not null default false,
  resent_from uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  delivered_at timestamptz
);
create index if not exists wa_webhook_deliveries_client on public.wa_webhook_deliveries (client_id, created_at desc);
create index if not exists wa_webhook_deliveries_due on public.wa_webhook_deliveries (next_attempt_at) where status = 'retrying';
alter table public.wa_webhook_deliveries enable row level security;
drop policy if exists wa_client_read on public.wa_webhook_deliveries;
create policy wa_client_read on public.wa_webhook_deliveries for select using (public.wa_can_access_client(client_id));

-- registro delle API: le letture contano per i limiti per minuto (indice per assistente e tipo)
create index if not exists wa_action_runs_kind on public.wa_action_runs (client_id, kind, created_at desc);

-- job: nuovi tentativi ogni minuto (ricavato da wa_reports) e pulizia notturna
do $$
declare cmd text;
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise notice 'pg_cron non attivo: i nuovi tentativi dei webhook non partiranno da soli (vedi supabase/setup/02_cron.sql)';
    return;
  end if;
  perform cron.unschedule('wa_webhook_cleanup') where exists (select 1 from cron.job where jobname = 'wa_webhook_cleanup');
  perform cron.schedule('wa_webhook_cleanup', '55 3 * * *', $c$ delete from public.wa_webhook_deliveries where created_at < now() - interval '30 days'; $c$);

  select command into cmd from cron.job where jobname = 'wa_reports';
  if cmd is null then
    raise notice 'Job wa_reports non trovato: esegui supabase/setup/02_cron.sql, che crea anche wa_webhook_retries';
    return;
  end if;
  cmd := replace(cmd, '/functions/v1/generate-report', '/functions/v1/actions');
  cmd := regexp_replace(cmd, '''mode''\s*,\s*''scheduled''', '''mode'', ''webhook_retry''');
  if position('/functions/v1/actions' in cmd) = 0 or position('''webhook_retry''' in cmd) = 0 then
    raise notice 'Non riesco a ricavare il job wa_webhook_retries da wa_reports: crealo con supabase/setup/02_cron.sql';
    return;
  end if;
  perform cron.unschedule('wa_webhook_retries') where exists (select 1 from cron.job where jobname = 'wa_webhook_retries');
  perform cron.schedule('wa_webhook_retries', '* * * * *', cmd);
  raise notice 'Job wa_webhook_retries creato: ogni minuto riprova i webhook non consegnati';
end $$;

-- =====================================================================================================================
-- >>> 0039_brand_kit.sql
-- =====================================================================================================================
-- =====================================================================================================================
-- WiSiAgent — 0036: KIT DEL MARCHIO (loghi e colori trovati sul sito, per chat, report e portale).
-- Idempotente, aggiunge solo una colonna; nessun dato esistente cambia.
--
--  - wa_clients.brand_kit: { v, at, url, colors: [{hex, source}], logos: [{id, url, source, kind, score}],
--                            portal: {logo_url, color, look} }
--    Tutti i loghi e i colori trovati sul sito alla creazione (o con "Riprendi stile dal sito") e quelli caricati a mano
--    in chat, report o portale: si ritrovano tra le scelte di tutti e tre senza rileggere il sito. I loghi sono copie PNG
--    nel bucket wa-avatars. portal = l'aspetto che il portale usa finché segue quello dell'assistente.
--  - Nuove chiavi (dentro jsonb già esistenti, nessuna colonna nuova):
--      wa_clients.report_brand.follow     true = il report segue colore e logo dell'assistente
--      wa_clients.report_brand.logos[].look, wa_clients.widget.header_avatar.look   come è composto il logo
--      wa_portals.settings.follow / .look  come sopra, per il portale
--    Assenti = come prima: report e portali già esistenti non cambiano da soli.
-- =====================================================================================================================

alter table public.wa_clients add column if not exists brand_kit jsonb not null default '{}'::jsonb;
comment on column public.wa_clients.brand_kit is 'Kit del marchio: loghi e colori trovati sul sito o caricati a mano, condivisi da chat, report e portale (0036)';

-- =====================================================================================================================
-- >>> 0040_remove_api_examples.sql
-- =====================================================================================================================
-- =====================================================================================================================
-- WiSiAgent — 0040: toglie le azioni di esempio dell'API personalizzata ("Provala con un esempio pronto", non c'è più).
-- Idempotente. Da ogni riga di wa_actions di tipo 'api' esce solo la voce creata dal pulsante: segnata demo = true E con
-- l'indirizzo dei file di prova dell'app (/demo-api/orders/). Le azioni create dagli utenti restano identiche e nello
-- stesso ordine; l'interruttore generale resta acceso solo se rimane almeno un'azione accesa.
-- =====================================================================================================================

with kept as (
  select a.id, coalesce(jsonb_agg(i.item order by i.n) filter (where not i.example), '[]'::jsonb) as items, bool_or(i.example) as had_example
  from public.wa_actions a
  cross join lateral (
    select e.item, e.n,
      coalesce(e.item ->> 'demo', '') = 'true' and coalesce(e.item ->> 'url', '') ~ '^https://[^/]+/demo-api/orders/' as example
    from jsonb_array_elements(case when jsonb_typeof(a.config -> 'items') = 'array' then a.config -> 'items' else '[]'::jsonb end) with ordinality as e(item, n)
  ) i
  where a.kind = 'api'
  group by a.id
)
update public.wa_actions a
set config = jsonb_set(a.config, '{items}', k.items),
    enabled = a.enabled and exists (select 1 from jsonb_array_elements(k.items) x where coalesce(x ->> 'enabled', 'true') <> 'false'),
    updated_at = now()
from kept k
where a.id = k.id and k.had_example;

-- =====================================================================================================================
-- >>> 0041_user_language.sql
-- =====================================================================================================================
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

-- =====================================================================================================================
-- >>> verifica finale
-- =====================================================================================================================
do $$
declare missing text;
begin
  select string_agg(t, ', ') into missing
  from unnest(array['wa_clients','wa_pages','wa_chunks','wa_crawl_jobs','wa_crawl_job_state','wa_conversations','wa_messages',
                    'wa_leads','wa_reports','wa_rate_limits','wa_admins','wa_organizations','wa_org_members',
                    'wa_client_assignments','wa_invites','wa_settings']) t
  where to_regclass('public.' || t) is null;
  if missing is not null then raise exception 'WiSiAgent: tabelle mancanti: %', missing; end if;
  if (select count(*) from storage.buckets where id in ('wa-documents', 'wa-avatars')) < 2 then
    raise exception 'WiSiAgent: bucket di storage mancanti';
  end if;
  raise notice 'WiSiAgent: schema completo (fino a 0041_user_language.sql).';
end $$;

notify pgrst, 'reload schema';
