import { Art, Win, Phone, Bubble, Side, H, Lines, Field, Btn, Row, Menu, Code, Check } from '../../components/integrations/Art'

/**
 * Integrazioni: everything that connects an assistant to the outside world. Channels (where it answers) and actions
 * (what it does). Every integration is one entry of INTEGRATIONS, in the same format, so adding one means adding an
 * entry here (and, for the app, a model in src/pages/client/integrations.jsx):
 *
 *   key        slug in the address (/clients/:id/integrations/<key>, /guida/<token>)
 *   group      'canali' | 'azioni'
 *   name, tagline, tint (icon colour)
 *   soon       true → "In arrivo" card, no page
 *   shareable  true → "Manda la guida al cliente" (the public page shows only the guide; edge function `guide`)
 *   status(s)  'connected' | 'todo' from the catalog summary { client, webChats, booking }
 *   guide      the page's content, the same in the app and on the public page:
 *     why, example          two or three concrete lines and an example from real life
 *     needs []              what you need before you start
 *     steps(v, mode)        [{ id, title, body, art?, copy?: [{ label, value, long? }], tabs?: [{ id, label, steps [], note?, art? }],
 *                              slot?: name of an interactive piece the app puts there, only?: 'app' | 'public' }]
 *                           v: values to show (snippet, addresses, tokens), mode: 'app' | 'public'
 *     check                 { intro, input?, codes: { code: text | (info) => text }, ok: (info) => text } or { open: true }
 *     troubles []           [{ q, a, only? }] problemi frequenti
 *     handoff               what the client can send back from the public page: { intro, fields: [{ key, label, placeholder, pattern }] }
 */

const b = (t) => <b>{t}</b>

// ------------------------------------------------------------------ Sul tuo sito

const SITE_TABS = (v) => [
  {
    id: 'wordpress', label: 'WordPress',
    steps: [
      <>Nel pannello di WordPress apri {b('Plugin › Aggiungi nuovo')}, cerca {b('WPCode')} e installa «WPCode – Insert Headers and Footers». Poi premi {b('Attiva')}.</>,
      <>Nel menu a sinistra apri {b('Code Snippets › Header & Footer')}.</>,
      <>Incolla il codice nel riquadro {b('Footer')} e premi {b('Salva le modifiche')}.</>,
    ],
    note: 'Se il sito usa un plugin di cache (WP Rocket, LiteSpeed, W3 Total Cache…), svuota la cache dopo aver salvato. Su WordPress.com i plugin si installano dal piano Business in su.',
    art: (
      <Art label="Pannello di WordPress: Code Snippets, Header & Footer, il codice nel riquadro Footer">
        <Win url={`${v.host}/wp-admin`} side={<Side items={['Bacheca', 'Articoli', 'Pagine', { t: 'Code Snippets', hl: true }, { t: 'Header & Footer', sub: true }, 'Aspetto', 'Plugin']} />}>
          <H>Header & Footer</H>
          <Field label="Header" value=" " />
          <Field label="Footer" value={v.snippetShort} mono hl tall />
          <Row end><Btn primary>Salva le modifiche</Btn></Row>
        </Win>
      </Art>
    ),
  },
  {
    id: 'wix', label: 'Wix',
    steps: [
      <>Dal pannello del sito apri {b('Impostazioni')} e scorri fino a {b('Codice personalizzato')} (nella sezione Avanzate).</>,
      <>Premi {b('+ Aggiungi codice personalizzato')} e incolla il codice.</>,
      <>Dai un nome (es. «Assistente»), scegli {b('Tutte le pagine')} e {b('Carica il codice una sola volta')}, e come posizione {b('Body - fine')}.</>,
      <>Premi {b('Applica')}. Se Wix lo chiede, pubblica il sito.</>,
    ],
    note: 'Il codice personalizzato su Wix funziona con un piano Premium e un dominio collegato.',
    art: (
      <Art label="Wix: finestra Aggiungi codice personalizzato con Tutte le pagine e Body - fine">
        <Win title="Aggiungi codice personalizzato">
          <Field label="Incolla qui lo snippet di codice" value={v.snippetShort} mono hl tall />
          <Field label="Nome" value="Assistente" />
          <Check on>Tutte le pagine · Carica il codice una sola volta</Check>
          <Field label="Posiziona il codice in" value="Body - fine" hl select />
          <Row end><Btn>Annulla</Btn><Btn primary>Applica</Btn></Row>
        </Win>
      </Art>
    ),
  },
  {
    id: 'squarespace', label: 'Squarespace',
    steps: [
      <>Apri {b('Impostazioni')} › {b('Strumenti del sito web')} (in alcuni account si chiama {b('Avanzate')}) › {b('Iniezione di codice')}.</>,
      <>Incolla il codice nel riquadro {b('Piè di pagina')} (Footer).</>,
      <>Premi {b('Salva')}.</>,
    ],
    note: 'L’iniezione di codice non c’è sui piani più semplici: se non trovi la voce, controlla il piano del sito.',
    art: (
      <Art label="Squarespace: Iniezione di codice, il codice nel riquadro Piè di pagina">
        <Win title="Iniezione di codice">
          <Field label="Intestazione" value=" " />
          <Field label="Piè di pagina" value={v.snippetShort} mono hl tall />
          <Row end><Btn primary>Salva</Btn></Row>
        </Win>
      </Art>
    ),
  },
  {
    id: 'shopify', label: 'Shopify',
    steps: [
      <>Dal pannello di Shopify apri {b('Negozio online › Temi')}.</>,
      <>Accanto al tema attivo premi {b('…')} (tre puntini) › {b('Modifica codice')}.</>,
      <>Nella cartella {b('layout')} apri {b('theme.liquid')}, cerca <code className="ig-code">&lt;/body&gt;</code> verso la fine e incolla il codice subito prima.</>,
      <>Premi {b('Salva')} in alto a destra.</>,
    ],
    note: 'Se un giorno cambi tema, ripeti questi passaggi sul tema nuovo.',
    art: (
      <Art label="Shopify: theme.liquid aperto, il codice subito prima di </body>">
        <Win title="Modifica codice" side={<Side items={['layout', { t: 'theme.liquid', hl: true, sub: true }, 'templates', 'sections', 'snippets']} />}>
          <Code lines={['  {{ content_for_layout }}', '  {% section \'footer\' %}', { t: `  ${v.snippetShort}`, hl: true }, '</body>', '</html>']} />
          <Row end><Btn primary>Salva</Btn></Row>
        </Win>
      </Art>
    ),
  },
  {
    id: 'webflow', label: 'Webflow',
    steps: [
      <>Apri il progetto e vai in {b('Site settings')} (Impostazioni del sito) › {b('Custom code')}.</>,
      <>Incolla il codice nel riquadro {b('Footer code')}.</>,
      <>Premi {b('Save changes')}, poi {b('Publish')} per pubblicare il sito.</>,
    ],
    note: 'Il codice personalizzato in Webflow richiede un piano del sito a pagamento.',
    art: (
      <Art label="Webflow: Custom code, il codice nel riquadro Footer code">
        <Win title="Site settings › Custom code">
          <Field label="Head code" value=" " />
          <Field label="Footer code" value={v.snippetShort} mono hl tall />
          <Row end><Btn primary>Save changes</Btn></Row>
        </Win>
      </Art>
    ),
  },
  {
    id: 'html', label: 'HTML',
    steps: [
      <>Apri i file delle pagine, o il modello comune a tutte se il sito ne ha uno (footer.php, layout, base.html…).</>,
      <>Incolla il codice subito prima di <code className="ig-code">&lt;/body&gt;</code>.</>,
      <>Salva e carica i file sul server.</>,
    ],
    note: 'Se il sito lo cura qualcun altro, mandagli il codice e questa guida: per chi lo sa fare è un minuto.',
    art: (
      <Art label="File HTML: il codice subito prima di </body>">
        <Win title="index.html">
          <Code lines={['  <footer>…</footer>', { t: `  ${v.snippetShort}`, hl: true }, '</body>', '</html>']} />
        </Win>
      </Art>
    ),
  },
]

