import { useState } from 'react'
import { supabase, callCrawler } from '../lib/supabase'

/**
 * "Esegui di nuovo ora" for an automatic update that failed or needs a look: starts it, then says where to follow it,
 * or why it could not start. Used by the notice on the client's pages and by "Da vedere" in the Panoramica.
 */
export function useRecrawlRun(clientId) {
  const [state, setState] = useState('') // '' | 'busy' | 'started' | 'failed'
  const run = async () => {
    setState('busy')
    try { await callCrawler('/recrawl', { client_id: clientId }); setState('started') } catch { setState('failed') }
  }
  return { state, run }
}

export function RecrawlRunButton({ state, run, className = 'btn sm' }) {
  return (
    <button type="button" className={className} onClick={run} disabled={state === 'busy' || state === 'started'}>
      {state === 'busy' ? 'Avvio…' : state === 'started' ? 'Avviato' : 'Esegui di nuovo ora'}
    </button>
  )
}

export function RecrawlRunStatus({ state }) {
  if (state === 'started') return <div role="status" style={{ marginTop: 4 }}>Aggiornamento avviato: l’avanzamento è nella pagina Crawling.</div>
  if (state === 'failed') return <div role="alert" style={{ marginTop: 4 }}>Non sono riuscito ad avviarlo: il servizio di lettura non risponde. Riprova tra qualche minuto.</div>
  return null
}

/**
 * "Ho verificato": the notice of an automatic update to check (or failed) goes away. Only while it is still in that
 * state: an update that started meanwhile keeps its own outcome. The next update that fails or stops shows it again;
 * one that goes well (automatic or manual) closes it by itself (crawler).
 */
export async function acknowledgeRecrawl(clientId) {
  const { error } = await supabase.from('wa_clients').update({ last_recrawl_status: 'verified' }).eq('id', clientId).in('last_recrawl_status', ['review', 'error'])
  if (error) throw new Error(error.message)
}

export function AckRecrawlButton({ clientId, onDone, className = 'btn sm ghost' }) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  return (
    <>
      <button type="button" className={className} disabled={busy} onClick={async () => {
        setBusy(true); setErr('')
        try { await acknowledgeRecrawl(clientId); await onDone?.() } catch { setErr('Non sono riuscito a segnarlo come visto: riprova.') }
        setBusy(false)
      }}>{busy ? 'Un momento…' : 'Ho verificato'}</button>
      {err && <span role="alert" className="small" style={{ color: 'var(--danger)' }}>{err}</span>}
    </>
  )
}

/** What a failed or stopped automatic update means for the assistant, in one sentence. */
export const recrawlMeaning = (review) =>
  `${review ? 'Troppi errori durante la lettura del sito, quindi non è stato cambiato nulla.' : 'Non è stato cambiato nulla.'} L’assistente continua a usare i contenuti di prima.`
