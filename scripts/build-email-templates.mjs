// Generates docs/email-templates/*.html (Supabase → Authentication → Email Templates) from the same layout the Edge
// Functions use (supabase/functions/_shared/email.ts), so every WiSiAgent email looks the same.
// Run: node scripts/build-email-templates.mjs   (Node 22.18+ / 24: reads the .ts file directly)
import { writeFileSync, mkdirSync } from 'node:fs'
import { emailHtml, p } from '../supabase/functions/_shared/email.ts'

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
const CONTACT_LINE = `<br>Serve aiuto? Scrivi a <a href="mailto:${CONTACT}" style="${LINK}">${CONTACT}</a> &middot; <a href="${SITE}" style="${LINK}">wisiagent.com</a>`
const IGNORE = 'Se non sei stato tu, puoi ignorare questa email: il tuo account non cambia.'

export const TEMPLATES = [
  {
    file: 'conferma-registrazione.html',
    supabase: 'Confirm signup',
    subject: 'Conferma la tua email per entrare in WiSiAgent',
    vars: '{{ .ConfirmationURL }}, {{ .Email }}',
    parts: {
      preheader: 'Un clic e il tuo account WiSiAgent è pronto.',
      title: 'Conferma la tua email',
      body: [
        p(`Ciao, grazie per esserti registrato a WiSiAgent con l’indirizzo ${b(T.email)}.`),
        p('Conferma l’email per attivare l’account: poi potrai creare la tua organizzazione o accettare gli inviti ricevuti.'),
      ],
      button: { label: 'Conferma l’email', url: T.url },
      note: 'Il link vale per un tempo limitato e si può usare una sola volta.',
      footer: `Hai ricevuto questa email perché qualcuno si è registrato a WiSiAgent con questo indirizzo. ${IGNORE}`,
    },
  },
  {
    file: 'invito.html',
    supabase: 'Invite user',
    subject: 'Ti hanno invitato su WiSiAgent',
    vars: '{{ .ConfirmationURL }}',
    parts: {
      preheader: 'Entra nel team su WiSiAgent: scegli la password e sei dentro.',
      title: 'Ti hanno invitato su WiSiAgent',
      body: [
        p('Ciao, qualcuno del tuo team ti ha invitato su WiSiAgent, dove si creano e si curano gli assistenti AI dei siti dei clienti.'),
        p('Apri l’invito per confermare l’email e scegliere la password: entri nel team in automatico.'),
      ],
      button: { label: 'Accetta l’invito', url: T.url },
      note: 'Il link vale per un tempo limitato e si può usare una sola volta.',
      footer: 'Hai ricevuto questa email perché qualcuno ti ha invitato su WiSiAgent. Se non te lo aspettavi, puoi ignorarla.',
    },
  },
  {
    file: 'link-magico.html',
    supabase: 'Magic Link',
    subject: 'Il tuo link per accedere a WiSiAgent',
    vars: '{{ .ConfirmationURL }}, {{ .Token }}',
    parts: {
      preheader: 'Accedi a WiSiAgent con un clic, senza password.',
      title: 'Accedi a WiSiAgent',
      body: [p('Ecco il link per entrare nel tuo account, senza password.')],
      button: { label: 'Accedi', url: T.url },
      note: `In alternativa usa questo codice: ${b(T.token)}. Link e codice valgono per poco tempo e una sola volta.`,
      footer: `Hai ricevuto questa email perché è stato chiesto un accesso a WiSiAgent con questo indirizzo. ${IGNORE}`,
    },
  },
  {
    file: 'reset-password.html',
    supabase: 'Reset Password',
    subject: 'Scegli una nuova password per WiSiAgent',
    vars: '{{ .ConfirmationURL }}',
    parts: {
      preheader: 'Il link per impostare una nuova password.',
      title: 'Scegli una nuova password',
      body: [
        p('Ciao, abbiamo ricevuto una richiesta per reimpostare la password del tuo account WiSiAgent.'),
        p('Apri il link e scegli la nuova password: quella vecchia smette di valere.'),
      ],
      button: { label: 'Imposta la nuova password', url: T.url },
      note: 'Il link vale per un tempo limitato e si può usare una sola volta.',
      footer: `Hai ricevuto questa email perché qualcuno ha chiesto di reimpostare la password di questo account. Se non sei stato tu, ignorala: la password resta quella di prima.`,
    },
  },
  {
    file: 'cambio-email.html',
    supabase: 'Change Email Address',
    subject: 'Conferma il nuovo indirizzo email di WiSiAgent',
    vars: '{{ .ConfirmationURL }}, {{ .Email }}, {{ .NewEmail }}',
    parts: {
      preheader: 'Conferma il cambio di indirizzo del tuo account.',
      title: 'Conferma il nuovo indirizzo',
      body: [
        p(`È stato chiesto di cambiare l’email del tuo account WiSiAgent da ${b(T.email)} a ${b(T.newEmail)}.`),
        p('Conferma per completare il cambio: da quel momento accederai con il nuovo indirizzo.'),
      ],
      button: { label: 'Conferma il cambio', url: T.url },
      note: 'Il link vale per un tempo limitato e si può usare una sola volta.',
      footer: 'Se non hai chiesto tu questo cambio, non aprire il link e cambia la password del tuo account.',
    },
  },
  {
    file: 'riconferma-identita.html',
    supabase: 'Reauthentication',
    subject: 'Il tuo codice di verifica WiSiAgent',
    vars: '{{ .Token }}',
    parts: {
      preheader: 'Il codice per confermare che sei tu.',
      title: 'Il tuo codice di verifica',
      body: [p('Per sicurezza ti chiediamo di confermare che sei tu prima di un’operazione importante, come il cambio della password. Inserisci questo codice in WiSiAgent:')],
      code: T.token,
      note: 'Il codice vale per pochi minuti. Non condividerlo con nessuno: WiSiAgent non te lo chiederà mai per telefono o via chat.',
      footer: `Hai ricevuto questa email perché è stata chiesta una verifica sul tuo account WiSiAgent. Se non sei stato tu, cambia la password.`,
    },
  },
]

