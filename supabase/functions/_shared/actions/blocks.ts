// deno-lint-ignore-file no-explicit-any
/**
 * Rich messages: blocks shown under an assistant message in the widget and the standalone page (widget/chat-ui.js
 * renders them), stored in wa_messages.blocks. Reusable by every action:
 *  - choices  { items: [{ label, value }] }                    quick replies: a tap sends `value` as the visitor's message
 *  - card     { title, lines[], tone?: 'ok' | 'muted' | 'warn' } an information card (a booking, an order…)
 *  - products { shop, items: [{ id, title, url, image, alt, price, was, stock, available, options, button }] } product cards
 *             of a connected shop (commerce/action.ts): strings already in the visitor's language, read from the shop
 *  - cart     { title, count, items: [{ id, title, variant, qty, price, total, image, available }], total, note, button,
 *             checkout_url? } the visitor's cart (commerce/cart.ts); with checkout_url, the link to the shop's checkout
 *  - confirm  { run_id, title, lines[], confirm, cancel, status, after? } the summary to confirm before anything real
 *             happens; status: pending | done | cancelled | failed | expired. Once done it becomes the receipt:
 *             after = { label ("Confermato"), code, code_label ("Codice AB12"), actions: follow-up choices (Sposta, Cancella) }
 * Channels without buttons (Telegram, WhatsApp…) get the same thing as text (blocksToText): numbered choices, the card
 * as lines, and "rispondi sì / no" for a confirmation, which the server understands (actions/index.ts, pendingReply).
 */
export type Choice = { label: string; value: string }
export type After = { label?: string; code?: string; code_label?: string; actions?: Choice[] }
export type ProductItem = {
  id: string; title: string; url: string; image: string | null; alt: string
  price: string; was: string; stock: string; available: boolean
  options: { name: string; values: { v: string; ok: boolean }[] }[]
  button: string
}
export type ProductsBlock = { type: 'products'; shop: string; items: ProductItem[]; cart?: boolean }
export type CartLine = { id: string; title: string; variant: string; qty: number; price: string; total: string; image: string | null; available: boolean }
export type OrderFormBlock = { type: 'order_form' }
export type OrderRefBlock = { type: 'order_ref'; check_id: string }
export type CartBlock = { type: 'cart'; title: string; count: number; items: CartLine[]; total: string; note: string; button: string; empty: string; out: string; checkout_url?: string }
export type Block =
  | { type: 'choices'; items: Choice[] }
  | ProductsBlock
  | CartBlock
  | OrderFormBlock
  | OrderRefBlock
  | { type: 'card'; title: string; lines: string[]; tone?: 'ok' | 'muted' | 'warn' }
  | { type: 'confirm'; run_id: string; title: string; lines: string[]; confirm: string; cancel: string; status: 'pending' | 'done' | 'cancelled' | 'failed' | 'expired'; after?: After }

/** Channels that draw blocks as buttons and cards (widget on a site, chat page, Prova). Everything else gets text. */
export const BUTTON_CHANNELS = ['web', 'standalone']
export const hasButtons = (channel?: string | null) => BUTTON_CHANNELS.includes(String(channel || 'web'))

/**
 * Sentences that tell the visitor to press, tap or click something. Removed from an answer when no button is on screen
 * for it (a text channel, or no summary attached): the assistant must never point at controls the visitor cannot see.
 */
const BUTTON_TALK = /\b(prem(?:i|a|ete|ere|endo)|clicc\w*|pulsant[ei]|bottone|tasto|press(?:ing)?|click\w*|tap(?:ping)?|button\w*|klick\w*|drück\w*|schaltfläche|appuie\w*|clique\w*|bouton\w*|pulsa\w*|botón|botones)\b/i
export function stripButtonTalk(text: string): string {
  // sentences and the separators after them (spaces or line breaks), so lists and paragraphs keep their shape
  const parts = String(text || '').split(/(\n+|(?<=[.!?…])[ \t]+)/)
  let out = ''
  for (let i = 0; i < parts.length; i += 2) {
    const sentence = parts[i] || '', sep = parts[i + 1] || ''
    if (BUTTON_TALK.test(sentence)) { if (sep.includes('\n') && out && !out.endsWith('\n')) out += sep; continue }
    out += sentence + sep
  }
  return out.replace(/[ \t]+\n/g, '\n').replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
}
export const isButtonTalk = (sentence: string) => BUTTON_TALK.test(sentence)

