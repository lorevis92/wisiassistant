# Modelli email di Supabase

## Caricarli con un comando (consigliato)

Da PowerShell o dal Prompt dei comandi, nella cartella del progetto:

```
npm run emails:push
```

1. Ti chiede il **token di accesso** di Supabase: crealo in https://supabase.com/dashboard/account/tokens
   (*Generate new token*), copialo e incollalo nel terminale. Non si vede mentre lo incolli; premi Invio. Non viene
   salvato da nessuna parte: quando il comando finisce, puoi anche revocarlo dalla stessa pagina.
2. Controlla che gli oggetti siano sotto i 250 caratteri; se uno è troppo lungo non carica niente.
3. Salva una copia dei modelli attuali in `supabase/.email-backups/` (cartella solo sul tuo computer, non va su GitHub).
4. Carica corpo e oggetto dei 6 modelli con la Management API di Supabase. Cambiano **solo** i modelli e gli oggetti
   delle email: SMTP, Site URL, Redirect URLs e le altre impostazioni di Auth restano come sono.
5. Rilegge i modelli da Supabase e scrive, modello per modello, se oggetto e corpo sono cambiati o erano già uguali.

Per tornare ai modelli di prima:

```
npm run emails:restore
```

rimette l'ultima copia salvata; `npm run emails:restore -- supabase/.email-backups/<file>.json` ne rimette una
precisa (il nome esatto lo scrive `emails:push` alla fine). Il progetto è quello collegato con `supabase link`
(`supabase/.temp/project-ref`); per un altro: `npm run emails:push -- --project <ref>`.

Dopo aver cambiato testi o layout: `npm run emails:build` (rigenera i file, gli oggetti e questo LEGGIMI), poi
`npm run emails:push`.

## Oppure a mano

Supabase → **Authentication → Email Templates**. Per ogni modello della tabella:

1. apri il modello in Supabase;
2. nel campo **Subject** incolla l'oggetto con le lingue (sotto, nella sezione "Oggetti da incollare");
3. nel campo **Message body** (modalità *Source*) incolla tutto il contenuto del file;
4. **Save**.

| Modello in Supabase | File da incollare | Oggetto (versione italiana) |
|---|---|---|
| **Confirm signup** | `conferma-registrazione.html` | Conferma la tua email |
| **Invite user** | `invito.html` | Invito a WiSiAgent |
| **Magic Link** | `link-magico.html` | Il tuo link di accesso |
| **Reset Password** | `reset-password.html` | Scegli una nuova password |
| **Change Email Address** | `cambio-email.html` | Conferma la nuova email |
| **Reauthentication** | `riconferma-identita.html` | Il tuo codice di verifica |

## Lingue

Ogni file contiene l'email intera in 5 lingue (it, en, de, fr, es). Supabase ne manda **una sola**,
quella dell'account di chi la riceve: `{{$l:=or .Data.lang "it"}}{{if eq $l "en"}}…{{else}}italiano{{end}}`. `.Data` sono i
dati dell'account (user_metadata): l'app vi salva `lang` alla registrazione (lingua del browser, inglese se non è
tra le cinque), dal profilo e negli inviti (la lingua scelta da chi invita). Gli account creati prima, senza lingua,
ricevono l'italiano.

## Oggetti da incollare

Anche l'oggetto sceglie la lingua. Incolla la riga intera nel campo *Subject*: ognuna è sotto i 250
caratteri che Supabase accetta (Confirm signup 225, Invite user 231, Magic Link 221, Reset Password 240, Change Email Address 244, Reauthentication 243).

**Confirm signup**

```
{{$l:=or .Data.lang "it"}}{{if eq $l "en"}}Confirm your email{{else if eq $l "de"}}Bestätige deine E-Mail{{else if eq $l "fr"}}Confirmez votre e-mail{{else if eq $l "es"}}Confirma tu correo{{else}}Conferma la tua email{{end}}
```

**Invite user**

```
{{$l:=or .Data.lang "it"}}{{if eq $l "en"}}Invitation to WiSiAgent{{else if eq $l "de"}}Einladung zu WiSiAgent{{else if eq $l "fr"}}Invitation à WiSiAgent{{else if eq $l "es"}}Invitación a WiSiAgent{{else}}Invito a WiSiAgent{{end}}
```

**Magic Link**

```
{{$l:=or .Data.lang "it"}}{{if eq $l "en"}}Your sign-in link{{else if eq $l "de"}}Dein Anmeldelink{{else if eq $l "fr"}}Votre lien de connexion{{else if eq $l "es"}}Tu enlace de acceso{{else}}Il tuo link di accesso{{end}}
```

**Reset Password**

```
{{$l:=or .Data.lang "it"}}{{if eq $l "en"}}Choose a new password{{else if eq $l "de"}}Neues Passwort festlegen{{else if eq $l "fr"}}Nouveau mot de passe{{else if eq $l "es"}}Elige una nueva contraseña{{else}}Scegli una nuova password{{end}}
```

**Change Email Address**

```
{{$l:=or .Data.lang "it"}}{{if eq $l "en"}}Confirm your new email{{else if eq $l "de"}}Neue E-Mail bestätigen{{else if eq $l "fr"}}Confirmez la nouvelle adresse{{else if eq $l "es"}}Confirma tu nuevo correo{{else}}Conferma la nuova email{{end}}
```

**Reauthentication**

```
{{$l:=or .Data.lang "it"}}{{if eq $l "en"}}Your verification code{{else if eq $l "de"}}Dein Bestätigungscode{{else if eq $l "fr"}}Votre code de vérification{{else if eq $l "es"}}Tu código de verificación{{else}}Il tuo codice di verifica{{end}}
```

## Note

- Il logo si carica da `https://www.wisiagent.com/brand/wisiagent-email.png` (risponde subito, senza redirect); i link puntano a https://wisiagent.com; il contatto in
  fondo è mail@wisiagent.com.
- I pulsanti non usano più `{{ .ConfirmationURL }}` (portava a `<progetto>.supabase.co`): aprono
  `https://www.wisiagent.com/auth/confirm`, una pagina dell'app nella lingua dell'email. Il link si usa solo quando la persona preme il
  pulsante lì, così i controlli automatici delle caselle di posta, che aprono i link da soli, non lo consumano. Dopo il
  pulsante: nuova password (reset), scelta della password (invito), app (registrazione, accesso, cambio email). Se il
  link è scaduto o già usato, la pagina lo spiega e fa chiedere un nuovo link.
- Sotto il pulsante c'è il link di riserva in forma breve (`www.wisiagent.com/auth/confirm`): si apre con un clic
  e porta allo stesso indirizzo del pulsante (copiandone il testo mancherebbe il codice, per questo dice "apri questo link").
- I link mandati con i modelli di prima (`…supabase.co/auth/v1/verify…`) continuano a funzionare finché non scadono.
- Le variabili di Supabase (`{{ .TokenHash }}`, `{{ .RedirectTo }}`, `{{ .Email }}`, `{{ .NewEmail }}`,
  `{{ .Token }}`, `{{ .Data.lang }}`) vanno lasciate come sono: Supabase le riempie a ogni invio.
- In **Authentication → URL Configuration** il *Site URL* deve essere https://wisiagent.com e tra i *Redirect URLs* devono esserci
  `https://wisiagent.com/**` e `https://www.wisiagent.com/**`.
- Tutti i testi sono in `supabase/functions/_shared/mail-texts.ts` (gli stessi delle email dell'app). Dopo una
  modifica: `npm run emails:build`, poi `npm run emails:push`.
