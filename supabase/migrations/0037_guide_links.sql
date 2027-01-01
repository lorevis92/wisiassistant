-- =====================================================================================================================
-- WiSiAgent — 0037: LINK ALLE GUIDE DELLE INTEGRAZIONI ("Manda la guida al cliente").
-- Idempotente e compatibile: una sola tabella nuova. Nessuna tabella o colonna esistente cambia.
--
--  - wa_guide_links: un link pubblico (/guida/<token>) con la sola guida di un'integrazione di un assistente, per quando
--    un'agenzia configura l'assistente ma il calendario, il bot o il sito sono del cliente. Chi apre il link non entra
--    nell'account e non vede niente dell'assistente oltre alla guida e ai dati da copiare (codice del sito, indirizzi).
--    Alla fine della guida il cliente può mandare indietro quello che serve (ID del calendario, token del bot…) o dire
--    che ha finito: finisce in `handoff` e lo vede solo chi ha accesso al cliente, che decide se usarlo.
--    La pagina pubblica legge e scrive solo attraverso la Edge Function `guide` (service role).
--    Membri con accesso al cliente: lettura e scrittura (creano e disattivano i link dall'app).
-- =====================================================================================================================

create table if not exists public.wa_guide_links (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.wa_clients(id) on delete cascade,
  kind text not null check (kind ~ '^[a-z][a-z0-9-]{1,40}$'),
  token text not null unique check (length(token) >= 20),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  opened_at timestamptz,
  handoff jsonb,
  handoff_at timestamptz
);
create index if not exists wa_guide_links_client_idx on public.wa_guide_links(client_id, kind);
alter table public.wa_guide_links enable row level security;
drop policy if exists wa_client_access on public.wa_guide_links;
create policy wa_client_access on public.wa_guide_links for all
  using (public.wa_can_access_client(client_id)) with check (public.wa_can_access_client(client_id));

notify pgrst, 'reload schema';
