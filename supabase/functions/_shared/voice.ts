// deno-lint-ignore-file no-explicit-any
/**
 * Voice messages as input (migration 0019): the audio becomes text, the assistant answers in writing as always.
 * Shared by the widget (chat function, mode 'message' with `audio`) and the Telegram / WhatsApp webhooks.
 *
 *  - settings per client in wa_clients.widget: voice_input (default off), voice_max_seconds (default 60, 10–120)
 *  - transcription: OpenAI (OPENAI_API_KEY, already used for the embeddings), any language, detected automatically.
 *    Model: TRANSCRIBE_MODEL secret, default whisper-1 (returns the real duration and the language)
 *  - the audio is never stored: it lives in memory for the transcription request, then only the text remains
 *  - limits: the usual messages per visitor per hour, plus seconds of audio per visitor per minute
 *    (2 × the maximum duration), checked BEFORE transcribing, so abuse costs nothing
 */

export const VOICE_DEFAULT_MAX = 60

export function voiceSettings(client: any) {
  const w = client?.widget || {}
  const max = Math.max(10, Math.min(120, Math.round(Number(w.voice_max_seconds) || VOICE_DEFAULT_MAX)))
  return { enabled: w.voice_input === true, maxSeconds: max, perMinute: max * 2 }
}

/** Upper bound on the bytes of a voice message of `seconds` (128 kbit/s, generous: the widget records at 32 kbit/s). */
export const maxBytesFor = (seconds: number) => seconds * 16_000 + 100_000

export class VoiceError extends Error {
  kind: 'too_long' | 'empty' | 'failed' | 'busy' | 'off'
  status: number
  constructor(kind: VoiceError['kind'], message: string, status = 422) {
    super(message)
    this.kind = kind
    this.status = status
  }
}

const EXT: Record<string, string> = { webm: 'webm', ogg: 'ogg', opus: 'ogg', mp4: 'mp4', m4a: 'm4a', aac: 'm4a', mpeg: 'mp3', mp3: 'mp3', wav: 'wav', 'x-wav': 'wav', amr: 'amr' }
function fileName(mime: string) {
  const sub = String(mime || '').toLowerCase().split(';')[0].split('/')[1] || 'webm'
  return `voice.${EXT[sub] || 'webm'}`
}

/**
 * Speech → text. Returns the text, the duration (from the service when it gives it, else `hintSeconds`) and the
 * detected language. Throws VoiceError('empty') when nothing was understood.
 */
export async function transcribe(bytes: Uint8Array, mime: string, hintSeconds?: number) {
  const key = Deno.env.get('OPENAI_API_KEY')
  if (!key) throw new VoiceError('failed', 'OPENAI_API_KEY mancante (serve per trascrivere i messaggi vocali)', 500)
  const model = Deno.env.get('TRANSCRIBE_MODEL') || 'whisper-1'
  const verbose = model === 'whisper-1'
  const form = new FormData()
  form.append('file', new Blob([bytes], { type: String(mime || 'audio/webm').split(';')[0] }), fileName(mime))
  form.append('model', model)
  form.append('response_format', verbose ? 'verbose_json' : 'json')
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 45_000)
  let r: Response
  try {
    r = await fetch('https://api.openai.com/v1/audio/transcriptions', { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: form, signal: ctrl.signal })
  } catch (e) {
    throw new VoiceError('failed', (e as Error).name === 'AbortError' ? 'Trascrizione troppo lenta' : `Trascrizione non riuscita: ${(e as Error).message}`, 502)
  } finally {
    clearTimeout(timer)
  }
  const j = await r.json().catch(() => ({}))
  if (!r.ok) {
    console.error('transcription error', r.status, j?.error?.message)
    throw new VoiceError('failed', `Trascrizione non riuscita (${j?.error?.message || r.status})`, 502)
  }
  const text = String(j.text || '').trim()
  const seconds = Number(j.duration ?? j.usage?.seconds ?? hintSeconds ?? 0) || 0
  if (!text || text.replace(/[\s.,!?…-]/g, '').length < 2) throw new VoiceError('empty', 'Nel messaggio vocale non si sente nessuna parola')
  return { text: text.slice(0, 4000), seconds: Math.round(seconds * 100) / 100, language: j.language || null, model }
}

/**
 * Limits checked before transcribing: messages per hour (same counter as written messages; the caller then tells
 * runMessage not to count the message again) and seconds of audio per minute. `key` = the visitor's rate-limit key.
 */
