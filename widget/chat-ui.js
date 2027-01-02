/**
 * WiSiAgent chat UI (vanilla JS, Shadow DOM). One implementation, three uses:
 *  - mode 'widget'  → launcher + preview bubble + floating panel on the client's site (widget/widget.js)
 *  - mode 'page'    → full-page chat, no launcher / preview bubble (src/pages/Standalone.jsx, /c/:slug)
 *  - mode 'preview' → live preview in the admin panel (no storage, fake API), preview: 'open' | 'closed'
 *
 * All appearance values come from the public config returned by the `chat` edge function (mode 'config'):
 * cfg.widget = { title, welcome, suggestions[], color, position, avatar{}, header_avatar{}|null, bot_avatar, teaser_text, teaser_delay,
 *               disclaimer, lead_capture, theme, voice_input, voice_max_seconds }  (see widget/avatars.js for the avatar fallbacks)
 * voice_input (default off): microphone next to the text field; the recording is sent to the chat function, transcribed
 * there (never stored) and shown as the visitor's message. Hidden where the browser cannot record.
 * theme: 'light' | 'dark' | 'auto' (default): auto follows the hosting site (hostIsDark), live.
 */
import { DEFAULT_COLOR, avatarMarkup, normalizeColor, resolveAvatar, resolveHeaderAvatar, safeColor } from './avatars.js'

export const DEFAULT_DISCLAIMER = 'Le informazioni potrebbero non essere del tutto accurate. Per questioni importanti contatta direttamente la struttura.'
export const DEFAULT_WIDGET = {
  title: 'Assistente',
  welcome: 'Ciao! Come posso aiutarti?',
  color: DEFAULT_COLOR, // WiSiAgent ink; the pre-rename default (#22E6D6) is read as this one (normalizeColor)
  position: 'right',
  suggestions: [],
  teaser_text: 'Ciao! Hai bisogno di aiuto?',
  teaser_delay: 0,
  disclaimer: DEFAULT_DISCLAIMER,
  lead_capture: 'off',
  theme: 'auto',
}

/** Normalized, safe widget settings (defaults for missing values; an explicitly empty disclaimer hides it). */
export function normalizeWidget(raw) {
  const w = { ...DEFAULT_WIDGET, ...(raw || {}) }
  const sug = Array.isArray(w.suggestions) ? w.suggestions : String(w.suggestions || '').split('\n')
  return {
    title: String(w.title || DEFAULT_WIDGET.title).slice(0, 80),
    welcome: String(w.welcome || DEFAULT_WIDGET.welcome),
    color: safeColor(normalizeColor(w.color), DEFAULT_WIDGET.color),
    position: w.position === 'left' ? 'left' : 'right',
    suggestions: sug.map((s) => String(s).trim()).filter(Boolean).slice(0, 6),
    teaser_text: String(w.teaser_text ?? '').trim().slice(0, 160),
    teaser_delay: Math.max(0, Math.min(600, Number(w.teaser_delay) || 0)),
    disclaimer: raw && raw.disclaimer !== undefined && raw.disclaimer !== null ? String(raw.disclaimer).trim() : DEFAULT_DISCLAIMER,
    human_handoff: w.human_handoff === true,
    // 'after' proposes to recontact the visitor: only with "Passaggio a operatore" enabled
    lead_capture: w.lead_capture === 'before' || (w.lead_capture === 'after' && w.human_handoff === true) ? w.lead_capture : 'off',
    avatar: resolveAvatar(w),              // launcher (chat closed)
    headerAvatar: resolveHeaderAvatar(w),  // header + bot messages (chat open)
    botAvatar: w.bot_avatar === true,
    theme: ['light', 'dark'].includes(w.theme) ? w.theme : 'auto',
    voice: w.voice_input === true,
    voiceMax: Math.max(10, Math.min(120, Math.round(Number(w.voice_max_seconds) || 60))),
  }
}

/** The browser can record audio here (secure page, microphone API, MediaRecorder). */
export function canRecord() {
  try {
    return typeof window !== 'undefined' && window.isSecureContext !== false && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder === 'function'
  } catch { return false }
}
const RECORD_TYPES = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4', 'audio/webm']
const pickRecordType = () => RECORD_TYPES.find((t) => { try { return MediaRecorder.isTypeSupported?.(t) } catch { return false } }) || ''
const fmtDur = (s) => { const n = Math.max(0, Math.round(s)); return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}` }
function micError(e) {
  const n = e?.name || ''
  if (n === 'NotAllowedError' || n === 'SecurityError' || n === 'PermissionDeniedError') return 'Accesso al microfono negato. Per inviare un vocale consenti il microfono nelle impostazioni del browser, oppure scrivi il messaggio.'
  if (n === 'NotFoundError' || n === 'OverconstrainedError' || n === 'DevicesNotFoundError') return 'Nessun microfono trovato su questo dispositivo: scrivi il messaggio.'
  if (n === 'NotReadableError' || n === 'TrackStartError') return 'Il microfono è già in uso da un’altra applicazione: chiudila e riprova, oppure scrivi il messaggio.'
  return 'Non è possibile usare il microfono: scrivi il messaggio.'
}
const blobToBase64 = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader()
  r.onload = () => resolve(String(r.result).split(',')[1] || '')
  r.onerror = () => reject(new Error('Lettura dell’audio non riuscita'))
  r.readAsDataURL(blob)
})

export function makeApi(url, anonKey) {
  const headers = { 'Content-Type': 'application/json', apikey: anonKey, Authorization: `Bearer ${anonKey}` }
  const call = async (body) => {
    const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) })
    const j = await r.json().catch(() => ({}))
    if (!r.ok) throw Object.assign(new Error(j.error || 'Errore'), { status: r.status })
    return j
  }
  call.stream = (body, handlers) => streamMessage(url, headers, body, handlers)
  return call
}

/**
 * Streamed message (chat function, mode 'message' + stream): server-sent events `meta` {conversation_id},
 * `delta` {text}…, then `done` (the final reply, as the JSON reply of the non-streamed call) or `error`.
 * Resolves at `done`. An error after some text carries `partial`. A function that does not stream yet (older
 * deployment) answers with plain JSON: returned as is.
 */
export async function streamMessage(url, headers, body, { onMeta, onDelta, onTranscript, signal } = {}) {
  const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify({ ...body, stream: true }), signal })
  if (!r.ok || !String(r.headers.get('content-type') || '').includes('text/event-stream') || !r.body) {
    const j = await r.json().catch(() => ({}))
    if (!r.ok) throw Object.assign(new Error(j.error || 'Errore'), { status: r.status })
    return j
  }
  const reader = r.body.getReader()
  const dec = new TextDecoder()
  let buf = ''
  let partial = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buf += dec.decode(value, { stream: true }).replace(/\r\n/g, '\n')
      let i
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const raw = buf.slice(0, i)
        buf = buf.slice(i + 2)
        let ev = 'message', data = ''
        for (const l of raw.split('\n')) {
          if (l.startsWith('event:')) ev = l.slice(6).trim()
          else if (l.startsWith('data:')) data += l.slice(5).trimStart()
        }
        if (!data) continue
        let d
        try { d = JSON.parse(data) } catch { continue }
        if (ev === 'meta') onMeta?.(d)
        else if (ev === 'transcript') onTranscript?.(d)
        else if (ev === 'delta') { partial += d.text || ''; onDelta?.(d.text || '') }
        else if (ev === 'error') throw Object.assign(new Error(d.error || 'Errore'), { status: d.status })
        else if (ev === 'done') { reader.cancel().catch(() => {}); return d } // the server stores the reply after this
      }
    }
  } catch (e) {
    if (e.partial === undefined) e.partial = partial
    throw e
  }
  throw Object.assign(new Error('La connessione si è interrotta'), { partial })
}

// ------------------------------------------------------------------ helpers
const storage = (kind) => ({
  get(k) { try { return window[kind].getItem(k) } catch { return null } },
  set(k, v) { try { window[kind].setItem(k, v) } catch { /* blocked / full / private mode */ } },
  del(k) { try { window[kind].removeItem(k) } catch { /* ignore */ } },
})
const noStore = { get: () => null, set() {}, del() {} }

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function renderText(t) {
  let out = esc(t)
  out = out.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, a, u) => `<a href="${u}" target="_blank" rel="noopener">${a}</a>`)
  out = out.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, (_, p, u) => `${p}<a href="${u}" target="_blank" rel="noopener">${u}</a>`)
  out = out.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
  return out.replace(/\n/g, '<br>')
}

/**
 * Text still arriving: hide what would render as broken markdown until it is complete — a link being written at the
 * end ("[Orari](https://exa"), an unclosed bold marker, a lone trailing "*".
 */
export function safePartial(t) {
  let s = String(t || '')
  s = s.replace(/\[[^\]\n]*(?:\](?:\([^)\s]*)?)?$/, '')
  if (((s.match(/\*\*/g) || []).length) % 2) { const k = s.lastIndexOf('**'); s = s.slice(0, k) + s.slice(k + 2) }
  return s.replace(/\*$/, '')
}

function luminance(hex) {
  let h = hex.replace('#', '')
  if (h.length === 3) h = h.split('').map((c) => c + c).join('')
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function ensureFont() {
  // @font-face inside a shadow root is ignored by some browsers: the font stylesheet goes in the page <head>
  if (document.getElementById('wa-brand-font')) return
  const l = document.createElement('link')
  l.id = 'wa-brand-font'; l.rel = 'stylesheet'
  l.href = 'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap'
  document.head.appendChild(l)
}

const ICON = {
  chevron: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>',
  close: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  closeSm: '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  dots: '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.9"/><circle cx="12" cy="12" r="1.9"/><circle cx="19" cy="12" r="1.9"/></svg>',
  mic: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',
  send: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>',
  bag: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 8h14l-1.2 11.2a1.5 1.5 0 0 1-1.5 1.3H7.7a1.5 1.5 0 0 1-1.5-1.3z"/><path d="M9 10V7a3 3 0 0 1 6 0v3"/></svg>',
  bagLg: '<svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 8h14l-1.2 11.2a1.5 1.5 0 0 1-1.5 1.3H7.7a1.5 1.5 0 0 1-1.5-1.3z"/><path d="M9 10V7a3 3 0 0 1 6 0v3"/></svg>',
  back: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>',
  minus: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14"/></svg>',
  plus: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  up: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 10v11H4a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1h3zm0 0l4-8a3 3 0 0 1 3 3v4h5.5a2 2 0 0 1 2 2.3l-1.3 8A2 2 0 0 1 18.2 21H7"/></svg>',
  down: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 14V3h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-3zm0 0l-4 8a3 3 0 0 1-3-3v-4H4.5a2 2 0 0 1-2-2.3l1.3-8A2 2 0 0 1 5.8 3H17"/></svg>',
}

function styles(w, mode) {
  const side = w.position === 'left' ? 'left' : 'right'
  const other = side === 'left' ? 'right' : 'left'
  const L = luminance(w.color)
  const brand = w.color.toUpperCase() === DEFAULT_COLOR
  // text on the colour: whichever of white and ink contrasts more (WCAG ratio), so it always reads
  const on = (1.05 / (L + 0.05)) >= ((L + 0.05) / (luminance('#1D1D1F') + 0.05)) ? '#ffffff' : '#1D1D1F'
  // filled surfaces (user bubble, send, launcher): the client's colour (the default is WiSiAgent ink)
  const fillBg = w.color
  // links inside assistant bubbles: the client colour when it reads on that bubble, else a readable accent
  const linkLight = brand ? '#C4261C' : L < 0.4 ? w.color : '#1D1D1F'
  const linkDark = brand ? '#FF6A5F' : L > 0.18 ? w.color : '#8FD0E2'
  return `
:host{all:initial;${mode === 'widget' ? '' : 'display:block;height:100%;'}}
.wa{--c:${w.color};--cg:${fillBg};--on:${on};--pos:${mode === 'widget' ? 'fixed' : 'absolute'};
  --bg:#ffffff;--ink:#1D1D1F;--ink2:#424245;--muted:#6E6E73;--soft:#F2F2F4;--line:rgba(0,0,0,.09);--hover:#F2F2F4;--field:#ffffff;--ring:#ffffff;
  --link:${linkLight};--shadow:0 30px 60px -18px rgba(0,0,0,.22),0 2px 6px rgba(0,0,0,.05);--pop:0 12px 32px -8px rgba(0,0,0,.2),0 0 0 1px rgba(0,0,0,.05);
  --halo:0 10px 30px -8px color-mix(in srgb,var(--c) 70%,transparent);
  font-family:'Inter',ui-sans-serif,system-ui,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:14px;font-weight:400;line-height:1.5;color:var(--ink);
  -webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale;text-align:left;color-scheme:light;${mode === 'widget' ? '' : 'position:relative;height:100%;'}}
.wa.dark{--bg:#1C1C1E;--ink:#F5F5F7;--ink2:#C7C7CC;--muted:#98989D;--soft:#2C2C2E;--line:rgba(255,255,255,.1);--hover:#2C2C2E;--field:#161618;--ring:#1C1C1E;
  --link:${linkDark};--shadow:0 30px 70px -20px rgba(0,0,0,.85);
  --pop:0 14px 36px -10px rgba(0,0,0,.8),0 0 0 1px rgba(255,255,255,.1);color-scheme:dark${brand ? ';--c:#F5F5F7;--cg:#F5F5F7;--on:#1D1D1F' : ''}}
:where(.wa) *,:where(.wa) *::before,:where(.wa) *::after{box-sizing:border-box;font-family:inherit;letter-spacing:normal}
:where(.wa) button{font:inherit;color:inherit;background:none;border:0;margin:0;padding:0;cursor:pointer;-webkit-tap-highlight-color:transparent}
.wa button:focus-visible,.wa input:focus-visible{outline:2px solid var(--c);outline-offset:2px}
[hidden]{display:none!important}

/* launcher */
.launcher{position:var(--pos);bottom:20px;${side}:20px;width:60px;height:60px;border-radius:50%;border:3px solid var(--ring);background:var(--ring);overflow:hidden;
  box-shadow:var(--halo),0 2px 6px rgba(0,0,0,.18);z-index:2147483000;transition:transform .25s cubic-bezier(.2,.7,.2,1),box-shadow .25s}
