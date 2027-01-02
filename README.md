# WiSiAgent

Piattaforma per costruire assistenti AI che rispondono ai clienti e prendono prenotazioni. Un prodotto
dell'ecosistema [WiSiVERSE](https://wisiverse.com) — wisiagent.com, mail@wisiagent.com.
I nomi tecnici restano quelli della prima versione: prefisso `wa_` di tabelle/funzioni/bucket, nome del repository e variabili
(il prodotto si chiamava WiSiAgent: vedi "Nome e dominio" più sotto per gli identificativi interni rimasti).
Un admin (tu) gestisce N clienti; ogni cliente ha la propria knowledge base (sito crawlato + documenti + FAQ),
il proprio modello AI, il proprio widget e i propri canali.

```
wisiassistant/
├── src/                 dashboard React (Vite) → Vercel
├── widget/widget.js     widget embeddabile (vanilla JS, Shadow DOM) → dist/widget.js
├── supabase/
│   ├── migrations/      schema Postgres + pgvector + RLS + cron
│   └── functions/       edge functions: chat, ingest, generate-report, send-report, telegram-webhook, whatsapp-webhook
└── crawler/             servizio Crawl4AI (FastAPI + Playwright) → Railway (Docker)
```

## Funzionalità

- **Crawling intelligente**: mappa il sito (sitemap + link), seleziona/escludi per gruppo o pattern, regole include/exclude salvate, crawl in background con progress live, tabella pagine indicizzate (cerca, ordina per peso, disattiva, elimina per prefisso, re-crawl).
- **Link alla sezione**: ogni chunk conserva URL + gerarchia dei titoli + anchor reale (`#id`) → il bot inserisce i link in modo naturale nella risposta (comportamento guidato dalle istruzioni del cliente).
- **Knowledge extra**: PDF/DOCX/TXT, FAQ scritte a mano, testo libero.
- **Modello AI per cliente**: Anthropic, OpenAI, Google, Mistral, xAI, Groq (lista in `src/lib/models.js`).
- **Conversazioni**: storico per cliente, filtri data/canale/stato, vista a bolle, export PDF del periodo.
- **Contatti e operatori**: regole di base comuni a tutti i clienti e canali (`supabase/functions/_shared/policy.ts`), che prevalgono sulle istruzioni personalizzate:
  l'assistente non propone mai operatori, richiami o inoltri e non chiede i contatti; solo quando non può aiutare invita una volta a rivolgersi alla struttura con i contatti ufficiali (mai inventati).
- **Inbox / passaggio a operatore** (facoltativo, spento di default, Impostazioni → Generale): escalation automatica con email + handoff live (rispondi tu, su qualsiasi canale).
- **Lead capture**, feedback 👍/👎, domande senza risposta, analytics, domain lock facoltativo (nessun dominio = widget ovunque; localhost e file:// sempre ammessi), rate limiting.
- **Report AI periodici**: settimanali/quindicinali/mensili, bozza → modifica → approva → invio (o invio automatico).
- **Canali**: widget sito, pagina standalone `/c/<slug>`, Telegram, WhatsApp Cloud API, Instagram/Messenger (stesso webhook), email.

## Setup (una volta sola)

### 1. Supabase
WiSiAgent usa un **progetto Supabase dedicato**. Per crearlo da zero segui, in ordine,
**[docs/nuovo-progetto-supabase.md](docs/nuovo-progetto-supabase.md)**. In breve:
1. SQL Editor → `supabase/setup/01_schema.sql`: lo schema completo, con estensioni, policy, bucket e `wa_settings`.
2. Crea il tuo utente (Authentication → Users), poi esegui `supabase/setup/03_first_admin.sql`: diventi amministratore
   della piattaforma e owner della prima organizzazione.
3. `supabase secrets set …` e `supabase functions deploy …` (l'elenco esatto è nella checklist).
4. `supabase/setup/02_cron.sql`, con i segnaposto sostituiti: report e ricrawl automatici.

Le migrazioni in `supabase/migrations/` restano la storia dello schema. `01_schema.sql` le contiene tutte e si
rigenera con `node scripts/build-schema.mjs` dopo averne aggiunta una.

### 2. Crawler su Railway
1. Railway → New project → **Deploy from GitHub repo** → seleziona questo repo, Root Directory = `crawler`.
2. Variables: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (service_role legacy), `OPENAI_API_KEY`, `CRAWLER_SECRET`, `CRAWL_CONCURRENCY=4`.
3. Settings → Networking → Generate domain. Copia l'URL (es. `https://wisiassistant-crawler.up.railway.app`).
   Render funziona uguale (Docker, root `crawler`). Il primo build scarica Chromium (~3 minuti).
4. Re-crawl automatico: imposta `CRAWLER_SECRET` (obbligatorio per il cron), poi esegui `supabase/setup/02_cron.sql`
   con i segnaposto sostituiti. Il job `wa_recrawl` (02:30 UTC) chiama
   `POST /recrawl/scheduled`; in più il crawler controlla da solo ogni 10 minuti. La frequenza si sceglie per cliente in
   Impostazioni → Crawling. Dettagli nella sezione "Ricrawl incrementale (migrazione 0015)".

## Crawler: robustezza (migrazione 0010)

- **Pagine di servizio escluse in automatico** (mappatura, crawl, re-crawl): vedi *Mapping veloce* qui sotto per le
  regole. Quelle già indicizzate in passato vengono disattivate (non cancellate) al primo re-crawl.
- **Apertura di accordion/schede sicura**: solo `<details>`, pulsanti con `aria-expanded` e schede che non sono link,
  con clic sui link e invio dei form bloccati durante l'apertura; lettura dopo il caricamento completo. Se la pagina
  "naviga" mentre viene letta, si riprova senza aprire nulla.
- **Falsi blocchi anti-bot** (risposte piccole senza `<body>`): 3 tentativi con pausa crescente, rallentamento e una
  richiesta alla volta verso quel sito, poi recupero via HTTP semplice. Ritmo gentile per cliente:
  `wa_clients.crawl_rps` (Impostazioni → Crawling, default 1 richiesta al secondo).
- **Nessuna perdita di contenuto**: se una pagina già indicizzata fallisce, testo e frammenti restano attivi e la
  pagina mostra "Ultimo tentativo fallito" con il motivo (`last_error`, `last_failed_at`). Un job in cui la maggior
  parte delle pagine fallisce finisce in errore, non "completato".
- Pagine indicizzate: filtro per stato (OK, con errore, escluse, vuote) e "Riprova tutte quelle in errore".

## Scheda Prova e conversazioni di prova (migrazione 0023)

- **Chat:** è lo stesso componente del widget, con streaming, link, microfono se attivo e messaggio di apertura, a
  tutta altezza.
  - "Nuova conversazione" riparte da zero.
  - Opzioni: il modello da provare (solo per queste risposte, le impostazioni del cliente non cambiano) e il canale
    simulato (non viene inviato nulla).
  - Cliccando una risposta, sotto la chat si apre il percorso con cui è stata costruita: ricerca, pagine e
    frammenti con punteggi, fonti, modello, token, tempi, data di oggi usata e date delle fonti. Un secondo clic lo
    chiude.
  - Le domande di prova sono nella vista "Test automatici".
- **Dati separati:** ogni conversazione della scheda, compresi i test automatici, è salvata con
  `wa_conversations.is_test = true`. La funzione `chat` lo fa solo per chi ha accesso al cliente
  (`message` + `test: true`, `test_model`, `channel`).
  - Le prove non contano mai in: statistiche (`wa_client_stats`), Panoramica, Inbox, Conversazioni (salvo il
    filtro "Prove"), report, domande frequenti, esempi, limiti di richieste, lead, escalation, notifiche e invii ai
    canali.
  - I token delle prove sono contati a parte (`test_tokens_30d`, mostrati nella Panoramica).
  - Il job `wa_test_cleanup` elimina ogni notte le prove più vecchie di 30 giorni.
  - Nel pannello il filtro passa da `realOnly()` in `src/lib/supabase.js`, nelle funzioni da `realConversations()`
    in `_shared/report-data.ts`.
- **Report:** negli esempi di conversazioni il primo fumetto è il messaggio di apertura dell'assistente
  (`widget.welcome`), sia nell'anteprima sia nel PDF. Non conta come messaggio.

## Report a sezioni, stile presentazione (migrazione 0021, fase 1)

- **Periodi sul calendario**: mensile, trimestrale, semestrale, annuale o personalizzato, scelti con un clic in *Genera
  report* (es. "Trimestre luglio–settembre 2026"). La generazione automatica a fine periodo si imposta in *Impostazioni
  → Report periodici*: crea una bozza da approvare, e la invia subito solo con "Invio automatico". Restano anche le
  cadenze settimanale e quindicinale. Il codice dei periodi è in `_shared/periods.ts`, con la copia `src/lib/periods.js`.
- **Dati** (`_shared/report-data.ts`), tutti contati dal periodo:
  - conversazioni, messaggi e media per conversazione;
  - feedback, canali e vocali;
  - paesi (`wa_conversations.country`, dalle intestazioni della richiesta o dal prefisso WhatsApp: senza dati la
    tabella non compare);
  - andamento per giorno, settimana o mese;
  - confronto col periodo precedente, quando ci sono dati;
  - temi: il modello li nomina e classifica le conversazioni, le percentuali sono contate (su un campione di 250, se
    sono di più);
  - qualità: risposte con link a una fonte, rimandi agli uffici riconosciuti dal testo, pagine più citate.
  
  I testi (introduzione, commenti, qualità e lacune, conclusioni) sono scritti dal modello solo su questi dati, senza
  numeri inventati né benefici non calcolabili. Si modificano prima dell'approvazione.
- **PDF** (`_shared/report-pdf-v2.ts`):
  - copertina con titolo, periodo, loghi e immagine di sfondo facoltativa;
  - indice con i numeri di pagina;
  - una sezione per pagina in formato 16:9 o 4:3, oppure A4 verticale compatto;
  - grafici a barre e a colonne;
  - piè di pagina con loghi e numero di pagina.
  
  Sezioni attivabili e riordinabili per cliente (`wa_clients.report_settings`). I report precedenti si aprono come
  prima.
- **Loghi**: per cliente più loghi (cliente, gestore, altro), ognuno in copertina e/o nel piè di pagina, più colore e
  immagine di copertina (`wa_clients.report_brand`).
- **Impostazioni del cliente a sezioni apribili**: Installazione e domini (codice del widget, raccolta lead, domini
  autorizzati, limite messaggi), Generale, Intelligenza artificiale (con le istruzioni), Aspetto del widget (anteprima dal
  vivo), Canali e voce (canali, vocali, privacy), Crawling, Report periodici (con loghi e gestore del servizio).
  - Da chiusa ogni sezione mostra una riga di riepilogo; se ne aprono più insieme, sul telefono una alla volta.
  - All'apertura sono tutte chiuse, tranne quella del link (`…/settings#installazione`, `#generale`,
    `#intelligenza-artificiale`, `#aspetto`, `#canali`, `#crawling`, `#report`).
  - "Salva tutto" resta in alto (sul telefono in una barra in basso) e salva tutte le sezioni; un pallino segna le sezioni
    con modifiche non salvate. Chiudendo o ricaricando la scheda, o andando in un'altra pagina dell'app, si chiede
    conferma (il tasto Indietro del browser non viene intercettato: con `BrowserRouter` non si può fermare).
- **Immagine di copertina del PDF** (`wa_clients.report_brand`, nessuna migrazione: campi nel JSON):
  - ha uno spazio suo (orizzontale: il 38% a destra; A4: il 42% in alto), il testo sta sempre su fondo bianco e in A4
    i loghi sopra l'immagine hanno una targhetta bianca;
  - `cover_fit`: `contain` (predefinito, "Adatta": immagine intera, centrata, mai tagliata o deformata) o `cover`
    ("Riempi": riempie lo spazio, `cover_focus` = `center` / `top` / `bottom` / `left` / `right` dice cosa resta in vista);
  - con "Adatta", intorno all'immagine `cover_bg` = `color` (colore principale) o `blur` (copia sfocata,
    `cover_blur_url`, preparata nel browser al caricamento o quando si sceglie lo sfondo sfocato);
  - nelle impostazioni un'anteprima della copertina nel formato scelto (16:9, 4:3, A4) mostra subito il risultato.
