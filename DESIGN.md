---
name: Sardesk
description: AI customer-support assistants run by an agency, in a dark-first, electric "Cala Elettrica" interface.
colors:
  electric-teal: "#22E6D6"
  dusk-violet: "#8B6CFF"
  tide-blue: "#5FA8F2"
  link-teal: "#3EEBDD"
  link-teal-hover: "#7AF3EA"
  coral: "#FF6B7A"
  signal-green: "#4BE3A4"
  amber: "#FFC864"
  ink-black: "#05070B"
  surface: "#0B0F17"
  surface-alt: "#080B12"
  surface-raised: "#10151F"
  heading: "#FFFFFF"
  text: "#E6EAF2"
  text-secondary: "#A3AEC2"
  text-muted: "#7D889D"
  on-gradient: "#04070C"
  paper: "#F6F7FB"
  deep-teal: "#07766F"
typography:
  hero:
    fontFamily: "Unbounded, Geist, system-ui, sans-serif"
    fontSize: "58px"
    fontWeight: 600
    lineHeight: 1.04
    letterSpacing: "-0.05em"
  display:
    fontFamily: "Unbounded, Geist, system-ui, sans-serif"
    fontSize: "34px"
    fontWeight: 600
    lineHeight: 1.12
    letterSpacing: "-0.035em"
  stat:
    fontFamily: "Unbounded, Geist, system-ui, sans-serif"
    fontSize: "40px"
    fontWeight: 600
    lineHeight: 1.05
    letterSpacing: "-0.045em"
    fontFeature: "tnum"
  headline:
    fontFamily: "Unbounded, Geist, system-ui, sans-serif"
    fontSize: "22px"
    fontWeight: 600
    lineHeight: 1.12
    letterSpacing: "-0.03em"
  title:
    fontFamily: "Geist, system-ui, -apple-system, Segoe UI, sans-serif"
    fontSize: "17px"
    fontWeight: 600
    lineHeight: 1.12
    letterSpacing: "-0.01em"
  body:
    fontFamily: "Geist, system-ui, -apple-system, Segoe UI, sans-serif"
    fontSize: "14.5px"
    fontWeight: 400
    lineHeight: 1.55
  body-sm:
    fontFamily: "Geist, system-ui, -apple-system, Segoe UI, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.55
  label:
    fontFamily: "Geist, system-ui, -apple-system, Segoe UI, sans-serif"
    fontSize: "12px"
    fontWeight: 500
    lineHeight: 1.3
  mono:
    fontFamily: "Geist Mono, ui-monospace, SFMono-Regular, Menlo, monospace"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.7
    letterSpacing: "-0.01em"
rounded:
  badge: "8px"
  btn: "12px"
  input: "12px"
  section: "14px"
  card: "18px"
  modal: "22px"
  pill: "999px"
spacing:
  s-1: "4px"
  s-2: "8px"
  s-3: "12px"
  s-4: "16px"
  s-5: "24px"
  s-6: "32px"
  s-7: "48px"
components:
  button-primary:
    backgroundColor: "{colors.electric-teal}"
    textColor: "{colors.on-gradient}"
    typography: "{typography.label}"
    rounded: "{rounded.btn}"
    padding: "10px 16px"
  button-default:
    backgroundColor: "{colors.surface-raised}"
    textColor: "{colors.text}"
    rounded: "{rounded.btn}"
    padding: "10px 16px"
  button-ghost:
    textColor: "{colors.text-secondary}"
    rounded: "{rounded.btn}"
    padding: "10px 16px"
  button-danger:
    textColor: "{colors.coral}"
    rounded: "{rounded.btn}"
    padding: "10px 16px"
  input:
    backgroundColor: "{colors.surface-alt}"
    textColor: "{colors.text}"
    typography: "{typography.body}"
    rounded: "{rounded.input}"
    padding: "11px 13px"
  card:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.card}"
    padding: "{spacing.s-5}"
  stat-tile:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.heading}"
    typography: "{typography.stat}"
    rounded: "{rounded.card}"
    padding: "20px 22px 18px"
  badge:
    backgroundColor: "{colors.surface-alt}"
    textColor: "{colors.text-secondary}"
    typography: "{typography.label}"
    rounded: "{rounded.badge}"
    padding: "3px 9px"
  chip:
    backgroundColor: "{colors.surface-alt}"
    textColor: "{colors.text-secondary}"
    typography: "{typography.mono}"
    rounded: "{rounded.pill}"
    padding: "4px 10px"
  tab-active:
    backgroundColor: "{colors.electric-teal}"
    textColor: "{colors.on-gradient}"
    rounded: "10px"
    padding: "7px 14px"
  nav-item:
    textColor: "{colors.text-secondary}"
    rounded: "12px"
    padding: "10px 12px"
