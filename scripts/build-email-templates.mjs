// Generates docs/email-templates/*.html and LEGGIMI.md (Supabase → Authentication → Email Templates) from the same
// layout the Edge Functions use (supabase/functions/_shared/email.ts) and the same texts (mail-texts.ts), so every
// WiSiAgent email looks the same. Each template holds the whole email once per language; Supabase sends only the one
// of the reader: {{ if eq .Data.lang "en" }}…{{ else }}Italian{{ end }}. .Data is the account's user_metadata, where the
// app saves the language (sign-up, profile, invitations); accounts without one get Italian.
// Run: node scripts/build-email-templates.mjs   (Node 22.18+ / 24: reads the .ts file directly)
import { writeFileSync, mkdirSync } from 'node:fs'
import { emailHtml, p } from '../supabase/functions/_shared/email.ts'
import { tm } from '../supabase/functions/_shared/mail-texts.ts'
import { LANGS, LEGACY_LANG } from '../supabase/functions/_shared/langs.ts'

const OUT = new URL('../docs/email-templates/', import.meta.url)
mkdirSync(OUT, { recursive: true })

// Supabase Go-template variables, never escaped: they must reach Supabase as written
const T = {
  url: '{{ .ConfirmationURL }}',
  email: '{{ .Email }}',
  newEmail: '{{ .NewEmail }}',
  token: '{{ .Token }}',
}
const b = (s) => `<b style="color:#1D1D1F">${s}</b>`
// logo and links always on the brand domain, whatever Site URL Supabase has (an old domain would only redirect)
const SITE = 'https://wisiagent.com'
const CONTACT = 'mail@wisiagent.com'
// the image is read from the host that answers directly (wisiagent.com redirects to www): some mail clients do not
// follow a redirect for images
const LOGO = 'https://www.wisiagent.com/brand/wisiagent-email.png'
const LINK = 'color:#6E6E73;text-decoration:underline'
const contactLine = (l) => `<br>${tm(l, 'help', { contact: `<a href="mailto:${CONTACT}" style="${LINK}">${CONTACT}</a>` })} &middot; <a href="${SITE}" style="${LINK}">wisiagent.com</a>`

// each template: its file, the Supabase entry, the key prefix in mail-texts.ts, and how its body is made in language l
export const TEMPLATES = [
  {
    file: 'conferma-registrazione.html', supabase: 'Confirm signup', key: 'signup', vars: '{{ .ConfirmationURL }}, {{ .Email }}',
    parts: (l) => ({
      body: [p(tm(l, 'signup_p1', { email: b(T.email) })), p(tm(l, 'signup_p2'))],
      button: { label: tm(l, 'signup_btn'), url: T.url },
      note: tm(l, 'link_once'),
      footer: `${tm(l, 'signup_footer')} ${tm(l, 'ignore')}`,
    }),
  },
  {
    file: 'invito.html', supabase: 'Invite user', key: 'invite', vars: '{{ .ConfirmationURL }}',
    parts: (l) => ({
      body: [p(tm(l, 'invite_p1')), p(tm(l, 'invite_p2'))],
      button: { label: tm(l, 'invite_btn'), url: T.url },
      note: tm(l, 'link_once'),
      footer: tm(l, 'invite_footer'),
    }),
  },
  {
    file: 'link-magico.html', supabase: 'Magic Link', key: 'magic', vars: '{{ .ConfirmationURL }}, {{ .Token }}',
    parts: (l) => ({
      body: [p(tm(l, 'magic_p1'))],
      button: { label: tm(l, 'magic_btn'), url: T.url },
      note: tm(l, 'magic_note', { code: b(T.token) }),
      footer: `${tm(l, 'magic_footer')} ${tm(l, 'ignore')}`,
    }),
  },
  {
    file: 'reset-password.html', supabase: 'Reset Password', key: 'reset', vars: '{{ .ConfirmationURL }}',
    parts: (l) => ({
      body: [p(tm(l, 'reset_p1')), p(tm(l, 'reset_p2'))],
      button: { label: tm(l, 'reset_btn'), url: T.url },
      note: tm(l, 'link_once'),
      footer: tm(l, 'reset_footer'),
    }),
  },
  {
    file: 'cambio-email.html', supabase: 'Change Email Address', key: 'change', vars: '{{ .ConfirmationURL }}, {{ .Email }}, {{ .NewEmail }}',
    parts: (l) => ({
      body: [p(tm(l, 'change_p1', { email: b(T.email), new_email: b(T.newEmail) })), p(tm(l, 'change_p2'))],
      button: { label: tm(l, 'change_btn'), url: T.url },
      note: tm(l, 'link_once'),
      footer: tm(l, 'change_footer'),
    }),
  },
  {
    file: 'riconferma-identita.html', supabase: 'Reauthentication', key: 'reauth', vars: '{{ .Token }}',
    parts: (l) => ({
      body: [p(tm(l, 'reauth_p1'))],
      code: T.token,
      note: tm(l, 'reauth_note'),
      footer: tm(l, 'reauth_footer'),
    }),
  },
]

