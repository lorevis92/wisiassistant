// Uploads the 6 Supabase Auth email templates (body and subject) from docs/email-templates to the Supabase project,
// through the Management API (PATCH /v1/projects/<ref>/config/auth). Only the mailer_subjects_* and
// mailer_templates_*_content fields are sent: SMTP, Site URL, Redirect URLs and every other Auth setting stay as they
// are.
//
//   npm run emails:push                     uploads the templates (a copy of the current ones is saved first)
//   npm run emails:restore                  puts back the latest saved copy
//   npm run emails:restore -- <file.json>   puts back that copy
//   add  -- --project <ref>  to choose another project (default: the linked one, supabase/.temp/project-ref)
//
// The access token (https://supabase.com/dashboard/account/tokens) is asked in the terminal and not shown while typed.
// It stays in memory: it is never written to a file, printed or logged. Copies go to supabase/.email-backups/ (ignored
// by git). Works on Windows (PowerShell, cmd, Git Bash), macOS and Linux. Node 18+.
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

const ROOT = new URL('../', import.meta.url)
const DIR = new URL('docs/email-templates/', ROOT)
const BACKUPS = new URL('supabase/.email-backups/', ROOT)
const API = 'https://api.supabase.com/v1'
const MAX_SUBJECT = 250
const NAMES = { confirmation: 'Confirm signup', invite: 'Invite user', magic_link: 'Magic Link', recovery: 'Reset Password', email_change: 'Change Email Address', reauthentication: 'Reauthentication' }
const subjectKey = (api) => `mailer_subjects_${api}`
const bodyKey = (api) => `mailer_templates_${api}_content`
const ALL_KEYS = Object.keys(NAMES).flatMap((a) => [subjectKey(a), bodyKey(a)])

const args = process.argv.slice(2)
const restore = args[0] === 'restore'
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined }
const stop = (msg) => { console.error(`\n✗ ${msg}`); process.exit(1) }

function projectRef() {
  const ref = opt('--project') || (existsSync(new URL('supabase/.temp/project-ref', ROOT)) ? readFileSync(new URL('supabase/.temp/project-ref', ROOT), 'utf8').trim() : '')
  if (!/^[a-z0-9]{20}$/.test(ref)) stop('Progetto Supabase non trovato: aggiungi  -- --project <ref>  (il ref è in Project Settings → General).')
  return ref
}

/** The templates to upload: docs/email-templates/oggetti.json (written by build-email-templates.mjs) and the files. */
function localTemplates() {
  const list = JSON.parse(readFileSync(new URL('oggetti.json', DIR), 'utf8'))
  if (list.length !== 6) stop(`oggetti.json ha ${list.length} modelli invece di 6: rigenera con  node scripts/build-email-templates.mjs`)
  const out = {}
  for (const t of list) {
    if (!NAMES[t.api]) stop(`Modello sconosciuto in oggetti.json: ${t.api}`)
    const body = readFileSync(new URL(t.file, DIR), 'utf8').trim()
    if (!body) stop(`${t.file} è vuoto`)
    out[subjectKey(t.api)] = t.subject
    out[bodyKey(t.api)] = body
  }
  return out
}

/** Subjects under 250 characters (and bytes, in case Supabase counts those), or nothing is uploaded. */
function checkSubjects(values) {
  const bad = []
  for (const api of Object.keys(NAMES)) {
    const s = values[subjectKey(api)]
    if (s == null) continue
    const n = Math.max([...s].length, Buffer.byteLength(s))
    if (n >= MAX_SUBJECT) bad.push(`${NAMES[api]}: ${n} caratteri`)
  }
  if (bad.length) stop(`Oggetti troppo lunghi (Supabase accetta meno di ${MAX_SUBJECT} caratteri):\n  ${bad.join('\n  ')}`)
}

/** Asks for the token without showing it. */
async function askToken() {
  const prompt = 'Token di accesso Supabase (sbp_…, non viene mostrato): '
  if (process.stdin.isTTY && process.stdin.setRawMode) {
    process.stdout.write(prompt)
    return await new Promise((resolve) => {
      let s = ''
      process.stdin.setRawMode(true)
      process.stdin.resume()
      process.stdin.setEncoding('utf8')
      const onData = (chunk) => {
        for (const ch of chunk) {
          if (ch === '\r' || ch === '\n') { done(); return }
          if (ch === '\u0003') { process.stdin.setRawMode(false); process.stdout.write('\n'); process.exit(130) }
          if (ch === '\u007f' || ch === '\b') s = s.slice(0, -1)
          else if (ch >= ' ') s += ch
        }
      }
      const done = () => {
        process.stdin.setRawMode(false); process.stdin.pause(); process.stdin.off('data', onData)
        process.stdout.write('\n'); resolve(s.trim())
      }
      process.stdin.on('data', onData)
    })
  }
  if (process.platform === 'win32') {
    // Git Bash / mintty: no raw terminal for Node, so PowerShell asks (Read-Host -AsSecureString hides the input)
    const ps = '$s = Read-Host -AsSecureString "' + prompt.replace(/: $/, '') + '"; [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))'
    const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', ps], { stdio: ['inherit', 'pipe', 'inherit'], encoding: 'utf8' })
    if (r.status === 0) return (r.stdout || '').trim()
  }
  stop('Non riesco a chiedere il token senza mostrarlo in questo terminale: lancia il comando da PowerShell o dal Prompt dei comandi.')
}

