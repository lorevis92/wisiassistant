-- =====================================================================================================================
-- WiSiAgent — 0027: COSE DA VEDERE nella Panoramica del cliente e nella home "Le tue organizzazioni".
-- Idempotente. Solo funzioni nuove, in sola lettura; nessuna tabella, dato, policy o funzione esistente cambia.
--
--  - wa_is_referral(text): la risposta rimanda agli uffici? Stessa regola delle domande frequenti (_shared/faq.ts,
--    REFERRAL): parole come contattare, rivolgersi, ufficio, sportello, telefono, chiamare, recarsi; i titoli dei link
--    ("Orari degli uffici") non contano.
--  - wa_client_attention(client, giorni): per la Panoramica, sulle conversazioni reali (mai le prove, 0023), nel
--    periodo e nel periodo precedente della stessa durata: conversazioni, domande, domande senza contenuto trovato
--    (no_answer), domande rimandate agli uffici (la prima risposta dell'assistente dopo la domanda rimanda agli uffici
--    e la domanda non è senza risposta), data della prima conversazione, e le ultime 50 domande di ciascun elenco con
--    la conversazione. Solo per chi ha accesso al cliente (wa_can_access_client), altrimenti null.
--  - wa_org_signals(): per la home, una riga per organizzazione dell'utente, contando solo i clienti che può vedere:
--    clienti (assistenti), aggiornamenti automatici da verificare o non riusciti, report in bozza, suggerimenti nuovi
--    dal portale cliente (0026).
-- =====================================================================================================================

create or replace function public.wa_is_referral(p text) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(
    regexp_replace(p, '\[([^\]]{1,160})\]\((https?://[^\s)]+)\)', ' ', 'g')
      ~* '\m(contatt\w*|rivolg\w*|uffic\w*|sportell\w*|telefon\w*|chiam\w*|recarsi|recati)\M',
    false);
$$;

create or replace function public.wa_client_attention(p_client uuid, p_days int default 30) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  n int := greatest(1, least(coalesce(p_days, 30), 365));
  t0 timestamptz := now() - make_interval(days => n);
  t1 timestamptz := now() - make_interval(days => 2 * n);
  res jsonb;
begin
  if not public.wa_can_access_client(p_client) then return null; end if;

  with q as (
    select m.id, m.conversation_id, m.content, m.created_at, m.no_answer,
      (select a.content from public.wa_messages a
        where a.conversation_id = m.conversation_id and a.role = 'assistant' and a.created_at >= m.created_at
        order by a.created_at limit 1) as answer
    from public.wa_messages m
    join public.wa_conversations v on v.id = m.conversation_id
    where v.client_id = p_client and not v.is_test and m.role = 'user' and m.created_at > t1
  ), f as (
    select q.id, q.conversation_id, left(regexp_replace(q.content, '\s+', ' ', 'g'), 300) as text, q.created_at,
      q.created_at > t0 as cur, q.no_answer,
      (not q.no_answer and public.wa_is_referral(q.answer)) as referral
    from q
  )
  select jsonb_build_object(
    'days', n,
    'questions', count(*) filter (where cur),
    'questions_prev', count(*) filter (where not cur),
    'no_answer', count(*) filter (where cur and no_answer),
    'no_answer_prev', count(*) filter (where not cur and no_answer),
    'referrals', count(*) filter (where cur and referral),
    'referrals_prev', count(*) filter (where not cur and referral),
    'recent_no_answer', coalesce((select jsonb_agg(jsonb_build_object('conversation_id', x.conversation_id, 'created_at', x.created_at, 'text', x.text) order by x.created_at desc)
        from (select * from f where f.cur and f.no_answer order by f.created_at desc limit 50) x), '[]'::jsonb),
    'recent_referrals', coalesce((select jsonb_agg(jsonb_build_object('conversation_id', x.conversation_id, 'created_at', x.created_at, 'text', x.text) order by x.created_at desc)
        from (select * from f where f.cur and f.referral order by f.created_at desc limit 50) x), '[]'::jsonb)
  ) into res from f;

  return res || jsonb_build_object(
    'conversations', (select count(*) from public.wa_conversations v where v.client_id = p_client and not v.is_test and v.created_at > t0),
    'conversations_prev', (select count(*) from public.wa_conversations v where v.client_id = p_client and not v.is_test and v.created_at > t1 and v.created_at <= t0),
    'first_conversation_at', (select min(v.created_at) from public.wa_conversations v where v.client_id = p_client and not v.is_test)
  );
end;
$$;

create or replace function public.wa_org_signals()
returns table (org_id uuid, clients int, recrawl_review int, recrawl_error int, draft_reports int, new_suggestions int)
language sql stable security definer set search_path = '' as $$
  select c.org_id,
    count(*)::int,
    count(*) filter (where c.last_recrawl_status = 'review')::int,
    count(*) filter (where c.last_recrawl_status = 'error')::int,
    coalesce(sum((select count(*) from public.wa_reports r where r.client_id = c.id and r.status = 'draft')), 0)::int,
    coalesce(sum((select count(*) from public.wa_portal_suggestions s where s.client_id = c.id and s.status = 'new')), 0)::int
  from public.wa_clients c
  where c.org_id in (select m.org_id from public.wa_org_members m where m.user_id = auth.uid())
    and public.wa_can_access_client(c.id)
  group by c.org_id;
$$;

revoke all on function public.wa_client_attention(uuid, int) from public, anon;
revoke all on function public.wa_org_signals() from public, anon;
grant execute on function public.wa_client_attention(uuid, int) to authenticated;
grant execute on function public.wa_org_signals() to authenticated;
grant execute on function public.wa_is_referral(text) to authenticated;

notify pgrst, 'reload schema';
