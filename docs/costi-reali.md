# Costi reali di WiSiAgent

Analisi in sola lettura del 8 dicembre 2026: nessun dato e nessuna riga di codice dell'app sono stati modificati.
Le stime vengono dal codice (come è composta una richiesta, quanto è grande un frammento, cosa viene registrato) e dai
listini dei modelli. I numeri reali del database (sezione 6) arrivano dalle query in fondo, eseguite nell'SQL Editor di
Supabase; finché non ci sono, le tabelle "dati reali" sono vuote.

## 1. Cosa registra oggi l'app (e cosa no)

| Operazione | Dove finisce il consumo | Registrato? |
|---|---|---|
| Risposte dell'assistente | `wa_messages.tokens_in / tokens_out / model` (solo messaggi `assistant`) | Sì, per ogni risposta (anche le prove, con `is_test`) |
| Riformulazione della domanda (solo domande di seguito, modello piccolo del provider) | nessuna parte | **No** (stimata) |
| Embedding della domanda (ricerca) | nessuna parte | **No** (trascurabile, ~25 token) |
| Embedding per indicizzare (crawl, ricrawl, documenti) | `wa_chunks.token_count` (= caratteri / 4) | Solo lo stock attuale, non la storia dei ricalcoli |
| Messaggi vocali (trascrizione `whisper-1`) | `wa_messages.input_type = 'voice'`, `audio_seconds` | Sì, la durata |
| Raggruppamento domande frequenti (Home e report) | `wa_usage_log` (`kind = 'faq'`) | Sì: è l'unica cosa nel "registro dei costi" |
| Report (temi + testi, con il modello del cliente) | nessuna parte | **No** (stimato) |

Quindi il registro dei costi (`wa_usage_log`) da solo non basta: il costo vero sta quasi tutto in `wa_messages`. Le query
della sezione 8 mettono insieme le due fonti e applicano i prezzi.

## 2. Prezzi usati (USD per milione di token)

| Modello | Input | Output | Fonte |
|---|---|---|---|
| Claude Haiku 5.5 | 0,10 | 0,50 | listino Anthropic (prompt fino a 100K token) |
| Claude Sonnet 5.5 | 2,00 | 10,00 | listino Anthropic |
| Claude Opus 5.5 | 4,00 | 20,00 | listino Anthropic |
| GPT-5 mini / GPT-5 / GPT-5 nano | 0,25 / 2,00 · 1,25 / 10,00 · 0,05 / 0,40 | | listino pubblico OpenAI, **da verificare** |
| Gemini 2.5 Flash / Pro | 0,30 / 2,50 · 1,25 / 10,00 | | listino pubblico Google, **da verificare** |
| Mistral Small / Large | 0,10 / 0,30 · 2,00 / 6,00 | | **da verificare** |
| Grok 4 Fast · Llama 3.3 70B (Groq) | 0,20 / 0,50 · 0,59 / 0,79 | | **da verificare** |
| Embedding `text-embedding-3-small` | 0,02 | – | OpenAI, **da verificare** |
| Trascrizione `whisper-1` | 0,006 USD al minuto | | OpenAI, **da verificare** |

Nessuna chiamata usa il prompt caching: tutto l'input è pagato a prezzo pieno (vedi sezione 7).

## 3. Composizione di una richiesta tipica (dal codice)

Il prompt di ogni risposta (`supabase/functions/_shared/answer.ts`, `policy.ts`) è fatto così:

| Parte | Regola nel codice | Caratteri tipici | Token stimati |
|---|---|---|---|
| Regole fisse (risposta, uso del tempo, contatti, formato) | `ANSWER_RULES` 1.344 + `timeRules` 1.600 + `RULES_NO_HANDOFF` 1.690 + righe brevi ~250 | ~4.900 | ~1.480 |
| Istruzioni del cliente | testo libero in Impostazioni | 1.500 (ipotesi) | ~450 |
| Brani recuperati dal sito | 10 frammenti cercati; pagina principale fino a 5.000 car., seconda 2.500, totale 12.000 (+3.000 di margine) | ~10.000 (max 15.000) | ~3.000 (max ~4.500) |
| Cronologia | ultimi 10 messaggi, ognuno tagliato a 1.500 car. | ~2.400 in media (0 al primo messaggio) | ~700 |
| Domanda | | ~80 | ~25 |
| **Totale input** | | **~18.900** | **~5.650** |
| Output (risposta) | `max_tokens` 1.000; risposte brevi con elenco e link | ~850 | ~250 |
| Ragionamento (solo Opus 5.5) | il "thinking" non si spegne: effort `low` | – | ~150 in più (ipotesi) |