for (const t of TEMPLATES) writeFileSync(new URL(t.file, OUT), emailHtml({ platformLogo: LOGO, ...t.parts, footer: t.parts.footer + CONTACT_LINE }))

// LEGGIMI.md: which template goes where in Supabase, with its subject
const rows = TEMPLATES.map((t) => `| **${t.supabase}** | ${t.subject} | \`${t.file}\` |`).join('\n')
writeFileSync(new URL('LEGGIMI.md', OUT), `# Modelli email di Supabase

Supabase → **Authentication → Email Templates**. Per ogni riga apri il modello, incolla l'oggetto nel campo
*Subject* e tutto il contenuto del file nel campo *Message body* (modalità *Source*), poi **Save**.

| Modello in Supabase | Oggetto da usare | File da incollare |
|---|---|---|
${rows}

- Il logo si carica da \`${LOGO}\` (risponde subito, senza redirect); i link puntano a ${SITE}; il contatto
  in fondo è ${CONTACT}.
- Le variabili di Supabase (\`{{ .ConfirmationURL }}\`, \`{{ .Email }}\`, \`{{ .NewEmail }}\`, \`{{ .Token }}\`) vanno
  lasciate come sono: Supabase le riempie a ogni invio.
- In **Authentication → URL Configuration** il *Site URL* deve essere ${SITE} e tra i *Redirect URLs* deve esserci
  \`${SITE}/**\`: i link di conferma portano lì.
- File generati da \`node scripts/build-email-templates.mjs\` (stesso layout delle email delle funzioni): dopo una
  modifica rigenerali e incollali di nuovo.
`)
console.log(TEMPLATES.map((t) => `${t.file} → ${t.supabase}: "${t.subject}"`).join('\n'))