async function call(token, method, path, body) {
  let res
  try {
    res = await fetch(`${API}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
  } catch (e) { stop(`Supabase non risponde (${e.cause?.code || e.message}). Controlla la connessione e riprova.`) }
  const text = await res.text()
  if (res.status === 401) stop('Token non valido o scaduto: creane uno in https://supabase.com/dashboard/account/tokens')
  if (res.status === 403) stop('Questo token non ha accesso al progetto (serve un account proprietario o amministratore).')
  if (res.status === 404) stop('Progetto non trovato con questo token.')
  if (!res.ok) stop(`Supabase ha risposto ${res.status}: ${text.slice(0, 300)}`)
  try { return JSON.parse(text) } catch { return {} }
}

const pick = (cfg) => Object.fromEntries(ALL_KEYS.map((k) => [k, cfg?.[k] ?? null]))
const same = (a, b) => String(a ?? '').trim() === String(b ?? '').trim()
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)

function saveBackup(ref, current) {
  mkdirSync(BACKUPS, { recursive: true })
  const name = `${ref}-${stamp()}.json`
  writeFileSync(new URL(name, BACKUPS), JSON.stringify({ project: ref, saved_at: new Date().toISOString(), templates: current }, null, 2) + '\n')
  return `supabase/.email-backups/${name}`
}

function latestBackup(ref) {
  if (!existsSync(BACKUPS)) return null
  const files = readdirSync(BACKUPS).filter((f) => f.startsWith(`${ref}-`) && f.endsWith('.json')).sort()
  return files.length ? `supabase/.email-backups/${files[files.length - 1]}` : null
}

/** What changes, model by model: subject and body. */
function report(before, wanted, after) {
  const rows = []
  let ok = true
  for (const [api, name] of Object.entries(NAMES)) {
    const parts = []
    for (const [key, label] of [[subjectKey(api), 'oggetto'], [bodyKey(api), 'corpo']]) {
      if (!(key in wanted)) continue
      if (after && !same(after[key], wanted[key])) { ok = false; parts.push(`${label} NON aggiornato`) }
      else parts.push(`${label} ${same(before[key], wanted[key]) ? 'uguale' : 'cambiato'}`)
    }
    if (parts.length) rows.push(`  ${after ? (parts.some((p) => p.includes('NON')) ? '✗' : '✓') : '·'} ${name.padEnd(22)} ${parts.join(', ')}`)
  }
  return { text: rows.join('\n'), ok }
}

async function main() {
  const ref = projectRef()
  let wanted, from
  if (restore) {
    const file = args[1] && !args[1].startsWith('--') ? args[1] : latestBackup(ref)
    if (!file) stop('Nessuna copia salvata per questo progetto in supabase/.email-backups/.')
    const saved = JSON.parse(readFileSync(new URL(file.replace(/\\/g, '/'), ROOT), 'utf8'))
    if (saved.project && saved.project !== ref) stop(`La copia ${file} è del progetto ${saved.project}, non di ${ref}.`)
    wanted = Object.fromEntries(Object.entries(saved.templates || {}).filter(([k, v]) => ALL_KEYS.includes(k) && v != null))
    if (!Object.keys(wanted).length) stop(`La copia ${file} non contiene modelli.`)
    from = file
  } else {
    wanted = localTemplates()
    from = 'docs/email-templates'
  }
  checkSubjects(wanted)

  console.log(`${restore ? 'Ripristino' : 'Caricamento'} dei modelli email sul progetto ${ref}, da ${from}.`)
  console.log('Cambiano solo corpo e oggetto dei modelli: SMTP, Site URL, Redirect URLs e le altre impostazioni restano come sono.\n')
  const token = await askToken()
  if (!token) stop('Nessun token inserito.')

  const before = pick(await call(token, 'GET', `/projects/${ref}/config/auth`))
  const changes = Object.fromEntries(Object.entries(wanted).filter(([k, v]) => !same(before[k], v)))
  if (!Object.keys(changes).length) {
    console.log('\nSu Supabase i modelli sono già questi: nessun cambiamento.')
    return
  }
  const backup = saveBackup(ref, before)
  console.log(`\nCopia dei modelli attuali salvata in ${backup}`)

  await call(token, 'PATCH', `/projects/${ref}/config/auth`, changes)
  const after = pick(await call(token, 'GET', `/projects/${ref}/config/auth`))
  const { text, ok } = report(before, wanted, after)
  console.log(`\nRiletti da Supabase:\n${text}`)
  if (!ok) stop('Alcuni modelli non risultano aggiornati: riprova, oppure ripristina con  npm run emails:restore')
  console.log(`\n✓ Fatto. Per tornare ai modelli di prima:  npm run emails:restore -- ${backup}`)
}

main().catch((e) => stop(e.message))
