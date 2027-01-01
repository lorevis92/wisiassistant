-- =====================================================================================================================
-- WiSiAgent — 0040: toglie le azioni di esempio dell'API personalizzata ("Provala con un esempio pronto", non c'è più).
-- Idempotente. Da ogni riga di wa_actions di tipo 'api' esce solo la voce creata dal pulsante: segnata demo = true E con
-- l'indirizzo dei file di prova dell'app (/demo-api/orders/). Le azioni create dagli utenti restano identiche e nello
-- stesso ordine; l'interruttore generale resta acceso solo se rimane almeno un'azione accesa.
-- =====================================================================================================================

with kept as (
  select a.id, coalesce(jsonb_agg(i.item order by i.n) filter (where not i.example), '[]'::jsonb) as items, bool_or(i.example) as had_example
  from public.wa_actions a
  cross join lateral (
    select e.item, e.n,
      coalesce(e.item ->> 'demo', '') = 'true' and coalesce(e.item ->> 'url', '') ~ '^https://[^/]+/demo-api/orders/' as example
    from jsonb_array_elements(case when jsonb_typeof(a.config -> 'items') = 'array' then a.config -> 'items' else '[]'::jsonb end) with ordinality as e(item, n)
  ) i
  where a.kind = 'api'
  group by a.id
)
update public.wa_actions a
set config = jsonb_set(a.config, '{items}', k.items),
    enabled = a.enabled and exists (select 1 from jsonb_array_elements(k.items) x where coalesce(x ->> 'enabled', 'true') <> 'false'),
    updated_at = now()
from kept k
where a.id = k.id and k.had_example;
