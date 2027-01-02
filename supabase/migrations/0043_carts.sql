-- Acquisti in chat: il carrello del visitatore, tenuto dal server.
-- Uno per visitatore del widget (cart_key, un codice casuale salvato nel suo browser: resta se ricarica la pagina o
-- torna più tardi) o per conversazione (Telegram, WhatsApp). Solo varianti, quantità e l'ultimo prezzo letto dal
-- negozio: prezzi e disponibilità si rileggono sempre prima della cassa. Pagamenti, carte e indirizzi restano al
-- negozio (cassa di Shopify): qui non passano mai.
-- Nuova tabella: niente cambia nelle tabelle esistenti.

create table if not exists public.wa_carts (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.wa_clients(id) on delete cascade,
  action_id uuid references public.wa_actions(id) on delete cascade,
  kind text not null default 'shopify',
  cart_key text unique,                        -- dal browser del visitatore (widget, pagina chat); null su Telegram/WhatsApp
  conversation_id uuid references public.wa_conversations(id) on delete set null,
  items jsonb not null default '[]'::jsonb,    -- [{ variant_id, product_id, qty, title, variant, price, currency, image, url }]
  checked_out_at timestamptz,                  -- l'ultima volta che è stato mandato alla cassa
  is_test boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists wa_carts_conversation on public.wa_carts (conversation_id);
create index if not exists wa_carts_client on public.wa_carts (client_id, updated_at desc);

-- solo le funzioni del server (service role) leggono e scrivono i carrelli; il titolare vede i carrelli mandati alla
-- cassa nel registro (wa_action_runs)
alter table public.wa_carts enable row level security;

comment on table public.wa_carts is 'Acquisti in chat: il carrello del visitatore (varianti e quantità). Il pagamento avviene sulla cassa del negozio.';
