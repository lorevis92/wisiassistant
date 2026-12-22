import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth, ROLE_LABEL } from '../lib/auth'
import { BRAND } from '../lib/brand'
import { Modal } from '../components/ui'
import { OrgMark } from '../components/Account'
import ReceivedInvites from '../components/ReceivedInvites'
import { ATTENTION, attentionByClient, attentionSummary, loadAttentionItems, ATTENTION_DAYS } from '../lib/attention'
import AttentionTags from '../components/AttentionTags'
import ClientAvatar, { AVATAR_COLS } from '../components/ClientAvatar'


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

/** Plain-language reason, never the database text. */
function orgError(e) {
  const m = `${e?.code || ''} ${e?.message || ''}`
  if (/duplicate|unique|23505|exists|esist/i.test(m)) return 'Esiste già un’organizzazione con questo nome: scegline un altro.'
  if (/permission|not allowed|denied|42501|forbidden|only|first/i.test(m)) return 'Non puoi creare un’altra organizzazione con questo account. Chiedi un invito a chi gestisce quella che ti serve.'
  if (/fetch|network|failed to|timeout/i.test(m)) return 'Connessione non riuscita: controlla la rete e riprova.'
  return 'Non sono riuscito a creare l’organizzazione. Riprova tra poco.'
}

