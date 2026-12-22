import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Logo } from '../components/Brand'
import { BRAND, CONTACT_EMAIL, DISPLAY_HOST, ECOSYSTEM, ECOSYSTEM_URL } from '../lib/brand'
import { supabase } from '../lib/supabase'
import { PLANS as PLAN_DATA, PLAN_BY_ID, PICK, SOON, SOON_LABEL, BOOKINGS_FROM, planLines, planOption, fmtNum, COMPETITOR_UNBRAND_USD } from '../lib/plans'
import '../styles/landing.css'

/**
 * Public landing page at "/" for visitors who are not signed in (signed-in users go straight to the app, see App.jsx).
 * Drawn in the WiSiAgent direction (design-reference/landing.html, DESIGN.md): light, Apple-like, red only on the
 * primary action. Copy fixed by the owner; the photos are in public/landing (WebP, three widths each). The page speaks
 * equally to whoever uses it for their own business and whoever runs it for clients: two ways in under the headline,
 * both to the same price table. The report pages shown are real output of the report renderer (report-pdf-v2.ts) on example data
 * of a fictional salon; the portal is drawn in HTML after the real client portal.
 * Sign-up buttons: while wa_settings.public_signup is off they open the waiting-list form (wa_waitlist_join, migration
 * 0035) with the plan they name already chosen; when it is on they lead to /signup as before. Plan numbers come from
 * src/lib/plans.js; limits and payments are not wired yet.
 */

const CONTACT = CONTACT_EMAIL

/* ---------------------------------------------------------------- sign-up buttons and waiting list */
const CtaCtx = createContext(() => false)

/** true / false once wa_settings.public_signup is read; null while loading (treated as closed). */
function usePublicSignupOn() {
  const [on, setOn] = useState(null)
  useEffect(() => {
    let live = true
    supabase.from('wa_settings').select('value').eq('key', 'public_signup').maybeSingle()
      .then(({ data, error }) => { if (live) setOn(!error && data?.value === true) }, () => { if (live) setOn(false) })
    return () => { live = false }
  }, [])
  return on
}

/** A sign-up button: /signup when registration is open, otherwise the waiting-list form for this intent. */
function Cta({ intent, always = false, className, children }) {
  const open = useContext(CtaCtx)
  return <Link to="/signup" className={className} onClick={(e) => { if (open(intent, always)) e.preventDefault() }}>{children}</Link>
}

const PLAN_OPTS = [['', 'Non ho ancora deciso'], ...PLAN_DATA.map((p) => [p.id, planOption(p)])]
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