Ipotesi: **3,3 caratteri per token** per testo italiano. La query 3 misura il rapporto vero (`prompt_chars / tokens_in`)
e la composizione reale su un campione di risposte, per modello.

## 4. Costo stimato per 1.000 risposte

Caso tipico: 5.650 token in entrata, 250 in uscita (Opus 400 con il ragionamento). Minimo: primo messaggio con pochi
brani (3.500 in, 150 out). Massimo: conversazione lunga e contesto pieno (9.000 in, 600 out).

| Modello | Costo per risposta (tipico) | **Per 1.000 risposte (tipico)** | Minimo | Massimo |
|---|---|---|---|---|
| Claude Haiku 5.5 | 0,00069 $ | **0,69 $** | 0,43 $ | 1,20 $ |
| Claude Sonnet 5.5 | 0,0138 $ | **13,80 $** | 8,50 $ | 24,00 $ |
| Claude Opus 5.5 | 0,0306 $ | **30,60 $** | 19,00 $ | 54,00 $ |

Da aggiungere, in ogni caso, per 1.000 risposte:

| Voce | Ipotesi | Costo |
|---|---|---|
| Riformulazione (circa 40% delle risposte, modello piccolo: Haiku 5.5 per i clienti Claude) | ~700 token in, 30 out | ~0,03 $ |
| Embedding delle domande | ~25 token ciascuna | ~0,0005 $ |

L'input pesa circa l'80% del costo di una risposta. Dell'input, il 34% sono le regole fisse e le istruzioni del cliente, il 53% i brani del sito e il 13% la cronologia e la domanda.

## 5. Costi per tipo di operazione e costo mensile per cliente (stime)

| Operazione | Ipotesi | Costo |
|---|---|---|
| Indicizzare 1.000 pagine (embedding) | ~4 frammenti per pagina, ~1.250 token per pagina | ~0,025 $ |
| Ricrawl automatico | ricalcola solo le pagine cambiate (impronta del contenuto) | frazione del precedente |
| Messaggi vocali | 1.000 messaggi da 15 s = 250 minuti | ~1,50 $ |
| Raggruppamento FAQ | Haiku 5.5 fisso + embedding delle domande nuove | centesimi al mese |
| Report mensile (300 conversazioni) | temi ~11K token in + testi ~6K in / 1,5K out, col modello del cliente | Haiku ~0,003 $ · Sonnet ~0,06 $ · Opus ~0,13 $ |

**Costo mensile per cliente** (ipotesi: 500 conversazioni al mese, 3 risposte ciascuna = 1.500 risposte, un report, 300
pagine ricrawlate di cui 10% cambiate, nessun vocale):

| Modello del cliente | Risposte | Il resto | **Totale al mese** |
|---|---|---|---|
| Claude Haiku 5.5 | ~1,05 $ | < 0,05 $ | **~1,10 $** |
| Claude Sonnet 5.5 | ~20,70 $ | ~0,10 $ | **~21 $** |
| Claude Opus 5.5 | ~45,90 $ | ~0,15 $ | **~46 $** |

Con Haiku 5.5 il costo dei modelli è quasi irrilevante rispetto ai costi fissi (Supabase, Railway, Vercel); con Sonnet e
Opus cresce in proporzione alle risposte.

## 6. Spazio nel database (stime) e crescita

Ogni frammento porta un embedding da 1.536 numeri (6 KB) più l'indice di ricerca per significato (HNSW) e quello per
parole (GIN).

| Elemento | Composizione | Spazio stimato |
|---|---|---|
| 1 frammento (`wa_chunks`) | testo ~1,2 KB + embedding 6,1 KB + campi ~0,3 KB + indice HNSW ~6–7 KB + indice testo ~1 KB | **~15–16 KB** |
| 1 pagina (`wa_pages`) | riga con URL, titolo, stato, date | ~1 KB |
| **1.000 pagine indicizzate** | 3–6 frammenti per pagina | **~45–95 MB** (~65 MB con 4 frammenti) |
| 1 conversazione | riga ~0,5 KB + 3 domande (~0,3 KB) + 3 risposte con il dettaglio "Perché ha risposto così" (`retrieval`, ~4–5 KB compressi) + indici | ~16–20 KB |
| Vettori delle domande (solo se si usa il raggruppamento FAQ) | 1 embedding per domanda + indice | ~12 KB per domanda |
| **1.000 conversazioni** | | **~20 MB**, **~55 MB** con il raggruppamento FAQ |
| File e immagini (bucket) | loghi, avatar, copertine (~0,1–0,5 MB per cliente) + documenti caricati | dipende dai documenti |

