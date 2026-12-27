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

notify pgrst, 'reload schema';