function Waitlist({ intent, onClose }) {
  const ref = useRef(null)
  const emailRef = useRef(null)
  const started = useRef(Date.now())
  const [f, setF] = useState({ email: '', kind: intent.kind || 'business', name: '', plan: intent.plan || '', trap: '' })
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [done, setDone] = useState(false)
  useEffect(() => {
    const d = ref.current
    if (d && !d.open) d.showModal()
    emailRef.current?.focus() // showModal focuses the first control (the close button): start from the email
    started.current = Date.now()
  }, [])
  const close = () => ref.current?.close()
  const submit = async (e) => {
    e.preventDefault()
    const email = f.email.trim().toLowerCase()
    if (!EMAIL_RE.test(email)) return setErr('Controlla l’email: sembra incompleta.')
    setBusy(true); setErr('')
    const { error } = await supabase.rpc('wa_waitlist_join', {
      p_email: email, p_kind: f.kind, p_business_name: f.name.trim() || null, p_plan: f.plan || null,
      p_source: intent.source || null, p_trap: f.trap || null, p_elapsed_ms: Date.now() - started.current,
    })
    setBusy(false)
    if (error) {
      return setErr(/troppe|email/i.test(error.message || '') ? error.message : `Non siamo riusciti a salvare la richiesta. Riprova tra poco o scrivici a ${CONTACT}.`)
    }
    setDone(true)
  }
  return (
    <dialog ref={ref} className="lp-dialog" aria-labelledby="lp-wl-t" onClose={onClose} onClick={(e) => { if (e.target === ref.current) close() }}>
      <div className="lp-dialog-in">
        <button type="button" className="lp-dialog-x" aria-label="Chiudi" onClick={close}><Icon name="close" size={20} /></button>
        {done ? (
          <div className="lp-wl-done" role="status">
            <span className="lp-wl-ok" aria-hidden="true"><Icon name="check" size={26} /></span>
            <h2 id="lp-wl-t" className="lp-h3">Sei in lista.</h2>
            <p>Ti scriviamo appena il tuo posto è pronto.</p>
            <button type="button" className="lp-btn lp-btn-ghost" onClick={close} autoFocus>Chiudi</button>
          </div>
        ) : (
          <form onSubmit={submit} noValidate>
            <h2 id="lp-wl-t" className="lp-h3">Entra in lista d’attesa</h2>
            <p className="lp-wl-lead">Stiamo aprendo {BRAND} un po’ alla volta. Lasciaci la tua email: ti scriviamo appena il tuo posto è pronto.</p>
            <label className="lp-wl-field">
              <span>Email</span>
              <input ref={emailRef} type="email" required autoComplete="email" inputMode="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} aria-invalid={!!err && /email/i.test(err)} />
            </label>
            <fieldset className="lp-wl-kind">
              <legend>Chi sei</legend>
              {[['business', 'Sono un’attività'], ['agency', 'Sono un’agenzia']].map(([k, t]) => (
                <label key={k} className={f.kind === k ? 'is-on' : ''}>
                  <input type="radio" name="lp-wl-kind" value={k} checked={f.kind === k} onChange={() => setF({ ...f, kind: k })} />{t}
                </label>
              ))}
            </fieldset>
            <label className="lp-wl-field">
              <span>Nome dell’attività <small>(facoltativo)</small></span>
              <input type="text" maxLength={80} autoComplete="organization" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
            </label>
            <label className="lp-wl-field">
              <span>Piano</span>
              <select value={f.plan} onChange={(e) => setF({ ...f, plan: e.target.value })}>
                {PLAN_OPTS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
              </select>
            </label>
            <label className="lp-wl-trap" aria-hidden="true">Sito web<input tabIndex={-1} autoComplete="off" value={f.trap} onChange={(e) => setF({ ...f, trap: e.target.value })} /></label>
            {err && <p className="lp-wl-err" role="alert">{err}</p>}
            <button className="lp-btn lp-btn-primary lp-btn-lg" disabled={busy}>{busy ? 'Un momento…' : 'Mettimi in lista'}</button>
            <p className="lp-wl-fine">Usiamo la tua email solo per avvisarti. Niente newsletter.</p>
          </form>
        )}
      </div>
    </dialog>
  )
}

const img = (name, widths) => ({
  src: `/landing/${name}-${widths[1]}.webp`,
  srcSet: widths.map((w) => `/landing/${name}-${w}.webp ${w}w`).join(', '),
})
const PORTRAIT = [600, 1000, 1400]

/* one stroke icon set, 24 grid, 1.7 stroke */
const I = {
  calendar: <><rect x="3.5" y="5" width="17" height="15" rx="3" /><path d="M3.5 10h17M8 3v4M16 3v4" /><path d="m9.5 15 1.8 1.8 3.4-3.6" /></>,
  book: <><path d="M5 4.5h10.5a3 3 0 0 1 3 3V20H8a3 3 0 0 1-3-3Z" /><path d="M5 17a3 3 0 0 1 3-3h10.5M9 8.5h6" /></>,
  chat: <><path d="M4 6.5a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3h-6l-4.5 4v-4H7a3 3 0 0 1-3-3Z" /><path d="M8.5 9.5h7M8.5 12.5h4" /></>,
  bell: <><path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15Z" /><path d="M10 21h4" /></>,
  stack: <><rect x="3.5" y="4" width="17" height="6" rx="2" /><rect x="3.5" y="14" width="17" height="6" rx="2" /><path d="M7 7h.01M7 17h.01" /></>,
  portal: <><rect x="3.5" y="4" width="17" height="16" rx="3" /><path d="M3.5 9h17" /><circle cx="8.5" cy="14.5" r="2" /><path d="M13 13.5h4M13 16h2.5" /></>,
  file: <><path d="M7 3.5h7l4.5 4.5v11a1.5 1.5 0 0 1-1.5 1.5H7A1.5 1.5 0 0 1 5.5 19V5A1.5 1.5 0 0 1 7 3.5Z" /><path d="M14 3.5V8h4.5M9 13h6M9 16.5h4" /></>,
  tag: <><path d="M3.5 12.5V5a1.5 1.5 0 0 1 1.5-1.5h7.5l8 8a1.5 1.5 0 0 1 0 2.1l-6.4 6.4a1.5 1.5 0 0 1-2.1 0Z" /><circle cx="8" cy="8" r="1.4" /></>,
  link: <><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" /><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" /></>,
  spark: <><path d="M12 3.5v4M12 16.5v4M3.5 12h4M16.5 12h4" /><path d="m6.5 6.5 2.3 2.3M15.2 15.2l2.3 2.3M6.5 17.5l2.3-2.3M15.2 8.8l2.3-2.3" /></>,
  send: <><path d="M20.5 3.5 10 14" /><path d="m20.5 3.5-6.5 17-4-6.5-6.5-4Z" /></>,
  check: <path d="m5 12.5 4.2 4.2L19 7" />,
  plus: <path d="M12 5v14M5 12h14" />,
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  arrow: <path d="M5 12h14M13 6l6 6-6 6" />,
  globe: <><circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c2.4 2.4 3.5 5.3 3.5 8.5s-1.1 6.1-3.5 8.5c-2.4-2.4-3.5-5.3-3.5-8.5s1.1-6.1 3.5-8.5Z" /></>,
  phoneOff: <><path d="M5 4.5h3.5l2 5-2.5 1.5a11 11 0 0 0 5 5l1.5-2.5 5 2V19a1.5 1.5 0 0 1-1.6 1.5A16 16 0 0 1 3.5 6.1 1.5 1.5 0 0 1 5 4.5Z" /><path d="m16 3.5 4.5 4.5M20.5 3.5 16 8" /></>,
}
function Icon({ name, size = 20 }) {
  return <svg className="lp-ic" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{I[name]}</svg>
}

const NAV = [['#attivita', 'Per la tua attività'], ['#clienti', 'Per i tuoi clienti'], ['#report', 'Report'], ['#prezzi', 'Prezzi'], ['#domande', 'Domande']]

function TopBar() {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!open) return
    const k = (e) => { if (e.key === 'Escape') setOpen(false) }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [open])
  return (
    <header className="lp-bar">
      <div className="lp-bar-in">
        <a href="#top" className="lp-logo" aria-label={`${BRAND}, torna all’inizio`}><Logo size={28} tone="light" /></a>
        <nav className="lp-nav" aria-label="Sezioni">
          {NAV.map(([h, t]) => <a key={h} href={h}>{t}</a>)}
        </nav>
        <div className="lp-bar-act">
          <Link to="/login" className="lp-login">Accedi</Link>
          <Cta intent={{ kind: 'business', plan: 'free', source: 'barra' }} className="lp-btn lp-btn-ink lp-btn-sm">Inizia gratis</Cta>
          <button type="button" className="lp-menu-btn" aria-expanded={open} aria-controls="lp-sheet" aria-label={open ? 'Chiudi il menu' : 'Apri il menu'} onClick={() => setOpen((v) => !v)}>
            <Icon name={open ? 'close' : 'menu'} size={22} />
          </button>
        </div>
      </div>
      <div id="lp-sheet" className="lp-sheet" hidden={!open}>
        {NAV.map(([h, t]) => <a key={h} href={h} onClick={() => setOpen(false)}>{t}</a>)}
        <Link to="/login" onClick={() => setOpen(false)}>Accedi</Link>
      </div>
    </header>
  )
}

