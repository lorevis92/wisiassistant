import { ApiOverview } from '../../components/integrations/ApiOverview'
import { Art, Win, Phone, Bubble, Side, H, Lines, Field, Btn, Row, Menu, Code, Check, Grid } from '../../components/integrations/Art'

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
 *   status(s)  'connected' | 'todo' from the catalog summary { client, webChats, booking, actions: { kind: row } }
 *   shareWhat  what the client owns, in "Manda la guida al cliente" ("il sito", "il bot"…)
 *   guide      the page's content, the same in the app and on the public page:
 *     why, example          two or three concrete lines and an example from real life
 *     needs []              what you need before you start
 *     intro({ base })       optional, instead of why / example / needs: the integration's own opening (base: app only)
 *     steps(v, mode)        the guided path, one step at a time (src/components/integrations/Flow.jsx):
 *                           [{ id, title, body, art?, copy?: [{ label, value, long? }], tabs?: [{ id, label, site?, steps [], note?, art? }],
 *                              site?: { name, url } | [...]  outside WiSiAgent: where to go (a button opens it); «L’ho fatto»
 *                              slot?: name of an interactive piece the page gives: it checks and moves on by itself
 *                              final?: the real test, last step; check? its own texts (otherwise guide.check)
 *                              open?: { label, url } a page to open during the test, cta?: text of the main button }]
 *                           v: values to show (snippet, addresses, tokens), mode: 'app' | 'public'
 *     check                 { intro, input?, codes: { code: text | (info) => text }, ok: (info) => text } or { open: true }
 *     troubles []           [{ q, a, only? }] problemi frequenti
 *   video      optional: the tutorial's address (default /guide/<key>.mp4 in public/; not shown until the file is there)
 *     handoff               what the client can send back from the public page: { intro, fields: [{ key, label, placeholder, pattern }] }
 */

const b = (t) => <b>{t}</b>

// ------------------------------------------------------------------ Sul tuo sito

