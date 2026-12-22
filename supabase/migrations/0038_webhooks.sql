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

notify pgrst, 'reload schema';
