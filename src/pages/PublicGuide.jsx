import { useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import { callFunction } from '../lib/supabase'
import { standaloneUrl, widgetSnippet } from '../lib/brand'
import { byKey, guideValues } from '../lib/integrations'
import { IntegrationIcon } from '../components/integrations/Art'
import { GuideVideo, GuideTroubles } from '../components/integrations/Guide'
import { Flow, FlowIntro } from '../components/integrations/Flow'

/**
 * /guida/:token — the public guide of one integration ("Manda la guida al cliente", migration 0037). No login and no
 * access to the account: the page gets only the assistant's name and the values to copy from the `guide` function,
 * shows the same guided path as the app, in the same order, one step at a time (src/lib/integrations, mode 'public';
 * src/components/integrations/Flow.jsx), and lets the reader send back what the guide asks for (calendar ID, bot
 * token…) or say they are done, as one of the steps. Where the reader got to is kept in this browser.
 * No platform branding: agencies send it to their clients.
 */
export default function PublicGuide() {
  const { token } = useParams()
  const [data, setData] = useState(null)
  const [state, setState] = useState('loading')
  const pk = `sd-flow:t:${token}`
  const [at, setAt] = useState(() => { const n = Number(localStorage.getItem(pk)); return Number.isFinite(n) && localStorage.getItem(pk) !== null ? n : -1 }) // -1: not started
  const move = (n) => { setAt(n); try { localStorage.setItem(pk, String(n)) } catch { /* private mode */ } }
  useEffect(() => {
    callFunction('guide', { mode: 'public', token })
      .then((d) => { setData(d); setState('ready'); document.title = `Guida: ${byKey(d.kind)?.name || ''} · ${d.client.title || d.client.name}` })
      .catch(() => setState('missing'))
  }, [token])

  if (state === 'loading') return <main className="pg-shell"><div className="secondary">Caricamento…</div></main>
  const def = data && byKey(data.kind)
  if (state === 'missing' || !def) {
    return (
      <main className="pg-shell">
        <div className="card pg-missing">
          <h1 className="ig-title">Questa guida non è più disponibile</h1>
          <p className="secondary">Il link è stato disattivato o non è completo. Chiedi un link nuovo a chi ti ha mandato la guida.</p>
        </div>
      </main>
    )
  }
  const c = data.client
  const values = guideValues({ slug: c.slug, domain: c.domain, snippet: widgetSnippet(c.slug), standalone: standaloneUrl(c.slug), server: data.values })
  const handoff = def.guide.handoff
  let steps = def.guide.steps(values, 'public').map((x) => (x.id === 'send' && handoff ? { ...x, slot: 'handoff' } : x))
  if (handoff && !steps.some((x) => x.slot === 'handoff')) {
    steps = [...steps, { id: 'notify', title: handoff.fields.length ? 'Manda i dati' : 'Avvisa che hai finito', body: handoff.intro, slot: 'handoff' }]
  }
  const run = def.key === 'sito' ? (url) => callFunction('guide', { mode: 'check', token, url }) : null
  const accent = /^#[0-9a-f]{6}$/i.test(c.color || '') ? c.color : null
  return (
    <main className="pg-shell ig-page ig-detail" style={accent ? { '--pg-accent': accent } : undefined}>
      <header className="ig-detail-head pg-head">
        <span className="ig-icon lg" style={{ '--tint': def.tint || 'var(--textMuted)' }}><IntegrationIcon id={def.key} size={28} /></span>
        <div className="ig-detail-title">
          <div className="small secondary">Guida per l’assistente di {c.name}</div>
          <h1 className="ig-title">Collegare {def.name}</h1>
          <p className="secondary">Te l’ha preparata chi gestisce l’assistente. Non serve nessun account: segui i passaggi, e alla fine {def.guide.handoff?.fields?.length ? 'mandagli i dati dal modulo in fondo' : 'avvisalo dal modulo in fondo'}.</p>
        </div>
      </header>
      {at < 0 && (
        <>
          <GuideVideo src={def.video || `/guide/${def.key}.mp4`} title={`come si collega ${def.name}`} />
          <FlowIntro guide={def.guide} onStart={() => move(0)} extra={def.guide.more && <details className="flow-more"><summary>Cosa fa e cosa non fa, nel dettaglio</summary>{def.guide.more({})}</details>} />
        </>
      )}
      {at >= 0 && at < steps.length && (
        <>
          <Flow steps={steps} index={at} setIndex={(n) => move(Math.max(0, n))} run={run} check={def.guide.check}
            defaultInput={(c.domain || '').replace(/^https?:\/\//, '').replace(/\/$/, '')} onFinish={() => move(steps.indexOf(steps.find((x) => x.final)) + 1)}
            slots={{ handoff: ({ next }) => <Handoff token={token} handoff={handoff} sentAt={data.handoff_at} onSent={next} /> }} />
          <p className="small secondary flow-leave">Puoi chiudere la pagina quando vuoi: quando la riapri riparti da questo passo.</p>
        </>
      )}
      {at >= steps.length && (
        <section className="card flow-done" role="status">
          <div className="flow-done-top">
            <span className="flow-done-icon" aria-hidden="true">✓</span>
            <div>
              <h2 className="ig-h" style={{ margin: 0 }}>Hai finito, grazie!</h2>
              <div className="small secondary">Chi gestisce l’assistente completa il collegamento e ti avvisa. Puoi chiudere questa pagina.</div>
            </div>
          </div>
          <div><button type="button" className="btn ghost" onClick={() => move(0)}>Rivedi i passaggi</button></div>
        </section>
      )}
      {at >= 0 && <GuideTroubles troubles={def.guide.troubles.filter((t) => t.only !== 'app')} />}
    </main>
  )
}

function Handoff({ token, handoff, sentAt, onSent }) {
  const [vals, setVals] = useState({})
  const [note, setNote] = useState('')
  const [bad, setBad] = useState({})
  const [state, setState] = useState(sentAt ? 'again' : 'idle') // idle | again | busy | sent | error
  const submit = async (e) => {
    e.preventDefault()
    const errs = {}
    for (const f of handoff.fields) {
      const v = String(vals[f.key] || '').trim()
      if (!v) errs[f.key] = `Manca: ${f.label.toLowerCase()}.`
      else if (f.pattern && !f.pattern.test(v)) errs[f.key] = f.bad
    }
    setBad(errs)
    if (Object.keys(errs).length) return
    setState('busy')
    try {
      await callFunction('guide', { mode: 'handoff', token, data: { ...Object.fromEntries(handoff.fields.map((f) => [f.key, String(vals[f.key]).trim()])), note, done: true } })
      setState('sent'); onSent?.()
    } catch { setState('error') }
  }
  if (state === 'sent') {
    return (
      <section className="card ig-check" role="status">
        <div className="ig-result ok"><span className="ig-result-icon" aria-hidden="true">✓</span><div><b>Inviato</b><div>Grazie! Chi gestisce l’assistente completa il collegamento e ti avvisa. Puoi chiudere questa pagina.</div></div></div>
      </section>
    )
  }
  return (
    <div className="ig-inline-form pg-send">
      <p className="small secondary" style={{ margin: 0 }}>{handoff.intro} Arriva solo a chi ti ha mandato questa guida.</p>
      {state === 'again' && <div className="callout small" style={{ marginBottom: 12 }}>Hai già inviato una volta: se invii di nuovo, valgono i dati nuovi.</div>}
      <form onSubmit={submit} noValidate>
        {handoff.fields.map((f) => (
          <div key={f.key} className="field">
            <label className="label" htmlFor={`pg-${f.key}`}>{f.label}</label>
            <input id={`pg-${f.key}`} className="input mono" autoComplete="off" spellCheck="false" placeholder={f.placeholder} value={vals[f.key] || ''} aria-invalid={!!bad[f.key]} aria-describedby={bad[f.key] ? `pg-${f.key}-e` : undefined}
              onChange={(e) => setVals((x) => ({ ...x, [f.key]: e.target.value }))} />
            {bad[f.key] && <div className="hint" id={`pg-${f.key}-e`} style={{ color: 'var(--danger)' }}>{bad[f.key]}</div>}
          </div>
        ))}
        <div className="field">
          <label className="label" htmlFor="pg-note">Un messaggio (facoltativo)</label>
          <textarea id="pg-note" className="textarea" style={{ minHeight: 64 }} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        {state === 'error' && <div className="callout danger" role="alert" style={{ marginBottom: 12 }}>Non siamo riusciti a inviare: riprova tra poco.</div>}
        <button type="submit" className="btn primary flow-main-btn" disabled={state === 'busy'}>{state === 'busy' ? 'Invio…' : handoff.fields.length ? 'Invia' : 'Ho finito'}</button>
      </form>
    </div>
  )
}
