-- 0032 · Report modificato dopo l'approvazione
--
--  - wa_reports.edited_at: quando i testi sono stati salvati l'ultima volta. Un report approvato resta modificabile;
--    se edited_at è dopo approved_at (0031) il pannello mostra "Modificato dopo l'approvazione" e "Approva" lo conferma
--    di nuovo. Il PDF scaricato usa sempre i testi salvati per ultimi.
--
-- Si può eseguire più volte. Richiede la 0031 (approved_at); se manca, la aggiunge qui.

alter table public.wa_reports add column if not exists approved_at timestamptz;
alter table public.wa_reports add column if not exists edited_at timestamptz;
comment on column public.wa_reports.edited_at is 'Ultimo salvataggio dei testi; dopo approved_at = modificato dopo l''approvazione';
