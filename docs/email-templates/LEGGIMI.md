# Modelli email di Supabase

Supabase → **Authentication → Email Templates**. Per ogni riga apri il modello, incolla l'oggetto nel campo
*Subject* e tutto il contenuto del file nel campo *Message body* (modalità *Source*), poi **Save**.

| Modello in Supabase | Oggetto da usare | File da incollare |
|---|---|---|
| **Confirm signup** | Conferma la tua email per entrare in WiSiAgent | `conferma-registrazione.html` |
| **Invite user** | Ti hanno invitato su WiSiAgent | `invito.html` |
| **Magic Link** | Il tuo link per accedere a WiSiAgent | `link-magico.html` |
| **Reset Password** | Scegli una nuova password per WiSiAgent | `reset-password.html` |
| **Change Email Address** | Conferma il nuovo indirizzo email di WiSiAgent | `cambio-email.html` |
| **Reauthentication** | Il tuo codice di verifica WiSiAgent | `riconferma-identita.html` |

- Il logo si carica da `https://www.wisiagent.com/brand/wisiagent-email.png` (risponde subito, senza redirect); i link puntano a https://wisiagent.com; il contatto
  in fondo è mail@wisiagent.com.
- Le variabili di Supabase (`{{ .ConfirmationURL }}`, `{{ .Email }}`, `{{ .NewEmail }}`, `{{ .Token }}`) vanno
  lasciate come sono: Supabase le riempie a ogni invio.
- In **Authentication → URL Configuration** il *Site URL* deve essere https://wisiagent.com e tra i *Redirect URLs* deve esserci
  `https://wisiagent.com/**`: i link di conferma portano lì.
- File generati da `node scripts/build-email-templates.mjs` (stesso layout delle email delle funzioni): dopo una
  modifica rigenerali e incollali di nuovo.
