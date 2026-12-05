import { supabase } from './supabase'

/**
 * "Da vedere": one meaning and the same words on the home and in the client's Panoramica. The items come from one
 * database function (wa_attention, migration 0028); this file only names them and says where each one leads.
 * Order = what needs the agency first.
 */
export const ATTENTION_DAYS = 30

const n_ = (n, one, many) => (n === 1 ? one : many.replace('{n}', n))

export const ATTENTION = {
  install: {
    tone: 'yellow',
    text: () => 'L’assistente non è ancora sul sito: nessuna conversazione finora',
    action: 'Copia il codice',
    to: (id) => `/clients/${id}/settings#installazione`,
  },
  recrawl_error: {
    tone: 'red',
    text: () => 'Aggiornamento automatico non riuscito',
    action: 'Vedi cosa è successo',
    to: (id) => `/clients/${id}/crawling`,
  },
  recrawl_review: {
    tone: 'yellow',
    text: () => 'Aggiornamento automatico da verificare',
    action: 'Vedi cosa è successo',
    to: (id) => `/clients/${id}/crawling`,
  },
  draft_reports: {
    tone: 'yellow',
    text: (n) => n_(n, '1 report in bozza da approvare', '{n} report in bozza da approvare'),
    action: 'Apri i report',
    to: (id) => `/clients/${id}/reports`,
  },
  new_suggestions: {
    tone: 'yellow',
    text: (n) => n_(n, '1 suggerimento nuovo dal portale cliente', '{n} suggerimenti nuovi dal portale cliente'),
    action: 'Leggi',
    to: (id) => `/clients/${id}/settings/portal`,
  },
  no_answer: {
    tone: 'yellow',
    text: (n) => n_(n, '1 domanda senza contenuto trovato', '{n} domande senza contenuto trovato'),
    period: true,
    action: 'Vedi le domande',
    to: (id) => `/clients/${id}#lacune`,
  },
  new_pages: {
    tone: 'muted',
    text: (n) => n_(n, '1 pagina nuova aggiunta dall’aggiornamento automatico', '{n} pagine nuove aggiunte dall’aggiornamento automatico'),
    action: 'Rivedile',
    to: (id) => `/clients/${id}/crawling`,
  },
  repeated_referrals: {
    tone: 'muted',
    text: (n) => n_(n, '1 domanda che torna più volte è rimandata agli uffici', '{n} domande che tornano più volte sono rimandate agli uffici'),
    period: true,
    action: 'Vedi le domande',
    to: (id) => `/clients/${id}#uffici`,
  },
}

/** "Nessuna cosa da vedere." / "1 cosa da vedere." / "3 cose da vedere." */
export const attentionSummary = (count) => (count === 0 ? 'Niente da vedere.' : count === 1 ? '1 cosa da vedere.' : `${count} cose da vedere.`)

/**
 * Items for every client the user can see (clientId omitted) or for one client. Resolves to null when the database
 * function is not there yet (migration 0028 not run): the caller then shows no claims about what needs attention.
 */
export async function loadAttentionItems(clientId) {
  const { data, error } = await supabase.rpc('wa_attention', clientId ? { p_client: clientId } : {})
  if (error) return null
  return (data || []).filter((x) => ATTENTION[x.kind])
}

/** The same question written differently only in case, accents, punctuation or spaces: same key (wa_question_key). */
export const questionKey = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()
