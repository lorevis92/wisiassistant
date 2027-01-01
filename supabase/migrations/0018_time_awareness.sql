-- =====================================================================================================================
-- WiSiAgent — 0018: L'ASSISTENTE CONOSCE IL TEMPO.
-- Richiede 0009. Idempotente, aggiunge solo colonne (nessun dato esistente modificato) e ricrea la funzione di ricerca.
--
--  - wa_clients.timezone: fuso orario del cliente (default Europe/Rome), per la data e l'ora di oggi nel prompt
--  - wa_pages: date della pagina salvate dal crawler
--      published_at / published_source  data di pubblicazione dichiarata dal sito (jsonld | meta | html | url)
--      modified_at  / modified_source   data di ultima modifica dichiarata (jsonld | meta | html | sitemap | header)
--      estimated_date / estimated_date_text  solo se il sito non dichiara nulla: la data più significativa citata nel
--                                        testo ("data stimata"), con il testo come compare nella pagina
--  - wa_hybrid_search(): restituisce anche le date della pagina e accetta p_recency (0 = nessun effetto): per le
--    domande sensibili al tempo dà un leggero vantaggio ai contenuti recenti, senza escludere quelli vecchi
-- =====================================================================================================================

alter table public.wa_clients add column if not exists timezone text not null default 'Europe/Rome';
comment on column public.wa_clients.timezone is 'Fuso orario IANA del cliente (es. Europe/Rome): data e ora di oggi passate all''assistente';

alter table public.wa_pages add column if not exists published_at timestamptz;
alter table public.wa_pages add column if not exists published_source text;
alter table public.wa_pages add column if not exists modified_at timestamptz;
alter table public.wa_pages add column if not exists modified_source text;
alter table public.wa_pages add column if not exists estimated_date date;
alter table public.wa_pages add column if not exists estimated_date_text text;
comment on column public.wa_pages.published_at is 'Data di pubblicazione dichiarata dal sito (metadati, JSON-LD, indirizzo)';
comment on column public.wa_pages.modified_at is 'Data di ultima modifica dichiarata dal sito (metadati, JSON-LD, sitemap, Last-Modified)';
comment on column public.wa_pages.estimated_date is 'Data stimata dal testo, solo quando il sito non dichiara date';

-- the return type changes (page dates): the old signature is dropped and recreated; callers passing 4 arguments keep working
drop function if exists public.wa_hybrid_search(uuid, vector, text, int);
drop function if exists public.wa_hybrid_search(uuid, vector, text, int, float);
create or replace function public.wa_hybrid_search(
  p_client_id uuid,
  p_embedding vector(1536),
  p_query text,
  p_match_count int default 12,
  p_recency float default 0
) returns table (
  id uuid, page_id uuid, idx int, content text, url text, anchor text, heading_path text, title text, kind text,
  similarity float, keyword_rank float, score float,
  published_at timestamptz, modified_at timestamptz, published_source text, modified_source text,
  estimated_date date, estimated_date_text text
) language sql stable set search_path = public, extensions as $$
  with q as (select public.wa_keyword_query(p_query) as tsq),
  vec as (
    select c.id, row_number() over (order by c.embedding <=> p_embedding) as r, 1 - (c.embedding <=> p_embedding) as sim
    from public.wa_chunks c join public.wa_pages p on p.id = c.page_id
    where c.client_id = p_client_id and p.enabled = true and c.embedding is not null
    order by c.embedding <=> p_embedding
    limit 40
  ),
  kw as (
    select c.id, row_number() over (order by ts_rank_cd(c.fts, q.tsq) desc) as r, ts_rank_cd(c.fts, q.tsq) as kr
    from public.wa_chunks c join public.wa_pages p on p.id = c.page_id, q
    where c.client_id = p_client_id and p.enabled = true and q.tsq is not null and c.fts @@ q.tsq
    order by ts_rank_cd(c.fts, q.tsq) desc
    limit 40
  ),
  fused as (
    select coalesce(vec.id, kw.id) as id,
           coalesce(1.0 / (60 + vec.r), 0) + coalesce(1.0 / (60 + kw.r), 0) as score,
           vec.sim, kw.kr
    from vec full outer join kw on kw.id = vec.id
  )
  -- recency: up to +p_recency on the fused score for a page dated today, fading over ~6 months; undated pages and
  -- p_recency = 0 → score unchanged. Future dates (upcoming events) count as fresh.
  select c.id, c.page_id, c.idx, c.content, c.url, c.anchor, c.heading_path, c.title, p.kind,
         coalesce(f.sim, 1 - (c.embedding <=> p_embedding)) as similarity, coalesce(f.kr, 0) as keyword_rank,
         f.score * (1 + case
           when p_recency > 0 and coalesce(p.modified_at, p.published_at, p.estimated_date::timestamptz) is not null
           then p_recency * exp(-greatest(extract(epoch from (now() - coalesce(p.modified_at, p.published_at, p.estimated_date::timestamptz))) / 86400.0, 0) / 180.0)
           else 0 end) as score,
         p.published_at, p.modified_at, p.published_source, p.modified_source, p.estimated_date, p.estimated_date_text
  from fused f join public.wa_chunks c on c.id = f.id join public.wa_pages p on p.id = c.page_id
  order by 12 desc
  limit p_match_count;
$$;
revoke execute on function public.wa_hybrid_search(uuid, vector, text, int, float) from public, anon, authenticated;
grant execute on function public.wa_hybrid_search(uuid, vector, text, int, float) to service_role;

notify pgrst, 'reload schema';