.launcher:hover{transform:translateY(-2px) scale(1.04);box-shadow:0 14px 36px -8px color-mix(in srgb,var(--c) 85%,transparent),0 2px 6px rgba(0,0,0,.18)}
.launcher:active{transform:scale(.97)}
.l-face,.l-close{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;transition:opacity .2s ease,transform .3s cubic-bezier(.2,.7,.2,1)}
.l-close{background:var(--cg);color:var(--on);opacity:0;transform:rotate(-90deg)}
.is-open .l-close{opacity:1;transform:none}
.is-open .l-face{opacity:0;transform:scale(.8)}
.l-face svg,.avatar svg,.avatar-img{width:100%;height:100%;display:block;object-fit:cover}
.row.bot.with-av{flex-direction:row;align-items:flex-end;gap:8px;max-width:92%}
.row.bot.with-av .stack{display:flex;flex-direction:column;align-items:flex-start;min-width:0}
.mini-av{width:26px;height:26px;border-radius:50%;overflow:hidden;flex:none;background:var(--soft);margin-bottom:2px}
.row.bot.with-av.has-fb .mini-av{margin-bottom:30px}

/* preview bubble */
.teaser{position:var(--pos);bottom:28px;${side}:92px;max-width:min(260px,calc(100% - 120px));z-index:2147483000;animation:wa-pop .32s cubic-bezier(.2,.7,.2,1) both}
.mode-widget .teaser{max-width:min(260px,calc(100vw - 120px))}
.teaser-msg{display:block;width:100%;text-align:left;background:var(--bg);color:var(--ink);border-radius:18px;border-bottom-${side}-radius:6px;padding:11px 15px;font-size:14px;line-height:1.45;box-shadow:var(--pop)}
.teaser-x{position:absolute;top:-9px;${other}:-9px;width:22px;height:22px;border-radius:50%;background:var(--bg);color:var(--ink2);display:flex;align-items:center;justify-content:center;
  box-shadow:var(--pop);opacity:0;transition:opacity .15s}
.teaser:hover .teaser-x,.teaser:focus-within .teaser-x{opacity:1}
@media (hover:none){.teaser-x{opacity:1}}

/* panel */
.panel{position:var(--pos);bottom:92px;${side}:20px;width:384px;max-width:calc(100% - 40px);height:min(640px,calc(100vh - 116px));height:min(640px,calc(100dvh - 116px));
  background:var(--bg);color:var(--ink);border-radius:20px;box-shadow:var(--shadow);display:flex;flex-direction:column;overflow:hidden;z-index:2147483000;
  opacity:0;visibility:hidden;transform:translateY(16px) scale(.98);transform-origin:bottom ${side};pointer-events:none;
  transition:opacity .2s ease,transform .28s cubic-bezier(.2,.7,.2,1),visibility 0s linear .28s}
.dark .panel{box-shadow:var(--shadow),0 0 0 1px var(--line)}
.mode-widget .panel{max-width:calc(100vw - 40px)}
.is-open .panel{opacity:1;visibility:visible;transform:none;pointer-events:auto;transition:opacity .2s ease,transform .28s cubic-bezier(.2,.7,.2,1),visibility 0s}
.mode-preview .panel{height:calc(100% - 112px);max-height:640px}

