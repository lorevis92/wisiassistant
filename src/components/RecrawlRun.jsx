import { useState } from 'react'
import { callCrawler } from '../lib/supabase'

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

/** What a failed or stopped automatic update means for the assistant, in one sentence. */
export const recrawlMeaning = (review) =>
  `${review ? 'Troppi errori durante la lettura del sito, quindi non è stato cambiato nulla.' : 'Non è stato cambiato nulla.'} L’assistente continua a usare i contenuti di prima.`