const site = {
  key: 'sito', group: 'canali', name: 'Sul tuo sito', tint: 'var(--teal)', shareable: true,
  tagline: 'Il pallino della chat in basso su ogni pagina del sito.',
  status: (s) => (s.webChats ? 'connected' : 'todo'),
  guide: {
    why: 'La maggior parte delle domande arriva da chi sta già guardando il tuo sito. Con l’assistente lì, chi cerca orari, prezzi o come arrivare trova la risposta subito, senza chiamare né scrivere una mail.',
    example: 'Domenica sera una cliente apre il sito del salone dal telefono, chiede se il sabato siete aperti e quanto costa un colore. Risposta in tre secondi; lunedì mattina prenota.',
    needs: ['L’accesso alla gestione del sito (il pannello di WordPress, Wix, Shopify…), oppure chi lo cura per te', 'Due minuti'],
    steps: (v) => [
      { id: 'code', title: 'Copia il codice', body: <>È una riga sola, uguale per tutte le pagine. Non contiene password: puoi mandarla tranquillamente a chi ti cura il sito.</>, copy: [{ label: 'Codice dell’assistente', value: v.snippet, long: true }] },
      { id: 'paste', title: 'Incollalo nel sito', body: <>Il codice va alla fine di ogni pagina, prima di <code className="ig-code">&lt;/body&gt;</code>. Quasi tutte le piattaforme hanno un riquadro apposta, così non tocchi niente del resto. Scegli dove è fatto il tuo sito:</>, tabs: SITE_TABS(v) },
      {
        id: 'see', title: 'Controlla che compaia',
        body: <>Apri il sito in una finestra in incognito (così non vedi una versione vecchia salvata) e ricarica: in basso a destra compare il pallino della chat. Fai una domanda di prova, poi premi {b('Verifica collegamento')} qui sotto.</>,
        art: (
          <Art label="Il sito con il pallino della chat in basso a destra">
            <Win url={v.host}>
              <Lines n={3} w={[60, 90, 75]} />
              <div className="mk-hero" />
              <Lines n={2} w={[80, 50]} />
              <div className="mk-launcher mk-hl" />
            </Win>
          </Art>
        ),
      },
    ],
    check: {
      intro: 'Leggiamo la pagina del sito e cerchiamo il codice dell’assistente.',
      input: { label: 'Pagina da controllare', placeholder: 'www.tuosito.it' },
      ok: (i) => <>Il codice c’è{i?.url ? <> su <code className="ig-code">{i.url}</code></> : ''}. Se non vedi ancora il pallino, svuota la cache del sito o apri la pagina in incognito.</>,
      codes: {
        no_site: 'Scrivi l’indirizzo del sito qui sopra (es. www.tuosito.it).',
        bad_url: 'Questo indirizzo non sembra valido: scrivilo come www.tuosito.it.',
        not_own: (i) => <>Possiamo controllare solo il sito dell’assistente{i?.domains?.length ? <> ({i.domains.join(', ')})</> : ''} e i domini autorizzati. Se il sito è un altro, aggiornalo in Impostazioni › Generale.</>,
        unreachable: 'Non riusciamo ad aprire il sito: controlla l’indirizzo o riprova tra poco. Alcuni siti bloccano le visite automatiche: in quel caso controlla tu, in incognito.',
        not_found: 'Il codice non c’è ancora in questa pagina. Hai salvato e pubblicato? Se il sito usa una cache, svuotala e riprova.',
        other_slug: 'Nella pagina c’è il codice di un altro assistente, forse copiato da un altro progetto: sostituiscilo con quello del passaggio 1.',
      },
    },
    troubles: [
      { q: 'Il pallino non compare', a: 'Apri il sito in incognito e ricarica. Se usi un plugin di cache o un servizio come Cloudflare, svuota la cache. Controlla che il codice sia subito prima di </body>, non dentro un altro elemento.' },
      { q: 'Compare su alcune pagine e non su altre', a: 'Il codice è finito in una pagina sola. Va nel riquadro comune a tutte le pagine (footer) o nel modello del tema.' },
      { q: 'Il pallino c’è ma la chat non risponde', only: 'app', a: 'Se in «Domini autorizzati» (nelle impostazioni qui sopra) hai scritto dei domini, l’assistente funziona solo lì: aggiungi anche questo sito. Con e senza www è uguale.' },
      { q: 'Copre un altro pulsante, per esempio quello di WhatsApp', only: 'app', a: 'In Impostazioni › Aspetto del widget puoi spostare il pallino a sinistra.' },
      { q: 'Il sito lo cura un’agenzia o un webmaster', only: 'app', a: 'Premi «Manda la guida al cliente» e inoltra il link: trova il codice e i passaggi per la sua piattaforma, senza entrare nel tuo account.' },
    ],
    handoff: { intro: 'Quando il codice è sul sito, avvisa chi gestisce l’assistente.', fields: [] },
  },
}

