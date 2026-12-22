---
name: WiSiAgent
description: AI assistants that answer and book for small businesses and the agencies that serve them, in a light, quiet, Apple-inspired interface of the WiSiVERSE ecosystem.
colors:
  wisi-red: "#E8352A"
  wisi-red-hover: "#D42D22"
  wisi-red-ink: "#C4261C"
  wisi-red-on-dark: "#FF5147"
  ink: "#1D1D1F"
  page: "#F5F5F7"
  surface: "#FFFFFF"
  border: "#E8E8ED"
  border-strong: "#D2D2D7"
  text: "#1D1D1F"
  text-secondary: "#424245"
  text-muted: "#6E6E73"
  green: "#007A55"
  amber: "#8F5400"
  danger: "#C4161C"
  dark-page: "#000000"
  dark-surface: "#161618"
  dark-primary: "#FF6A5F"
typography:
  display:
    fontFamily: "Inter, -apple-system, system-ui, sans-serif"
    fontSize: "clamp(44px, 7vw, 84px)"
    fontWeight: 700
    lineHeight: 1.02
    letterSpacing: "-0.045em"
  headline:
    fontFamily: "Inter, -apple-system, system-ui, sans-serif"
    fontSize: "clamp(32px, 4.6vw, 56px)"
    fontWeight: 700
    lineHeight: 1.06
    letterSpacing: "-0.035em"
  title:
    fontFamily: "Inter, -apple-system, system-ui, sans-serif"
    fontSize: "22px"
    fontWeight: 650
    lineHeight: 1.25
    letterSpacing: "-0.02em"
  body:
    fontFamily: "Inter, -apple-system, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.55
  label:
    fontFamily: "Inter, -apple-system, system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 600
    letterSpacing: "0.02em"
  logo-agent:
    fontFamily: "Syne, Inter, sans-serif"
    fontWeight: 800
    letterSpacing: "0.2em"
rounded:
  pill: "980px"
  card: "20px"
  panel: "28px"
  section: "16px"
  button: "12px"
  field: "12px"
  segmented: "10px"
  segment: "8px"
spacing:
  page-x: "clamp(20px, 5vw, 48px)"
  section-y: "clamp(72px, 11vw, 140px)"
  card: "24px"
components:
  button-primary:
    backgroundColor: "{colors.wisi-red}"
    textColor: "#FFFFFF"
    rounded: "{rounded.button}"
    padding: "10px 16px"
  button-landing:
    backgroundColor: "{colors.wisi-red}"
    textColor: "#FFFFFF"
    rounded: "{rounded.pill}"
    padding: "11px 20px"
  button-ink:
    backgroundColor: "{colors.ink}"
    textColor: "#FFFFFF"
    rounded: "{rounded.pill}"
    padding: "10px 18px"
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.button}"
    padding: "10px 16px"
  card:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.card}"
    padding: "{spacing.card}"
  segmented:
    backgroundColor: "{colors.border}"
    textColor: "{colors.text-secondary}"
    rounded: "{rounded.segmented}"
    padding: "3px"
  segmented-active:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.segment}"
  nav-item-active:
    backgroundColor: "rgba(232,53,42,0.08)"
    textColor: "{colors.wisi-red-ink}"
    rounded: "10px"
---

# Design System: WiSiAgent

WiSiAgent is a product of the **WiSiVERSE** ecosystem (wisiverse.com). The approved screens are in
`design-reference/` (`landing.html`, `app-integrazioni.html`, `logo-wisi.png`): they are the reference for every
surface. Tokens live in `src/styles/tokens.css`; the brand name, ecosystem link, contact and public address in
`src/lib/brand.js` (web) and `supabase/functions/_shared/brand.ts` (functions).

## Overview

**Creative North Star: "The Quiet Counter"**

Apple-inspired and quiet. White and very light grey surfaces, a lot of space, big compact headlines, soft corners,
real content (chats, bookings, reports) as the imagery. One accent, **WiSi red `#E8352A`**, used only where it
matters: the main action of a view, the active place in navigation, the word AGENT in the logo, a single live
detail. Everything else is ink and greys. No gradients, glows or neon; depth comes from layering white on `#F5F5F7`
and from very soft shadows.

**Key Characteristics:**
- White on `#F5F5F7`, never a tinted or dark page by default.
- One red accent per view; ink does the rest of the work.
- Big, tight Inter headlines; calm 15px body.
- Real product moments (chat, booking, report) instead of illustration.
- Client colours win on every client-facing surface.

Light is the default theme. Dark exists (black page, `#161618` surfaces, red lifted to `#FF6A5F` for text) and is
chosen in the theme switch; the inline script in `index.html` and `src/lib/theme.js` default to light.

## Colors

- **WiSi red `#E8352A`**: primary buttons and the single most important element of a view. Hover `#D42D22`.
  As text on white use `#C4261C` (`--primary`, 5.4:1). On dark backgrounds `#FF5147` (logo) / `#FF6A5F` (text).
- **Ink `#1D1D1F`**: headings, body, secondary dark buttons ("Inizia gratis"), the visitor's bubble, toasts, avatars.
- **Page `#F5F5F7` / surface `#FFFFFF`**: page and cards. Bands alternate white and `#F5F5F7`.
- **Lines** `#E8E8ED`, stronger `#D2D2D7`. **Text** secondary `#424245`, muted `#6E6E73`.
- **Status**: green `#007A55`, amber `#8F5400`, danger `#C4161C`, always with an icon or word, never colour alone.
- **Charts**: ink bars and lines; red only for the one series or point being talked about.
- Legacy variable names (`--grad`, `--teal`, `--violet`, `--grad-soft`) still exist and map to red, grey and a 7%
  red tint, so older components follow the new palette without edits.