---

# Design System: Sardesk

## Overview

**Creative North Star: "Cala Elettrica"**

A Sardinian cove at night, lit by neon. The page is dark water (Ink Black with faint teal and violet mesh light drifting in from the corners); the interface floats on it as dark, slightly lifted surfaces; and the electric shoreline, a teal-to-violet gradient, marks only what is primary, active or alive: the main action, the selected tab, the current step, a progress bar, a chart, a live crawl. Dark is the default theme and the reference; the light theme ("Paper") reinterprets the same accents on near-white.

The system is confident and luminous rather than quiet. Primary buttons, active tabs and user chat bubbles carry the full gradient and a soft violet glow; important cards and stat tiles get a luminous gradient edge instead of a flat border. Everything else stays disciplined so the light has somewhere to land: Geist at small, dense UI sizes, generous 12–18px rounding, hairline borders, tabular numbers. Unbounded, wide and geometric, gives headings and big numbers their character.

The owner's standing rule is no generic template look. In this system that means the identity lives in the light (gradient, glow, luminous edges, mesh background) and in Unbounded, not in decoration added on top. On client-facing surfaces (portal, widget, report PDFs) the client's own colour replaces the gradient, and Sardesk can disappear entirely.

**Key Characteristics:**
- Dark-first; light theme is a faithful reinterpretation, never a second brand.
- One gradient, teal → tide blue → violet (115deg), reserved for primary, active and live states and for data.
- Glow and luminous gradient edges instead of heavy shadows on important elements.
- Unbounded for headings and figures, Geist for everything you read and operate, Geist Mono for codes and URLs.
- Rounded, soft geometry: 12px controls, 18px cards, 22px modals, pills for chips and switches.
- Frosted glass for the persistent chrome (sidebar, toasts, sticky action bars, modal backdrops).

## Colors

An ink-black night with two electric accents that always travel together as a gradient, and one rare warm signal.