// ------------------------------------------------------------------ Pagina chat

const pageChat = {
  key: 'pagina-chat', group: 'canali', name: 'Pagina chat', tint: 'var(--violet)',
  tagline: 'Un link alla chat da mettere ovunque: bio, email, QR code.',
  status: () => 'connected',
  guide: {
    why: 'Non tutti arrivano dal sito. Con un link diretto la chat sta dove sono già i tuoi clienti: nella bio di Instagram, nella firma delle email, nella scheda Google, su un QR code al bancone.',
    example: 'Un ristorante stampa il QR code sul menù: chi è al tavolo chiede se ci sono piatti senza glutine e il cameriere non deve correre in cucina.',
    needs: ['Niente: il link è già pronto'],
    steps: (v) => [
      { id: 'copy', title: 'Copia il link', body: 'È la stessa chat del sito, a tutta pagina, con il nome e i colori dell’assistente.', copy: [{ label: 'Link della chat', value: v.standalone }] },
      {
        id: 'place', title: 'Mettilo dove ti scrivono',
        body: <>Qualche idea: la bio di Instagram o TikTok, il campo {b('Sito web')} della scheda Google della tua attività, la firma delle email, la risposta automatica quando sei chiuso. Per un QR code basta un qualsiasi generatore di QR: incolli il link e stampi.</>,
        art: (
          <Art label="Un profilo social con il link della chat nella bio">
            <Phone title="salone.marta" sub="Profilo">
              <Lines n={2} w={[70, 45]} />
              <div className="mk-link mk-hl">{v.standaloneShort}</div>
              <Row><Btn>Segui</Btn><Btn>Messaggio</Btn></Row>
            </Phone>
          </Art>
        ),
      },
      { id: 'try', title: 'Provalo', body: 'Aprilo dal telefono e fai una domanda: se risponde, è tutto a posto.' },
    ],
    check: { open: true },
    troubles: [
      { q: 'Il link non si apre', a: 'Controlla che l’assistente non sia «In pausa» (in alto in Impostazioni).' },
      { q: 'Vorrei un indirizzo più corto o diverso', a: 'La parte finale del link (lo slug) si cambia in Impostazioni › Generale. Poi aggiorna il link dove l’avevi già messo: quello vecchio smette di funzionare.' },
    ],
  },
}

// ------------------------------------------------------------------ Telegram

