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

notify pgrst, 'reload schema';
