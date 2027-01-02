import { useEffect, useRef, useState } from 'react'
import { CopyField, CheckResult, Sites, Tabs } from './Guide'

/**
 * The guided connection, the same for every integration, in the app and on the public guide (/guida/<token>).
 *
 *   FlowIntro   a short explanation and one button, «Inizia»
 *   Flow        one step at a time: «Passo 2 di 5», the step's one thing to do, one main button, «Indietro»
 *   DoneHead    once connected: what works, «Verifica di nuovo», the links that matter
 *   Disconnect  «Scollega», at the bottom, with its confirmation
 *   Review      the steps again, closed, for whoever wants to reread them
 *
 * A step (src/lib/integrations, steps(v, mode)) is one of three kinds:
 *   - outside WiSiAgent: `site` says where to go (a button opens it), `art` shows where to click; «L’ho fatto»
 *   - inside WiSiAgent: `slot` names an interactive piece the page gives (slots[name]({ next, back })), which checks
 *     what it can and calls next() only when the step is really done
 *   - the real test: `final`; `run` must answer ok, otherwise the answer says what is missing and how to fix it
 */

export function FlowIntro({ guide, extra, onStart, resume }) {
  return (
    <section className="card flow-intro" aria-labelledby="flow-intro-h">
      <h2 className="ig-h" id="flow-intro-h">Cosa fa</h2>
      <p className="flow-why">{guide.why}</p>
      {guide.example && <p className="ig-example"><span className="ig-example-k">Per esempio</span>{guide.example}</p>}
      {guide.needs?.length > 0 && (
        <div className="flow-needs">
          <h3>Ti serve</h3>
          <ul>{guide.needs.map((n) => <li key={n}>{n}</li>)}</ul>
        </div>
      )}
      {extra}
      <div className="flow-actions">
        <button type="button" className="btn primary lg flow-main-btn" onClick={onStart}>{resume || 'Inizia'}</button>
      </div>
    </section>
  )
}