/* ---------------------------------------------------------------- hero and product shot */
function Hero() {
  return (
    <section className="lp-hero" id="top">
      <p className="lp-eyebrow">Nuovo · Le prenotazioni</p>
      <h1 className="lp-h1">Il tuo assistente.<br />Risponde. Prenota.<br /><span className="lp-dim">Lavora mentre tu lavori.</span></h1>
      <p className="lp-lead lp-hero-lead">{BRAND} è la piattaforma per costruire il tuo assistente AI. Gli dai il tuo sito, i tuoi documenti e il tuo modo di parlare: lui risponde ai clienti e prende gli appuntamenti, giorno e notte, come lo vuoi tu.</p>
      <div className="lp-hero-cta">
        <Cta intent={{ kind: 'business', plan: 'free', source: 'hero' }} className="lp-btn lp-btn-primary lp-btn-lg">Costruiscilo gratis</Cta>
        <a href="#come-funziona" className="lp-more">Guarda come funziona <span aria-hidden="true">›</span></a>
      </div>
      <nav className="lp-routes" aria-label="Scegli la tua strada">
        <a href="#prezzi" className="lp-route">
          <b>Per la tua attività</b>
          <span>Costruisci il tuo assistente: risponde al posto tuo, come lo vuoi tu.</span>
          <small>Gratis fino a {PLAN_BY_ID.free.assistants} assistenti</small>
          <span className="lp-route-go"><Icon name="arrow" size={18} /></span>
        </a>
        <a href="#prezzi" className="lp-route">
          <b>Per i tuoi clienti</b>
          <span>Costruisci un assistente su misura per ogni cliente, con portale e report a tuo marchio.</span>
          <small>Da €{PLAN_BY_ID['agency-starter'].price} al mese</small>
          <span className="lp-route-go"><Icon name="arrow" size={18} /></span>
        </a>
      </nav>
      <ul className="lp-trust">
        <li>Nessuna carta di credito</li>
        <li>Nessun “Powered by”, nemmeno gratis</li>
        <li>Da €0 al mese</li>
      </ul>
    </section>
  )
}

function ProductShot() {
  return (
    <section className="lp-shot-sec" aria-label="Come lavora il tuo assistente: una prenotazione in chat">
      <div className="lp-shot">
        <div className="lp-chat" role="img" aria-label="Esempio: una cliente chiede se sabato c’è posto per un colore, l’assistente propone tre orari, la cliente sceglie le 11:00, conferma e riceve il codice della prenotazione.">
          <div className="lp-chat-head" aria-hidden="true">
            <span className="lp-chat-av">M</span>
            <span><b>Salone Marta</b><small>Online · risponde subito</small></span>
          </div>
          <div className="lp-chat-body" aria-hidden="true">
            <p className="lp-b lp-b-in" style={{ '--d': '0.3s' }}>Ciao! Sabato avete posto per un colore?</p>
            <p className="lp-b lp-b-out" style={{ '--d': '1.1s' }}>Certo! Il colore dura 90 minuti. Sabato ho questi orari liberi:</p>
            <div className="lp-slots" style={{ '--d': '1.7s' }}><span>09:30</span><span className="is-on">11:00</span><span>15:30</span></div>
            <div className="lp-sum" style={{ '--d': '2.3s' }}>
              <small>Riepilogo</small>
              <b>Colore · Sabato 19 dicembre</b>
              <span>11:00 – 12:30 · €65</span>
              <div className="lp-sum-act"><span className="is-ok">Conferma</span><span>Annulla</span></div>
            </div>
            <p className="lp-b lp-b-out lp-b-done" style={{ '--d': '3s' }}><Icon name="check" size={17} /><span>Fatto! Ti aspettiamo sabato alle 11. Codice WS-4821.</span></p>
          </div>
        </div>
        <div className="lp-shot-side" aria-hidden="true">
          <div className="lp-cal">
            <div className="lp-cal-head"><b>Sabato 19</b><small>Google Calendar</small></div>
            <div className="lp-cal-row"><span className="tnum">09:00</span><i>Taglio · Luca</i></div>
            <div className="lp-cal-row is-new"><span className="tnum">11:00</span><i>Colore · Giulia — nuovo</i></div>
            <div className="lp-cal-row"><span className="tnum">14:00</span><i>Piega · Sara</i></div>
          </div>
          <div className="lp-stat-dark">
            <small>Mentre tagliavi</small>
            <b>3 prenotazioni</b>
            <span>e 12 domande risposte, oggi.</span>
          </div>
        </div>
      </div>
    </section>
  )
}

/* ---------------------------------------------------------------- the problem */
const MOMENTS = [
  { t: '10:15', tag: <><Icon name="phoneOff" size={15} /> 1 chiamata persa</>, text: 'Hai le mani nei capelli di una cliente, il telefono squilla.' },
  { t: '23:10', tag: <>1 messaggio non letto</>, text: 'Hai appena chiuso, qualcuno vuole un tavolo per domani.' },
  { t: 'Domenica', tag: <>4 messaggi non letti</>, text: 'Sei a pranzo con la famiglia e arrivano messaggi su prezzi e orari.' },
]
function Problem() {
  const h = img('hero', [640, 1100, 1600])
  return (
    <section className="lp-sec lp-grey" aria-labelledby="lp-problem-t">
      <div className="lp-wrap">
        <h2 id="lp-problem-t" className="lp-h2">Ogni messaggio senza risposta è un cliente che prenota da un altro.</h2>
        <div className="lp-problem">
          <figure className="lp-problem-photo">
            <img {...h} sizes="(max-width: 900px) 100vw, 50vw" width="1600" height="900" alt="Una parrucchiera asciuga i capelli di un cliente nel suo salone." loading="lazy" decoding="async" />
          </figure>
          <ol className="lp-day">
            {MOMENTS.map((m) => (
              <li key={m.t}>
                <span className="lp-day-time tnum">{m.t}</span>
                <span className="lp-missed">{m.tag}</span>
                <p>{m.text}</p>
              </li>
            ))}
          </ol>
        </div>
        <p className="lp-answer">Il tuo assistente risponde a tutti. <span>Subito.</span> Con le tue informazioni, con il tuo tono, a qualsiasi ora.</p>
      </div>
    </section>
  )
}

