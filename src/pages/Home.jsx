import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth, ROLE_LABEL } from '../lib/auth'
import { BRAND } from '../lib/brand'
import { Modal } from '../components/ui'
import { OrgMark } from '../components/Account'
import ReceivedInvites from '../components/ReceivedInvites'

const PLAN_LABEL = { free: 'Free', internal: 'Interno', pro: 'Pro', business: 'Business' }
export const planLabel = (p) => PLAN_LABEL[p] || (p ? p.charAt(0).toUpperCase() + p.slice(1) : '—')

function greeting() {
  const h = new Date().getHours()
  return h < 5 ? 'Buonanotte' : h < 13 ? 'Buongiorno' : h < 18 ? 'Buon pomeriggio' : 'Buonasera'
}

/**
 * Creates an organization (database function wa_create_org, migration 0012: platform admin, or open sign-up for a
 * first organization). Without 0012 it falls back to wa_signup_create_org (open sign-up, first organization).
 */
async function createOrg(name) {
  let r = await supabase.rpc('wa_create_org', { p_name: name })
  if (r.error && /wa_create_org|schema cache|does not exist/i.test(r.error.message)) r = await supabase.rpc('wa_signup_create_org', { p_name: name })
  if (r.error) throw r.error
  return r.data
}

export function NewOrgModal({ open, onClose }) {
  const { refresh, selectOrg } = useAuth()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const nav = useNavigate()
  useEffect(() => { if (open) { setName(''); setErr('') } }, [open])
  const submit = async (e) => {
    e.preventDefault()
    setBusy(true); setErr('')
    try {
      const id = await createOrg(name.trim())
      if (id) selectOrg(id)
      await refresh()
      onClose()
      nav('/clients')
    } catch (x) { setErr(x.message) }
    setBusy(false)
  }
  return (
    <Modal open={open} title="Nuova organizzazione" onClose={onClose} width={460}>
      <form onSubmit={submit}>
        <p className="secondary small" style={{ margin: '0 0 16px' }}>L’organizzazione raccoglie i tuoi clienti e il tuo team. Ne sarai l’owner: potrai invitare altre persone e scegliere chi segue quali clienti.</p>
        <div className="field">
          <label className="label" htmlFor="org-new-name">Nome</label>
          <input id="org-new-name" className="input" required autoFocus maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="Es. Agenzia Rossi" />
        </div>
        {err && <div className="callout danger" role="alert" style={{ marginBottom: 14 }}>{err}</div>}
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="btn ghost" onClick={onClose}>Annulla</button>
          <button className="btn primary" disabled={busy || !name.trim()}>{busy ? 'Creazione…' : 'Crea organizzazione'}</button>
        </div>
      </form>
    </Modal>
  )
}

const STEPS = [
  ['Crea un cliente', 'Uno per ogni sito o ente che segui: nome e indirizzo del sito bastano per cominciare.'],
  ['Addestra l’assistente', 'Sardesk legge le pagine del sito e i documenti che carichi, e risponde con quei contenuti.'],
  ['Incorporalo nel sito', 'Copia una riga di codice nel sito, oppure condividi la pagina chat pronta.'],
]

