// deno-lint-ignore-file no-explicit-any
import { embed, sendEmail, Timer } from './common.ts'
import { emailHtml, emailText, escHtml, p } from './email.ts'
import { deliverToChannel } from './channels.ts'
import { handoffEnabled } from './policy.ts'
import { answerQuestion } from './answer.ts'
import { getFeatures, withFeatures } from './features.ts'
import { hidePrivate } from './actions/commerce/orders.ts'
import { langOf, pendingConfirmBlock, pendingReply, prepareActions, t } from './actions/index.ts'
import { emit as emitEvent } from './actions/events.ts'
import { blocksToText, buttonTalkFilter, hasButtons, mentionsButtons, stripButtonTalk } from './actions/blocks.ts'
import { appUrl } from './brand.ts'
import type { Lang } from './langs.ts'
import { assistantLang, mailDateTime, tm } from './mail-texts.ts'
import { byLanguage } from './recipient-lang.ts'

export type RunOpts = {
  /** request timer started when the request arrived (chat function), for the per-answer timings */
  timer?: Timer
  /** streaming: 'meta' (conversation id, as soon as known), 'delta' (answer text), 'done' (final message) */
  onEvent?: (event: string, data: unknown) => void
  /** the message limit was already checked (voice messages are checked before transcribing, see voice.ts) */
  skipRateLimit?: boolean
  /**
   * Test chat (Prova tab, migration 0023): the conversation is stored with is_test = true and never mixes with real
   * data; no visitor rate limit, no lead, no escalation or notification, nothing delivered to Telegram / WhatsApp.
   * `model` replaces the client's model for this answer only (comparison), nothing in the settings changes.
   */
  test?: { model?: string | null }
}

/**
 * Core pipeline: used by the widget/standalone (streamed) and by channel webhooks.
 * Everything that does not depend on something else runs in parallel: the question's embedding starts at once,
 * alongside rate limit and conversation lookup; the user message is stored while the history is read.
 * The reply is announced ('done', with a pre-generated id) before it is written, so the visitor never waits on it.
 */
