import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth, ROLE_LABEL } from '../lib/auth'
import { BRAND } from '../lib/brand'
import { Modal } from '../components/ui'
import { OrgMark } from '../components/Account'
import ReceivedInvites from '../components/ReceivedInvites'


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
        <p className="secondary small" style={{ margin: '0 0 16px' }}>L’organizzazione raccoglie i tuoi clienti e il tuo team. Ne sarai il titolare: potrai invitare altre persone e scegliere chi segue quali clienti.</p>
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
  const [signals, setSignals] = useState(null) // { [org_id]: { clients, recrawl_review, recrawl_error, draft_reports, new_suggestions } }
  const [creating, setCreating] = useState(false)
  const nav = useNavigate()
  const verified = !!session?.user.email_confirmed_at

  useEffect(() => {
    if (!memberships.length || legacy) return
    let live = true
    ;(async () => {
      // one query for every organization (migration 0027); without it, only the clients this person can see (RLS)
      const r = await supabase.rpc('wa_org_signals')
      const out = {}
      if (!r.error) {
        for (const x of r.data || []) out[x.org_id] = x
      } else {
        const { data, error } = await supabase.from('wa_clients').select('org_id')
        if (error) { if (live) setSignals(false); return }
        for (const c of data || []) (out[c.org_id] ||= { clients: 0, partial: true }).clients++
        out.partial = true // only the counts: never claim "nothing new" without the signals
      }
      if (live) setSignals(out)
    })()
    return () => { live = false }
  }, [memberships.length, legacy])

  const open = (m) => { if (m.org_id) selectOrg(m.org_id); nav('/clients') }
  // a first name only: never the account handle in a heading
  const name = profile?.first?.trim() || ''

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
            <h1>{name ? `Ciao ${name}, iniziamo` : 'Iniziamo'}<span className="grad-text">.</span></h1>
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
  const todo = (x) => (x ? (x.recrawl_review || 0) + (x.recrawl_error || 0) + (x.draft_reports || 0) + (x.new_suggestions || 0) : 0)
  const totalTodo = signals ? memberships.reduce((a, m) => a + todo(signals[m.org_id]), 0) : 0
  const hello = `${greeting()}${name ? `, ${name}` : ''}.`
  const summary = !signals || legacy || signals.partial ? '' : totalTodo === 0 ? ' Nessuna novità da vedere.' : totalTodo === 1 ? ' C’è una cosa da vedere.' : ` Ci sono ${totalTodo} cose da vedere.`
  return (
    <div className="page home">
      <div className="page-head">
        <div>
          <h1>Le tue organizzazioni</h1>
          <p className="lead" style={{ margin: '8px 0 0' }}>{hello}{summary}</p>
        </div>
      </div>
      {invitesBox}
      <div className="org-grid">
        {memberships.map((m, i) => {
          const x = signals ? signals[m.org_id] : null
          const n = x?.clients || 0
          const lines = x ? [
            x.recrawl_error > 0 && ['red', x.recrawl_error === 1 ? '1 aggiornamento automatico non riuscito' : `${x.recrawl_error} aggiornamenti automatici non riusciti`],
            x.recrawl_review > 0 && ['yellow', x.recrawl_review === 1 ? '1 aggiornamento da verificare' : `${x.recrawl_review} aggiornamenti da verificare`],
            x.draft_reports > 0 && ['yellow', x.draft_reports === 1 ? '1 report in bozza' : `${x.draft_reports} report in bozza`],
            x.new_suggestions > 0 && ['yellow', x.new_suggestions === 1 ? '1 suggerimento nuovo dal cliente' : `${x.new_suggestions} suggerimenti nuovi dai clienti`],
          ].filter(Boolean) : []
          return (
            <button key={m.org_id || 'legacy'} type="button" className="org-card" onClick={() => open(m)} style={{ animationDelay: `${i * 40}ms` }}>
              <span className="org-card-top">
                <OrgMark name={m.org.name} size={40} />
                <span className="org-card-role">{ROLE_LABEL[m.role]}</span>
              </span>
              <span className="org-card-name">{m.org.name}</span>
              {!legacy && (
                <span className="org-card-meta num">
                  {signals === null ? 'Caricamento…' : signals === false ? 'Assistenti non disponibili' : n === 1 ? '1 assistente' : `${n} assistenti`}
                </span>
              )}
              {!legacy && signals && !signals.partial && (
                <span className="org-card-signals">
                  {lines.length ? lines.map(([tone, text]) => <span key={text} className={`org-signal ${tone}`}>{text}</span>)
                    : <span className="org-signal ok">Nessuna novità</span>}
                </span>
              )}
            </button>
          )
        })}
      </div>
      {canCreateOrg ? (
        <button type="button" className="org-new" onClick={() => setCreating(true)}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
          Nuova organizzazione
        </button>
      ) : (
        <p className="small secondary home-hint">Per entrare in un’altra organizzazione chiedi un invito a chi la gestisce: lo trovi qui, da accettare.</p>
      )}
      <NewOrgModal open={creating} onClose={() => setCreating(false)} />
    </div>
  )
}
