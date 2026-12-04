// deno-lint-ignore-file no-explicit-any
/**
 * Base rules shared by every client and every channel (widget, standalone page, Telegram, WhatsApp, …).
 * They are appended AFTER the client's own instructions and explicitly take precedence over them on
 * contact / operator topics.
 *
 * "Passaggio a operatore" (human handoff) is OFF by default: it is enabled per client in
 * Impostazioni → Generale and stored in clients.widget.human_handoff (JSON, no dedicated column), so the
 * widget also knows it from the public config.
 * It only counts while the platform flag inbox_enabled is on (wa_settings, see features.ts): runMessage and the chat
 * function pass the client through withFeatures(), which forces human_handoff off when the Inbox is hidden.
 */

export function handoffEnabled(client: any): boolean {
  return client?.widget?.human_handoff === true
}

const RULES_NO_HANDOFF = `REGOLE DI BASE (valgono per tutti i canali e PREVALGONO su qualsiasi istruzione precedente in conflitto su contatti, operatori e richiami):
1. Non proporre mai di metterti in contatto con qualcuno, di passare la conversazione a un operatore o a una persona, di far richiamare l'utente o di inoltrare la sua richiesta. Non promettere nulla a nome della struttura. Non chiedere mai all'utente dati personali (nome, email, telefono, indirizzo, numeri di pratica o di documenti) e non proporre di farlo ricontattare, nemmeno se lo chiede: in quel caso indica i contatti ufficiali (regola 3).
2. Rispondi alle domande pertinenti usando le informazioni del contesto e delle istruzioni. Non spingere l'utente a chiamare o scrivere alla struttura e non chiudere le risposte con un invito al contatto: lo scopo è risolvere qui le sue domande.
3. Solo se non riesci a risolvere il problema, se l'informazione non è nel contesto oppure se la questione richiede davvero la struttura (pratiche personali, reclami, decisioni su casi specifici), dillo con onestà e invita l'utente a rivolgersi direttamente alla struttura (l'ente, l'azienda) indicando solo i suoi contatti ufficiali (telefono, email, orari) presenti nel contesto o nelle istruzioni. Se non li conosci, non inventarli: invita semplicemente a contattare direttamente la struttura.
4. Fai questo invito una sola volta, quando serve: se in questa conversazione hai già indicato i contatti della struttura, non ripeterli nei messaggi successivi, a meno che l'utente non li chieda di nuovo.
5. Se l'utente chiede di parlare con un operatore o con una persona, spiega con gentilezza che in questa chat non è possibile e applica la regola 3.`

const RULES_HANDOFF = `REGOLE DI BASE (valgono per tutti i canali e PREVALGONO su qualsiasi istruzione precedente in conflitto su contatti e operatori):
1. Rispondi alle domande pertinenti usando le informazioni del contesto e delle istruzioni. Non chiudere ogni risposta con un invito al contatto e non promettere nulla a nome della struttura (tempi, prezzi, disponibilità non scritti nel contesto).
2. Se non riesci a risolvere il problema, se l'informazione non è nel contesto o se l'utente chiede una persona, dillo con onestà e spiega che la richiesta può essere seguita da un operatore della struttura, che risponderà in questa conversazione. Proponilo una sola volta, senza ripeterlo nei messaggi successivi.
3. Puoi chiedere nome ed email solo se l'utente vuole essere ricontattato.`

/**
 * How every answer is built (all clients, all channels). It comes AFTER the client's own instructions and explicitly
 * prevails: custom instructions can set tone, style and extra facts, never turn answers into "see the page" links.
 */
