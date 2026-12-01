import { useEffect, useRef, useState } from 'react'
import { NavLink, Navigate, useNavigate, useParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth, ROLE_LABEL } from '../lib/auth'
import { useTheme } from '../lib/theme'
import { Toast, useToast } from '../components/ui'
import { Avatar, OrgMark, signOut } from '../components/Account'
import { planLabel } from './Home'

const SECTIONS = [['profilo', 'Profilo'], ['piano', 'Piano'], ['aspetto', 'Aspetto']]

/** Account settings, from the account menu: Profilo, Piano, Aspetto, Esci. */
export default function AccountSettings() {
  const { section = 'profilo' } = useParams()
  const nav = useNavigate()
  const [toast, setToast] = useToast()
  if (!SECTIONS.some(([k]) => k === section)) return <Navigate to="/settings" replace />
  return (
    <div className="page settings-page">
      <Toast msg={toast} />
      <div className="page-head">
        <div>
          <h1>Impostazioni</h1>
          <p className="lead" style={{ margin: '8px 0 0' }}>Il tuo account, i piani delle tue organizzazioni e l’aspetto dell’app.</p>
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
          {section === 'piano' && <Plans />}
          {section === 'aspetto' && <Appearance />}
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
  const [name, setName] = useState(profile?.name || '')
  const [busy, setBusy] = useState('')
  const fileRef = useRef(null)
  useEffect(() => { setName(profile?.name || '') }, [profile?.name])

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
        <form className="grid2" onSubmit={(e) => { e.preventDefault(); update({ full_name: name.trim() || null }, 'Nome salvato', 'name') }}>
          <div className="field">
            <label className="label" htmlFor="pf-name">Nome</label>
            <div className="row" style={{ gap: 8 }}>
              <input id="pf-name" className="input" autoComplete="name" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="Nome e cognome" />
              <button className="btn" disabled={busy === 'name' || name.trim() === (profile?.name || '')}>Salva</button>
            </div>
          </div>
          <div className="field">
            <label className="label" htmlFor="pf-email">Email</label>
            <input id="pf-email" className="input" value={profile?.email || ''} readOnly aria-readonly="true" />
            <div className="hint">L’email di accesso non si cambia da qui.</div>
          </div>
        </form>
      </section>
      <PasswordCard setToast={setToast} />
    </div>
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

// ---------------------------------------------------------------------------------------------------------- plans
function monthStart() { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1).toISOString() }

function Usage({ label, used, limit }) {
  const lim = limit === null || limit === undefined ? null : Number(limit)
  const pct = lim ? Math.min(100, Math.round((100 * (used || 0)) / lim)) : null
  return (
    <div className="usage">
      <div className="usage-row"><span>{label}</span><span className="num"><b>{used ?? '–'}</b>{lim !== null ? ` / ${lim}` : ' · illimitati'}</span></div>
      {pct !== null && <div className="usage-bar" role="progressbar" aria-label={label} aria-valuenow={used || 0} aria-valuemin={0} aria-valuemax={lim}><span style={{ width: `${pct}%` }} className={pct >= 90 ? 'hot' : ''} /></div>}
    </div>
  )
}

function Plans() {
  const { memberships } = useAuth()
  const owned = memberships.filter((m) => m.role === 'owner' && m.org_id)
  const [usage, setUsage] = useState({})

  useEffect(() => {
    owned.forEach(async (m) => {
      const id = m.org_id
      const count = (q) => q.then((r) => (r.error ? null : r.count ?? 0))
      const [clients, members, messages] = await Promise.all([
        count(supabase.from('wa_clients').select('id', { count: 'exact', head: true }).eq('org_id', id)),
        count(supabase.from('wa_org_members').select('user_id', { count: 'exact', head: true }).eq('org_id', id)),
        count(supabase.from('wa_messages').select('id, conversation:wa_conversations!inner(client:wa_clients!inner(org_id))', { count: 'exact', head: true })
          .eq('role', 'user').eq('conversation.client.org_id', id).gte('created_at', monthStart())),
      ])
      setUsage((u) => ({ ...u, [id]: { clients, members, messages } }))
    })
  }, [owned.map((m) => m.org_id).join()])

  if (!owned.length) {
    return (
      <section className="card">
        <div className="card-title">Piano</div>
        <p className="secondary" style={{ margin: 0 }}>Il piano si vede qui per le organizzazioni di cui sei owner. Nelle altre lo gestisce il loro owner.</p>
        {memberships.length > 0 && (
          <ul className="plain-list">
            {memberships.map((m) => <li key={m.org_id}><OrgMark name={m.org.name} size={24} /> {m.org.name} <span className="small secondary">· {ROLE_LABEL[m.role]}</span></li>)}
          </ul>
        )}
      </section>
    )
  }
  return (
    <div className="col" style={{ gap: 16 }}>
      {owned.map((m) => {
        const l = m.org.limits || {}
        const u = usage[m.org_id] || {}
        return (
          <section key={m.org_id} className="card">
            <div className="row between wrap" style={{ gap: 12, marginBottom: 16 }}>
              <div className="row" style={{ gap: 12, minWidth: 0 }}>
                <OrgMark name={m.org.name} size={40} />
                <div style={{ minWidth: 0 }}>
                  <div className="card-title" style={{ margin: 0 }}>{m.org.name}</div>
                  <div className="small secondary">Sei owner</div>
                </div>
              </div>
              <span className="plan-chip">Piano {planLabel(m.org.plan)}</span>
            </div>
            <div className="usage-grid">
              <Usage label="Clienti" used={u.clients} limit={l.clients} />
              <Usage label="Membri del team" used={u.members} limit={l.members} />
              <Usage label="Messaggi del mese" used={u.messages} limit={l.messages_per_month} />
            </div>
            <div className="hint" style={{ marginTop: 12 }}>Piani e limiti si gestiranno con i pagamenti; per ora li cambia l’amministratore della piattaforma.</div>
          </section>
        )
      })}
    </div>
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