export function NewOrgModal({ open, onClose }) {
  const { refresh, selectOrg, memberships } = useAuth()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const nav = useNavigate()
  useEffect(() => { if (open) { setName(''); setErr('') } }, [open])
  // an organization you already belong to with the same name: said before sending, not blocking
  const same = (a) => String(a || '').trim().toLowerCase()
  const dup = !!name.trim() && memberships.some((m) => same(m.org?.name) === same(name))
  const submit = async (e) => {
    e.preventDefault()
    setBusy(true); setErr('')
    try {
      const id = await createOrg(name.trim())
      if (id) selectOrg(id)
      await refresh()
      onClose()
      nav('/clients')
    } catch (x) { setErr(orgError(x)) }
    setBusy(false)
  }
  return (
    <Modal open={open} title="Nuova organizzazione" onClose={onClose} width={460}>
      <form onSubmit={submit}>
        <p className="secondary small" style={{ margin: '0 0 16px' }}>L’organizzazione raccoglie i tuoi clienti e il tuo team. Ne sarai il titolare: potrai invitare altre persone e scegliere chi segue quali clienti.</p>
        <div className="field">
          <label className="label" htmlFor="org-new-name">Nome</label>
          <input id="org-new-name" className="input" required autoFocus maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="Es. Agenzia Rossi"
            aria-describedby={dup ? 'org-new-dup' : undefined} />
          {dup && <div className="hint" id="org-new-dup" role="status">Fai già parte di un’organizzazione con questo nome: scegline uno diverso per distinguerle.</div>}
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
  ['Addestra l’assistente', 'WiSiAgent legge le pagine del sito e i documenti che carichi, e risponde con quei contenuti.'],
  ['Incorporalo nel sito', 'Copia una riga di codice nel sito, oppure condividi la pagina chat pronta.'],
]

/** Home after sign-in: "Le tue organizzazioni". */
export default function Home() {
  const { profile, memberships, invites, canCreateOrg, selectOrg, legacy, session } = useAuth()
  const [counts, setCounts] = useState(null) // { [org_id]: clients } · false = not available
  const [items, setItems] = useState(null) // what needs attention, every client (wa_attention) · false = not available
  const [creating, setCreating] = useState(false)
  const [expanded, setExpanded] = useState({}) // org_id → every client with something to see
  const [tries, setTries] = useState(0)
  const [pics, setPics] = useState({}) // client id → picture fields (ClientAvatar)
  const nav = useNavigate()
  const verified = !!session?.user.email_confirmed_at

  useEffect(() => {
    if (!memberships.length || legacy) return
    let live = true
    setCounts(null); setItems(null)
    ;(async () => {
      const [cl, att] = await Promise.all([supabase.from('wa_clients').select(`id,org_id,${AVATAR_COLS}`), loadAttentionItems()])
      if (!live) return
      if (cl.error) setCounts(false)
      else { const out = {}, p = {}; for (const c of cl.data || []) { out[c.org_id] = (out[c.org_id] || 0) + 1; p[c.id] = c } setCounts(out); setPics(p) }
      setItems(att || false) // not loaded: say so with Riprova, never "Niente da vedere"
    })()
    return () => { live = false }
  }, [memberships.length, legacy, tries])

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
  const hello = `${greeting()}${name ? `, ${name}` : ''}.`
  const summary = items ? ` ${attentionSummary(items.length, new Set(items.map((x) => x.client_id)).size)}` : ''
  const failed = !legacy && (counts === false || items === false)
  const MAX = 4 // clients per card before "Mostra tutti"
  return (
    <div className="page home">
      <div className="page-head">
        <div>
          <h1>Le tue organizzazioni</h1>
          <p className="lead" style={{ margin: '8px 0 0' }}>{hello}{summary}</p>
          {items && items.length > 0 && (
            <p className="small secondary home-hint" style={{ margin: '6px 0 0' }}>Ogni voce porta dove si gestisce; le domande contano negli ultimi {ATTENTION_DAYS} giorni.</p>
          )}
        </div>
      </div>
      {invitesBox}
      {failed && (
        <div className="callout danger small row between wrap" role="alert" style={{ gap: 8, marginBottom: 16 }}>
          <span>Non riesco a caricare {counts === false ? 'i clienti e ' : ''}le cose da vedere. Controlla la connessione e riprova.</span>
          <button type="button" className="btn sm" onClick={() => setTries((t) => t + 1)}>Riprova</button>
        </div>
      )}
      <div className={`org-grid${memberships.length === 1 ? ' single' : ''}`}>
        {memberships.map((m, i) => {
          const n = counts ? counts[m.org_id] || 0 : 0
          const mine = items ? items.filter((x) => x.org_id === m.org_id) : []
          const groups = attentionByClient(mine)
          const all = !!expanded[m.org_id]
          const shown = all ? groups : groups.slice(0, MAX)
          const go = () => { if (m.org_id) selectOrg(m.org_id) }
          const urgent = mine.filter((x) => ATTENTION[x.kind]?.urgent).length
          const howMany = counts === null ? '' : counts === false ? 'clienti non disponibili' : n === 1 ? '1 cliente' : `${n} clienti`
          return (
            <div key={m.org_id || 'legacy'} className={`org-card${mine.length ? ' has-items' : ''}`} style={{ animationDelay: `${i * 40}ms` }}>
              <button type="button" className="org-card-open" onClick={() => open(m)} aria-label={`Apri ${m.org.name}, ${ROLE_LABEL[m.role]}${howMany ? `, ${howMany}` : ''}`}>
                <span className="org-card-top">
                  <OrgMark name={m.org.name} size={40} />
                  <span className="org-card-role">{ROLE_LABEL[m.role]}</span>
                </span>
                <span className="org-card-name">{m.org.name}</span>
                {!legacy && (
                  <span className="org-card-meta num">{counts === null ? <span className="skeleton-line" aria-hidden="true" /> : howMany}</span>
                )}
              </button>
              {!legacy && items !== false && (
                <div className="org-card-signals" aria-busy={items === null}>
                  {items === null ? (
                    <span className="org-card-signals-title">Controllo cosa c’è da vedere…</span>
                  ) : (
                    <span className="org-card-signals-title">
                      {groups.length ? `Da vedere in ${groups.length === 1 ? '1 cliente' : `${groups.length} clienti`}` : 'Niente da vedere'}
                      {urgent > 0 && <span className="org-card-urgent">{urgent === 1 ? '1 urgente' : `${urgent} urgenti`}</span>}
                    </span>
                  )}
                  {groups.length > 0 && (
                    <ul className="org-signals">
                      {shown.map((g) => (
                        <li key={g.client_id}>
                          <Link className="org-signal-client client-name-with-av" to={`/clients/${g.client_id}`} onClick={go}><ClientAvatar client={{ ...pics[g.client_id], name: g.client_name }} size={22} />{g.client_name}</Link>
                          <AttentionTags items={g.items} onGo={go} />
                        </li>
                      ))}
                    </ul>
                  )}
                  {groups.length > MAX && (
                    <button type="button" className="org-signal-more" aria-expanded={all} onClick={() => setExpanded((e) => ({ ...e, [m.org_id]: !all }))}>
                      {all ? 'Mostra meno' : `Mostra tutti (${groups.length} clienti)`}
                    </button>
                  )}
                </div>
              )}
            </div>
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
