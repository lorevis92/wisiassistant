/** Texts the actions layer writes itself, without the model (kept apart from index.ts to avoid an import cycle). */
// ------------------------------------------------------------------ texts the server writes itself (no model)
const TXT: Record<string, Record<string, string>> = {
  it: {
    cancelled: 'Va bene, non ho fatto nessuna modifica. Posso aiutarti con altro?',
    expired: 'Questa richiesta è scaduta e non è stata eseguita. Se vuoi, la rifacciamo insieme: dimmi pure.',
    already_done: 'Questa richiesta è già stata confermata: non serve fare altro.',
    already_closed: 'Questa richiesta non è più attiva. Se vuoi, ripartiamo da capo: dimmi pure.',
    in_progress: 'Sto già completando questa richiesta, un attimo.',
    failed: 'Mi dispiace, in questo momento non riesco a completare l’operazione. Se vuoi, lasciami il tuo nome e un recapito (telefono o email): ti ricontattiamo noi il prima possibile.',
    failed_known: 'Mi dispiace, in questo momento non riesco a completare l’operazione. Ho già i tuoi dati: li passo a chi se ne occupa, così ti ricontattiamo il prima possibile.',
    test: 'Prova: in una chat vera l’operazione sarebbe eseguita adesso. Qui non è stato scritto niente da nessuna parte.',
    confirm_title: 'Da confermare',
    confirm_btn: 'Conferma',
    go_on: 'Dimmi pure come vuoi procedere.',
    cancel_btn: 'Annulla',
  },
  en: {
    cancelled: 'All right, I haven’t changed anything. Can I help with something else?',
    expired: 'This request has expired and was not carried out. If you like, we can do it again together.',
    already_done: 'This request has already been confirmed: nothing else to do.',
    already_closed: 'This request is no longer active. If you like, we can start again.',
    in_progress: 'I’m already completing this request, one moment.',
    failed: 'Sorry, I can’t complete this right now. If you like, leave me your name and a phone number or email and we’ll get back to you as soon as possible.',
    failed_known: 'Sorry, I can’t complete this right now. I already have your details: I’ll pass them on so we can get back to you as soon as possible.',
    test: 'Test: in a real chat the operation would run now. Nothing was written anywhere.',
    confirm_title: 'To confirm',
    confirm_btn: 'Confirm',
    go_on: 'Tell me how you would like to go on.',
    cancel_btn: 'Cancel',
  },
  de: {
    cancelled: 'In Ordnung, ich habe nichts geändert. Kann ich sonst noch helfen?',
    expired: 'Diese Anfrage ist abgelaufen und wurde nicht ausgeführt. Wenn du möchtest, machen wir sie noch einmal.',
    already_done: 'Diese Anfrage wurde bereits bestätigt: Es ist nichts weiter zu tun.',
    already_closed: 'Diese Anfrage ist nicht mehr aktiv. Wenn du möchtest, fangen wir neu an.',
    in_progress: 'Ich schließe diese Anfrage gerade ab, einen Moment.',
    failed: 'Das tut mir leid, im Moment kann ich das nicht abschließen. Wenn du möchtest, hinterlasse deinen Namen und eine Telefonnummer oder E-Mail: Wir melden uns so bald wie möglich.',
    failed_known: 'Das tut mir leid, im Moment kann ich das nicht abschließen. Ich habe deine Daten bereits und gebe sie weiter, damit wir uns so bald wie möglich melden.',
    test: 'Test: In einem echten Chat würde der Vorgang jetzt ausgeführt. Es wurde nichts gespeichert.',
    confirm_title: 'Zu bestätigen',
    confirm_btn: 'Bestätigen',
    go_on: 'Sag mir, wie du weitermachen möchtest.',
    cancel_btn: 'Abbrechen',
  },
  fr: {
    cancelled: 'Très bien, je n’ai rien modifié. Puis-je t’aider pour autre chose ?',
    expired: 'Cette demande a expiré et n’a pas été effectuée. Si tu veux, on la refait ensemble.',
    already_done: 'Cette demande a déjà été confirmée : il n’y a rien d’autre à faire.',
    already_closed: 'Cette demande n’est plus active. Si tu veux, on recommence.',
    in_progress: 'Je termine déjà cette demande, un instant.',
    failed: 'Désolé, je ne peux pas terminer l’opération pour le moment. Si tu veux, laisse-moi ton nom et un téléphone ou un e-mail : nous te recontacterons au plus vite.',
    failed_known: 'Désolé, je ne peux pas terminer l’opération pour le moment. J’ai déjà tes coordonnées : je les transmets pour qu’on te recontacte au plus vite.',
    test: 'Test : dans une vraie conversation l’opération serait effectuée maintenant. Rien n’a été enregistré.',
    confirm_title: 'À confirmer',
    confirm_btn: 'Confirmer',
    go_on: 'Dis-moi comment tu veux continuer.',
    cancel_btn: 'Annuler',
  },
  es: {
    cancelled: 'De acuerdo, no he cambiado nada. ¿Te ayudo con algo más?',
    expired: 'Esta solicitud ha caducado y no se ha realizado. Si quieres, la hacemos de nuevo juntos.',
    already_done: 'Esta solicitud ya está confirmada: no hace falta nada más.',
    already_closed: 'Esta solicitud ya no está activa. Si quieres, empezamos de nuevo.',
    in_progress: 'Ya estoy completando esta solicitud, un momento.',
    failed: 'Lo siento, ahora mismo no puedo completar la operación. Si quieres, déjame tu nombre y un teléfono o correo y te contactaremos lo antes posible.',
    failed_known: 'Lo siento, ahora mismo no puedo completar la operación. Ya tengo tus datos: se los paso a quien se encarga para que te contactemos lo antes posible.',
    test: 'Prueba: en un chat real la operación se realizaría ahora. No se ha guardado nada.',
    confirm_title: 'Por confirmar',
    confirm_btn: 'Confirmar',
    go_on: 'Dime cómo quieres seguir.',
    cancel_btn: 'Cancelar',
  },
}
export const langOf = (v: unknown, client?: any) => {
  const l = String(v || '').slice(0, 2).toLowerCase()
  if (TXT[l]) return l
  const c = String(client?.language || '').slice(0, 2)
  return TXT[c] ? c : 'it'
}
export const t = (lang: string, key: string) => (TXT[lang] || TXT.it)[key] || TXT.it[key]