### Named Rules

**The Red Is Rare Rule.** At most one red action per view; secondary actions are ink or white.

**The Client Colour Rule.** A client's colour (widget, portal, report, guide) is used exactly as chosen and never
  replaced by WiSi red. The portal sets `--grad`, `--primary` and `--onGrad` from the client colour
  (`src/lib/portal.js`), so buttons and the visitor's bubbles there are in the client's colour.

**The Ink Default Rule.** A new assistant's widget colour is `#1D1D1F` (white figure on ink). Assistants
  saved with the old platform default `#22E6D6` are read as the new default (`normalizeColor` in
  `widget/avatars.js`); the stored value is not changed.

## Typography

**Inter** everywhere (400–800, Google Fonts, `display=swap`), with the system font as fallback. **Syne 800** is loaded
only for the letters of "AGENT" in the logo (`text=AGENT`) and is never used for anything else.

- Display / headline: 700, tight leading (1.02–1.06), negative tracking (−0.035 to −0.045em), short lines.
- Titles 22px/650, body 15px/1.55 (landing 17–19px), labels 12px/600.
- Numbers in tables and figures use `font-variant-numeric: tabular-nums`.
- Emails and PDFs: Inter where installed, then the system font (emails cannot load web fonts reliably).

## Layout

- Max content width 1200px (landing) / the app's own grid; side padding `clamp(20px, 5vw, 48px)`.
- Sections breathe: `clamp(72px, 11vw, 140px)` vertical, headline centred above the content.
- Landing panels are big rounded tiles (28–36px) on `#F5F5F7`, sometimes one dark tile for contrast ("Agisce").
- App: white sidebar, grey page, white cards; sticky blurred top bar on the landing.

### Mobile

Everything must work on a phone. Breakpoints 960px and 640px: grids collapse to one column, the landing top bar
becomes a sheet, the login hero hides under 900px, the app uses the bottom `.mobilenav`. Tap targets at least 44px,
no horizontal scroll, headlines scale with `clamp()`.

## Elevation & Depth

Flat by default. Cards are separated by background (white on grey) and a 1px `#E8E8ED` line; shadows only for things
that float: menus and dialogs (`0 30px 60px -18px rgba(0,0,0,.22)`), the product shot on the landing, the widget.
No coloured glows.

## Shapes

Pills (`980px`) for landing buttons, chips and badges; 10px / 8px for segmented controls; 12px for app buttons and fields; 16–20px for
cards; 24px for dialogs and the auth card; 28–36px for landing panels. Avatars are circles.

## Components

- **Buttons**: in the app 12px corners, primary red, secondary white with a `#D2D2D7` line, ghost transparent; on
  the landing pills (red primary, ink secondary). Press: a 1px sink / `scale(.98)`. Focus: a 2px page-colour gap and a
  red 4px ring.
- **Segmented controls** (`.tabs`, `.ig-tablist`, `.theme-switch`, `.mobilenav`): grey `#E8E8ED` track (10px
  corners), the selected item white with 8px corners and a hairline shadow (`#3A3A3C` in dark).
- **Fields**: white, 12px corners, `#D2D2D7` line; focus adds a 4px red tint ring.
- **Navigation**: active sidebar item red text on a 8% red tint; everything else ink/grey.
- **Chat bubbles**: visitor in ink (or the client's colour in widget and portal), assistant on `#F2F2F4`.
- **Widget** (`widget/chat-ui.js`): Inter, white/`#1C1C1E` panels, the client's colour for launcher, send and the
  visitor's bubble; the default look is ink with a white figure.
- **Emails** (`supabase/functions/_shared/email.ts`): white card on `#F5F5F7`, 24px corners, logo image
  `/brand/wisiagent-email.png` (text fallback), red pill button, link repeated as text, footer "Parte dell'ecosistema
  WiSiVERSE". A client's report email shows the client's logo and colour bar instead.
- **PDF reports**: ink text, WiSi red only as the default accent when the client chose no colour; the client's logo
  and colour when set; a "WiSi AGENT" wordmark when there is no logo.

## Logo

The WiSi oval (`public/brand/wisi.png`, ink on transparent) with **AGENT** under it in red Syne 800 capitals, letter
spaced, centred: `Logo` in `src/components/Brand.jsx`. Files in `public/brand/`:

- `wisiagent.png` — lockup for light backgrounds; `wisiagent-white.png` — for dark backgrounds (white oval, AGENT
  `#FF5147`); `wisi.png` / `wisi-white.png` — the oval alone; `wisiagent-email.png` — for emails.
- Favicon: `public/favicon.svg`, `favicon-32.png`, `apple-touch-icon.png`, `public/brand/favicon-192.png`, `public/brand/icon-512.png`.
- Social preview: `public/og.jpg` (1200×630, white).

On dark surfaces use the `on-dark` tone (oval inverted, AGENT `#FF5147`). Never recolour the oval, stretch it, or put
it on a busy photo.

## Footer

Every public page ends with "Parte dell'ecosistema WiSiVERSE" linking to https://wisiverse.com (`SiteFooter` in
`src/pages/Landing.jsx`, the app footer in `src/components/Layout.jsx`), plus Privacy, Termini and the contact
ciao@wisiagent.com (`CONTACT_EMAIL`).

## Do's and Don'ts

### Do

- Let real content (a chat, a booking, a report page) carry the page.
- Keep one red action per view; make everything else ink or white.
- Use the client's own colour on every client-facing surface that has one.
- Check every screen at 375px wide.

### Don't

- No gradients, glows, neon or decorative blobs; no teal or violet.
- No red for decoration, large backgrounds or body text.
- No second display font; Syne only for "AGENT".
- Don't write "Sardesk" anywhere a person can read it.
