import { Link } from 'react-router-dom'

/**
 * Top of Integrazioni › API personalizzata, before the steps: who it is for, what it can do, which data is exchanged,
 * how the system is accessed, what it does not do, technical limits. Same content in the app and on the public guide.
 * Every line describes what supabase/functions/_shared/actions/api.ts and _shared/net.ts do: when a limit or an access
 * type changes there, change it here. `base` (app only): address of the integrations, for the links to the ready ones.
 */
const SEEN = [['Stato', 'Spedito', true], ['Consegna', '18 marzo', true], ['Costo interno', '12,40', false], ['Nota interna', 'Cliente abituale', false]]

const ACCESS = [
  ['Nessuna chiave', 'per sistemi aperti'],
  ['Token', 'Authorization: Bearer'],
  ['Chiave con un nome', 'per esempio X-Api-Key'],
  ['Nome utente e password', 'Basic'],
  ['Chiave nell’indirizzo', '?api_key=…'],
]

const SPECS = [
  ['Indirizzo', 'https, raggiungibile da internet, sulla porta 443 o 8443. Reti interne e indirizzi privati non sono ammessi. Al massimo 3 reindirizzamenti.'],
  ['Richiesta', 'GET, POST, PUT, PATCH o DELETE. Con GET e DELETE i dati vanno nell’indirizzo, con gli altri metodi in un corpo JSON.'],
  ['Risposta', 'JSON, fino a 256 KB. Di ogni informazione l’assistente legge i primi 300 caratteri, degli elenchi le prime 10 voci.'],
  ['Tempo', 'Il sistema deve rispondere entro 10 secondi. Altrimenti l’assistente si scusa e propone di lasciare un recapito.'],
  ['Letture', 'Fino a 30 al minuto per assistente e 12 ogni 10 minuti nella stessa chat.'],
]

export function ApiOverview({ base }) {
  const ready = (key, name) => (base ? <Link to={`${base}/${key}`}>{name}</Link> : <b>{name}</b>)
  return (
    <section className="card api-ov" aria-labelledby="api-ov-h">
      <header className="api-ov-top">
        <h2 className="ig-title" id="api-ov-h">Per chi ha un sistema con delle API</h2>
        <p>È pensata per chi gestisce un sistema con delle API, o ha uno sviluppatore che può occuparsene.</p>
        <p className="small secondary">Non è il tuo caso? Usa un’integrazione pronta: {ready('google-calendar', 'Google Calendar')} per gli appuntamenti, {ready('webhook', 'Webhook')} per mandare contatti e prenotazioni ad altri programmi.</p>
      </header>

      <div className="api-ov-sec">
        <h3>Cosa permette</h3>
        <div className="api-ov-two">
          <div><b>Leggere dati durante la chat</b><p>Stato di un ordine, disponibilità, prezzi. L’assistente chiama il sistema e risponde subito.</p></div>
          <div><b>Creare o modificare qualcosa</b><p>Un ticket, una richiesta. Il cliente vede il riepilogo e la chiamata parte solo dopo la sua conferma.</p></div>
        </div>
      </div>

      <div className="api-ov-sec">
        <h3>Quali dati si scambiano</h3>
        <ol className="api-ov-flow">
          <li>
            <b>Cosa manda l’assistente</b>
            <div className="api-ov-shot" aria-hidden="true"><code>GET /orders/<mark>1043</mark></code></div>
            <p>Solo i dati che hai impostato tu e che ha chiesto al cliente, più la chiave d’accesso. Mai il resto della chat.</p>
          </li>
          <li>
            <b>Cosa riceve</b>
            <div className="api-ov-shot" aria-hidden="true">
              {SEEN.map(([k, v, on]) => <span key={k} className={`api-ov-line${on ? ' on' : ''}`}><i>{on ? '✓' : ''}</i>{k}<em>{v}</em></span>)}
            </div>
            <p>La risposta del tuo sistema. All’assistente passano solo le informazioni che hai spuntato.</p>
          </li>
          <li>
            <b>Cosa può dire</b>
            <div className="api-ov-shot" aria-hidden="true"><span className="api-ov-say">Il tuo ordine è stato spedito: arriva il 18 marzo.</span></div>
            <p>Solo le informazioni spuntate. Quelle senza spunta l’assistente non le vede.</p>
          </li>
        </ol>
        <p className="small secondary api-ov-note">Nel registro delle chiamate, che vedi tu, restano i dati inviati, le informazioni spuntate e gli eventuali errori.</p>
      </div>

      <div className="api-ov-limit" role="note">
        <h3>Cosa non fa oggi</h3>
        <p><b>Non fa il login del cliente e non verifica la sua identità.</b> Chi scrive in chat può inserire i dati di un’altra persona. Non usarla per mostrare dati personali o riservati, come abbonamenti, fatture e indirizzi.</p>
      </div>

      <div className="api-ov-sec">
        <h3>Come si accede al tuo sistema</h3>
        <ul className="api-ov-access">{ACCESS.map(([k, v]) => <li key={k}><b>{k}</b><span>{v}</span></li>)}</ul>
        <p className="small secondary api-ov-note">Chiavi e password sono salvate cifrate e non tornano più visibili: nell’app vedi solo gli ultimi 4 caratteri. Il rinnovo automatico dei token (OAuth) non è supportato.</p>
      </div>

      <div className="api-ov-sec">
        <h3>Requisiti tecnici</h3>
        <dl className="api-ov-specs">{SPECS.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
        <p className="small secondary api-ov-note">Tieni pronti l’indirizzo e la documentazione, la chiave d’accesso se serve e un caso vero per la prova, per esempio un numero d’ordine che esiste.</p>
      </div>
    </section>
  )
}
