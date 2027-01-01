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

notify pgrst, 'reload schema';
