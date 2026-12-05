import { supabase } from './supabase'

/**
 * "Da vedere": one meaning and the same words on the home, in the Clienti table and in the client's Panoramica. The
 * items come from one database function (wa_attention, migration 0028); this file only names them and says where each
 * one leads. Order = what needs the agency first.
 *  - urgent: the assistant is not serving visitors as it should (not installed, automatic update failed or stopped).
 *    Only these get a coloured dot; the rest are editorial work, with a quiet dot. Urgency is also said in words.
 *  - short: the same thing in a few words, for the home cards and the Clienti table ("Micro · 2 report in bozza").
 */
export const ATTENTION_DAYS = 30

const n_ = (n, one, many) => (n === 1 ? one : many.replace('{n}', n))

export const ATTENTION = {
  install: {
    tone: 'yellow', urgent: true,
    text: () => 'L’assistente non è ancora sul sito: nessuna conversazione finora',
    short: () => 'da installare sul sito',
    action: 'Copia il codice',
    to: (id) => `/clients/${id}/settings#installazione`,
  },
  recrawl_error: {
    tone: 'red', urgent: true,
    text: () => 'Aggiornamento automatico non riuscito',
    short: () => 'aggiornamento non riuscito',
    action: 'Vedi cosa è successo',
    to: (id) => `/clients/${id}/crawling`,
  },
  recrawl_review: {
    tone: 'yellow', urgent: true,
    text: () => 'Aggiornamento automatico da verificare',
    short: () => 'aggiornamento da verificare',
    action: 'Vedi cosa è successo',
    to: (id) => `/clients/${id}/crawling`,
  },
  draft_reports: {
    tone: 'muted',
    text: (n) => n_(n, '1 report in bozza da approvare', '{n} report in bozza da approvare'),
    short: (n) => n_(n, '1 report in bozza', '{n} report in bozza'),
    action: 'Apri i report',
    to: (id) => `/clients/${id}/reports`,
  },
  new_suggestions: {
    tone: 'muted',
    text: (n) => n_(n, '1 suggerimento nuovo dal portale cliente', '{n} suggerimenti nuovi dal portale cliente'),
    short: (n) => n_(n, '1 suggerimento', '{n} suggerimenti'),
    action: 'Leggi',
    to: (id) => `/clients/${id}/settings/portal`,
  },
  no_answer: {
    tone: 'muted',
    text: (n) => n_(n, '1 domanda senza contenuto trovato', '{n} domande senza contenuto trovato'),
    short: (n) => n_(n, '1 domanda senza contenuto', '{n} domande senza contenuto'),
    period: true,
    action: 'Vedi le domande',
    to: (id) => `/clients/${id}#lacune`,
  },
  new_pages: {
    tone: 'muted',
    text: (n) => n_(n, '1 pagina nuova aggiunta dall’aggiornamento automatico', '{n} pagine nuove aggiunte dall’aggiornamento automatico'),
    short: (n) => n_(n, '1 pagina nuova', '{n} pagine nuove'),
    action: 'Rivedile',
    to: (id) => `/clients/${id}/crawling`,
  },
  repeated_referrals: {
    tone: 'muted',
    text: (n) => n_(n, '1 domanda che torna più volte è rimandata agli uffici', '{n} domande che tornano più volte sono rimandate agli uffici'),
    short: (n) => n_(n, '1 domanda ripetuta rimandata agli uffici', '{n} domande ripetute rimandate agli uffici'),
    period: true,
    action: 'Vedi le domande',
    to: (id) => `/clients/${id}#uffici`,
  },
}

/** The full sentence, with the period when it counts the last 30 days: the tooltip and the screen-reader name. */
export const attentionLabel = (x) => {
  const k = ATTENTION[x.kind]
  return `${k.urgent ? 'Urgente: ' : ''}${k.text(x.n)}${k.period ? `, ultimi ${ATTENTION_DAYS} giorni` : ''}`
}

/** Items grouped by client, in the order of the list (most urgent client first), each client's items by rank. */
export function attentionByClient(items) {
  const map = new Map()
  for (const x of items || []) {
    if (!map.has(x.client_id)) map.set(x.client_id, { client_id: x.client_id, client_name: x.client_name, org_id: x.org_id, items: [] })
    map.get(x.client_id).items.push(x)
  }
  return [...map.values()]
}

/** "Nessuna cosa da vedere." / "1 cosa da vedere." / "3 cose da vedere." */
export const attentionSummary = (count) => (count === 0 ? 'Niente da vedere.' : count === 1 ? '1 cosa da vedere.' : `${count} cose da vedere.`)

/**
 * Items for every client the user can see (clientId omitted) or for one client. Resolves to null when the list could
 * not be loaded: the caller then says so, with Riprova, and makes no claim about what needs attention.
 */
export async function loadAttentionItems(clientId) {
  const { data, error } = await supabase.rpc('wa_attention', clientId ? { p_client: clientId } : {})
  if (error) return null
  return (data || []).filter((x) => ATTENTION[x.kind])
}

/** The same question written differently only in case, accents, punctuation or spaces: same key (wa_question_key). */
export const questionKey = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()