/* ---------------------------------------------------------------- two ways */
function Paths() {
  return (
    <section className="lp-sec" aria-labelledby="lp-paths-t">
      <div className="lp-wrap">
        <h2 id="lp-paths-t" className="lp-h2">Un motore.<br /><span className="lp-dim">Due modi per vincere.</span></h2>
        <div className="lp-paths">
          <article className="lp-path" id="attivita">
            <p className="lp-path-who">Per la tua attività</p>
            <h3 className="lp-h3">Il collaboratore più affidabile che avrai mai. <span className="lp-nowrap">Da €0 al mese.</span></h3>
            <ul className="lp-points">
              <li><Icon name="book" /><span>Conosce prezzi, orari e servizi dal tuo sito</span></li>
              <li><Icon name="chat" /><span>Risponde su sito, WhatsApp e Telegram, giorno e notte</span></li>
              <li><Icon name="calendar" /><span>Prende, sposta e cancella gli appuntamenti nel tuo Google Calendar</span></li>
              <li><Icon name="file" /><span>Ogni mese un report: cosa ti chiedono e cosa manca sul sito</span></li>
            </ul>
            <div className="lp-agenda" aria-hidden="true">
              <div className="lp-agenda-row"><span className="tnum">22:47</span><b>Colore, sabato alle 11</b><small>prenotato dal tuo assistente</small></div>
              <div className="lp-agenda-row is-dim"><span className="tnum">23:05</span><b>Orari di sabato</b><small>risposto dal tuo assistente</small></div>
            </div>
          </article>
          <article className="lp-path lp-path-dark" id="clienti">
            <p className="lp-path-who">Per i tuoi clienti</p>
            <h3 className="lp-h3">Costruisci un assistente per ognuno e rivendilo con il tuo marchio. <span className="lp-nowrap">Da stasera.</span></h3>
            <ul className="lp-points">
              <li><Icon name="stack" /><span>Un assistente diverso per ogni cliente, fino a {PLAN_DATA[PLAN_DATA.length - 1].assistants}</span></li>
              <li><Icon name="portal" /><span>Un portale per ogni cliente, con il suo logo o il tuo. Mai il nostro</span></li>
              <li><Icon name="file" /><span>Un report PDF ogni mese, pronto da consegnare</span></li>
              <li><Icon name="tag" /><span>Il prezzo per i tuoi clienti lo decidi tu</span></li>
            </ul>
            <div className="lp-clients" aria-hidden="true">
              <p className="lp-clients-note">Per esempio, i clienti di una freelance:</p>
              {[['O', 'Ottica Sole', '412'], ['B', 'B&B Le Saline', '198']].map(([i, n, c]) => (
                <div key={n} className="lp-client-row"><i>{i}</i><b>{n}</b><small className="tnum">{c} conversazioni</small></div>
              ))}
              <div className="lp-client-row is-dim"><i>+</i><b>8 altri clienti</b><small>ognuno con il suo portale</small></div>
            </div>
          </article>
        </div>
      </div>
    </section>
  )
}

/* ---------------------------------------------------------------- how it works, and what makes it yours */
const OWN = [
  ['book', 'Cosa sa', 'Il tuo sito, i tuoi documenti e i tuoi PDF. Solo quelli: quello che non c’è, non lo inventa.'],
  ['chat', 'Come parla', 'Il tono e le istruzioni li scrivi tu: cosa dire, cosa no, quando passarti la parola.'],
  ['spark', 'Come appare', 'Il nome, l’avatar e i colori che scegli tu, sul tuo sito.'],
  ['link', 'Dove vive', 'Sul tuo sito con una riga di codice, su Telegram e su WhatsApp.'],
  ['globe', 'In che lingue', 'Nella lingua di chi scrive, oppure sempre in italiano, inglese, tedesco o francese.'],
]
function How() {
  return (
    <section className="lp-sec lp-grey" id="come-funziona" aria-labelledby="lp-how-t">
      <div className="lp-wrap">
        <h2 id="lp-how-t" className="lp-h2">Dal link del tuo sito al tuo assistente.<br /><span className="lp-dim">Fatto come vuoi tu, in pochi minuti.</span></h2>
        <ol className="lp-steps">
          <li>
            <span className="lp-step-n tnum" aria-hidden="true">1</span>
            <h3 className="lp-h4">Incolli il link</h3>
            <p>Anche più siti, PDF e documenti.</p>
            <div className="lp-mock" aria-hidden="true">
              <div className="lp-field"><Icon name="link" size={16} /><span>salone-elisa.it</span></div>
              <div className="lp-chips"><span><Icon name="plus" size={13} />listino-2027.pdf</span><span><Icon name="plus" size={13} />servizi.docx</span></div>
            </div>
          </li>
          <li>
            <span className="lp-step-n tnum" aria-hidden="true">2</span>
            <h3 className="lp-h4">L’assistente legge tutto</h3>
            <p>E si aggiorna da solo quando cambi qualcosa.</p>
            <div className="lp-mock" aria-hidden="true">
              <div className="lp-read"><span>Pagine lette</span><b className="tnum">42 / 42</b></div>
              <div className="lp-bar-track"><span /></div>
              <small className="lp-mock-note"><span className="lp-live" />Aggiornamento automatico attivo</small>
            </div>
          </li>
          <li>
            <span className="lp-step-n tnum" aria-hidden="true">3</span>
            <h3 className="lp-h4">Risponde dove ti scrivono</h3>
            <p>Sul sito con una riga di codice, su WhatsApp e su Telegram.</p>
            <div className="lp-mock" aria-hidden="true">
              <code className="lp-code">&lt;script src="{DISPLAY_HOST}/widget.js" async&gt;&lt;/script&gt;</code>
              <div className="lp-chips lp-chips-label"><span>Sito</span><span>WhatsApp</span><span>Telegram</span></div>
            </div>
          </li>
        </ol>

        <h2 className="lp-h2 lp-bento-t">Non un chatbot qualsiasi.<br /><span className="lp-dim">Il tuo.</span></h2>
        <p className="lp-lead lp-sub">Non è un chatbot uguale per tutti: sa solo quello che gli insegni, parla con il tuo tono, ha il tuo nome e i tuoi colori.</p>
        <div className="lp-bento">
          <div className="lp-tile lp-span2">
            <div><h3 className="lp-tile-t">Sa solo quello che gli insegni.</h3><p>Il tuo sito, i listini, i PDF, le domande di sempre. Niente invenzioni: se non lo sa, prende il contatto.</p></div>
            <div className="lp-tags" aria-hidden="true"><span>salonemarta.it · 42 pagine</span><span>Listino 2027.pdf</span><span>Orari e regole</span></div>
          </div>
          <div className="lp-tile">
            <h3 className="lp-tile-t">Parla come te.</h3>
            <p>Tono, nome, colori, lingue.</p>
            <div className="lp-pills" aria-hidden="true"><span className="is-on">Amichevole</span><span>Formale</span><span>IT · EN · DE · FR</span></div>
          </div>
          <div className="lp-tile lp-tile-dark">
            <h3 className="lp-tile-t">Agisce.<br />Non solo risponde.</h3>
            <p>Prenota, sposta e cancella appuntamenti nel tuo Google Calendar. Sempre con la conferma del cliente.</p>
          </div>
          <div className="lp-tile lp-span2">
            <div><h3 className="lp-tile-t">Un assistente. Ogni canale.</h3><p>Lo costruisci una volta, risponde ovunque ti scrivono.</p></div>
            <div className="lp-tags lp-tags-lg" aria-hidden="true"><span>Sul tuo sito</span><span>WhatsApp</span><span>Telegram</span><span>Pagina chat</span></div>
          </div>
        </div>
        <dl className="lp-own-list">
          {OWN.map(([icon, k, v]) => (
            <div key={k}><dt><Icon name={icon} size={18} />{k}</dt><dd>{v}</dd></div>
          ))}
        </dl>
      </div>
    </section>
  )
}

