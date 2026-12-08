import { supabase } from './supabase'

/** Migration 0025 not run yet: the exclusions table / columns do not exist. */
export const missingMigration = (error) => !!error && /wa_crawl_exclusions|auto_added_at|news_seen_at|schema cache|does not exist|42P01|PGRST20[45]/i.test(`${error.code || ''} ${error.message || ''}`)

/**
 * "Elimina e non reindicizzare più": the page leaves the knowledge base (row and text sections deleted) and its URL
 * goes in the client's exclusions, so no crawl or re-crawl ever requests it again. "Ripristina" removes the exclusion.
 * pages: [{ id, url, title }]
 */
export async function excludeForever(clientId, pages, reason = 'manual') {
  const list = (pages || []).filter((p) => p?.url)
  if (!list.length) return 0
  const rows = list.map((p) => ({ client_id: clientId, url: p.url, title: p.title || null, reason }))
  const { error } = await supabase.from('wa_crawl_exclusions').upsert(rows, { onConflict: 'client_id,url', ignoreDuplicates: true })
  if (error) throw new Error(missingMigration(error) ? 'Per escludere le pagine in modo permanente esegui la migrazione 0025_robust_recrawl.sql' : error.message)
  const ids = list.map((p) => p.id).filter(Boolean)
  if (ids.length) {
    const { error: e2 } = await supabase.from('wa_pages').delete().in('id', ids)
    if (e2) throw new Error(e2.message)
  }
  return list.length
}

/**
 * "Scarta" on pages that failed in a crawl, by URL: they go in the exclusions (reason 'error') like "Elimina e non
 * reindicizzare più", and their row (a failed attempt, or an indexed page whose last attempt failed) is deleted.
 * Returns what "Annulla" needs: the exclusions just added and the URLs that had content (indexed again on undo).
 */
export async function discardPages(clientId, urls) {
  const list = Array.from(new Set((urls || []).filter(Boolean)))
  if (!list.length) return { ids: [], refill: [] }
  const rows = []
  for (let i = 0; i < list.length; i += 50) {
    const { data } = await supabase.from('wa_pages').select('id,url,title,chunk_count').eq('client_id', clientId).eq('kind', 'page').in('url', list.slice(i, i + 50))
    rows.push(...(data || []))
  }
  const byUrl = Object.fromEntries(rows.map((r) => [r.url, r]))
  const ins = list.map((u) => ({ client_id: clientId, url: u, title: byUrl[u]?.title || null, reason: 'error' }))
  // already excluded URLs are left as they are and not returned: "Annulla" only takes back what this call added
  const { data: added, error } = await supabase.from('wa_crawl_exclusions').upsert(ins, { onConflict: 'client_id,url', ignoreDuplicates: true }).select('id,url')
  if (error) throw new Error(missingMigration(error) ? 'Per scartare le pagine esegui la migrazione 0025_robust_recrawl.sql' : error.message)
  const ids = rows.map((r) => r.id)
  for (let i = 0; i < ids.length; i += 200) {
    const { error: e2 } = await supabase.from('wa_pages').delete().in('id', ids.slice(i, i + 200))
    if (e2) throw new Error(e2.message)
  }
  return { ids: (added || []).map((r) => r.id), refill: rows.filter((r) => (r.chunk_count || 0) > 0).map((r) => r.url) }
}

export async function restoreExcluded(ids) {
  const { error } = await supabase.from('wa_crawl_exclusions').delete().in('id', ids)
  if (error) throw new Error(error.message)
}

/** URLs excluded by hand for a client (empty without migration 0025). */
export async function loadExclusions(clientId) {
  const { data, error } = await supabase.from('wa_crawl_exclusions').select('id,url,title,reason,created_at').eq('client_id', clientId).order('created_at', { ascending: false }).limit(5000)
  if (error) return { rows: [], missing: missingMigration(error) }
  return { rows: data || [], missing: false }
}
