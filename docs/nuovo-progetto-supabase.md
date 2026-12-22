# WiSiAgent su un progetto Supabase dedicato

Checklist per spostare WiSiAgent dal progetto condiviso a un **progetto Supabase nuovo e vuoto**. I dati attuali
sono di prova e non vengono migrati: si ricrea tutto da zero. Segui i passi **in ordine**.

I file usati:

| File | Cosa fa |
|---|---|
| `supabase/setup/01_schema.sql` | Crea tutto lo schema: estensioni, tabelle `wa_`, funzioni, trigger, policy RLS, realtime, bucket, `wa_settings`, job senza segreti. È generato da `node scripts/build-schema.mjs` e contiene le migrazioni 0001 → ultima, nell'ordine. |
| `supabase/setup/02_cron.sql` | Crea i job pianificati che usano segreti: report e ricrawl. |
| `supabase/setup/03_first_admin.sql` | Ti rende amministratore della piattaforma e owner della prima organizzazione. |

> Valori segreti: in questa guida ci sono solo i **nomi**. I valori li prendi dai rispettivi pannelli e non vanno mai
> nel repository.

---

## 1. Crea il progetto

1. Su supabase.com → **New project**. Scegli una regione europea (prima era `eu-central-2`, Zurigo). Scegli una
   password del database e conservala.
2. Annota questi valori del **nuovo** progetto:
   - **Project ID / ref** (Project Settings → General), es. `abcdefghijklmnopqrst`
   - **Project URL**: `https://<PROJECT_REF>.supabase.co`
   - **Chiavi**: Project Settings → **API Keys** → scheda **Legacy API keys**:
     - `anon` (pubblica, inizia con `eyJ…`)
     - `service_role` (segreta, inizia con `eyJ…`)

   Usa le chiavi **legacy (JWT)**, non le nuove `sb_publishable_…` / `sb_secret_…`. Le funzioni con `verify_jwt`,
   il controllo del service role nelle Edge Function e il crawler si aspettano un JWT. Se la scheda Legacy dice che
   sono disattivate, riattivale lì.

## 2. Schema del database (con estensioni, bucket e impostazioni iniziali)

1. Dashboard → **SQL Editor** → New query.
2. Incolla **tutto** `supabase/setup/01_schema.sql` → **Run**.
   - Lo script abilita da solo le estensioni `vector` (pgvector), `pgcrypto`, `pg_cron` e `pg_net`.
     Se dà un errore di permesso su un'estensione, abilitala a mano da **Database → Extensions**: cerca `vector`,
     `pg_cron`, `pg_net`, poi rilancia lo script.
   - In fondo deve comparire il messaggio `WiSiAgent: schema completo (fino a 00xx_….sql)`.
   - Lo script si può rieseguire senza problemi.
3. Controlla quanto segue.
   - **Storage**: ci sono i bucket `wa-documents` (privato) e `wa-avatars` (pubblico). Lo script li crea da solo,
     non serve crearli a mano.
   - **Table Editor → `wa_settings`**: ci sono tre righe:

     | key | value | Cosa significa |
     |---|---|---|
     | `public_signup` | `false` | Iscrizione solo su invito. |
     | `inbox_enabled` | `false` | Inbox nascosta. |
     | `leads_enabled` | `false` | Lead nascosti. |

     Per cambiarle, dal SQL Editor:
     ```sql
     update public.wa_settings set value = 'true'::jsonb, updated_at = now() where key = '…';
     ```
   - **Database → Publications → `supabase_realtime`**: contiene le tabelle `wa_clients`, `wa_pages`,
     `wa_crawl_jobs`, `wa_conversations` e `wa_messages`.

## 3. Autenticazione: URL, email, iscrizioni

