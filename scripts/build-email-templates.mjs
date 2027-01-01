// Generates docs/email-templates/*.html and LEGGIMI.md (Supabase → Authentication → Email Templates) from the same
// layout the Edge Functions use (supabase/functions/_shared/email.ts) and the same texts (mail-texts.ts), so every
// WiSiAgent email looks the same. Each template holds the whole email once per language; Supabase sends only the one
// of the reader: {{$l:=or .Data.lang "it"}}{{if eq $l "en"}}…{{else}}Italian{{end}}. .Data is the account's
// user_metadata, where the app saves the language (sign-up, profile, invitations); accounts without one get Italian.
//
// Links: never {{ .ConfirmationURL }} (it points to <project>.supabase.co). Each button opens
// https://www.wisiagent.com/auth/confirm?token_hash=…&type=…&lang=…&next=… (src/pages/AuthConfirm.jsx): the token is
// used only when the person presses the button there, so the mailbox scanners that open links do not consume it.
// Run: node scripts/build-email-templates.mjs   (Node 22.18+ / 24: reads the .ts file directly)
import { writeFileSync, mkdirSync } from 'node:fs'
import { emailHtml, p } from '../supabase/functions/_shared/email.ts'
import { tm } from '../supabase/functions/_shared/mail-texts.ts'
import { LANGS, LEGACY_LANG } from '../supabase/functions/_shared/langs.ts'

const OUT = new URL('../docs/email-templates/', import.meta.url)
mkdirSync(OUT, { recursive: true })

// Supabase Go-template variables, never escaped: they must reach Supabase as written
const T = {
  email: '{{ .Email }}',
  newEmail: '{{ .NewEmail }}',
  token: '{{ .Token }}',
}
const b = (s) => `<b style="color:#1D1D1F">${s}</b>`
// logo and links always on the brand domain, whatever Site URL Supabase has (an old domain would only redirect)
const SITE = 'https://wisiagent.com'
// the confirmation page: on www, the host that answers without a redirect
const CONFIRM = 'https://www.wisiagent.com/auth/confirm'
// type = what the link is for (the page turns signup / magiclink into the "email" check of Supabase); lang = the
// language of this copy of the email, for the page; next = where the app asked to land (checked by the page)
const link = (type, l) => `${CONFIRM}?token_hash={{ .TokenHash }}&type=${type}&lang=${l}&next={{ .RedirectTo }}`
const CONTACT = 'mail@wisiagent.com'
// the image is read from the host that answers directly (wisiagent.com redirects to www): some mail clients do not
// follow a redirect for images
const LOGO = 'https://www.wisiagent.com/brand/wisiagent-email.png'
const LINK = 'color:#6E6E73;text-decoration:underline'
const contactLine = (l) => `<br>${tm(l, 'help', { contact: `<a href="mailto:${CONTACT}" style="${LINK}">${CONTACT}</a>` })} &middot; <a href="${SITE}" style="${LINK}">wisiagent.com</a>`

// each template: its file, the Supabase entry, the key prefix in mail-texts.ts, and how its body is made in language l
export const TEMPLATES = [
  {
    file: 'conferma-registrazione.html', api: 'confirmation', supabase: 'Confirm signup', key: 'signup', vars: '{{ .TokenHash }}, {{ .RedirectTo }}, {{ .Email }}',
    parts: (l) => ({
      body: [p(tm(l, 'signup_p1', { email: b(T.email) })), p(tm(l, 'signup_p2'))],
      button: { label: tm(l, 'signup_btn'), url: link('signup', l) },
      note: tm(l, 'link_once'),
      footer: `${tm(l, 'signup_footer')} ${tm(l, 'ignore')}`,
    }),
  },
  {
    file: 'invito.html', api: 'invite', supabase: 'Invite user', key: 'invite', vars: '{{ .TokenHash }}, {{ .RedirectTo }}',
    parts: (l) => ({
      body: [p(tm(l, 'invite_p1')), p(tm(l, 'invite_p2'))],
      button: { label: tm(l, 'invite_btn'), url: link('invite', l) },
      note: tm(l, 'link_once'),
      footer: tm(l, 'invite_footer'),
    }),
  },
  {
    file: 'link-magico.html', api: 'magic_link', supabase: 'Magic Link', key: 'magic', vars: '{{ .TokenHash }}, {{ .RedirectTo }}, {{ .Token }}',
    parts: (l) => ({
      body: [p(tm(l, 'magic_p1'))],
      button: { label: tm(l, 'magic_btn'), url: link('magiclink', l) },
      note: tm(l, 'magic_note', { code: b(T.token) }),
      footer: `${tm(l, 'magic_footer')} ${tm(l, 'ignore')}`,
    }),
  },
  {
    file: 'reset-password.html', api: 'recovery', supabase: 'Reset Password', key: 'reset', vars: '{{ .TokenHash }}, {{ .RedirectTo }}',
    parts: (l) => ({
      body: [p(tm(l, 'reset_p1')), p(tm(l, 'reset_p2'))],
      button: { label: tm(l, 'reset_btn'), url: link('recovery', l) },
      note: tm(l, 'link_once'),
      footer: tm(l, 'reset_footer'),
    }),
  },
  {
    file: 'cambio-email.html', api: 'email_change', supabase: 'Change Email Address', key: 'change', vars: '{{ .TokenHash }}, {{ .RedirectTo }}, {{ .Email }}, {{ .NewEmail }}',
    parts: (l) => ({
      body: [p(tm(l, 'change_p1', { email: b(T.email), new_email: b(T.newEmail) })), p(tm(l, 'change_p2'))],
      button: { label: tm(l, 'change_btn'), url: link('email_change', l) },
      note: tm(l, 'link_once'),
      footer: tm(l, 'change_footer'),
    }),
  },
  {
    file: 'riconferma-identita.html', api: 'reauthentication', supabase: 'Reauthentication', key: 'reauth', vars: '{{ .Token }}',
    parts: (l) => ({
      body: [p(tm(l, 'reauth_p1'))],
      code: T.token,
      note: tm(l, 'reauth_note'),
      footer: tm(l, 'reauth_footer'),
    }),
  },
]