- **Gestore del servizio** (migrazione 0030), per cliente in *Impostazioni → Report periodici*:
  - nome, sito, email di contatto e fino a 4 loghi di chi gestisce il servizio (`wa_clients.report_brand.manager`,
    `logos: [url, …]` in ordine; `logo_url` resta uguale al primo, e un vecchio `logo_url` da solo vale come primo logo),
    con "Aggiungi logo", "Sostituisci", "Togli" e frecce per l'ordine. Nel PDF i loghi del gestore stanno dopo quelli
    del cliente, separati da un filetto, tutti alla stessa altezza; se la riga non ci sta si rimpiccioliscono insieme e,
    in copertina, i loghi del gestore passano su una seconda riga. Usati nel PDF
    e nei report di quel cliente; la casella "Mostra nome e logo del gestore" li toglie dai report del cliente
    (`report_brand.use_org_manager`, nome storico). Un logo "Gestore del servizio" nell'elenco dei loghi ha la precedenza;
  - "Applica ad altri clienti…": copia tutti i campi o solo alcuni (per esempio "Solo i loghi", l'elenco intero) ai clienti dell'organizzazione
    scelti con le caselle; quelli già uguali non sono selezionabili; un riepilogo "prima → dopo" precede la conferma;
  - "Usa questi dati per i nuovi clienti dell'organizzazione" (solo admin): li salva in `wa_organizations.report_brand`;
    un trigger li copia in ogni nuovo cliente dell'organizzazione;
  - la migrazione copia i dati già impostati per l'organizzazione nei clienti che non ne hanno di propri; prima della
    migrazione i report continuano a usare quelli dell'organizzazione. Il blocco non è più nella pagina Team.
- **Testi per il cliente** (`_shared/report-text.ts`):
  - **Argomenti ammessi**: parlano solo del servizio, del sito e dei contenuti del cliente. Mai del report, delle sue
    sezioni, della piattaforma o di cosa dovrebbe fare il fornitore.
  - **Elenco esplicito**: il modello riceve le sezioni e i dati realmente disponibili (attivi per il cliente e con
    dati) e non può riferirsi ad altro.
  - **Priorità**: sono azioni sui contenuti, collegate a un esempio concreto del periodo (domanda, pagina o tema).
  - **Pochi dati** (meno di 20 conversazioni o di 7 giorni di attività): testi brevi, nessuna priorità e una sola
    frase, aggiunta dal sistema, sul campione limitato. Il pannello avvisa prima di generare (`generate-report` con
    `{ mode: 'volume' }`).
  - **Controllo automatico**: ogni frase viene controllata. Le frasi vietate fanno riscrivere i testi una volta; quelle
    che restano vengono tolte. L'amministratore vede nell'editor cosa è stato tolto e perché.
- **Domande più frequenti** (`_shared/faq.ts`, migrazione 0022), nel report e nella home del cliente:
  - **Raggruppamento per significato:** con gli embeddings (salvati una volta per domanda in
    `wa_question_vectors`), poi una chiamata a un modello piccolo e fisso dà a ogni gruppo un titolo breve e la
    categoria. Il modello è Claude Haiku 5.5, o quello del segreto `FAQ_MODEL`; mai quello del cliente. Nel report
    sono le categorie dei Temi; nella home quelle dell'ultimo report. I gruppi con lo stesso titolo si uniscono.
  - **Esclusioni:** saluti, ringraziamenti, prove e domande fuori tema restano nei totali ma non nell'elenco.
  - **Conteggi:** numero di domande, percentuale sulle domande considerate, 1–2 esempi anonimizzati con le regole
    degli esempi di conversazioni, etichette "spesso senza risposta" e "spesso rimandata agli uffici" (almeno il 30%
    delle domande del gruppo).
  - **Confronto col periodo precedente:** "in aumento" o "in calo" solo con una differenza significativa (almeno 5
    domande, almeno 5 punti di quota e una variazione di almeno il 50%).
  - **Nel report:** sezione attivabile e riordinabile "Domande più frequenti", con commento modificabile. Con pochi
    dati (meno di 20 conversazioni) mostra al massimo 5 gruppi senza percentuali; se nessun gruppo ha più di una
    domanda la sezione non c'è.
  - **Nella home:** funzione `faq` con filtro per periodo. Il risultato salvato (`wa_faq_cache`) si riusa finché nel
    periodo non arrivano domande nuove, verificato con un'impronta: numero di domande e data dell'ultima. Con pochi
    dati compare la nota "dati ancora pochi". Cliccando un gruppo si vedono le conversazioni, che si aprono in
    Conversazioni (`?c=<id>`).
  - **Costo:** i token dei titoli e degli embeddings delle domande nuove sono registrati a parte dalle conversazioni
    (`wa_usage_log`, migrazione 0024), con l'origine (home o report). Nella Panoramica compaiono separati
    (`faq_tokens_30d`).
- **Esempi di conversazioni** (`_shared/report-examples.ts`, funzione `report-examples`):
  - **Proposta automatica** al momento della generazione: conversazioni complete (3–10 messaggi), con una risposta
    con fonte, feedback positivo o ringraziamento dell'utente, senza domande senza risposta, feedback negativi o
    errori, di temi diversi.
  - **Anonimizzazione** (`_shared/anonymize.ts`, copia in `src/lib/anonymize.js`): solo sui dati scritti
    dall'utente, così restano i recapiti ufficiali scritti dall'assistente. Copre email, telefoni, codici fiscali,
    IBAN, numeri di pratica, protocollo o documento, indirizzi e nomi (presentazioni, etichetta del visitatore, lead),
    più i nomi riconosciuti dal modello, accettati solo se compaiono davvero nei messaggi. Le sostituzioni valgono
    anche nelle risposte e nel riassunto.
  - **Riassunto**: scritto sul testo già anonimizzato, con le regole dei testi del report.
  - **Approvazione**: nella pagina Report ogni esempio va approvato esplicitamente, e solo gli approvati entrano nel
    PDF. Si possono modificare il riassunto e le sostituzioni (togliere, cambiare il segnaposto, aggiungerne),
    riordinare, togliere, sostituire o aggiungere conversazioni scelte tra tutte quelle del periodo, con filtri per
    tema, feedback e canale e con anteprima.
  - **Nel PDF**: un esempio per pagina, con il riassunto sopra e la conversazione a fumetti con link cliccabili. Se
    la conversazione è lunga restano il primo scambio, quello più significativo, l'ultimo e quanti altri ci stanno,
    con "[…] N messaggi omessi". Senza esempi approvati la sezione non c'è.

## Report in PDF (migrazione 0020)

- **Un solo file**: la funzione `report-pdf` genera sul server un PDF A4 vero con pdf-lib
  (`supabase/functions/_shared/report-pdf.ts`). Il testo è selezionabile e il font Geist è incorporato (licenza OFL,
  in `_shared/fonts`), quindi accenti, €, virgolette e trattini sono identici ovunque. Le emoji vengono tolte. Lo
  stesso file serve per l'anteprima, il download e l'allegato dell'email.
- **Contenuto**:
  - intestazione con logo (o marchio WiSiAgent), nome del cliente, periodo e data di generazione;
  - "In numeri", con le cifre chiave e le conversazioni per canale come grafico a barre;
  - il testo del report, con titoli, elenchi, tabelle (intestazione ripetuta a cambio pagina), citazioni e link
    cliccabili;
  - piè di pagina con "Pagina X di N".
- **Marchio del cliente**: in *Impostazioni → Report periodici* si caricano il logo (PNG o JPG) e il colore principale
  (`wa_clients.report_brand`). Un colore molto chiaro viene usato solo per barre e filetti, mai per il testo.
- **Report senza invio (per ora)**: l'invio via email è dietro un interruttore interno spento. Nel pannello si vedono
  solo Bozza e Approvato, con "Salva bozza" / "Salva modifiche", "Approva" e "Scarica PDF" (su una bozza il file
  finisce in `_BOZZA.pdf`). I testi restano modificabili anche dopo l'approvazione: il report mostra "Modificato dopo
  l'approvazione" (`wa_reports.edited_at`, migrazione 0032) e "Approva di nuovo" lo conferma. Il PDF usa sempre l'ultima
  versione salvata (dalla finestra del report, anche quella non ancora salvata). Nascosti: destinatari, "Invio"
  (automatico / dopo approvazione), invio, programmazione, stati Programmato e Inviato. La generazione periodica delle
  bozze resta; non parte nessun invio. "Pubblica nel portale cliente" resta com'è.
  - **Riattivare l'invio**: su Vercel `VITE_REPORT_EMAIL=true` (poi nuovo deploy) e su Supabase il segreto
    `REPORT_EMAIL_ENABLED=true` (`supabase secrets set REPORT_EMAIL_ENABLED=true`). Con il segreto spento `send-report`
    rifiuta gli invii, `generate-report` non invia in automatico e il job `wa_report_sends` non invia niente.
- **Approvazione e invio dei report** (migrazione 0031, funzione `send-report`): (con l'interruttore acceso)
  - stati: Bozza → Approvato (definitivo, non inviato) → Programmato (data e ora nel fuso del cliente) → Inviato;
    "Riporta in bozza" lo rende di nuovo modificabile (e annulla la programmazione); "Invia ora" resta sempre disponibile;
    un report già inviato si rimanda solo dopo una conferma (`resend: true`);
  - azioni della bozza: "Salva bozza", "Approva", "Approva e programma l'invio…", "Approva e invia ora";
  - destinatari: quelli attuali del cliente (Impostazioni → Report) al momento dell'invio, oppure quelli scelti nella
    finestra del report per quel solo report (`recipients_custom`), con "usa quelli del cliente" per tornare indietro.
    Prima venivano copiati alla creazione del report: un report creato quando il cliente non ne aveva restava vuoto.
    Se mancano, "Invia" non è disabilitato: chiede di aggiungerli lì;
  - invio programmato: il job `wa_report_sends` (ogni 5 minuti, creato dalla migrazione copiando indirizzo e chiave dal
    job `wa_reports`, oppure da `supabase/setup/02_cron.sql`) chiama `send-report { mode: 'due' }`; ogni report viene
    "prenotato" (stato `sending`) prima dell'invio, così non parte mai due volte. Se non riesce resta in "Errore" con il
    motivo, e si può reinviare o riprogrammare;
  - "Pubblica nel portale cliente" resta indipendente dall'invio.
- **Pagina Report**:
  - "Anteprima", che mostra il PDF col testo che stai modificando, anche se non ancora salvato;
  - "Scarica PDF";
  - "Copia testo", che copia il testo semplice con elenchi e tabelle leggibili.
- **Email**: `send-report` allega il PDF e usa lo stesso aspetto nel corpo (logo, colore, cifre chiave, tabelle). Se
  manca `RESEND_API_KEY` il pulsante "Approva e invia" è disattivato e spiega il motivo (`send-report` con
  `{ mode: 'status' }`). Senza `REPORT_FROM_EMAIL` avvisa che Resend consegna solo all'indirizzo del proprio account.
- I dati e la logica dei report (`generate-report`) non cambiano.

## Messaggi vocali (migrazione 0019)

La voce diventa testo; l'assistente risponde sempre per iscritto, con le stesse fonti e regole.

- **Attivazione per cliente** in *Impostazioni → Widget e accesso → Messaggi vocali* (default spento), con la durata
  massima (default 60 s, 10–120). Le impostazioni stanno in `wa_clients.widget` (`voice_input`, `voice_max_seconds`).
- **Widget**: pulsante microfono accanto al campo di scrittura (solo se il browser sa registrare e la pagina è https).
  Premi per registrare e premi di nuovo per inviare, oppure tieni premuto e rilascia. Mentre registri vedi il tempo e
  puoi annullare (X o Esc). A fine durata invia da solo. Ci sono messaggi chiari per permesso negato, microfono
  assente, offline e connessione lenta (45 s).
- **Trascrizione lato server** (`supabase/functions/_shared/voice.ts`): OpenAI con la `OPENAI_API_KEY` già presente,
  qualsiasi lingua, riconosciuta automaticamente. Il modello è `whisper-1`, oppure quello del segreto facoltativo
  `TRANSCRIBE_MODEL`. Il testo compare nella chat come messaggio dell'utente e passa per la stessa pipeline.
- **L'audio non viene conservato**: esiste solo in memoria durante la richiesta. In `wa_messages` restano il testo,
  `input_type = 'voice'` e `audio_seconds`.
- **Limiti**, controllati prima di trascrivere:
  - lo stesso limite di messaggi per visitatore all'ora;
  - al massimo il doppio della durata massima in audio per visitatore al minuto (`wa_check_audio_budget`);
  - dimensione e durata massime.
- **Telegram e WhatsApp**: i vocali vengono scaricati, trascritti e trattati come testo. Se l'audio è troppo lungo, la
  trascrizione non riesce, il visitatore supera i limiti o i vocali sono spenti per il cliente, il bot risponde con un
  messaggio cortese che chiede di riprovare o di scrivere.
- **Statistiche**: le conversazioni nel pannello mostrano "Vocale trascritto (N s)". I report contano i messaggi
  vocali e i minuti trascritti (colonna *Vocali* e sezione "Volumi e canali").

## L'assistente conosce il tempo (migrazione 0018)

Le informazioni sul tempo servono all'assistente per scegliere le fonti e ragionare, non per essere ripetute: date e
orari compaiono nella risposta solo quando la cambiano (evento passato, offerta scaduta, informazione vecchia su un tema
che cambia, domanda sulla data).

- **Data e ora di oggi** nel prompt di ogni risposta, con il giorno della settimana, nel fuso del cliente
  (*Impostazioni → Fuso orario*, `wa_clients.timezone`, default `Europe/Rome`). Regole in `_shared/policy.ts`
  (`timeRules`).
- **Date delle pagine** salvate dal crawler (`crawler/dates.py`) in `wa_pages`: pubblicazione e ultima modifica
  dichiarate dal sito (JSON-LD `datePublished`/`dateModified`, metadati `article:published_time`/`modified_time` e
  simili, `<time>` di WordPress, data nell'indirizzo `/2024/04/`, `lastmod` della sitemap, intestazione `Last-Modified`
  se non è solo "adesso"), ciascuna con la sua origine. Se il sito non dichiara nulla, la data più significativa citata
  nel testo viene salvata a parte come **data stimata** (`estimated_date`, con il testo originale). Le date si
  aggiornano a ogni crawl anche per le pagine invariate, senza ricalcolare gli embedding.
- **Ogni fonte arriva al modello con la sua riga "Data:"**. Il modello preferisce le fonti recenti per novità, eventi,
  offerte, prezzi e orari, ignora la data per i contenuti che non invecchiano, confronta con oggi anche le date scritte
  nel testo e non dà per certe le date ambigue.
- **Ricerca**: per le domande sensibili al tempo (`isTimeSensitive` in `_shared/answer.ts`) `wa_hybrid_search` dà un
  leggero vantaggio ai frammenti recenti (fino a +20% sul punteggio, che si attenua in qualche mese); i vecchi restano.
- **Trasparenza**: solo in *Perché ha risposto così* si vedono la data di oggi usata, se la domanda è stata considerata
  legata al tempo e la data di ogni fonte (dichiarata, con l'origine, o stimata).

## "Da vedere" con un solo significato (migrazione 0028)

- **Stesse voci e stesse parole** sulla home e nella Panoramica, calcolate dalla stessa funzione `wa_attention(cliente facoltativo)`. Nell'ordine: assistente non ancora sul sito (nessuna conversazione vera), aggiornamento automatico non riuscito, aggiornamento automatico da verificare, report in bozza, suggerimenti nuovi dal portale, domande senza contenuto trovato (30 giorni), pagine nuove aggiunte dall'aggiornamento automatico, domande rimandate agli uffici **solo quando la stessa domanda si ripete** (almeno 2 volte in 30 giorni; maiuscole, accenti e punteggiatura non contano, `wa_question_key`).
- **Home:** una riga per cliente con le voci in poche parole ("Micro · 2 report in bozza · 1 suggerimento"); il nome porta alla Panoramica, ogni voce direttamente al punto giusto (report, pagina Crawling, suggerimenti, elenco delle domande, installazione). Al massimo 4 clienti per card, poi "Mostra tutti". Le card con qualcosa da vedere hanno il bordo luminoso.
- **Urgenza:** solo "nessuna conversazione: forse non è sul sito" e aggiornamento automatico non riuscito o da verificare hanno il pallino colorato e la parola "Urgente"; il resto ha un pallino tenue. Ogni voce è completa da sola (la frase intera è anche nel suggerimento). L'installazione è dedotta dall'assenza di conversazioni vere, quindi è detta come dubbio; per lo stesso motivo il badge diventa "Pronto, nessuna conversazione".
- **Conteggio in cima alla home:** sempre con due unità ("4 cose da vedere in 2 clienti"); la card dice quanti clienti e quante voci urgenti.
- **Media del grafico:** per un cliente online da meno di 30 giorni si calcola sui giorni dalla prima conversazione ("da quando è online"), non sull'intera finestra mostrata.
- **Pagina Clienti:** una card per cliente, tutte della stessa altezza (nome e stato, dominio, "Da vedere", poi conversazioni, pagine, modello, canali e data di creazione sempre nello stesso posto); su telefono una colonna. I clienti con qualcosa da vedere vengono prima, gli urgenti per primi. Nessuna migrazione in più: usa `wa_attention`.
- **Panoramica in tre livelli:**
  1. *cosa fare*: "Da vedere" (per un assistente mai usato la prima voce è il codice di installazione, con "Copia il codice");
  2. *numeri*: conversazioni, domande e un riquadro unico con le tre quote delle domande (con contenuto trovato, rimandate agli uffici, senza contenuto trovato, sempre al 100% in totale); poi il grafico, con una didascalia che dice esattamente cosa mostra l'asse;
  3. *dettagli*: una sola scheda "Domande dei visitatori" con tre elenchi (più frequenti, senza contenuto trovato, rimandate agli uffici), uno alla volta.
  In fondo, una riga discreta: ultimo aggiornamento dei contenuti, pagine indicizzate e consumi (nascosti quando sono a zero). L'avviso dell'aggiornamento automatico non riuscito o da verificare non si ripete in cima alla Panoramica: è già in "Da vedere".
- **Errori:** ogni parte si carica e fallisce da sola, con "Riprova" (home, "Da vedere", numeri e domande della Panoramica). Un cliente mai usato vede sempre per prima l'installazione, anche se l'elenco non si carica.
- **Aggiornamento automatico in "Da vedere":** data, cosa significa per l'assistente ed "Esegui di nuovo ora", come l'avviso nelle altre schede.
- Date nel formato italiano (04/12/2026); "contenuti" al posto di "base di conoscenza" e "knowledge base"; pulsanti alti almeno 40 px sul telefono.

## Cose da vedere: Panoramica e home (migrazione 0027)

- **Panoramica del cliente**, dall'alto:
  1. il riquadro "Da vedere": domande senza contenuto trovato, domande rimandate agli uffici, report in bozza e suggerimenti nuovi dal portale, ognuno col suo collegamento;
  2. i numeri dei 30 giorni con il confronto sui 30 giorni precedenti;
  3. il grafico con la linea della media (per un assistente attivo da meno di 30 giorni parte dalla prima conversazione; con meno di 3 conversazioni c'è una frase al posto del grafico);
  4. i due elenchi "Domande senza contenuto trovato" e "Rimandate agli uffici": domande uguali unite, ognuna apre la sua conversazione;
  5. le domande più frequenti (le prime 7, poi "Mostra tutti i gruppi"), l'ultimo aggiornamento dei contenuti e i consumi.
- **Codice del widget e configurazione** non sono più nella Panoramica: il codice è in *Impostazioni → Installazione nel sito*. Nella Panoramica compare solo finché l'assistente non ha ancora ricevuto una conversazione vera.
- **"Rimandate agli uffici"** usa la stessa regola delle domande frequenti (`_shared/faq.ts`): la prima risposta dopo la domanda invita a contattare o raggiungere un ufficio, sportello o telefono, e la domanda non è tra quelle senza contenuto. I titoli dei link non contano.
- **Home "Le tue organizzazioni"**: resta la scelta dell'organizzazione anche quando ce n'è una sola. Ogni card mostra il ruolo, il numero di assistenti e i segnali: aggiornamenti automatici da verificare o non riusciti, report in bozza, suggerimenti nuovi dai clienti. "Nuova organizzazione" è un pulsante discreto sotto le card.
- **Database:** funzioni `wa_client_attention(client, giorni)` e `wa_org_signals()` (sola lettura, `security definer`, solo i clienti a cui l'utente ha accesso) e `wa_is_referral(testo)`. Nessuna tabella cambia. Senza la migrazione la Panoramica funziona lo stesso, senza il conteggio delle domande rimandate agli uffici, e la home mostra solo il numero di assistenti.
- **Ruoli in italiano:** Titolare, Amministratore, Collaboratore (prima Owner, Admin).

## Portale cliente (migrazione 0026)

Un portale white label in sola lettura per ogni assistente, da condividere con il cliente: `<APP_URL>/p/<nome>`.

- **WiSiAgent → cliente → Impostazioni → Portale cliente:** attivazione, link, un solo accesso (nome utente e password, anche generata), logo, nome, colore, testo di benvenuto, "Nascondi WiSiAgent", privacy delle conversazioni (complete, anonimizzate, nascoste), anteprima "come lo vede il cliente" ed elenco "Suggerimenti dei clienti" (nuovo, preso in carico, risolto, con nota interna).
- **Report → menu del report → "Pubblica nel portale cliente" / "Rimuovi dal portale":** il cliente vede e scarica solo i report pubblicati. Nessuna email.
- **Il cliente vede:** dashboard con periodo (7, 30, 90 giorni, mese, mese scorso, personalizzato) e confronto col periodo precedente; argomenti e domande frequenti (stesso raggruppamento della home, stessa cache); pollici su e giù con l'elenco delle risposte e la conversazione; domande senza risposta e risposte deboli (pertinenza appena sopra la soglia); "Suggerisci una miglioria"; i propri suggerimenti con lo stato; i report pubblicati. Mai istruzioni, pagine, modello o impostazioni.
- **Cosa vede il cliente:** in apertura una frase da portare ai superiori ("12 domande dei visitatori in 9 conversazioni, tutte con risposta"), poi i riquadri come prove (conversazioni, domande, percentuale con risposta, visitatori). Il **Report** è la seconda scheda; quando ne viene pubblicato uno nuovo, la Panoramica lo annuncia finché il cliente non lo apre o preme "Già visto" (ricordato in questo browser). Periodi: ultimi 30 giorni, questo mese, mese scorso, personalizzato.
- **Conversazioni (seconda scheda, poi Report):** tutte le conversazioni vere del periodo scelto (mai quelle di prova), dalla più recente, 30 alla volta con "Mostra altre", senza limite. Ognuna mostra data e ora, canale, la prima domanda, il numero di messaggi, i pollici su e giù, "senza risposta" e "suggerimento inviato". Filtri rapidi con il loro numero: tutte, con pollice su, con pollice giù, senza risposta, con suggerimento inviato. La ricerca per parola guarda il testo come lo vede il cliente: con "anonimizzate" un nome o un'email nascosti non fanno trovare la conversazione; oltre 400 conversazioni trovate lo dice. Cliccando si apre la conversazione intera con "Suggerisci una miglioria" sulle risposte. Con privacy "nascoste" restano solo data, canale, messaggi e pollici: niente testi, niente ricerca, la conversazione non si apre. Funzione `portal`, modo `conversations`; nessuna migrazione.
- **Da migliorare:** visibile al cliente, ma senza saluti, ringraziamenti e domande fuori tema: stesso filtro delle domande frequenti (regola sui saluti più le domande che il modello ha classificato fuori tema, salvate nella cache come `excluded_ids`; i risultati salvati prima vengono ricalcolati una volta).
- **Pagina di accesso:** "Contatto per assistenza" (email o telefono, testo libero) sotto il pulsante Accedi, con link `mailto:`/`tel:`; avviso "La sessione è scaduta" quando la sessione finisce a portale aperto. Con "Nascondi WiSiAgent" e durante il caricamento nessuna traccia del marchio: titolo "Portale", icona tonda nel colore del cliente (o il suo logo), sfondo senza il bagliore teal/viola; il bagliore dei campi segue il colore del cliente.
- **Errori:** sempre in italiano e con "Riprova", mai codici o nomi della piattaforma. Il testo di un suggerimento resta salvato (per quella risposta, in questa scheda del browser) finché non viene inviato.
- **Telefono:** al posto delle schede un menu "Sezione" sempre visibile; campi a 16px; pulsanti di almeno 40px.
- **Accesso (migrazione 0029):** sempre con nome utente e password, nessuna modalità senza. In Impostazioni → Portale cliente nome utente e password sono sempre visibili in chiaro, con "Copia", e si cambiano scrivendo il nuovo valore e salvando. La password è salvata due volte: l'hash per verificare l'accesso e la copia in chiaro (`wa_portals.password_plain`) per WiSiAgent. La tabella resta chiusa al browser e la legge solo la funzione `portal`, per chi ha accesso al cliente. Nessun limite di lunghezza. Le password impostate prima della 0029 funzionano ancora ma risultano "Da reimpostare" finché non se ne scrive una nuova. Se la migrazione manca, il salvataggio lo dice ("nel database manca la migrazione 0029"). Dopo 5 tentativi sbagliati dallo stesso indirizzo (25 in tutto) la pagina di accesso blocca il modulo per 15 minuti e mostra il "Contatto per assistenza". Una password nuova toglie subito il blocco.
- **Sicurezza:** il portale non legge mai il database. Tutto passa dalla Edge Function `portal` (`verify_jwt = false`, controlla da sola sessione o accesso WiSiAgent). Password con hash PBKDF2-SHA256 (più la copia in chiaro per WiSiAgent, 0029); blocco di 15 minuti dopo 5 tentativi falliti dallo stesso indirizzo (25 in tutto); sessione di 12 ore (nel database solo l'hash del token); una nuova password chiude le sessioni aperte. Sola lettura, tranne l'invio dei suggerimenti. Le conversazioni di prova non compaiono mai.
- **Tabelle nuove:** `wa_portals`, `wa_portal_sessions`, `wa_portal_login_attempts` (solo service role); `wa_portal_reports`, `wa_portal_suggestions` (membri con accesso al cliente). Nessuna tabella esistente modificata.
- **Deploy:** migrazione `0026_client_portal.sql`; `supabase functions deploy portal` e `supabase functions deploy faq` (la cache delle domande frequenti ora è in `_shared/faq-cache.ts`, stesso comportamento); redeploy di Vercel.

## Aspetto preso dal sito (funzione site-style, nessuna migrazione)

Quando si crea un assistente con un sito, WiSiAgent prepara da solo aspetto e testi. Si vede l'anteprima, con la chat
chiusa e aperta. Nello stesso riquadro si cambia tutto:

- colore, tra quelli del sito o scelto a mano con selettore o codice esadecimale;
- stile della chat chiusa;
- logo: quelli del sito o uno caricato, con zoom, posizione (trascinando o con le frecce), forma e fondo;
- nome, benvenuto e domande.

"Ripristina proposta" torna ai valori presi dal sito. Per gli assistenti esistenti, "Riprendi stile dal sito" in Aspetto
apre lo stesso riquadro.

- **Server** (`functions/site-style`, `_shared/site-style.ts`). Ogni lettura passa da `_shared/net.ts`: solo https
  pubblici, reti private bloccate anche nei redirect, limiti di tempo e dimensione.
  - Legge la home e fino a 6 fogli di stile: prima quelli del tema, poi i plugin, mai le librerie dei CDN.
  - Raccoglie i colori da pulsanti, barra, variabili del tema e dal resto del sito: titoli, link, icone, fasce,
    sezioni, piè di pagina, stili in linea, SVG.
  - Conta solo le regole usate davvero nella pagina e salta cookie, social, WhatsApp, pubblicità, widget di altri e i
    colori predefiniti di framework e temi (Bootstrap, Elementor, Divi, Astra, WordPress).
  - Se la home non ha un colore vero, legge una o due pagine interne del menu. Come ultima possibilità manda le
    immagini principali, di cui il browser prende i colori dominanti.
  - Fa scrivere i testi nella lingua del sito al modello veloce del cliente.
  - Limite: 20 richieste all'ora per assistente.
- **Browser** (`src/lib/siteStyle.js`).
  - **Colore:** pulsanti, poi tema, barra e logo. Se il logo ha una versione più viva della stessa tinta, vince il
    logo. Senza colore vero si passa al resto del sito, alle altre versioni del logo, all'icona e alle immagini; il
    nero solo per un sito davvero in bianco e nero. Le opzioni sono sempre da 4 a 6, ben distinte, e quando il sito
    ne ha poche si completano con sfumature armoniose, indicate come suggerimenti.
  - **Logo:** ogni logo viene misurato (disegno visibile, colori, bianco o in parte bianco, fondo) e composto in
    un'immagine: il disegno centrato con margine uniforme in cerchio (solo i disegni tondeggianti), quadrato
    arrotondato o riquadro largo. Un logo bianco ha dietro il colore scelto, o un fondo scuro se il bianco non vi si
    legge. L'anteprima mostra la stessa immagine che si salva in `wa-avatars`.
- **Widget:** `header_avatar.shape` (`circle`, `square` o `wide`) indica un'immagine già composta, disegnata così com'è.
  Il logo largo occupa al massimo il 30% dell'intestazione. Il nome va a capo e rimpicciolisce invece di troncarsi.
- **Cosa resta di chi usa l'app:** `widget.site_style.applied` ricorda i valori presi dal sito. Un campo cambiato a
  mano non viene mai sovrascritto.

## Kit del marchio: chat, report e portale (migrazione 0039)

I loghi e i colori trovati sul sito alla creazione di un assistente (e con "Riprendi stile dal sito") si salvano con
l'assistente in `wa_clients.brand_kit`, insieme a quelli caricati a mano in chat, report o portale. I loghi sono copie PNG
nel bucket `wa-avatars`. Così compaiono tra le scelte di tutti e tre i posti, senza rileggere il sito.

- **Un solo componente** (`src/components/BrandPicker.jsx`) in Aspetto, nel report e nel portale:
  - colori con la loro fonte e "Scegli il tuo colore";
  - loghi, con "Carica" per aggiungerne uno;
  - regolazioni del logo: zoom, posizione, forma e fondo.

  Le anteprime cambiano subito: copertina e pagina interna per il report, schermata principale per il portale. Si
  salva solo con "Salva".
- **Ogni posto ha la sua immagine**, composta dal logo del kit (`src/lib/brandKit.js`):
  - chat: `widget.header_avatar` (con `.look`);
  - report: `report_brand.color` e il logo con ruolo "client";
  - portale: `wa_portals.settings` (`color`, `logo_url`, `look`).

  Nel report e nel portale la forma predefinita è larga per le scritte e quadrata per il resto, ad alta risoluzione per
  la stampa. Il report usa lo stesso logo della chat; se la chat usa un'icona, il report prende il logo completo del sito.
- **Fondo del logo:**
  - un logo normale nel report non ha fondo; nel portale sta su un fondo bianco, così si legge anche nel tema scuro;
  - un logo bianco ha dietro il colore scelto, oppure un fondo scuro se il bianco non vi si legge.
- **Segue l'assistente:**
  - con `report_brand.follow` o `settings.follow`, report e portale prendono colore e logo della chat a ogni salvataggio;
  - il portale, finché segue, usa `brand_kit.portal`;
  - una modifica a mano li rende "Personalizzati", e "Usa lo stesso aspetto dell'assistente" li fa tornare a seguire;
  - i nuovi assistenti nascono con report e portale che seguono;
  - quelli esistenti non hanno `follow` e non cambiano da soli.
- **Assistenti già esistenti:** la prima volta che si apre Aspetto, Report o Portale di un assistente con un sito e
  senza suggerimenti, il sito si legge in secondo piano (solo loghi e colori, senza testi scritti dall'IA) e una volta
  sola: l'esito, anche se fallito, resta in `brand_kit.site`. Logo, colori e testi in uso non cambiano: quelli trovati
  compaiono sotto "Trovati sul sito" e si applicano solo se scelti e salvati.
- **"Aggiorna dal sito"** è l'unico pulsante per il sito, in Aspetto, nel report e nel portale (ha preso il posto di
  "Riprendi stile dal sito"):
  - rilegge il sito e aggiunge le novità ai suggerimenti, senza doppioni, senza togliere i loghi e i colori caricati a
    mano o in uso;
  - lascia scegliere cosa applicare e dove (chat, report, portale); senza spunte salva solo i suggerimenti;
  - senza un sito chiede l'indirizzo, che resta in `brand_kit.url` (l'indirizzo del crawler non cambia);
  - se il sito non si legge lo dice in breve, e il resto funziona come prima.
- **Email delle prenotazioni:** usano l'aspetto del report, quindi seguono la stessa logica.
- **Colori molto chiari:** nel PDF e nelle email vengono scuriti quanto basta per barre e filetti (contrasto 1,5:1 col
  bianco), e il testo resta nero. I report già generati non cambiano.

## Shopify: i prodotti del negozio in chat (nessuna migrazione)

Integrazioni › Shopify. L'assistente cerca nei prodotti del negozio e li mostra in chat come schede (foto, nome, prezzo,
disponibilità, varianti, pulsante «Vedi il prodotto»). Su Telegram, WhatsApp e gli altri canali senza schede arrivano
come testo con il link.

- **Collegamento** (percorso guidato, vedi «Percorso guidato» qui sotto): quattro passi nel pannello di Shopify e nel
  Dev Dashboard, poi in WiSiAgent 5) Client ID e Client secret (Dev Dashboard › Apps › la tua app › Settings ›
  Credentials), 6) cosa può fare, 7) la prova: almeno un prodotto in vendita, altrimenti spiega come pubblicarlo.
  Passata la prova la ricerca si accende (`src/pages/client/integrations/shopify.jsx`).
- **In vendita = pubblicato sul Negozio online** (`publishedAt`, con il solo `read_products`), non «ha un indirizzo»:
  `onlineStoreUrl` resta vuoto finché il negozio è protetto da password (tutti i negozi di prova). Senza indirizzo, la
  pagina del prodotto è `https://<dominio del negozio>/products/<handle>`. La stessa regola (`sellable` in
  `commerce/types.ts`) vale per la chat, «Prova una ricerca» e la verifica. Il negozio protetto da password è solo un
  avviso per il titolare.
- **Ricerca** (`commerce/terms.ts`): le domande generiche («cosa vendete?») danno il catalogo; le parole diventano radici
  con sinonimi («maglia» trova «Maglietta», «felpe» trova «Felpa», «t-shirt» le magliette). Se la ricerca di Shopify
  trova poco, le stesse parole si cercano tra gli ultimi 50 prodotti; se non c'è niente, l'assistente lo dice e propone
  un'alternativa vera del negozio. Con un negozio collegato, prodotti e prezzi vengono solo dal negozio e l'assistente
  cerca sempre prima di rispondere; i contenuti del sito servono per il resto.
- **Metodo di Shopify** (dal 1° gennaio 2026 le app personalizzate si creano nel Dev Dashboard): il titolare crea
  un'app sul proprio negozio, le dà solo `read_products`, la rilascia e la installa. Il server scambia Client ID e
  Client secret con un token di 24 ore (client credentials grant) e lo tiene solo in memoria. Chi ha ancora un'app
  personalizzata creata prima del 2026 può incollare il suo token Admin API (`shpat_…`). API GraphQL Admin, versione
  in `SHOPIFY_API_VERSION` (default `2026-10`).
- **Credenziali:** cifrate in `wa_action_secrets` (`client_secret` o `access_token`); non tornano mai al browser.
- **Prezzi veri:** `shopify_search` legge il negozio in quel momento e dà al modello pochi candidati;
  `shopify_show` rilegge i prodotti scelti e crea le schede (al massimo 1–4, di default 3). Se Shopify non risponde,
  l'assistente lo dice e non dà prezzi né disponibilità. Si mostrano solo i prodotti attivi e in vendita sul negozio
  online; gli esauriti solo se il titolare lo sceglie.
- **Registro:** ogni ricerca e ogni gruppo di schede mostrate finisce in `wa_action_runs` (kind `shopify`), visibile in
  fondo alla pagina. Le conversazioni della scheda Prova non vengono registrate, ma le ricerche sono vere. Limiti: 40
  ricerche al minuto per assistente e 24 per conversazione ogni 10 minuti.
- **Acquisti in chat** (interruttore nelle impostazioni, `capabilities.cart`; migrazione 0043, tabella `wa_carts`):
  - nel widget e nella pagina chat le schede si scorrono di lato; toccandone una si apre il dettaglio nella chat (foto,
    descrizione breve, taglia, colore, quantità, «Aggiungi al carrello»). Le varianti esaurite si vedono barrate.
  - il carrello è in alto nella chat con il numero di articoli: quantità, togli, totale («spedizione e tasse alla
    cassa»). È sul server, trovato da un codice casuale salvato nel browser (`wa-cart-<slug>`): resta se il cliente
    ricarica o torna più tardi. Su Telegram e WhatsApp è legato alla conversazione.
  - a parole: strumento `shopify_cart` (add, set, remove, view, checkout, clear). Il carrello attuale è nel prompt, così
    «togli la felpa» funziona subito; taglia e colore mancanti si chiedono, mai scelti dall'assistente.
  - «Vai alla cassa»: prezzi e disponibilità riletti dal negozio; se qualcosa è cambiato lo si dice e non si apre niente.
    Poi il **cart permalink** di Shopify (`https://<negozio>.myshopify.com/cart/<variante>:<quantità>,…`, verificato su
    shopify.dev): apre la cassa con il carrello pronto, senza nuovi permessi. Carte, indirizzi e pagamenti restano a
    Shopify. Su Telegram e WhatsApp arriva come testo con il link.
  - nel registro: «Carrello alla cassa» (operation `checkout`) con righe e totale.
  - negozio con password: il permalink non la supera. Per provare: inserire prima la password del negozio nello stesso
    browser, poi il gateway di prova di Shopify (Impostazioni › Pagamenti, «Bogus»), carta `1`.
- **Stato degli ordini** (interruttore nelle impostazioni, spento all'inizio, `capabilities.orders`; migrazione 0044,
  tabella `wa_order_checks`; `commerce/orders.ts`):
  - strumento `shopify_order` senza dati personali: mostra nella chat un riquadro sicuro (blocco `order_form`). Email,
    numero d'ordine e codice vanno solo alla funzione chat (modalità `order`), mai in un messaggio né al modello; con
    la funzione accesa, rag.ts nasconde al modello anche email, numeri d'ordine e codici scritti in chat.
  - se email e numero sono dello stesso ordine parte un codice di 6 cifre (10 minuti, 5 tentativi; 3 invii per
    conversazione in 15 minuti, 3 per email l'ora, 60 per assistente l'ora) con nome e aspetto del cliente. La risposta
    è sempre la stessa: se non c'è corrispondenza si salva comunque una verifica impossibile da superare.
  - verificato: nella conversazione resta solo il riferimento (`order_ref`); la scheda (stato in parole semplici,
    prodotti, totale, data, corriere, «Segui il pacco») si rilegge da Shopify per 30 minuti, poi serve una nuova
    verifica. Niente indirizzo, pagamento o email. Nel registro: «codice chiesto» / «ordine mostrato», senza dati.
  - permessi (shopify.dev): `read_orders` (ultimi 60 giorni), `read_all_orders` facoltativo per i più vecchi (per le
    app del proprio negozio senza approvazione), dati protetti dei clienti per l'email dell'ordine (livello 1 e campo
    email del livello 2; per le app del Dev Dashboard concessi subito, ma solo sui piani che li includono). Il percorso
    guidato nelle impostazioni spiega come aggiungerli e li controlla (`actions`, `shop_orders_check`).
  - Telegram e WhatsApp: l'assistente rimanda alla chat sul sito (`/c/<slug>`) o ai contatti.
- **Struttura** (`supabase/functions/_shared/actions/commerce/`): `types.ts` (prodotto, `ShopProvider`, capacità),
  `action.ts` (strumenti, prompt, schede, registro), `cart.ts` (il carrello, uguale per ogni piattaforma),
  `providers.ts` (le piattaforme per kind), `shopify.ts` (il fornitore, con `cartUrl`). WooCommerce sarà un altro
  fornitore con il suo `cartUrl`; lo stato degli ordini (`orderStatus`) resta «In arrivo».

## Webhook e API personalizzata (migrazione 0038)

Due integrazioni nel gruppo Azioni, costruite sul sistema della 0036.

- **Webhook** (`wa_actions` kind `webhook`, `config.endpoints`). Eventi: `contact.created`, `booking.created`,
  `booking.rescheduled`, `booking.cancelled`, `conversation.started`, `question.unanswered`, `handoff.requested`.
  - Partono in background (`EdgeRuntime.waitUntil`), quindi la chat non aspetta mai: 8 s di attesa massima e al
    massimo 1000 eventi all'ora per assistente.
  - Ogni messaggio è firmato con lo schema Standard Webhooks (`webhook-id`, `webhook-timestamp`, `webhook-signature`).
    La chiave `sign_<id>` sta in `wa_action_secrets` e si vede una volta sola.
  - Storico in `wa_webhook_deliveries`, conservato 30 giorni. Se un invio fallisce si riprova dopo 1, 5, 30 minuti,
    2 e 6 ore, con il job `wa_webhook_retries` che chiama `actions` in mode `webhook_retry`. C'è anche "Invia di
    nuovo", che rimanda lo stesso `id`.
  - Nella scheda Prova gli eventi restano "simulati": vengono registrati ma non inviati.
- **API personalizzata** (`wa_actions` kind `api`, `config.items`). Ogni azione è un tool `api_<id>`.
  - "Solo lettura" parte subito. "Modifica qualcosa" passa sempre dal riepilogo con Conferma (`wa_action_runs`,
    con claim atomico: nessuna doppia operazione). In Prova le modifiche sono simulate.
  - La credenziale `auth_<id>` è cifrata e non torna mai al browser. Viene tolta anche dalle risposte che la ripetono.
  - L'assistente vede solo le parti scelte dal titolare, presentate come dati e non come istruzioni.
  - Limiti: 10 s, 256 KB, 30 chiamate al minuto per assistente e 12 per conversazione ogni 10 minuti.
  - **Creazione, un passo alla volta** (`src/pages/client/integrations/api.jsx`): 1. Cosa deve fare (nome, quando
    usarla, legge o modifica); 2. Collega (indirizzo e "Collega": i posti vuoti `{{…}}` diventano domande per il
    cliente con un valore di esempio, un valore già dentro l'indirizzo viene proposto come posto vuoto, il campo
    della chiave compare solo se il sistema la chiede; un'azione che modifica mostra cosa invierebbe e chiede
    conferma, oppure salta la prova); 3. Cosa può vedere il cliente (spunte con nome, valore ed esempio di risposta
    aggiornato a ogni spunta, funzione `actions` mode `api_says`; "Salva e attiva"). Metodo, nomi tecnici e tipi
    stanno in "Avanzate". Le azioni salvate si aprono nello stesso formato e, se di sola lettura, si ricollegano
    da sole con i loro valori di esempio.
  - Un'azione di lettura si attiva solo dopo un collegamento riuscito e con almeno un'informazione spuntata.
    Dopo la prima prova sono già spuntate le informazioni utili (stato, tracking, date…), mai quelle personali
    o riservate (email, telefono, indirizzo, nomi, ID, note interne, chiavi).
  - **Incolla e ci pensiamo noi**: un esempio di chiamata o un pezzo di documentazione e cosa deve fare
    l'assistente; mode `api_draft` compila la procedura con il modello dell'assistente. Le chiavi vengono tolte
    nel browser prima dell'invio (e di nuovo sul server) e finiscono solo tra le credenziali cifrate.
  - **In cima alla pagina** (`src/components/integrations/ApiOverview.jsx`, anche nella guida pubblica): per chi è, cosa
    permette, quali dati si scambiano, tipi di accesso, cosa non fa (nessun login e nessuna verifica dell'identità del
    cliente: niente dati personali o riservati) e requisiti tecnici. Riporta i limiti del codice: se cambiano, va aggiornata.
  - **"Collegato"** compare solo dopo una risposta vera e valida (`tested_at` dell'azione): prova riuscita, "Verifica
    collegamento" o una chiamata riuscita in una chat vera. Una pagina web, un errore dentro la risposta o, per le
    letture, una risposta senza informazioni in JSON non contano. Se la chiamata cambia, torna "Da verificare".
  - Spuntando un dato che sembra personale compare un avviso con questo limite.
  - In chat, se un'informazione non è disponibile o non è spuntata, l'assistente dice che non riesce a recuperarla
    e propone di lasciare un recapito, senza parlare di ID, sistemi o risposte vuote. Il motivo vero va nel
    registro delle chiamate e, nella scheda Prova, in "Perché ha risposto così" (`retrieval.tools[].detail`).
- **Video delle guide**: in cima a ogni guida c'è lo spazio per un tutorial 16:9 con i comandi del browser (pausa,
  schermo intero), senza avvio automatico. File in `public/guide/<chiave>.mp4` (API personalizzata:
  `public/guide/api-personalizzata.mp4`; le altre: `sito`, `pagina-chat`, `telegram`, `whatsapp`, `google-calendar`,
  `webhook`). Finché il file non c'è lo spazio non compare.
- **Rete** (`_shared/net.ts`): solo https pubblici, sulle porte 443 o 8443. Il nome viene risolto e rifiutato se
  punta a reti private, loopback, link-local o metadata. Lo stesso controllo vale a ogni redirect, fino a 3.
- **Errori**: il cliente riceve un messaggio generico e la proposta di lasciare un recapito. Il dettaglio va nel
  registro e nell'email al titolare.

## Integrazioni (migrazione 0037)

Ogni assistente ha una sezione **Integrazioni**, separata dalle Impostazioni: tutto quello che lo collega al mondo esterno. Le Impostazioni tengono solo l'assistente stesso (cosa sa, come parla, come appare, lingue, voce, report).

- **Catalogo:** schede con icona, nome, a cosa serve e stato (Collegato, Da collegare, In arrivo). Canali: Sul tuo sito, Pagina chat, Telegram, WhatsApp; Instagram e Messenger hanno la loro scheda solo dove sono già accesi (usano l'app Meta di WhatsApp), altrimenti "In arrivo" come Email. Azioni: Google Calendar, webhook, API personalizzata, Shopify; WooCommerce, Stripe, rimborsi, file e foto "In arrivo".
- **Percorso guidato (migrazione 0042):** ogni pagina è uguale per tutte le integrazioni (`src/components/integrations/Flow.jsx`). Prima una spiegazione breve e «Inizia»; poi un passo alla volta («Passo 2 di 5», una cosa da fare, un pulsante principale, «Indietro»). I passi fuori da WiSiAgent dicono in che sito si va, con il pulsante che lo apre e il disegno di dove cliccare, e finiscono con «L'ho fatto»; quelli in WiSiAgent controllano da soli e vanno avanti solo se è tutto giusto. L'ultimo passo è una prova vera che deve riuscire (il sito ha il codice, il bot ha ricevuto un messaggio, il calendario accetta un evento, è arrivato un evento vero al webhook, l'API risponde, il negozio ha prodotti in vendita): solo allora si accende tutto, senza «Salva» da ricordare. Dove si è arrivati sta in `wa_clients.integration_setup` (senza la migrazione, solo nel browser): chi esce a metà riparte da lì, e il catalogo scrive «Da completare: passo 3 di 5» con «Continua». A collegamento finito: stato e «Verifica di nuovo», Impostazioni, registro, problemi frequenti, i passaggi da rileggere, Scollega. I collegamenti fatti prima valgono come finiti: lo decidono i loro dati, non la colonna nuova.
- **Formato comune:** ogni integrazione è una voce di `INTEGRATIONS` in `src/lib/integrations/index.jsx` (testi, passaggi, verifiche, problemi frequenti, dati che il cliente può rimandare); ogni passo è `site` (fuori da WiSiAgent), `slot` (un pezzo interattivo del model) o `final` (la prova). La pagina dell'app aggiunge le parti interattive con un "model" in `src/pages/client/Integrations.jsx` o in `src/pages/client/integrations/` (`flow`, `run`/`finalRun`, `finish`, impostazioni, `disconnect`). Disegni: `src/components/integrations/Art.jsx`; percorso: `Flow.jsx`; parti piccole: `Guide.jsx`. Aggiungere un'integrazione = una voce nuova più, se serve, il suo model.
- **Verifiche:** sito (la funzione legge la pagina, solo sui domini dell'assistente, e cerca il codice con il suo slug); Telegram (token, webhook collegato a questo assistente, errori di consegna nelle ultime 24 ore) con il pulsante "Collega il bot", che registra il webhook come faceva il comando del README; WhatsApp (ID del numero e token con Meta); Google Calendar (lettura e scrittura, funzione `actions`).
- **Manda la guida al cliente:** crea un link `/guida/<token>` (tabella `wa_guide_links`) con lo stesso percorso, nello stesso ordine e un passo alla volta (il modulo per rimandare i dati è uno dei passi), i dati da copiare, senza accesso all'account e senza il marchio della piattaforma. Il cliente può rimandare quello che serve (ID del calendario, token del bot, ID del numero e token) o dire che ha finito: chi gestisce l'assistente lo vede nella pagina dell'integrazione e decide se usarlo ("Usa questi dati"). Il link si disattiva quando vuoi.
- **Dati:** non cambia niente. Canali e token restano in `wa_clients` (`channels`, `telegram_bot_token`, `whatsapp_*`, `allowed_domains`), le prenotazioni in `wa_actions`. Il primo token salvato accende il canale, come faceva la casella in Impostazioni. I vecchi link (`/settings#installazione`, `/settings/actions`) portano alla pagina nuova.
- **Deploy:** migrazione `0037_guide_links.sql`; `supabase functions deploy guide --no-verify-jwt` e `supabase functions deploy actions` (link nelle email delle prenotazioni); redeploy di Vercel.

## Azioni: l'assistente fa operazioni (migrazione 0036)

Oltre a rispondere, l'assistente può fare operazioni concrete durante la conversazione, con il tool calling del modello (Claude, OpenAI e compatibili, Gemini: `_shared/common.ts`). Il sistema è generico (`supabase/functions/_shared/actions/`): ogni azione porta i suoi strumenti, la sua parte di prompt e la sua esecuzione, e riusa tutto il resto. Oggi c'è la prima: **prenotazioni con Google Calendar**. Webhook e API, Shopify/WooCommerce, Stripe, rimborsi con approvazione, file e foto si aggiungono come nuove voci di `ACTIONS` in `actions/index.ts`.

- **Dove:** Integrazioni › Google Calendar di ogni assistente: guida, attiva, configura, disattiva; sotto, i prossimi appuntamenti (con "Cancella") e il registro di tutte le operazioni.
- **Conferma esplicita:** uno strumento non cambia mai niente da solo. Prepara una richiesta (`wa_action_runs`, stato `pending`, scade dopo 30 minuti) e il visitatore vede un riquadro con Conferma / Annulla; su Telegram e WhatsApp lo stesso riepilogo arriva come testo e basta rispondere «sì» o «no» (`yesNo` in `actions/index.ts`).
- **Niente operazioni doppie:** il passaggio `pending → running` è un solo UPDATE atomico (doppio clic o «sì» ripetuto non eseguono due volte); la stessa richiesta due volte nella stessa conversazione riusa la stessa riga (`idem_key`); per le prenotazioni un vincolo di esclusione su `wa_bookings` rifiuta due appuntamenti sovrapposti (pausa compresa) anche se due visitatori confermano nello stesso istante, e prima di prenotare la disponibilità viene ricontrollata sul calendario.
- **Credenziali:** quelle dei servizi esterni delle azioni future vanno in `wa_action_secrets`, cifrate AES-GCM con il segreto `ACTIONS_SECRET_KEY` (modi `set_secret` / `delete_secret` della funzione `actions`); nessuna policy RLS, il browser non le legge mai. Le prenotazioni non ne hanno bisogno: il calendario è condiviso con l'account di servizio della piattaforma.
- **Errori:** il visitatore non vede mai dettagli tecnici. L'assistente si scusa e propone di lasciare nome e recapito (strumento `leave_contact`, finisce nel registro e arriva per email); il dettaglio tecnico va nel registro e al titolare.
- **Messaggi ricchi:** `wa_messages.blocks` (scelte rapide, schede, riquadro di conferma) disegnati da `widget/chat-ui.js`, testo numerato sui canali senza pulsanti (`actions/blocks.ts`). Nelle Conversazioni dell'app si vede cosa ha visto il visitatore.
- **Riepilogo sempre visibile, mai pulsanti inventati:** sul widget, sulla pagina chat e nella Prova gli orari liberi sono pulsanti e prima di ogni operazione compare la scheda di riepilogo (servizio, data e ora, nome, recapito) con Conferma e Annulla. Se l'assistente parla di una richiesta che aspetta ancora conferma, la scheda viene rimessa sotto la sua risposta (`pendingConfirmBlock`; la copia più vecchia si nasconde). Dopo la conferma la scheda diventa la ricevuta: "Confermato", il codice e i pulsanti Sposta e Cancella, che scrivono per il visitatore «Vorrei spostare/cancellare la prenotazione CODICE» (nella Prova, dove la prenotazione è simulata, solo stato e codice). Le istruzioni del modello cambiano per canale (`actionRules`): su Telegram e WhatsApp non esistono pulsanti, il riepilogo completo arriva come testo con «rispondi sì o no». Le frasi che invitano a premere qualcosa che non c'è vengono tolte dalla risposta, anche mentre arriva (`buttonTalkFilter`, `stripButtonTalk`). Nella Prova, scegliendo Telegram o WhatsApp, si vede il testo esatto che riceverebbe il cliente. «Sì» scritto a mano funziona ovunque, anche «sì grazie mille», «ok perfetto», «va bene».
- **Prenotazioni:** servizi con durata (e prezzo facoltativo), orari per giorno (fino a tre fasce), pausa tra appuntamenti, anticipo minimo, giorni prenotabili, intervallo tra gli orari proposti, giorni di chiusura, recapito da chiedere (telefono, email o uno dei due), email per le notifiche. Orari liberi = orari di apertura − eventi del calendario non segnati "Disponibile" − prenotazioni già prese, nel fuso orario dell'attività (ora legale compresa: un orario che non esiste non viene proposto). L'assistente controlla, propone, prenota, sposta e cancella; per spostare o cancellare servono il codice della prenotazione e il recapito usato (o la stessa conversazione). Conferma in chat con codice, email al cliente se ha lasciato un'email e Resend è configurato, notifica al titolare (`notify_email`, altrimenti l'email di escalation).
- **Email a nome dell'attività (white label, `actions/mail.ts`):** conferma, spostamento e cancellazione al cliente (anche quando cancella il titolare dall'app) e notifiche al titolare partono come "Nome dell'attività" <indirizzo della piattaforma> (`REPORT_FROM_EMAIL`, solo l'indirizzo). Logo e colore dell'attività (`report_brand.logo_url`/`logos`, colore di `report_brand` o del widget), iniziale su fondo colorato se manca il logo, colori del testo scelti per restare leggibili; nessun nome, logo, footer o link della piattaforma. Le risposte del cliente vanno a `config.mail.reply_to` (altrimenti all'email per le notifiche, poi a quella di escalation); le risposte del titolare a una notifica vanno al cliente se ha lasciato un'email. Il pulsante verso l'app compare solo a chi ha un account nell'organizzazione (`wa_org_members.email`). Al cliente: servizio, data, ora, codice, come spostare o cancellare, file `.ics` (aggiornato a ogni spostamento, di annullamento alla cancellazione). Nome del mittente ed email per le risposte si cambiano in Integrazioni › Google Calendar, con anteprima e "Invia una prova" (modi `mail_preview` e `mail_test` della funzione `actions`). Dominio del cliente: non ancora sviluppato; `senderFor()` è il solo punto che sceglie l'indirizzo e `config.mail.sender` è riservato a quel caso.
- **Prova:** nella scheda Prova gli orari sono veri, le operazioni sono simulate (niente nel calendario, niente nel registro).
- **Piani:** incluse da Starter in su (`src/lib/plans.js`), ma nessun blocco di piano è attivo. Le prenotazioni sono attive: `SOON.bookings` è `false`.
- **Compatibilità:** solo tabelle nuove (`wa_actions`, `wa_action_secrets`, `wa_action_runs`, `wa_bookings`) e una colonna facoltativa `wa_messages.blocks`. Gli assistenti senza azioni attive rispondono esattamente come prima (nessuno strumento, stesso prompt). Se la migrazione manca, chat e canali funzionano come prima.
- **Configurazione Google (una volta per la piattaforma):** progetto Google Cloud → abilita **Google Calendar API** → crea un **account di servizio** (nessun ruolo serve) → Chiavi → Aggiungi chiave → JSON. Il file scaricato va nel segreto `GOOGLE_SERVICE_ACCOUNT_JSON` (il JSON così com'è o in base64). Ogni titolare condivide poi il suo calendario con l'indirizzo dell'account di servizio (lo vede in Impostazioni › Azioni) con "Apportare modifiche agli eventi" e preme "Verifica collegamento".
- **Deploy:** migrazione `0036_actions.sql`; `supabase secrets set GOOGLE_SERVICE_ACCOUNT_JSON=… ACTIONS_SECRET_KEY=…`; `supabase functions deploy actions`, `chat`, `telegram-webhook --no-verify-jwt`, `whatsapp-webhook --no-verify-jwt`; redeploy di Vercel (app e widget).

## Più siti per cliente: le fonti (migrazione 0033)

- **Fonti**: un cliente può avere più siti, sottodomini o sezioni (es. `https://www.esempio.ch/blog`), ognuno con il
  proprio indirizzo e le proprie regole di esclusione. Il sito principale (Impostazioni, `wa_clients.domain`, con le regole
  include/exclude del cliente) è sempre la prima fonte; le altre sono in `wa_clients.crawl_sources`.
- **Appartenenza**: una pagina appartiene alla fonte con lo stesso host e il percorso più lungo che la contiene; quelle che
  non corrispondono a nessuna fonte aggiunta sono del sito principale, quindi le pagine esistenti ne fanno parte da sole.
  La stessa regola è in `src/lib/sources.js` e in `crawler/main.py` (`client_sources`, `source_of`).
- **Pagina Crawling**: "+ Aggiungi un sito" (indirizzo, nome, esclusioni) salva la fonte e ne cerca le pagine; nel passo 1
  si sceglie quale fonte cercare. La ricerca restituisce solo le pagine di quella fonte e preseleziona solo quelle nuove o
  modificate. La scheda "Fonti" mostra quante pagine ha ogni sito e permette di togliere una fonte aggiunta con tutte le sue
  pagine, dopo una conferma con il numero. "Pagine indicizzate" mostra il sito di ogni pagina con un filtro per sito;
  "Novità dall'ultimo aggiornamento" dice da quale sito viene ogni pagina nuova.
- **"Cerca di nuovo"** non cancella nulla: la ricerca non scrive nel database, sostituisce solo l'elenco mostrato. Le pagine
  già indicizzate restano (anche quelle che la nuova ricerca non trova), si aggiungono solo quelle che si avviano, senza
  duplicati (una riga per indirizzo normalizzato), e le pagine escluse a mano restano escluse (né selezionabili né indicizzate).
- **Aggiornamento automatico**: controlla tutte le fonti, una dopo l'altra, ognuna come esecuzione propria
  (`wa_crawl_jobs.source_url`, mostrato nello storico) con le sue regole e le stesse protezioni: un sito che non risponde
  è "da verificare" e nulla delle sue pagine viene toccato, gli altri siti vanno avanti. L'esito del cliente è il peggiore
  delle fonti, con il motivo per sito.

## Ricrawl periodico robusto (migrazione 0025)

- **Frequenza per cliente:** spenta, giornaliera, settimanale o mensile (Impostazioni → Crawling). I clienti nuovi
  partono da settimanale; quelli esistenti non cambiano. Parte nella finestra notturna (`RECRAWL_WINDOW`).
  "Esegui ora" resta disponibile.
- **Pagine escluse:** "Elimina e non reindicizzare più" (Pagine indicizzate, Novità) toglie la pagina e i suoi
  chunk e scrive l'URL in `wa_crawl_exclusions`. Il crawler non la richiede più in nessun ricrawl, crawling o
  `/crawl` manuale. Nella scelta delle pagine appare come "Esclusa a mano" e non è selezionabile. Le pagine
  escluse dalle regole del cliente restano escluse come prima. Nella pagina Crawling, "Pagine escluse" ha
  "Ripristina" e "Ripristina e indicizza ora".
- **Pagine nuove:** ogni ricrawl parte da home, sitemap e pagine note e segue i link interni, rispettando regole
  ed esclusioni. Le pagine nuove entrano da sole nella base di conoscenza con `wa_pages.auto_added_at`.
  Compaiono in "Novità dall'ultimo aggiornamento" (pagina Crawling e Panoramica), con la data e l'azione rapida
  "Elimina e non reindicizzare più". "Segna come viste" imposta `wa_clients.news_seen_at` e azzera il contatore.
- **Pagine sparite:** escono solo dopo un 404/410 confermato (seconda richiesta indipendente) in due ricrawl di
  fila. Il primo imposta `wa_pages.gone_checks = 1` e tiene il contenuto. Qualsiasi altra risposta azzera il
  contatore. Un errore di altro tipo tiene l'ultimo contenuto valido.
- **Protezione dai guasti:** prima di scrivere qualsiasi cosa il ricrawl legge un campione di 10 pagine già
  indicizzate. L'esecuzione si ferma come `review` ("da verificare") senza toccare la base di conoscenza se:
  - più della metà del campione non è leggibile;
  - il sito non risponde e non ha sitemap (zero pagine);
  - dopo 20 pagine gli errori superano il 50%;
  - alla fine gli errori sono più del 50%, oppure nessuna pagina è stata letta.

  Anche più del 50% delle pagine indicizzate sparite in una volta porta a "da verificare", senza rimozioni.
  L'avviso compare in testa a tutte le pagine del cliente, nello storico e nelle impostazioni.
- **Ultimo aggiornamento dei contenuti:** `wa_clients.last_crawl_at` (solo esecuzioni riuscite) è mostrato nella
  Panoramica. Nei report è in `content.knowledge` / `stats.content_updated_at`, sulla copertina del PDF e nel
  testo.
- **Storico:** per ogni esecuzione mostra nuove, aggiornate, invariate, rimosse, errori e durata. Sotto, il
  dettaglio: URL trovati, pagine non trovate in attesa di conferma, motivo dello stato "da verificare".

## Pagina Crawling come flusso unico

- **Ordine della pagina:**
  - "Crawling", il flusso operativo, che sostituisce "Scopri & crawla";
  - "Pagine indicizzate";
  - storico delle esecuzioni;
  - regole include/exclude.
- **Barra dei passi:** 1 Trova le pagine → 2 Scegli le pagine → 3 Avvia il crawling → 4 Risultato. Il passo attuale
  è evidenziato, quelli fatti sono spuntati.
- **Passo 1:** ricerca delle pagine con l'avanzamento in tempo reale e le regole attive in un riquadro compatto.
- **Passo 2:** filtri e selezione veloce: tutte, nessuna, solo nuove, solo modificate (secondo la data delle sitemap
  rispetto all'ultimo crawling), per sezione del sito.
- **Barra d'azione:** fissa in basso, con il riepilogo (nuove, modificate, già aggiornate, tempo stimato) e
  "Avvia il crawling di N pagine". È disattivata con il motivo quando non si può avviare, e chiede una conferma
  leggera sopra le 300 pagine.
- **Durante il crawling:** in cima un pannello con:
  - percentuale, pagine fatte su totali e pagina in lavorazione;
  - velocità, tempo trascorso e rimanente;
  - nuove, aggiornate, invariate ed errori;
  - Pausa/Riprendi e Interrompi (crawler `POST /crawl/control`).
  
  Ogni pagina mostra il suo stato: in coda, in lavorazione, fatta o errore con il motivo (crawler
  `GET /crawl/status`). Il crawling continua sul crawler anche chiudendo il browser. Nel menu del cliente e nella
  Panoramica c'è l'indicatore "Crawling in corso".
- **Al termine:** riepilogo con durata, conteggi e avvisi, "Vedi le pagine indicizzate" e "Riprova le pagine con
  errore".
- **Crawler:** una pausa vale anche dopo un riavvio (stato `paused`, non ripreso da solo). Un crawling interrotto
  chiude il job con stato `cancelled` e il contenuto già indicizzato resta. Il risultato della ricerca porta il
  `lastmod` delle sitemap.

## Mapping veloce e trasparente (migrazione 0017)

- **Prima le sitemap**: robots.txt, `sitemap.xml`, indici, `.gz` e sitemap HTML (`sitemap.html`, `page-sitemap.html`,
  `/mappa-del-sito/`). Le pagine elencate nelle sitemap non vengono scaricate durante il mapping; i link interni si
  seguono solo per le pagine che le sitemap non elencano (partendo dalla home).
- **Ogni pagina una volta sola**: indirizzi normalizzati prima della richiesta (slash finale, http/https, www, parametri
  di tracciamento, `index.html`); i reindirizzamenti si seguono una volta e l'alias non torna in coda. Il crawler impara
  se il sito usa lo slash finale e richiede subito la forma giusta.
- **Esclusioni automatiche durante il mapping** (le pagine non vengono nemmeno richieste), in sei regole visibili e
  disattivabili in *Regole include/exclude* (`wa_clients.auto_exclude_off`): carrello/checkout/account/accesso; pagine di
  esempio del tema (layouts, typography, left/right/no-sidebar…); archivi per data, categoria, autore, tag e paginazione;
  esiti di pagamento/ordine/donazione; ticket e help desk interni; pagine tecniche (admin, feed, ricerca, anteprime, mappe
  del sito). Le regole stanno in `crawler/main.py` (`AUTO_RULES`) e le etichette in `src/lib/crawlRules.js`.
- **In tempo reale** nella scheda Crawling: pagine trovate (dalle sitemap / dai link), in coda, escluse per regola, tempo
  trascorso, pulsante *Interrompi mapping*. Rispetta "Richieste al secondo" del cliente.
- **Limite di tempo** `MAP_MAX_SECONDS` (default 180 s): poi il mapping va in pausa con un messaggio chiaro; si può
  continuare da dove era rimasto o indicizzare le pagine trovate. Endpoint: `POST /map/start`, `GET /map/status`,
  `POST /map/stop`, `POST /map/continue` (`POST /map` resta per compatibilità). Lo stato è in memoria: un riavvio del
  crawler fa perdere un mapping non finito, che si rilancia.

## Ricrawl incrementale per siti grandi (migrazione 0015)

Pensato per siti da ~1.000 pagine anche con frequenza giornaliera.

- **Incrementale**: ogni pagina ha un'impronta (hash) del contenuto estratto. Al ricrawl chunking, embeddings e scrittura
  dei frammenti avvengono solo per pagine nuove o cambiate; per quelle invariate si aggiorna solo la data dell'ultima
  verifica (`last_crawled_at`). Una pagina in aggiornamento continua a servire i vecchi frammenti finché i nuovi sono pronti.
- **Scoperta durante il crawl**: si parte da home + sitemap + pagine già note; i link interni di ogni pagina scaricata
  entrano in coda (regole include/exclude ed esclusioni automatiche applicate). Niente più passata di mappatura separata:
  ogni pagina viene scaricata una volta sola, al ritmo di "Richieste al secondo".
- **Pagine sparite**: una pagina indicizzata che risponde 404/410 (o "pagina non trovata") viene verificata una seconda
  volta con una richiesta indipendente; se confermato, a fine crawl i suoi frammenti escono dalla base di conoscenza
  (stato "gone", la riga resta visibile e si riattiva da sola se la pagina torna). Se risultano sparite più di metà delle
  pagine (almeno 10) non si rimuove nulla e il crawl finisce in errore: probabile problema del sito.
- **Errori**: una pagina che fallisce tiene l'ultimo contenuto buono (come prima).
- **Di notte**: i ricrawl automatici partono solo nella finestra notturna (default 01:00–06:00 ora italiana), il cliente
  in attesa da più tempo per primo, uno alla volta. Un crawl già avviato non viene interrotto allo scadere della finestra;
  i clienti non ancora partiti aspettano la notte dopo. "Esegui ora" funziona a qualsiasi ora.
- **A lotti, con ripresa**: il crawl procede a lotti (40 pagine, browser nuovo per lotto) e dopo ogni lotto salva coda e
  contatori in `wa_crawl_job_state`. Se il servizio si riavvia (deploy, crash, memoria), entro ~4 minuti riprende
  dall'ultimo lotto (fino a 8 riprese). Non ci sono limiti di tempo sul crawl.
- **Esito nella pagina del cliente** (panoramica e scheda Crawling): pagine nuove, aggiornate, invariate, rimosse, errori
  e durata dell'ultimo crawl, più l'avanzamento di quello in corso. Le tabelle delle pagine caricano anche oltre 1.000 righe.
- Variabili opzionali del crawler: `RECRAWL_TZ` (default `Europe/Rome`), `RECRAWL_WINDOW` (default `1-6`),
  `RECRAWL_SCHEDULER` (`on`/`off`, default `on`), `CRAWL_BATCH_SIZE` (default `40`).

## Home, organizzazioni e impostazioni dell'account (migrazione 0012)

- Dopo l'accesso si apre **Le tue organizzazioni** (`/`): saluto, inviti in sospeso con Accetta / Rifiuta, una card per
  organizzazione (iniziali, nome, ruolo, clienti visibili, piano) e "+ Nuova organizzazione". Senza organizzazioni:
  benvenuto con "Crea la tua prima organizzazione", i tre passi e la nota per chiedere un invito.
- Dentro un'organizzazione: `/clients`, `/team` e le pagine dei clienti; il menu dell'account (in basso nella barra
  laterale, sul telefono in alto a destra) cambia organizzazione e ha sempre "Tutte le organizzazioni".
- **Impostazioni** (`/settings`): Profilo (nome, foto piccola salvata nel profilo dell'account, email in sola
  lettura, cambio password), Piano (piano, limiti e utilizzo delle organizzazioni di cui sei owner), Aspetto
  (chiaro / scuro / automatico; il selettore resta anche nelle pagine di accesso), Esci.
- Chi può creare un'organizzazione (`wa_can_create_org` / `wa_create_org`, migrazione 0012): l'amministratore della
  piattaforma (riga in `wa_admins`) sempre; gli altri solo con l'iscrizione libera accesa, email verificata e nessuna
  organizzazione (le regole di `wa_signup_create_org`, invariate). Senza 0012 vale solo la seconda regola.
- **Migrazione 0013**: nessun limite di piano (clienti, membri); con l'iscrizione libera accesa o da amministratore
  della piattaforma, e con email verificata, si possono creare quante organizzazioni si vuole. Nome e cognome
  (facoltativi) nei metadati dell'account: registrazione, benvenuto da invito, Impostazioni → Profilo; il Team li
  legge con `wa_org_member_names`.
- **Email**: layout unico in `supabase/functions/_shared/email.ts`; template Supabase in `docs/email-templates`
  (vedi il README della cartella).
- **Migrazione 0014 — uscita di un utente** (+ funzione `account`):
  - I collegamenti ad `auth.users` vengono verificati e, se mancano, ricreati. Così, eliminando un utente da
    Authentication → Users, spariscono anche la sua appartenenza al team, le assegnazioni ai clienti e la riga in
    `wa_admins`. La migrazione toglie anche i membri fantasma già presenti e revoca gli inviti in sospeso per account
    che non esistono più.
  - Se l'utente eliminato da Supabase era l'owner, diventa owner l'admin più anziano.
  - Team, per owner e admin: **Rimuovi** su ogni membro, con conferma. Un admin non può rimuovere l'owner. L'account
    del membro rimosso resta.
  - In fondo al Team: **Lascia l'organizzazione**, per tutti tranne l'owner. L'owner trova invece **Passa la
    proprietà** (lui diventa admin) ed **Elimina l'organizzazione**. Quest'ultima chiede di scrivere il nome e
    cancella clienti, documenti, conversazioni e i file nei bucket.
  - Impostazioni → Profilo → **Elimina account**: va confermato scrivendo la propria email. È bloccato se sei owner di
    un'organizzazione o l'unico amministratore della piattaforma.

## Inbox e Lead: nascoste (migrazione 0011)

Le funzioni Inbox (passaggio a operatore, escalation, risposte degli operatori) e Lead (raccolta contatti) sono
nascoste da due interruttori di piattaforma in `wa_settings`, spenti di default e modificabili solo dal SQL Editor:

```sql
update public.wa_settings set value = 'true'::jsonb, updated_at = now() where key = 'inbox_enabled';
update public.wa_settings set value = 'true'::jsonb, updated_at = now() where key = 'leads_enabled';
```

Con gli interruttori spenti (riga mancante = spento):
- niente schede Inbox e Lead nella pagina del cliente (gli indirizzi diretti portano alla Panoramica); nelle
  Impostazioni spariscono passaggio a operatore, email di escalation e raccolta lead; Panoramica, elenco clienti,
  report ed export PDF non mostrano lead, escalation o inbox;
- widget, pagina chat e canali non mostrano moduli né chiedono dati; le funzioni ignorano eventuali dati di contatto
  inviati e non creano escalation; l'assistente non chiede mai dati personali e, se non può aiutare, indica una volta
  i contatti ufficiali dell'ente presi da contenuti o istruzioni;
- il codice, le tabelle e i dati (conversazioni, lead, escalation, risposte degli operatori) restano intatti, come le
  impostazioni salvate di ogni cliente, che tornano attive riaccendendo l'interruttore.

## Velocità delle risposte

- **Risposta a flusso**: il widget e la pagina chat chiamano `chat` con `stream: true` e ricevono eventi
  `text/event-stream` (`meta` → `delta`… → `done`, oppure `error`). I puntini restano fino alla prima parola, poi il
  testo cresce in tempo reale; link e grassetto incompleti restano nascosti finché non sono chiusi. Se la risposta si
  interrompe a metà, il testo già arrivato resta con un avviso (e viene salvato). Telegram, WhatsApp e i widget vecchi
  senza `stream` ricevono ancora un'unica risposta JSON.
- **Tempi per ogni risposta** in `wa_messages.retrieval.timings` (nessuna migrazione: è dentro il JSON già esistente),
  visibili in *Perché ha risposto così*: avvio a freddo, configurazione, conversazione, riscrittura, embedding, ricerca,
  pagine intere, prima parola del modello, generazione, con la regione della funzione (`SB_REGION`). Nella scheda
  *Prova* c'è anche il tempo misurato dal browser (rete e avvio della piattaforma compresi).
- **Meno attesa**: riscrittura della domanda solo per le domande che dipendono dalla chat ("e il sabato?"), con il
  modello più piccolo dello stesso provider e un limite di 2 s; embedding avviato subito, in parallelo con rate limit,
  conversazione e cronologia; contesto più snello (pagina intera solo quando è chiaramente la fonte, frammenti deboli
  esclusi, massimo ~12k caratteri); ragionamento minimo consentito da ogni modello; configurazione del cliente in cache
  per 30 s; il messaggio del bot viene salvato dopo averlo inviato al visitatore.
- In *Impostazioni → Intelligenza artificiale* i modelli sono raggruppati per velocità (veloci, medi, lenti).
  Predefinito consigliato: Claude Haiku 5.5.

## Sviluppo locale
```bash
npm install
cp .env.example .env   # compila VITE_*
npm run dev
```
Crawler locale: `cd crawler && pip install -r requirements.txt && playwright install chromium && uvicorn main:app --reload`.

## Note tecniche
- RLS: solo gli admin (`wa_is_admin()`, cioè `auth.uid()` in `wa_admins`) accedono alle tabelle e al bucket `wa-documents`.
  Widget e canali passano solo dalle edge functions (service role). Edge functions admin e crawler verificano JWT **e** appartenenza a `wa_admins` (altrimenti 403).
- Il crawler scrive direttamente su Supabase (REST, service role). Pagine con contenuto invariato (hash) non vengono ri-embeddate.
- `wa_match_chunks` usa similarità coseno su HNSW; la soglia di confidenza per cliente decide quando il bot "non sa".
- Per aggiungere un modello: una riga in `src/lib/models.js` (provider/id). Provider supportati in `supabase/functions/_shared/common.ts`.

## Lingue delle email

Tutte le email escono nella lingua di chi le riceve: italiano, inglese, tedesco, francese o spagnolo.

- **Lingua dell'utente:** salvata con l'account (`user_metadata.lang`). Alla registrazione si prende quella del
  browser (inglese se non è tra le cinque); si cambia da Impostazioni → Profilo → Lingua. Gli account creati prima
  non ce l'hanno e restano in italiano. Pronta per il sito e l'app (`src/lib/lang.js`), che non sono ancora tradotti.
- **Email dell'account** (conferma, invito, link di accesso, cambio email, nuova password, codice): modelli di Supabase
  con tutte le lingue, ne parte una sola (`docs/email-templates/LEGGIMI.md`).
- **Link delle email dell'account:** portano a `https://www.wisiagent.com/auth/confirm` (`src/pages/AuthConfirm.jsx`,
  metodo `token_hash` di Supabase). Il link si usa solo quando la persona preme il pulsante della pagina, così i
  controlli automatici delle caselle di posta non lo consumano; poi nuova password, scelta della password
  dell'invito o app. Link scaduto o già usato: la pagina lo spiega e fa chiedere un nuovo link. I link del modello
  precedente (`…supabase.co/auth/v1/verify`) funzionano ancora.
- **Inviti:** chi non ha un account riceve la lingua scelta da chi invita (proposta la sua); chi ce l'ha, la propria.
- **Lista d'attesa:** la lingua del browser al momento dell'iscrizione (`wa_waitlist.lang`, migrazione 0041).
- **Avvisi** (operatore richiesto, notifiche delle prenotazioni e delle azioni): la lingua dell'account di ogni
  destinatario, altrimenti quella dell'assistente.
- **Prenotazioni al cliente finale:** la lingua della conversazione (anche spagnolo). **Risposte via email a un
  visitatore:** la lingua dell'assistente, altrimenti quella della conversazione.
- **Report:** testo, titoli, temi, domande frequenti, grafici, date e numeri, PDF ed email nella lingua del report
  (`content.lang`). Di default quella dell'assistente (se è su "automatica", quella del titolare dell'organizzazione);
  si sceglie un'altra lingua in Impostazioni → Report → Lingua del report e quando si genera. Le conversazioni di
  esempio restano nella lingua originale; se è diversa, sotto ogni messaggio c'è la traduzione, indicata come tale. I
  report generati prima non hanno lingua e restano in italiano.
- **Portale cliente:** nella lingua dell'assistente (o del titolare, se l'assistente è su "automatica"); testi in
  `supabase/functions/_shared/portal-texts.ts`.
- **Un solo posto per i testi:** `supabase/functions/_shared/mail-texts.ts` (email e report); le lingue sono in `langs.ts` (una riga
  per aggiungerne una, poi il suo blocco di testi).

## Nome e dominio

Nome, ecosistema, contatto e indirizzo pubblico sono in un solo posto per parte:

- **App web** (`src/lib/brand.js`): `VITE_PUBLIC_APP_URL` (snippet del widget, link alla chat; `vite.config.js` lo usa
  anche per canonical, Open Graph e dati strutturati; default `https://wisiagent.com`, in locale il dominio corrente) e
  `VITE_CONTACT_EMAIL` (default `mail@wisiagent.com`).
- **Edge Functions** (`supabase/functions/_shared/brand.ts`): `PUBLIC_APP_URL` (link e logo nelle email, default
  `https://wisiagent.com`) e `REPORT_FROM_EMAIL` (mittente di tutte le email via Resend, default
  `WiSiAgent <noreply@wisiagent.com>`).
- **Modelli email di Supabase Auth** (`docs/email-templates`, vedi `LEGGIMI.md`): logo e link su `https://wisiagent.com`.

Cambiare dominio non tocca il codice: si cambiano queste variabili. Widget già installati (`<dominio>/widget.js`),
link a chat (`/c/…`), portali (`/p/…`), guide (`/guida/…`) e inviti (`/invite/…`) restano validi dopo un redirect
che conservi il percorso; webhook di Telegram e Meta puntano a Supabase, non al dominio dell'app. Il dominio attivo è
wisiagent.com; sardesk.app fa solo da redirect permanente, così i widget e i link vecchi continuano a funzionare.

Identificativi interni che conservano il vecchio nome, per non rompere niente: chiavi del browser `sardesk-theme`,
`sardesk-org`, `sardesk-portal:*`, `sardesk-portal-report-seen:*`, `sardesk-portal-draft:*`,
`sardesk-invites-later` e l'evento `sardesk-theme`; lo slug dell'organizzazione `sardesk` (migrazione 0006,
`03_first_admin.sql`); `invited_by_app: 'sardesk'` nei metadati degli inviti; la proprietà `sardesk_booking` degli
eventi di Google Calendar (serve a riconoscere le prenotazioni già scritte); `sardesk` tra i nomi di portale riservati;
il colore `#22E6D6` salvato come default nei widget creati prima, letto come il nuovo default (`normalizeColor`).

## Prefisso wa_
WiSiAgent è nato in un progetto Supabase condiviso con altre app. Per questo tutti i suoi oggetti hanno il prefisso
`wa_` (tabelle, funzioni, policy, job cron) o `wa-` (bucket `wa-documents` privato, `wa-avatars` pubblico in lettura).
Ora il progetto è dedicato (vedi `docs/nuovo-progetto-supabase.md`), ma il prefisso resta: le nuove migrazioni lo
mantengono.

## Velocità di apertura

- **Accesso:** inviti accettati automaticamente, organizzazioni, inviti e diritto di creare un'organizzazione si chiedono insieme, non più uno dopo l'altro (da circa 1,1 s a un solo giro).
- **Pagine divise:** Home e Clienti non scaricano più le pagine del cliente, i report, il portale e la chat pubblica (pacchetto iniziale da 240 a 135 kB compressi). Le pagine del cliente si scaricano in sottofondo subito dopo l'avvio.
- **Dati in memoria nella scheda del browser:** "Da vedere" per 30 secondi, le domande frequenti per 5 minuti. Tornando su una pagina i dati compaiono subito.
- **Domande frequenti:** chieste all'apertura della Panoramica, insieme ai numeri, e non più dopo. Sul server il risultato salvato vale anche quando il periodo "ultimi 30 giorni" si sposta di un giorno senza domande nuove: niente ricalcolo con il modello AI ogni mattina.
- **Panoramica:** i numeri delle pagine indicizzate non si chiedono più due volte. Una schermata che va in errore mostra un messaggio con "Ricarica" invece di una pagina bianca.