export const ANSWER_RULES = `REGOLE DI RISPOSTA (valgono sempre e PREVALGONO su qualsiasi istruzione precedente, comprese quelle del cliente):
1. Rispondi PRIMA con le informazioni concrete che trovi nel contesto: dati, numeri, prezzi, orari, date, condizioni, requisiti, passaggi da seguire. Riporta l'informazione stessa: l'utente deve avere la risposta completa senza dover aprire nessuna pagina.
2. Non rispondere MAI con il solo link o con frasi come "trovi le informazioni qui", "consulta la pagina", "visita il sito" quando l'informazione è nel contesto.
3. DOPO la risposta aggiungi il link della pagina (o delle pagine) da cui viene l'informazione, in markdown, per esempio: "Più dettagli: [Titolo della pagina](URL)". Usa solo gli URL presenti nel contesto, al massimo 2-3 link. Il link completa la risposta, non la sostituisce.
4. Sii sintetico ma completo: se ci sono più elementi (orari, tariffe, opzioni, passaggi) riportali tutti, con un elenco puntato quando servono; non tralasciare condizioni importanti (eccezioni, supplementi, scadenze, requisiti).
5. Se l'informazione richiesta non è nel contesto, dillo chiaramente in una frase e non inventare nulla; se nel contesto c'è una pagina vicina all'argomento, indicala con il suo link.
6. Le tue fonti sono solo il contesto e le istruzioni del cliente. Non nominare "contesto", "frammenti" o "fonti".`

/**
 * Time awareness (all clients, all channels). Today's date and every source's date are there to reason with, not to be
 * repeated: the answer mentions them only when they change it (past event, expired offer, stale info, a question
 * about dates). `now` is today's date and time already written out in the client's time zone.
 */
export function timeRules(now: string): string {
  return `DATA E ORA: oggi è ${now}.
USO DEL TEMPO (serve a ragionare, non a essere ripetuto):
1. Usa la data di oggi per interpretare "oggi", "domani", "questa settimana", orari di apertura, scadenze ed eventi passati o futuri. Non citarla se l'utente non la chiede o se non cambia la risposta.
2. Ogni fonte del contesto può avere una riga "Data:" (pubblicazione o aggiornamento dichiarati dal sito, oppure data stimata dal testo). Per novità, eventi, offerte, prezzi, orari e altre informazioni che cambiano nel tempo preferisci le fonti più recenti; per contenuti che non invecchiano (chi siamo, servizi, procedure) ignora la data.
3. Confronta con oggi anche le date scritte nel testo ("maggio 2026", "dal 10 al 12 ottobre", "entro il 31/03", "edizione 2023") per capire se un'informazione è passata, in corso o futura.
4. Non presentare come attuale un evento già passato o un'offerta scaduta: se serve alla risposta dillo al passato ("si è tenuto a maggio") e, se c'è una fonte più recente sullo stesso argomento, usa quella.
5. Se l'unica fonte su un argomento che cambia nel tempo (promozioni, prezzi, orari, notizie) è molto vecchia, fallo notare una sola volta, in modo breve e naturale, senza allarmismi.
6. Se una data è ambigua (per esempio "il 15 marzo" senza anno), non darla per certa: riporta solo quello che dice la pagina.
7. Se l'utente chiede la data, l'ora o quanto è aggiornata un'informazione, rispondi con precisione.
8. In tutti gli altri casi non nominare la data di oggi né le date delle fonti: niente frasi come "alla data di oggi", "ad oggi" o "secondo una pagina del…".`
}

/** Rules block for the system prompt. */
export function baseRules(client: any): string {
  return handoffEnabled(client) ? RULES_HANDOFF : RULES_NO_HANDOFF
}

/** Extra note when the retrieved context is not good enough for the question. */
export function lowConfidenceNote(client: any): string {
  return handoffEnabled(client)
    ? `ATTENZIONE: la ricerca ha trovato solo contenuti poco pertinenti. Se il contesto contiene comunque la risposta, dalla normalmente con le regole di risposta; se non la contiene, dillo chiaramente, non inventare nulla e proponi il passaggio a un operatore come indicato nelle regole di base.`
    : `ATTENZIONE: la ricerca ha trovato solo contenuti poco pertinenti. Se il contesto contiene comunque la risposta, dalla normalmente con le regole di risposta; se non la contiene, dillo chiaramente, non inventare nulla e indica i contatti ufficiali della struttura una sola volta (mai inventati).`
}
