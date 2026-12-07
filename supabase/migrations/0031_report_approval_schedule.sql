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