const telegram = {
  key: 'telegram', group: 'canali', name: 'Telegram', tint: '#2AABEE', shareable: true,
  tagline: 'Un bot con il nome della tua attività che risponde da solo.',
  status: (s) => (s.client.telegram_bot_token && (s.client.channels || []).includes('telegram') ? 'connected' : 'todo'),
  guide: {
    why: 'Chi usa Telegram ti scrive dove è già, senza aprire il sito. Il bot risponde con le stesse conoscenze dell’assistente, a qualsiasi ora, anche ai messaggi vocali se li attivi.',
    example: 'Un B&B mette il link del bot nella mail di conferma: gli ospiti chiedono a che ora è il check-in e dove parcheggiare, anche alle due di notte.',
    needs: ['Telegram sul telefono o sul computer', 'Cinque minuti'],
    steps: (v, mode) => [
      {
        id: 'botfather', title: 'Apri BotFather',
        body: <>BotFather è il bot ufficiale di Telegram per creare i bot. In Telegram cerca {b('@BotFather')} (ha la spunta blu), apri la chat e premi {b('Avvia')}.</>,
        art: (
          <Art label="Telegram: la ricerca di BotFather, con la spunta blu">
            <Phone title="Cerca" sub=" ">
              <Field value="BotFather" />
              <div className="mk-result mk-hl"><span className="mk-ava sm" /><span><b>BotFather ✓</b><small>@BotFather</small></span></div>
              <div className="mk-result"><span className="mk-ava sm" /><span><b>Altri risultati</b><small> </small></span></div>
            </Phone>
          </Art>
        ),
      },
      {
        id: 'newbot', title: 'Crea il bot',
        body: <>Scrivi {b('/newbot')}. BotFather chiede due cose: il nome che vedranno i clienti (es. «Salone Marta») e lo username, che deve finire con «bot» (es. salonemarta_bot).</>,
        art: (
          <Art label="Chat con BotFather: /newbot, poi il nome e lo username del bot">
            <Phone title="BotFather" sub="bot">
              <Bubble me>/newbot</Bubble>
              <Bubble>Come vuoi chiamare il tuo bot?</Bubble>
              <Bubble me>Salone Marta</Bubble>
              <Bubble>Ora scegli uno username. Deve finire con «bot».</Bubble>
              <Bubble me hl>salonemarta_bot</Bubble>
            </Phone>
          </Art>
        ),
      },
      {
        id: 'token', title: 'Copia il token',
        body: <>BotFather risponde con un messaggio che contiene il {b('token')}: una riga lunga come <code className="ig-code">123456789:AAF…</code>. Toccala per copiarla. È la chiave del bot: non pubblicarla e non mandarla a chi non conosci.</>,
        art: (
          <Art label="Il messaggio di BotFather con il token da copiare">
            <Phone title="BotFather" sub="bot">
              <Bubble>Fatto! Il tuo nuovo bot è t.me/salonemarta_bot. Usa questo token per l’API HTTP:</Bubble>
              <Bubble hl><span className="mono">123456789:AAF4xk…Qe9</span></Bubble>
              <Bubble>Tienilo al sicuro…</Bubble>
            </Phone>
          </Art>
        ),
      },
      mode === 'app'
        ? { id: 'paste', title: 'Incolla il token', body: 'Incollalo qui e salva.', slot: 'token' }
        : { id: 'send', title: 'Mandalo a chi gestisce il tuo assistente', body: <>Incollalo nel modulo in fondo alla pagina: arriva solo a chi ti ha mandato questa guida, che lo collega all’assistente.</> },
      ...(mode === 'app' ? [{ id: 'connect', title: 'Collega il bot', body: 'Un clic: diciamo a Telegram di mandare all’assistente i messaggi che arrivano al bot.', slot: 'connect' }] : []),
      {
        id: 'try', title: 'Provalo',
        body: <>{mode === 'public' ? 'Quando ti dicono che è collegato, apri' : 'Apri'} il bot (t.me/nome_del_bot), premi {b('Avvia')} e scrivi una domanda. Per foto e descrizione del bot, in BotFather scrivi {b('/setuserpic')} e {b('/setdescription')}.</>,
      },
    ],
    check: {
      intro: 'Controlliamo il token, che il bot sia collegato a questo assistente e che Telegram riesca a consegnare i messaggi.',
      ok: (i) => <>Il bot {i?.bot?.username ? <b>@{i.bot.username}</b> : ''} è collegato e risponde ai messaggi.</>,
      codes: {
        no_token: 'Manca il token: incollalo al passaggio 4 e salva.',
        bad_token: 'Telegram non riconosce questo token. Ricopialo da BotFather, tutta la riga; se l’hai rigenerato, usa quello nuovo.',
        no_webhook: 'Il bot esiste ma non è ancora collegato all’assistente: premi «Collega il bot».',
        other_webhook: 'Il bot è collegato a un altro servizio. Premi «Collega il bot» per collegarlo a questo assistente: l’altro servizio smetterà di ricevere i messaggi.',
        off: 'Il bot è collegato, ma le risposte su Telegram sono spente: accendile nelle impostazioni qui sotto.',
        errors: 'Il bot è collegato, ma nelle ultime 24 ore Telegram non è riuscito a consegnare alcuni messaggi. Se il bot non risponde, premi di nuovo «Collega il bot».',
        unavailable: 'Telegram non risponde in questo momento: riprova tra poco.',
        refused: 'Telegram ha rifiutato il collegamento: riprova tra poco.',
      },
    },
    troubles: [
      { q: 'Il bot non risponde', a: 'Premi «Verifica collegamento»: ti dice cosa manca. Controlla anche che l’assistente non sia «In pausa».' },
      { q: 'Ho perso il token', a: 'In BotFather scrivi /mybots, scegli il bot e premi API Token. Se pensi che qualcuno l’abbia visto, premi Revoke current token: incolla qui quello nuovo e premi di nuovo «Collega il bot».' },
      { q: 'Lo username è già preso', a: 'Prova una variante con la città o un trattino basso, per esempio salonemarta_cagliari_bot.' },
      { q: 'Voglio che risponda anche ai vocali', a: 'Accendi «Messaggi vocali» nelle Impostazioni dell’assistente: la voce diventa testo e il bot risponde per iscritto.' },
    ],
    handoff: { intro: 'Incolla qui il token che ti ha dato BotFather.', fields: [{ key: 'bot_token', label: 'Token del bot', placeholder: '123456789:AA…', pattern: /^\d{4,15}:[A-Za-z0-9_-]{20,80}$/, bad: 'Il token è una riga come 123456789:AAF…: copiala intera da BotFather.' }] },
  },
}

