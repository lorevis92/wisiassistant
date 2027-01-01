// Builds supabase/setup/01_schema.sql: the whole WiSiAgent schema for an EMPTY Supabase project, in one script.
// It is the migrations 0001 → latest in order (the same SQL that runs in production), with three things removed:
//   - 0002 and the cron part of 0003: they need secrets → supabase/setup/02_cron.sql (placeholders)
//   - the "first admin by e-mail" blocks of 0001/0005 → supabase/setup/03_first_admin.sql
//   - 0006_organizations_rollback.sql (not a migration) and the intermediate "notify pgrst" lines
// Run after adding a migration:  node scripts/build-schema.mjs
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const DIR = join(ROOT, 'supabase', 'migrations')
const OUT = join(ROOT, 'supabase', 'setup', '01_schema.sql')

const files = readdirSync(DIR).filter((f) => /^\d{4}_.+\.sql$/.test(f) && !/rollback/.test(f) && f !== '0002_cron.sql').sort()

const strip = (name, sql) => {
  let s = sql.replace(/\r\n/g, '\n')
  if (name.startsWith('0003_')) {
    const i = s.indexOf('-- ------------------------------------------------------------ cron giornaliero')
    if (i < 0) throw new Error('0003: cron marker not found')
    s = s.slice(0, i)
  }
  // first admin seeded by a fixed e-mail address: replaced by setup/03_first_admin.sql
  s = s.replace(/(?:-- primo admin[^\n]*\n)?do \$\$ begin\n\s*insert into public\.wa_admins \(user_id\)\n\s*select id from auth\.users where lower\(email\) = '[^']+'[\s\S]*?end \$\$;\n/g, '')
  if (/@[a-z0-9-]+\.[a-z]{2,}'/i.test(s.replace(/'[^'\n]*@example\.com'/g, ''))) throw new Error(`${name}: an e-mail address is still in the script`)
  s = s.replace(/^notify pgrst, 'reload schema';\s*$/gm, '')
  return s.trim()
}

const parts = files.map((f) => `-- ${'='.repeat(117)}\n-- >>> ${f}\n-- ${'='.repeat(117)}\n${strip(f, readFileSync(join(DIR, f), 'utf8'))}\n`)
const last = files[files.length - 1]

const header = `-- =====================================================================================================================
-- WiSiAgent — SCHEMA COMPLETO per un progetto Supabase VUOTO (generato da scripts/build-schema.mjs, non modificare a mano)
--
-- Contiene, nell'ordine, le migrazioni ${files[0].slice(0, 4)} → ${last.slice(0, 4)} di supabase/migrations: estensioni (vector, pgcrypto, pg_cron,
-- pg_net), tabelle wa_, funzioni, trigger, policy RLS, realtime, bucket di storage wa-documents (privato) e wa-avatars
-- (pubblico) con le loro policy, impostazioni iniziali in wa_settings (iscrizione libera spenta, Inbox e Lead spenti) e
-- il job pg_cron senza segreti wa_ratelimit_cleanup.
-- NON contiene: i job pg_cron con segreti (setup/02_cron.sql) e il primo amministratore (setup/03_first_admin.sql).
--
-- Uso: SQL Editor del nuovo progetto → incolla tutto → Run. Idempotente: si può rieseguire.
-- Nota: crea anche l'organizzazione "WiSiAgent" (slug interno storico 'sardesk', nome rinominabile; vuota, senza membri): 03_first_admin.sql ti rende owner.
-- =====================================================================================================================

`

const footer = `
-- =====================================================================================================================
-- >>> verifica finale
-- =====================================================================================================================
do $$
declare missing text;
begin
  select string_agg(t, ', ') into missing
  from unnest(array['wa_clients','wa_pages','wa_chunks','wa_crawl_jobs','wa_crawl_job_state','wa_conversations','wa_messages',
                    'wa_leads','wa_reports','wa_rate_limits','wa_admins','wa_organizations','wa_org_members',
                    'wa_client_assignments','wa_invites','wa_settings']) t
  where to_regclass('public.' || t) is null;
  if missing is not null then raise exception 'WiSiAgent: tabelle mancanti: %', missing; end if;
  if (select count(*) from storage.buckets where id in ('wa-documents', 'wa-avatars')) < 2 then
    raise exception 'WiSiAgent: bucket di storage mancanti';
  end if;
  raise notice 'WiSiAgent: schema completo (fino a ${last}).';
end $$;

notify pgrst, 'reload schema';
`

writeFileSync(OUT, header + parts.join('\n') + footer)
console.log(`${OUT}: ${files.length} migrations (${files.join(', ')})`)