export async function voiceGate(sb: any, client: any, key: string, seconds: number) {
  const { perMinute } = voiceSettings(client)
  const { data: allowed } = await sb.rpc('wa_check_rate_limit', { p_key: key, p_limit: client.rate_limit_per_hour || 60 })
  if (allowed === false) throw new VoiceError('busy', 'Troppi messaggi, riprova tra poco', 429)
  const { data: ok, error } = await sb.rpc('wa_check_audio_budget', { p_key: `audio:${key}`, p_seconds: Math.max(1, Math.ceil(seconds)), p_limit: perMinute })
  if (error) console.warn('wa_check_audio_budget unavailable (apply migration 0019):', error.message)
  else if (ok === false) throw new VoiceError('busy', 'Hai inviato troppi messaggi vocali in poco tempo: aspetta un minuto o scrivi la domanda', 429)
}

/** The visitor's rate-limit key, as in runMessage. */
export const rateKey = (client: any, b: any) => `${client.id}:${b.external_id || b.visitor_id || b.conversation_id || 'anon'}`

/** Polite replies for the bots (Telegram / WhatsApp), in the client's language when it is fixed. */
const REPLIES: Record<string, Record<VoiceError['kind'], string>> = {
  it: {
    too_long: 'Il messaggio vocale è troppo lungo (massimo {max} secondi). Puoi dividerlo in messaggi più brevi o scrivere la domanda?',
    empty: 'Non sono riuscito a capire il messaggio vocale. Puoi riprovare o scrivere la domanda?',
    failed: 'Non sono riuscito a trascrivere il messaggio vocale. Puoi riprovare tra poco o scrivere la domanda?',
    busy: 'Hai inviato molti messaggi in poco tempo: aspetta un minuto e riprova, oppure scrivi la domanda.',
    off: 'Qui posso leggere solo messaggi scritti: puoi scrivere la tua domanda?',
  },
  en: {
    too_long: 'The voice message is too long (maximum {max} seconds). Could you split it or type your question?',
    empty: 'I could not understand the voice message. Could you try again or type your question?',
    failed: 'I could not transcribe the voice message. Please try again shortly or type your question.',
    busy: 'You sent many messages in a short time: please wait a minute and try again, or type your question.',
    off: 'I can only read written messages here: could you type your question?',
  },
  de: {
    too_long: 'Die Sprachnachricht ist zu lang (maximal {max} Sekunden). Kannst du sie aufteilen oder deine Frage schreiben?',
    empty: 'Ich konnte die Sprachnachricht nicht verstehen. Kannst du es noch einmal versuchen oder deine Frage schreiben?',
    failed: 'Ich konnte die Sprachnachricht nicht umwandeln. Bitte versuche es gleich noch einmal oder schreibe deine Frage.',
    busy: 'Du hast in kurzer Zeit viele Nachrichten gesendet: warte bitte eine Minute oder schreibe deine Frage.',
    off: 'Hier kann ich nur geschriebene Nachrichten lesen: kannst du deine Frage schreiben?',
  },
  fr: {
    too_long: 'Le message vocal est trop long (maximum {max} secondes). Pouvez-vous le diviser ou écrire votre question ?',
    empty: 'Je n’ai pas compris le message vocal. Pouvez-vous réessayer ou écrire votre question ?',
    failed: 'Je n’ai pas pu transcrire le message vocal. Réessayez dans un instant ou écrivez votre question.',
    busy: 'Vous avez envoyé beaucoup de messages en peu de temps : attendez une minute ou écrivez votre question.',
    off: 'Ici je ne peux lire que les messages écrits : pouvez-vous écrire votre question ?',
  },
}
export function voiceReply(client: any, kind: VoiceError['kind']) {
  const lang = REPLIES[client?.language] ? client.language : 'it'
  return REPLIES[lang][kind].replace('{max}', String(voiceSettings(client).maxSeconds))
}

/**
 * Bots: a voice message already downloaded → transcribed text, or a VoiceError (the webhook answers with voiceReply).
 * `seconds` = duration declared by the channel (Telegram), or an estimate from the size (WhatsApp sends none).
 */
export async function botVoiceToText(sb: any, client: any, b: { external_id: string }, bytes: Uint8Array, mime: string, seconds: number) {
  const { maxSeconds } = voiceSettings(client)
  if (seconds > maxSeconds + 1 || bytes.length > maxBytesFor(maxSeconds)) throw new VoiceError('too_long', 'Vocale troppo lungo')
  await voiceGate(sb, client, rateKey(client, b), seconds)
  const t = await transcribe(bytes, mime, seconds)
  if (t.seconds > maxSeconds + 2) throw new VoiceError('too_long', 'Vocale troppo lungo')
  return t
}