/** Home after sign-in: "Le tue organizzazioni". */
export default function Home() {
  const { profile, memberships, invites, canCreateOrg, selectOrg, legacy, session } = useAuth()
  const [counts, setCounts] = useState(null)
  const [creating, setCreating] = useState(false)
  const nav = useNavigate()
  const verified = !!session?.user.email_confirmed_at

  useEffect(() => {
    if (!memberships.length) return
    // clients this person can see (RLS), per organization
    supabase.from('wa_clients').select('org_id').then(({ data }) => {
      const c = {}
      for (const r of data || []) c[r.org_id] = (c[r.org_id] || 0) + 1
      setCounts(c)
    })
  }, [memberships.length])

  const open = (m) => { if (m.org_id) selectOrg(m.org_id); nav('/clients') }
  const name = profile?.name ? profile.name.split(/\s+/)[0] : profile?.display

  const invitesBox = invites.length > 0 && (
    <section className="home-invites" aria-labelledby="inv-title">
      <div className="home-invites-head">
        <span className="home-invites-ico" aria-hidden="true"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 7l9 6 9-6" /><rect x="3" y="5" width="18" height="14" rx="2" /></svg></span>
        <div>
          <h2 id="inv-title">{invites.length === 1 ? 'Hai un invito' : `Hai ${invites.length} inviti`}</h2>
          <p>Entri in un’organizzazione solo se accetti.</p>
        </div>
      </div>
      <ReceivedInvites compact />
    </section>
  )

  // ------------------------------------------------------------------ empty state: first organization
  if (!memberships.length) {
    return (
      <div className="page home">
        {invitesBox}
        <section className="welcome">
          <div className="welcome-copy">
            <span className="eyebrow">Benvenuto in {BRAND}</span>
            <h1>Ciao {name}, iniziamo<span className="grad-text">.</span></h1>
            <p className="lead">{BRAND} crea assistenti AI che rispondono ai visitatori dei siti dei tuoi clienti, con i loro contenuti. Tutto parte da un’organizzazione: lì vivono i tuoi clienti e il tuo team.</p>
            {!verified && <div className="callout warn" style={{ margin: '0 0 18px' }}>Conferma prima il tuo indirizzo {session?.user.email}: apri l’email di conferma che hai ricevuto.</div>}
            {canCreateOrg ? (
              <button className="btn primary lg" onClick={() => setCreating(true)}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
                Crea la tua prima organizzazione
              </button>
            ) : (
              <div className="callout">Per entrare serve un invito: chiedilo a chi usa già {BRAND} nella tua organizzazione. Quando arriva lo trovi qui, in alto.</div>
            )}
            {canCreateOrg && <p className="small secondary" style={{ marginTop: 14 }}>oppure chiedi un invito a chi usa già {BRAND}.</p>}
          </div>
          <ol className="steps" aria-label="Come funziona">
            {STEPS.map(([t, d], i) => (
              <li key={t}>
                <span className="step-n" aria-hidden="true">{i + 1}</span>
                <div><b>{t}</b><span>{d}</span></div>
              </li>
            ))}
          </ol>
        </section>
        <NewOrgModal open={creating} onClose={() => setCreating(false)} />
      </div>
    )
  }

  // ------------------------------------------------------------------ organizations
  return (
    <div className="page home">
      <div className="page-head">
        <div>
          <h1>{greeting()}, {name}</h1>
          <p className="lead" style={{ margin: '8px 0 0' }}>Scegli un’organizzazione per gestire i suoi clienti, il team e gli assistenti.</p>
        </div>
      </div>
      {invitesBox}
      <h2 className="home-section">Le tue organizzazioni</h2>
      <div className="org-grid">
        {memberships.map((m, i) => (
          <button key={m.org_id || 'legacy'} type="button" className="org-card" onClick={() => open(m)} style={{ animationDelay: `${i * 40}ms` }}>
            <div className="org-card-top">
              <OrgMark name={m.org.name} size={48} />
              <span className="badge">{planLabel(m.org.plan)}</span>
            </div>
            <div className="org-card-name">{m.org.name}</div>
            <div className="org-card-meta">
              <span className={`role-pill role-${m.role}`}>{ROLE_LABEL[m.role]}</span>
              {!legacy && <span>{counts === null ? '…' : `${counts[m.org_id] || 0} ${(counts[m.org_id] || 0) === 1 ? 'cliente' : 'clienti'}`}</span>}
            </div>
            <span className="org-card-go" aria-hidden="true">Apri <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14M13 6l6 6-6 6" /></svg></span>
          </button>
        ))}
        {canCreateOrg ? (
          <button type="button" className="org-card org-card-new" onClick={() => setCreating(true)}>
            <span className="org-new-plus" aria-hidden="true"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg></span>
            <span className="org-card-name">Nuova organizzazione</span>
            <span className="small secondary">Per un nuovo gruppo di clienti, con un team suo.</span>
          </button>
        ) : (
          <div className="org-card org-card-info">
            <span className="org-new-plus muted" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 7l9 6 9-6" /><rect x="3" y="5" width="18" height="14" rx="2" /></svg></span>
            <span className="org-card-name">Un’altra organizzazione?</span>
            <span className="small secondary">Per entrare in un’altra organizzazione chiedi un invito a chi la gestisce: comparirà qui in alto, da accettare.</span>
          </div>
        )}
      </div>
      <NewOrgModal open={creating} onClose={() => setCreating(false)} />
    </div>
  )
}
