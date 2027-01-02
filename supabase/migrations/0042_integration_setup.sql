-- =====================================================================================================================
-- WiSiAgent — 0042: A CHE PUNTO È IL COLLEGAMENTO GUIDATO DI OGNI INTEGRAZIONE.
-- Idempotente. Non cambia i dati esistenti: aggiunge una colonna vuota.
--
-- Le pagine delle integrazioni sono un percorso guidato, un passo alla volta. Qui la app ricorda dove si è arrivati, così
-- chi esce a metà riparte da lì (anche da un altro computer) e l'elenco delle integrazioni mostra «Da completare: passo 3
-- di 5». Una voce per integrazione:
--   { "shopify": { "step": "caps", "n": 6, "total": 7, "done": false, "at": "2027-01-02T10:00:00Z" } }
-- done = true quando l'ultimo passo (la prova vera) è riuscito. Se un'integrazione funziona lo decidono sempre i suoi dati
-- (token, wa_actions…), non questa colonna: i collegamenti fatti prima continuano a funzionare come sono.
-- La scrive il titolare con le stesse regole (RLS) delle altre colonne di wa_clients.
-- =====================================================================================================================

alter table public.wa_clients add column if not exists integration_setup jsonb not null default '{}'::jsonb;
comment on column public.wa_clients.integration_setup is 'Percorso guidato delle integrazioni: per ognuna il passo attuale (step, n, total), done quando la prova finale è riuscita';
