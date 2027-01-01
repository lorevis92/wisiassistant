-- =====================================================================================================================
-- WiSiAgent — 0020: ASPETTO DEI REPORT (PDF ed email).
-- Idempotente, aggiunge solo una colonna; i report (wa_reports) e la loro logica non cambiano.
--
--  - wa_clients.report_brand: { logo_url, color } del cliente per il PDF e per l'email dei report.
--    Vuoto = marchio WiSiAgent. Il logo deve essere PNG o JPG (formati che un PDF può incorporare).
-- =====================================================================================================================

alter table public.wa_clients add column if not exists report_brand jsonb not null default '{}'::jsonb;
comment on column public.wa_clients.report_brand is 'Aspetto dei report PDF/email: {"logo_url": "https://…png|jpg", "color": "#rrggbb"}; vuoto = WiSiAgent';

notify pgrst, 'reload schema';