function Gallery() {
  const items = [
    ['barbiere', 'Martedì 10:40', 'Mentre tagli, lui accoglie.', 'Un barbiere taglia i capelli di un cliente con il rasoio elettrico.'],
    ['trattoria', 'Martedì 23:15', 'Mentre chiudi, lui risponde.', 'Il titolare di una trattoria, in grembiule, nella sala vuota dopo la chiusura.'],
    ['fiorista', 'Sabato 17:05', 'Mentre componi, lui consiglia.', 'Una fiorista porge un mazzo di fiori a un cliente sulla porta del negozio.'],
  ]
  return (
    <section className="lp-sec" aria-labelledby="lp-gal-t">
      <div className="lp-wrap">
        <h2 id="lp-gal-t" className="lp-h2">Tu fai il tuo lavoro.<br /><span className="lp-dim">Lui fa tutto il resto.</span></h2>
        <div className="lp-photos">
          {items.map(([n, when, cap, alt]) => (
            <figure key={n} className="lp-photo">
              <img {...img(n, PORTRAIT)} sizes="(max-width: 760px) 86vw, 32vw" width="1400" height="1867" alt={alt} loading="lazy" decoding="async" />
              <figcaption><span className="tnum">{when}</span>{cap}</figcaption>
            </figure>
          ))}
        </div>
      </div>
    </section>
  )
}

/* ---------------------------------------------------------------- reports and portal */
/* November 2026 of the example salon: the same days the report pages were rendered from (348 conversations) */
const NOV = Array.from({ length: 30 }, (_, i) => [3, 9, 10, 11, 12, 16, 8][new Date(Date.UTC(2026, 10, 1 + i)).getUTCDay()] + ((i * 7) % 5))
const NOV_MAX = Math.max(...NOV)
const REPORT_PAGES = [
  ['temi', 'Pagina dei temi: prenotazioni e disponibilità 41%, prezzi dei servizi 24%, orari e festività 17%.'],
  ['numeri', 'Pagina dei numeri: 348 conversazioni, 94% di domande con risposta, 23 contatti raccolti.'],
  ['copertina', 'Copertina del report di novembre 2026 di Salone Marta, con il logo del salone e quello di chi lo gestisce.'],
]
function PortalMock() {
  return (
    <div className="lp-portal" role="img" aria-label="Il portale di Salone Marta, con il logo del salone: 348 conversazioni a novembre, il 94% delle domande con risposta e il report di novembre appena pubblicato.">
      <div className="lp-portal-bar" aria-hidden="true">
        <span className="lp-portal-dots"><i /><i /><i /></span>
        <span className="lp-portal-url">{DISPLAY_HOST}/p/salone-marta</span>
      </div>
      <div className="lp-portal-body" aria-hidden="true">
        <div className="lp-portal-head">
          <img src="/landing/cliente-logo-96.webp" srcSet="/landing/cliente-logo-48.webp 1x, /landing/cliente-logo-96.webp 2x" width="217" height="48" alt="" loading="lazy" decoding="async" />
          <small>Contenuti aggiornati il 30 novembre</small>
        </div>
        <div className="lp-portal-tabs"><span className="is-on">Panoramica</span><span>Conversazioni</span><span>Report</span><span>Argomenti e domande</span></div>
        <div className="lp-portal-new">
          <span><b>Nuovo report: novembre 2026</b><small>Pubblicato il 1 dicembre · 94% domande con risposta</small></span>
          <span className="lp-portal-btn">Apri i report</span>
        </div>
        <div className="lp-portal-stats">
          {[['Conversazioni', '348', '+18%'], ['Domande', '312', '+15%'], ['Con risposta', '94%', '+3 punti'], ['Visitatori', '291', '+12%']].map(([k, v, d]) => (
            <div key={k}><small>{k}</small><b className="tnum">{v}</b><em>{d}</em></div>
          ))}
        </div>
        <div className="lp-portal-chart">
          <small>Andamento delle conversazioni · per giorno</small>
          <div className="lp-portal-cols">{NOV.map((n, i) => <i key={i} style={{ '--h': `${(n / NOV_MAX) * 100}%` }} />)}</div>
        </div>
      </div>
    </div>
  )
}
function Reports() {
  return (
    <section className="lp-sec lp-grey" id="report" aria-labelledby="lp-rep-t">
      <div className="lp-wrap">
        <h2 id="lp-rep-t" className="lp-h2">Ogni mese il cliente vede cosa ha fatto il suo assistente.<br /><span className="lp-dim">E tu non devi fare niente.</span></h2>
        <div className="lp-report-grid">
          <div className="lp-report-copy">
            <p className="lp-lead">A inizio mese {BRAND} prepara il report: quante conversazioni, di cosa si è parlato, a cosa l’assistente ha saputo rispondere e cosa conviene aggiungere. Con il logo e i colori del cliente, e il tuo.</p>
            <ul className="lp-points">
              <li><Icon name="file" /><span>Un PDF pronto da consegnare, fatto con le conversazioni vere del mese</span></li>
              <li><Icon name="portal" /><span>Un portale dove il cliente entra quando vuole: conversazioni, domande frequenti, report</span></li>
              <li><Icon name="send" /><span>Da {PICK.name} il report parte da solo, ogni mese, e il portale può stare sul tuo dominio{SOON.portalDomain && <> <em className="lp-soon">{SOON_LABEL}</em></>}</span></li>
              <li><Icon name="book" /><span>Se l’assistente è tuo, il report lo leggi tu: in cinque minuti sai cosa ti chiedono i clienti</span></li>
            </ul>
          </div>
          <div className="lp-report-art">
            <PortalMock />
            <div className="lp-pages">
              {REPORT_PAGES.map(([n, alt]) => (
                <img key={n} className={`lp-page lp-page-${n}`} src={`/landing/report-${n}-560.webp`} srcSet={`/landing/report-${n}-560.webp 560w, /landing/report-${n}-1120.webp 1120w`} sizes="(max-width: 900px) 70vw, 26vw" width="1120" height="630" alt={alt} loading="lazy" decoding="async" />
              ))}
            </div>
          </div>
        </div>
        <p className="lp-fine">Le pagine qui sopra sono un vero report di {BRAND}, generato con dati di esempio di un salone immaginario.</p>
      </div>
    </section>
  )
}

