import { useEffect, useId, useState } from 'react'

/**
 * The parts of an integration page, the same in the app and on the public guide (/guida/<token>):
 * why it is useful and what you need, the steps with their progress, "Verifica collegamento", problemi frequenti.
 * Content comes from src/lib/integrations (one format for every integration); the app adds its interactive pieces
 * through `slots`.
 */

export function CopyField({ label, value, long, missing }) {
  const [done, setDone] = useState(false)
  useEffect(() => { if (!done) return undefined; const t = setTimeout(() => setDone(false), 1800); return () => clearTimeout(t) }, [done])
  if (!value) return missing ? <div className="callout warn small ig-copy-missing">{missing}</div> : null
  const copy = async () => {
    try { await navigator.clipboard.writeText(value); setDone(true) } catch { /* the text stays selectable */ }
  }
  return (
    <div className="ig-copy">
      <span className="ig-copy-label">{label}</span>
      <div className={`ig-copy-row${long ? ' long' : ''}`}>
        <code className="ig-copy-value">{value}</code>
        <button type="button" className={`btn sm${done ? ' ig-copied' : ''}`} onClick={copy} aria-label={`Copia: ${label}`}>{done ? 'Copiato' : 'Copia'}</button>
      </div>
      <span className="sr-only" role="status">{done ? `${label} copiato` : ''}</span>
    </div>
  )
}

/**
 * The tutorial at the top of a guide (public/guide/<file>.mp4, 16:9): play, pause and full screen, never on its own.
 * Nothing shows until the file is there (a missing file fails to load and the space stays hidden).
 */
export function GuideVideo({ src, title }) {
  const [ready, setReady] = useState(false)
  if (!src) return null
  return (
    <section className={`card ig-video${ready ? '' : ' hidden'}`} aria-label={`Video: ${title}`} hidden={!ready}>
      <video className="ig-video-el" src={src} controls preload="metadata" playsInline onLoadedMetadata={() => setReady(true)} onError={() => setReady(false)}>
        <track kind="captions" />
      </video>
    </section>
  )
}

export function GuideIntro({ guide }) {
  return (
    <div className="ig-intro">
      <section className="card ig-why">
        <h2 className="ig-h">Perché è utile</h2>
        <p>{guide.why}</p>
        {guide.example && <p className="ig-example"><span className="ig-example-k">Per esempio</span>{guide.example}</p>}
      </section>
      <section className="card ig-needs">
        <h2 className="ig-h">Cosa ti serve prima di iniziare</h2>
        <ul>{guide.needs.map((n) => <li key={n}>{n}</li>)}</ul>
      </section>
    </div>
  )
}

function useStoredSet(key) {
  const [set, setSet] = useState(() => {
    try { return new Set(JSON.parse(localStorage.getItem(key) || '[]')) } catch { return new Set() }
  })
  const toggle = (id) => setSet((prev) => {
    const n = new Set(prev)
    if (n.has(id)) n.delete(id); else n.add(id)
    try { localStorage.setItem(key, JSON.stringify([...n])) } catch { /* private mode */ }
    return n
  })
  return [set, toggle]
}

