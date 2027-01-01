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