.head{display:flex;align-items:center;gap:11px;padding:12px 10px 12px 14px;border-bottom:1px solid var(--line);background:var(--bg);flex:none;position:relative}
.head::after{content:'';position:absolute;left:0;right:0;bottom:-1px;height:1px;background:var(--cg);opacity:.7}
.head .avatar{width:36px;height:36px;border-radius:50%;overflow:hidden;flex:none;background:var(--soft)}
.avatar-img.contain{object-fit:contain;background:#ffffff;padding:12%}
.head .avatar.logo{width:var(--lw);border-radius:8px;background:transparent}
.head .avatar.logo .avatar-img.contain{padding:2px 0;background:transparent}
.head .avatar.logo.plate .avatar-img.contain{padding:4px 6px}
.dark .head .avatar.logo:not(.plate):not(.shaped){background:#ffffff}
.dark .head .avatar.logo:not(.plate):not(.shaped) .avatar-img.contain{padding:4px 6px}
.avatar-img.shaped{object-fit:cover;padding:0;background:transparent}
.mini-av .avatar-img.shaped{object-fit:contain}
.head .avatar.sq{border-radius:9px}
.head .avatar.logo.shaped{border-radius:8px;height:auto;max-width:30%;aspect-ratio:var(--ar);max-height:36px}
.head .name{flex:1;min-width:0;font-weight:600;font-size:15.5px;line-height:1.22;letter-spacing:-.01em;overflow-wrap:break-word}
.head .name.long{font-size:14px}
.head .name.xlong{font-size:12.5px}
.icon{width:34px;height:34px;border-radius:50%;display:flex;align-items:center;justify-content:center;color:var(--ink2);flex:none;transition:background .15s,color .15s}
.icon:hover{background:var(--hover);color:var(--ink)}
.menu-wrap{position:relative}
.menu{position:absolute;top:40px;right:0;min-width:190px;background:var(--bg);border-radius:14px;padding:6px;z-index:3;box-shadow:var(--pop);animation:wa-pop .16s ease both}
.menu button{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;text-align:left;padding:9px 12px;border-radius:9px;font-size:14px;color:var(--ink)}
.menu button:hover:not(:disabled),.menu button:focus-visible{background:var(--hover);outline:none}
.menu button:disabled{color:var(--muted);cursor:default}
.menu hr{border:0;border-top:1px solid var(--line);margin:6px 4px}
.menu .mlabel{font-size:12px;color:var(--muted);padding:4px 12px 2px}
.menu button[aria-checked="true"]::after{content:'';width:7px;height:7px;border-radius:50%;background:var(--cg)}
.dark .menu button[aria-checked="true"]::after{background:var(--link)}

.body{flex:1;overflow-y:auto;padding:18px 14px 8px;display:flex;flex-direction:column;gap:10px;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:var(--line) transparent}
.row{display:flex;flex-direction:column;max-width:86%}
.row.user{align-self:flex-end;align-items:flex-end}
.row.bot{align-self:flex-start;align-items:flex-start}
.who{font-size:11.5px;font-weight:500;color:var(--muted);margin:0 6px 3px}
.bubble{padding:9px 14px;border-radius:18px;font-size:14.5px;line-height:1.5;overflow-wrap:anywhere;word-break:normal}
.row.bot .bubble{background:var(--soft);color:var(--ink);border-bottom-left-radius:6px}
.row.user .bubble{background:var(--cg);color:var(--on);border-bottom-right-radius:6px;box-shadow:0 6px 18px -10px color-mix(in srgb,var(--c) 80%,transparent)}
.bubble a{color:inherit;text-decoration:underline;text-underline-offset:2px}
.bubble.pick{cursor:pointer;transition:box-shadow .15s}
.bubble.pick:hover{box-shadow:0 0 0 1px var(--line)}
.bubble.picked{box-shadow:0 0 0 2px var(--c)}
.row.bot .bubble a{color:var(--link)}
.bubble strong{font-weight:600}
.row.fresh{animation:wa-in .24s cubic-bezier(.2,.7,.2,1) both}
.fb{display:flex;gap:2px;margin:2px 2px 0;opacity:0;transition:opacity .15s}
.row:hover .fb,.fb:focus-within{opacity:1}
@media (hover:none){.fb{opacity:.65}}
.fb button{width:26px;height:26px;border-radius:50%;display:flex;align-items:center;justify-content:center;color:var(--muted)}
.fb button:hover{background:var(--hover);color:var(--ink)}
.fb button.on{color:var(--link)}
.dark .fb button.on{color:var(--link)}
.sug{display:flex;flex-wrap:wrap;gap:6px;margin-top:2px}
.sug button{padding:7px 13px;border-radius:999px;border:1px solid var(--line);background:var(--bg);font-size:13.5px;line-height:1.35;color:var(--ink);text-align:left;transition:border-color .15s,background .15s}
.sug button:hover{border-color:var(--c);background:var(--hover)}
.typing{display:inline-flex;align-items:center;gap:4px;padding:14px 15px}
.bubble.live::after{content:'';display:inline-block;width:7px;height:1.05em;margin-left:2px;vertical-align:-2px;border-radius:2px;background:currentColor;opacity:.45;animation:wa-caret 1s steps(2,start) infinite}
@keyframes wa-caret{to{visibility:hidden}}
@media (prefers-reduced-motion:reduce){.bubble.live::after{animation:none}}
.note{margin:3px 4px 0;font-size:12px;color:var(--muted)}
.blocks{display:flex;flex-direction:column;gap:8px;margin-top:8px;align-self:stretch;max-width:100%}
.choices{display:flex;flex-wrap:wrap;gap:6px}
.choices button{padding:7px 13px;border-radius:999px;border:1px solid var(--line);background:var(--bg);font-size:13.5px;line-height:1.35;color:var(--ink);transition:border-color .15s,background .15s}
.choices button:hover:not(:disabled){border-color:var(--c);background:var(--hover)}
.choices button:disabled{opacity:.55;cursor:default}
.bcard,.bconfirm{border:1px solid var(--line);border-radius:16px;padding:12px 14px;background:var(--bg);font-size:14px;line-height:1.45;color:var(--ink)}
.bcard b,.bconfirm b{display:block;font-weight:600;margin-bottom:4px}
.bcard ul,.bconfirm ul{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:2px;color:var(--ink2)}
.bcard.ok{border-color:color-mix(in srgb,var(--c) 55%,var(--line))}
.bcard.ok b::before{content:'✓ ';color:var(--c)}
.bcard.muted{opacity:.85}
/* product cards: swiped sideways, big photos; with Acquisti in chat a tap opens the detail */
.row.wide{max-width:100%;align-self:stretch}
.row.wide .stack{min-width:0;flex:1;align-items:stretch!important}
.prods{display:flex;gap:10px;overflow-x:auto;scroll-snap-type:x mandatory;scroll-padding:0 2px;padding:2px 2px 8px;margin:0 -2px;overscroll-behavior-x:contain;scrollbar-width:none;-webkit-overflow-scrolling:touch}
.prods::-webkit-scrollbar{display:none}
.prods.one{overflow:visible}
.prod{flex:0 0 min(212px,74%);scroll-snap-align:start;display:flex;flex-direction:column;border:1px solid var(--line);border-radius:18px;background:var(--bg);color:var(--ink);font-size:14px;line-height:1.4;overflow:hidden;transition:border-color .15s,box-shadow .2s,transform .2s cubic-bezier(.2,.7,.2,1)}
.prods.one .prod{flex-basis:min(260px,100%)}
.prod .main{display:flex;flex-direction:column;text-align:left;width:100%;flex:1}
.prod .ph{aspect-ratio:1/1;width:100%;background:var(--soft);overflow:hidden;display:flex;align-items:center;justify-content:center;color:var(--muted)}
.prod .ph img{width:100%;height:100%;object-fit:cover;display:block;transition:transform .35s cubic-bezier(.2,.7,.2,1)}
.prod .inf{min-width:0;display:flex;flex-direction:column;gap:3px;padding:10px 12px 4px}
.prod .nm{font-weight:600;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.prod .pr{display:flex;flex-wrap:wrap;align-items:baseline;gap:6px;font-variant-numeric:tabular-nums}
.prod .pr b{font-weight:650}
.prod .pr s{color:var(--muted);font-size:12.5px}
.prod .st{font-size:12.5px;color:var(--ink2)}
.prod .st::before{content:'';display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:6px;vertical-align:1px;background:var(--c)}
.prod.out .st::before{background:var(--muted)}
.prod .op{font-size:12.5px;color:var(--ink2);overflow-wrap:anywhere}
.prod .op i{font-style:normal;color:var(--muted);text-decoration:line-through}
.prod .go{display:block;margin:8px 12px 12px;text-align:center;padding:9px 12px;border-radius:999px;background:var(--cg);color:var(--on);font-weight:600;font-size:14px;text-decoration:none}
.prod .go:hover{filter:brightness(1.05)}
.prod .go:focus-visible,.prod .main:focus-visible{outline:2px solid var(--c);outline-offset:2px}
.prod.tap{cursor:pointer}
@media (hover:hover){.prod.tap:hover{border-color:color-mix(in srgb,var(--c) 45%,var(--line));box-shadow:0 12px 26px -18px rgba(0,0,0,.35)}.prod.tap:hover .ph img{transform:scale(1.03)}}
.prod.tap:active{transform:scale(.985)}

/* cart in the header */
.cart-btn{position:relative}
.cart-n{position:absolute;top:1px;right:0;min-width:17px;height:17px;padding:0 5px;border-radius:999px;background:var(--cg);color:var(--on);font-size:10.5px;font-weight:700;line-height:17px;text-align:center;font-variant-numeric:tabular-nums;box-shadow:0 0 0 2px var(--bg)}
.cart-btn.bump .cart-n{animation:wa-bump .45s cubic-bezier(.2,.7,.2,1)}
@keyframes wa-bump{40%{transform:scale(1.35)}}

/* the cart as a message (after a change in words) */
.bcart{border:1px solid var(--line);border-radius:16px;padding:12px 14px;background:var(--bg);font-size:14px;line-height:1.45;color:var(--ink)}
.bcart .t{display:flex;justify-content:space-between;gap:8px;font-weight:600;margin-bottom:6px}
.bcart .t span{color:var(--muted);font-weight:500;font-size:13px}
.bcart ul{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:3px;color:var(--ink2)}
.bcart li{display:flex;justify-content:space-between;gap:10px}
.bcart li span:last-child{white-space:nowrap;font-variant-numeric:tabular-nums}
.bcart li.out{color:var(--muted);text-decoration:line-through}
.bcart .tot{display:flex;justify-content:space-between;margin-top:8px;padding-top:8px;border-top:1px solid var(--line);font-weight:650;font-variant-numeric:tabular-nums}
.bcart .nt{font-size:12.5px;color:var(--muted);margin-top:2px}
.bcart .acts{display:flex;gap:8px;margin-top:10px;flex-wrap:wrap}
.bcart .acts>*{flex:1 1 auto;text-align:center;padding:9px 14px;border-radius:999px;font-weight:600;font-size:14px;text-decoration:none;border:1px solid var(--line);color:var(--ink)}
.bcart .acts .pri{background:var(--cg);color:var(--on);border-color:transparent}

/* sheet over the chat: product detail and cart */
.sheet{position:absolute;inset:0;z-index:5;display:flex;flex-direction:column;background:var(--bg);color:var(--ink);animation:wa-sheet .3s cubic-bezier(.2,.7,.2,1) both}
@keyframes wa-sheet{from{opacity:0;transform:translateY(18px)}to{opacity:1;transform:none}}
.sh-head{display:flex;align-items:center;gap:6px;padding:10px 10px 10px 6px;border-bottom:1px solid var(--line);flex:none}
.sh-head b{flex:1;min-width:0;font-size:15.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sh-body{flex:1;overflow-y:auto;overscroll-behavior:contain;padding:0 0 12px;scrollbar-width:thin;scrollbar-color:var(--line) transparent}
.sh-foot{flex:none;padding:12px 14px calc(12px + env(safe-area-inset-bottom,0px));border-top:1px solid var(--line);display:flex;flex-direction:column;gap:8px;background:var(--bg)}
.sh-pad{padding:14px 16px 0}
.gal{display:flex;overflow-x:auto;scroll-snap-type:x mandatory;scrollbar-width:none;background:var(--soft)}
.gal::-webkit-scrollbar{display:none}
.gal img{flex:0 0 100%;width:100%;aspect-ratio:1/1;object-fit:cover;scroll-snap-align:center;display:block}
.gal-dots{display:flex;justify-content:center;gap:6px;padding:8px 0 0}
.gal-dots i{width:6px;height:6px;border-radius:50%;background:var(--line);transition:background .2s,width .2s}
.gal-dots i.on{background:var(--ink2);width:16px;border-radius:999px}
.pd-t{font-size:18px;font-weight:650;line-height:1.25;letter-spacing:-.01em;margin:0}
.pd-pr{display:flex;align-items:baseline;gap:8px;margin-top:6px;font-size:16px;font-variant-numeric:tabular-nums}
.pd-pr b{font-weight:650}
.pd-pr s{color:var(--muted);font-size:13.5px}
.pd-d{color:var(--ink2);font-size:14px;line-height:1.5;margin:10px 0 0}
.pd-o{border:0;margin:16px 0 0;padding:0;min-width:0}
.pd-o legend{font-size:13px;color:var(--muted);padding:0;margin-bottom:8px}
.pd-o legend b{color:var(--ink);font-weight:600}
.chips{display:flex;flex-wrap:wrap;gap:8px}
.chips button{min-width:44px;min-height:40px;padding:8px 14px;border-radius:12px;border:1px solid var(--line);background:var(--bg);font-size:14px;color:var(--ink);transition:border-color .15s,background .15s,box-shadow .15s}
.chips button[aria-pressed="true"]{border-color:var(--c);box-shadow:inset 0 0 0 1px var(--c);font-weight:600}
.chips button:disabled{color:var(--muted);text-decoration:line-through;cursor:default;background:var(--soft);border-style:dashed}
.qty{display:inline-flex;align-items:center;border:1px solid var(--line);border-radius:999px;overflow:hidden}
.qty button{width:38px;height:38px;display:flex;align-items:center;justify-content:center;color:var(--ink);font-size:18px}
.qty button:disabled{color:var(--muted);cursor:default}
.qty span{min-width:28px;text-align:center;font-weight:600;font-variant-numeric:tabular-nums}
.qty.sm button{width:32px;height:32px}
.pd-q{display:flex;align-items:center;justify-content:space-between;margin-top:18px}
.pd-q>span{font-size:13px;color:var(--muted)}
.pd-link{display:inline-block;margin-top:16px;font-size:13.5px;color:var(--link);text-underline-offset:2px}
.btn-pri{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;min-height:46px;padding:11px 16px;border-radius:999px;background:var(--cg);color:var(--on);font-weight:650;font-size:15px;text-decoration:none;transition:filter .15s,transform .15s}
.btn-pri:hover:not(:disabled){filter:brightness(1.06)}
.btn-pri:active:not(:disabled){transform:scale(.985)}
.btn-pri:disabled{opacity:.5;cursor:default}
.btn-sec{display:flex;align-items:center;justify-content:center;width:100%;min-height:42px;padding:9px 16px;border-radius:999px;border:1px solid var(--line);color:var(--ink);font-weight:600;font-size:14px}
.sh-msg{font-size:13px;color:var(--ink2);text-align:center}
.sh-msg.ok{color:var(--ink);font-weight:600}
.sh-msg.ok::before{content:'✓ ';color:var(--c)}
.sh-row{display:flex;gap:8px}
.sh-row>*{flex:1}
.cl{display:grid;grid-template-columns:64px 1fr auto;gap:12px;align-items:start;padding:14px 16px;border-bottom:1px solid var(--line)}
.cl .ph{width:64px;height:64px;border-radius:12px;background:var(--soft);overflow:hidden}
.cl .ph img{width:100%;height:100%;object-fit:cover;display:block}
.cl .nm{font-weight:600;font-size:14px;line-height:1.3}
.cl .vr{font-size:12.5px;color:var(--muted);margin-top:2px}
.cl .ctl{display:flex;align-items:center;gap:8px;margin-top:8px}
.cl .rm{font-size:12.5px;color:var(--muted);text-decoration:underline;text-underline-offset:2px;padding:6px 2px}
.cl .lt{font-weight:650;font-size:14px;font-variant-numeric:tabular-nums;white-space:nowrap}
.cl.out .nm,.cl.out .lt{color:var(--muted)}
.cl .tag{display:inline-block;font-size:11.5px;font-weight:600;color:var(--muted);border:1px solid var(--line);border-radius:999px;padding:1px 8px;margin-top:6px}
.chg{margin:12px 16px 0;padding:10px 12px;border-radius:12px;background:color-mix(in srgb,var(--c) 9%,var(--bg));border:1px solid color-mix(in srgb,var(--c) 30%,var(--line));font-size:13.5px;line-height:1.45}
.chg b{display:block;margin-bottom:2px}
.chg ul{margin:0;padding-left:16px}
.tot{display:flex;justify-content:space-between;align-items:baseline;font-size:15px}
.tot b{font-size:17px;font-weight:700;font-variant-numeric:tabular-nums}
.tot-n{font-size:12.5px;color:var(--muted);margin-top:-4px}
.sh-empty{padding:48px 24px;text-align:center;color:var(--ink2);display:flex;flex-direction:column;align-items:center;gap:14px}
.sh-empty svg{color:var(--muted)}
.sh-load{padding:40px;display:flex;justify-content:center}
.sh-load i{width:22px;height:22px;border-radius:50%;border:2.5px solid var(--line);border-top-color:var(--c);animation:wa-spin .8s linear infinite}
@keyframes wa-spin{to{transform:rotate(360deg)}}
.sh-card{display:flex;flex-direction:column;flex:1;min-height:0;width:100%;background:var(--bg);color:var(--ink)}
.sh-x.c{display:none}
.pd-media{min-width:0}
/* chat page on a computer: the detail and the cart open as a tidy box in the middle, the chat visible behind */
.mode-page .panel{container-type:inline-size}
.mode-page .row.wide{max-width:min(100%,760px)}
@container (min-width:700px){
  .sheet{background:rgba(18,18,20,.42);align-items:center;justify-content:center;padding:28px;animation:wa-fade .2s ease both}
  .dark .sheet{background:rgba(0,0,0,.6)}
  .sh-card{flex:none;width:min(720px,100%);max-height:min(580px,100%);border-radius:20px;overflow:hidden;box-shadow:var(--shadow),0 0 0 1px var(--line);animation:wa-pop .22s cubic-bezier(.2,.7,.2,1) both}
  .sheet.cart .sh-card{width:min(480px,100%);max-height:min(640px,100%)}
  .sh-head{padding:10px 8px 10px 20px}
  .sh-x.b{display:none}
  .sh-x.c{display:flex}
  .sheet.product .sh-body{display:grid;grid-template-columns:300px minmax(0,1fr);align-items:start;padding:0;overflow:hidden;min-height:0}
  .sheet.product .pd-media{padding:20px 0 20px 20px}
  .sheet.product .gal{border-radius:14px}
  .sheet.product .sh-pad{padding:20px 22px;max-height:100%;overflow-y:auto;align-self:stretch}
  .sheet.product .pd-t{font-size:20px}
  .sheet.product .sh-foot{flex-direction:row;align-items:center;justify-content:flex-end;gap:12px;padding:14px 20px}
  .sheet.product .sh-foot .btn-pri{width:auto;min-width:280px}
  .sheet.product .sh-foot .sh-row{flex:none;width:auto}
  .sheet.product .sh-foot .sh-row>*{width:auto;padding-left:20px;padding-right:20px}
}
@keyframes wa-fade{from{opacity:0}to{opacity:1}}
@media (prefers-reduced-motion:reduce){.sheet,.sh-card,.cart-btn.bump .cart-n{animation:none}.prod,.prod .ph img{transition:none}}
.bconfirm .acts{display:flex;gap:8px;margin-top:10px}
.bconfirm .acts button{flex:1;padding:9px 12px;border-radius:999px;font-weight:600;font-size:14px;border:1px solid var(--line);background:var(--soft);color:var(--ink)}
.bconfirm .acts .yes{background:var(--cg);color:var(--on);border-color:transparent}
.bconfirm .acts button:disabled{opacity:.55;cursor:default}
.bconfirm .state{margin-top:8px;font-size:12.5px;font-weight:600;color:var(--muted)}
.bconfirm .state.done{color:var(--c)}
.bconfirm.is-done{border-color:color-mix(in srgb,var(--c) 45%,var(--line))}
.bconfirm .state.done::before{content:'✓ '}
.bconfirm .state .code{margin-left:6px;padding:2px 8px;border-radius:999px;background:var(--soft);color:var(--ink);font-weight:600;font-variant-numeric:tabular-nums;letter-spacing:.02em}
.typing i{width:7px;height:7px;border-radius:50%;background:var(--muted);animation:wa-dot 1.2s infinite ease-in-out}
.typing i:nth-child(2){animation-delay:.15s}.typing i:nth-child(3){animation-delay:.3s}

/* Stato degli ordini: the secure box (email, number, code never go to the assistant) and the order card */
.bord{border:1px solid var(--line);border-radius:16px;padding:14px;background:var(--bg);display:flex;flex-direction:column;gap:8px;font-size:14px;color:var(--ink)}
.bord .t{display:flex;align-items:center;gap:8px;font-weight:600}
.bord .t svg{color:var(--c);flex:none}
.bord p{margin:0;color:var(--ink2);line-height:1.45}
.bord label{font-size:12.5px;font-weight:500;color:var(--ink2);margin-top:2px}
.bord input{width:100%;border:1px solid var(--line);border-radius:12px;padding:10px 12px;font:inherit;font-size:15px;color:var(--ink);background:var(--field);outline:0;transition:border-color .15s}
.bord input:focus{border-color:var(--c)}
.bord input.code{letter-spacing:.35em;font-variant-numeric:tabular-nums;font-weight:600;text-align:center;font-size:20px}
.bord .pri{margin-top:4px;background:var(--cg);color:var(--on);border-radius:999px;padding:10px 14px;font-weight:600;font-size:14px}
.bord .pri:disabled{opacity:.55;cursor:default}
.bord .lnk{align-self:flex-start;font-size:13px;color:var(--link);text-decoration:underline;text-underline-offset:2px;padding:2px 0}
.bord .err{color:var(--ink);background:var(--soft);border-radius:10px;padding:8px 10px;font-size:13px}
.bord .sm{font-size:12px;color:var(--muted)}
.bord.done{flex-direction:row;align-items:center;gap:8px;color:var(--ink2);padding:10px 14px}
.bord.done::before{content:'✓';color:var(--c);font-weight:700}
.ocard{border:1px solid var(--line);border-radius:18px;background:var(--bg);color:var(--ink);font-size:14px;overflow:hidden}
.ocard .oh{padding:14px 14px 10px;display:flex;flex-direction:column;gap:4px}
.ocard .os{align-self:flex-start;display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:999px;font-size:12.5px;font-weight:650;background:color-mix(in srgb,var(--c) 12%,var(--bg));color:var(--ink)}
.ocard .os::before{content:'';width:7px;height:7px;border-radius:50%;background:var(--c)}
.ocard .os.cancelled::before,.ocard .os.failure::before{background:var(--muted)}
.ocard .on{font-weight:650;font-size:15px}
.ocard .od{color:var(--ink2);line-height:1.45}
.ocard .om{font-size:12.5px;color:var(--muted)}
.ocard ul{list-style:none;margin:0;padding:4px 14px;display:flex;flex-direction:column;gap:8px;border-top:1px solid var(--line)}
.ocard li{display:grid;grid-template-columns:44px 1fr auto;gap:10px;align-items:center;padding-top:6px}
.ocard li .ph{width:44px;height:44px;border-radius:10px;background:var(--soft);overflow:hidden}
.ocard li .ph img{width:100%;height:100%;object-fit:cover;display:block}
.ocard li .vr{font-size:12.5px;color:var(--muted)}
.ocard li .q{color:var(--ink2);font-variant-numeric:tabular-nums}
.ocard dl{margin:0;padding:10px 14px;display:grid;grid-template-columns:auto 1fr;gap:4px 12px;border-top:1px solid var(--line)}
.ocard dt{color:var(--muted)}
.ocard dd{margin:0;text-align:right;font-weight:600;font-variant-numeric:tabular-nums}
.ocard .go{display:block;margin:0 14px 14px;text-align:center;padding:10px 12px;border-radius:999px;background:var(--cg);color:var(--on);font-weight:600;text-decoration:none}
.lead{align-self:stretch;background:var(--soft);border-radius:16px;padding:14px;display:flex;flex-direction:column;gap:8px;animation:wa-in .22s ease both}
.lead p{margin:0 0 2px;font-weight:500;font-size:14px}
.lead label{font-size:12.5px;font-weight:500;color:var(--ink2);margin-top:2px}
.lead input{width:100%;border:1px solid var(--line);border-radius:999px;padding:9px 14px;font:inherit;font-size:14px;color:var(--ink);background:var(--field);outline:0;transition:border-color .15s}
.lead input:focus{border-color:var(--c)}
.lead .primary{margin-top:6px;background:var(--cg);color:var(--on);border-radius:999px;padding:10px 14px;font-weight:600;font-size:14px}

.composer{padding:8px 12px 4px;flex:none}
.pill{display:flex;align-items:center;gap:6px;border:1px solid var(--line);border-radius:999px;padding:5px 5px 5px 16px;background:var(--field);transition:border-color .15s,box-shadow .15s}
.pill:focus-within{border-color:var(--c);box-shadow:0 0 0 3px color-mix(in srgb,var(--c) 18%,transparent)}
.pill input{flex:1;min-width:0;border:0;outline:0!important;background:transparent;font:inherit;font-size:14.5px;color:var(--ink);padding:6px 0}
.pill input::placeholder{color:var(--muted)}
.pill input:disabled{cursor:not-allowed}
.mic{width:34px;height:34px;border-radius:50%;flex:none;display:flex;align-items:center;justify-content:center;color:var(--muted);transition:background .15s,color .15s,transform .15s;touch-action:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none}
.mic:not(:disabled):hover{color:var(--ink);background:var(--soft)}
.mic:disabled{opacity:.45;cursor:default}
.mic.on{background:var(--cg);color:var(--on);box-shadow:0 0 16px -4px color-mix(in srgb,var(--c) 70%,transparent)}
.mic.on:active{transform:scale(.94)}
.rec{flex:1;min-width:0;display:flex;align-items:center;gap:8px;padding:6px 0;font-size:14px;color:var(--ink)}
.rec-dot{width:9px;height:9px;border-radius:50%;background:#e5484d;flex:none;animation:wa-rec 1.1s ease-in-out infinite}
@keyframes wa-rec{50%{opacity:.25}}
.rec-time{font-variant-numeric:tabular-nums;font-weight:500}
.rec-hint{color:var(--muted);font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.rec-cancel{margin-left:auto;width:28px;height:28px;border-radius:50%;flex:none;display:flex;align-items:center;justify-content:center;color:var(--muted)}
.rec-cancel:hover{background:var(--soft);color:var(--ink)}
.vstatus{font-size:12px;line-height:1.4;color:var(--ink2);padding:5px 16px 0}
@media (prefers-reduced-motion:reduce){.rec-dot{animation:none}}
.send{width:34px;height:34px;border-radius:50%;flex:none;display:flex;align-items:center;justify-content:center;background:var(--soft);color:var(--muted);transition:background .15s,color .15s,transform .15s}
.send:not(:disabled){background:var(--cg);color:var(--on);box-shadow:0 0 16px -4px color-mix(in srgb,var(--c) 70%,transparent)}
.send:not(:disabled):active{transform:scale(.94)}
.send:disabled{cursor:default}
.disclaimer{font-size:11px;line-height:1.4;color:var(--muted);text-align:center;padding:4px 20px 11px;flex:none}

/* full page */
.mode-page .panel{position:relative;inset:auto;width:100%;max-width:none;height:100%;border-radius:0;box-shadow:none;opacity:1;visibility:visible;transform:none;pointer-events:auto;transition:none}
.mode-page .head{padding:12px max(12px,calc(50% - 380px))}
.mode-page .body,.mode-page .composer,.mode-page .disclaimer{width:100%;max-width:760px;margin-left:auto;margin-right:auto}
.mode-page .body{padding-top:24px}

@media (max-width:520px){
  .mode-widget .panel{left:8px;right:8px;top:8px;bottom:84px;width:auto;max-width:none;height:auto;border-radius:18px}
  .mode-widget .launcher{bottom:14px;${side}:14px}
  .mode-widget .teaser{bottom:22px;${side}:84px}
}
@keyframes wa-pop{from{opacity:0;transform:translateY(6px) scale(.97)}to{opacity:1;transform:none}}
@keyframes wa-in{from{opacity:0;transform:translateY(5px)}to{opacity:1;transform:none}}
@keyframes wa-dot{0%,60%,100%{transform:translateY(0);opacity:.45}30%{transform:translateY(-4px);opacity:1}}
@media (prefers-reduced-motion:reduce){.wa *{animation:none!important;transition:none!important}}
`
}

/**
 * Theme of the site hosting the chat, for widget.theme = 'auto': explicit theme attributes/classes first
 * (data-theme, data-bs-theme, .dark …), then the real page background, then the declared color-scheme.
 * A site without any background is treated as light (browsers paint it white).
 */
const THEME_ATTRS = ['data-theme', 'data-bs-theme', 'data-color-mode', 'data-mode', 'data-color-scheme']
export function hostIsDark(doc = document) {
  const els = [doc.documentElement, doc.body].filter(Boolean)
  for (const el of els) {
    for (const a of THEME_ATTRS) {
      const v = String(el.getAttribute(a) || '').toLowerCase()
      if (/\bdark\b/.test(v)) return true
      if (/\blight\b/.test(v)) return false
    }
    const cl = el.classList
    if (cl && (cl.contains('dark') || cl.contains('dark-mode') || cl.contains('theme-dark') || cl.contains('is-dark'))) return true
    if (cl && (cl.contains('light') || cl.contains('light-mode') || cl.contains('theme-light'))) return false
  }
  for (const el of [doc.body, doc.documentElement]) {
    if (!el) continue
    const m = getComputedStyle(el).backgroundColor.match(/rgba?\(([^)]+)\)/)
    if (!m) continue
    const [r, g, b, al = 1] = m[1].split(/[\s,/]+/).filter(Boolean).map(Number)
    if (al < 0.5) continue
    return luminance('#' + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')) < 0.18
  }
  return /^dark$/.test(String(getComputedStyle(doc.documentElement).colorScheme || '').trim())
}

// ------------------------------------------------------------------ mount
export function mountChat(host, opts) {
  // theme: forced theme (admin preview); themeMenu: { get(), set(pref) } adds a theme choice to the menu (standalone page)
  // storageKey: where the conversation id is remembered (the admin's test chat uses its own, never the public page's)
  // onAnswerClick(id | null): clicking an assistant answer selects it (admin test chat: shows how it was built)
  const { cfg, api, slug, mode = 'widget', channel = 'web', preview = 'open', theme: forcedTheme, themeMenu, storageKey, onAnswerClick } = opts
  const w = normalizeWidget(cfg.widget)
  // platform functions hidden (cfg.features from the chat function, flags in wa_settings): never a lead form or a
  // handoff, whatever the client's saved settings say. The server already strips them; this keeps old configs safe.
  if (cfg.features && !cfg.features.leads) w.lead_capture = 'off'
  if (cfg.features && !cfg.features.inbox) { w.human_handoff = false; if (w.lead_capture === 'after') w.lead_capture = 'off' }
  const isWidget = mode === 'widget', isPage = mode === 'page', isPreview = mode === 'preview'
  const session = isPreview ? noStore : storage('sessionStorage')
  const local = isPreview ? noStore : storage('localStorage')
  const convKey = `wa-conv-${storageKey || slug}`
  let picked = null // assistant answer selected with onAnswerClick
  const teaserKey = `wa-teaser-off-${slug}`

  ensureFont()
  const shadow = host.shadowRoot || host.attachShadow({ mode: 'open' })
  const launcherAv = avatarMarkup(w.avatar)
  const headerAv = avatarMarkup(w.headerAvatar)
  // a wide logo (fit contain, ratio over 1.25) is drawn whole as a rectangle next to the name, not in the circle;
  // a composed one (shape) fills its circle, rounded square or rectangle as it is
  const hShape = w.headerAvatar.kind === 'image' ? w.headerAvatar.shape : null
  const headerLogo = hShape ? hShape === 'wide' : w.headerAvatar.fit === 'contain' && w.headerAvatar.ratio > 1.25
  const headerClass = `avatar${headerLogo ? ` logo${hShape ? ' shaped' : w.headerAvatar.plate ? ' plate' : ''}` : hShape === 'square' ? ' sq' : ''}`
  // a composed wide logo stays within 96 px so the name keeps its room; past that it gets lower, never cropped
  const nameLen = String(w.title || '').length
  const headerW = Math.round(Math.min(hShape ? (nameLen > 40 ? 72 : 96) : 112, 36 * w.headerAvatar.ratio))
  // a long name wraps on more lines, a little smaller, and is never cut
  const nameClass = `name${nameLen > 40 ? ' xlong' : nameLen > 24 ? ' long' : ''}`
  const panelId = `wa-panel-${Math.random().toString(36).slice(2, 8)}`
  shadow.innerHTML = `<style>${styles(w, mode)}</style>
<div class="wa mode-${mode}">
  ${isPage ? '' : `
  <div class="teaser" hidden>
    <button class="teaser-msg" type="button">${esc(w.teaser_text)}</button>
    <button class="teaser-x" type="button" aria-label="Chiudi il messaggio">${ICON.closeSm}</button>
  </div>
  <button class="launcher" type="button" aria-label="Apri la chat" aria-expanded="false" aria-controls="${panelId}">
    <span class="l-face">${launcherAv}</span><span class="l-close">${ICON.chevron}</span>
  </button>`}
  <section class="panel" id="${panelId}" tabindex="-1" role="dialog" aria-label="Chat con ${esc(w.title)}" ${isPage ? '' : 'aria-hidden="true"'}>
    <header class="head">
      <span class="${headerClass}"${headerLogo ? ` style="--lw:${headerW}px;--ar:${w.headerAvatar.ratio}"` : ''}>${headerAv}</span>
      <div class="${nameClass}">${esc(w.title)}</div>
      <button class="icon cart-btn" type="button" aria-label="Carrello" hidden>${ICON.bag}<span class="cart-n" aria-hidden="true" hidden></span></button>
      <div class="menu-wrap">
        <button class="icon menu-btn" type="button" aria-label="Altre opzioni" aria-haspopup="menu" aria-expanded="false">${ICON.dots}</button>
        <div class="menu" role="menu" hidden>
          <button type="button" role="menuitem" data-act="new">Nuova chat</button>
          <button type="button" role="menuitem" data-act="end">Termina chat</button>
          ${themeMenu ? `<hr><div class="mlabel" aria-hidden="true">Tema</div>
          <button type="button" role="menuitemradio" data-theme="light">Chiaro</button>
          <button type="button" role="menuitemradio" data-theme="dark">Scuro</button>
          <button type="button" role="menuitemradio" data-theme="auto">Automatico</button>` : ''}
        </div>
      </div>
      ${isPage ? '' : `<button class="icon close" type="button" aria-label="Chiudi la chat">${ICON.close}</button>`}
    </header>
    <div class="body" role="log" aria-live="polite" aria-label="Messaggi"></div>
    <form class="composer" novalidate>
      <div class="pill">
        <div class="rec" hidden><span class="rec-dot" aria-hidden="true"></span><span class="rec-time" role="timer">0:00</span><span class="rec-hint">Registrazione: premi la freccia per inviare</span><button class="rec-cancel" type="button" aria-label="Annulla la registrazione">${ICON.closeSm}</button></div>
        <input type="text" aria-label="Scrivi un messaggio" placeholder="Scrivi un messaggio…" autocomplete="off" maxlength="2000">
        <button class="mic" type="button" aria-label="Registra un messaggio vocale" title="Messaggio vocale: premi per registrare, premi di nuovo per inviare (o tieni premuto e rilascia)" hidden>${ICON.mic}</button>
        <button class="send" type="submit" aria-label="Invia il messaggio" disabled>${ICON.send}</button>
      </div>
      <div class="vstatus" role="status" aria-live="polite" hidden></div>
    </form>
    ${w.disclaimer ? `<div class="disclaimer">${esc(w.disclaimer)}</div>` : ''}
    <div class="sheet" role="dialog" aria-modal="true" hidden></div>
  </section>
</div>`

  const $ = (s) => shadow.querySelector(s)
  const root = $('.wa'), body = $('.body'), form = $('.composer'), input = $('.pill input'), sendBtn = $('.send')
  const launcher = $('.launcher'), panel = $('.panel'), teaser = $('.teaser'), menuBtn = $('.menu-btn'), menu = $('.menu')
  const endItem = menu.querySelector('[data-act="end"]')
  const mic = $('.mic'), recBar = $('.rec'), recTime = $('.rec-time'), vstatus = $('.vstatus')
  mic.hidden = !(w.voice && (isPreview || canRecord()))

  const st = { open: false, convId: session.get(convKey), msgs: [], busy: false, leadDone: false, lead: {}, leadForm: null, started: false, epoch: 0 }
  let pollTimer = null, teaserTimer = null, lastId = null, liveFrame = 0
  let rec = null, statusTimer = 0 // voice recording in progress
  const cleanups = []
  const on = (el, ev, fn, o) => { el.addEventListener(ev, fn, o); cleanups.push(() => el.removeEventListener(ev, fn, o)) }

  const welcome = () => ({ role: 'assistant', content: w.welcome })

  // ---------------------------------------------------------------- Acquisti in chat
  // The cart lives on the server (chat function, mode 'cart'; commerce/cart.ts), found by a random code kept in this
  // browser: it survives a reload and a later visit. The assistant fills the same cart when asked in words.
  const cartStore = `wa-cart-${storageKey || slug}`
  let cartKey = local.get(cartStore)
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(cartKey || '')) {
    cartKey = (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 14)}`).replace(/[^A-Za-z0-9-]/g, '')
    local.set(cartStore, cartKey)
  }
  const sheet = $('.sheet'), cartBtn = $('.cart-btn'), cartN = $('.cart-n')
  let cartOn = !!cfg.cart && !isPreview
  let cart = null // the last cart block from the server
  let sheetView = null // { kind: 'product' | 'cart', … }
  let sheetReturn = null
  const cartApi = (op, extra = {}) => api({ mode: 'cart', client_slug: slug, cart_key: cartKey, conversation_id: st.convId, channel, origin: location.hostname, op, ...extra })
  function enableCart() { if (!cartOn && !isPreview) { cartOn = true; cartBtn.hidden = false; updateCartBtn() } }
  function updateCartBtn() {
    cartBtn.hidden = !cartOn
    const n = cart?.count || 0
    cartN.hidden = !n
    cartN.textContent = n > 99 ? '99+' : String(n)
    cartBtn.setAttribute('aria-label', n ? `Carrello, ${n} ${n === 1 ? 'articolo' : 'articoli'}` : 'Carrello, vuoto')
  }
  function setCart(c, { bump = false } = {}) {
    if (!c) return
    const before = cart?.count || 0
    cart = c
    updateCartBtn()
    if (bump && (c.count || 0) > before) { cartBtn.classList.remove('bump'); void cartBtn.offsetWidth; cartBtn.classList.add('bump') }
    if (sheetView?.kind === 'cart' && !sheetView.busy) renderCart()
  }
  async function loadCart() { if (!cartOn) return; try { const r = await cartApi('get'); if (r.cart) setCart(r.cart) } catch { /* the badge waits */ } }
  const CHANGE = {
    price: (c) => `${c.title}: il prezzo è cambiato${c.before ? ` da ${c.before}` : ''} a ${c.now}.`,
    sold_out: (c) => `${c.title} è esaurito: resta nel carrello ma non va alla cassa.`,
    gone: (c) => `${c.title} non è più in vendita ed è stato tolto.`,
  }
  const changesHtml = (list) => (list?.length ? `<div class="chg" role="status"><b>Nel frattempo è cambiato qualcosa</b><ul>${list.map((c) => `<li>${esc((CHANGE[c.kind] || (() => c.title))(c))}</li>`).join('')}</ul></div>` : '')

  function openSheet(view) {
    if (!sheetView) sheetReturn = shadow.activeElement || null
    sheetView = view
    sheet.className = `sheet ${view.kind}`
    sheet.hidden = false
    sheet.setAttribute('aria-label', view.kind === 'cart' ? 'Carrello' : 'Dettaglio del prodotto')
  }
  function closeSheet() {
    sheetView = null
    sheet.hidden = true
    sheet.innerHTML = ''
    const back = sheetReturn; sheetReturn = null
    if (back && back.isConnected) back.focus({ preventScroll: true }); else input.focus({ preventScroll: true })
  }
  // a back arrow when the sheet covers the chat, an X when it is a box over it (chat page on a computer)
  const head = (title) => `<div class="sh-head"><button class="icon sh-x b" type="button" aria-label="Torna alla chat">${ICON.back}</button><b>${esc(title)}</b>${cartOn && sheetView?.kind !== 'cart' ? `<button class="icon sh-cart" type="button" aria-label="Apri il carrello">${ICON.bag}</button>` : ''}<button class="icon sh-x c" type="button" aria-label="Chiudi">${ICON.close}</button></div>`
  const fill = (html) => { sheet.innerHTML = `<div class="sh-card">${html}</div>` }
  const focusClose = () => [...sheet.querySelectorAll('.sh-x')].find((b) => b.offsetParent)?.focus({ preventScroll: true })
  on(sheet, 'click', (e) => { if (e.target === sheet) closeSheet() }) // a click outside the box
  const wireHead = () => {
    sheet.querySelectorAll('.sh-x').forEach((b) => { b.onclick = closeSheet })
    const c = sheet.querySelector('.sh-cart'); if (c) c.onclick = () => openCart()
  }
  const loading = (title) => { fill(`${head(title)}<div class="sh-body"><div class="sh-load" role="status" aria-label="Caricamento"><i></i></div></div>`); wireHead() }

  // ---- product detail: photos, short description, size / colour / quantity, "Aggiungi al carrello"
  async function openProduct(item) {
    openSheet({ kind: 'product', id: item.id })
    loading(item.title)
    focusClose()
    let r
    try { r = await cartApi('product', { product_id: item.id }) } catch { r = null }
    if (sheetView?.kind !== 'product' || sheetView.id !== item.id) return
    if (!r?.ok || !r.product) {
      fill(`${head(item.title)}<div class="sh-body"><div class="sh-empty"><div>${r?.reason === 'not_on_sale' ? 'Questo prodotto non è più in vendita.' : 'Il negozio non risponde in questo momento. Riprova tra poco.'}</div>${item.url ? `<a class="btn-sec" href="${esc(item.url)}" target="_blank" rel="noopener">Vedi sul sito ↗</a>` : ''}</div></div>`)
      wireHead(); return
    }
    const p = r.product
    const pick = {}
    for (const o of p.options) {
      // a single buyable value is chosen already
      const ok = o.values.filter((v) => p.variants.some((x) => x.available && x.options[o.name] === v))
      if (ok.length === 1) pick[o.name] = ok[0]
    }
    sheetView = { kind: 'product', id: item.id, p, pick, qty: 1, added: null, busy: false, err: '' }
    renderProduct()
    focusClose()
  }
  const chosenVariant = (v) => (v.p.options.length ? v.p.variants.find((x) => v.p.options.every((o) => x.options[o.name] === v.pick[o.name])) : v.p.variants[0])
  const canPick = (v, name, value) => v.p.variants.some((x) => x.available && x.options[name] === value && v.p.options.every((o) => o.name === name || !v.pick[o.name] || x.options[o.name] === v.pick[o.name]))
  function renderProduct() {
    const v = sheetView, p = v.p
    const sel = chosenVariant(v)
    const shown = sel || p.variants.find((x) => x.available) || p.variants[0]
    const imgs = [...new Set([sel?.image, ...p.images].filter(Boolean))]
    const missing = p.options.filter((o) => !v.pick[o.name]).map((o) => o.name.toLowerCase())
    const gal = sheet.querySelector('.gal')?.scrollLeft || 0
    fill(`${head(p.title)}
      <div class="sh-body">
        ${imgs.length ? `<div class="pd-media"><div class="gal" tabindex="0" aria-label="Foto del prodotto">${imgs.map((u, i) => `<img src="${esc(u)}" alt="${esc(i ? `${p.title}, foto ${i + 1}` : p.alt || p.title)}" ${i ? 'loading="lazy"' : ''} decoding="async" referrerpolicy="no-referrer">`).join('')}</div>${imgs.length > 1 ? `<div class="gal-dots" aria-hidden="true">${imgs.map((_, i) => `<i class="${i ? '' : 'on'}"></i>`).join('')}</div>` : ''}</div>` : ''}
        <div class="sh-pad">
          <h3 class="pd-t">${esc(p.title)}</h3>
          <div class="pd-pr"><b>${esc(shown?.price || '')}</b>${shown?.was ? `<s>${esc(shown.was)}</s>` : ''}</div>
          ${p.description ? `<p class="pd-d">${esc(p.description)}</p>` : ''}
          ${p.options.map((o) => `<fieldset class="pd-o"><legend>${esc(o.name)}${v.pick[o.name] ? `: <b>${esc(v.pick[o.name])}</b>` : ''}</legend><div class="chips">${o.values.map((val) => {
            const ok = canPick(v, o.name, val)
            return `<button type="button" data-o="${esc(o.name)}" data-v="${esc(val)}" aria-pressed="${v.pick[o.name] === val}" ${ok ? '' : `disabled aria-label="${esc(val)}, esaurito"`}>${esc(val)}</button>`
          }).join('')}</div></fieldset>`).join('')}
          <div class="pd-q"><span>Quantità</span><div class="qty" role="group" aria-label="Quantità"><button type="button" class="q-" aria-label="Uno in meno" ${v.qty <= 1 ? 'disabled' : ''}>${ICON.minus}</button><span aria-live="polite">${v.qty}</span><button type="button" class="q+" aria-label="Uno in più" ${v.qty >= 99 ? 'disabled' : ''}>${ICON.plus}</button></div></div>
          ${p.url ? `<a class="pd-link" href="${esc(p.url)}" target="_blank" rel="noopener">Vedi sul sito ↗</a>` : ''}
        </div>
      </div>
      <div class="sh-foot">${v.added
        ? `<div class="sh-msg ok" role="status">Aggiunto al carrello</div><div class="sh-row"><button type="button" class="btn-sec k-more">Continua a guardare</button><button type="button" class="btn-pri k-cart">Vai al carrello</button></div>`
        : `${v.err ? `<div class="sh-msg" role="alert">${esc(v.err)}</div>` : ''}<button type="button" class="btn-pri k-add" ${!sel || !sel.available || v.busy ? 'disabled' : ''}>${v.busy ? 'Aggiungo…' : !sel ? `Scegli ${esc(missing.join(' e '))}` : !sel.available ? 'Esaurito' : `Aggiungi al carrello · ${esc(sel.price)}`}</button>`}</div>`)
    wireHead()
    const g = sheet.querySelector('.gal')
    if (g) {
      g.scrollLeft = gal
      const dots = sheet.querySelectorAll('.gal-dots i')
      g.addEventListener('scroll', () => { const i = Math.round(g.scrollLeft / Math.max(g.clientWidth, 1)); dots.forEach((d, k) => d.classList.toggle('on', k === i)) }, { passive: true })
    }
    sheet.querySelectorAll('.chips button').forEach((b) => {
      b.onclick = () => {
        const name = b.dataset.o, val = b.dataset.v
        v.pick[name] = v.pick[name] === val ? undefined : val
        // a choice that no longer fits the others is cleared
        for (const o of p.options) if (o.name !== name && v.pick[o.name] && !canPick(v, o.name, v.pick[o.name])) v.pick[o.name] = undefined
        v.err = ''
        renderProduct()
        sheet.querySelector(`.chips button[data-o="${CSS.escape(name)}"][data-v="${CSS.escape(val)}"]`)?.focus({ preventScroll: true })
      }
    })
    const minus = sheet.querySelector('.q-'), plus = sheet.querySelector('[class="q+"]')
    if (minus) minus.onclick = () => { v.qty = Math.max(1, v.qty - 1); renderProduct(); sheet.querySelector('.q-')?.focus({ preventScroll: true }) }
    if (plus) plus.onclick = () => { v.qty = Math.min(99, v.qty + 1); renderProduct(); sheet.querySelector('[class="q+"]')?.focus({ preventScroll: true }) }
    const add = sheet.querySelector('.k-add')
    if (add) add.onclick = async () => {
      const chosen = chosenVariant(v)
      if (!chosen?.available || v.busy) return
      v.busy = true; renderProduct()
      try {
        const r = await cartApi('add', { product_id: p.id, variant_id: chosen.id, qty: v.qty })
        if (sheetView !== v) return
        if (r.ok) { v.added = true; setCart(r.cart, { bump: true }) }
        else v.err = r.reason === 'sold_out' ? 'Questa variante è appena finita: scegline un’altra.' : r.reason === 'full' ? 'Il carrello è pieno: vai alla cassa o togli qualcosa.' : 'Non è stato possibile aggiungerlo. Riprova tra poco.'
      } catch { if (sheetView === v) v.err = 'Non è stato possibile aggiungerlo. Riprova tra poco.' }
      v.busy = false
      if (sheetView === v) { renderProduct(); sheet.querySelector('.k-cart, .k-add')?.focus({ preventScroll: true }) }
    }
    const more = sheet.querySelector('.k-more'); if (more) more.onclick = closeSheet
    const goCart = sheet.querySelector('.k-cart'); if (goCart) goCart.onclick = () => openCart()
  }

  async function quickAdd(p, btn) {
    if (btn.disabled) return
    btn.disabled = true; btn.textContent = 'Aggiungo…'
    let r = null
    try { r = await cartApi('add', { product_id: p.id, qty: 1 }) } catch { r = null }
    if (r?.ok) {
      setCart(r.cart, { bump: true })
      btn.textContent = 'Aggiunto ✓'
      setTimeout(() => { if (btn.isConnected) { btn.textContent = 'Compra'; btn.disabled = false } }, 1600)
      return
    }
    btn.textContent = 'Compra'; btn.disabled = false
    if (r?.reason === 'missing_options' || r?.reason === 'sold_out' || r?.reason === 'no_variant') openProduct(p)
    else { btn.textContent = 'Riprova'; setTimeout(() => { if (btn.isConnected) btn.textContent = 'Compra' }, 2000) }
  }

  // ---------------------------------------------------------------- Stato degli ordini
  const orderApi = (op, extra = {}) => api({ mode: 'order', client_slug: slug, conversation_id: st.convId, channel, origin: location.hostname, op, ...extra })
  const LOCK = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>'
  const ORDER_ERR = {
    invalid: 'Controlla l’email e il numero d’ordine.',
    too_many: 'Troppi tentativi. Riprova più tardi o contatta il negozio.',
    email_off: 'Al momento non possiamo mandare il codice: contatta il negozio.',
    unavailable: 'Il negozio non risponde in questo momento. Riprova tra poco.',
    wrong: 'Il codice non è giusto o è scaduto.',
  }
  function orderForm(blk) {
    const s = blk._st || (blk._st = { step: 'start', email: '', number: '', code: '', err: '', busy: false })
    const f = document.createElement('form')
    if (s.step === 'done') { f.className = 'bord done'; f.textContent = 'Ordine verificato'; return f }
    f.className = 'bord'
    f.noValidate = true
    const uid = Math.random().toString(36).slice(2, 8)
    if (s.step === 'start') {
      f.innerHTML = `<div class="t">${LOCK}Verifica il tuo ordine</div>
        <p>Inserisci l’email usata per l’ordine e il numero d’ordine: ti mandiamo un codice per vedere lo stato.</p>
        <label for="oe-${uid}">Email</label><input id="oe-${uid}" name="email" type="email" autocomplete="email" inputmode="email" maxlength="254" required value="${esc(s.email)}">
        <label for="on-${uid}">Numero d’ordine</label><input id="on-${uid}" name="number" autocomplete="off" maxlength="30" placeholder="es. #1001" required value="${esc(s.number)}">
        ${s.err ? `<div class="err" role="alert">${esc(s.err)}</div>` : ''}
        <button class="pri" type="submit" ${s.busy ? 'disabled' : ''}>${s.busy ? 'Invio…' : 'Mandami il codice'}</button>
        <div class="sm">Questi dati servono solo per la verifica e non li legge l’assistente.</div>`
      f.querySelector('[name=email]').oninput = (e) => { s.email = e.target.value }
      f.querySelector('[name=number]').oninput = (e) => { s.number = e.target.value }
      f.onsubmit = async (e) => {
        e.preventDefault()
        if (s.busy) return
        s.email = s.email.trim(); s.number = s.number.trim()
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s.email) || !s.number) { s.err = ORDER_ERR.invalid; paint(); return }
        s.busy = true; s.err = ''; paint()
        let r = null
        try { r = await orderApi('start', { email: s.email, number: s.number }) } catch (x) { r = { ok: false, reason: x?.status === 429 ? 'too_many' : 'unavailable' } }
        s.busy = false
        if (r?.ok) { s.step = 'code'; s.check = r.check_id; s.code = '' } else s.err = ORDER_ERR[r?.reason] || ORDER_ERR.unavailable
        paint()
        shadow.querySelector('.bord input.code')?.focus({ preventScroll: true })
      }
    } else {
      f.innerHTML = `<div class="t">${LOCK}Inserisci il codice</div>
        <p>Se i dati corrispondono a un ordine, abbiamo mandato un codice di 6 cifre a <b>${esc(s.email)}</b>. Scade tra 10 minuti.</p>
        <label for="oc-${uid}">Codice</label><input id="oc-${uid}" class="code" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" required value="${esc(s.code)}">
        ${s.err ? `<div class="err" role="alert">${esc(s.err)}</div>` : ''}
        <button class="pri" type="submit" ${s.busy ? 'disabled' : ''}>${s.busy ? 'Controllo…' : 'Mostra l’ordine'}</button>
        <button class="lnk" type="button">Non è arrivato? Controlla i dati</button>`
      f.querySelector('[name=code]').oninput = (e) => { s.code = e.target.value.replace(/\D/g, '').slice(0, 6); e.target.value = s.code }
      f.querySelector('.lnk').onclick = () => { s.step = 'start'; s.err = ''; paint() }
      f.onsubmit = async (e) => {
        e.preventDefault()
        if (s.busy || s.code.length !== 6) { if (s.code.length !== 6) { s.err = 'Il codice ha 6 cifre.'; paint() } return }
        s.busy = true; s.err = ''; paint()
        let r = null
        try { r = await orderApi('verify', { check_id: s.check, code: s.code }) } catch (x) { r = { ok: false, reason: x?.status === 429 ? 'too_many' : 'unavailable' } }
        s.busy = false
        if (r?.ok && r.message) {
          s.step = 'done'; s.email = ''; s.number = ''; s.code = ''
          if (r.message.id) lastId = r.message.id
          st.msgs.push({ role: 'assistant', id: r.message.id, content: r.message.content || '', blocks: r.message.blocks || null, fresh: true })
        } else {
          s.err = ORDER_ERR[r?.reason] || ORDER_ERR.unavailable
          if (r?.reason === 'too_many') { s.step = 'start'; s.code = '' }
        }
        paint()
      }
    }
    return f
  }
  function orderRef(blk) {
    const d = document.createElement('div')
    if (blk._reverify) return orderForm(blk._form || (blk._form = { type: 'order_form' }))
    if (!blk._card && !blk._loading && !blk._gone) {
      blk._loading = true
      orderApi('card', { check_id: blk.check_id }).then((r) => {
        blk._loading = false
        if (r?.ok && r.card) blk._card = r.card; else blk._gone = r?.reason || 'expired'
        paint()
      }).catch(() => { blk._loading = false; blk._gone = 'unavailable'; paint() })
    }
    if (blk._gone) {
      d.className = 'bord'
      d.innerHTML = `<p>${blk._gone === 'expired' ? 'Per proteggere i tuoi dati l’ordine resta visibile solo per poco tempo dopo la verifica.' : 'Il negozio non risponde in questo momento.'}</p>`
      const again = document.createElement('button')
      again.type = 'button'; again.className = 'lnk'
      again.textContent = blk._gone === 'expired' ? 'Verifica di nuovo' : 'Riprova'
      again.onclick = () => { if (blk._gone === 'expired') blk._reverify = true; blk._gone = null; paint() }
      d.appendChild(again)
      return d
    }
    const c = blk._card
    if (!c) { d.className = 'bord'; d.innerHTML = '<p>Carico l’ordine…</p>'; return d }
    d.className = 'ocard'
    d.innerHTML = `<div class="oh"><span class="os ${esc(c.status_key)}">${esc(c.status)}</span><div class="on">${esc(c.title)}</div><div class="od">${esc(c.detail || '')}</div><div class="om">${esc(c.date)}</div></div>
      <ul aria-label="Prodotti dell’ordine">${(c.lines || []).map((l) => `<li><div class="ph">${l.image ? `<img src="${esc(l.image)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">` : ''}</div><div><div>${esc(l.title)}</div>${l.variant ? `<div class="vr">${esc(l.variant)}</div>` : ''}</div><div class="q">× ${l.qty}</div></li>`).join('')}</ul>
      <dl>${c.total ? `<dt>${esc(c.total_label)}</dt><dd>${esc(c.total)}</dd>` : ''}${c.carrier ? `<dt>${esc(c.carrier_label)}</dt><dd>${esc(c.carrier)}</dd>` : ''}${c.eta ? `<dt>${esc(c.eta_label)}</dt><dd>${esc(c.eta)}</dd>` : ''}</dl>
      ${c.track_url && /^https:\/\//.test(c.track_url) ? `<a class="go" href="${esc(c.track_url)}" target="_blank" rel="noopener">${esc(c.track_label)} ↗</a>` : ''}`
    return d
  }

  // ---- the cart: quantities, remove, total, "Vai alla cassa" (prices read again first)
  async function openCart() {
    openSheet({ kind: 'cart', busy: true, changes: [], err: '' })
    const v = sheetView
    if (!cart) loading('Il tuo carrello'); else renderCart()
    focusClose()
    try {
      const r = await cartApi('get', { fresh: true })
      if (sheetView !== v) return
      v.busy = false; v.changes = r.changes || []
      if (r.cart) setCart(r.cart)
      if (!r.ok) v.err = 'Il negozio non risponde: i prezzi potrebbero non essere aggiornati.'
    } catch { if (sheetView === v) { v.busy = false; v.err = 'Il negozio non risponde: riprova tra poco.' } }
    if (sheetView === v) renderCart()
  }
  function renderCart() {
    const v = sheetView
    const c = cart || { items: [], count: 0, total: '', note: 'Spedizione e tasse si calcolano alla cassa.', title: 'Il tuo carrello' }
    const title = c.title || 'Il tuo carrello'
    if (!c.items.length) {
      fill(`${head(title)}<div class="sh-body">${changesHtml(v.changes)}<div class="sh-empty">${ICON.bagLg}<div>Il carrello è vuoto.<br>Chiedi all’assistente un consiglio o scegli un prodotto dalle schede.</div><button type="button" class="btn-sec k-back">Torna alla chat</button></div></div>`)
      wireHead(); sheet.querySelector('.k-back').onclick = closeSheet
      return
    }
    const buy = c.items.some((l) => l.available)
    fill(`${head(`${title} (${c.count})`)}
      <div class="sh-body">${changesHtml(v.changes)}
        <ul style="list-style:none;margin:0;padding:0" aria-label="Prodotti nel carrello">${c.items.map((l) => `
          <li class="cl${l.available ? '' : ' out'}" data-id="${esc(l.id)}">
            <div class="ph">${l.image ? `<img src="${esc(l.image)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">` : ''}</div>
            <div><div class="nm">${esc(l.title)}</div>${l.variant ? `<div class="vr">${esc(l.variant)}</div>` : ''}<div class="vr">${esc(l.price)} cad.</div>
              ${l.available ? `<div class="ctl"><div class="qty sm" role="group" aria-label="Quantità di ${esc(l.title)}"><button type="button" data-q="-1" aria-label="Uno in meno" ${v.busy ? 'disabled' : ''}>${ICON.minus}</button><span>${l.qty}</span><button type="button" data-q="1" aria-label="Uno in più" ${l.qty >= 99 || v.busy ? 'disabled' : ''}>${ICON.plus}</button></div><button type="button" class="rm" ${v.busy ? 'disabled' : ''}>Togli</button></div>`
                : `<span class="tag">${esc(c.out || 'Esaurito')}</span> <button type="button" class="rm" ${v.busy ? 'disabled' : ''}>Togli</button>`}
            </div>
            <div class="lt">${l.available ? esc(l.total) : ''}</div>
          </li>`).join('')}</ul>
      </div>
      <div class="sh-foot">
        ${v.err ? `<div class="sh-msg" role="alert">${esc(v.err)}</div>` : ''}
        <div class="tot"><span>Totale</span><b>${esc(c.total || '—')}</b></div>
        <div class="tot-n">${esc(c.note || '')}</div>
        ${v.url ? `<a class="btn-pri" href="${esc(v.url)}" target="_blank" rel="noopener">Apri la cassa ↗</a>` : `<button type="button" class="btn-pri k-pay" ${!buy || v.busy ? 'disabled' : ''}>${v.paying ? 'Controllo i prezzi…' : `${esc(c.button || 'Vai alla cassa')}`}</button>`}
        <div class="sh-msg">Paghi sulla cassa del negozio: carte e indirizzi non passano dalla chat.</div>
      </div>`)
    wireHead()
    sheet.querySelectorAll('.cl').forEach((li) => {
      const id = li.dataset.id
      const line = c.items.find((l) => l.id === id)
      li.querySelectorAll('[data-q]').forEach((b) => { b.onclick = () => changeQty(id, line.qty + Number(b.dataset.q)) })
      const rm = li.querySelector('.rm'); if (rm) rm.onclick = () => changeQty(id, 0)
    })
    const pay = sheet.querySelector('.k-pay'); if (pay) pay.onclick = payNow
  }
  async function changeQty(id, qty) {
    const v = sheetView
    if (!v || v.busy) return
    v.busy = true; v.url = null; v.err = ''; renderCart()
    try {
      const r = await cartApi('set', { variant_id: id, qty })
      if (r.cart) setCart(r.cart)
      if (!r.ok && r.reason !== 'not_in_cart') v.err = 'Non è stato possibile cambiarlo. Riprova.'
    } catch { v.err = 'Non è stato possibile cambiarlo. Riprova.' }
    v.busy = false
    if (sheetView === v) { renderCart(); sheet.querySelector(`.cl[data-id="${CSS.escape(id)}"] [data-q]`)?.focus({ preventScroll: true }) }
  }
  async function payNow() {
    const v = sheetView
    if (!v || v.busy) return
    // the new tab is opened now, while the tap counts as the visitor's own (phones block it after a wait)
    let win = null
    try { win = window.open('', '_blank') } catch { win = null }
    if (win) { try { win.opener = null; win.document.title = 'Cassa'; win.document.body.innerHTML = '<p style="font:16px system-ui,sans-serif;padding:32px;color:#444">Preparo la cassa…</p>' } catch { /* other origin */ } }
    v.busy = true; v.paying = true; v.err = ''; renderCart()
    let r = null
    try { r = await cartApi('checkout') } catch { r = null }
    v.busy = false; v.paying = false
    if (r?.cart) setCart(r.cart)
    if (r?.ok && r.checkout_url) {
      if (win) { win.location.href = r.checkout_url; v.url = null } else v.url = r.checkout_url // blocked: a real link to tap
      v.changes = []
    } else {
      win?.close()
      if (r?.reason === 'changed') { v.changes = r.changes || []; v.err = 'Controlla le modifiche, poi premi di nuovo «Vai alla cassa».' }
      else if (r?.reason === 'nothing_available') { v.changes = r.changes || []; v.err = 'Nessun prodotto del carrello si può comprare adesso.' }
      else if (r?.reason === 'empty') v.err = ''
      else v.err = 'Il negozio non risponde in questo momento. Riprova tra poco.'
    }
    if (sheetView === v) renderCart()
  }
  on(cartBtn, 'click', () => openCart())
  updateCartBtn()
  if (cartOn) loadCart()

  // ---------------------------------------------------------------- theme
  // page mode: the standalone page owns the document theme (visitor choice or client default), the chat follows it
  const themeMode = forcedTheme || (isPage ? 'auto' : w.theme)
  function applyTheme() { root.classList.toggle('dark', themeMode === 'dark' || (themeMode === 'auto' && hostIsDark())) }
  applyTheme()
  if (themeMode === 'auto') {
    // check again once the host's own colour transition (if any) has finished
    let settle = null
    const recheck = () => { applyTheme(); clearTimeout(settle); settle = setTimeout(applyTheme, 450) }
    cleanups.push(() => clearTimeout(settle))
    const mo = new MutationObserver(recheck)
    for (const el of [document.documentElement, document.body]) if (el) mo.observe(el, { attributes: true, attributeFilter: ['class', 'style', ...THEME_ATTRS] })
    cleanups.push(() => mo.disconnect())
    const mq = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null
    if (mq?.addEventListener) { mq.addEventListener('change', recheck); cleanups.push(() => mq.removeEventListener('change', recheck)) }
    on(window, 'sardesk-theme', recheck)
    if (document.readyState !== 'complete') on(window, 'load', recheck, { once: true })
  }

  // ---------------------------------------------------------------- open / close
  function setOpen(v, { focus = true } = {}) {
    if (isPage) return
    st.open = v
    root.classList.toggle('is-open', v)
    launcher.setAttribute('aria-expanded', String(v))
    launcher.setAttribute('aria-label', v ? 'Chiudi la chat' : 'Apri la chat')
    panel.setAttribute('aria-hidden', String(!v))
    closeMenu()
    if (v) {
      hideTeaser()
      if (!st.started) start()
      if (focus) setTimeout(() => (input.disabled ? body.querySelector('.lead input') || panel : input).focus({ preventScroll: true }), 60)
    } else {
      cancelRec()
      if (focus && shadow.activeElement && panel.contains(shadow.activeElement)) launcher.focus()
    }
  }

  // ---------------------------------------------------------------- preview bubble (teaser)
  function showTeaser() { if (teaser && !st.open && w.teaser_text) teaser.hidden = false }
  function hideTeaser() { if (teaser) teaser.hidden = true; clearTimeout(teaserTimer) }
  if (teaser && w.teaser_text && w.teaser_delay > 0) {
    if (isPreview) { if (preview === 'closed') showTeaser() }
    else if (!local.get(teaserKey)) teaserTimer = setTimeout(showTeaser, w.teaser_delay * 1000)
  }

  // ---------------------------------------------------------------- menu
  function openMenu() {
    endItem.disabled = !st.convId
    if (themeMenu) { const cur = themeMenu.get(); menu.querySelectorAll('[data-theme]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.theme === cur))) }
    menu.hidden = false; menuBtn.setAttribute('aria-expanded', 'true'); (menu.querySelector('button:not(:disabled)') || menuBtn).focus() }
  function closeMenu() { if (!menu.hidden) { menu.hidden = true; menuBtn.setAttribute('aria-expanded', 'false') } }

  // ---------------------------------------------------------------- conversation
  /** Stops a reply still being streamed (new chat, "Termina chat", widget removed). */
  function abortStream() {
    if (st.streaming && typeof st.streaming.abort === 'function') { try { st.streaming.abort() } catch { /* ignore */ } }
    st.streaming = null
    body.removeAttribute('aria-busy')
  }

  function resetConv() {
    cancelRec()
    abortStream()
    st.epoch++
    st.convId = null; lastId = null; clearInterval(pollTimer); stopLive()
    session.del(convKey)
  }

  function restart() {
    resetConv()
    st.busy = false; st.msgs = [welcome()]; st.leadForm = null
    paint(); updateComposer(); input.value = ''; updateSend()
    if (!isPage || st.open) input.focus({ preventScroll: true })
  }

  async function start() {
    st.started = true
    if (st.convId && !isPreview) {
      // saved conversation (page reloaded): show the full transcript and poll from its last message
      st.busy = true; paint()
      const epoch = st.epoch
      try {
        const h = await api({ mode: 'history', client_slug: slug, conversation_id: st.convId })
        if (epoch !== st.epoch) return
        const hist = h.messages || []
        for (const x of hist) for (const blk of x.blocks || []) blk._seen = true // the cart in the header comes from the server
        st.msgs = [welcome(), ...hist]
        lastId = hist.length ? hist[hist.length - 1].id : null
        st.leadDone = true; st.busy = false
        paint(); updateComposer(); startPolling()
        return
      } catch { if (epoch !== st.epoch) return; resetConv() }
      st.busy = false
    }
    if (w.lead_capture === 'before' && !st.leadDone) {
      st.leadForm = { intro: w.human_handoff ? 'Prima di iniziare, lasciaci i tuoi dati così possiamo ricontattarti se serve.' : 'Prima di iniziare, lasciaci nome ed email.', done: () => { st.msgs.push(welcome()) } }
    } else st.msgs.push(welcome())
    paint(); updateComposer()
  }

  /** `voice` = { data (base64), mime, seconds }: the visitor's bubble shows the recording, then its transcription. */
  async function send(text, voice) {
    const content = voice ? '' : String(text ?? input.value).trim()
    if ((!content && !voice) || st.busy || st.streaming || st.leadForm) return
    if (!voice) { input.value = ''; updateSend() }
    st.busy = true
    const um = voice
      ? { role: 'user', content: `🎤 ${fmtDur(voice.seconds)}`, note: 'Invio e trascrizione del vocale…', fresh: true }
      : { role: 'user', content, fresh: true }
    st.msgs.push(um)
    updateSend()
    paint()
    let heard = !voice, timedOut = false
    const heardVoice = (d) => {
      if (heard || !d?.text) return
      heard = true
      um.content = d.text
      um.note = `Messaggio vocale · ${fmtDur(d.seconds || voice.seconds)}`
      paint()
    }
    const epoch = st.epoch
    const prevConv = st.convId
    // the reply grows as the model writes it: the typing dots stay until the first words arrive
    const m = { role: 'assistant', content: '', fresh: true, live: true }
    let shown = false
    const show = () => { if (shown) return; shown = true; st.busy = false; st.msgs.push(m); paint() }
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null
    st.streaming = ctrl || true
    body.setAttribute('aria-busy', 'true') // screen readers read the reply once, when complete
    const req = { mode: 'message', client_slug: slug, conversation_id: st.convId, channel, page_url: location.href, origin: location.hostname, lead: st.leadDone ? st.lead : undefined, cart_key: cartKey,
      ...(voice ? { audio: { data: voice.data, mime: voice.mime, seconds: Math.round(voice.seconds * 10) / 10 } } : { content }) }
    // slow connection: if the voice message has not been transcribed after 45 s, give up with a clear message
    const slow = voice ? setTimeout(() => { if (!heard && epoch === st.epoch) { timedOut = true; ctrl?.abort() } }, 45000) : 0
    try {
      const r = api.stream
        ? await api.stream(req, {
          signal: ctrl?.signal,
          onTranscript: (d) => { if (epoch === st.epoch) heardVoice(d) },
          onMeta: (d) => { if (epoch === st.epoch && d.conversation_id && !st.convId) { st.convId = d.conversation_id; session.set(convKey, st.convId) } },
          onDelta: (t) => { if (epoch !== st.epoch || !t) return; m.content += t; if (!shown) show(); else renderLive(m) },
        })
        : await api(req)
      if (epoch !== st.epoch) return
      if (voice) heardVoice({ text: r.transcript, seconds: r.audio_seconds })
      if (r.conversation_id && r.conversation_id !== prevConv) {
        st.convId = r.conversation_id; lastId = r.message_id || null
        session.set(convKey, st.convId); startPolling()
      }
      stopLive()
      m.content = r.content || m.content
      m.id = r.message_id
      m.blocks = Array.isArray(r.blocks) && r.blocks.length ? r.blocks : null
      m.live = false
      // a "sì" / "no" written instead of pressing the button, or a newer request: earlier confirm boxes follow
      const fresh = new Set((m.blocks || []).filter((x) => x.type === 'confirm').map((x) => x.run_id))
      for (const x of st.msgs) for (const blk of x.blocks || []) {
        if (blk.type !== 'confirm' || blk.status !== 'pending' || fresh.has(blk.run_id)) continue
        if (r.action?.run_id === blk.run_id) { blk.status = r.action.status === 'running' ? 'pending' : r.action.status; if (r.action.after) blk.after = r.action.after }
        else if (fresh.size) blk.status = 'expired'
      }
      if (r.interrupted) m.note = 'La risposta si è interrotta: puoi chiedere di nuovo.'
      show()
      if (w.lead_capture === 'after' && !st.leadDone && st.msgs.filter((x) => x.role === 'user').length === 1) {
        st.leadForm = { intro: 'Vuoi lasciarci i tuoi dati? Così possiamo ricontattarti se serve.', done: () => {} }
      }
      paint()
    } catch (e) {
      if (epoch !== st.epoch || (e?.name === 'AbortError' && !timedOut)) return
      stopLive()
      st.busy = false
      if (voice && !heard) {
        // nothing was transcribed: the bubble says so, the error explains why
        um.note = 'Vocale non inviato'
        if (shown) st.msgs.splice(st.msgs.indexOf(m), 1)
        const why = timedOut || e?.name === 'AbortError' ? 'La connessione è troppo lenta: il messaggio vocale non è arrivato. Riprova o scrivi la domanda.'
          : e?.status === 429 || e?.status === 413 ? e.message
            : `Il messaggio vocale non è stato trascritto (${e.message}). Riprova o scrivi la domanda.`
        st.msgs.push({ role: 'assistant', content: why, fresh: true })
        paint()
        return
      }
      if (shown && m.content.trim()) {
        // connection or model stopped half way: keep what was already read
        m.live = false
        m.note = 'La risposta si è interrotta: puoi chiedere di nuovo.'
      } else {
        if (shown) st.msgs.splice(st.msgs.indexOf(m), 1)
        st.msgs.push({ role: 'assistant', content: `Si è verificato un errore: ${e.message}`, fresh: true })
      }
      paint()
    } finally {
      clearTimeout(slow)
      if (epoch === st.epoch) {
        st.streaming = null; body.removeAttribute('aria-busy')
        if (m.blocks) paint() // its buttons were drawn while the reply was still arriving: now they can be pressed
        updateComposer()
      }
    }
  }

  // ---------------------------------------------------------------- voice messages
  function showStatus(text) {
    clearTimeout(statusTimer)
    vstatus.textContent = text || ''
    vstatus.hidden = !text
    if (text) statusTimer = setTimeout(() => { vstatus.hidden = true }, 8000)
  }
  function showRec(on) {
    recBar.hidden = !on
    input.hidden = on
    sendBtn.hidden = on
    mic.classList.toggle('on', on)
    mic.innerHTML = on ? ICON.send : ICON.mic
    mic.setAttribute('aria-label', on ? 'Invia il messaggio vocale' : 'Registra un messaggio vocale')
  }
  function tickRec() {
    if (!rec || rec.state !== 'rec') return
    const s = (Date.now() - rec.t0) / 1000
    recTime.textContent = `${fmtDur(s)} / ${fmtDur(w.voiceMax)}`
    if (s >= w.voiceMax) finishRec(true)
  }
  async function startRec() {
    if (rec || st.busy || st.streaming || st.leadForm) return
    if (isPreview) return showStatus('Anteprima: la registrazione funziona nel widget sul sito.')
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return showStatus('Sei offline: controlla la connessione e riprova.')
    showStatus('')
    const me = { state: 'starting' }
    rec = me
    let stream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
    } catch (e) {
      if (rec === me) rec = null
      return showStatus(micError(e))
    }
    if (rec !== me) { stream.getTracks().forEach((t) => t.stop()); return } // cancelled while asking for permission
    const type = pickRecordType()
    let mr
    try { mr = new MediaRecorder(stream, { ...(type ? { mimeType: type } : {}), audioBitsPerSecond: 32000 }) } catch {
      try { mr = new MediaRecorder(stream) } catch {
        stream.getTracks().forEach((t) => t.stop()); rec = null
        return showStatus('Questo browser non riesce a registrare l’audio: scrivi il messaggio.')
      }
    }
    const chunks = []
    mr.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data) }
    Object.assign(me, { state: 'rec', mr, stream, chunks, type: mr.mimeType || type || 'audio/webm', t0: Date.now(), timer: setInterval(tickRec, 250) })
    try { mr.start(1000) } catch { stream.getTracks().forEach((t) => t.stop()); clearInterval(me.timer); rec = null; return showStatus('Registrazione non riuscita: scrivi il messaggio.') }
    showRec(true); tickRec()
  }
  /** Stops the recording; `sendIt` → transcribed and sent, otherwise discarded. The microphone is always released. */
  function finishRec(sendIt) {
    const r = rec
    if (!r) return
    rec = null
    if (r.state !== 'rec') { showRec(false); return } // still asking for permission: startRec releases the stream
    clearInterval(r.timer)
    showRec(false)
    const seconds = Math.min(w.voiceMax, (Date.now() - r.t0) / 1000)
    const release = () => r.stream.getTracks().forEach((t) => t.stop())
    r.mr.onstop = async () => {
      release()
      if (!sendIt) return
      if (seconds < 0.8) return showStatus('Registrazione troppo breve: premi il microfono, parla e premi di nuovo per inviare.')
      try {
        const data = await blobToBase64(new Blob(r.chunks, { type: r.type }))
        if (!data) return showStatus('Registrazione vuota: riprova.')
        send(null, { data, mime: r.type, seconds })
      } catch (e) { showStatus(e.message) }
    }
    try { r.mr.stop() } catch { release() }
    if (!isPage || st.open) mic.focus({ preventScroll: true })
  }
  function cancelRec() { if (rec) finishRec(false) }

  /** Repaints only the growing bubble, at most once per frame; follows the text only if the visitor is at the bottom. */
  function renderLive(m) {
    if (liveFrame) return
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (f) => setTimeout(f, 16)
    liveFrame = raf(() => {
      liveFrame = 0
      if (!m.el || !m.live) return
      const nearBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 80
      m.el.innerHTML = renderText(safePartial(m.content))
      if (nearBottom) body.scrollTop = body.scrollHeight
    })
  }
  function stopLive() {
    if (liveFrame) { (typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame : clearTimeout)(liveFrame); liveFrame = 0 }
  }

  function paint() {
    body.innerHTML = ''
    for (const m of st.msgs) {
      const row = document.createElement('div')
      const bot = m.role !== 'user'
      row.className = `row ${bot ? 'bot' : 'user'}${m.fresh ? ' fresh' : ''}`
      m.fresh = false
      // optional profile image next to the assistant's messages (not next to operator replies)
      let wrap = row
      if (bot && w.botAvatar && m.role === 'assistant') {
        row.classList.add('with-av')
        row.insertAdjacentHTML('beforeend', `<span class="mini-av" aria-hidden="true">${headerAv}</span>`)
        wrap = document.createElement('div'); wrap.className = 'stack'; row.appendChild(wrap)
      }
      if (m.role === 'human') wrap.insertAdjacentHTML('beforeend', '<div class="who">Operatore</div>')
      const b = document.createElement('div')
      b.className = m.live ? 'bubble live' : 'bubble'
      b.innerHTML = renderText(m.live ? safePartial(m.content) : m.content)
      m.el = b
      if (onAnswerClick && m.role === 'assistant' && m.id && !m.live) {
        b.classList.add('pick')
        if (picked === m.id) b.classList.add('picked')
        b.tabIndex = 0
        b.setAttribute('role', 'button')
        b.setAttribute('aria-pressed', String(picked === m.id))
        b.setAttribute('aria-label', picked === m.id ? 'Nascondi il percorso di questa risposta' : 'Mostra il percorso di questa risposta')
        const toggle = () => { picked = picked === m.id ? null : m.id; onAnswerClick(picked); paint() }
        b.addEventListener('click', (e) => { if (!e.target.closest('a')) toggle() })
        b.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && !e.target.closest('a')) { e.preventDefault(); toggle() } })
      }
      // an answer made only of a summary (its words were all about buttons) shows just the summary
      if (String(m.content || '').trim() || m.live || !(Array.isArray(m.blocks) && m.blocks.length)) wrap.appendChild(b)
      if (m.note) wrap.insertAdjacentHTML('beforeend', `<div class="note">${esc(m.note)}</div>`)
      if (m.role === 'assistant' && !m.live && Array.isArray(m.blocks) && m.blocks.length) {
        if (m.blocks.some((x) => ['products', 'cart', 'order_form', 'order_ref'].includes(x.type))) row.classList.add('wide')
        // the newest cart the assistant changed in words is the cart in the header
        for (const x of m.blocks) if (x.type === 'cart' && !x._seen) { x._seen = true; if (m !== st.msgs[0]) setCart(x, { bump: true }) }
        const bx = renderBlocks(m, m === lastBot())
        if (bx.childElementCount) wrap.appendChild(bx)
      }
      if (m.role === 'assistant' && m.id && !m.live) {
        const fb = document.createElement('div')
        fb.className = 'fb'
        fb.innerHTML = `<button type="button" data-v="1" aria-label="Risposta utile" aria-pressed="${m.feedback === 1}" class="${m.feedback === 1 ? 'on' : ''}">${ICON.up}</button>` +
          `<button type="button" data-v="-1" aria-label="Risposta non utile" aria-pressed="${m.feedback === -1}" class="${m.feedback === -1 ? 'on' : ''}">${ICON.down}</button>`
        fb.querySelectorAll('button').forEach((btn) => (btn.onclick = async () => {
          m.feedback = Number(btn.dataset.v); paint()
          try { await api({ mode: 'feedback', message_id: m.id, value: m.feedback }) } catch { /* ignore */ }
        }))
        wrap.appendChild(fb)
        row.classList.add('has-fb')
      }
      body.appendChild(row)
    }
    if (st.msgs.length === 1 && !st.busy && !st.leadForm && w.suggestions.length) {
      const s = document.createElement('div'); s.className = 'sug'
      for (const q of w.suggestions) { const b = document.createElement('button'); b.type = 'button'; b.textContent = q; b.onclick = () => send(q); s.appendChild(b) }
      body.appendChild(s)
    }
    if (st.leadForm) body.appendChild(leadCard())
    if (st.busy) {
      const av = w.botAvatar ? `<span class="mini-av" aria-hidden="true">${headerAv}</span>` : ''
      body.insertAdjacentHTML('beforeend', `<div class="row bot fresh${w.botAvatar ? ' with-av' : ''}" aria-label="L’assistente sta scrivendo">${av}<div class="bubble typing"><i></i><i></i><i></i></div></div>`)
    }
    body.scrollTop = body.scrollHeight
  }

  // ---------------------------------------------------------------- rich blocks (actions: choices, cards, confirmation)
  const lastBot = () => { for (let i = st.msgs.length - 1; i >= 0; i--) if (st.msgs[i].role !== 'user') return st.msgs[i]; return null }
  const shownLater = (m, runId) => {
    const i = st.msgs.indexOf(m)
    return i >= 0 && st.msgs.slice(i + 1).some((x) => (x.blocks || []).some((b) => b.type === 'confirm' && b.run_id === runId))
  }
  const STATE = { done: 'Confermato', cancelled: 'Annullato', expired: 'Scaduto', failed: 'Non riuscito' }
  const scrollMem = new Map()
  function renderBlocks(m, isLast) {
    const box = document.createElement('div')
    box.className = 'blocks'
    const idle = !st.busy && !st.streaming && !st.leadForm && !isPreview
    for (const blk of m.blocks) {
      if (blk.type === 'choices' && Array.isArray(blk.items) && blk.items.length) {
        if (!isLast) continue // old choices disappear once the chat has moved on
        const d = document.createElement('div')
        d.className = 'choices'
        for (const it of blk.items) {
          const btn = document.createElement('button')
          btn.type = 'button'; btn.textContent = it.label; btn.disabled = !idle
          btn.onclick = () => send(it.value)
          d.appendChild(btn)
        }
        box.appendChild(d)
      } else if (blk.type === 'card') {
        const d = document.createElement('div')
        d.className = `bcard ${blk.tone || ''}`
        d.innerHTML = `<b>${esc(blk.title)}</b><ul>${(blk.lines || []).map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`
        box.appendChild(d)
      } else if (blk.type === 'products' && Array.isArray(blk.items) && blk.items.length) {
        // product cards of a connected shop, swiped sideways: photo, name, price (read from the shop at that moment),
        // availability. With Acquisti in chat a tap opens the detail in the chat; otherwise the product page.
        if (blk.cart) enableCart()
        const tap = cartOn && blk.cart
        const d = document.createElement('div')
        const items = blk.items.filter((p) => /^https:\/\//.test(p.url || ''))
        d.className = `prods${items.length === 1 ? ' one' : ''}`
        d.setAttribute('role', 'list')
        d.setAttribute('aria-label', 'Prodotti')
        for (const p of items) {
          const c = document.createElement('div')
          c.className = `prod${p.available === false ? ' out' : ''}${tap ? ' tap' : ''}`
          c.setAttribute('role', 'listitem')
          const img = /^https:\/\//.test(p.image || '') ? `<img src="${esc(p.image)}" alt="${esc(p.alt || p.title)}" loading="lazy" decoding="async" referrerpolicy="no-referrer">` : '<svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M5 8h14l-1.2 11.5H6.2z"/><path d="M9 10V7a3 3 0 0 1 6 0v3"/></svg>'
          const opts = tap ? '' : (p.options || []).map((o) => `<div class="op">${esc(o.name)}: ${(o.values || []).map((x) => (x.ok ? esc(x.v) : `<i>${esc(x.v)}</i>`)).join(', ')}</div>`).join('')
          const inner = `<div class="ph">${img}</div><div class="inf"><div class="nm">${esc(p.title)}</div><div class="pr"><b>${esc(p.price)}</b>${p.was ? `<s>${esc(p.was)}</s>` : ''}</div><div class="st">${esc(p.stock)}</div>${opts}</div>`
          if (tap) {
            const main = document.createElement('button')
            main.type = 'button'; main.className = 'main'; main.innerHTML = inner
            main.setAttribute('aria-label', `${p.title}, ${p.price}, ${p.stock}: apri il dettaglio`)
            main.onclick = () => openProduct(p)
            c.appendChild(main)
            // "Compra": sizes or colours to choose → the detail; nothing to choose → straight into the cart
            const go = document.createElement('button')
            go.type = 'button'; go.className = 'go'; go.textContent = 'Compra'
            go.setAttribute('aria-label', `Compra ${p.title}`)
            go.onclick = () => ((p.options || []).length || p.available === false ? openProduct(p) : quickAdd(p, go))
            c.appendChild(go)
          } else {
            c.innerHTML = inner
            const a = document.createElement('a')
            a.className = 'go'; a.href = p.url; a.target = '_blank'; a.rel = 'noopener'
            a.textContent = `${p.button || 'Vedi il prodotto'} ↗`
            a.setAttribute('aria-label', `${p.button || 'Vedi il prodotto'}: ${p.title}`)
            c.appendChild(a)
          }
          d.appendChild(c)
        }
        // the position of the row survives the chat being drawn again
        const key = `${st.msgs.indexOf(m)}:${m.blocks.indexOf(blk)}`
        requestAnimationFrame(() => { d.scrollLeft = scrollMem.get(key) || 0 })
        d.addEventListener('scroll', () => scrollMem.set(key, d.scrollLeft), { passive: true })
        if (items.length) box.appendChild(d)
      } else if (blk.type === 'cart') {
        // the cart after a change made in words: the lines, the total and, when asked, the way to the checkout
        enableCart()
        const d = document.createElement('div')
        d.className = 'bcart'
        const rows = (blk.items || []).slice(0, 6)
        d.innerHTML = !rows.length ? `<div class="t">${esc(blk.empty || 'Il carrello è vuoto.')}</div>`
          : `<div class="t">${esc(blk.title)}<span>${blk.count} ${blk.count === 1 ? 'articolo' : 'articoli'}</span></div><ul>${rows.map((l) => `<li class="${l.available ? '' : 'out'}"><span>${l.qty} × ${esc(l.title)}${l.variant ? ` · ${esc(l.variant)}` : ''}</span><span>${l.available ? esc(l.total) : esc(blk.out || '')}</span></li>`).join('')}${(blk.items || []).length > rows.length ? `<li><span>…</span></li>` : ''}</ul>${blk.total ? `<div class="tot"><span>Totale</span><span>${esc(blk.total)}</span></div>` : ''}<div class="nt">${esc(blk.note || '')}</div>`
        if (rows.length && !isPreview) {
          const acts = document.createElement('div')
          acts.className = 'acts'
          const open = document.createElement('button')
          open.type = 'button'; open.textContent = 'Apri il carrello'; open.onclick = () => openCart()
          acts.appendChild(open)
          if (blk.checkout_url && isLast) {
            const a = document.createElement('a')
            a.className = 'pri'; a.href = blk.checkout_url; a.target = '_blank'; a.rel = 'noopener'
            a.textContent = `${blk.button || 'Vai alla cassa'} ↗`
            acts.appendChild(a)
          }
          d.appendChild(acts)
        }
        box.appendChild(d)
      } else if (blk.type === 'order_form' && !isPreview) {
        // the secure box: what is typed here goes to the chat function (mode 'order'), never into a message
        const i = st.msgs.indexOf(m)
        if (!blk._st && st.msgs.slice(i + 1).some((x) => (x.blocks || []).some((b2) => b2.type === 'order_ref'))) blk._st = { step: 'done' } // verified already (history)
        box.appendChild(orderForm(blk))
      } else if (blk.type === 'order_ref' && !isPreview) {
        box.appendChild(orderRef(blk))
      } else if (blk.type === 'confirm') {
        if (shownLater(m, blk.run_id)) continue // the same summary is shown again further down: only that copy stays
        const d = document.createElement('div')
        d.className = 'bconfirm'
        d.setAttribute('role', 'group')
        d.setAttribute('aria-label', blk.title)
        d.innerHTML = `<b>${esc(blk.title)}</b><ul>${(blk.lines || []).map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`
        if (blk.status === 'pending') {
          const acts = document.createElement('div')
          acts.className = 'acts'
          const yes = document.createElement('button'), no = document.createElement('button')
          yes.type = no.type = 'button'
          yes.className = 'yes'; yes.textContent = blk.confirm || 'Conferma'
          no.textContent = blk.cancel || 'Annulla'
          yes.disabled = no.disabled = !idle || !!blk.sending
          yes.onclick = () => decide(blk, 'confirm')
          no.onclick = () => decide(blk, 'cancel')
          acts.append(no, yes)
          d.appendChild(acts)
        } else if (blk.status === 'done' && blk.after) {
          // the receipt: outcome and booking code, then what can be done next (Sposta, Cancella)
          d.classList.add('is-done')
          d.insertAdjacentHTML('beforeend', `<div class="state done">${esc(blk.after.label || STATE.done)}${blk.after.code_label ? ` <span class="code">${esc(blk.after.code_label)}</span>` : ''}</div>`)
          if (Array.isArray(blk.after.actions) && blk.after.actions.length) {
            const acts = document.createElement('div')
            acts.className = 'acts'
            for (const it of blk.after.actions) {
              const btn = document.createElement('button')
              btn.type = 'button'; btn.textContent = it.label; btn.disabled = !idle
              btn.onclick = () => send(it.value)
              acts.appendChild(btn)
            }
            d.appendChild(acts)
          }
        } else if (STATE[blk.status]) d.insertAdjacentHTML('beforeend', `<div class="state ${blk.status === 'done' ? 'done' : ''}">${STATE[blk.status]}</div>`)
        box.appendChild(d)
      }
    }
    return box
  }

  /** Conferma / Annulla on a confirm block: the choice is the visitor's message, the reply comes from the server. */
  async function decide(blk, decision) {
    if (blk.sending || st.busy || st.streaming || !st.convId) return
    blk.sending = true
    const label = decision === 'confirm' ? (blk.confirm || 'Conferma') : (blk.cancel || 'Annulla')
    st.msgs.push({ role: 'user', content: label, fresh: true })
    st.busy = true
    paint(); updateSend()
    const epoch = st.epoch
    try {
      const r = await api({ mode: 'action', client_slug: slug, conversation_id: st.convId, run_id: blk.run_id, decision, label })
      if (epoch !== st.epoch) return
      if (r.run?.status) {
        // every copy of this summary in the chat (it can be shown again under a later answer) becomes the receipt
        for (const x of st.msgs) for (const b2 of x.blocks || []) {
          if (b2.type !== 'confirm' || b2.run_id !== blk.run_id) continue
          b2.status = r.run.status === 'running' ? 'pending' : r.run.status
          if (r.run.after) b2.after = r.run.after
        }
      }
      if (r.message?.id) lastId = r.message.id
      st.msgs.push({ role: 'assistant', id: r.message?.id, content: r.message?.content || '', blocks: r.message?.blocks?.length ? r.message.blocks : null, fresh: true })
    } catch (e) {
      if (epoch !== st.epoch) return
      st.msgs.push({ role: 'assistant', content: e?.status === 429 ? e.message : 'Non sono riuscito a inviare la tua scelta. Riprova tra un attimo.', fresh: true })
    } finally {
      blk.sending = false
      if (epoch === st.epoch) { st.busy = false; paint(); updateComposer() }
    }
  }

  function leadCard() {
    const f = document.createElement('form')
    f.className = 'lead'
    f.innerHTML = `<p>${esc(st.leadForm.intro)}</p>
      <label for="wa-lead-name">Nome</label><input id="wa-lead-name" name="name" autocomplete="name" required>
      <label for="wa-lead-email">Email</label><input id="wa-lead-email" name="email" type="email" autocomplete="email" required>
      <button class="primary" type="submit">${st.msgs.length ? 'Continua' : 'Inizia la chat'}</button>`
    f.onsubmit = (e) => {
      e.preventDefault()
      if (!f.reportValidity()) return
      const fd = new FormData(f)
      st.lead = { name: String(fd.get('name') || '').trim(), email: String(fd.get('email') || '').trim() }
      st.leadDone = true
      const done = st.leadForm.done
      st.leadForm = null
      done()
      paint(); updateComposer(); input.focus({ preventScroll: true })
    }
    return f
  }

  function updateComposer() {
    input.disabled = !!st.leadForm
    input.placeholder = st.leadForm ? 'Compila il modulo per continuare' : 'Scrivi un messaggio…'
    updateSend()
  }
  function updateSend() {
    sendBtn.disabled = !input.value.trim() || st.busy || !!st.streaming || !!st.leadForm
    mic.disabled = !rec && (st.busy || !!st.streaming || !!st.leadForm)
  }

  function startPolling() {
    // Picks up operator (human) replies after the cursor (the server never returns bot replies here).
    clearInterval(pollTimer)
    if (isPreview) return
    pollTimer = setInterval(async () => {
      const id = st.convId
      if (!id) return
      try {
        const r = await api({ mode: 'poll', client_slug: slug, conversation_id: id, after_id: lastId })
        if (id !== st.convId) return
        const got = r.messages || []
        if (got.length) lastId = got[got.length - 1].id
        else if (!lastId && r.cursor) lastId = r.cursor
        const fresh = got.filter((m) => !st.msgs.some((x) => x.id === m.id)).map((m) => ({ ...m, fresh: true }))
        if (fresh.length) { st.msgs.push(...fresh); paint() }
      } catch (e) { if (e.status === 404 && id === st.convId) resetConv() }
    }, 4000)
  }

  // ---------------------------------------------------------------- events
  if (launcher) on(launcher, 'click', () => setOpen(!st.open))
  const closeBtn = $('.close')
  if (closeBtn) on(closeBtn, 'click', () => setOpen(false))
  if (teaser) {
    on($('.teaser-msg'), 'click', () => setOpen(true))
    on($('.teaser-x'), 'click', (e) => { e.stopPropagation(); hideTeaser(); local.set(teaserKey, '1') })
  }
  on(menuBtn, 'click', (e) => { e.stopPropagation(); menu.hidden ? openMenu() : closeMenu() })
  on(menu, 'click', (e) => {
    const btn = e.target.closest('button')
    if (btn?.dataset.theme && themeMenu) { themeMenu.set(btn.dataset.theme); closeMenu(); menuBtn.focus(); return }
    const act = btn?.dataset.act
    if (!act) return
    closeMenu()
    if (act === 'end') {
      if (!st.convId) return
      const id = st.convId
      api({ mode: 'end', client_slug: slug, conversation_id: id }).catch(() => {})
    }
    restart()
  })
  on(shadow, 'click', (e) => { if (!menu.hidden && !e.composedPath().includes(menu) && !e.composedPath().includes(menuBtn)) closeMenu() })
  on(document, 'click', (e) => { if (!menu.hidden && !e.composedPath().includes(host)) closeMenu() })
  on(document, 'keydown', (e) => {
    if (e.key !== 'Escape') return
    if (!menu.hidden) { closeMenu(); menuBtn.focus(); return }
    if (sheetView && st.open) { closeSheet(); return }
    if (st.open && !isPage && (isWidget || host.contains(e.target) || e.composedPath().includes(host))) setOpen(false)
  })
  on(input, 'input', updateSend)
  // microphone: press to record, press again to send; or hold and release (> 0.6 s) to send. Keyboard: Enter / Space.
  let pressAt = 0, byPointer = false
  on(mic, 'pointerdown', (e) => {
    if (e.button || mic.disabled) return
    byPointer = true
    if (!rec) { pressAt = Date.now(); startRec() } else { pressAt = 0; if (rec.state === 'rec') finishRec(true) }
  })
  on(mic, 'pointerup', () => { if (rec?.state === 'rec' && pressAt && Date.now() - pressAt > 600) finishRec(true); pressAt = 0 })
  on(mic, 'click', () => { if (byPointer) { byPointer = false; return } if (rec) { if (rec.state === 'rec') finishRec(true) } else startRec() })
  on($('.rec-cancel'), 'click', () => { cancelRec(); showStatus('Registrazione annullata.'); input.focus({ preventScroll: true }) })
  on(form, 'keydown', (e) => { if (e.key === 'Escape' && rec) { e.stopPropagation(); cancelRec(); showStatus('Registrazione annullata.') } })
  on(form, 'submit', (e) => { e.preventDefault(); send() })

  // ---------------------------------------------------------------- initial state
  if (isPage) { st.open = true; start(); setTimeout(() => input.focus({ preventScroll: true }), 60) }
  else if (isPreview && preview === 'open') setOpen(true, { focus: false })

  return {
    open: () => setOpen(true),
    /** new conversation from scratch (admin test chat) */
    restart: () => { picked = null; onAnswerClick?.(null); restart() },
    /** clears the selected answer (the admin closed its details) */
    unpick: () => { if (picked) { picked = null; paint() } },
    close: () => setOpen(false),
    destroy() {
      st.epoch++
      cancelRec(); clearTimeout(statusTimer)
      clearInterval(pollTimer); clearTimeout(teaserTimer); abortStream(); stopLive()
      cleanups.forEach((f) => f())
      shadow.innerHTML = ''
    },
  }
}