function Tabs({ tabs, label = 'Piattaforma del sito' }) {
  const [cur, setCur] = useState(tabs[0].id)
  const uid = useId()
  const t = tabs.find((x) => x.id === cur) || tabs[0]
  return (
    <div className="ig-tabs">
      <div className="ig-tablist" role="tablist" aria-label={label}>
        {tabs.map((x) => (
          <button key={x.id} type="button" role="tab" id={`${uid}-${x.id}`} aria-selected={x.id === t.id} aria-controls={`${uid}-panel`}
            className={x.id === t.id ? 'active' : ''} onClick={() => setCur(x.id)}>{x.label}</button>
        ))}
      </div>
      <div className="ig-tabpanel" role="tabpanel" id={`${uid}-panel`} aria-labelledby={`${uid}-${t.id}`}>
        <div className="ig-tabtext">
          <ol className="ig-substeps">{t.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
          {t.note && <p className="small secondary ig-note">{t.note}</p>}
        </div>
        {t.art && <div className="ig-art">{t.art}</div>}
      </div>
    </div>
  )
}

export function GuideSteps({ steps, slots = {}, progressKey, connected, startOpen = true }) {
  const [done, toggle] = useStoredSet(progressKey)
  const [open, setOpen] = useState(startOpen)
  if (!steps.length) return null
  const isDone = (s) => connected || done.has(s.id)
  const n = steps.filter(isDone).length
  const current = steps.find((s) => !isDone(s))?.id
  return (
    <section className="card ig-guide" aria-labelledby="ig-guide-h">
      <div className="ig-guide-head">
        <div>
          <h2 className="ig-h" id="ig-guide-h">Guida passo passo</h2>
          <div className="small secondary">{connected ? 'Collegamento completato.' : n ? `${n} di ${steps.length} passaggi fatti` : `${steps.length} passaggi`}</div>
        </div>
        <div className="ig-progress" aria-hidden="true"><div className="progress"><div style={{ width: `${Math.round((n / steps.length) * 100)}%` }} /></div></div>
        {!startOpen && <button type="button" className="btn sm ghost" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{open ? 'Nascondi la guida' : 'Rivedi la guida'}</button>}
      </div>
      {open && (
        <ol className="ig-steps">
          {steps.map((s, i) => {
            const d = isDone(s)
            return (
              <li key={s.id} className={`ig-step${d ? ' done' : ''}${s.id === current ? ' current' : ''}`} aria-current={s.id === current ? 'step' : undefined}>
                <span className="ig-step-n" aria-hidden="true">{d ? '✓' : i + 1}</span>
                <div className={`ig-step-main${s.art ? ' with-art' : ''}`}>
                  <div className="ig-step-text">
                    <h3 className="ig-step-title"><span className="sr-only">Passaggio {i + 1}: </span>{s.title}</h3>
                    <div className="ig-step-body">{s.body}</div>
                    {s.copy?.map((c) => <CopyField key={c.label} {...c} />)}
                    {s.slot && slots[s.slot] && <div className="ig-slot">{slots[s.slot]}</div>}
                    {!connected && (
                      <label className="ig-done">
                        <input type="checkbox" className="checkbox" checked={done.has(s.id)} onChange={() => toggle(s.id)} /> Fatto
                      </label>
                    )}
                  </div>
                  {s.art && <div className="ig-art">{s.art}</div>}
                  {s.tabs && <div className="ig-step-wide"><Tabs tabs={s.tabs} label={s.tabsLabel} /></div>}
                </div>
              </li>
            )
          })}
        </ol>
      )}
    </section>
  )
}

/**
 * "Verifica collegamento". run(input) → { ok, code?, info?, detail? }; the integration's texts say what each answer
 * means. check.open: no server check, just open the page (pagina chat).
 */
export function GuideCheck({ check, run, defaultInput = '', openUrl, extra }) {
  const [input, setInput] = useState(defaultInput)
  const [busy, setBusy] = useState(false)
  const [res, setRes] = useState(null)
  useEffect(() => { setInput(defaultInput) }, [defaultInput])
  if (!check) return null
  const go = async () => {
    setBusy(true); setRes(null)
    try { setRes(await run(input.trim())) } catch (e) { setRes({ ok: false, code: 'error', detail: e.message }) }
    setBusy(false)
  }
  return (
    <section className="card ig-check" aria-labelledby="ig-check-h">
      <h2 className="ig-h" id="ig-check-h">Verifica collegamento</h2>
      {check.open ? (
        <>
          <p className="secondary">Apri la pagina e fai una domanda: se risponde, è collegata.</p>
          <a className="btn primary" href={openUrl} target="_blank" rel="noopener">Apri la pagina chat</a>
        </>
      ) : (
        <>
          <p className="secondary">{check.intro}</p>
          <div className="ig-check-row">
            {check.input && (
              <div className="field ig-check-input">
                <label className="label" htmlFor="ig-check-url">{check.input.label}</label>
                <input id="ig-check-url" className="input mono" placeholder={check.input.placeholder} value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') go() }} />
              </div>
            )}
            <button type="button" className="btn primary" disabled={busy || !run} onClick={go}>{busy ? 'Verifico…' : 'Verifica collegamento'}</button>
            {extra}
          </div>
          <CheckResult check={check} res={res} />
        </>
      )}
    </section>
  )
}

/** What a check's answer means, in the integration's own words. */
export function checkMessage(check, res) {
  if (!res) return null
  if (res.ok) return check.ok?.(res.info)
  const c = check.codes?.[res.code]
  return (typeof c === 'function' ? c(res.info) : c) || 'Qualcosa non ha funzionato: riprova tra poco.'
}

/** A check's answer as a small panel (also used inside the steps). */
export function CheckResult({ check, res }) {
  if (!res) return null
  return (
    <div className={`ig-result ${res.ok ? 'ok' : 'ko'}`} role="status">
      <span className="ig-result-icon" aria-hidden="true">{res.ok ? '✓' : '!'}</span>
      <div>
        <b>{res.ok ? 'Funziona' : 'Non ancora'}</b>
        <div>{checkMessage(check, res)}</div>
        {!res.ok && res.detail && <details className="ig-detail"><summary>Dettaglio tecnico</summary><span className="mono">{res.detail}</span></details>}
      </div>
    </div>
  )
}

export function GuideTroubles({ troubles }) {
  if (!troubles?.length) return null
  return (
    <section className="card ig-troubles" aria-labelledby="ig-tr-h">
      <h2 className="ig-h" id="ig-tr-h">Problemi frequenti</h2>
      {troubles.map((t) => (
        <details key={t.q} className="ig-faq">
          <summary>{t.q}</summary>
          <p>{t.a}</p>
        </details>
      ))}
    </section>
  )
}