// ------------------------------------------------------------------ WhatsApp

const whatsapp = {
  key: 'whatsapp', group: 'canali', name: 'WhatsApp', tint: '#25D366', shareable: true,
  tagline: 'Il tuo numero WhatsApp Business risponde da solo.',
  status: (s) => (s.client.whatsapp_phone_id && s.client.whatsapp_token && (s.client.channels || []).includes('whatsapp') ? 'connected' : 'todo'),
  guide: {
    why: 'I clienti scrivono soprattutto su WhatsApp. Collegando un numero, l’assistente risponde lì a qualsiasi ora, anche ai vocali se li attivi, e le conversazioni restano tutte insieme a quelle del sito.',
    example: 'Un’officina riceve ogni giorno le stesse domande: «siete aperti ad agosto?», «quanto costa il tagliando?». Risponde l’assistente, e il meccanico resta sotto la macchina.',
    needs: [
      'Un account Facebook e il Business Manager (Meta Business Suite) dell’attività',
      'Un numero di telefono che riceve SMS o chiamate. Se è già usato nell’app WhatsApp o WhatsApp Business, va prima tolto da lì: conviene un numero dedicato',
      'Un metodo di pagamento su Meta, se Meta lo chiede: i messaggi seguono i prezzi di WhatsApp Business Platform',
      'Mezz’ora, la prima volta',
    ],
    steps: (v, mode) => [
      {
        id: 'app', title: 'Crea l’app su Meta for Developers',
        body: <>Vai su {b('developers.facebook.com')}, accedi con Facebook e premi {b('Le mie app › Crea app')}. Scegli il caso d’uso per {b('WhatsApp')} (o il tipo {b('Business')}), dai un nome e collega il Business Manager della tua attività.</>,
        art: (
          <Art label="Meta for Developers: Crea app, caso d’uso WhatsApp">
            <Win url="developers.facebook.com/apps">
              <H>Crea un’app</H>
              <Check>Crea e gestisci annunci</Check>
              <Check on hl>Connettiti con i clienti tramite WhatsApp</Check>
              <Check>Altro</Check>
              <Row end><Btn primary>Avanti</Btn></Row>
            </Win>
          </Art>
        ),
      },
      {
        id: 'number', title: 'Aggiungi il tuo numero',
        body: <>Nel menu dell’app apri {b('WhatsApp › Configurazione dell’API')} (API Setup). In fondo premi {b('Aggiungi numero di telefono')}, scrivi il nome che vedranno i clienti e la categoria, poi conferma il numero con il codice via SMS o chiamata.</>,
      },
      {
        id: 'phone-id', title: 'Copia l’ID del numero',
        body: <>Sempre in Configurazione dell’API, scegli il tuo numero nel campo {b('Da')} (From): sotto compare l’{b('ID numero di telefono')} (Phone number ID), una serie di cifre. Copialo. Non è il numero di telefono e non è l’ID dell’account WhatsApp Business.</>,
        art: (
          <Art label="Configurazione dell’API: il campo ID numero di telefono">
            <Win title="WhatsApp › Configurazione dell’API" side={<Side items={['Avvio rapido', { t: 'Configurazione dell’API', hl: true }, 'Configurazione']} />}>
              <Field label="Da" value="+39 333 123 4567" select />
              <Field label="ID numero di telefono" value="109876543210987" mono hl />
              <Field label="ID account WhatsApp Business" value="1122334455667788" mono />
            </Win>
          </Art>
        ),
      },
      {
        id: 'token', title: 'Crea un token che non scade',
        body: <>Il token che vedi in Configurazione dell’API scade dopo 24 ore. Ne serve uno permanente: apri {b('business.facebook.com › Impostazioni › Utenti › Utenti di sistema')}, premi {b('Aggiungi')} e crea un utente con ruolo {b('Amministratore')}. Con {b('Assegna risorse')} dagli la tua app e il tuo account WhatsApp, con controllo completo. Poi premi {b('Genera token')}: scegli l’app, scadenza {b('Mai')} e i permessi {b('whatsapp_business_messaging')} e {b('whatsapp_business_management')}. Copia il token: Meta lo mostra una volta sola.</>,
        art: (
          <Art label="Genera token: scadenza Mai e i due permessi WhatsApp">
            <Win title="Genera token">
              <Field label="App" value="Assistente WhatsApp" select />
              <Field label="Scadenza del token" value="Mai" select hl />
              <Check on hl>whatsapp_business_messaging</Check>
              <Check on hl>whatsapp_business_management</Check>
              <Row end><Btn primary>Genera token</Btn></Row>
            </Win>
          </Art>
        ),
      },
      mode === 'app'
        ? { id: 'paste', title: 'Incolla ID e token', body: 'Incollali qui e salva.', slot: 'creds' }
        : { id: 'send', title: 'Mandali a chi gestisce il tuo assistente', body: 'Incolla ID del numero e token nel modulo in fondo alla pagina: arrivano solo a chi ti ha mandato questa guida.' },
      {
        id: 'webhook', title: 'Collega il webhook',
        body: <>È l’indirizzo a cui Meta manda i messaggi che ricevi. Nell’app apri {b('WhatsApp › Configurazione')} (Configuration), nel riquadro {b('Webhook')} premi {b('Modifica')}, incolla l’URL di callback e il token di verifica qui sotto e premi {b('Verifica e salva')}. Poi, in {b('Campi del webhook')}, premi {b('Gestisci')} e attiva {b('messages')}.</>,
        copy: [{ label: 'URL di callback', value: v.whatsappWebhook }, { label: 'Token di verifica', value: v.verifyToken }],
        art: (
          <Art label="Modifica webhook: URL di callback e token di verifica, poi Verifica e salva">
            <Win title="Modifica webhook">
              <Field label="URL di callback" value={v.whatsappWebhookShort} mono hl />
              <Field label="Token di verifica" value={v.verifyToken ? '••••••••••' : ' '} mono hl />
              <Row end><Btn>Annulla</Btn><Btn primary>Verifica e salva</Btn></Row>
            </Win>
          </Art>
        ),
      },
      {
        id: 'live', title: 'Metti l’app in modalità Live',
        body: <>In alto nella dashboard dell’app sposta l’interruttore da {b('Sviluppo')} a {b('Live')}. Meta chiede l’indirizzo di una pagina sulla privacy: va bene quella del tuo sito. Finché l’app è in Sviluppo, i messaggi dei clienti veri non arrivano.</>,
      },
      { id: 'try', title: 'Provalo', body: `${mode === 'public' ? 'Quando ti dicono che è collegato, scrivi' : 'Scrivi'} al numero da un altro telefono: l’assistente risponde in pochi secondi.` },
    ],
    check: {
      intro: 'Controlliamo con Meta che l’ID del numero e il token funzionino. Il webhook (passaggio 6) e la modalità Live (passaggio 7) si vedono solo dal pannello di Meta: la prova vera è scrivere al numero.',
      ok: (i) => <>Collegato al numero {i?.phone?.number ? <b>{i.phone.number}</b> : ''}{i?.phone?.name ? <> ({i.phone.name})</> : ''}. Se scrivendo non arrivano risposte, ricontrolla il webhook e la modalità Live.</>,
      codes: {
        missing: 'Mancano l’ID del numero o il token: completali al passaggio 5.',
        bad_token: 'Meta non accetta il token: forse è quello temporaneo, che scade dopo 24 ore. Crea un token permanente (passaggio 4) e incollalo.',
        bad_id: 'Meta non trova questo ID: copia l’ID numero di telefono, non il numero e non l’ID dell’account WhatsApp Business.',
        no_permission: 'Il token non ha i permessi giusti: rigeneralo con whatsapp_business_messaging e whatsapp_business_management, dopo aver assegnato app e account WhatsApp all’utente di sistema.',
        off: 'Numero e token funzionano, ma le risposte su WhatsApp sono spente: accendile nelle impostazioni qui sotto.',
        unavailable: 'Meta non risponde in questo momento: riprova tra poco.',
        refused: 'Meta ha rifiutato la richiesta: ricontrolla ID e token.',
      },
    },
    troubles: [
      { q: 'Meta dice che il numero è già registrato', a: 'Il numero è usato nell’app WhatsApp. Dall’app vai in Impostazioni › Account › Elimina account, aspetta qualche minuto e riprova; oppure usa un numero nuovo.' },
      { q: 'La verifica del webhook non riesce', a: 'Ricopia URL e token di verifica con i pulsanti «Copia», senza spazi in più. Se continua, il servizio dei messaggi potrebbe non essere attivo: avvisa chi gestisce la piattaforma.' },
      { q: 'I messaggi arrivano ma l’assistente non risponde', a: 'Controlla di aver attivato il campo messages nel webhook e che l’app sia Live. Poi premi «Verifica collegamento»: se il token è scaduto te lo dice.' },
      { q: 'Funzionava e poi ha smesso', a: 'Quasi sempre è il token temporaneo, scaduto dopo 24 ore: crea quello permanente (passaggio 4) e incollalo.' },
      { q: 'Posso usare lo stesso numero anche sul telefono?', a: 'No: un numero collegato in questo modo non si usa più nell’app WhatsApp. Le conversazioni le trovi nelle Conversazioni dell’assistente.' },
    ],
    handoff: {
      intro: 'Incolla qui l’ID del numero e il token permanente.',
      fields: [
        { key: 'phone_id', label: 'ID numero di telefono', placeholder: '109876543210987', pattern: /^\d{5,40}$/, bad: 'L’ID è fatto solo di cifre: copialo da Configurazione dell’API.' },
        { key: 'token', label: 'Token permanente', placeholder: 'EAAG…', pattern: /^[A-Za-z0-9_\-.|]{20,1000}$/, bad: 'Il token è una riga lunga che inizia di solito con EAA: copiala intera.' },
      ],
    },
  },
}

