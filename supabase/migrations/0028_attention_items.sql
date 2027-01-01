-- =====================================================================================================================
-- WiSiAgent — 0028: "DA VEDERE" CON UN SOLO SIGNIFICATO, sulla home e nella Panoramica del cliente.
-- Idempotente. Solo funzioni nuove, in sola lettura; nessuna tabella, dato, policy o funzione esistente cambia.
-- Richiede 0025 (pagine aggiunte dall'aggiornamento automatico), 0026 (suggerimenti dal portale) e 0027 (wa_is_referral).
--
--  - wa_question_key(text): la stessa domanda scritta in modo diverso solo per maiuscole, accenti, punteggiatura o
--    spazi ha la stessa chiave. Stessa regola del pannello (Overview.jsx, groupQuestions).
--  - wa_attention(cliente facoltativo): una riga per ogni cosa da vedere, per cliente, con quante sono. Senza
--    cliente: tutti i clienti delle organizzazioni dell'utente che può vedere (home); con il cliente: solo quello
--    (Panoramica). Le voci, nell'ordine:
--      install             l'assistente non ha mai avuto una conversazione reale (mai le prove, 0023)
--      recrawl_error       l'ultimo aggiornamento automatico non è riuscito
--      recrawl_review      l'ultimo aggiornamento automatico è da verificare
--      draft_reports       report in bozza da approvare
--      new_suggestions     suggerimenti nuovi dal portale cliente
--      no_answer           domande senza contenuto trovato, ultimi 30 giorni
--      new_pages           pagine nuove aggiunte dall'aggiornamento automatico, non ancora segnate come viste
--      repeated_referrals  domande rimandate agli uffici che si ripetono (stessa domanda almeno 2 volte in 30 giorni):
--                          n = quante domande diverse si ripetono; una domanda rimandata una sola volta non conta
--    Solo per chi ha accesso al cliente (wa_can_access_client).
-- =====================================================================================================================

create or replace function public.wa_question_key(p text) returns text
language sql immutable set search_path = '' as $$
  select btrim(regexp_replace(
    translate(lower(coalesce(p, '')), 'àáâäãèéêëìíîïòóôöõùúûüçñ', 'aaaaaeeeeiiiiooooouuuucn'),
    '[^a-z0-9]+', ' ', 'g'));
$$;

create or replace function public.wa_attention(p_client uuid default null)
returns table (org_id uuid, client_id uuid, client_name text, kind text, n int, rank int)
language sql stable security definer set search_path = '' as $$
  with cl as (
    select c.id, c.org_id, c.name, c.last_recrawl_status, c.news_seen_at
    from public.wa_clients c
    where (p_client is null or c.id = p_client)
      and (p_client is not null or c.org_id in (select m.org_id from public.wa_org_members m where m.user_id = auth.uid()))
      and public.wa_can_access_client(c.id)
  ), q as (
    select m.conversation_id, v.client_id, coalesce(m.no_answer, false) as no_answer,
      (not coalesce(m.no_answer, false) and public.wa_is_referral(
        (select a.content from public.wa_messages a
          where a.conversation_id = m.conversation_id and a.role = 'assistant' and a.created_at >= m.created_at
          order by a.created_at limit 1))) as referral,
      public.wa_question_key(m.content) as k
    from cl
    join public.wa_conversations v on v.client_id = cl.id and not v.is_test
    join public.wa_messages m on m.conversation_id = v.id and m.role = 'user' and m.created_at > now() - interval '30 days'
  ), items as (
    select cl.org_id, cl.id, cl.name, 'install'::text as kind, 1 as n, 1 as rank from cl
      where not exists (select 1 from public.wa_conversations v where v.client_id = cl.id and not v.is_test)
    union all
    select cl.org_id, cl.id, cl.name, 'recrawl_error', 1, 2 from cl where cl.last_recrawl_status = 'error'
    union all
    select cl.org_id, cl.id, cl.name, 'recrawl_review', 1, 3 from cl where cl.last_recrawl_status = 'review'
    union all
    select cl.org_id, cl.id, cl.name, 'draft_reports', count(*)::int, 4
      from cl join public.wa_reports r on r.client_id = cl.id and r.status = 'draft' group by cl.org_id, cl.id, cl.name
    union all
    select cl.org_id, cl.id, cl.name, 'new_suggestions', count(*)::int, 5
      from cl join public.wa_portal_suggestions s on s.client_id = cl.id and s.status = 'new' group by cl.org_id, cl.id, cl.name
    union all
    select cl.org_id, cl.id, cl.name, 'no_answer', count(*)::int, 6
      from cl join q on q.client_id = cl.id and q.no_answer group by cl.org_id, cl.id, cl.name
    union all
    select cl.org_id, cl.id, cl.name, 'new_pages', count(*)::int, 7
      from cl join public.wa_pages p on p.client_id = cl.id and p.kind = 'page' and p.enabled and p.auto_added_at is not null
        and (cl.news_seen_at is null or p.auto_added_at > cl.news_seen_at)
      group by cl.org_id, cl.id, cl.name
    union all
    select x.org_id, x.id, x.name, 'repeated_referrals', count(*)::int, 8
      from (select cl.org_id, cl.id, cl.name, q.k from cl join q on q.client_id = cl.id and q.referral and q.k <> ''
            group by cl.org_id, cl.id, cl.name, q.k having count(*) >= 2) x
      group by x.org_id, x.id, x.name
  )
  select i.org_id, i.id, i.name, i.kind, i.n, i.rank from items i order by i.rank, i.name;
$$;

revoke all on function public.wa_attention(uuid) from public, anon;
grant execute on function public.wa_attention(uuid) to authenticated;
grant execute on function public.wa_question_key(text) to authenticated;

notify pgrst, 'reload schema';