const SITE_TABS = (v) => [
  {
    id: 'wordpress', label: 'WordPress', site: { name: 'WordPress', url: `https://${v.host}/wp-admin` },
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
    id: 'wix', label: 'Wix', site: { name: 'Wix', url: 'https://manage.wix.com' },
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
    id: 'squarespace', label: 'Squarespace', site: { name: 'Squarespace', url: 'https://account.squarespace.com' },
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
    id: 'shopify', label: 'Shopify', site: { name: 'Shopify', url: 'https://admin.shopify.com' },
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
    id: 'webflow', label: 'Webflow', site: { name: 'Webflow', url: 'https://webflow.com/dashboard' },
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
  status: (s) => (s.webChats || s.setup?.sito?.done ? 'connected' : 'todo'),
  guide: {
    why: 'La maggior parte delle domande arriva da chi sta già guardando il tuo sito. Con l’assistente lì, chi cerca orari, prezzi o come arrivare trova la risposta subito, senza chiamare né scrivere una mail.',
    example: 'Domenica sera una cliente apre il sito del salone dal telefono, chiede se il sabato siete aperti e quanto costa un colore. Risposta in tre secondi; lunedì mattina prenota.',
    needs: ['L’accesso alla gestione del sito (il pannello di WordPress, Wix, Shopify…), oppure chi lo cura per te', 'Due minuti'],
    steps: (v) => [
      { id: 'code', title: 'Copia il codice', body: <>Una riga sola, uguale per tutte le pagine. Non contiene password: puoi mandarla a chi ti cura il sito.</>, copy: [{ label: 'Codice dell’assistente', value: v.snippet, long: true }], cta: 'Ho copiato il codice' },
      { id: 'paste', title: 'Incollalo nel sito', body: <>Va alla fine di ogni pagina, prima di <code className="ig-code">&lt;/body&gt;</code>. Scegli dove è fatto il tuo sito:</>, tabs: SITE_TABS(v), cta: 'L’ho fatto' },
      {
        id: 'see', title: 'Prova che compaia', final: true, site: { name: 'il tuo sito', url: `https://${v.host}` },
        body: <>Apri il sito in incognito: in basso a destra c’è il pallino della chat. Poi premi {b('Fai la prova')}: leggiamo la pagina e cerchiamo il codice.</>,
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
      { id: 'copy', title: 'Copia il link', body: 'È la stessa chat del sito, a tutta pagina, con il nome e i colori dell’assistente.', copy: [{ label: 'Link della chat', value: v.standalone }], cta: 'Ho copiato il link' },
      {
        id: 'place', title: 'Mettilo dove ti scrivono', cta: 'L’ho fatto',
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
        id: 'botfather', title: 'Apri BotFather', site: { name: 'Telegram', url: 'https://t.me/BotFather' }, 
        body: <>È il bot ufficiale di Telegram per creare i bot. Cerca {b('@BotFather')} (ha la spunta blu), apri la chat e premi {b('Avvia')}.</>,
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
        id: 'newbot', title: 'Crea il bot', site: { name: 'Telegram', url: 'https://t.me/BotFather' }, 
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
        id: 'token', title: 'Copia il token', site: { name: 'Telegram', url: 'https://t.me/BotFather' }, 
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
        ? { id: 'paste', title: 'Incolla il token', body: 'Incollalo qui: controlliamo subito con Telegram che sia giusto.', slot: 'token' }
        : { id: 'send', title: 'Mandalo a chi gestisce il tuo assistente', body: <>Incollalo nel modulo in fondo alla pagina: arriva solo a chi ti ha mandato questa guida, che lo collega all’assistente.</> },
      ...(mode === 'app' ? [{ id: 'connect', title: 'Collega il bot', body: 'Un clic: diciamo a Telegram di mandare all’assistente i messaggi che arrivano al bot.', slot: 'connect' }] : []),
      {
        id: 'try', title: 'Scrivi al bot', final: mode === 'app', site: { name: 'Telegram', url: v.botUrl || 'https://web.telegram.org' },
        body: mode === 'app'
          ? <>Apri il tuo bot su Telegram, premi {b('Avvia')} e scrivi una domanda. Poi premi {b('Fai la prova')}: controlliamo che il messaggio sia arrivato.</>
          : <>Quando ti dicono che è collegato, apri il bot (t.me/nome_del_bot), premi {b('Avvia')} e scrivi una domanda.</>,
        art: (
          <Art label="Telegram: la chat con il bot, una domanda e la risposta dell’assistente">
            <Phone title="Salone Marta" sub="bot">
              <Bubble me>Siete aperti sabato?</Bubble>
              <Bubble hl>Sì, sabato dalle 9 alle 13. Vuoi prenotare?</Bubble>
            </Phone>
          </Art>
        ),
      },
    ],
    check: {
      intro: 'Controlliamo il token, che il bot sia collegato a questo assistente e che Telegram riesca a consegnare i messaggi.',
      ok: (i) => <>Il bot {i?.bot?.username ? <b>@{i.bot.username}</b> : ''} è collegato e risponde ai messaggi.</>,
      codes: {
        no_token: 'Manca il token: incollalo al passaggio 4.',
        no_message: 'Il bot è collegato, ma non ha ancora ricevuto messaggi. Apri il bot su Telegram, premi Avvia, scrivi una domanda e riprova.',
        bad_token: 'Telegram non riconosce questo token. Ricopialo da BotFather, tutta la riga; se l’hai rigenerato, usa quello nuovo.',
        no_webhook: 'Il bot esiste ma non è ancora collegato all’assistente: premi «Collega il bot».',
        other_webhook: 'Il bot è collegato a un altro servizio. Premi «Collega il bot» per collegarlo a questo assistente: l’altro servizio smetterà di ricevere i messaggi.',
        off: 'Il bot è collegato, ma le risposte su Telegram sono spente: accendile nelle Impostazioni di questa pagina.',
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
        id: 'app', title: 'Crea l’app su Meta for Developers', site: { name: 'Meta for Developers', url: 'https://developers.facebook.com/apps' }, 
        body: <>Accedi con Facebook e premi {b('Le mie app › Crea app')}. Scegli il caso d’uso per {b('WhatsApp')} (o il tipo {b('Business')}), dai un nome e collega il Business Manager della tua attività.</>,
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
        id: 'number', title: 'Aggiungi il tuo numero', site: { name: 'Meta for Developers', url: 'https://developers.facebook.com/apps' }, 
        body: <>Nella tua app su Meta for Developers, nel menu a sinistra apri {b('WhatsApp › Configurazione dell’API')} (API Setup). In fondo premi {b('Aggiungi numero di telefono')}, scrivi il nome che vedranno i clienti e la categoria, poi conferma il numero con il codice via SMS o chiamata.</>,
        art: (
          <Art label="Configurazione dell’API: in fondo il pulsante Aggiungi numero di telefono">
            <Win title="WhatsApp › Configurazione dell’API" side={<Side items={['Avvio rapido', { t: 'Configurazione dell’API', hl: true }, 'Configurazione']} />}>
              <Lines n={3} w={[80, 60, 70]} />
              <Row><Btn primary hl>Aggiungi numero di telefono</Btn></Row>
            </Win>
          </Art>
        ),
      },
      {
        id: 'phone-id', title: 'Copia l’ID del numero', site: { name: 'Meta for Developers', url: 'https://developers.facebook.com/apps' }, 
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
        id: 'token', title: 'Crea un token che non scade', site: { name: 'Meta Business Suite', url: 'https://business.facebook.com/settings/system-users' },
        body: <>Il token di Configurazione dell’API scade dopo 24 ore: ne serve uno permanente. In {b('Impostazioni › Utenti › Utenti di sistema')}, premi {b('Aggiungi')} e crea un utente con ruolo {b('Amministratore')}. Con {b('Assegna risorse')} dagli la tua app e il tuo account WhatsApp, con controllo completo. Poi premi {b('Genera token')}: scegli l’app, scadenza {b('Mai')} e i permessi {b('whatsapp_business_messaging')} e {b('whatsapp_business_management')}. Copia il token: Meta lo mostra una volta sola.</>,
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
        ? { id: 'paste', title: 'Incolla ID e token', body: 'Incollali qui: controlliamo subito con Meta che funzionino.', slot: 'creds' }
        : { id: 'send', title: 'Mandali a chi gestisce il tuo assistente', body: 'Incolla ID del numero e token nel modulo in fondo alla pagina: arrivano solo a chi ti ha mandato questa guida.' },
      {
        id: 'webhook', title: 'Collega il webhook', site: { name: 'Meta for Developers', url: 'https://developers.facebook.com/apps' }, 
        body: <>È l’indirizzo a cui Meta manda i messaggi che ricevi. Nella tua app su Meta for Developers apri {b('WhatsApp › Configurazione')} (Configuration), nel riquadro {b('Webhook')} premi {b('Modifica')}, incolla l’URL di callback e il token di verifica qui sotto e premi {b('Verifica e salva')}. Poi, in {b('Campi del webhook')}, premi {b('Gestisci')} e attiva {b('messages')}.</>,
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
        id: 'live', title: 'Metti l’app in modalità Live', site: { name: 'Meta for Developers', url: 'https://developers.facebook.com/apps' }, 
        art: (
          <Art label="In alto nella pagina dell’app: l’interruttore da Sviluppo a Live">
            <Win url="developers.facebook.com/apps">
              <Row end><Btn>Sviluppo</Btn><Btn primary hl>Live</Btn></Row>
              <Lines n={3} w={[70, 90, 50]} />
            </Win>
          </Art>
        ),
        body: <>In alto nella pagina della tua app su Meta for Developers sposta l’interruttore da {b('Sviluppo')} a {b('Live')}. Meta chiede l’indirizzo di una pagina sulla privacy: va bene quella del tuo sito. Finché l’app è in Sviluppo, i messaggi dei clienti veri non arrivano.</>,
      },
      {
        id: 'try', title: 'Scrivi al numero', final: mode === 'app', site: { name: 'WhatsApp', url: 'https://web.whatsapp.com' },
        body: mode === 'app' ? <>Da un altro telefono scrivi una domanda al numero su WhatsApp. Poi premi {b('Fai la prova')}: controlliamo che il messaggio sia arrivato.</> : 'Quando ti dicono che è collegato, scrivi al numero da un altro telefono: l’assistente risponde in pochi secondi.',
        art: (
          <Art label="WhatsApp: una domanda al numero e la risposta dell’assistente">
            <Phone title="Officina Rossi" sub="account business">
              <Bubble me>Siete aperti ad agosto?</Bubble>
              <Bubble hl>Sì, tranne dal 10 al 20 agosto.</Bubble>
            </Phone>
          </Art>
        ),
      },
    ],
    check: {
      intro: 'Controlliamo con Meta che l’ID del numero e il token funzionino. Il webhook (passaggio 6) e la modalità Live (passaggio 7) si vedono solo dal pannello di Meta: la prova vera è scrivere al numero.',
      ok: (i) => <>Collegato al numero {i?.phone?.number ? <b>{i.phone.number}</b> : ''}{i?.phone?.name ? <> ({i.phone.name})</> : ''}. Se scrivendo non arrivano risposte, ricontrolla il webhook e la modalità Live.</>,
      codes: {
        missing: 'Mancano l’ID del numero o il token: completali al passaggio 5.',
        no_message: 'Numero e token funzionano, ma non è ancora arrivato nessun messaggio. Controlla il webhook (campo messages attivo) e che l’app sia Live, poi scrivi di nuovo al numero e riprova.',
        bad_token: 'Meta non accetta il token: forse è quello temporaneo, che scade dopo 24 ore. Crea un token permanente (passaggio 4) e incollalo.',
        bad_id: 'Meta non trova questo ID: copia l’ID numero di telefono, non il numero e non l’ID dell’account WhatsApp Business.',
        no_permission: 'Il token non ha i permessi giusti: rigeneralo con whatsapp_business_messaging e whatsapp_business_management, dopo aver assegnato app e account WhatsApp all’utente di sistema.',
        off: 'Numero e token funzionano, ma le risposte su WhatsApp sono spente: accendile nelle Impostazioni di questa pagina.',
        unavailable: 'Meta non risponde in questo momento: riprova tra poco.',
        refused: 'Meta ha rifiutato la richiesta: ricontrolla ID e token.',
      },
    },
    troubles: [
      { q: 'Meta dice che il numero è già registrato', a: 'Il numero è usato nell’app WhatsApp del telefono: lì vai in Impostazioni › Account › Elimina account, aspetta qualche minuto e riprova; oppure usa un numero nuovo.' },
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
        id: 'choose', title: 'Scegli il calendario, o creane uno nuovo', site: { name: 'Google Calendar', url: 'https://calendar.google.com' }, 
        body: <>Dal computer. Puoi usare il calendario che usi già o crearne uno solo per le prenotazioni: a sinistra, accanto ad {b('Altri calendari')} premi {b('+')} › {b('Crea nuovo calendario')}, scrivi un nome (es. «Prenotazioni») e premi {b('Crea calendario')}. Attenzione: l’assistente considera occupati solo gli impegni di questo calendario. Se ferie e impegni li segni in un altro, usa quello.</>,
        art: (
          <Art label="Google Calendar: Altri calendari, più, Crea nuovo calendario">
            <Win url="calendar.google.com" side={<Side items={['I miei calendari', { t: 'Marta Rossi', sub: true }, { t: 'Altri calendari  +', hl: true }]} />}>
              <Menu items={['Iscriviti al calendario', { t: 'Crea nuovo calendario', hl: true }, 'Sfoglia calendari', 'Da URL']} />
            </Win>
          </Art>
        ),
      },
      {
        id: 'settings', title: 'Apri le impostazioni del calendario', site: { name: 'Google Calendar', url: 'https://calendar.google.com' }, 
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
        id: 'share', title: 'Condividilo con l’assistente', site: { name: 'Google Calendar', url: 'https://calendar.google.com' }, 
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
        id: 'id', title: 'Copia l’ID del calendario', site: { name: 'Google Calendar', url: 'https://calendar.google.com' }, 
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
        ? { id: 'paste', title: 'Incolla l’ID', body: 'Incollalo qui: controlliamo subito che l’assistente possa leggere e scrivere nel calendario.', slot: 'calendar' }
        : { id: 'send', title: 'Mandalo a chi gestisce il tuo assistente', body: 'Incolla l’ID nel modulo in fondo alla pagina: arriva solo a chi ti ha mandato questa guida, che completa il collegamento.' },
      ...(mode === 'app' ? [
        { id: 'rules', title: 'Servizi e orari', body: 'I servizi con la loro durata e gli orari in cui prendi appuntamenti. Pause, anticipo minimo ed email si cambiano dopo, nelle Impostazioni.', slot: 'rules' },
        { id: 'try', title: 'Prova il calendario', final: true, body: <>Premi {b('Fai la prova')}: scriviamo un evento di prova tra un anno e lo cancelliamo subito. Se riesce, le prenotazioni si accendono.</> },
      ] : []),
    ],
    check: {
      intro: 'Apriamo il calendario, scriviamo un evento di prova tra un anno e lo cancelliamo subito.',
      ok: (i) => <>Collegato{i?.name ? <> a <b>{i.name}</b></> : ''}: l’assistente può leggere e scrivere gli eventi.</>,
      codes: {
        no_id: 'Incolla prima l’ID del calendario (passaggio 5).',
        incomplete: (i) => <>Manca {i?.missing?.join(', ')}: torna al passaggio 6.</>,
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

// ------------------------------------------------------------------ Webhook

const SHEET = <Grid cols={['Data', 'Nome', 'Email', 'Telefono', 'Richiesta']} rows={[['21/12', 'Luca B.', 'luca@…', '347…', 'Colore'], ['22/12', 'Maria Rossi', 'maria@…', '333…', 'Preventivo']]} hl={1} />

/** Where the receiving end comes from: Zapier, Make, n8n. Each tab is the full example "new contact → Google Sheets". */
const HOOK_TABS = [
  {
    id: 'zapier', label: 'Zapier', site: { name: 'Zapier', url: 'https://zapier.com/app/zaps' },
    steps: [
      <>Premi {b('Create › Zaps')}. Come trigger (l’evento che fa partire tutto) cerca {b('Webhooks by Zapier')} e scegli l’evento {b('Catch Hook')}, poi {b('Continue')}.</>,
      <>Nella scheda {b('Test')} Zapier mostra il {b('Webhook URL')}, che inizia con <code className="ig-code">https://hooks.zapier.com/</code>. Copialo: è l’indirizzo del passaggio 2.</>,
    ],
    note: 'Webhooks by Zapier è incluso nei piani a pagamento di Zapier. In alternativa Make e n8n hanno piani gratuiti.',
    art: (
      <Art label="Zapier: trigger Webhooks by Zapier, evento Catch Hook, il Webhook URL da copiare">
        <Win url="zapier.com/editor">
          <H>1. Webhooks by Zapier</H>
          <Field label="Trigger event" value="Catch Hook" select />
          <Field label="Webhook URL" value="https://hooks.zapier.com/hooks/catch/…" mono hl />
          <Row end><Btn>Copy</Btn><Btn primary>Continue</Btn></Row>
        </Win>
      </Art>
    ),
  },
  {
    id: 'make', label: 'Make', site: { name: 'Make', url: 'https://www.make.com/en/login' },
    steps: [
      <>Premi {b('Create a new scenario')}, poi il grande {b('+')}. Cerca {b('Webhooks')} e scegli {b('Custom webhook')}.</>,
      <>Premi {b('Add')}, scrivi un nome (es. «Contatti dall’assistente») e {b('Save')}. Make mostra un indirizzo che inizia con <code className="ig-code">https://hook.eu…make.com/</code>: premi {b('Copy address to clipboard')}.</>,
      <>Lascia aperta la finestra: Make scrive {b('Determine data structure')} e aspetta un esempio, che manderai al passaggio 3.</>,
    ],
    note: 'Nel piano gratuito di Make lo scenario può partire al massimo ogni 15 minuti; con «Immediately» parte appena arriva l’evento.',
    art: (
      <Art label="Make: modulo Custom webhook con l’indirizzo da copiare">
        <Win url="make.com/scenarios">
          <H>Webhooks · Custom webhook</H>
          <Field label="Webhook" value="Contatti dall’assistente" select />
          <Field value="https://hook.eu2.make.com/abc123…" mono hl />
          <Row><Btn hl>Copy address to clipboard</Btn></Row>
        </Win>
      </Art>
    ),
  },
  {
    id: 'n8n', label: 'n8n', site: { name: 'n8n', url: 'https://app.n8n.cloud' },
    steps: [
      <>Crea un nuovo workflow e aggiungi il nodo {b('Webhook')}. In {b('HTTP Method')} scegli {b('POST')}.</>,
      <>Copia il {b('Production URL')}, non il Test URL: il Test URL funziona solo mentre n8n è in ascolto. Per ricevere l’evento di prova del passaggio 3 premi però {b('Listen for test event')}.</>,
    ],
    note: 'Con n8n installato sul tuo server, l’indirizzo deve essere raggiungibile da internet con https: gli indirizzi di una rete interna non sono ammessi.',
    art: (
      <Art label="n8n: nodo Webhook con metodo POST e Production URL">
        <Win title="Webhook">
          <Field label="HTTP Method" value="POST" select />
          <Field label="Production URL" value="https://n8n.tuodominio.it/webhook/…" mono hl />
          <Row end><Btn>Listen for test event</Btn></Row>
        </Win>
      </Art>
    ),
  },
]

const SHEET_TABS = [
  {
    id: 'zapier', label: 'Zapier', site: { name: 'Zapier', url: 'https://zapier.com/app/zaps' },
    steps: [
      <>Prepara un foglio Google con le colonne {b('Data, Nome, Email, Telefono, Richiesta')}.</>,
      <>In Zapier premi {b('Test trigger')}: compare l’evento di prova. Se hai scelto più eventi, aggiungi {b('Filter by Zapier')} con <code className="ig-code">Type</code> {b('(Text) Exactly matches')} <code className="ig-code">contact.created</code>.</>,
      <>Aggiungi l’azione {b('Google Sheets › Create Spreadsheet Row')}, collega l’account Google e scegli foglio e scheda.</>,
      <>Collega le colonne: Data ← {b('Created At')}, Nome ← {b('Data Name')}, Email ← {b('Data Email')}, Telefono ← {b('Data Phone')}, Richiesta ← {b('Data Request')}. Premi {b('Publish')}.</>,
    ],
    art: <Art label="Il foglio Google con la riga del nuovo contatto"><Win url="docs.google.com/spreadsheets">{SHEET}</Win></Art>,
  },
  {
    id: 'make', label: 'Make', site: { name: 'Make', url: 'https://www.make.com/en/login' },
    steps: [
      <>Prepara un foglio Google con le colonne {b('Data, Nome, Email, Telefono, Richiesta')}.</>,
      <>Dopo l’evento di prova Make scrive {b('Successfully determined')}. Aggiungi il modulo {b('Google Sheets › Add a Row')}, collega l’account e scegli foglio e scheda.</>,
      <>Collega le colonne: Data ← {b('created_at')}, Nome ← {b('data › name')}, Email ← {b('data › email')}, Telefono ← {b('data › phone')}, Richiesta ← {b('data › request')}. Se hai scelto più eventi, sul collegamento tra i due moduli aggiungi un filtro: {b('type')} uguale a <code className="ig-code">contact.created</code>.</>,
      <>Premi {b('Save')} e accendi lo scenario con l’interruttore in basso ({b('ON')}), con {b('Immediately')}.</>,
    ],
    art: <Art label="Il foglio Google con la riga del nuovo contatto"><Win url="docs.google.com/spreadsheets">{SHEET}</Win></Art>,
  },
  {
    id: 'n8n', label: 'n8n', site: { name: 'n8n', url: 'https://app.n8n.cloud' },
    steps: [
      <>Prepara un foglio Google con le colonne {b('Data, Nome, Email, Telefono, Richiesta')}.</>,
      <>Dopo il nodo Webhook aggiungi {b('If')} con la condizione <code className="ig-code">{'{{ $json.body.type }}'}</code> uguale a <code className="ig-code">contact.created</code> (serve solo se hai scelto più eventi).</>,
      <>Aggiungi {b('Google Sheets › Append Row in Sheet')}, collega l’account e scegli foglio e scheda. Colonne: Nome ← <code className="ig-code">{'{{ $json.body.data.name }}'}</code>, Email ← <code className="ig-code">{'{{ $json.body.data.email }}'}</code>, Telefono ← <code className="ig-code">{'{{ $json.body.data.phone }}'}</code>, Richiesta ← <code className="ig-code">{'{{ $json.body.data.request }}'}</code>, Data ← <code className="ig-code">{'{{ $json.body.created_at }}'}</code>.</>,
      <>Salva e accendi il workflow con l’interruttore {b('Active')}.</>,
    ],
    art: <Art label="Il foglio Google con la riga del nuovo contatto"><Win url="docs.google.com/spreadsheets">{SHEET}</Win></Art>,
  },
]

const webhook = {
  key: 'webhook', group: 'azioni', name: 'Webhook', tint: '#C2410C', shareable: true, shareWhat: 'il programma che riceve i dati',
  tagline: 'Avvisa altri programmi quando succede qualcosa: Zapier, Make, n8n, il tuo gestionale.',
  status: (s) => (s.actions?.webhook?.enabled && (s.actions.webhook.config?.endpoints || []).some((e) => e.enabled) ? 'connected' : 'todo'),
  guide: {
    why: 'Quando nella chat succede qualcosa che conta (un nuovo contatto, una prenotazione, una domanda a cui l’assistente non sa rispondere) lo mandiamo subito a un altro programma. Con Zapier, Make o n8n finisce in un foglio Google, nel CRM, su Slack o in una email, senza scrivere codice.',
    example: 'Ogni volta che un cliente lascia nome e telefono in chat, nel foglio «Contatti» del salone compare una riga nuova; la mattina dopo la segreteria li richiama uno per uno.',
    needs: [
      'Un account Zapier, Make o n8n, oppure un tuo server che riceve messaggi su un indirizzo https',
      'Un foglio Google, se segui l’esempio del nuovo contatto',
      'Dieci minuti',
    ],
    steps: (v, mode) => [
      { id: 'receiver', title: 'Prepara il punto d’arrivo', body: <>Un indirizzo https che riceve i dati. Scegli il programma che usi: l’esempio è «ogni nuovo contatto finisce in un foglio Google».</>, tabs: HOOK_TABS, tabsLabel: 'Programma che riceve i dati', cta: 'Ho copiato l’indirizzo' },
      mode === 'app'
        ? { id: 'add', title: 'Incolla l’indirizzo', body: 'Partiamo dall’evento «Nuovo contatto». Altri eventi e altri indirizzi li aggiungi dopo, nelle Impostazioni.', slot: 'add' }
        : { id: 'send', title: 'Manda l’indirizzo a chi gestisce il tuo assistente', body: 'Incollalo nel modulo in fondo alla pagina: arriva solo a chi ti ha mandato questa guida, che lo aggiunge e sceglie gli eventi con te.' },
      mode === 'app'
        ? { id: 'test', title: 'Invia un evento di prova', body: <>Zapier e Make imparano i campi da un esempio: premi il pulsante mentre aspettano (in n8n dopo {b('Listen for test event')}). Ha dati inventati e il campo <code className="ig-code">test</code> a <code className="ig-code">true</code>.</>, slot: 'test' }
        : { id: 'test', title: 'Ricevi l’evento di prova', body: <>Quando l’indirizzo è aggiunto, chiedi a chi gestisce l’assistente di premere {b('Invia un evento di prova')} mentre Zapier o Make aspettano l’esempio.</> },
      { id: 'sheet', title: 'Collega il foglio Google e accendi', body: 'Di’ al programma cosa fare con i dati: aggiungere una riga al foglio. Poi accendilo, altrimenti gli eventi veri non vengono usati.', tabs: SHEET_TABS, tabsLabel: 'Programma che riceve i dati', cta: 'L’ho fatto' },
      {
        id: 'live', title: 'Prova dal vivo', final: mode === 'app', open: v.standalone ? { label: 'Apri la pagina chat', url: v.standalone } : null,
        check: {
          intro: 'Cerchiamo un evento vero, mandato nell’ultima ora, arrivato al tuo indirizzo.',
          ok: () => 'L’evento vero è arrivato al tuo indirizzo: controlla la riga nel foglio.',
          codes: {
            no_event: 'Non è ancora partito nessun evento vero. Apri la pagina chat, lascia nome e telefono come farebbe un cliente, poi riprova. La scheda Prova non conta: lì gli invii sono simulati.',
            failed: (i) => <>È partito un evento, ma l’indirizzo non l’ha ricevuto: {hookError(i?.delivery)}. Ricontrolla l’indirizzo e che lo scenario sia acceso, poi riprova.</>,
            pending: 'L’evento è partito ed è in consegna: aspetta qualche secondo e riprova.',
            error: 'La prova non è riuscita: riprova tra poco.',
          },
        },
        body: <>Apri la pagina chat e lascia un contatto, come farebbe un cliente: in pochi secondi la riga compare nel foglio. Poi premi {b('Fai la prova')}.</>,
        art: <Art label="La chat e la riga del nuovo contatto nel foglio"><Win url="docs.google.com/spreadsheets">{SHEET}</Win></Art>,
      },
    ],
    check: {
      intro: 'Mandiamo un evento di prova a tutti gli indirizzi attivi e guardiamo cosa rispondono.',
      ok: (i) => <>Funziona: {i?.results?.length === 1 ? 'l’indirizzo ha' : `tutti gli indirizzi (${i?.results?.length || 0}) hanno`} risposto e ricevuto l’evento di prova.</>,
      codes: {
        none: 'Non c’è ancora nessun indirizzo attivo: aggiungilo al passaggio 2.',
        failed: (i) => <>Qualche indirizzo non ha ricevuto l’evento: {(i?.results || []).filter((r) => !r.ok).map((r) => `${r.url} (${hookError(r)})`).join('; ')}.</>,
        error: 'La verifica non è riuscita: riprova tra poco.',
      },
    },
    troubles: [
      { q: 'Zapier o Make non vedono l’evento di prova', a: 'Devono essere in attesa quando lo mandi: in Zapier premi Test trigger subito dopo, in Make lascia aperta la finestra «Determine data structure», in n8n premi Listen for test event. Poi premi di nuovo «Invia un evento di prova».' },
      { q: 'L’evento di prova arriva, quelli veri no', a: 'Lo scenario è spento: in Zapier premi Publish, in Make accendi ON, in n8n attiva Active e usa il Production URL. Controlla anche di aver scelto l’evento giusto e che la conversazione non sia una Prova.' },
      { q: 'Nello storico c’è «Nuovo tentativo programmato»', a: 'L’indirizzo non ha risposto o ha dato errore: riproviamo da soli dopo 1, 5 e 30 minuti, poi dopo 2 e 6 ore. Quando l’hai sistemato puoi premere «Invia di nuovo». La chat non viene mai rallentata.' },
      { q: 'Arriva due volte lo stesso evento', a: 'Succede se un invio è ripetuto (un nuovo tentativo o «Invia di nuovo»). Ogni evento ha un identificativo nel campo id e nell’intestazione webhook-id: se lo hai già visto, ignoralo.' },
      { q: 'Come so che il messaggio arriva davvero da noi?', a: 'Ogni messaggio è firmato con la chiave di firma dell’indirizzo, come previsto da Standard Webhooks (intestazioni webhook-id, webhook-timestamp e webhook-signature). Nelle Impostazioni trovi l’esempio di codice per controllarla. Con Zapier, Make e n8n puoi anche farne a meno.' },
      { q: 'Il mio indirizzo non viene accettato', a: 'Servono indirizzi https raggiungibili da internet. Indirizzi di una rete interna, localhost o indirizzi IP privati non sono ammessi, nemmeno tramite un reindirizzamento.' },
    ],
    handoff: { intro: 'Incolla qui l’indirizzo (https) che ti ha dato Zapier, Make o n8n.', fields: [{ key: 'webhook_url', label: 'Indirizzo del webhook', placeholder: 'https://hooks.zapier.com/…', pattern: /^https:\/\/[^\s<>"']{4,500}$/, bad: 'Serve un indirizzo che inizia con https://, copiato intero.' }] },
  },
}

/** A delivery's error in words (also used by the history in the app). */
export function hookError(r) {
  const e = String(r?.error || r?.last_error || '')
  if (/^timeout/.test(e)) return 'non ha risposto entro 8 secondi'
  if (/^private/.test(e)) return 'indirizzo di una rete interna, non ammesso'
  if (/^not_https/.test(e)) return 'serve un indirizzo https'
  if (/^dns/.test(e)) return 'il nome non esiste'
  if (/^bad_url/.test(e)) return 'indirizzo non valido'
  if (/^redirects/.test(e)) return 'troppi reindirizzamenti'
  if (/^limit/.test(e)) return 'troppi eventi in un’ora, invio sospeso'
  const code = r?.code || r?.last_code
  if (code === 404 || code === 410) return `l’indirizzo non esiste più (${code}): ricopialo`
  if (code === 401 || code === 403) return `accesso rifiutato (${code})`
  if (code) return `ha risposto con un errore (${code})`
  return 'connessione non riuscita'
}

// ------------------------------------------------------------------ API personalizzata

/** Connected = an action switched on that already got a real, valid answer from the system (item.tested_at). */
export const apiConnected = (row) => !!row?.enabled && (row.config?.items || []).some((i) => i.enabled !== false && i.tested_at)

const api = {
  key: 'api', group: 'azioni', name: 'API personalizzata', tint: '#0F766E', shareable: true, shareWhat: 'il sistema', video: '/guide/api-personalizzata.mp4',
  tagline: 'L’assistente usa un tuo sistema mentre risponde: stato di un ordine, disponibilità, ticket.',
  status: (s) => (apiConnected(s.actions?.api) ? 'connected' : 'todo'),
  guide: {
    why: 'Mentre risponde, l’assistente chiama un tuo sistema: legge lo stato di un ordine o una disponibilità, oppure apre un ticket dopo la conferma del cliente.',
    example: 'Un cliente chiede «dov’è il mio ordine 1043?»: l’assistente legge lo stato dal gestionale e risponde «spedito ieri, arriva giovedì».',
    needs: [
      'Un sistema con delle API (o uno sviluppatore che lo conosce): indirizzo, documentazione e, se serve, la chiave d’accesso',
      'Un caso vero per la prova, per esempio un numero d’ordine che esiste',
      'Attenzione: l’assistente non verifica chi scrive. Non usarla per dati personali o riservati',
    ],
    more: (p) => <ApiOverview {...p} />,
    steps: (v, mode) => mode === 'app' ? [
      { id: 'template', title: 'Scegli da dove partire', body: 'Il modo più veloce: incolla un esempio di chiamata o un pezzo di documentazione, e compiliamo noi.', slot: 'templates' },
      { id: 'build', title: 'Configura l’azione', body: 'Cosa deve fare, l’indirizzo del sistema con i dati da chiedere al cliente, cosa può dire. «Collegato» compare solo quando il sistema dà una risposta valida.', slot: 'build' },
      { id: 'on', title: 'Prova l’azione', final: true, body: <>Premi {b('Fai la prova')}: chiamiamo il sistema con i dati di esempio. Poi provala in chat, nella scheda {b('Prova')}.</> },
    ] : [
      { id: 'collect', title: 'Prepara cosa serve', body: <>L’indirizzo da chiamare e il metodo (GET per leggere, POST per creare qualcosa), come si accede (token, chiave in un’intestazione…), i nomi dei dati da mandare (es. <code className="ig-code">order_id</code>, <code className="ig-code">email</code>) e un esempio della risposta. La chiave d’accesso non mandarla per email: consegnala a voce.</>, cta: 'Ce l’ho' },
      { id: 'send', title: 'Manda indirizzo e documentazione', body: 'Arrivano solo a chi ti ha mandato questa guida, che configura l’azione.', slot: 'handoff' },
    ],
    check: {
      intro: 'Chiamiamo le azioni attive di sola lettura con i dati di esempio che hai salvato, e controlliamo che rispondano.',
      ok: (i) => <>Funziona: {i?.results?.length === 1 ? 'l’azione risponde' : `le azioni (${i?.results?.length || 0}) rispondono`} correttamente.</>,
      codes: {
        none: 'Non c’è ancora nessuna azione attiva da provare: torna al passaggio 2 e premi «Salva e attiva».',
        failed: (i) => <>Qualcosa non risponde: {(i?.results || []).filter((r) => !r.ok).map((r) => `«${r.name}» (${apiError(r)})`).join('; ')}.</>,
        error: 'La verifica non è riuscita: riprova tra poco.',
      },
    },
    troubles: [
      { q: 'La prova risponde 401 o 403', a: 'La chiave d’accesso manca, è sbagliata o non ha i permessi. Controlla il tipo di accesso (token, chiave in un’intestazione…) e incolla di nuovo la chiave.' },
      { q: 'La prova risponde 404', a: 'L’indirizzo non è giusto, oppure con i dati di esempio non c’è niente. Controlla le parti tra doppie graffe e prova con un caso che sai esistere.' },
      { q: 'L’assistente non usa l’azione', a: 'Riscrivi «quando usarla» con le parole dei clienti («dov’è il mio pacco», «a che punto è l’ordine») e controlla che l’azione sia attiva.' },
      { q: 'L’assistente risponde che non riesce a recuperare l’informazione', a: 'Succede quando nessuna informazione è spuntata o quando la risposta non contiene quelle spuntate. Apri l’azione, premi Collega e spunta cosa può dire. Il motivo preciso è nel registro qui sotto e, nella scheda Prova, in «Perché ha risposto così».' },
      { q: 'L’assistente dice cose che non sono nella risposta', a: 'Vede solo le informazioni spuntate: se ne manca una, spuntala. Se una non deve uscire, togli la spunta.' },
      { q: 'Il sistema è sulla nostra rete interna', a: 'Per sicurezza chiamiamo solo indirizzi https raggiungibili da internet: reti interne, localhost e indirizzi privati non sono ammessi, nemmeno tramite un reindirizzamento. Serve un indirizzo pubblico protetto da una chiave.' },
      { q: 'Cosa succede se il sistema non risponde?', a: 'Aspettiamo al massimo 10 secondi. Il cliente non vede errori tecnici: l’assistente si scusa e propone di lasciare un recapito. Il dettaglio lo trovi nel registro qui sotto.' },
    ],
    handoff: {
      intro: 'Incolla l’indirizzo del sistema e, se c’è, il link alla documentazione. La chiave d’accesso non scriverla qui.',
      fields: [
        { key: 'api_url', label: 'Indirizzo del sistema', placeholder: 'https://negozio.it/api/orders', pattern: /^https:\/\/[^\s<>"']{4,500}$/, bad: 'Serve un indirizzo che inizia con https://.' },
        { key: 'docs_url', label: 'Link alla documentazione', placeholder: 'https://…', pattern: /^https?:\/\/[^\s<>"']{4,500}$/, bad: 'Incolla il link intero, con https://.' },
      ],
    },
  },
}

export function apiError(r) {
  const c = String(r?.code || '')
  if (c === 'timeout') return 'nessuna risposta entro 10 secondi'
  if (c === 'private') return 'è un indirizzo di una rete interna, che l’assistente non può raggiungere da internet'
  if (c === 'not_https') return 'serve un indirizzo che inizia con https://'
  if (c === 'dns') return 'questo sito non esiste: controlla di aver scritto bene il nome dopo https://'
  if (c === 'too_big') return 'risposta troppo grande (oltre 256 KB)'
  if (c === 'bad_url') {
    // the server says what is wrong ("«negozio» non è un indirizzo completo…"): use its words
    const why = String(r?.error || '').replace(/^bad_url:\s*/, '')
    return why && !/^indirizzo non valido$/i.test(why) ? why.replace(/^./, (x) => x.toLowerCase()) : 'l’indirizzo non è scritto bene: controlla di averlo copiato intero'
  }
  if (c === 'redirects') return 'troppi reindirizzamenti'
  if (c === 'sample') return 'mancano i dati di esempio'
  const m = c.match(/^http_(\d+)$/)
  if (m) return ({ 401: 'accesso rifiutato (401): controlla la chiave', 403: 'accesso rifiutato (403): controlla i permessi della chiave', 404: 'non trovato (404)', 429: 'troppe richieste (429)' })[m[1]] || `il sistema ha risposto con un errore (${m[1]})`
  return 'connessione non riuscita'
}

// ------------------------------------------------------------------ Shopify

/** Connected = switched on, with a shop that answered when it was connected (actions shop_connect). */
export const shopifyConnected = (row) => !!row?.enabled && !!row?.config?.shop && row.config?.capabilities?.search !== false

/** A Shopify answer (connect, check, test search) in words. */
export function shopError(r) {
  const c = String(r?.code || '')
  return ({
    bad_shop: 'L’indirizzo del negozio non è giusto: serve quello che finisce con .myshopify.com (in Shopify: Impostazioni › Domini).',
    missing: 'Mancano dei dati: indirizzo del negozio, Client ID e Client secret.',
    bad_token: 'Il token non sembra un token Admin API: inizia con shpat_ ed è lungo. Copialo di nuovo, intero.',
    auth: 'Shopify non accetta le credenziali: ricopiale dal Dev Dashboard (App › la tua app › Impostazioni › Credenziali) e controlla che l’app sia installata sul negozio (passaggio 4).',
    not_permitted: 'L’app non è dello stesso negozio: va creata dal Dev Dashboard aperto dal pannello di questo negozio, non da un altro account (per esempio quello di un’agenzia).',
    scope: 'L’app non ha il permesso di leggere i prodotti: nel Dev Dashboard, pagina Versioni (Versions) dell’app, aggiungi read_products negli Ambiti (Scopes), premi Rilascia (Release) e collega di nuovo.',
    not_found: 'Non troviamo il negozio: controlla l’indirizzo .myshopify.com.',
    timeout: 'Shopify non ha risposto entro 8 secondi: riprova tra poco.',
    rate: 'Shopify ha ricevuto troppe richieste in poco tempo: riprova tra un minuto.',
    secrets_off: 'Le credenziali cifrate non sono ancora attive sulla piattaforma (segreto ACTIONS_SECRET_KEY).',
    none: 'Il negozio non è ancora collegato: torna al passaggio 5.',
    unavailable: 'Shopify non risponde in questo momento: riprova tra poco.',
  })[c] || 'Il collegamento non è riuscito: riprova tra poco.'
}

const DEV = 'dev.shopify.com/dashboard'
const shopify = {
  key: 'shopify', group: 'azioni', name: 'Shopify', tint: '#5E8E3E', shareable: true, shareWhat: 'il negozio',
  tagline: 'L’assistente cerca i prodotti del negozio e li mostra in chat, con prezzo e disponibilità del momento.',
  status: (s) => (shopifyConnected(s.actions?.shopify) ? 'connected' : 'todo'),
  guide: {
    why: 'Quando un cliente chiede «avete una borsa nera?» o «un regalo sotto i 50 euro», l’assistente cerca nel negozio in quel momento e propone pochi prodotti adatti, con foto, prezzo, disponibilità e varianti. Un pulsante apre la pagina del prodotto, dove si compra come sempre. Prezzi e disponibilità li legge dal negozio: non li inventa mai.',
    example: 'Una cliente scrive «cerco un regalo per mia mamma, sui 40 euro». L’assistente le mostra una candela profumata, un foulard e una tazza dipinta a mano, tutti disponibili e sotto i 40 euro; lei apre il foulard e lo compra.',
    needs: [
      'Un negozio Shopify (va bene anche un negozio di prova gratuito) e l’accesso come titolare, o con il permesso «Sviluppatore di app»',
      'Dieci minuti, la prima volta',
    ],
    steps: (v, mode) => [
      {
        id: 'dash', title: 'Apri il Dev Dashboard dal tuo negozio', site: { name: 'Pannello di Shopify', url: 'https://admin.shopify.com' },
        body: <>Nel pannello del negozio premi sul {b('nome del negozio')}, in alto a destra, e poi su {b('Dev Dashboard')}. In alternativa: {b('Impostazioni › App › Sviluppa app')}. Parti da qui: l’app deve essere della stessa organizzazione del negozio.</>,
        art: (
          <Art label="Il pannello di Shopify: menu del negozio con la voce Dev Dashboard">
            <Win url="admin.shopify.com/store/il-tuo-negozio" side={<Side items={['Home', 'Ordini', 'Prodotti', 'Clienti', 'Negozio online', 'Impostazioni']} />}>
              <Menu items={['Il tuo negozio', 'Gestisci account', { t: '</> Dev Dashboard', hl: true }, 'Esci']} />
            </Win>
          </Art>
        ),
      },
      {
        id: 'create', title: 'Crea l’app dell’assistente', site: { name: 'Dev Dashboard di Shopify', url: `https://${DEV}` },
        body: <>A sinistra apri {b('App')} (Apps) e premi {b('Crea un’app')} (Create app), in alto a destra. Scegli {b('Inizia dal Dev Dashboard')} (Start from Dev Dashboard), scrivi un nome (per esempio «Assistente») e premi {b('Crea')} (Create). Non serve scrivere codice.</>,
        art: (
          <Art label="Dev Dashboard: Apps nel menu a sinistra e il pulsante Create app">
            <Win url={DEV} side={<Side items={['Home', { t: 'App', hl: true }, 'Negozi']} />}>
              <Row end><Btn primary hl>Crea un’app</Btn></Row>
              <H>App</H>
              <Field label="Inizia dal Dev Dashboard" value="Assistente" hl />
              <Row end><Btn primary>Crea</Btn></Row>
            </Win>
          </Art>
        ),
      },
      {
        id: 'scope', title: 'Dai solo il permesso di leggere i prodotti', site: { name: 'Dev Dashboard di Shopify', url: `https://${DEV}` },
        body: <>Si apre la pagina {b('Versioni')} (Versions). In {b('URL dell’app')} (App URL) incolla l’indirizzo qui sotto e in {b('Ambiti')} (Scopes) scrivi <code className="ig-code">read_products</code>, nient’altro. Lascia vuoto {b('URL di reindirizzamento consentiti')} (Allowed redirection URLs) e premi {b('Rilascia')} (Release). L’assistente potrà solo leggere i prodotti: niente ordini, niente clienti, nessuna modifica.</>,
        copy: [{ label: 'URL dell’app (App URL)', value: 'https://www.wisiagent.com' }, { label: 'Ambiti (Scopes)', value: 'read_products' }],
        art: (
          <Art label="La pagina Versioni: URL dell’app, Ambiti con read_products, poi Rilascia">
            <Win url={DEV} side={<Side items={['Panoramica', { t: 'Versioni', hl: true }, 'Impostazioni']} />}>
              <Field label="URL dell’app" value="https://www.wisiagent.com" mono />
              <Field label="Ambiti" value="read_products" mono hl />
              <Field label="URL di reindirizzamento consentiti" value=" " />
              <Row end><Btn primary hl>Rilascia</Btn></Row>
            </Win>
          </Art>
        ),
      },
      {
        id: 'install', title: 'Installa l’app sul negozio', site: { name: 'Dev Dashboard di Shopify', url: `https://${DEV}` },
        body: <>Nel Dev Dashboard torna alla pagina dell’app «Assistente». Nel riquadro {b('Installazioni')} (Installs) premi {b('Installa app')} (Install app), scegli il tuo negozio e premi {b('Installa')} (Install). Shopify mostra il permesso che chiede: leggere i prodotti.</>,
        art: (
          <Art label="La pagina dell’app: riquadro Installazioni con il pulsante Installa app">
            <Win url={DEV} side={<Side items={[{ t: 'Panoramica', hl: true }, 'Versioni', 'Impostazioni']} />}>
              <H>Assistente</H>
              <Field label="Installazioni" value="Nessuna installazione" />
              <Row end><Btn primary hl>Installa app</Btn></Row>
            </Win>
          </Art>
        ),
      },
      mode === 'app'
        ? {
            id: 'connect', title: 'Copia le credenziali e collega il negozio', site: { name: 'Dev Dashboard di Shopify', url: `https://${DEV}` },
            body: <>Nel Dev Dashboard apri {b('App › Assistente')} (il nome della tua app) {b('› Impostazioni')} (Settings). Nel riquadro {b('Credenziali')} (Credentials) copia {b('Client ID')} e {b('Client secret')} (il secret si vede con l’icona dell’occhio). Non sono nelle Impostazioni del negozio.</>,
            art: (
              <Art label="Dev Dashboard, Impostazioni dell’app: il riquadro Credenziali con Client ID e Client secret">
                <Win url={DEV} side={<Side items={['Panoramica', 'Versioni', { t: 'Impostazioni', hl: true }]} />}>
                  <H>Credenziali</H>
                  <Field label="Client ID" value="3f9a2c…e71b" mono hl />
                  <Field label="Client secret" value="•••••••••••• 👁" mono hl />
                </Win>
              </Art>
            ),
            slot: 'connect',
          }
        : {
            id: 'send', title: 'Manda l’indirizzo e il Client ID', site: { name: 'Dev Dashboard di Shopify', url: `https://${DEV}` },
            body: <>Nel Dev Dashboard apri {b('App › Assistente')} (il nome della tua app) {b('› Impostazioni')} (Settings): nel riquadro {b('Credenziali')} (Credentials) c’è il {b('Client ID')}. Mandalo con l’indirizzo del negozio (finisce con .myshopify.com). Il {b('Client secret')} non scriverlo qui e non mandarlo per email: inseritelo insieme, a voce o in videochiamata.</>,
            art: (
              <Art label="Dev Dashboard, Impostazioni dell’app: il riquadro Credenziali con il Client ID">
                <Win url={DEV} side={<Side items={['Panoramica', 'Versioni', { t: 'Impostazioni', hl: true }]} />}>
                  <H>Credenziali</H>
                  <Field label="Client ID" value="3f9a2c…e71b" mono hl />
                  <Field label="Client secret" value="••••••••••••" mono />
                </Win>
              </Art>
            ),
            slot: 'handoff',
          },
      ...(mode === 'app' ? [
        { id: 'caps', title: 'Scegli cosa può fare', body: 'Si cambia quando vuoi, anche dopo.', slot: 'caps' },
        {
          id: 'try', title: 'Prova una ricerca vera', final: true,
          body: <>Premi {b('Fai la prova')}: leggiamo il negozio e contiamo i prodotti che l’assistente può mostrare. Serve almeno un prodotto in vendita.</>,
          art: (
            <Art label="La chat: l’assistente propone due prodotti sotto i 30 euro con foto, prezzo e pulsante">
              <Phone title="Assistente" sub="online">
                <Bubble me>Un regalo sotto i 30 euro?</Bubble>
                <Bubble>Ecco due idee, entrambe disponibili:</Bubble>
                <Bubble hl>Candela al fico · 24,00 € · Vedi il prodotto ↗</Bubble>
                <Bubble hl>Tazza dipinta · 18,50 € · Vedi il prodotto ↗</Bubble>
              </Phone>
            </Art>
          ),
        },
      ] : []),
    ],
    check: {
      intro: 'Leggiamo il negozio con le credenziali salvate e contiamo i prodotti che l’assistente può mostrare.',
      ok: (i) => <>Funziona: «{i?.name}» risponde. {i?.online} {i?.online === 1 ? 'prodotto è' : 'prodotti sono'} in vendita sul Negozio online, {i?.available} con disponibilità: l’assistente li può mostrare in chat.{i?.password ? ' Avviso: il negozio è protetto da password. I prodotti si vedono lo stesso in chat, ma chi apre la pagina del prodotto trova la richiesta della password finché non apri il negozio (pannello di Shopify › Negozio online › Preferenze).' : ''}{i?.orders_maybe_off ? ` Avviso: il negozio è sul piano «${i.plan}». Con la prova gratuita o senza un piano attivo la cassa di Shopify può mostrare «Questo negozio non è ancora configurato per ricevere ordini»: i clienti vedono i prodotti e riempiono il carrello, ma non possono pagare finché non scegli un piano (pannello di Shopify › Impostazioni › Piano).` : ''}{i?.extra?.length ? ` Attenzione: l’app ha anche i permessi ${i.extra.join(', ')}, che non servono.` : ''}</>,
      codes: {
        none: 'Il negozio non è ancora collegato: torna al passaggio 5.',
        no_products: (i) => <>Il negozio risponde, ma {i?.online ? `nessuno dei ${i.online} prodotti pubblicati sul Negozio online è disponibile` : 'nessun prodotto attivo è pubblicato sul Negozio online'}: l’assistente non avrebbe niente da mostrare. In Shopify apri {b('Prodotti')}, scegli un prodotto, metti lo stato {b('Attivo')}, in {b('Canali di vendita')} spunta {b('Negozio online')} e controlla che la quantità non sia 0. Salva e riprova.{i?.admin && <> <a href={i.admin} target="_blank" rel="noopener">Apri i prodotti in Shopify ↗</a></>}</>,
        auth: shopError({ code: 'auth' }), scope: shopError({ code: 'scope' }), not_permitted: shopError({ code: 'not_permitted' }),
        not_found: shopError({ code: 'not_found' }), bad_shop: shopError({ code: 'bad_shop' }), timeout: shopError({ code: 'timeout' }),
        rate: shopError({ code: 'rate' }), unavailable: shopError({ code: 'unavailable' }),
        error: 'La verifica non è riuscita: riprova tra poco.',
      },
    },
    troubles: [
      { q: 'Non trovo la voce Dev Dashboard o «Sviluppa app»', a: 'Serve l’accesso come titolare del negozio, oppure un collaboratore con il permesso «Sviluppatore di app». Chiedi al titolare di dartelo in Impostazioni › Utenti, o di seguire lui questi passaggi.' },
      { q: 'Dice che le credenziali non sono valide', a: 'Ricopia Client ID e Client secret dal Dev Dashboard: App › la tua app › Impostazioni (Settings) › Credenziali (Credentials) (il secret si mostra con l’icona a forma di occhio). Controlla anche che l’app sia installata sul negozio.' },
      { q: 'Dice che l’app non è dello stesso negozio', a: 'Shopify lascia usare questo collegamento solo alle app della stessa organizzazione del negozio. Se l’app l’ha creata un’agenzia dal suo account, rifalla partendo dal pannello del negozio (passaggio 1).' },
      { q: 'Dice che manca il permesso di leggere i prodotti', a: 'Nel Dev Dashboard, pagina Versioni (Versions) dell’app, aggiungi read_products negli Ambiti (Scopes) e premi Rilascia (Release). Se Shopify lo chiede, approva l’aggiornamento nel pannello del negozio. Poi collega di nuovo.' },
      { q: 'Un prodotto non compare mai', a: 'L’assistente mostra solo i prodotti attivi e in vendita sul canale Negozio online. Gli esauriti compaiono solo se hai acceso «Mostrare anche i prodotti esauriti» nelle Impostazioni. Se il nome è molto diverso da come lo cerca un cliente, aggiungi tag o una categoria al prodotto.' },
      { q: 'Il prezzo in chat è diverso da quello sul sito', a: 'L’assistente legge il prezzo del prodotto in quel momento, nella valuta principale del negozio. Sconti automatici al carrello, codici sconto e prezzi di altri mercati o valute li vede solo il checkout.' },
      { q: 'Alla cassa Shopify dice «Questo negozio non è ancora configurato per ricevere ordini»', a: 'Non dipende dall’assistente: Shopify non accetta ancora pagamenti su quel negozio. Succede di solito con la prova gratuita o quando non c’è un piano attivo. Scegli un piano nel pannello di Shopify › Impostazioni › Piano e controlla che in Impostazioni › Pagamenti ci sia un metodo di pagamento attivo. Per una prova senza piano usa un negozio di sviluppo con il gateway di prova («Bogus»). La verifica qui ti avvisa quando il piano del negozio è una prova o non è attivo, ma Shopify non dice con certezza se accetta ordini.' },
      { q: 'Come funziona lo stato degli ordini? È sicuro?', a: 'Il cliente chiede «dov’è il mio pacco?» e in chat compare un riquadro: scrive lì l’email dell’ordine e il numero, riceve un codice di 6 cifre via email (con il nome e l’aspetto della tua attività) e vede l’ordine: stato, prodotti, totale, data, corriere e «Segui il pacco». Niente indirizzo né dati di pagamento. Email, numero e codice non arrivano all’assistente e non restano in chiaro nel registro. Se i dati non corrispondono la risposta è sempre la stessa. Il codice scade dopo 10 minuti; tentativi e invii sono limitati. Su Telegram e WhatsApp l’assistente rimanda alla chat sul sito.' },
      { q: 'Lo stato degli ordini non trova un ordine vecchio', a: 'Con read_orders Shopify dà solo gli ordini degli ultimi 60 giorni. Per quelli più vecchi aggiungi read_all_orders negli Ambiti (Scopes) dell’app, premi Rilascia (Release) e ricontrolla dalle impostazioni.' },
      { q: 'Cosa succede se Shopify non risponde?', a: 'L’assistente lo dice al cliente, non dà prezzi né disponibilità e propone di riprovare o di guardare sul sito. Il motivo preciso è nel registro qui sotto.' },
      { q: 'Ho un’app personalizzata vecchia, con un token shpat_', a: 'Le app create nel pannello di Shopify prima del 2026 continuano a funzionare: quando colleghi il negozio scegli «Ho già un token Admin API». Controlla che abbia solo il permesso di lettura dei prodotti.' },
    ],
    handoff: {
      intro: 'Incolla l’indirizzo del negozio e il Client ID dell’app. Il Client secret non scriverlo qui.',
      fields: [
        { key: 'shop_domain', label: 'Indirizzo del negozio', placeholder: 'nome-negozio.myshopify.com', pattern: /^[A-Za-z0-9][A-Za-z0-9.-]{0,80}(\.myshopify\.com)?$/, bad: 'Serve l’indirizzo che finisce con .myshopify.com.' },
        { key: 'app_client_id', label: 'Client ID', placeholder: 'es. 3f9a…', pattern: /^[A-Za-z0-9_-]{8,200}$/, bad: 'Copia il Client ID intero, senza spazi.' },
      ],
    },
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
  webhook, api, shopify,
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
    botUrl: server.bot_url || '',
    whatsappWebhook: server.whatsapp_webhook || '', whatsappWebhookShort: short(server.whatsapp_webhook?.replace(/^https?:\/\//, ''), 34),
  }
}
