-- =====================================================================================================================
-- WiSiAgent — 0016: CREAZIONE CLIENTE DALL'APP. Idempotente, non tocca dati. Stessi permessi di prima.
--
-- L'app crea un cliente con insert … returning (supabase.from('wa_clients').insert(…).select()). La policy di lettura
-- usava solo wa_can_access_client(id), che cerca il cliente nella tabella: dentro lo stesso comando la riga appena
-- inserita non è ancora visibile, quindi il "returning" veniva rifiutato ("new row violates row-level security policy").
-- La policy ora accetta anche owner/admin dell'organizzazione della riga (wa_is_org_admin(org_id)): è esattamente chi
-- già vedeva il cliente tramite wa_can_access_client, quindi nessuno ottiene accessi nuovi.
-- =====================================================================================================================

drop policy if exists wa_clients_select on public.wa_clients;
create policy wa_clients_select on public.wa_clients for select to authenticated
  using (public.wa_is_org_admin(org_id) or public.wa_can_access_client(id));

notify pgrst, 'reload schema';