Su Supabase il piano gratuito ha 500 MB di database, il Pro 8 GB inclusi: con queste stime 8 GB bastano per circa
80.000–100.000 pagine indicizzate più qualche decina di migliaia di conversazioni. La query 4 misura lo spazio vero per
tabella e per cliente.

## 7. Modelli in dismissione

| Dove | Modello | Stato | Cosa fare |
|---|---|---|---|
| Riformulazione delle domande dei clienti con un modello OpenAI (`fastModelFor` in `supabase/functions/_shared/common.ts`) | `openai/gpt-5-nano` | **spegnimento previsto l'11 dicembre 2026** | passarla a `openai/gpt-5-mini` (stesso provider, stessa chiave). Dopo lo spegnimento la riformulazione fallisce e l'app ripiega sulla domanda originale: le risposte di seguito ("e il sabato?") trovano brani peggiori |
| Clienti con `model = 'openai/gpt-5-nano'` impostato a mano | | da controllare con la query 5 (dalla dashboard non si può scegliere) | passarli ad `anthropic/claude-haiku-5-5` (predefinito dell'app) o `openai/gpt-5-mini` |
| Altri modelli dell'elenco (Gemini 2.5, Mistral `-latest`, Grok 4 Fast, Llama 3.3 su Groq) | | nessuna data nota nel codice: **da verificare** sulle pagine di dismissione dei provider | – |

Aggiornamento 8 dicembre 2026: `fastModelFor` ora usa `openai/gpt-5-mini`. Il cambio vale dopo aver ripubblicato le
funzioni che rispondono ai visitatori (`chat`, `telegram-webhook`, `whatsapp-webhook`), prima dell'11 dicembre.

Tre interventi possibili sui costi (non applicati):
- **Prompt caching** sulle parti fisse (regole + istruzioni, ~1.900 token): oggi la data e l'ora sono scritte prima delle
  regole e cambiano a ogni richiesta, quindi niente si potrebbe mettere in cache. Spostandole dopo, su Sonnet e Opus si
  risparmierebbe circa il 30% dell'input. Su Haiku il guadagno è di pochi centesimi.
- **Registrare tutto in `wa_usage_log`** (riformulazioni, report, embedding dei crawl, vocali), così questa analisi si
  rifà con una query sola.
- **Contesto**: i brani sono più della metà del costo; un tetto più basso per Sonnet e Opus va provato sulla qualità
  prima di toccarlo.

## 8. Dati reali (da completare)

Esegui le query qui sotto nell'SQL Editor di Supabase, una alla volta (sono tutte solo `select`), e incolla i risultati
in chat: completo queste tabelle con i numeri veri.

| Tabella | Stato |
|---|---|
| Costo per risposta, per conversazione e totale, per cliente (30 giorni e complessivo) | in attesa della query 1 |
| Costo per tipo di operazione | in attesa della query 2 |
| Composizione reale di una richiesta, per modello | in attesa della query 3 |
| Spazio per tabella e per cliente | in attesa della query 4 |
| Modelli impostati sui clienti | in attesa della query 5 |

### Query 1 — costo delle risposte per cliente e in totale

```sql
with price(model, p_in, p_out) as (values
  ('anthropic/claude-haiku-5-5', 0.10, 0.50), ('anthropic/claude-sonnet-5-5', 2.00, 10.00), ('anthropic/claude-opus-5-5', 4.00, 20.00),
  ('openai/gpt-5-mini', 0.25, 2.00), ('openai/gpt-5', 1.25, 10.00), ('openai/gpt-5-nano', 0.05, 0.40),
  ('google/gemini-2.5-flash', 0.30, 2.50), ('google/gemini-2.5-pro', 1.25, 10.00),
  ('mistral/mistral-small-latest', 0.10, 0.30), ('mistral/mistral-large-latest', 2.00, 6.00),
  ('xai/grok-4-fast', 0.20, 0.50), ('groq/llama-3.3-70b-versatile', 0.59, 0.79)),
ans as (
  select v.client_id, v.id as conv, m.created_at, m.model, coalesce(m.tokens_in, 0) as t_in, coalesce(m.tokens_out, 0) as t_out,
         (coalesce(m.tokens_in, 0) * p.p_in + coalesce(m.tokens_out, 0) * p.p_out) / 1e6 as usd
  from public.wa_messages m
  join public.wa_conversations v on v.id = m.conversation_id
  left join price p on p.model = m.model
  where m.role = 'assistant' and not v.is_test and m.tokens_in is not null),
per as (
  select '30 giorni' as periodo, * from ans where created_at > now() - interval '30 days'
  union all select 'complessivo', * from ans)
select periodo, coalesce(c.name, 'TOTALE') as cliente,
  count(*) as risposte, count(distinct conv) as conversazioni,
  round(avg(usd)::numeric, 6) as costo_medio_risposta,
  round((percentile_cont(0.5) within group (order by usd))::numeric, 6) as costo_mediano_risposta,
  round((sum(usd) / nullif(count(distinct conv), 0))::numeric, 5) as costo_per_conversazione,
  round(sum(usd)::numeric, 4) as costo_totale_usd,
  round((sum(usd) / greatest(1, extract(epoch from (now() - min(per.created_at))) / 2592000))::numeric, 4) as costo_mensile_medio,
  round(avg(t_in)) as token_in_medi, round(avg(t_out)) as token_out_medi,
  count(*) filter (where usd is null) as risposte_senza_prezzo
from per left join public.wa_clients c on c.id = per.client_id
group by grouping sets ((periodo, c.name), (periodo))
order by periodo, (c.name is null), cliente;
```

### Query 2 — costo per tipo di operazione

```sql
with price(model, p_in, p_out) as (values
  ('anthropic/claude-haiku-5-5', 0.10, 0.50), ('anthropic/claude-sonnet-5-5', 2.00, 10.00), ('anthropic/claude-opus-5-5', 4.00, 20.00),
  ('openai/gpt-5-mini', 0.25, 2.00), ('openai/gpt-5', 1.25, 10.00), ('openai/gpt-5-nano', 0.05, 0.40)),
ans as (
  select m.created_at, (coalesce(m.tokens_in, 0) * p.p_in + coalesce(m.tokens_out, 0) * p.p_out) / 1e6 as usd,
         (m.retrieval ->> 'rewritten')::boolean as riformulata
  from public.wa_messages m join public.wa_conversations v on v.id = m.conversation_id
  left join price p on p.model = m.model
  where m.role = 'assistant' and not v.is_test),
tok_per_page as (
  select coalesce(sum(token_count)::numeric / nullif(count(distinct page_id), 0), 0) as t from public.wa_chunks),
jobs as (select created_at, coalesce(new_count, 0) + coalesce(updated_count, 0) as pagine from public.wa_crawl_jobs where status in ('done', 'review'))
select 'Risposte' as operazione, 'complessivo' as periodo, count(*) as quantita, round(sum(usd)::numeric, 4) as costo_usd from ans
union all select 'Risposte', '30 giorni', count(*), round(sum(usd)::numeric, 4) from ans where created_at > now() - interval '30 days'
union all select 'Riformulazioni (stima: 700 in / 30 out su Haiku 5.5)', 'complessivo', count(*) filter (where riformulata),
  round((count(*) filter (where riformulata) * (700 * 0.10 + 30 * 0.50) / 1e6)::numeric, 4) from ans
union all select 'Raggruppamento FAQ (' || coalesce(u.model, '?') || ')', 'complessivo', count(*),
  round(sum(u.tokens_in * coalesce(p.p_in, 0.10) + u.tokens_out * coalesce(p.p_out, 0.50) + u.embedding_tokens * 0.02)::numeric / 1e6, 4)
  from public.wa_usage_log u left join price p on p.model = u.model where u.kind = 'faq' group by u.model
union all select 'Raggruppamento FAQ', '30 giorni', count(*),
  round(sum(u.tokens_in * coalesce(p.p_in, 0.10) + u.tokens_out * coalesce(p.p_out, 0.50) + u.embedding_tokens * 0.02)::numeric / 1e6, 4)
  from public.wa_usage_log u left join price p on p.model = u.model where u.kind = 'faq' and u.created_at > now() - interval '30 days'
union all select 'Embedding contenuti indicizzati oggi (stock)', 'complessivo', (select count(*) from public.wa_chunks),
  round(((select coalesce(sum(token_count), 0) from public.wa_chunks) * 0.02 / 1e6)::numeric, 4)
union all select 'Embedding crawl e ricrawl (stima: pagine nuove + aggiornate)', 'complessivo', (select sum(pagine) from jobs),
  round(((select sum(pagine) from jobs) * (select t from tok_per_page) * 0.02 / 1e6)::numeric, 4)
union all select 'Embedding crawl e ricrawl (stima)', '30 giorni', (select sum(pagine) from jobs where created_at > now() - interval '30 days'),
  round((coalesce((select sum(pagine) from jobs where created_at > now() - interval '30 days'), 0) * (select t from tok_per_page) * 0.02 / 1e6)::numeric, 4)
union all select 'Messaggi vocali (minuti × 0,006)', 'complessivo', count(*), round((coalesce(sum(audio_seconds), 0) / 60 * 0.006)::numeric, 4)
  from public.wa_messages where input_type = 'voice'
union all select 'Report creati (costo non registrato)', 'complessivo', count(*), null from public.wa_reports
union all select 'Report creati (costo non registrato)', '30 giorni', count(*), null from public.wa_reports where created_at > now() - interval '30 days';
```

### Query 3 — composizione reale di una richiesta, per modello (ultimi 90 giorni, prove comprese)

```sql
select m.model, count(*) as campione,
  round(avg(m.tokens_in)) as token_in_medi,
  round((percentile_cont(0.5) within group (order by m.tokens_in))::numeric) as token_in_mediana,
  round(avg(m.tokens_out)) as token_out_medi,
  round(avg((m.retrieval -> 'timings' ->> 'prompt_chars')::numeric)) as caratteri_prompt,
  round(avg((m.retrieval ->> 'context_chars')::numeric)) as caratteri_brani,
  round(avg(length(coalesce(c.instructions, '')))) as caratteri_istruzioni,
  round(avg(length(coalesce(m.retrieval ->> 'question', '')))) as caratteri_domanda,
  round(avg((m.retrieval -> 'timings' ->> 'prompt_chars')::numeric / nullif(m.tokens_in, 0)), 2) as caratteri_per_token,
  round(100.0 * avg(case when (m.retrieval ->> 'rewritten')::boolean then 1 else 0 end)) as pct_riformulate,
  round(100.0 * avg(case when v.is_test then 1 else 0 end)) as pct_prove
from public.wa_messages m
join public.wa_conversations v on v.id = m.conversation_id
join public.wa_clients c on c.id = v.client_id
where m.role = 'assistant' and m.tokens_in > 0 and m.retrieval ? 'context_chars'
  and m.created_at > now() - interval '90 days'
group by m.model order by campione desc;
```

La cronologia si ricava per differenza: `caratteri_prompt − caratteri_brani − caratteri_istruzioni − caratteri_domanda − ~4.950` (regole fisse e nome del cliente).

### Query 4 — spazio occupato

```sql
-- a) per tabella (dati + indici)
select relname as tabella, n_live_tup as righe,
  pg_size_pretty(pg_total_relation_size(relid)) as totale,
  pg_size_pretty(pg_indexes_size(relid)) as di_cui_indici,
  case when n_live_tup > 0 then pg_size_pretty(pg_total_relation_size(relid) / n_live_tup) end as per_riga
from pg_stat_user_tables where schemaname = 'public' and relname like 'wa_%'
order by pg_total_relation_size(relid) desc;
```

```sql
-- b) per cliente (righe senza indici; i file dai bucket)
select c.name as cliente,
  (select count(*) from public.wa_pages p where p.client_id = c.id) as pagine,
  (select count(*) from public.wa_chunks k where k.client_id = c.id) as frammenti,
  pg_size_pretty((select coalesce(sum(pg_column_size(k.*)), 0) from public.wa_chunks k where k.client_id = c.id)) as frammenti_spazio,
  pg_size_pretty((select coalesce(sum(pg_column_size(k.embedding)), 0) from public.wa_chunks k where k.client_id = c.id)) as di_cui_embedding,
  (select count(*) from public.wa_conversations v where v.client_id = c.id) as conversazioni,
  pg_size_pretty((select coalesce(sum(pg_column_size(m.*)), 0) from public.wa_messages m join public.wa_conversations v on v.id = m.conversation_id where v.client_id = c.id)) as messaggi_spazio,
  pg_size_pretty((select coalesce(sum(pg_column_size(q.*)), 0) from public.wa_question_vectors q where q.client_id = c.id)) as vettori_domande,
  pg_size_pretty((select coalesce(sum((o.metadata ->> 'size')::bigint), 0) from storage.objects o
                  where o.bucket_id in ('wa-documents', 'wa-avatars') and o.name like c.id::text || '/%')) as file_e_immagini
from public.wa_clients c order by c.name;
```

### Query 5 — modelli impostati sui clienti

```sql
select model, count(*) as clienti, string_agg(name, ', ' order by name) as nomi,
  count(*) filter (where status = 'paused') as in_pausa
from public.wa_clients group by model order by clienti desc;
```