/* ---------------------------------------------------------------- the price of a logo */
/* competitors' public prices are in dollars: shown in euro at an indicative rate (USD_EUR), stated in the note */
const USD_EUR = 0.86
const BARS = [
  { name: 'Chatbase', usd: 444 },
  { name: 'Chatling', usd: 125 },
  { name: `${BRAND} ${PICK.name}`, eur: PICK.price, us: true },
].map((b) => ({ ...b, eur: b.eur ?? Math.round(b.usd * USD_EUR) }))
const MAX_EUR = Math.max(...BARS.map((b) => b.eur))
function Agencies() {
  return (
    <section className="lp-sec" aria-labelledby="lp-ag-t">
      <div className="lp-wrap lp-agency">
        <figure className="lp-agency-photo">
          <img {...img('agenzia', [640, 1100, 1536])} sizes="(max-width: 900px) 100vw, 40vw" width="1536" height="2048" alt="Una freelance sorride alla sua scrivania, con il portatile aperto e un caffè." loading="lazy" decoding="async" />
        </figure>
        <div className="lp-agency-body">
          <h2 id="lp-ag-t" className="lp-h2">Togliere un logo non dovrebbe costare $99&nbsp;al&nbsp;mese.</h2>
          <p className="lp-lead">Gli altri ti fanno pagare ogni assistente, ogni membro del team e perfino il diritto di non mostrare il loro marchio. Da noi è tutto incluso. Sempre.</p>
          <p className="lp-nobrand"><b>Nessun “Powered by”, nemmeno sul piano gratuito.</b> Altrove, togliere il marchio costa tra ${COMPETITOR_UNBRAND_USD[0]} e ${COMPETITOR_UNBRAND_USD[1]} al mese.</p>
          <figure className="lp-compare">
            <figcaption>Dieci clienti, dieci assistenti, senza marchio, al mese</figcaption>
            <ul>
              {BARS.map((b) => (
                <li key={b.name} className={b.us ? 'is-us' : ''}>
                  <span className="lp-compare-name">{b.name}</span>
                  <span className="lp-compare-track"><span style={{ '--w': `${Math.max(9, (b.eur / MAX_EUR) * 100)}%` }} /></span>
                  <b className="tnum">{b.usd ? '≈ ' : ''}€{b.eur}<small>/mese</small></b>
                </li>
              ))}
            </ul>
            <p className="lp-fine">Prezzi pubblici a dicembre 2026. Chatbase: piano Basic annuale, 9 agenti extra e rimozione del marchio. Chatling: piano Growth, 5 agenti extra e rimozione del marchio. {BRAND} {PICK.name}: {PICK.assistants} assistenti e {fmtNum(PICK.conversations)} conversazioni inclusi, con portale e report per ogni cliente. Chatbase e Chatling indicano i prezzi in dollari ($444 e $125 al mese): li abbiamo convertiti in euro con un cambio indicativo (1 $ ≈ 0,86 €).</p>
          </figure>
        </div>
      </div>
    </section>
  )
}

/* ---------------------------------------------------------------- use cases */
/* Each card starts from what the assistant does today. `book` marks the cards where bookings matter: they name the
   cheapest plan that includes them (BOOKINGS_FROM in src/lib/plans.js). A restaurant needs several tables at the same
   time, which bookings do not handle (one appointment per time slot): its card takes the request and passes it on. */
