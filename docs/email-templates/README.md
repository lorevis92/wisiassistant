# Template email di WiSiAgent

Template HTML per le email di autenticazione di Supabase, nello stesso stile delle email inviate dalle nostre
funzioni (invito al team, report, escalation, prenotazioni): stile WiSiAgent chiaro, leggibile in ogni client di
posta (tabelle e stili in linea, niente font esterni), pulsante rosso ben visibile e sempre il link anche come testo
per chi non vede il pulsante. L'unica immagine è il logo, preso da `https://www.wisiagent.com/brand/wisiagent-email.png`; in fondo
c'è il contatto mail@wisiagent.com. La tabella rapida (modello, oggetto, file) è in `LEGGIMI.md`.

## Dove incollarli

Supabase → **Authentication → Email Templates**: per ogni voce apri la scheda, incolla l'**oggetto** nel campo
*Subject* e il contenuto del file nel campo *Message body* (modalità *Source* / HTML), poi **Save**.

| File | Voce in Supabase | Oggetto | Variabili usate |
|---|---|---|---|
| `conferma-registrazione.html` | **Confirm signup** | Conferma la tua email per entrare in WiSiAgent | `{{ .ConfirmationURL }}`, `{{ .Email }}` |
| `invito.html` | **Invite user** | Ti hanno invitato su WiSiAgent | `{{ .ConfirmationURL }}` |
| `link-magico.html` | **Magic Link** | Il tuo link per accedere a WiSiAgent | `{{ .ConfirmationURL }}`, `{{ .Token }}` |
| `cambio-email.html` | **Change Email Address** | Conferma il nuovo indirizzo email di WiSiAgent | `{{ .ConfirmationURL }}`, `{{ .Email }}`, `{{ .NewEmail }}` |
| `reset-password.html` | **Reset Password** | Scegli una nuova password per WiSiAgent | `{{ .ConfirmationURL }}` |
| `riconferma-identita.html` | **Reauthentication** | Il tuo codice di verifica WiSiAgent | `{{ .Token }}` |

Note:
- **Progetto condiviso.** I template di Supabase valgono per tutto il progetto, quindi anche per le altre app che
  usano lo stesso progetto: i loro utenti riceverebbero email firmate WiSiAgent. Se il progetto è condiviso, valuta
  prima con chi gestisce le altre app (oppure adatta il testo).
- `invito.html` è il template "Invite user" usato quando inviti nel team una persona che non ha ancora un account
  (la funzione `send-invite` usa la stessa grafica per le persone che hanno già un account, via Resend).
- Il link di conferma porta all'indirizzo indicato in *Site URL* / *Redirect URLs* (Authentication → URL
  Configuration): `<APP_URL>/` e `<APP_URL>/welcome` devono essere tra i Redirect URLs.
- Il codice di **Reauthentication** serve quando il progetto chiede di confermare l'identità per cambiare password
  (Impostazioni → Profilo → Password, in WiSiAgent).

## Rigenerarli

I file sono generati dallo stesso layout delle funzioni (`supabase/functions/_shared/email.ts`):

```
node scripts/build-email-templates.mjs
```

Dopo una modifica al layout o ai testi, rigenera i file e incollali di nuovo in Supabase.
