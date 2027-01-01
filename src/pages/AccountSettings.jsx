import { useEffect, useRef, useState } from 'react'
import { NavLink, Navigate, useNavigate, useParams } from 'react-router-dom'
import { supabase, callFunction } from '../lib/supabase'
import { useAuth, nameMetadata } from '../lib/auth'
import { LANGS } from '../lib/lang'
import { useTheme } from '../lib/theme'
import { Toast, useToast, ConfirmModal } from '../components/ui'
import { Avatar, signOut } from '../components/Account'
import WaitlistAdmin from './WaitlistAdmin'
import { PLANS, SOON, SOON_LABEL, fmtNum, membersText } from '../lib/plans'

const BASE_SECTIONS = [['profilo', 'Profilo'], ['piano', 'Piano'], ['aspetto', 'Aspetto']]
const ADMIN_SECTIONS = [['lista-attesa', 'Lista d’attesa']]

/** Platform administrator (wa_admins): null while checking. */
function usePlatformAdmin() {
  const [on, setOn] = useState(null)
  useEffect(() => { supabase.rpc('wa_is_admin').then(({ data, error }) => setOn(!error && data === true), () => setOn(false)) }, [])
  return on
}

/** Account settings, from the account menu: Profilo, Piano, Aspetto, Esci; Lista d’attesa for platform admins. */
export default function AccountSettings() {
  const { section = 'profilo' } = useParams()
  const nav = useNavigate()
  const [toast, setToast] = useToast()
  const platformAdmin = usePlatformAdmin()
  const SECTIONS = platformAdmin ? [...BASE_SECTIONS, ...ADMIN_SECTIONS] : BASE_SECTIONS
  const adminOnly = ADMIN_SECTIONS.some(([k]) => k === section)
  if (adminOnly && platformAdmin === null) return null
  if (!SECTIONS.some(([k]) => k === section)) return <Navigate to="/settings" replace />
  return (
    <div className="page settings-page">
      <Toast msg={toast} />
      <div className="page-head">
        <div>
          <h1>Impostazioni</h1>
          <p className="lead" style={{ margin: '8px 0 0' }}>Il tuo account, il tuo piano e l’aspetto dell’app.</p>
        </div>
      </div>
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Sezioni delle impostazioni">
          {SECTIONS.map(([k, label]) => (
            <NavLink key={k} to={k === 'profilo' ? '/settings' : `/settings/${k}`} end className={() => (section === k ? 'active' : '')} aria-current={section === k ? 'page' : undefined}>{label}</NavLink>
          ))}
          <button type="button" className="settings-out" onClick={() => signOut(nav)}>Esci</button>
        </nav>
        <div className="settings-body">
          {section === 'profilo' && <Profile setToast={setToast} />}
          {section === 'piano' && <Plan />}
          {section === 'aspetto' && <Appearance />}
          {section === 'lista-attesa' && <WaitlistAdmin setToast={setToast} />}
        </div>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------------------- profile
/** Square-cropped, small JPEG data URL: the photo lives in the account's user_metadata (no storage permissions). */
async function photoDataUrl(file) {
  const img = await new Promise((res, rej) => {
    const url = URL.createObjectURL(file)
    const i = new Image()
    i.onload = () => { URL.revokeObjectURL(url); res(i) }
    i.onerror = () => { URL.revokeObjectURL(url); rej(new Error('Immagine non leggibile')) }
    i.src = url
  })
  const side = Math.min(img.naturalWidth, img.naturalHeight)
  for (const [px, q] of [[96, 0.82], [80, 0.72], [64, 0.65]]) {
    const c = document.createElement('canvas')
    c.width = c.height = px
    c.getContext('2d').drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, px, px)
    const d = c.toDataURL('image/jpeg', q)
    if (d.length < 9000) return d
  }
  throw new Error('Immagine troppo complessa: provane un’altra')
}

function Profile({ setToast }) {
  const { profile } = useAuth()
  const [first, setFirst] = useState(profile?.first || '')
  const [last, setLast] = useState(profile?.last || '')
  const [busy, setBusy] = useState('')
  const fileRef = useRef(null)
  useEffect(() => { setFirst(profile?.first || ''); setLast(profile?.last || '') }, [profile?.first, profile?.last])
  const nameChanged = first.trim() !== (profile?.first || '') || last.trim() !== (profile?.last || '')

  const update = async (data, msg, key) => {
    setBusy(key)
    const { error } = await supabase.auth.updateUser({ data })
    setBusy('')
    setToast(error ? error.message : msg)
  }
  const onPhoto = async (e) => {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    if (!/^image\//.test(f.type)) return setToast('Scegli un’immagine (JPG, PNG, WebP)')
    try { await update({ avatar_url: await photoDataUrl(f) }, 'Foto aggiornata', 'photo') } catch (x) { setToast(x.message) }
  }

  return (
    <div className="col" style={{ gap: 16 }}>
      <section className="card">
        <div className="card-title">Profilo</div>
        <div className="profile-photo">
          <Avatar profile={profile} size={72} />
          <div className="col" style={{ gap: 8 }}>
            <div className="row wrap" style={{ gap: 8 }}>
              <button className="btn sm" disabled={busy === 'photo'} onClick={() => fileRef.current?.click()}>{profile?.avatar ? 'Cambia foto' : 'Carica una foto'}</button>
              {profile?.avatar && <button className="btn sm ghost" disabled={busy === 'photo'} onClick={() => update({ avatar_url: null }, 'Foto rimossa', 'photo')}>Rimuovi</button>}
            </div>
            <span className="hint" style={{ margin: 0 }}>Quadrata, viene ritagliata al centro e ridotta.</span>
            <input ref={fileRef} type="file" accept="image/*" hidden onChange={onPhoto} />
          </div>
        </div>
        <form onSubmit={(e) => { e.preventDefault(); update(nameMetadata(first, last), 'Nome salvato', 'name') }}>
          <div className="grid2">
            <div className="field">
              <label className="label" htmlFor="pf-first">Nome <span className="muted">(facoltativo)</span></label>
              <input id="pf-first" className="input" autoComplete="given-name" maxLength={60} value={first} onChange={(e) => setFirst(e.target.value)} />
            </div>
            <div className="field">
              <label className="label" htmlFor="pf-last">Cognome <span className="muted">(facoltativo)</span></label>
              <input id="pf-last" className="input" autoComplete="family-name" maxLength={60} value={last} onChange={(e) => setLast(e.target.value)} />
            </div>
          </div>
          <div className="field">
            <label className="label" htmlFor="pf-email">Email</label>
            <input id="pf-email" className="input" value={profile?.email || ''} readOnly aria-readonly="true" style={{ maxWidth: 420 }} />
            <div className="hint">L’email di accesso non si cambia da qui. Senza nome, l’app ti chiama “{profile?.email?.split('@')[0]}”.</div>
          </div>
          <button className="btn primary" disabled={busy === 'name' || !nameChanged}>Salva il nome</button>
        </form>
      </section>
      <section className="card">
        <div className="card-title">Lingua</div>
        <div className="field" style={{ marginBottom: 0 }}>
          <label className="label" htmlFor="pf-lang">La tua lingua</label>
          <select id="pf-lang" className="select" style={{ maxWidth: 260 }} value={profile?.lang || 'it'} disabled={busy === 'lang'}
            onChange={(e) => update({ lang: e.target.value }, 'Lingua salvata', 'lang')}>
            {LANGS.map((l) => <option key={l.code} value={l.code}>{l.name}</option>)}
          </select>
          <div className="hint">Le email di WiSiAgent ti arrivano in questa lingua: accesso, inviti, avvisi e notifiche. Presto varrà anche per l’app.</div>
        </div>
      </section>
      <PasswordCard setToast={setToast} />
      <DeleteAccount />
    </div>
  )
}

/**
 * Account deletion (function "account", migration 0014). Blocked while the person owns an organization: they are
 * pointed to its Team page to pass ownership or delete it. Confirmed by typing the account email.
 */
function DeleteAccount() {
  const { profile, memberships, selectOrg } = useAuth()
  const nav = useNavigate()
  const [open, setOpen] = useState(false)
  const owned = memberships.filter((m) => m.role === 'owner' && m.org?.id)
  const others = memberships.length - owned.length
  const goTeam = (id) => { selectOrg(id); nav('/team') }
  const run = async () => {
    await callFunction('account', { action: 'delete_account', confirm_email: profile?.email || '' })
    await supabase.auth.signOut({ scope: 'local' }).catch(() => {})
    nav('/login', { replace: true, state: { notice: 'Il tuo account è stato eliminato.' } })
  }
  return (
    <section className="card danger-card">
      <div className="card-title">Elimina account</div>
      {owned.length > 0 ? (
        <>
          <p className="secondary" style={{ margin: '0 0 12px' }}>
            Sei il titolare di {owned.length === 1 ? 'un’organizzazione' : `${owned.length} organizzazioni`}. Prima di eliminare l’account,
            per ognuna passa la proprietà a un altro membro oppure elimina l’organizzazione (dalla pagina Team, in fondo).
          </p>
          <ul className="owned-list">
            {owned.map((m) => (
              <li key={m.org.id}><span>{m.org.name}</span><button className="btn sm" onClick={() => goTeam(m.org.id)}>Apri il Team</button></li>
            ))}
          </ul>
        </>
      ) : (
        <div className="danger-row">
          <div>
            <b>Elimina definitivamente il tuo account</b>
            <div className="small secondary">
              Esci da {others === 1 ? 'l’organizzazione di cui fai parte' : others > 1 ? `tutte le ${others} organizzazioni di cui fai parte` : 'WiSiAgent'} e
              perdi l’accesso. Clienti e conversazioni delle organizzazioni restano a loro. Non si può annullare.
            </div>
          </div>
          <button className="btn danger" onClick={() => setOpen(true)}>Elimina account</button>
        </div>
      )}
      <ConfirmModal open={open} title="Eliminare il tuo account?" confirmLabel="Elimina il mio account" onClose={() => setOpen(false)} onConfirm={run}
        typeToConfirm={profile?.email} typeLabel={<>Per confermare scrivi la tua email: <b>{profile?.email}</b></>}>
        <div className="callout danger" style={{ marginBottom: 12 }}><b>Non si può annullare.</b></div>
        <ul>
          <li>il tuo account, nome e foto vengono eliminati e non potrai più accedere</li>
          <li>esci da ogni organizzazione e perdi i clienti assegnati</li>
          <li>gli inviti in sospeso per il tuo indirizzo vengono annullati</li>
        </ul>
        <p className="small secondary">Potrai registrarti di nuovo con la stessa email, ma come un account nuovo.</p>
      </ConfirmModal>
    </section>
  )
}

/**
 * New password. If the project asks to re-authenticate for a password change ("secure password change"), Supabase
 * sends a code by email: it is asked here and sent with the new password.
 */
function PasswordCard({ setToast }) {
  const [pw, setPw] = useState('')
  const [pw2, setPw2] = useState('')
  const [nonce, setNonce] = useState(null) // null = not needed; '' = code requested
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const valid = pw.length >= 8 && pw === pw2

  const submit = async (e) => {
    e.preventDefault()
    if (!valid) return
    setBusy(true); setErr('')
    const { error } = await supabase.auth.updateUser(nonce ? { password: pw, nonce: nonce.trim() } : { password: pw })
    if (error && (error.code === 'reauthentication_needed' || /reauthenticat/i.test(error.message)) && nonce === null) {
      const r = await supabase.auth.reauthenticate()
      setBusy(false)
      if (r.error) return setErr(r.error.message)
      setNonce('')
      return
    }
    setBusy(false)
    if (error) return setErr(/should be different/i.test(error.message) ? 'La nuova password deve essere diversa da quella attuale.' : error.message)
    setPw(''); setPw2(''); setNonce(null)
    setToast('Password aggiornata')
  }
  return (
    <section className="card">
      <div className="card-title">Password</div>
      <form onSubmit={submit}>
        <div className="grid2">
          <div className="field"><label className="label" htmlFor="pw-new">Nuova password</label>
            <input id="pw-new" className="input" type="password" autoComplete="new-password" minLength={8} value={pw} onChange={(e) => setPw(e.target.value)} />
            <div className="hint">Almeno 8 caratteri.</div></div>
          <div className="field"><label className="label" htmlFor="pw-new2">Ripeti la nuova password</label>
            <input id="pw-new2" className="input" type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} />
            {pw2 && pw !== pw2 && <div className="hint" style={{ color: 'var(--danger)' }}>Le due password non coincidono.</div>}</div>
        </div>
        {nonce !== null && (
          <div className="field"><label className="label" htmlFor="pw-code">Codice ricevuto via email</label>
            <input id="pw-code" className="input mono" inputMode="numeric" autoComplete="one-time-code" value={nonce} onChange={(e) => setNonce(e.target.value)} style={{ maxWidth: 200 }} />
            <div className="hint">Per sicurezza ti abbiamo mandato un codice: inseriscilo e conferma.</div></div>
        )}
        {err && <div className="callout danger" role="alert" style={{ marginBottom: 14 }}>{err}</div>}
        <button className="btn primary" disabled={!valid || busy || (nonce !== null && !nonce.trim())}>{busy ? 'Un momento…' : nonce !== null ? 'Conferma la nuova password' : 'Cambia password'}</button>
      </form>
    </section>
  )
}

// ---------------------------------------------------------------------------------------------------------- plan
/**
 * The plans, with the same numbers as the landing page (src/lib/plans.js). Informative: nothing is limited yet (the
 * database enforces no plan limit, 0013), conversations are not counted and there are no payments.
 */
function Plan() {
  return (
    <section className="card plan-card">
      <div className="card-title">Il tuo piano</div>
      <div className="plan-note">
        <span className="plan-ico" aria-hidden="true">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3l2.6 5.6 6 .7-4.5 4.1 1.2 6L12 16.5 6.7 19.4l1.2-6L3.4 9.3l6-.7z" /></svg>
        </span>
        <div>
          <p style={{ margin: 0, color: 'var(--heading)', fontWeight: 500 }}>I limiti dei piani non sono ancora attivi.</p>
          <p className="secondary" style={{ margin: '4px 0 0' }}>Per ora puoi creare quante organizzazioni e quanti assistenti vuoi. Quando i piani partiranno varranno questi numeri, e nessun piano mostra un “Powered by” sul tuo assistente.</p>
        </div>
      </div>
      <div className="table-scroll" style={{ marginTop: 16 }}>
        <table className="table stack">
          <thead><tr><th>Piano</th><th>Prezzo</th><th>Assistenti</th><th>Conversazioni al mese</th><th>Pagine per assistente</th><th>Report PDF</th><th>Portale per il cliente</th><th>Team</th></tr></thead>
          <tbody>
            {PLANS.map((p) => (
              <tr key={p.id}>
                <td className="cell-main"><span style={{ fontWeight: 600, color: 'var(--heading)' }}>{p.name}</span>
                  {p.id === 'free' ? <div className="small secondary">Conversazioni in tutto sull’account · senza prenotazioni</div>
                    : <div className="small secondary">Prenotazioni su Google Calendar{SOON.bookings ? ` ${SOON_LABEL.toLowerCase()}` : ''}{p.reportAuto ? ' · report inviato da solo al cliente' : ''}{p.reportFromYou ? ` · email dei report dal tuo indirizzo${SOON.reportFromYou ? ` (${SOON_LABEL.toLowerCase()})` : ''}` : ''}</div>}
                </td>
                <td className="mono nowrap" data-label="Prezzo">€{p.price} al mese</td>
                <td className="mono" data-label="Assistenti">{fmtNum(p.assistants)}</td>
                <td className="mono" data-label="Conversazioni al mese">{fmtNum(p.conversations)}</td>
                <td className="mono" data-label="Pagine per assistente">{fmtNum(p.pages)}</td>
                <td data-label="Report PDF">{p.reports == null ? 'Illimitati' : `${fmtNum(p.reports)} al mese`}</td>
                <td data-label="Portale per il cliente">{p.portal === 'domain' ? <>Sul tuo dominio{SOON.portalDomain && <div className="small secondary">{SOON_LABEL} · oggi con logo e colori</div>}</> : p.portal ? 'Con logo e colori' : 'No'}</td>
                <td data-label="Team">{membersText(p)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

// ---------------------------------------------------------------------------------------------------------- appearance
const THEME_OPTS = [
  ['light', 'Chiaro', 'Sfondi luminosi, ideale di giorno.'],
  ['dark', 'Scuro', 'Il look Cala Elettrica, riposante per gli occhi.'],
  ['auto', 'Automatico', 'Segue l’impostazione del tuo dispositivo.'],
]

function Appearance() {
  const [pref, setPref] = useTheme()
  return (
    <section className="card">
      <div className="card-title">Aspetto</div>
      <div className="theme-cards" role="radiogroup" aria-label="Tema">
        {THEME_OPTS.map(([k, label, desc]) => (
          <label key={k} className={`theme-card${pref === k ? ' on' : ''}`}>
            <input type="radio" name="theme" value={k} checked={pref === k} onChange={() => setPref(k)} />
            <span className={`theme-preview tp-${k}`} aria-hidden="true"><i /><i /><i /></span>
            <span className="theme-card-label">{label}</span>
            <span className="small secondary">{desc}</span>
          </label>
        ))}
      </div>
      <div className="hint" style={{ marginTop: 12 }}>La scelta vale per questo browser. Il selettore resta anche nelle pagine di accesso.</div>
    </section>
  )
}
