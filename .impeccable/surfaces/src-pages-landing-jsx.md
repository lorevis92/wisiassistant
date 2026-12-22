---
version: 1
slug: "src-pages-landing-jsx"
primary_target: "src/pages/Landing.jsx"
related_targets: ["src/styles/landing.css"]
---

# Landing pubblica (/)

Scope: the public marketing page at "/" for visitors who are not signed in. Mode: Persuade.
Audience: small Italian businesses (salons, barbers, trattorie, shops, professional offices) and freelancers or agencies who build assistants for their clients.
Job: understand in seconds that WiSiAgent is the platform to build your own AI assistant, which answers customers and takes bookings in Google Calendar at any hour, then build one for free.
Action: "Costruiscilo gratis" (red pill) -> the waiting-list form (business, Free); "Lo voglio per i miei clienti" for agencies; "Inizia gratis" (ink pill) in the top bar.
Proof: the booking chat and the Google Calendar day built in HTML, real daylight photos of shops at work, three pages of a real report and the client portal drawn in HTML, a priced comparison with competitors, plan limits from src/lib/plans.js.
Constraints: prices and limits only from src/lib/plans.js (SOON keeps "In arrivo" for features not shipped; bookings are shipped); copy decided by the owner; WiSiAgent world from DESIGN.md (white and #F5F5F7, Inter, WiSi red only on the main action); footer "Parte dell'ecosistema WiSiVERSE" -> wisiverse.com; phone-perfect; payments not built.

## Direction contract

THESIS: The quiet counter. A calm Apple-style product page where the assistant is seen at work: a real conversation turning into a real appointment. Big compact headlines, a lot of white, the product moments as the only imagery besides real photos.

OWN-WORLD: WiSiAgent (design-reference/landing.html, approved). White and very light grey bands, rounded 28–36px panels, one dark panel for contrast ("Agisce", the agency card), red only on the primary pill, the eyebrow "Nuovo · Le prenotazioni" and single live details (a missed call, an unread count); ink pill for the secondary action; no gradients, glows, teal or violet.

STORY: Your assistant answers, books and works while you work -> two ways in (for your business, for your clients) -> the product: chat, calendar, numbers -> every unanswered message is a customer booking elsewhere -> two paths (whoever uses it, whoever resells it) -> how it works in three steps, and why it is yours, not a generic chatbot -> gallery of real shops -> reports and client portal -> agencies -> use cases (hairdresser and office book, restaurant takes the request, shop answers, freelance with ten clients) -> prices -> FAQ (including how bookings work) -> closing with the street photo -> footer.

FIRST VIEWPORT: Centred: eyebrow in red, three-line headline "Il tuo assistente. / Risponde. Prenota. / Lavora mentre tu lavori." (last line grey), lead paragraph naming WiSiAgent, red pill "Costruiscilo gratis" and the "Guarda come funziona ›" link, then the two route cards and the trust line. Top bar sticky and blurred with the WiSi AGENT logo. Primary action above the fold on desktop and phone.

FORM: Code-led, built from the approved comp; no signature motion beyond gentle reveals (reduced motion: static).

FINISH: checked at desktop and 390px wide with no horizontal scroll; DESIGN.md records the system.
