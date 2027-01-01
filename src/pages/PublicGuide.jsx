import { useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import { callFunction } from '../lib/supabase'
import { standaloneUrl, widgetSnippet } from '../lib/brand'
import { byKey, guideValues } from '../lib/integrations'
import { IntegrationIcon } from '../components/integrations/Art'
import { GuideVideo, GuideIntro, GuideSteps, GuideCheck, GuideTroubles } from '../components/integrations/Guide'

/**
 * /guida/:token — the public guide of one integration ("Manda la guida al cliente", migration 0037). No login and no
 * access to the account: the page gets only the assistant's name and the values to copy from the `guide` function,
 * shows the same guide as the app (src/lib/integrations, mode 'public') and lets the reader send back what the guide
 * asks for (calendar ID, bot token…) or say they are done. No platform branding: agencies send it to their clients.
 */
export default function PublicGuide() {
  const { token } = useParams()
  const [data, setData] = useState(null)
  const [state, setState] = useState('loading')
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
  const steps = def.guide.steps(values, 'public')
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
      <GuideVideo src={def.video || `/guide/${def.key}.mp4`} title={`come si collega ${def.name}`} />
      {def.guide.intro ? def.guide.intro({}) : <GuideIntro guide={def.guide} />}
      <GuideSteps steps={steps} progressKey={`sd-guide:t:${token}`} startOpen />
      {def.key === 'sito' && <GuideCheck check={def.guide.check} defaultInput={(c.domain || '').replace(/^https?:\/\//, '').replace(/\/$/, '')} run={(url) => callFunction('guide', { mode: 'check', token, url })} />}
      {def.guide.handoff && <Handoff token={token} handoff={def.guide.handoff} sentAt={data.handoff_at} />}
      <GuideTroubles troubles={def.guide.troubles.filter((t) => t.only !== 'app')} />
    </main>
  )
}

function Handoff({ token, handoff, sentAt }) {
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
      setState('sent')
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
    <section className="card ig-check" aria-labelledby="pg-send-h">
      <h2 className="ig-h" id="pg-send-h">{handoff.fields.length ? 'Manda i dati' : 'Hai finito?'}</h2>
      <p className="secondary">{handoff.intro} Arriva solo a chi ti ha mandato questa guida.</p>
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
        <button type="submit" className="btn primary" disabled={state === 'busy'}>{state === 'busy' ? 'Invio…' : handoff.fields.length ? 'Invia' : 'Ho finito'}</button>
      </form>
    </section>
  )
}