export async function runMessage(sb: any, rawClient: any, b: any, opts: RunOpts = {}) {
  const T = opts.timer || new Timer()
  const emit = opts.onEvent || (() => {})
  const content = String(b.content || '').trim().slice(0, 4000)
  if (!content) throw new Error('Messaggio vuoto')

  // embedding of the question right away: it does not depend on the database
  // emails and codes are never needed to find the answer: they stay out of the embedding (Stato degli ordini)
  const embedding = T.time('embedding', embed([hidePrivate(content)]).then((v) => v[0]))
  embedding.catch(() => {}) // awaited later; avoids an unhandled rejection if the operator path returns first

  const setupStart = performance.now()
  // rate limit (per visitor/external id) + conversation lookup, in parallel
  const rlKey = `${rawClient.id}:${b.external_id || b.visitor_id || b.conversation_id || 'anon'}`
  const isTest = !!opts.test
  const findConv = async () => {
    if (b.conversation_id) {
      const { data } = await sb.from('wa_conversations').select('*').eq('id', b.conversation_id).eq('client_id', rawClient.id).maybeSingle()
      // a test chat never continues a real conversation, and a visitor never continues a test one
      if (data && !!data.is_test === isTest) return data
    }
    if (isTest) return null
    if (b.external_id) {
      const { data } = await sb.from('wa_conversations').select('*').eq('client_id', rawClient.id).eq('channel', b.channel).eq('external_id', b.external_id).neq('status', 'resolved').order('created_at', { ascending: false }).limit(1).maybeSingle()
      if (data) return data
    }
    return null
  }
  const [{ data: allowed }, found, features] = await Promise.all([
    opts.skipRateLimit || isTest ? Promise.resolve({ data: true }) : sb.rpc('wa_check_rate_limit', { p_key: rlKey, p_limit: rawClient.rate_limit_per_hour || 60 }),
    findConv(),
    getFeatures(sb),
  ])
  // platform flags (wa_settings): with Inbox / Lead off the bot never hands off, escalates or stores contact data
  const client = withFeatures(isTest && opts.test?.model ? { ...rawClient, model: opts.test.model } : rawClient, features)
  const lead = !isTest && features.leads && b.lead && (b.lead.email || b.lead.phone || b.lead.name) ? b.lead : null
  if (allowed === false) throw Object.assign(new Error('Troppi messaggi, riprova tra poco'), { status: 429 })

  let conv: any = found
  const isNew = !conv
  if (!conv) {
    const row: any = {
      client_id: client.id, channel: b.channel || 'web', external_id: b.external_id || null, visitor_id: b.visitor_id || null,
      visitor_label: b.visitor_label || null, page_url: b.page_url || null,
      lead_name: lead?.name || null, lead_email: lead?.email || null, lead_phone: lead?.phone || null,
    }
    // visitor's country when known (request headers, WhatsApp prefix): report statistics only (migration 0021)
    const geo = b.country && /^[A-Z]{2}$/.test(b.country) ? { country: b.country, country_source: b.country_source || null } : {}
    if (isTest) {
      // a test conversation must be marked: without the column (migration 0023) it would count as real
      const t = await sb.from('wa_conversations').insert({ ...row, external_id: null, visitor_id: null, visitor_label: 'Prova', is_test: true }).select().single()
      if (t.error) throw Object.assign(new Error(/is_test/.test(t.error.message) ? 'Esegui la migrazione 0023 per usare la chat di prova' : t.error.message), { status: 500 })
      conv = t.data
    }
    let ins = isTest ? { data: conv, error: null } : await sb.from('wa_conversations').insert({ ...row, ...geo }).select().single()
    if (ins.error && geo.country) ins = await sb.from('wa_conversations').insert(row).select().single() // 0021 not run yet
    conv = ins.data
    if (lead?.email || lead?.phone) await sb.from('wa_leads').insert({ client_id: client.id, conversation_id: conv.id, name: lead.name, email: lead.email, phone: lead.phone, channel: b.channel || 'web' })
    // webhooks (events.ts): sent in the background, the answer never waits for them; Prova records them as simulated
    emitEvent(sb, client, 'conversation.started', { conversation_id: conv.id, channel: conv.channel, page_url: conv.page_url || null, first_message: String(content).slice(0, 1000) }, { isTest })
    if (lead?.email || lead?.phone) emitEvent(sb, client, 'contact.created', { name: lead.name || null, email: lead.email || null, phone: lead.phone || null, request: null, source: 'form', conversation_id: conv.id, channel: conv.channel })
  } else if (lead?.email && !conv.lead_email) {
    await sb.from('wa_conversations').update({ lead_name: lead.name, lead_email: lead.email, lead_phone: lead.phone || null }).eq('id', conv.id)
    await sb.from('wa_leads').insert({ client_id: client.id, conversation_id: conv.id, name: lead.name, email: lead.email, phone: lead.phone, channel: conv.channel })
    emitEvent(sb, client, 'contact.created', { name: lead.name || null, email: lead.email || null, phone: lead.phone || null, request: null, source: 'form', conversation_id: conv.id, channel: conv.channel })
  }
  emit('meta', { conversation_id: conv.id })

  // store the user message and read the history (last 10 turns) at the same time; a new conversation has none.
  // A voice message (b.voice, already transcribed) keeps only its text, marked as voice with its duration (0019).
  const insertUser = async () => {
    const row: any = { conversation_id: conv.id, role: 'user', content }
    if (b.voice) Object.assign(row, { input_type: 'voice', audio_seconds: Number(b.voice.seconds) || null })
    const r = await sb.from('wa_messages').insert(row).select('id').single()
    if (r.error && b.voice && /input_type|audio_seconds/.test(r.error.message)) { // migration 0019 not run yet
      return await sb.from('wa_messages').insert({ conversation_id: conv.id, role: 'user', content }).select('id').single()
    }
    return r
  }
  const readHistory = async () => {
    const q = (cols: string) => sb.from('wa_messages').select(cols).eq('conversation_id', conv.id).order('created_at', { ascending: false }).limit(11)
    const r = await q('id,role,content,blocks')
    return r.error ? await q('id,role,content') : r // migration 0036 not run yet
  }
  const [{ data: userMsg }, { data: hist }] = await Promise.all([
    insertUser(),
    isNew ? Promise.resolve({ data: [] }) : readHistory(),
  ])
  T.add('setup', setupStart, performance.now())

  // operator has taken over → do not answer with the bot (only while the Inbox exists: with it hidden nobody would reply)
  if (conv.status === 'human' && features.inbox) {
    const r = { conversation_id: conv.id, role: 'assistant', content: 'Un operatore sta seguendo la conversazione e ti risponderà qui a breve.', message_id: null, handoff: true }
    emit('done', r)
    return r
  }

  // the model sees rich blocks (choices, summaries to confirm) as text, with their status
  const history = (hist || []).filter((m: any) => m.id !== userMsg?.id).slice(0, 10).reverse()
    .map((m: any) => ({ role: m.role === 'user' ? 'user' : 'assistant', content: m.blocks ? `${m.content}\n\n${blocksToText(m.blocks, 'it', true)}` : m.content }))

  const botId = crypto.randomUUID()
  const channelText = (text: string, blocks: any[]) => (blocks?.length ? `${text}\n\n${blocksToText(blocks, langOf(null, client))}`.trim() : text)

  // Actions (migration 0036): a plain "sì" / "no" while a request waits for confirmation is decided without the model
  if (!isNew) {
    const decided = await pendingReply(sb, client, conv, content).catch((e) => { console.error('pending reply', e); return null })
    if (decided) {
      // Prova on a text channel (Telegram, WhatsApp): the visitor's view exactly, the blocks written as text
      if (isTest && !hasButtons(conv.channel)) { decided.text = channelText(decided.text, decided.blocks || []); decided.blocks = [] }
      const reply = { conversation_id: conv.id, role: 'assistant', content: decided.text, message_id: botId, blocks: decided.blocks || [], action: { run_id: decided.run_id, status: decided.status, ...(decided.after ? { after: decided.after } : {}) } }
      emit('delta', { text: decided.text })
      emit('done', reply)
      await saveBot(sb, { id: botId, conversation_id: conv.id, role: 'assistant', content: decided.text, blocks: decided.blocks?.length ? decided.blocks : null })
      if (!isTest && !['web', 'standalone'].includes(conv.channel)) await deliverToChannel(client, conv, channelText(decided.text, decided.blocks || []))
      return reply
    }
  }
  const actions = await prepareActions(sb, client, conv, { channel: conv.channel || b.channel || 'web', isTest, messageId: botId, cartKey: typeof b.cart_key === 'string' ? b.cart_key : null })
    .catch((e) => { console.error('actions unavailable', e); return null })

  // retrieval + answer (shared with the test questions): see answer.ts
  // The assistant never points at controls the visitor cannot see. Buttons exist only on the widget, the chat page and
  // Prova (hasButtons), and only when this answer carries something to press: a summary waiting for confirmation (made
  // now, or still waiting from earlier and shown again) or times to choose. Elsewhere a sentence such as "premi Conferma"
  // is dropped, sentence by sentence while the answer streams, and from the stored text.
  const buttons = hasButtons(conv.channel || b.channel)
  const pressable = () => buttons && !!actions && (actions.pending || actions.ctx.blocks.some((x: any) => (x.type === 'confirm' && x.status === 'pending') || x.type === 'choices' || x.type === 'cart' || x.type === 'order_form'))
  const filter = buttonTalkFilter((t) => emit('delta', { text: t }), pressable)
  // Stato degli ordini on: emails, order numbers and codes the visitor wrote in the chat are hidden from the model
  // (they belong in the secure box, commerce/orders.ts); the stored message stays as the visitor wrote it
  const privateOn = !!actions?.tools?.some((t: any) => /_order$/.test(t.name))
  const modelQ = privateOn ? hidePrivate(content) : content
  const modelHist = privateOn ? history.map((h: any) => (h.role === 'user' ? { ...h, content: hidePrivate(h.content) } : h)) : history
  const { answer: rawAnswer, result, confident: kbConfident, retrieval, sources, interrupted, toolsUsed, blocks } = await answerQuestion(sb, client, modelQ, modelHist, {
    timer: T, embedding, actions,
    onDelta: actions ? filter.push : (t) => emit('delta', { text: t }),
  })
  if (actions) filter.end()
  let answer = rawAnswer
  if (actions && !blocks.some((x: any) => x.type === 'confirm')) {
    const talksAboutIt = mentionsButtons(answer) || /(conferm|riepilog|confirm|summary|bestätig|zusammenfass|récap|résum)/i.test(answer)
    const waiting = talksAboutIt ? await pendingConfirmBlock(sb, conv.id).catch(() => null) : null
    if (waiting) blocks.push(waiting)
  }
  const canPress = buttons && blocks.some((x: any) => (x.type === 'confirm' && x.status === 'pending') || x.type === 'choices')
  if (actions && !canPress) answer = stripButtonTalk(answer) || (blocks.length ? '' : t(langOf(null, client), 'go_on'))
  // Prova on a text channel: what a Telegram or WhatsApp user would read, the summary and "rispondi sì" included
  if (isTest && !buttons && blocks.length) { answer = channelText(answer, blocks); blocks.length = 0 }
  // an answer that used an action did not need the site's content: never counted as "no answer"
  const confident = kbConfident || toolsUsed
  const wantsHuman = /\b(operatore|persona|umano|human|parlare con qualcuno|agent|mitarbeiter|conseiller|someone real)\b/i.test(content)
  const handoff = handoffEnabled(client)
  // internal escalation (Inbox + email) only when "Passaggio a operatore" is enabled for the client
  const shouldEscalate = !isTest && handoff && (wantsHuman || (!confident && conv.message_count >= 2)) && conv.status !== 'escalated'

  const reply = { conversation_id: conv.id, role: 'assistant', content: answer, message_id: botId, no_answer: !confident, escalated: shouldEscalate, interrupted: !!interrupted, ...(blocks.length ? { blocks } : {}) }
  emit('done', reply)

  // ---- writes after the visitor has the answer
  const row: any = { id: botId, conversation_id: conv.id, role: 'assistant', content: answer, sources, retrieval, model: client.model, tokens_in: result.tokens_in, tokens_out: result.tokens_out }
  if (blocks.length) row.blocks = blocks
  const saves: Promise<unknown>[] = [saveBot(sb, row)]
  // no-answer tracking + escalation
  if (!confident && userMsg?.id) saves.push(sb.from('wa_messages').update({ no_answer: true }).eq('id', userMsg.id))
  if (!confident) emitEvent(sb, client, 'question.unanswered', { conversation_id: conv.id, channel: conv.channel, question: String(content).slice(0, 1000) }, { isTest })
  if ((wantsHuman || shouldEscalate) && conv.status !== 'escalated') emitEvent(sb, client, 'handoff.requested', { conversation_id: conv.id, channel: conv.channel, reason: wantsHuman ? 'Richiesta esplicita di un operatore' : 'Il bot non ha trovato risposte nella knowledge base', last_message: String(content).slice(0, 1000) }, { isTest })
  if (shouldEscalate) {
    const reason = wantsHuman ? 'Richiesta esplicita di un operatore' : 'Il bot non ha trovato risposte nella knowledge base'
    saves.push(sb.from('wa_conversations').update({ status: 'escalated', escalation_reason: reason }).eq('id', conv.id))
    notifyEscalation(sb, client, conv, reason).catch((e) => console.error('escalation mail', e))
  }
  // deliver to external channel (telegram/whatsapp) — widget/standalone receive it via response
  if (!isTest && !['web', 'standalone'].includes(conv.channel)) saves.push(deliverToChannel(client, conv, channelText(answer, blocks)))
  await Promise.all(saves)

  return reply
}

