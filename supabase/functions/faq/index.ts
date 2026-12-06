// deno-lint-ignore-file no-explicit-any
import { admin, json, err, CORS, requireClientAccess } from '../_shared/common.ts'
import { cachedFaq } from '../_shared/faq-cache.ts'

/**
 * Frequent questions for the client's home (members with access to the client). POST { client_id, from, to }
 * Same grouping as the report (faq.ts): by meaning, titles from a small fixed model, in the categories of the client's
 * latest report Themes when there is one. Recalculated only when the period has new questions (faq-cache.ts).
 */
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  let b: any
  try { b = await req.json() } catch { return err('JSON non valido') }
  const denied = await requireClientAccess(req, b.client_id)
  if (denied) return denied
  const day = /^\d{4}-\d{2}-\d{2}$/
  if (!day.test(b.from || '') || !day.test(b.to || '') || b.from > b.to) return err('Periodo non valido')
  try {
    const { excluded_ids: _x, ...r } = await cachedFaq(admin(), b.client_id, b.from, b.to, 'home') as any
    return json(r)
  } catch (e) {
    console.error('faq', e)
    return err((e as Error).message, (e as any).status || 500)
  }
})
