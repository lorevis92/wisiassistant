-- Stato degli ordini (Shopify): la verifica di chi chiede, prima di mostrare un ordine.
-- Il cliente scrive email e numero d'ordine in un riquadro della chat (mai all'AI); se corrispondono a un ordine gli
-- mandiamo un codice a quell'email. Qui non c'è niente in chiaro: l'email e il codice solo come impronta (hash), il
-- numero d'ordine per niente. Resta l'id interno di Shopify dell'ordine, per rileggerlo dopo la verifica.
-- Nuova tabella: niente cambia nelle tabelle esistenti.

create table if not exists public.wa_order_checks (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.wa_clients(id) on delete cascade,
  action_id uuid references public.wa_actions(id) on delete cascade,
  conversation_id uuid references public.wa_conversations(id) on delete cascade,
  email_hash text not null,                    -- impronta dell'email (per i limiti di invio), mai l'email
  order_ref text,                              -- id interno Shopify (gid) se email e numero corrispondono; null altrimenti
  code_hash text not null,                     -- impronta del codice inviato
  attempts int not null default 0,
  expires_at timestamptz not null,
  verified_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists wa_order_checks_conv on public.wa_order_checks (conversation_id, created_at desc);
create index if not exists wa_order_checks_email on public.wa_order_checks (client_id, email_hash, created_at desc);

-- solo le funzioni del server (service role)
alter table public.wa_order_checks enable row level security;

comment on table public.wa_order_checks is 'Stato degli ordini: verifiche con codice via email. Email e codice solo come hash.';
