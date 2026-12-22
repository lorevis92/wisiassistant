import { useState } from 'react'
import { DEFAULT_COLOR, normalizeColor } from '../../widget/avatars.js'

/** Only the widget fields the avatar needs (PostgREST JSON paths): add to a wa_clients select instead of the whole widget. */
export const AVATAR_COLS = 'av_header:widget->header_avatar,av_launcher:widget->avatar,av_url:widget->>avatar_url,av_color:widget->>color'

const okUrl = (u) => (typeof u === 'string' && /^https:\/\//i.test(u) ? u : '')
const imageOf = (a) => (a && typeof a === 'object' && a.kind === 'image' ? okUrl(a.url) : '')

/** The client's picture: the header (profile) image, else the launcher image, else '' (→ initial). Accepts a full client
 *  row (widget) or one loaded with AVATAR_COLS. */
export function clientImage(c) {
  const w = c?.widget || {}
  return imageOf(c?.av_header ?? w.header_avatar) || imageOf(c?.av_launcher ?? w.avatar) || okUrl(c?.av_url ?? w.avatar_url)
}
const clientColor = (c) => { const v = normalizeColor(c?.av_color ?? c?.widget?.color); return /^#[0-9a-f]{6}$/i.test(v || '') ? v : DEFAULT_COLOR }

/**
 * Small round picture of a client, decorative (the name is always written next to it): the initial on a soft tint of
 * the assistant's main colour is shown at once and stays when there is no image or it does not load; the image is
 * lazy, fades in over it on a neutral plate (logos with transparent or white backgrounds stay visible in both themes).
 * Fixed size: nothing moves while it loads.
 */
export default function ClientAvatar({ client, size = 38, className = '' }) {
  const src = clientImage(client)
  const [state, setState] = useState('') // '' | loaded | failed, for this src
  const [forSrc, setForSrc] = useState(src)
  if (forSrc !== src) { setForSrc(src); setState('') }
  const initial = (String(client?.name || '').trim().match(/[\p{L}\p{N}]/u)?.[0] || '?').toUpperCase()
  return (
    <span className={`client-avatar ${state === 'loaded' ? 'has-img' : ''} ${className}`} aria-hidden="true"
      style={{ '--av-size': `${size}px`, '--av-color': clientColor(client) }}>
      <span className="client-avatar-initial">{initial}</span>
      {src && state !== 'failed' && (
        <img src={src} alt="" loading="lazy" decoding="async" width={size} height={size} draggable="false"
          onLoad={() => setState('loaded')} onError={() => setState('failed')} />
      )}
    </span>
  )
}
