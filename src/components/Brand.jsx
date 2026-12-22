import { useTheme } from '../lib/theme'
import { BRAND } from '../lib/brand'

/**
 * WiSiAgent logo: the WiSi oval (public/brand/wisi.png, black on transparent) with AGENT under it in WiSi red, as in the
 * approved screens. In the dark theme, or with tone="dark" on a dark band, the oval turns white (CSS invert) and AGENT
 * a lighter red. Ready-made files of the whole lockup for other uses: public/brand/wisiagent.png (light backgrounds),
 * wisiagent-white.png (dark backgrounds), wisiagent-email.png (emails), icon-512.png and the favicons.
 * `size` is the height of the oval in pixels.
 */
export function Logo({ size = 28, tone }) {
  return (
    <span className={`brand${tone ? ` on-${tone}` : ''}`} role="img" aria-label={BRAND}>
      <img className="brand-oval" src="/brand/wisi.png" alt="" height={size} width={Math.round(size * 1.963)} draggable="false" />
      <span className="brand-agent" aria-hidden="true" style={{ fontSize: Math.max(7, Math.round(size * 0.34)) }}>AGENT</span>
    </span>
  )
}

/** The WiSi oval alone (avatars, small marks). `size` is its height. */
export function Mark({ size = 28, className = 'brand-mark' }) {
  return <img className={className} src="/brand/wisi.png" alt="" height={size} width={Math.round(size * 1.963)} draggable="false" aria-hidden="true" />
}

const ICONS = {
  light: <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>,
  dark: <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z" /></svg>,
  auto: <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="12" cy="12" r="8" /><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" /></svg>,
}
const LABELS = { light: 'Tema chiaro', dark: 'Tema scuro', auto: 'Tema automatico (come il sistema)' }

/** Light / dark / auto selector; the choice is remembered (src/lib/theme.js). */
export function ThemeSwitch() {
  const [pref, setPref] = useTheme()
  const keys = ['light', 'dark', 'auto']
  const onKey = (e) => {
    const i = keys.indexOf(pref)
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); setPref(keys[(i + 1) % 3]) }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); setPref(keys[(i + 2) % 3]) }
  }
  return (
    <div className="theme-switch" role="radiogroup" aria-label="Tema" onKeyDown={onKey}>
      {keys.map((k) => (
        <button key={k} type="button" role="radio" aria-checked={pref === k} aria-label={LABELS[k]} title={LABELS[k]}
          tabIndex={pref === k ? 0 : -1} onClick={() => setPref(k)}>{ICONS[k]}</button>
      ))}
    </div>
  )
}
