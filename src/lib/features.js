import { useEffect, useState } from 'react'
import { supabase } from './supabase'

/**
 * Platform feature flags (table wa_settings, migration 0011): switched only from the SQL Editor, the same for every
 * organization. Missing rows or a failed read mean OFF.
 *   inbox_enabled  → Inbox, passaggio a operatore, escalation, risposte degli operatori
 *   leads_enabled  → Lead, raccolta contatti nel widget
 * The edge functions read the same rows (supabase/functions/_shared/features.ts) and enforce them server side.
 */
/**
 * Sending reports by email from the app: internal switch, off for now (VITE_REPORT_EMAIL=true on Vercel turns the
 * buttons, recipients and "Invio" back on; the edge functions also need REPORT_EMAIL_ENABLED=true). While off, reports
 * are approved and downloaded as PDF; the sending code stays in place.
 */
export const REPORT_EMAIL = ['true', '1', 'on'].includes(String(import.meta.env.VITE_REPORT_EMAIL || '').toLowerCase())

export const FEATURES_OFF = { inbox: false, leads: false, loaded: true }

let cache = null
let pending = null

export function loadFeatures() {
  if (cache) return Promise.resolve(cache)
  pending ??= supabase.from('wa_settings').select('key,value').in('key', ['inbox_enabled', 'leads_enabled'])
    .then(({ data }) => {
      const on = (k) => (data || []).some((r) => r.key === k && (r.value === true || r.value === 'true'))
      cache = { inbox: on('inbox_enabled'), leads: on('leads_enabled'), loaded: true }
      return cache
    }, () => (cache = FEATURES_OFF))
  return pending
}

/** { inbox, leads, loaded }: until loaded everything is off (nothing hidden flashes in). */
export function useFeatures() {
  const [f, setF] = useState(cache || { inbox: false, leads: false, loaded: false })
  useEffect(() => { let live = true; loadFeatures().then((v) => live && setF(v)); return () => { live = false } }, [])
  return f
}

/** "Passaggio a operatore" really active for a client: platform Inbox on + enabled in the client's settings. */
export const handoffActive = (client, features) => !!features?.inbox && client?.widget?.human_handoff === true