const CASES = [
  { who: 'Parrucchiere, barbiere, estetista', t: '22:47', q: 'Quanto costa un colore? Sabato siete aperti?', h: 'Risponde anche quando hai le forbici in mano.',
    p: 'Dà prezzi, orari e servizi del tuo listino mentre lavori e fissa l’appuntamento nel tuo Google Calendar, nell’orario libero che sceglie il cliente. Se serve, lo sposta o lo cancella.', book: true },
  { who: 'Ristorante, trattoria, bar', t: '11:52', q: 'Nel menù del pranzo ci sono piatti senza glutine?', h: 'Il menù lo sa a memoria. Anche quello di oggi.',
    p: 'Legge il menù dal sito o dal PDF e risponde su piatti, allergeni, orari e giorni di chiusura. Cambi il menù e lui si aggiorna da solo. Per un tavolo prende nome, numero e orario e te li passa subito.' },
  { who: 'Negozio, anche online', t: 'Domenica', q: 'Spedite anche in Sardegna? In quanti giorni arriva?', h: 'Le domande di sempre, senza rispondere sempre tu.',
    p: 'Spedizioni, resi, taglie, orari del negozio: risponde con le informazioni del tuo sito. Quello che non sa non lo inventa, e dice come contattarti.' },
  { who: 'Studio professionale', t: '19:30', q: 'Che documenti devo portare per il 730?', h: 'Prima dell’appuntamento, il cliente sa già cosa portare.',
    p: 'Spiega servizi, documenti e scadenze con le parole delle tue pagine. Quando serve un parere, non improvvisa: rimanda a te e fissa l’appuntamento in agenda, negli orari che hai deciso tu.', book: true },
]
const CLIENTS = ['Salone Marta', 'Ottica Sole', 'B&B Le Saline', 'Studio Pala', 'Forno Corda', 'Bottega 23', 'Fiori di Nora', 'Palestra Onda', 'Enoteca Serra', 'Dott.ssa Melis']
function UseCases() {
  const free = PLAN_BY_ID.free, st = PLAN_BY_ID['agency-starter']
  const fee = 30
  return (
    <section className="lp-sec lp-grey" id="casi" aria-labelledby="lp-cases-t">
      <div className="lp-wrap">
        <h2 id="lp-cases-t" className="lp-h2">Cosa puoi farci</h2>
        <p className="lp-lead lp-sub">Ognuno costruisce l’assistente che gli serve, con quello che sa della sua attività. Ecco cosa fa, il giorno dopo.</p>
        <div className="lp-cases">
          {CASES.map((c) => (
            <article key={c.who} className="lp-case">
              <p className="lp-case-q"><span className="tnum">{c.t}</span>{c.q}</p>
              <h3 className="lp-h4">{c.h}</h3>
              <p>{c.p}</p>
              <p className="lp-case-meta"><span>{c.who}</span><span className="lp-case-plans">
                <span className="lp-case-plan"><Icon name="check" size={15} />{c.book ? `Per rispondere basta ${free.name}` : `Basta ${free.name}`}</span>
                {c.book && <span className="lp-case-plan"><Icon name="calendar" size={15} />Prenotazioni da {BOOKINGS_FROM.name}{SOON.bookings ? ` · ${SOON_LABEL}` : ''}</span>}
              </span></p>
            </article>
          ))}
          <article className="lp-case lp-case-wide">
            <div>
              <h3 className="lp-h4">Dieci clienti, dieci assistenti, un solo abbonamento.</h3>
              <p>Crei un assistente per ognuno, ognuno con il suo portale e il suo report a fine mese, con il tuo marchio e mai il nostro. Il prezzo lo decidi tu: per esempio, se ogni cliente ti paga €{fee} al mese, incassi €{fee * 10}. {st.name} ne costa {st.price}.</p>
              <p className="lp-case-meta"><span>Freelance o agenzia con dieci clienti</span><span className="lp-case-plan"><Icon name="check" size={15} />Con {st.name}, €{st.price} al mese</span></p>
            </div>
            <div className="lp-case-clients" aria-hidden="true">
              {CLIENTS.map((n) => <span key={n}><i>{n[0]}</i>{n}</span>)}
            </div>
          </article>
        </div>
      </div>
    </section>
  )
}

/* ---------------------------------------------------------------- prices (all numbers from src/lib/plans.js) */
const FOR = { free: 'Per la tua attività, o per provare', 'agency-starter': 'Per i tuoi primi clienti', 'agency-pro': 'Per chi lo rivende sul serio', 'agency-scale': 'Per tanti clienti, tutto col tuo marchio' }
const PLANS = PLAN_DATA.map((p) => ({ ...p, cta: p.price ? `Scegli ${p.name}` : 'Inizia gratis', for: FOR[p.id] }))
function Pricing() {
  return (
    <section className="lp-sec" id="prezzi" aria-labelledby="lp-pr-t">
      <div className="lp-wrap">
        <h2 id="lp-pr-t" className="lp-h2 lp-center">Prezzi che sembrano un errore.<br /><span className="lp-dim">Non lo sono.</span></h2>
        <p className="lp-lead lp-sub lp-center">Paghi le conversazioni, non i crediti. Watermark mai, in nessun piano. Con l’annuale due mesi sono gratis.</p>
        <div className="lp-plans">
          {PLANS.map((p) => (
            <article key={p.name} className={`lp-plan${p.pick ? ' is-pick' : ''}`} aria-label={`Piano ${p.name}`}>
              <header>
                <h3>{p.name}</h3>
                {p.pick && <span className="lp-badge">Consigliato</span>}
              </header>
              <p className="lp-plan-for">{p.for}</p>
              <p className="lp-price"><span className="tnum">€{p.price}</span><small>/mese</small></p>
              <ul>
                {planLines(p).map((it) => (
                  <li key={it.text} className={it.off ? 'is-off' : ''}>
                    <Icon name={it.off ? 'close' : 'check'} size={16} />
                    <span>{it.text}{it.soon && <> <em className="lp-soon">{SOON_LABEL}</em></>}</span>
                  </li>
                ))}
              </ul>
              <Cta intent={{ kind: p.kind, plan: p.id, source: 'prezzi' }} className={`lp-btn ${p.pick ? 'lp-btn-primary' : 'lp-btn-ghost'}`}>{p.cta}</Cta>
            </article>
          ))}
        </div>
        <ul className="lp-nos">
          <li><b>Niente crediti.</b></li>
          <li><b>Niente “Powered by”,</b> su nessun piano, nemmeno gratis.</li>
          <li><b>Niente sorprese:</b> ti avvisiamo all’80%, le conversazioni extra si attivano solo se lo scegli tu.</li>
        </ul>
      </div>
    </section>
  )
}

