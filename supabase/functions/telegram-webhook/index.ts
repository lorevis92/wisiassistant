// deno-lint-ignore-file no-explicit-any
import { admin, json } from '../_shared/common.ts'
import { runMessage } from '../_shared/rag.ts'
import { botVoiceToText, maxBytesFor, voiceReply, voiceSettings, VoiceError } from '../_shared/voice.ts'

/**
 * Telegram webhook. Register once per client (after saving the bot token in Settings):
 *   curl "https://api.telegram.org/bot<TOKEN>/setWebhook?url=https://<PROJECT_REF>.supabase.co/functions/v1/telegram-webhook?client=<SLUG>&secret_token=<TELEGRAM_WEBHOOK_SECRET>"
 * Deploy with: supabase functions deploy telegram-webhook --no-verify-jwt
 * Voice messages (voice notes and audio files): downloaded, transcribed (_shared/voice.ts) and answered like text,
 * when "Messaggi vocali" is on for the client; otherwise, or if too long / not understood, a polite reply.
 */
Deno.serve(async (req) => {
  const url = new URL(req.url)
  const slug = url.searchParams.get('client')
  const secret = Deno.env.get('TELEGRAM_WEBHOOK_SECRET')
  if (secret && req.headers.get('x-telegram-bot-api-secret-token') !== secret) return json({ error: 'forbidden' }, 403)
  if (!slug) return json({ error: 'client mancante' }, 400)

  let update: any
  try { update = await req.json() } catch { return json({ ok: true }) }
  const msg = update.message || update.edited_message
  const audio = msg?.voice || msg?.audio
  if (!msg?.text && !audio) return json({ ok: true })

  const sb = admin()
  const { data: client } = await sb.from('wa_clients').select('*').eq('slug', slug).maybeSingle()
  if (!client || !(client.channels || []).includes('telegram')) return json({ ok: true })

  const chatId = String(msg.chat.id)
  const label = [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(' ') || msg.from?.username || `tg-${chatId}`
  const { telegramSend } = await import('../_shared/channels.ts')

  if (audio) {
    let text: string, seconds: number
    try {
      const vs = voiceSettings(client)
      if (!vs.enabled) throw new VoiceError('off', 'voice off')
      if ((audio.duration || 0) > vs.maxSeconds + 1 || (audio.file_size || 0) > maxBytesFor(vs.maxSeconds)) throw new VoiceError('too_long', 'too long')
      const bytes = await telegramDownload(client.telegram_bot_token, audio.file_id)
      const t = await botVoiceToText(sb, client, { external_id: chatId }, bytes, audio.mime_type || 'audio/ogg', Number(audio.duration) || bytes.length / 2000)
      text = t.text; seconds = t.seconds
    } catch (e) {
      const kind = e instanceof VoiceError ? e.kind : 'failed'
      if (kind !== 'off') console.error('telegram voice', (e as Error).message)
      await telegramSend(client.telegram_bot_token, chatId, voiceReply(client, kind)).catch(() => {})
      return json({ ok: true })
    }
    try {
      await runMessage(sb, client, { content: text, channel: 'telegram', external_id: chatId, visitor_label: label, voice: { seconds } }, { skipRateLimit: true })
    } catch (e) {
      console.error(e)
      await telegramSend(client.telegram_bot_token, chatId, 'Si è verificato un errore, riprova tra poco.').catch(() => {})
    }
    return json({ ok: true })
  }

  const text = msg.text === '/start' ? null : msg.text

  if (!text) {
    await telegramSend(client.telegram_bot_token, chatId, client.widget?.welcome || `Ciao! Sono l'assistente di ${client.name}. Come posso aiutarti?`)
    return json({ ok: true })
  }

  try {
    await runMessage(sb, client, { content: text, channel: 'telegram', external_id: chatId, visitor_label: label })
  } catch (e) {
    console.error(e)
    await telegramSend(client.telegram_bot_token, chatId, 'Si è verificato un errore, riprova tra poco.').catch(() => {})
  }
  return json({ ok: true })
})

/** Bot API getFile + download; the bytes stay in memory only. */
async function telegramDownload(token: string, fileId: string) {
  const r = await fetch(`https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(fileId)}`)
  const j = await r.json().catch(() => ({}))
  if (!r.ok || !j.result?.file_path) throw new VoiceError('failed', `Telegram getFile: ${j.description || r.status}`)
  const f = await fetch(`https://api.telegram.org/file/bot${token}/${j.result.file_path}`)
  if (!f.ok) throw new VoiceError('failed', `Telegram download: ${f.status}`)
  return new Uint8Array(await f.arrayBuffer())
}