// {{$l:=or .Data.lang "it"}}{{if eq $l "en"}}…{{else if …}}…{{else}}<Italian>{{end}}: the short form, so that the
// subjects stay under the 250 characters Supabase accepts; Italian last, for accounts without a language ("or" gives
// "it" when lang is missing, so "eq" never compares with nothing)
const others = LANGS.map((x) => x.code).filter((c) => c !== LEGACY_LANG)
const byLang = (make) => `{{$l:=or .Data.lang "${LEGACY_LANG}"}}${others.map((c, i) => `{{${i ? 'else if' : 'if'} eq $l "${c}"}}${make(c)}`).join('')}{{else}}${make(LEGACY_LANG)}{{end}}`

const email = (t, l) => emailHtml({
  lang: l, platformLogo: LOGO,
  preheader: tm(l, `${t.key}_pre`), title: tm(l, `${t.key}_title`),
  ...t.parts(l),
  footer: t.parts(l).footer + contactLine(l),
})
for (const t of TEMPLATES) writeFileSync(new URL(t.file, OUT), byLang((l) => email(t, l)) + '\n')

// LEGGIMI.md: which template goes where in Supabase, with its subject
const subject = (t) => byLang((l) => tm(l, `${t.key}_subject`))
const MAX_SUBJECT = 250
for (const t of TEMPLATES) {
  const n = subject(t).length
  if (n >= MAX_SUBJECT) throw new Error(`${t.supabase}: subject of ${n} characters, Supabase accepts fewer than ${MAX_SUBJECT}`)
}
// oggetti.json: what `npm run emails:push` uploads with each file (api = the name in the Management API:
// mailer_subjects_<api>, mailer_templates_<api>_content)
writeFileSync(new URL('oggetti.json', OUT), JSON.stringify(TEMPLATES.map((t) => ({ api: t.api, supabase: t.supabase, file: t.file, subject: subject(t) })), null, 2) + '\n')
const rows = TEMPLATES.map((t) => `| **${t.supabase}** | \`${t.file}\` | ${tm(LEGACY_LANG, `${t.key}_subject`)} |`).join('\n')
const subjects = TEMPLATES.map((t) => `**${t.supabase}**\n\n\`\`\`\n${subject(t)}\n\`\`\``).join('\n\n')
writeFileSync(new URL('LEGGIMI.md', OUT), `# Modelli email di Supabase

## Caricarli con un comando (consigliato)

Da PowerShell o dal Prompt dei comandi, nella cartella del progetto:

\`\`\`
npm run emails:push
\`\`\`

1. Ti chiede il **token di accesso** di Supabase: crealo in https://supabase.com/dashboard/account/tokens
   (*Generate new token*), copialo e incollalo nel terminale. Non si vede mentre lo incolli; premi Invio. Non viene
   salvato da nessuna parte: quando il comando finisce, puoi anche revocarlo dalla stessa pagina.
2. Controlla che gli oggetti siano sotto i ${MAX_SUBJECT} caratteri; se uno è troppo lungo non carica niente.
3. Salva una copia dei modelli attuali in \`supabase/.email-backups/\` (cartella solo sul tuo computer, non va su GitHub).
4. Carica corpo e oggetto dei 6 modelli con la Management API di Supabase. Cambiano **solo** i modelli e gli oggetti
   delle email: SMTP, Site URL, Redirect URLs e le altre impostazioni di Auth restano come sono.
5. Rilegge i modelli da Supabase e scrive, modello per modello, se oggetto e corpo sono cambiati o erano già uguali.

Per tornare ai modelli di prima:

\`\`\`
npm run emails:restore
\`\`\`

rimette l'ultima copia salvata; \`npm run emails:restore -- supabase/.email-backups/<file>.json\` ne rimette una
precisa (il nome esatto lo scrive \`emails:push\` alla fine). Il progetto è quello collegato con \`supabase link\`
(\`supabase/.temp/project-ref\`); per un altro: \`npm run emails:push -- --project <ref>\`.

Dopo aver cambiato testi o layout: \`npm run emails:build\` (rigenera i file, gli oggetti e questo LEGGIMI), poi
\`npm run emails:push\`.

## Oppure a mano

Supabase → **Authentication → Email Templates**. Per ogni modello della tabella:

1. apri il modello in Supabase;
2. nel campo **Subject** incolla l'oggetto con le lingue (sotto, nella sezione "Oggetti da incollare");
3. nel campo **Message body** (modalità *Source*) incolla tutto il contenuto del file;
4. **Save**.

| Modello in Supabase | File da incollare | Oggetto (versione italiana) |
|---|---|---|
${rows}

## Lingue

Ogni file contiene l'email intera in ${LANGS.length} lingue (${LANGS.map((x) => x.code).join(', ')}). Supabase ne manda **una sola**,
quella dell'account di chi la riceve: \`{{$l:=or .Data.lang "it"}}{{if eq $l "en"}}…{{else}}italiano{{end}}\`. \`.Data\` sono i
dati dell'account (user_metadata): l'app vi salva \`lang\` alla registrazione (lingua del browser, inglese se non è
tra le cinque), dal profilo e negli inviti (la lingua scelta da chi invita). Gli account creati prima, senza lingua,
ricevono l'italiano.

## Oggetti da incollare

Anche l'oggetto sceglie la lingua. Incolla la riga intera nel campo *Subject*: ognuna è sotto i ${MAX_SUBJECT}
caratteri che Supabase accetta (${TEMPLATES.map((t) => `${t.supabase} ${subject(t).length}`).join(', ')}).

${subjects}

## Note

- Il logo si carica da \`${LOGO}\` (risponde subito, senza redirect); i link puntano a ${SITE}; il contatto in
  fondo è ${CONTACT}.
- I pulsanti non usano più \`{{ .ConfirmationURL }}\` (portava a \`<progetto>.supabase.co\`): aprono
  \`${CONFIRM}\`, una pagina dell'app nella lingua dell'email. Il link si usa solo quando la persona preme il
  pulsante lì, così i controlli automatici delle caselle di posta, che aprono i link da soli, non lo consumano. Dopo il
  pulsante: nuova password (reset), scelta della password (invito), app (registrazione, accesso, cambio email). Se il
  link è scaduto o già usato, la pagina lo spiega e fa chiedere un nuovo link.
- Sotto il pulsante c'è il link di riserva in forma breve (\`www.wisiagent.com/auth/confirm\`): si apre con un clic
  e porta allo stesso indirizzo del pulsante (copiandone il testo mancherebbe il codice, per questo dice "apri questo link").
- I link mandati con i modelli di prima (\`…supabase.co/auth/v1/verify…\`) continuano a funzionare finché non scadono.
- Le variabili di Supabase (\`{{ .TokenHash }}\`, \`{{ .RedirectTo }}\`, \`{{ .Email }}\`, \`{{ .NewEmail }}\`,
  \`{{ .Token }}\`, \`{{ .Data.lang }}\`) vanno lasciate come sono: Supabase le riempie a ogni invio.
- In **Authentication → URL Configuration** il *Site URL* deve essere ${SITE} e tra i *Redirect URLs* devono esserci
  \`${SITE}/**\` e \`https://www.wisiagent.com/**\`.
- Tutti i testi sono in \`supabase/functions/_shared/mail-texts.ts\` (gli stessi delle email dell'app). Dopo una
  modifica: \`npm run emails:build\`, poi \`npm run emails:push\`.
`)
console.log(TEMPLATES.map((t) => `${t.file} → ${t.supabase}`).join('\n'))