const FAQ = [
  [`Che cos’è ${BRAND}, esattamente?`, 'La piattaforma per costruire il tuo assistente AI. Non è un chatbot uguale per tutti: gli dai il tuo sito e i tuoi documenti, scegli come parla, come si chiama, che colori ha e dove risponde. Non serve saper programmare: sul sito basta copiare una riga, WhatsApp e Telegram si collegano dalle Integrazioni, con una guida passo passo.'],
  ['Che cos’è una conversazione?', 'Tutti i messaggi che una persona ti scrive in una giornata contano una volta sola. Che faccia una domanda o venti, è una conversazione. Le conversazioni del piano valgono per tutto l’account: con Free sono 100 al mese in tutto, da dividere tra i tuoi assistenti.'],
  ['Come funzionano le prenotazioni?', `Colleghi il tuo Google Calendar e scegli servizi, durate, orari e regole. L’assistente propone solo gli orari davvero liberi, chiede sempre la conferma al cliente prima di prenotare e ti avvisa per email; con il codice della prenotazione il cliente può spostarla o cancellarla. Le prenotazioni sono incluse da ${BOOKINGS_FROM.name}.`],
  ['Lo posso usare per i miei clienti?', `Sì. Da ${PLAN_BY_ID['agency-starter'].name} ogni cliente ha il suo assistente e il suo portale, con il suo logo e i suoi colori o con i tuoi; da ${PICK.name} il report parte da solo ogni mese e il portale può stare su un tuo dominio${SOON.portalDomain ? ' (in arrivo)' : ''}. Il prezzo che fai ai tuoi clienti lo decidi tu, e sul loro assistente non compare nessun “Powered by”.`],
  ['Cosa c’è nel report mensile?', `Quante conversazioni ci sono state e su quali canali, di cosa si è parlato, quante domande hanno avuto risposta e cosa conviene aggiungere al sito. È un PDF con il logo e i colori del cliente; gli esempi di conversazioni sono anonimizzati. Report inclusi: ${PLAN_DATA.map((p) => `${p.name} ${p.reports == null ? 'senza limiti' : `${p.reports} al mese`}`).join(', ').replace(/, ([^,]*)$/, ' e $1')}.`],
  ['Cosa succede se finisco le conversazioni?', 'Ti avvisiamo prima, all’80%. Puoi passare a un piano più grande o aggiungere 1.000 conversazioni a €8. Se non fai niente, l’assistente mostra un messaggio scelto da te fino all’inizio del mese dopo.'],
  ['E se l’assistente non sa rispondere?', 'Non inventa. Lo dice con onestà e indica come contattarti. Tu vedi la domanda tra le conversazioni e puoi aggiungere l’informazione che mancava.'],
  ['Posso disdire quando voglio?', 'Sì, quando vuoi. Nessun vincolo e nessuna penale.'],
]
function Faq() {
  return (
    <section className="lp-sec lp-grey" id="domande" aria-labelledby="lp-faq-t">
      <div className="lp-wrap lp-faq">
        <h2 id="lp-faq-t" className="lp-h2">Domande frequenti</h2>
        <div className="lp-faq-list">
          {FAQ.map(([q, a]) => (
            <details key={q}>
              <summary><span>{q}</span><span className="lp-faq-ic" aria-hidden="true"><Icon name="plus" size={18} /></span></summary>
              <p>{a}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  )
}

function Closing() {
  return (
    <section className="lp-sec lp-close" aria-labelledby="lp-close-t">
      <div className="lp-wrap">
        <h2 id="lp-close-t" className="lp-h1 lp-close-t">Stasera chiudi il negozio.<br /><span className="lp-dim">Il tuo assistente no.</span></h2>
        <p className="lp-lead lp-close-lead">Costruiscilo stasera con il tuo sito e il tuo modo di parlare. Domattina avrà già risposto ai primi clienti.</p>
        <div className="lp-cta">
          <Cta intent={{ kind: 'business', plan: 'free', source: 'chiusura' }} className="lp-btn lp-btn-primary lp-btn-lg">Costruisci il tuo assistente gratis <Icon name="arrow" size={18} /></Cta>
          <Cta intent={{ kind: 'agency', plan: 'agency-starter', source: 'chiusura' }} className="lp-btn lp-btn-ghost lp-btn-lg">Lo voglio per i miei clienti</Cta>
        </div>
        <figure className="lp-close-photo">
          <img {...img('strada', [960, 1600, 2048])} sizes="(max-width: 1120px) 100vw, 1072px" width="2048" height="1152" alt="" loading="lazy" decoding="async" />
        </figure>
      </div>
    </section>
  )
}

export function SiteFooter() {
  return (
    <footer className="lp-foot">
      <div className="lp-foot-in">
        <div className="lp-foot-eco">
          <Logo size={22} tone="light" />
          <span>Parte dell’ecosistema {ECOSYSTEM}</span>
        </div>
        <nav aria-label="Note legali e contatti">
          <Link to="/privacy">Privacy</Link>
          <Link to="/termini">Termini</Link>
          <a href={`mailto:${CONTACT}`}>Contatti</a>
          <a href={ECOSYSTEM_URL} className="lp-foot-eco-link">wisiverse.com →</a>
        </nav>
        <small className="tnum">© {new Date().getFullYear()} {BRAND}</small>
      </div>
    </footer>
  )
}

/** The landing is drawn in the light theme (its reference); the visitor's theme choice comes back on leaving. */
function useLightPage() {
  useEffect(() => {
    const el = document.documentElement
    const prev = el.getAttribute('data-theme')
    el.setAttribute('data-theme', 'light')
    return () => { if (prev) el.setAttribute('data-theme', prev) }
  }, [])
}

export default function Landing() {
  useLightPage()
  useEffect(() => { document.title = `${BRAND} · Il tuo assistente AI. Risponde. Prenota.` }, [])
  const signupOn = usePublicSignupOn()
  const [wl, setWl] = useState(null) // intent of the open waiting-list form
  const openCta = useCallback((intent, always) => {
    if (!always && signupOn === true) return false
    setWl(intent); return true
  }, [signupOn])
  // /?lista opens the form (link from the "Accesso su invito" page)
  useEffect(() => {
    if (new URLSearchParams(window.location.search).has('lista')) setWl({ kind: 'business', plan: '', source: 'link' })
  }, [])
  return (
    <CtaCtx.Provider value={openCta}>
    <div className="lp">
      <a href="#lp-main" className="lp-skip">Vai al contenuto</a>
      <TopBar />
      <main id="lp-main">
        <Hero />
        <ProductShot />
        <Problem />
        <Paths />
        <How />
        <Gallery />
        <Reports />
        <Agencies />
        <UseCases />
        <Pricing />
        <Faq />
        <Closing />
      </main>
      <SiteFooter />
      {wl && <Waitlist intent={wl} onClose={() => setWl(null)} />}
    </div>
    </CtaCtx.Provider>
  )
}

/** Privacy and Termini until the texts are ready: say so and give the contact. */
export function LegalPending({ title }) {
  useLightPage()
  useEffect(() => { document.title = `${title} · ${BRAND}` }, [title])
  return (
    <div className="lp">
      <div className="lp-legal">
        <Link to="/" className="lp-logo" aria-label={`${BRAND}, torna alla pagina principale`}><Logo size={28} tone="light" /></Link>
        <h1 className="lp-h2">{title}</h1>
        <p className="lp-lead">Stiamo preparando questa pagina. {BRAND} fa parte dell’ecosistema {ECOSYSTEM}. Per qualsiasi domanda scrivici a <a href={`mailto:${CONTACT}`}>{CONTACT}</a>.</p>
        <Link to="/" className="lp-btn lp-btn-ghost">Torna alla pagina principale</Link>
      </div>
      <SiteFooter />
    </div>
  )
}
