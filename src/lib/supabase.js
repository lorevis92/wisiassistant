import { createClient } from '@supabase/supabase-js'

export const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL
export const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY
export const CRAWLER_URL = (import.meta.env.VITE_CRAWLER_URL || '').replace(/\/$/, '')

// read before the client consumes the URL: true when the page was opened from a password-recovery email link
export const OPENED_FROM_RECOVERY = typeof window !== 'undefined' && /type=recovery/.test(`${window.location.hash}${window.location.search}`)

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY)

export const FUNCTIONS_URL = `${SUPABASE_URL}/functions/v1`

/** Calls a Supabase Edge Function with the current session token. */
export async function callFunction(name, body) {
  const { data: { session } } = await supabase.auth.getSession()
  const res = await fetch(`${FUNCTIONS_URL}/${name}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${session?.access_token || SUPABASE_ANON_KEY}`,
    },
    body: JSON.stringify(body || {}),
  })
  const text = await res.text()
  let json
  try { json = JSON.parse(text) } catch { json = { raw: text } }
  if (!res.ok) throw new Error(json.error || json.message || `Errore ${res.status}`)
  return json
}

/** Calls an Edge Function that returns a file (report PDF): { blob, filename }. */
export async function callFunctionFile(name, body) {
  const { data: { session } } = await supabase.auth.getSession()
  const res = await fetch(`${FUNCTIONS_URL}/${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${session?.access_token || SUPABASE_ANON_KEY}` },
    body: JSON.stringify(body || {}),
  })
  if (!res.ok) {
    const text = await res.text()
    let j
    try { j = JSON.parse(text) } catch { j = {} }
    throw new Error(j.error || j.message || (res.status === 404 ? 'Funzione report-pdf non ancora pubblicata su Supabase' : `Errore ${res.status}`))
  }
  const cd = res.headers.get('content-disposition') || ''
  const filename = /filename="([^"]+)"/.exec(cd)?.[1] || 'report.pdf'
  return { blob: await res.blob(), filename }
}

/** Calls the crawler service (Railway) with the admin session token. */
export async function callCrawler(path, body, method = 'POST') {
  const { data: { session } } = await supabase.auth.getSession()
  const res = await fetch(`${CRAWLER_URL}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session?.access_token || ''}`,
    },
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json.detail || json.error || `Errore crawler ${res.status}`)
  return json
}

/** Every row of a query, page by page (a single request returns at most 1000 rows). `build` returns a fresh query
 * with a stable order. Resolves like a query: { data, error }. */
export async function fetchAll(build, page = 1000) {
  const out = []
  for (;;) {
    const { data, error } = await build().range(out.length, out.length + page - 1)
    if (error) return { data: out.length ? out : null, error }
    out.push(...(data || []))
    if (!data || data.length < page) return { data: out, error: null }
  }
}

/**
 * Real data only: build(real) returns the query, with `.eq('is_test', false)` (or the joined conversation's) when
 * real = true. Test conversations of the Prova tab (migration 0023) never reach statistics or lists; before the
 * migration the column does not exist (and nothing was stored as a test), so the query runs without the filter.
 */
export async function realOnly(build) {
  const r = await build(true)
  if (r?.error && /is_test/.test(r.error.message || '')) return build(false)
  return r
}
