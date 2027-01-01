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