/** Stores an assistant message, leaving out the columns of migrations not run yet (retrieval 0009, blocks 0036). */
export async function saveBot(sb: any, row: any) {
  let { error } = await sb.from('wa_messages').insert(row)
  if (error && /blocks/.test(error.message) && row.blocks !== undefined) {
    const { blocks: _b, ...rest } = row
    row = rest
    ;({ error } = await sb.from('wa_messages').insert(row))
  }
  if (error && /retrieval/.test(error.message)) {
    const { retrieval: _r, ...legacy } = row
    ;({ error } = await sb.from('wa_messages').insert(legacy))
  }
  if (error) console.error('bot message insert', error.message)
}

async function notifyEscalation(sb: any, client: any, conv: any, reason: string) {
  if (!client.escalation_email) return
  const { data: msgs } = await sb.from('wa_messages').select('role,content,created_at').eq('conversation_id', conv.id).order('created_at')
  const app = appUrl()
  const tz = client.timezone || 'Europe/Rome'
  const asked = /esplicita/i.test(reason)
  // each address in its own language: its account's, otherwise the assistant's
  const to = String(client.escalation_email).split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean)
  for (const [lang, list] of await byLanguage(sb, to, assistantLang(client)).catch(() => [[assistantLang(client), to]] as [Lang, string[]][])) {
    const T = (k: string, v: Record<string, unknown> = {}) => tm(lang, k, v)
    const why = T(asked ? 'esc_reason_asked' : 'esc_reason_unanswered')
    const who = (r: string) => T(r === 'user' ? 'esc_who_user' : r === 'human' ? 'esc_who_human' : 'esc_who_bot')
    const thread = (msgs || []).map((m: any) => `<tr><td style="padding:10px 0;border-top:1px solid #E8E8ED;font-family:Helvetica,Arial,sans-serif;font-size:14px;line-height:1.55;color:#3A4254"><b style="color:#1D1D1F">${who(m.role)}</b> <span style="color:#6B7385;font-size:12px">${escHtml(mailDateTime(m.created_at, lang, tz))}</span><br>${escHtml(m.content).replace(/\n/g, '<br>')}</td></tr>`).join('')
    const facts = [[T('esc_f_reason'), why], [T('esc_f_channel'), conv.channel], [T('esc_f_name'), conv.lead_name], [T('esc_f_email'), conv.lead_email], [T('esc_f_page'), conv.page_url]]
      .filter(([, v]) => v).map(([k, v]) => `<b style="color:#1D1D1F">${k}:</b> ${escHtml(v)}`).join('<br>')
    const mail = {
      lang,
      preheader: T('esc_pre', { reason: why }),
      title: T('esc_title'),
      brandSuffix: client.name,
      body: [p(facts)],
      button: app ? { label: T('esc_btn'), url: escHtml(`${app}/clients/${client.id}/inbox`) } : undefined,
      extra: thread ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 10px">${thread}</table>` : '',
      footer: T('esc_footer', { name: escHtml(client.name) }),
    }
    await sendEmail(list, T('esc_subject', { name: client.name }), emailHtml(mail), emailText(mail))
  }
}
