# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Primary: the agency running WiSiAgent (the owner and a small team).** WiSiAgent is a B2B SaaS of AI customer-support assistants, used today as an agency tool: one organization manages many client assistants from the management dashboard. Daily jobs: set up a client (crawl the site, add documents and FAQs, pick the model, write instructions), test answers in the Prova tab, read conversations and frequent questions, fix knowledge gaps, generate, review and approve periodic reports, configure channels and the client portal. Team members join by invite, with owner / admin / collaborator roles and per-client access.
- **The agency's clients.** Mainly public bodies (municipalities, public agencies, institutions, mostly in Italy), but also businesses, tourism and private organizations. They see a read-only, white-label client portal with their own logo and colours: published reports, frequent questions, conversations (complete, anonymised or hidden, as the agency decides), and a form to send suggestions. They also receive report PDFs.
- **End visitors.** Citizens and customers who ask questions through the widget on the client's site, the standalone chat page `/c/<slug>`, Telegram, WhatsApp, Instagram/Messenger or email, by text or voice.
- Open signup and multiple organizations exist in the code, but agencies or resellers running their own organizations are not the current audience.

## Product Purpose

Give each client an assistant that answers visitors from the client's own official content (crawled site, documents, FAQs), with the actual content first and a link to the exact source section second, and give the agency the tools to run many such assistants well: keep the knowledge current, see what visitors ask, find what is missing, and prove the value to the client through reports and the portal. Success means correct, sourced answers for visitors, little manual upkeep for the agency, and clients who understand and trust what the assistant does for them.

## Positioning

An agency-run service rather than a self-serve chatbot builder: the agency curates each assistant and the client receives a branded, read-only view of results. Answers are grounded only in the client's real content, with section-level links; the assistant never invents contacts, never proposes operators or callbacks, and never asks visitors for personal data (base rules in `supabase/functions/_shared/policy.ts` override any client instruction). Reports speak only about the client's service and content, with numbers that are counted, never invented, and conversation examples that are anonymised and approved one by one.

## Operating Context

- Management dashboard (React + Vite on Vercel, Supabase backend, Crawl4AI crawler on Railway), used by the agency at a desk; tables, settings and long reviews, but also checked on tablet and phone.
- Per-client areas: Panoramica, Conversazioni, Knowledge, Crawling, Prova (test chat and automatic tests), Report, Aspetto, Impostazioni, Portale cliente; Inbox and Lead exist but are off by default behind platform flags.
- Recurring rituals: periodic re-crawl (night window, Europe/Rome), periodic reports (monthly, quarterly, half-yearly, yearly or custom) as draft → edit → approve → send or publish to the portal.
- Client-facing artefacts: embeddable widget (Shadow DOM, client colour, light / dark / auto), standalone chat page, white-label portal `/p/<name>`, server-generated report PDFs with client and manager logos.
- Test conversations are always separated from real data.

## Capabilities and Constraints

- Multi-provider model per client (Anthropic, OpenAI, Google, Mistral, xAI, Groq); a small fixed model for frequent-question titles.
- Voice input transcribed server-side and never stored; the assistant always replies in writing.
- Privacy: anonymisation of user-written data in report examples; portal never reads the database directly; conversation privacy per portal.
- Technical names keep the first version's `wa_` prefix and the `wisiassistant` repository name; the product name is **WiSiAgent**, part of the **WiSiVERSE** ecosystem (`src/lib/brand.js`, `supabase/functions/_shared/brand.ts`). Some internal keys keep the former name `sardesk` (storage keys, an org slug, a calendar event property) so that existing sessions, data and events keep working.
- Plans exist in definition only, with no limits enforced.
- Undecided: whether and when the dashboard opens to outside agencies or resellers.

## Brand Commitments

- Name: **WiSiAgent** (WiSi + AGENT), a product of the WiSiVERSE ecosystem, domain wisiagent.com, contact mail@wisiagent.com (emails sent from noreply@wisiagent.com). The client portal can hide WiSiAgent entirely ("Nascondi WiSiAgent").
- Voice: professional but warm. Italian first: the interface and every client-facing text are written in Italian (`<html lang="it">`); other languages are secondary.
- Visual constraint stated by the owner: no generic template look.
- White label: the portal, widget and reports take the client's logo and colours; the manager's brand (name, logo, site, email) can appear in reports.

## Evidence on Hand

- Product documentation: `README.md` (features, migrations, behaviour rules), `docs/`.
- Brand assets: `public/favicon.svg`, logo mark in `src/components/Brand.jsx`.
- No testimonials, case studies, customer names, metrics or pricing are on hand. Future work must not invent them.

## Product Principles

1. **Sourced or silent.** Every answer and every report claim rests on the client's real content or on counted data; when there is no source, say so and point to official contacts once.
2. **Everything traceable for the agency.** Show how each answer was built (sources, pages, scores, model, tokens, timings) and what each crawl did; nothing happens out of sight.
3. **The client sees their own service, not our machinery.** Client-facing surfaces speak about their content and their visitors, in their brand, without platform jargon.
4. **Little upkeep, safe defaults.** Automation (re-crawl, reports, frequent questions) runs on its own but stops for confirmation where a mistake would reach the client.
5. **Italian, plain and warm.** Clear, concrete Italian for a professional audience, including public administrations.

## Accessibility & Inclusion

- Light theme links and focus were darkened to meet WCAG AA contrast; AA is the working standard.
- End visitors include the general public of public bodies, so the widget and chat page must work for every citizen, including voice input and high zoom (tables already switch to cards on tablet, phone and high zoom).
