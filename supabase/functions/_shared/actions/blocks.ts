// deno-lint-ignore-file no-explicit-any
/**
 * Rich messages: blocks shown under an assistant message in the widget and the standalone page (widget/chat-ui.js
 * renders them), stored in wa_messages.blocks. Reusable by every action:
 *  - choices  { items: [{ label, value }] }                    quick replies: a tap sends `value` as the visitor's message
 *  - card     { title, lines[], tone?: 'ok' | 'muted' | 'warn' } an information card (a booking, an order…)
 *  - confirm  { run_id, title, lines[], confirm, cancel, status } the summary to confirm before anything real happens;
 *             status: pending | done | cancelled | failed | expired
 * Channels without buttons (Telegram, WhatsApp…) get the same thing as text (blocksToText): numbered choices, the card
 * as lines, and "rispondi sì / no" for a confirmation, which the server understands (actions/index.ts, pendingReply).
 */
export type Choice = { label: string; value: string }
export type Block =
  | { type: 'choices'; items: Choice[] }
  | { type: 'card'; title: string; lines: string[]; tone?: 'ok' | 'muted' | 'warn' }
  | { type: 'confirm'; run_id: string; title: string; lines: string[]; confirm: string; cancel: string; status: 'pending' | 'done' | 'cancelled' | 'failed' | 'expired' }

const REPLY_YES_NO: Record<string, string> = {
  it: 'Per confermare rispondi «sì», per annullare «no».',
  en: 'Reply “yes” to confirm or “no” to cancel.',
  de: 'Antworte „ja“ zum Bestätigen oder „nein“ zum Abbrechen.',
  fr: 'Réponds « oui » pour confirmer ou « non » pour annuler.',
  es: 'Responde «sí» para confirmar o «no» para cancelar.',
}
const STATUS_WORD: Record<string, Record<string, string>> = {
  it: { done: 'confermato', cancelled: 'annullato', failed: 'non riuscito', expired: 'scaduto', pending: 'in attesa di conferma' },
  en: { done: 'confirmed', cancelled: 'cancelled', failed: 'failed', expired: 'expired', pending: 'waiting for confirmation' },
}

/** Blocks as plain text: for channels without buttons (`forModel` false) or for the model's view of the history. */
export function blocksToText(blocks: Block[] | null | undefined, lang = 'it', forModel = false) {
  if (!Array.isArray(blocks) || !blocks.length) return ''
  const l = REPLY_YES_NO[lang] ? lang : 'it'
  const out: string[] = []
  for (const b of blocks) {
    if (b.type === 'choices' && b.items?.length) out.push(b.items.map((c, i) => `${i + 1}. ${c.label}`).join('\n'))
    else if (b.type === 'card') out.push([`**${b.title}**`, ...(b.lines || [])].join('\n'))
    else if (b.type === 'confirm') {
      const head = [`**${b.title}**`, ...(b.lines || []).map((x) => `- ${x}`)].join('\n')
      if (forModel) out.push(`[Riepilogo mostrato con i pulsanti di conferma — stato: ${(STATUS_WORD.it as any)[b.status] || b.status}]\n${head}`)
      else out.push(b.status === 'pending' ? `${head}\n\n${REPLY_YES_NO[l]}` : head)
    }
  }
  return out.join('\n\n')
}

/** Cleans blocks coming from an action before they are stored or sent (lengths, counts). */
export function cleanBlocks(blocks: any[]): Block[] {
  const s = (v: unknown, n: number) => String(v ?? '').slice(0, n)
  return (blocks || []).slice(0, 4).map((b: any) => {
    if (b?.type === 'choices') return { type: 'choices', items: (b.items || []).slice(0, 10).map((c: any) => ({ label: s(c.label, 60), value: s(c.value, 300) })).filter((c: Choice) => c.label && c.value) }
    if (b?.type === 'card') return { type: 'card', title: s(b.title, 120), lines: (b.lines || []).slice(0, 10).map((x: unknown) => s(x, 200)), ...(b.tone ? { tone: b.tone } : {}) }
    if (b?.type === 'confirm') return { type: 'confirm', run_id: s(b.run_id, 40), title: s(b.title, 120), lines: (b.lines || []).slice(0, 10).map((x: unknown) => s(x, 200)), confirm: s(b.confirm, 40), cancel: s(b.cancel, 40), status: b.status || 'pending' }
    return null
  }).filter(Boolean) as Block[]
}