// {{ if eq .Data.lang "en" }}…{{ else if … }}…{{ else }}<Italian>{{ end }}: Italian last, for accounts without a language
const others = LANGS.map((x) => x.code).filter((c) => c !== LEGACY_LANG)
const byLang = (make) => `${others.map((c, i) => `{{ ${i ? 'else if' : 'if'} eq .Data.lang "${c}" }}${make(c)}`).join('')}{{ else }}${make(LEGACY_LANG)}{{ end }}`

const email = (t, l) => emailHtml({
  lang: l, platformLogo: LOGO,
  preheader: tm(l, `${t.key}_pre`), title: tm(l, `${t.key}_title`),
  ...t.parts(l),
  footer: t.parts(l).footer + contactLine(l),
})
for (const t of TEMPLATES) writeFileSync(new URL(t.file, OUT), byLang((l) => email(t, l)) + '\n')

// LEGGIMI.md: which template goes where in Supabase, with its subject
const subject = (t) => byLang((l) => tm(l, `${t.key}_subject`))
const rows = TEMPLATES.map((t) => `| **${t.supabase}** | \`${t.file}\` | ${tm(LEGACY_LANG, `${t.key}_subject`)} |`).join('\n')
const subjects = TEMPLATES.map((t) => `**${t.supabase}**\n\n\`\`\`\n${subject(t)}\n\`\`\``).join('\n\n')
writeFileSync(new URL('LEGGIMI.md', OUT), `# Modelli email di Supabase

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
quella dell'account di chi la riceve: \`{{ if eq .Data.lang "en" }}…{{ else }}italiano{{ end }}\`. \`.Data\` sono i
dati dell'account (user_metadata): l'app vi salva \`lang\` alla registrazione (lingua del browser, inglese se non è
tra le cinque), dal profilo e negli inviti (la lingua scelta da chi invita). Gli account creati prima, senza lingua,
ricevono l'italiano.

## Oggetti da incollare

Anche l'oggetto sceglie la lingua. Incolla la riga intera nel campo *Subject*; se Supabase non la accettasse, usa la
versione italiana della tabella.

${subjects}

## Note

- Il logo si carica da \`${LOGO}\` (risponde subito, senza redirect); i link puntano a ${SITE}; il contatto in
  fondo è ${CONTACT}.
- Le variabili di Supabase (\`{{ .ConfirmationURL }}\`, \`{{ .Email }}\`, \`{{ .NewEmail }}\`, \`{{ .Token }}\`,
  \`{{ .Data.lang }}\`) vanno lasciate come sono: Supabase le riempie a ogni invio.
- In **Authentication → URL Configuration** il *Site URL* deve essere ${SITE} e tra i *Redirect URLs* deve esserci
  \`${SITE}/**\`: i link di conferma portano lì.
- Tutti i testi sono in \`supabase/functions/_shared/mail-texts.ts\` (gli stessi delle email dell'app). Dopo una
  modifica: \`node scripts/build-email-templates.mjs\`, poi incolla di nuovo i file e gli oggetti.
`)
console.log(TEMPLATES.map((t) => `${t.file} → ${t.supabase}`).join('\n'))