export function Flow({ steps, index, setIndex, slots = {}, run, check, onFinish, defaultInput }) {
  const n = steps.length
  const i = Math.min(Math.max(index || 0, 0), n - 1)
  const s = steps[i]
  const head = useRef(null)
  const first = useRef(true)
  // a new step: its title gets the focus (screen readers) and comes into view (phones)
  useEffect(() => {
    if (first.current) { first.current = false; return }
    head.current?.focus({ preventScroll: true })
    head.current?.closest('.flow')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [i])
  if (!s) return null
  const next = () => setIndex(i + 1)
  const back = () => setIndex(i - 1)
  const slot = s.slot && slots[s.slot]
  const kind = slot ? 'slot' : s.final && run ? 'final' : 'manual'
  return (
    <section className="card flow" aria-labelledby="flow-h">
      <div className="flow-top">
        <span className="flow-count">Passo {i + 1} di {n}</span>
        <div className="progress flow-progress" role="progressbar" aria-label="Avanzamento" aria-valuemin={0} aria-valuemax={n} aria-valuenow={i + 1}><div style={{ width: `${Math.round(((i + 1) / n) * 100)}%` }} /></div>
      </div>
      <h2 className="flow-title" id="flow-h" ref={head} tabIndex={-1}>{s.title}</h2>
      <div className={`flow-main${s.art ? ' with-art' : ''}`}>
        <div className="flow-text">
          <Sites site={s.site} />
          {s.body && <div className="flow-body">{s.body}</div>}
          {s.copy?.map((c) => <CopyField key={c.label} {...c} />)}
        </div>
        {s.art && <div className="ig-art flow-art">{s.art}</div>}
      </div>
      {s.tabs && <Tabs tabs={s.tabs} label={s.tabsLabel} />}
      {kind === 'slot' && <div className="flow-slot">{slot({ next, back })}</div>}
      {kind === 'final' && <FinalTest key={s.id} check={check} run={run} open={s.open} defaultInput={defaultInput} onOk={onFinish} />}
      <div className="flow-actions">
        {i > 0 ? <button type="button" className="btn ghost" onClick={back}>← Indietro</button> : <span />}
        {kind === 'manual' && <button type="button" className="btn primary flow-main-btn" onClick={next}>{s.cta || (s.site ? 'L’ho fatto' : 'Avanti')}</button>}
      </div>
    </section>
  )
}

/** The last step: a real test that has to succeed. ok → onOk(res) (switches everything on); otherwise what to fix. */
function FinalTest({ check, run, open, defaultInput = '', onOk }) {
  const [input, setInput] = useState(defaultInput)
  const [busy, setBusy] = useState(false)
  const [res, setRes] = useState(null)
  const go = async () => {
    setBusy(true); setRes(null)
    let r
    try { r = await run(input.trim()) } catch (e) { r = { ok: false, code: 'error', detail: e.message } }
    if (r?.ok) {
      try { await onOk?.(r) } catch (e) { r = { ok: false, code: 'error', detail: e.message } }
    }
    setRes(r); setBusy(false)
  }
  return (
    <div className="flow-slot">
      <div className="ig-inline-form flow-test">
        {check?.intro && <div className="small secondary">{check.intro}</div>}
        {check?.input && (
          <div className="field" style={{ marginBottom: 0 }}>
            <label className="label" htmlFor="flow-test-in">{check.input.label}</label>
            <input id="flow-test-in" className="input mono" placeholder={check.input.placeholder} value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') go() }} />
          </div>
        )}
        <div className="row wrap" style={{ gap: 8 }}>
          <button type="button" className="btn primary flow-main-btn" disabled={busy} onClick={go}>{busy ? 'Provo…' : res && !res.ok ? 'Riprova' : 'Fai la prova'}</button>
          {open && <a className="btn ghost" href={open.url} target="_blank" rel="noopener">{open.label} ↗</a>}
        </div>
        <CheckResult check={check} res={res} />
      </div>
    </div>
  )
}

/** Top of a connected integration: the state, the test again, the links that matter. */
export function DoneHead({ title, summary, check, run, links, banner }) {
  const [busy, setBusy] = useState(false)
  const [res, setRes] = useState(null)
  const go = async () => {
    setBusy(true); setRes(null)
    try { setRes(await run()) } catch (e) { setRes({ ok: false, code: 'error', detail: e.message }) }
    setBusy(false)
  }
  return (
    <section className="card flow-done" aria-labelledby="flow-done-h">
      {banner && <div className="callout ok small flow-banner" role="status">{banner}</div>}
      <div className="flow-done-top">
        <span className="flow-done-icon" aria-hidden="true">✓</span>
        <div style={{ minWidth: 0 }}>
          <h2 className="ig-h" id="flow-done-h" style={{ margin: 0 }}>{title || 'Collegato e attivo'}</h2>
          {summary && <div className="small secondary flow-done-sum">{summary}</div>}
        </div>
      </div>
      <div className="row wrap" style={{ gap: 8 }}>
        {links}
        {run && check && !check.open && <button type="button" className="btn" disabled={busy} onClick={go}>{busy ? 'Verifico…' : 'Verifica di nuovo'}</button>}
      </div>
      <CheckResult check={check} res={res} />
    </section>
  )
}

/** «Scollega», last on the page: what it does, then a confirmation. d = { label, text, run } */
export function Disconnect({ d }) {
  const [ask, setAsk] = useState(false)
  const [busy, setBusy] = useState(false)
  if (!d) return null
  const go = async () => { setBusy(true); try { await d.run() } finally { setBusy(false); setAsk(false) } }
  return (
    <section className="card flow-off" aria-labelledby="flow-off-h">
      <h2 className="ig-h" id="flow-off-h">{d.label}</h2>
      <p className="small secondary" style={{ margin: '0 0 12px' }}>{d.text}</p>
      {!ask ? <button type="button" className="btn ghost danger" onClick={() => setAsk(true)}>{d.label}</button> : (
        <div className="row wrap" style={{ gap: 8 }}>
          <button type="button" className="btn danger" disabled={busy} onClick={go}>{busy ? 'Scollego…' : 'Sì, scollega'}</button>
          <button type="button" className="btn ghost" onClick={() => setAsk(false)}>Annulla</button>
        </div>
      )}
    </section>
  )
}

/** The steps again, closed: for rereading, not for doing. */
export function Review({ steps }) {
  if (!steps?.length) return null
  return (
    <details className="card flow-review">
      <summary>Rivedi i passaggi</summary>
      <ol className="flow-review-list">
        {steps.map((s) => (
          <li key={s.id}>
            <b>{s.title}</b>
            <Sites site={s.site} compact />
            {s.body && <div className="small secondary">{s.body}</div>}
            {s.copy?.map((c) => <CopyField key={c.label} {...c} />)}
          </li>
        ))}
      </ol>
    </details>
  )
}