/**
 * The same rule while an answer streams: text is passed on a sentence at a time, and a finished sentence about buttons
 * is held back when `allow()` says nothing on screen can be pressed. `end()` sends what is left.
 */
export function buttonTalkFilter(send: (text: string) => void, allow: () => boolean) {
  let pend = ''
  const flush = (all: boolean) => {
    const parts = pend.split(/(\n+|(?<=[.!?…])[ \t]+)/)
    const keep = all ? parts.length : parts.length - 1 // the last piece may still be growing
    let out = ''
    for (let i = 0; i < keep; i++) {
      if (i % 2 === 0 && !allow() && BUTTON_TALK.test(parts[i])) {
        const sep = parts[i + 1] || ''
        if (sep.includes('\n')) out += sep // a paragraph break stays
        i++; continue
      }
      out += parts[i]
    }
    pend = all ? '' : parts.slice(keep).join('')
    if (out) send(out)
  }
  return { push: (t: string) => { pend += t; flush(false) }, end: () => flush(true) }
}
export const mentionsButtons = (text: string) => String(text || '').split(/(?<=[.!?…])\s+|\n+/).some((x) => BUTTON_TALK.test(x))

const REPLY_YES_NO: Record<string, string> = {
  it: 'Per confermare rispondi «sì», per annullare «no».',
  en: 'Reply “yes” to confirm or “no” to cancel.',
  de: 'Antworte „ja“ zum Bestätigen oder „nein“ zum Abbrechen.',
  fr: 'Réponds « oui » pour confirmer ou « non » pour annuler.',
  es: 'Responde «sí» para confirmar o «no» para cancelar.',
}
const WAS: Record<string, string> = { it: 'invece di', en: 'was', de: 'statt', fr: 'au lieu de', es: 'antes' }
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
    else if (b.type === 'products' && b.items?.length) {
      if (forModel) out.push(`[Schede prodotto mostrate all'utente, con i dati letti dal negozio in quel momento: ${b.items.map((p) => `${p.title} (${p.price}${p.was ? `, prima ${p.was}` : ''}, ${p.stock})`).join('; ')}]`)
      else out.push(b.items.map((p) => [`**${p.title}**`, [p.was ? `${p.price} (${WAS[l] || WAS.it} ${p.was})` : p.price, p.stock].filter(Boolean).join(' · '), ...p.options.map((o) => `${o.name}: ${o.values.filter((x) => x.ok).map((x) => x.v).join(', ')}`), p.url].filter(Boolean).join('\n')).join('\n\n'))
    }
    else if (b.type === 'order_form') { if (forModel) out.push('[Riquadro sicuro per verificare l\'ordine mostrato al cliente: email, numero e codice non sono visibili all\'assistente]') }
    else if (b.type === 'order_ref') { if (forModel) out.push('[Scheda dell\'ordine mostrata al cliente verificato: i dettagli non sono visibili all\'assistente; per lo stato usa lo strumento dell\'ordine]') }
    else if (b.type === 'cart') {
      const rows = (b.items || []).map((l) => `${l.qty} × ${l.title}${l.variant ? ` (${l.variant})` : ''}${l.available ? ` · ${l.total}` : ` · ${b.out}`}`)
      if (forModel) out.push(`[Carrello mostrato all'utente: ${rows.join('; ') || 'vuoto'}${b.total ? `; totale ${b.total}` : ''}${b.checkout_url ? '; con il link alla cassa' : ''}]`)
      else out.push(!rows.length ? b.empty : [`**${b.title}**`, ...rows, b.total ? `**${b.total}**` : '', b.note, b.checkout_url ? `${b.button}: ${b.checkout_url}` : ''].filter(Boolean).join('\n'))
    }
    else if (b.type === 'confirm') {
      const head = [`**${b.title}**`, ...(b.lines || []).map((x) => `- ${x}`)].join('\n')
      const outcome = b.status !== 'pending' && b.after ? [b.after.label, b.after.code_label].filter(Boolean).join(' · ') : ''
      if (forModel) out.push(`[Riepilogo mostrato all'utente — stato: ${(STATUS_WORD.it as any)[b.status] || b.status}${b.after?.code ? `, codice ${b.after.code}` : ''}]\n${head}`)
      else out.push(b.status === 'pending' ? `${head}\n\n${REPLY_YES_NO[l]}` : outcome ? `${head}\n${outcome}` : head)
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
    if (b?.type === 'products') {
      const https = (u: unknown) => (/^https:\/\/[^\s<>"']+$/.test(String(u || '')) ? String(u).slice(0, 600) : null)
      const items = (b.items || []).slice(0, 4).map((p: any) => ({
        id: s(p.id, 80), title: s(p.title, 120), url: https(p.url), image: https(p.image), alt: s(p.alt || p.title, 160),
        price: s(p.price, 40), was: s(p.was, 40), stock: s(p.stock, 60), available: p.available !== false, button: s(p.button, 40),
        options: (p.options || []).slice(0, 2).map((o: any) => ({ name: s(o.name, 40), values: (o.values || []).slice(0, 10).map((x: any) => ({ v: s(x.v, 40), ok: x.ok !== false })) })),
      })).filter((p: any) => p.title && p.url)
      return items.length ? { type: 'products', shop: s(b.shop, 80), items, ...(b.cart ? { cart: true } : {}) } : null
    }
    if (b?.type === 'order_form') return { type: 'order_form' }
    if (b?.type === 'order_ref') return /^[0-9a-f-]{36}$/i.test(String(b.check_id || '')) ? { type: 'order_ref', check_id: String(b.check_id) } : null
    if (b?.type === 'cart') {
      const https = (u: unknown) => (/^https:\/\/[^\s<>"']+$/.test(String(u || '')) ? String(u).slice(0, 2000) : null)
      const items = (b.items || []).slice(0, 20).map((l: any) => ({
        id: s(l.id, 80), title: s(l.title, 120), variant: s(l.variant, 80), qty: Math.min(Math.max(Number(l.qty) || 1, 1), 99), price: s(l.price, 40), total: s(l.total, 40),
        image: https(l.image), available: l.available !== false,
      })).filter((l: any) => l.id && l.title)
      const url = https(b.checkout_url)
      return { type: 'cart', title: s(b.title, 60), count: Number(b.count) || 0, items, total: s(b.total, 40), note: s(b.note, 120), button: s(b.button, 40), empty: s(b.empty, 60), out: s(b.out, 30), ...(url ? { checkout_url: url } : {}) }
    }
    if (b?.type === 'confirm') return { type: 'confirm', run_id: s(b.run_id, 40), title: s(b.title, 120), lines: (b.lines || []).slice(0, 10).map((x: unknown) => s(x, 200)), confirm: s(b.confirm, 40), cancel: s(b.cancel, 40), status: b.status || 'pending', ...(b.after ? { after: cleanAfter(b.after) } : {}) }
    return null
  }).filter(Boolean) as Block[]
}

/** The receipt part of a confirm block, trimmed like the rest. */
export function cleanAfter(a: any): After {
  const s = (v: unknown, n: number) => String(v ?? '').slice(0, n)
  return {
    ...(a?.label ? { label: s(a.label, 40) } : {}),
    ...(a?.code ? { code: s(a.code, 20) } : {}),
    ...(a?.code_label ? { code_label: s(a.code_label, 60) } : {}),
    ...(Array.isArray(a?.actions) && a.actions.length ? { actions: a.actions.slice(0, 3).map((c: any) => ({ label: s(c.label, 30), value: s(c.value, 200) })).filter((c: Choice) => c.label && c.value) } : {}),
  }
}