### Primary
- **Electric Teal** (#22E6D6): the start of the gradient, checkboxes and range sliders, the live-crawl dot, the glow behind active nav. Never body text on light backgrounds.
- **Link Teal** (#3EEBDD, hover #7AF3EA): the solid teal for links, focus rings and solid accent icons on dark. In light theme it becomes **Deep Teal** (#07766F, hover #05645E), dark enough for text (5.5:1 on white).

### Secondary
- **Dusk Violet** (#8B6CFF): the end of the gradient and the colour of glow (`--glow-soft`), selection highlight and the soft radial light in stat tiles. Never used alone for text or controls.
- **Tide Blue** (#5FA8F2): the gradient's midpoint and the single-series chart colour.

### Tertiary
- **Coral** (#FF6B7A; light #E0384A / danger #D6283C): alerts, errors, destructive actions and the operator marker on human chat bubbles. Nothing decorative.

### Neutral
- **Ink Black** (#05070B): page background, under the mesh light. Light theme: **Paper** (#F6F7FB).
- **Surface** (#0B0F17), **Surface Alt** (#080B12), **Surface Raised** (#10151F): cards; recessed wells (inputs, table headers, segmented controls); buttons, menus and modals. Light theme: #FFFFFF / #F2F3F8 / #FFFFFF.
- **Heading** (#FFFFFF), **Text** (#E6EAF2), **Text Secondary** (#A3AEC2), **Text Muted** (#7D889D, ≥4.5:1 on Surface). Light theme: #05070B / #141824 / #4A5266 / #646C80.
- **Borders**: hairline rgba(160,190,255,0.09), strong rgba(160,190,255,0.18); light theme uses rgba(20,24,60,…) at the same opacities.
- **On Gradient** (#04070C): text on the gradient and on Electric Teal; ≥7:1 at both ends.

### Status
- **Signal Green** (#4BE3A4; light #0A8A57) and **Amber** (#FFC864; light #9A6200), each with a ~12% soft fill, for badges, dots and callouts. Status badges carry a small glowing dot in `currentColor`.

### Named Rules
**The Shoreline Rule.** The gradient marks what is primary, active, live or measured: primary button, active tab or nav item, current step, progress, chart bars, user bubble, counts. If it is none of those, it does not get the gradient.

**The Rare Coral Rule.** Coral means something is wrong or about to be destroyed. Its only decorative use is the light on top of the nuraghe mark.

**The Client's Colour Rule.** On the portal, widget and report PDFs, the client's colour replaces teal and violet (`portalColorCss` in `src/lib/portal.js` rewrites `--primary`, `--grad`, `--onGrad`); readable text colour and on-colour are derived from it. A very light client colour goes on bars and rules only, never on text.

## Typography

**Display Font:** Unbounded (with Geist, system-ui)
**Body Font:** Geist (with system-ui, -apple-system, Segoe UI)
**Label/Mono Font:** Geist Mono (with ui-monospace, SFMono-Regular, Menlo)

**Character:** Unbounded is wide, round and geometric, tight-tracked at weight 600: the voice of the brand and of the numbers. Geist is calm and neutral at small sizes, so dense tables and settings stay readable.

### Hierarchy
- **Hero** (Unbounded 600, clamp(32px, 3.6vw, 58px), 1.04, −0.05em, balanced): the login headline only. The welcome panel uses the same face at 44px (32px under 900px).
- **Display** (Unbounded 600, 34px, 1.12, −0.035em): page titles (h1). 26px under 640px.
- **Stat** (Unbounded 600, 40px, 1.05, −0.045em, tabular): big figures in stat tiles and portal tiles. 30px under 640px.
- **Headline** (Unbounded 600, 22px, 1.12, −0.03em): section titles (h2), portal client name.
- **Title** (Geist 600, 17px, −0.01em): h3; card titles at 16px.
- **Body** (Geist 400, 14.5px, 1.55): default UI text. Lead paragraphs at 16px weight 300, max 52ch.
- **Body small** (Geist 400–500, 13px): buttons, tabs, labels, table cells, hints in secondary colour.
- **Label** (Geist 500, 12px): badges, table headers (muted), meta lines, hints.
- **Mono** (Geist Mono 400, 12px, 1.7): code snippets, URLs, chips, identifiers.

### Named Rules
**The Two Voices Rule.** Unbounded speaks (titles, figures, the wordmark); Geist works (everything read or operated). Never set body copy, buttons or table text in Unbounded.

**The Tabular Rule.** Every number that can change or be compared uses tabular figures.

## Layout

App shell: a 248px frosted-glass sidebar on the left and content in a centred column (max 1240px, padding 40px 36px 56px). Under 900px the sidebar becomes a top bar with the account menu at the top right; under 640px page padding drops to 24px 16px 40px. The client portal is a separate shell: a centred column (max 1180px) with logo and name at the top and an underlined tab row.

Spacing runs on a 4px base (4, 8, 12, 16, 24, 32, 48). Card padding is 24px (16px for tight cards); grid gaps are 16px; form fields sit 18px apart with labels 7px above. Grids step down 4 → 2 columns at 1100px and 2/3 → 1 at 800px.

Tables keep their actions visible in a sticky right column and turn into stacked cards on tablet, phone and high zoom; no page-wide horizontal scroll. Long flows (crawling) use a step row plus a sticky action bar at the bottom of the viewport.

## Elevation & Depth

A hybrid: dark tonal layering does most of the work (Ink Black → Surface Alt → Surface → Surface Raised), every surface carries a 1px top highlight (`--edge`), and real shadows are deep and diffuse, reserved for things that float. Light, not shadow, signals importance: glow on primary elements and luminous gradient edges on featured cards.

### Shadow Vocabulary
- **Rest** (`box-shadow: 0 1px 0 rgba(255,255,255,0.03) inset, 0 1px 2px rgba(0,0,0,0.5)`): cards and stat tiles at rest.
- **Lifted** (`box-shadow: 0 18px 40px -18px rgba(0,0,0,0.8), 0 2px 8px -2px rgba(0,0,0,0.6)`): hovered organization cards, welcome panel.
- **Floating** (`box-shadow: 0 40px 90px -30px rgba(0,0,0,0.9), 0 12px 30px -12px rgba(0,0,0,0.7)`): modals, menus, toasts.
- **Glow soft** (`box-shadow: 0 0 24px -6px rgba(139,108,255,0.45)`): primary buttons, active tabs, user bubbles, count pills at rest.
- **Glow** (`box-shadow: 0 0 0 1px rgba(34,230,214,0.35), 0 8px 28px -8px rgba(34,230,214,0.55), 0 10px 40px -12px rgba(139,108,255,0.55)`): primary button on hover.
- **Focus** (`box-shadow: 0 0 0 2px var(--bg), 0 0 0 4px rgba(62,235,221,0.75)`): every focus-visible element.

### Named Rules
**The Light Not Weight Rule.** Importance is shown with glow or a luminous edge, never with a heavier drop shadow.

**The Glass Chrome Rule.** Only persistent or floating chrome is frosted (sidebar, sticky bars, toasts, modal backdrop): blur 6–18px over a 72%-opaque surface. Content cards are solid.

## Shapes

Soft, generous rounding that grows with the size of the container: 8px badges, 12px buttons, inputs and nav items, 14px sections, callouts and tables, 18px cards and stat tiles, 22px modals, 28px for the welcome panel; pills (999px) for chips, theme switch, count bubbles and progress bars. Chat bubbles are 16px with the corner nearest the speaker cut to 5px. Borders are always 1px hairlines; the luminous edge is a gradient drawn on the border box (`padding-box` / `border-box` backgrounds), not a thicker line. Dashed 1.5px borders mean "create something new".

## Components

### Buttons
Confident and luminous; the primary button is the brightest thing on the screen.
- **Shape:** gently rounded (12px); small 9px; large 14px.
- **Primary:** full gradient background, On Gradient text, Geist 600 13px, padding 10px 16px, glow soft at rest; on hover the full glow plus brightness 1.06.
- **Default:** Surface Raised with a strong hairline; on hover the border turns teal and the text goes to Heading.
- **Ghost:** transparent, secondary text; teal-tinted fill on hover.
- **Danger:** coral text and border on transparent; `danger-solid` fills coral with white text for the final confirm.
- **Press / Disabled:** 1px down and 0.99 scale on press; disabled at 40% opacity with glow removed.

### Chips
- **Style:** pill, Surface Alt, hairline border, Geist Mono 12px in secondary text; used for patterns, URLs and filters, with an optional remove × that turns coral on hover.
- **Badges** (8px radius, 12px label) carry status: green, amber or red text on a soft fill, with a 6px glowing dot.

### Cards / Containers
- **Corner Style:** 18px (tight cards 14px).
- **Background:** Surface, with the top-edge highlight.
- **Shadow Strategy:** Rest; featured cards and stat tiles swap the border for the luminous gradient edge. Stat tiles add a soft violet radial light in the top-right corner.
- **Border:** 1px hairline.
- **Internal Padding:** 24px (16px tight; 0 for flush cards holding a table).
- **Callouts:** 14px radius, Surface Alt, with warn / danger / ok variants in the status soft fills.

### Inputs / Fields
- **Style:** Surface Alt well, strong hairline, 12px radius, padding 11px 13px; label above in Geist 500 13px Heading; hint below in 12px muted.
- **Focus:** border turns Link Teal, a 3px teal-tinted ring plus a soft teal glow, background lifts to Surface.
- **Error / Disabled:** errors use coral border and text; disabled at 60% opacity.

### Navigation
- **Sidebar:** frosted glass, items Geist 500 with 18px icons in secondary text; hover tints teal; active gets the soft gradient fill, a teal inset hairline, a 3px glowing gradient bar on the left edge and a teal icon. Count pills are small gradient pills.
- **Segmented tabs:** a Surface Alt track (13px radius, 3px padding); the active tab is filled with the gradient and glows.
- **Inline sub-tabs:** pill links; active uses the soft gradient fill and teal border.
- **Portal tabs:** plain text tabs on a hairline; the active one gets a 2px gradient underline that scales in.
- **Mobile:** under 900px the sidebar becomes a top bar.

### Chat bubbles
The user's message is a gradient bubble with On Gradient text and glow; the assistant's is Surface Raised with a hairline; a human operator's adds a 3px coral inset on the left. The same language is used in the widget, the standalone chat page and the Prova tab, with the client's colour replacing the gradient.

### Brand mark and login hero (signature)
The mark is a stylised nuraghe (three courses of stone and a doorway) filled with the gradient, with a Coral light on top: the watchtower that guides. It is the one place Coral is decorative. In the sidebar it sits beside the Unbounded wordmark (19px, −0.04em) with a teal-violet drop-shadow glow. The login hero is the most cinematic surface: two blurred aurora blobs (teal top-left, violet bottom-right) drifting slowly, a faint grid, the mark at 420px as a glowing tower, the Hero headline in white, and a woven neon band at the bottom; the form panel sits beside it with the theme switch.

### Crawl steps and action bar
A row of step pills: the current one has a gradient number dot and a teal tint, finished ones a green dot. A sticky, frosted action bar at the bottom carries the primary action (full width on phones). A pulsing teal dot in the nav marks a crawl in progress.

## Do's and Don'ts

### Do:
- **Do** take every colour, radius, shadow and duration from `src/styles/tokens.css`; add a token there before using a new value.
- **Do** keep dark as the reference and check every change in the light theme too, where Link Teal becomes Deep Teal (#07766F) for AA contrast.
- **Do** reserve the gradient and glow for primary, active, live and measured things (The Shoreline Rule).
- **Do** use Unbounded 600 with tight negative tracking for titles and big numbers, and tabular figures for every number.
- **Do** let the client's colour replace teal and violet on the portal, widget and PDFs, deriving readable text and on-colour from it.
- **Do** animate with the house easing `cubic-bezier(0.2, 0.8, 0.2, 1)` at 0.15s (state) or 0.28s (entrances, `sd-rise` 10px), and honour reduced motion.
- **Do** keep table actions visible and switch tables to cards on small screens and high zoom.

### Don't:
- **Don't** produce a generic template look: no stock card grids with a default blue, no unstyled system components, no decoration that ignores the Cala Elettrica light.
- **Don't** use coral for anything but alerts, errors and destructive actions (the light on top of the nuraghe mark is the single exception).
- **Don't** use Electric Teal or Dusk Violet alone as body text, and never Electric Teal as text on light backgrounds.
- **Don't** add heavier drop shadows to show importance; use glow or the luminous edge (The Light Not Weight Rule).
- **Don't** frost content cards; glass is for chrome only.
- **Don't** show Sardesk's teal-violet gradient on a client surface that has its own colour or hides Sardesk.
