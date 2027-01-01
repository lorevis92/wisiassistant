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

notify pgrst, 'reload schema';