// ------------------------------------------------------------------ Google Calendar

const calendar = {
  key: 'google-calendar', group: 'azioni', name: 'Google Calendar', tint: '#4F8DF7', shareable: true,
  tagline: 'Prenotazioni vere nel tuo calendario: orari liberi, appuntamenti, spostamenti.',
  status: (s) => (s.booking?.enabled && s.booking?.config?.calendar_id ? 'connected' : 'todo'),
  guide: {
    why: 'L’assistente guarda il tuo calendario, propone solo orari davvero liberi e, dopo la conferma del cliente, scrive l’appuntamento. Sposta e cancella con il codice della prenotazione, e a ogni novità ti arriva una email.',
    example: 'Alle 23 un cliente chiede un taglio per sabato: l’assistente propone 9:00 e 10:30, lui sceglie e conferma. La mattina trovi l’appuntamento nel calendario, con nome e telefono.',
    needs: [
      'Un account Google con Google Calendar (va bene anche un Gmail gratuito)',
      'Un computer: la condivisione del calendario non si fa dall’app del telefono',
      'I servizi con la loro durata e gli orari in cui prendi appuntamenti',
      'Cinque minuti',
    ],
    steps: (v, mode) => [
      {
        id: 'choose', title: 'Scegli il calendario, o creane uno nuovo',
        body: <>Puoi usare il calendario che usi già o crearne uno solo per le prenotazioni: su {b('calendar.google.com')}, a sinistra, accanto ad {b('Altri calendari')} premi {b('+')} › {b('Crea nuovo calendario')}, scrivi un nome (es. «Prenotazioni») e premi {b('Crea calendario')}. Attenzione: l’assistente considera occupati solo gli impegni di questo calendario. Se ferie e impegni li segni in un altro, usa quello.</>,
        art: (
          <Art label="Google Calendar: Altri calendari, più, Crea nuovo calendario">
            <Win url="calendar.google.com" side={<Side items={['I miei calendari', { t: 'Marta Rossi', sub: true }, { t: 'Altri calendari  +', hl: true }]} />}>
              <Menu items={['Iscriviti al calendario', { t: 'Crea nuovo calendario', hl: true }, 'Sfoglia calendari', 'Da URL']} />
            </Win>
          </Art>
        ),
      },
      {
        id: 'settings', title: 'Apri le impostazioni del calendario',
        body: <>Nell’elenco a sinistra passa sul nome del calendario, premi i tre puntini {b('⋮')} e scegli {b('Impostazioni e condivisione')}.</>,
        art: (
          <Art label="Il menu del calendario: Impostazioni e condivisione">
            <Win url="calendar.google.com" side={<Side items={['I miei calendari', { t: 'Prenotazioni  ⋮', hl: true, sub: true }]} />}>
              <Menu items={['Mostra solo questo', 'Nascondi dall’elenco', { t: 'Impostazioni e condivisione', hl: true }]} />
            </Win>
          </Art>
        ),
      },
      {
        id: 'share', title: 'Condividilo con l’assistente',
        body: <>Scorri fino a {b('Condividi con persone e gruppi specifici')} e premi {b('Aggiungi persone e gruppi')}. Incolla questo indirizzo, scegli il permesso {b('Apportare modifiche agli eventi')} e premi {b('Invia')}. Se Google avvisa che l’indirizzo è esterno, conferma: è normale.</>,
        copy: [{ label: 'Indirizzo dell’assistente', value: v.serviceAccount, missing: 'Il collegamento con Google non è ancora attivo sulla piattaforma: chi la gestisce deve configurarlo.' }],
        art: (
          <Art label="Condividi con persone specifiche: l’indirizzo dell’assistente e il permesso Apportare modifiche agli eventi">
            <Win title="Condividi con persone e gruppi specifici">
              <Field label="Aggiungi email" value={v.serviceAccountShort} mono hl />
              <Field label="Autorizzazioni" value="Apportare modifiche agli eventi" select hl />
              <Row end><Btn>Annulla</Btn><Btn primary>Invia</Btn></Row>
            </Win>
          </Art>
        ),
      },
      {
        id: 'id', title: 'Copia l’ID del calendario',
        body: <>Nella stessa pagina scorri fino a {b('Integra calendario')}: il primo campo è l’{b('ID calendario')}. Copialo. Per il calendario principale è il tuo indirizzo Gmail; per gli altri è una riga lunga che finisce con <code className="ig-code">@group.calendar.google.com</code>.</>,
        art: (
          <Art label="Integra calendario: il campo ID calendario">
            <Win url="calendar.google.com/settings" side={<Side items={['Impostazioni', { t: 'Prenotazioni', sub: true }, { t: 'Integra calendario', sub: true, hl: true }]} />}>
              <H>Integra calendario</H>
              <Field label="ID calendario" value="c_8f2a…@group.calendar.google.com" mono hl />
              <Field label="URL pubblico di questo calendario" value="https://calendar.google.com/…" mono />
            </Win>
          </Art>
        ),
      },
      mode === 'app'
        ? { id: 'paste', title: 'Incollalo e verifica', body: 'Incolla l’ID qui: lo salviamo e controlliamo subito che l’assistente possa leggere e scrivere nel calendario.', slot: 'calendar' }
        : { id: 'send', title: 'Mandalo a chi gestisce il tuo assistente', body: 'Incolla l’ID nel modulo in fondo alla pagina: arriva solo a chi ti ha mandato questa guida, che completa il collegamento.' },
      ...(mode === 'app' ? [{ id: 'rules', title: 'Servizi, orari e regole', body: <>Più sotto, in {b('Impostazioni')}: i servizi con la loro durata, gli orari in cui prendi appuntamenti, la pausa tra un cliente e l’altro e l’anticipo minimo. Poi premi {b('Attiva')}.</> }] : []),
    ],
    check: {
      intro: 'Apriamo il calendario, scriviamo un evento di prova tra un anno e lo cancelliamo subito.',
      ok: (i) => <>Collegato{i?.name ? <> a <b>{i.name}</b></> : ''}: l’assistente può leggere e scrivere gli eventi.</>,
      codes: {
        no_id: 'Incolla prima l’ID del calendario (passaggio 5).',
        no_access: 'Non riusciamo ad aprire il calendario: controlla l’ID (passaggio 4) e di averlo condiviso con l’indirizzo dell’assistente (passaggio 3).',
        read_only: 'Il calendario è condiviso in sola lettura: nella condivisione cambia il permesso in «Apportare modifiche agli eventi».',
        not_configured: 'Il collegamento con Google non è ancora attivo sulla piattaforma.',
        unavailable: 'Google Calendar non risponde in questo momento: riprova tra poco.',
      },
    },
    troubles: [
      { q: 'Non trovo «Impostazioni e condivisione»', a: 'Dall’app del telefono non c’è: apri calendar.google.com dal computer.' },
      { q: 'Google non mi lascia condividere con indirizzi esterni', a: 'Con un account Google Workspace (aziendale) l’amministratore può aver bloccato la condivisione fuori dall’organizzazione. Chiedigli di consentire la condivisione esterna dei calendari con la possibilità di modificare gli eventi.' },
      { q: 'La verifica dice «sola lettura»', a: 'Nella condivisione hai scelto «Vedere tutti i dettagli degli eventi»: cambia il permesso in «Apportare modifiche agli eventi».' },
      { q: 'L’assistente propone orari in cui sono occupato', a: 'Guarda solo questo calendario e ignora gli eventi segnati come «Disponibile». Metti l’impegno in questo calendario, segnato come «Occupato».' },
      { q: 'I clienti vedono i miei impegni?', a: 'No: l’assistente legge solo se un orario è libero o occupato, e ai clienti propone gli orari liberi.' },
      { q: 'Ho incollato l’indirizzo sbagliato', a: 'L’ID non è l’URL pubblico né il link iCal: è il campo «ID calendario» in Integra calendario.' },
    ],
    handoff: { intro: 'Incolla qui l’ID del calendario che hai condiviso.', fields: [{ key: 'calendar_id', label: 'ID calendario', placeholder: 'nome@gmail.com oppure …@group.calendar.google.com', pattern: /^[^\s<>"']{3,300}$/, bad: 'L’ID è una riga senza spazi: copiala da Integra calendario.' }] },
  },
}

// ------------------------------------------------------------------ in arrivo

const soon = (key, group, name, tagline) => ({ key, group, name, tagline, soon: true, status: () => 'soon' })
/** Instagram and Messenger already work through the WhatsApp Meta app for whoever switched them on: they keep a page. */
const metaChannel = (key, name) => ({
  key, group: 'canali', name, tint: 'var(--violet)',
  tagline: `I messaggi diretti di ${name} con l’app Meta di WhatsApp.`,
  soonUnless: (s) => (s.client.channels || []).includes(key),
  status: (s) => ((s.client.channels || []).includes(key) ? 'connected' : 'soon'),
  guide: {
    why: `Su questo assistente ${name} è già acceso: i messaggi arrivano dalla stessa app Meta e con lo stesso token di WhatsApp.`,
    example: 'La guida passo passo per collegarlo da zero arriverà con la prossima versione.',
    needs: ['L’app Meta e il token già usati per WhatsApp'],
    steps: () => [],
    check: null, troubles: [],
  },
})

export const INTEGRATIONS = [
  site, pageChat, telegram, whatsapp, metaChannel('instagram', 'Instagram'), metaChannel('messenger', 'Messenger'),
  soon('email', 'canali', 'Email', 'Risposte alle email che arrivano alla tua casella.'),
  calendar,
  soon('webhook', 'azioni', 'Webhook e API', 'Manda i dati delle conversazioni ai tuoi sistemi, o leggi i dati dei tuoi gestionali.'),
  soon('shopify', 'azioni', 'Shopify', 'Prodotti, disponibilità e stato degli ordini del tuo negozio.'),
  soon('woocommerce', 'azioni', 'WooCommerce', 'Prodotti e ordini del negozio WordPress.'),
  soon('stripe', 'azioni', 'Stripe', 'Link di pagamento per caparre e servizi, direttamente in chat.'),
  soon('rimborsi', 'azioni', 'Rimborsi', 'Richieste di rimborso che partono solo dopo la tua approvazione.'),
  soon('file', 'azioni', 'File e foto', 'Il cliente manda una foto o un documento e l’assistente li legge.'),
]
export const byKey = (key) => INTEGRATIONS.find((i) => i.key === key)
export const GROUPS = [
  ['canali', 'Canali', 'Dove risponde l’assistente.'],
  ['azioni', 'Azioni', 'Cosa fa per i tuoi clienti, oltre a rispondere. Prima di ogni operazione chiede conferma al cliente.'],
]
export const STATUS = { connected: ['Collegato', 'green'], todo: ['Da collegare', 'yellow'], soon: ['In arrivo', 'muted'] }

/** The values the guides show, from what the page knows (slug) and what the server gave (addresses, tokens). */
export function guideValues({ slug, domain, snippet, standalone, server = {} }) {
  const short = (s, n = 34) => (s && s.length > n ? `${s.slice(0, n - 1)}…` : s || '')
  const host = String(domain || '').replace(/^https?:\/\//, '').replace(/\/.*$/, '') || 'tuosito.it'
  return {
    slug, host, snippet, standalone,
    snippetShort: short(snippet, 38), standaloneShort: short(standalone?.replace(/^https?:\/\//, ''), 30),
    serviceAccount: server.service_account || '', serviceAccountShort: short(server.service_account, 34),
    verifyToken: server.verify_token || '',
    whatsappWebhook: server.whatsapp_webhook || '', whatsappWebhookShort: short(server.whatsapp_webhook?.replace(/^https?:\/\//, ''), 34),
  }
}
