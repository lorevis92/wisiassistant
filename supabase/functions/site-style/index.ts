// deno-lint-ignore-file no-explicit-any
import { admin, json, err, CORS, requireClientAccess } from '../_shared/common.ts'
import { netDetail } from '../_shared/net.ts'
import { extract, reasonOf } from '../_shared/site-style.ts'

/**
 * Lo stile dell'assistente preso dal sito (creazione di un assistente e "Riprendi stile dal sito").
 *   POST { client_id, url } → { ok, url, lang, logos[], icons[], colors{ button, nav, theme }, texts, notes[] }
 *
 * Legge solo la home e al massimo 4 fogli di stile, mai il sito intero: risponde in pochi secondi. Ogni indirizzo passa
 * dalle stesse protezioni delle API personalizzate (_shared/net.ts): solo https pubblici, reti interne e indirizzi privati
 * bloccati anche tramite redirect, limiti di tempo e dimensione. Le immagini tornano come data URL: il browser le
 * analizza (chiaro/scuro, colori), compone il logo e ne salva una copia nel nostro storage (wa-avatars). Il server non
 * salva niente. Se il sito non si legge torna ok:false con quello che c'è: il browser usa i valori predefiniti.
 * I testi li scrive il modello veloce del cliente, solo da quello che la pagina contiene (niente orari, prezzi o
 * contatti inventati). Limite: 20 richieste all'ora per assistente.
 */

const PER_HOUR = 20

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return err('Metodo non consentito', 405)
  let b: any
  try { b = await req.json() } catch { return err('JSON non valido') }
  const denied = await requireClientAccess(req, b?.client_id)
  if (denied) return denied
  const sb = admin()
  try {
    const { data: ok } = await sb.rpc('wa_check_rate_limit', { p_key: `site-style:${b.client_id}`, p_limit: PER_HOUR })
    if (ok === false) return err('Troppe richieste: riprova tra un po’', 429)
  } catch { /* the limit is a safeguard: without it the request still goes on */ }
  const { data: client } = await sb.from('wa_clients').select('id,name,model,domain').eq('id', b.client_id).maybeSingle()
  if (!client) return err('Assistente non trovato', 404)
  const t0 = performance.now()
  try {
    const out = await extract(String(b.url || client.domain || ''), client, { texts: b.texts !== false })
    return json({ ...out, ms: Math.round(performance.now() - t0) })
  } catch (e) {
    console.error('site-style', netDetail(e))
    return json({ ok: false, reason: reasonOf(e), logos: [], icons: [], colors: { button: [], nav: [], theme: [], site: [] }, images: [], texts: null, notes: [], ms: Math.round(performance.now() - t0) })
  }
})
