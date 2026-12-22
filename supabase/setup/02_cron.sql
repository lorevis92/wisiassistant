-- =====================================================================================================================
-- WiSiAgent — JOB PIANIFICATI CON SEGRETI (pg_cron + pg_net). Da eseguire DOPO 01_schema.sql, nel SQL Editor.
--
-- Prima di eseguire sostituisci i 4 segnaposto (senza lasciare < >):
--   <PROJECT_REF>       identificativo del NUOVO progetto (Project Settings → General → Project ID)
--   <SERVICE_ROLE_KEY>  chiave service_role del NUOVO progetto (Project Settings → API Keys → Legacy API keys)
--   <CRAWLER_URL>       URL pubblico del crawler su Railway, senza slash finale (es. https://wisiassistant-crawler.up.railway.app)
--   <CRAWLER_SECRET>    lo stesso valore della variabile CRAWLER_SECRET del crawler su Railway
-- Idempotente: rieseguendolo i job vengono ricreati con i valori nuovi.
--   wa_reports  ogni giorno 06:00 UTC → edge function generate-report (report periodici)
--   wa_report_sends ogni 5 minuti → edge function send-report (report con invio programmato)
--   wa_webhook_retries ogni minuto → edge function actions (nuovi tentativi dei webhook non consegnati)
--   wa_recrawl  ogni giorno 02:30 UTC → crawler POST /recrawl/scheduled (il crawler decide chi è in scadenza; parte solo
--               nella finestra notturna e controlla anche da solo ogni 10 minuti)
-- (wa_ratelimit_cleanup, senza segreti, è già in 01_schema.sql)
-- =====================================================================================================================

select cron.unschedule('wa_reports') where exists (select 1 from cron.job where jobname = 'wa_reports');
select cron.schedule(
  'wa_reports',
  '0 6 * * *',
  $$
  select net.http_post(
    url := 'https://<PROJECT_REF>.supabase.co/functions/v1/generate-report',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer <SERVICE_ROLE_KEY>'),
    body := jsonb_build_object('mode', 'scheduled')
  );
  $$
);

-- invio programmato dei report (migrazione 0031): ogni 5 minuti invia quelli arrivati all'ora scelta
select cron.unschedule('wa_report_sends') where exists (select 1 from cron.job where jobname = 'wa_report_sends');
select cron.schedule(
  'wa_report_sends',
  '*/5 * * * *',
  $$
  select net.http_post(
    url := 'https://<PROJECT_REF>.supabase.co/functions/v1/send-report',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer <SERVICE_ROLE_KEY>'),
    body := jsonb_build_object('mode', 'due')
  );
  $$
);

-- webhook (migrazione 0038): ogni minuto riprova gli invii non consegnati
select cron.unschedule('wa_webhook_retries') where exists (select 1 from cron.job where jobname = 'wa_webhook_retries');
select cron.schedule(
  'wa_webhook_retries',
  '* * * * *',
  $$
  select net.http_post(
    url := 'https://<PROJECT_REF>.supabase.co/functions/v1/actions',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer <SERVICE_ROLE_KEY>'),
    body := jsonb_build_object('mode', 'webhook_retry')
  );
  $$
);

select cron.unschedule('wa_recrawl') where exists (select 1 from cron.job where jobname = 'wa_recrawl');

select cron.schedule(
  'wa_recrawl',
  '30 2 * * *',
  $$
  select net.http_post(
    url := '<CRAWLER_URL>/recrawl/scheduled',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer <CRAWLER_SECRET>'),
    body := '{}'::jsonb,
    timeout_milliseconds := 30000
  );
  $$
);

-- controllo: devono comparire wa_ratelimit_cleanup, wa_recrawl, wa_report_sends, wa_reports, wa_webhook_retries
select jobname, schedule, active from cron.job where jobname like 'wa\_%' order by jobname;
