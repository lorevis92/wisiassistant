# Modelli email di Supabase

Supabase → **Authentication → Email Templates**. Per ogni modello della tabella:

1. apri il modello in Supabase;
2. nel campo **Subject** incolla l'oggetto con le lingue (sotto, nella sezione "Oggetti da incollare");
3. nel campo **Message body** (modalità *Source*) incolla tutto il contenuto del file;
4. **Save**.

| Modello in Supabase | File da incollare | Oggetto (versione italiana) |
|---|---|---|
| **Confirm signup** | `conferma-registrazione.html` | Conferma la tua email per entrare in WiSiAgent |
| **Invite user** | `invito.html` | Ti hanno invitato su WiSiAgent |
| **Magic Link** | `link-magico.html` | Il tuo link per accedere a WiSiAgent |
| **Reset Password** | `reset-password.html` | Scegli una nuova password per WiSiAgent |
| **Change Email Address** | `cambio-email.html` | Conferma il nuovo indirizzo email di WiSiAgent |
| **Reauthentication** | `riconferma-identita.html` | Il tuo codice di verifica WiSiAgent |

## Lingue

Ogni file contiene l'email intera in 5 lingue (it, en, de, fr, es). Supabase ne manda **una sola**,
quella dell'account di chi la riceve: `{{ if eq .Data.lang "en" }}…{{ else }}italiano{{ end }}`. `.Data` sono i
dati dell'account (user_metadata): l'app vi salva `lang` alla registrazione (lingua del browser, inglese se non è
tra le cinque), dal profilo e negli inviti (la lingua scelta da chi invita). Gli account creati prima, senza lingua,
ricevono l'italiano.

## Oggetti da incollare

Anche l'oggetto sceglie la lingua. Incolla la riga intera nel campo *Subject*; se Supabase non la accettasse, usa la
versione italiana della tabella.

**Confirm signup**

```
{{ if eq .Data.lang "en" }}Confirm your email to get started with WiSiAgent{{ else if eq .Data.lang "de" }}Bestätige deine E-Mail für WiSiAgent{{ else if eq .Data.lang "fr" }}Confirmez votre e-mail pour commencer avec WiSiAgent{{ else if eq .Data.lang "es" }}Confirma tu correo para empezar con WiSiAgent{{ else }}Conferma la tua email per entrare in WiSiAgent{{ end }}
```

**Invite user**

```
{{ if eq .Data.lang "en" }}You’ve been invited to WiSiAgent{{ else if eq .Data.lang "de" }}Du wurdest zu WiSiAgent eingeladen{{ else if eq .Data.lang "fr" }}Vous êtes invité sur WiSiAgent{{ else if eq .Data.lang "es" }}Te han invitado a WiSiAgent{{ else }}Ti hanno invitato su WiSiAgent{{ end }}
```

**Magic Link**

```
{{ if eq .Data.lang "en" }}Your sign-in link for WiSiAgent{{ else if eq .Data.lang "de" }}Dein Anmeldelink für WiSiAgent{{ else if eq .Data.lang "fr" }}Votre lien de connexion à WiSiAgent{{ else if eq .Data.lang "es" }}Tu enlace para entrar en WiSiAgent{{ else }}Il tuo link per accedere a WiSiAgent{{ end }}
```

**Reset Password**

```
{{ if eq .Data.lang "en" }}Choose a new password for WiSiAgent{{ else if eq .Data.lang "de" }}Wähle ein neues Passwort für WiSiAgent{{ else if eq .Data.lang "fr" }}Choisissez un nouveau mot de passe pour WiSiAgent{{ else if eq .Data.lang "es" }}Elige una nueva contraseña para WiSiAgent{{ else }}Scegli una nuova password per WiSiAgent{{ end }}
```

**Change Email Address**

```
{{ if eq .Data.lang "en" }}Confirm your new WiSiAgent email address{{ else if eq .Data.lang "de" }}Bestätige deine neue E-Mail-Adresse bei WiSiAgent{{ else if eq .Data.lang "fr" }}Confirmez votre nouvelle adresse e-mail WiSiAgent{{ else if eq .Data.lang "es" }}Confirma tu nueva dirección de correo de WiSiAgent{{ else }}Conferma il nuovo indirizzo email di WiSiAgent{{ end }}
```

**Reauthentication**

```
{{ if eq .Data.lang "en" }}Your WiSiAgent verification code{{ else if eq .Data.lang "de" }}Dein Bestätigungscode für WiSiAgent{{ else if eq .Data.lang "fr" }}Votre code de vérification WiSiAgent{{ else if eq .Data.lang "es" }}Tu código de verificación de WiSiAgent{{ else }}Il tuo codice di verifica WiSiAgent{{ end }}
```

## Note

- Il logo si carica da `https://www.wisiagent.com/brand/wisiagent-email.png` (risponde subito, senza redirect); i link puntano a https://wisiagent.com; il contatto in
  fondo è mail@wisiagent.com.
- Le variabili di Supabase (`{{ .ConfirmationURL }}`, `{{ .Email }}`, `{{ .NewEmail }}`, `{{ .Token }}`,
  `{{ .Data.lang }}`) vanno lasciate come sono: Supabase le riempie a ogni invio.
- In **Authentication → URL Configuration** il *Site URL* deve essere https://wisiagent.com e tra i *Redirect URLs* deve esserci
  `https://wisiagent.com/**`: i link di conferma portano lì.
- Tutti i testi sono in `supabase/functions/_shared/mail-texts.ts` (gli stessi delle email dell'app). Dopo una
  modifica: `node scripts/build-email-templates.mjs`, poi incolla di nuovo i file e gli oggetti.