1. **Authentication → URL Configuration**:
   - **Site URL** = l'indirizzo pubblico dell'app, es. `https://wisiagent.com` (oppure l'URL di produzione Vercel).
   - **Redirect URLs**: aggiungi
     - `https://wisiagent.com/**` (lo stesso dominio del Site URL, con `/**`). Copre `/`, `/welcome`, `/reset` e `/invite/…`.
     - se usi l'indirizzo Vercel: `https://<progetto>.vercel.app/**`
     - per lo sviluppo in locale: `http://localhost:5173/**`
2. **Authentication → Sign In / Providers → Email**:
   - Email attivo.
   - **Confirm email** attivo.
   - **Allow new users to sign up** attivo. Serve agli inviti; chi può creare organizzazioni lo decide WiSiAgent con
     `public_signup`.
3. **Authentication → Emails → SMTP Settings**: consigliato un SMTP tuo, es. Resend: host `smtp.resend.com`,
   porta 465, utente `resend`, password = una chiave API di Resend, mittente sul tuo dominio verificato. L'SMTP
   predefinito di Supabase manda pochissime email l'ora.
4. **Authentication → Emails → Templates**: incolla i template di `docs/email-templates/` (tabella nel README di
   quella cartella).

## 4. Il tuo utente amministratore e la prima organizzazione

1. **Authentication → Users → Add user → Create new user**: la tua email, una password e la spunta
   **Auto Confirm User**.
2. SQL Editor: apri `supabase/setup/03_first_admin.sql`.
   - Scrivi la tua email al posto di `TUA_EMAIL` (riga `← la tua email`).
   - Se vuoi, cambia il nome dell'organizzazione (default "Sardesk", il nome storico: rinominala per esempio in "WiSiAgent").
   - **Run**. Deve comparire `Fatto: … è amministratore della piattaforma e owner di "…"`.
3. Da qui in poi tutto si fa dall'app:
   - le altre organizzazioni si creano dalla home con *+ Nuova organizzazione*;
   - i collaboratori si aggiungono da Team → Invita.

## 5. Edge Function: segreti e pubblicazione

Dalla cartella del progetto, con la CLI di Supabase (`npm i -g supabase`):

```bash
supabase login
supabase link --project-ref <PROJECT_REF>        # il ref del NUOVO progetto
```

### Segreti

Imposta i segreti con `supabase secrets set NOME=valore …`, oppure da Dashboard → Edge Functions → Secrets.

| Nome | Obbligatorio | A cosa serve |
|---|---|---|
| `OPENAI_API_KEY` | **sì** | Embedding (`text-embedding-3-small`) e modelli OpenAI |
| `ANTHROPIC_API_KEY` | se usi Claude | Modelli Anthropic |
| `GOOGLE_API_KEY` | se usi Gemini | Modelli Google |
| `MISTRAL_API_KEY` | se usi Mistral | Modelli Mistral |
| `XAI_API_KEY` | se usi Grok | Modelli xAI |
| `GROQ_API_KEY` | se usi Groq | Modelli Groq |
| `RESEND_API_KEY` | consigliato | Email di inviti, report ed escalation |
| `REPORT_FROM_EMAIL` | consigliato | Mittente, es. `WiSiAgent <ciao@wisiagent.com>` |
| `PUBLIC_APP_URL` | consigliato | Indirizzo dell'app nei link delle email, es. `https://wisiagent.com` |
| `TELEGRAM_WEBHOOK_SECRET` | se usi Telegram | Verifica delle chiamate di Telegram |
| `META_VERIFY_TOKEN` | se usi WhatsApp/Messenger | Verifica del webhook Meta |

**Non** impostare `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` e `SB_REGION`: Supabase li fornisce
da solo alle funzioni.

### Pubblicazione: 9 funzioni

```bash
# pubbliche o chiamate da sistemi esterni: senza verifica del JWT (controllano da sole chi chiama)
supabase functions deploy chat --no-verify-jwt
supabase functions deploy generate-report --no-verify-jwt
supabase functions deploy telegram-webhook --no-verify-jwt
supabase functions deploy whatsapp-webhook --no-verify-jwt

# con verifica del JWT (utente collegato, o chiave anon per check-email)
supabase functions deploy ingest
supabase functions deploy send-report
supabase functions deploy send-invite
supabase functions deploy check-email
supabase functions deploy account
```

Le stesse impostazioni sono in `supabase/config.toml`.

## 6. Crawler su Railway

In Railway → servizio del crawler → **Variables**:

| Variabile | Cosa fare |
|---|---|
| `SUPABASE_URL` | **cambia** → `https://<PROJECT_REF>.supabase.co` del nuovo progetto |
| `SUPABASE_SERVICE_ROLE_KEY` | **cambia** → `service_role` (legacy) del nuovo progetto |
| `OPENAI_API_KEY` | invariata |
| `CRAWLER_SECRET` | invariata (o nuova: in quel caso usala anche nel passo 7) |
| `CRAWL_CONCURRENCY`, `RECRAWL_WINDOW`, `RECRAWL_TZ`, … | invariate, se le avevi |

Salvando, Railway rifà il deploy. Nei log deve comparire `env SUPABASE_URL: present`.

## 7. Job pianificati (report e ricrawl)

SQL Editor: apri `supabase/setup/02_cron.sql` e sostituisci i quattro segnaposto:

| Segnaposto | Valore |
|---|---|
| `<PROJECT_REF>` | il ref del nuovo progetto |
| `<SERVICE_ROLE_KEY>` | `service_role` legacy del nuovo progetto |
| `<CRAWLER_URL>` | URL del crawler su Railway, senza `/` finale |
| `<CRAWLER_SECRET>` | lo stesso valore di Railway |

Poi **Run**. Il risultato finale deve elencare tre job: `wa_ratelimit_cleanup`, `wa_recrawl`, `wa_reports`.

## 8. Frontend su Vercel

Vercel → progetto → **Settings → Environment Variables** (Production, e Preview se la usi):

| Variabile | Cosa fare |
|---|---|
| `VITE_SUPABASE_URL` | **cambia** → `https://<PROJECT_REF>.supabase.co` |
| `VITE_SUPABASE_ANON_KEY` | **cambia** → `anon` (legacy) del nuovo progetto |
| `VITE_CRAWLER_URL` | invariata, a meno che il crawler cambi indirizzo |
| `VITE_PUBLIC_APP_URL` | invariata |

Poi **Deployments → Redeploy** dell'ultima versione. Il redeploy serve perché le variabili `VITE_` vengono inserite
durante la build. Il deploy ricostruisce anche `widget.js`, che contiene URL e chiave anon. Lo snippet incollato sui
siti dei clienti non cambia: contiene solo l'indirizzo dell'app e lo slug del cliente.

In locale aggiorna `.env.local` con gli stessi due valori.

## 9. Canali esterni (solo se li usi)

- **Telegram**: per ogni bot registra di nuovo il webhook con l'URL nuovo:
  `https://api.telegram.org/bot<TOKEN>/setWebhook?url=https://<PROJECT_REF>.supabase.co/functions/v1/telegram-webhook?client=<SLUG>&secret_token=<TELEGRAM_WEBHOOK_SECRET>`
- **WhatsApp / Messenger / Instagram (Meta)**: nell'app Meta aggiorna la Callback URL con
  `https://<PROJECT_REF>.supabase.co/functions/v1/whatsapp-webhook?client=<SLUG>`. Il verify token è `META_VERIFY_TOKEN`.

## 10. Verifica finale

1. Accedi all'app con il tuo utente: in home vedi la tua organizzazione.
2. Crea un cliente, scopri e indicizza qualche pagina. Il crawler scrive nel nuovo progetto e la scheda Crawling
   mostra l'avanzamento in tempo reale.
3. Apri la chat del cliente e fai una domanda: risponde con le fonti.
4. Invita un collaboratore (Team → Invita): l'email arriva e il link porta a `/welcome` o `/invite/…`.
5. Facoltativo: Impostazioni del cliente → Crawling → *Esegui ora*.

## Dopo il trasferimento

- Il vecchio progetto condiviso resta com'è. Quando il nuovo funziona, gli oggetti `wa_` lì si possono eliminare,
  ma non è un passo di questa checklist.
- Nuove migrazioni: aggiungile in `supabase/migrations/`, eseguile nel progetto e rigenera lo script completo con
  `node scripts/build-schema.mjs`.
