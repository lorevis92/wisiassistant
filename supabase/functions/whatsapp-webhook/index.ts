// deno-lint-ignore-file no-explicit-any
import { admin, json } from '../_shared/common.ts'
import { runMessage } from '../_shared/rag.ts'
import { metaSend } from '../_shared/channels.ts'
import { botVoiceToText, maxBytesFor, voiceReply, voiceSettings, VoiceError } from '../_shared/voice.ts'

/**
 * Meta webhook (WhatsApp Cloud API, Messenger, Instagram share the same shape).
 * In Meta App → Webhooks, set callback URL to:
 *   https://<PROJECT_REF>.supabase.co/functions/v1/whatsapp-webhook?client=<SLUG>
 * and verify token = META_VERIFY_TOKEN (secret). Subscribe to `messages` (WhatsApp), `messages` (Messenger/Instagram).
 * Deploy with: supabase functions deploy whatsapp-webhook --no-verify-jwt
 * WhatsApp voice / audio messages: downloaded from the Cloud API, transcribed (_shared/voice.ts) and answered like
 * text when "Messaggi vocali" is on for the client; otherwise, or if too long / not understood, a polite reply.
 */
Deno.serve(async (req) => {
  const url = new URL(req.url)
  const slug = url.searchParams.get('client')

  // Verification handshake
  if (req.method === 'GET') {
    const mode = url.searchParams.get('hub.mode')
    const token = url.searchParams.get('hub.verify_token')
    const challenge = url.searchParams.get('hub.challenge')
    if (mode === 'subscribe' && token === (Deno.env.get('META_VERIFY_TOKEN') || 'wisi-assistant')) return new Response(challenge || '', { status: 200 })
    return new Response('forbidden', { status: 403 })
  }

  if (!slug) return json({ error: 'client mancante' }, 400)
  let body: any
  try { body = await req.json() } catch { return json({ ok: true }) }

  const sb = admin()
  const { data: client } = await sb.from('wa_clients').select('*').eq('slug', slug).maybeSingle()
  if (!client) return json({ ok: true })

  const inbound: { channel: 'whatsapp' | 'messenger' | 'instagram'; from: string; text?: string; audio?: string; label?: string }[] = []

  if (body.object === 'whatsapp_business_account') {
    for (const e of body.entry || []) for (const ch of e.changes || []) {
      const v = ch.value || {}
      const names: Record<string, string> = {}
      for (const c of v.contacts || []) names[c.wa_id] = c.profile?.name
      for (const m of v.messages || []) {
        if (m.type === 'text') inbound.push({ channel: 'whatsapp', from: m.from, text: m.text.body, label: names[m.from] })
        else if (m.type === 'audio' && m.audio?.id) inbound.push({ channel: 'whatsapp', from: m.from, audio: m.audio.id, label: names[m.from] })
      }
    }
  } else if (body.object === 'page' || body.object === 'instagram') {
    const channel = body.object === 'page' ? 'messenger' : 'instagram'
    for (const e of body.entry || []) for (const m of e.messaging || []) {
      if (m.message?.text && !m.message.is_echo) inbound.push({ channel, from: m.sender.id, text: m.message.text })
    }
  }

  for (const im of inbound) {
    if (!(client.channels || []).includes(im.channel)) continue
    const base = { channel: im.channel, external_id: im.from, visitor_label: im.label || `${im.channel}-${im.from}`, ...(im.channel === 'whatsapp' ? phoneCountry(im.from) : {}) }
    if (im.audio) {
      let t: { text: string; seconds: number }
      try {
        if (!voiceSettings(client).enabled) throw new VoiceError('off', 'voice off')
        const { bytes, mime } = await whatsappDownload(client.whatsapp_token, im.audio, maxBytesFor(voiceSettings(client).maxSeconds))
        // WhatsApp sends no duration: estimated from the size (voice notes are ~2 KB/s), the real one comes back from the transcription
        t = await botVoiceToText(sb, client, { external_id: im.from }, bytes, mime, bytes.length / 2000)
      } catch (e) {
        const kind = e instanceof VoiceError ? e.kind : 'failed'
        if (kind !== 'off') console.error('whatsapp voice', (e as Error).message)
        await metaSend(client, im.from, voiceReply(client, kind), 'whatsapp').catch(() => {})
        continue
      }
      try { await runMessage(sb, client, { ...base, content: t.text, voice: { seconds: t.seconds } }, { skipRateLimit: true }) }
      catch (e) { console.error(e) }
      continue
    }
    try { await runMessage(sb, client, { ...base, content: im.text }) }
    catch (e) { console.error(e) }
  }
  return json({ ok: true })
})

/** Country from the international prefix of a WhatsApp number (most common prefixes; unknown → nothing). */
const PREFIX: [string, string][] = [
  ['39', 'IT'], ['41', 'CH'], ['33', 'FR'], ['49', 'DE'], ['43', 'AT'], ['34', 'ES'], ['44', 'GB'], ['351', 'PT'], ['32', 'BE'], ['31', 'NL'],
  ['352', 'LU'], ['377', 'MC'], ['378', 'SM'], ['356', 'MT'], ['30', 'GR'], ['385', 'HR'], ['386', 'SI'], ['40', 'RO'], ['48', 'PL'], ['420', 'CZ'],
  ['36', 'HU'], ['45', 'DK'], ['46', 'SE'], ['47', 'NO'], ['358', 'FI'], ['353', 'IE'], ['355', 'AL'], ['381', 'RS'], ['380', 'UA'], ['90', 'TR'],
  ['212', 'MA'], ['216', 'TN'], ['20', 'EG'], ['55', 'BR'], ['54', 'AR'], ['52', 'MX'], ['61', 'AU'], ['91', 'IN'], ['86', 'CN'], ['81', 'JP'],
  ['971', 'AE'], ['7', 'RU'],
].sort((a, b) => b[0].length - a[0].length) as [string, string][]
function phoneCountry(num: string) {
  const n = String(num || '').replace(/\D/g, '')
  const hit = PREFIX.find(([p]) => n.startsWith(p))
  return hit ? { country: hit[1], country_source: 'phone' } : {}
}

/** Cloud API: media id → temporary URL → bytes (in memory only). */
async function whatsappDownload(token: string, mediaId: string, maxBytes: number) {
  const r = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(mediaId)}`, { headers: { Authorization: `Bearer ${token}` } })
  const j = await r.json().catch(() => ({}))
  if (!r.ok || !j.url) throw new VoiceError('failed', `WhatsApp media: ${j.error?.message || r.status}`)
  if (Number(j.file_size) > maxBytes) throw new VoiceError('too_long', 'Vocale troppo lungo') // not even downloaded
  const f = await fetch(j.url, { headers: { Authorization: `Bearer ${token}` } })
  if (!f.ok) throw new VoiceError('failed', `WhatsApp download: ${f.status}`)
  return { bytes: new Uint8Array(await f.arrayBuffer()), mime: String(j.mime_type || 'audio/ogg') }
}
