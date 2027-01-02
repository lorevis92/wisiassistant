import type { Product } from './types.ts'

/**
 * What a visitor's words mean for a product search, the same for every shop platform:
 *  - generic requests ("cosa vendete?", "un regalo", "what do you sell") have no product words: the whole catalogue;
 *  - the rest become stems ("felpe" → "felp", "magliette" → "magliett") so that singular, plural and small variations
 *    match as a prefix ("maglia" finds "Maglietta"), plus the usual synonyms of the same thing (t-shirt, maglia, tee).
 * The stems are used both in the platform's own search (as prefix terms, "felp*") and to match the shop's products here,
 * when the platform's search finds too little.
 */

const GENERIC = new Set(`
cosa cose che chi come quale quali quanto quanti dove vendete vendi vende vendono avete hai ha hanno c'e ce ci sono
tutto tutti tutte qualcosa qualche prodotto prodotti articolo articoli catalogo negozio shop store offrite proponete
regalo regali idea idee consiglio consigli consigliate suggerimento mostrami mostra fammi vedere vorrei cerco cercando
voglio serve servirebbe comprare acquistare avere un uno una un' il lo la i gli le di da del della dei delle per con su
in a al alla ai e o ed od mi ti si me te nostro vostro vostri vostre tuo tua miei mio mia sotto sopra euro eur prezzo
economico economica bello bella nuovo nuova
what which do you sell have any something products product item items catalog catalogue show me gift gifts idea ideas the
a an of for to and or with under over is are some buy want need looking
was verkauft ihr habt produkte geschenk etwas que vendez vous avez produits cadeau quelque chose vendeis tenéis tenes
productos regalo algo
`.split(/\s+/).filter(Boolean))

/** Words that name the same kind of product (Italian and English, the ones visitors mix up most). */
const SYNONYMS: string[][] = [
  ['maglietta', 'maglia', 'tshirt', 'tee', 'shirt', 'maglie', 'magliette'],
  ['felpa', 'hoodie', 'sweatshirt', 'felpe', 'sweater'],
  ['maglione', 'pullover', 'cardigan', 'sweater'],
  ['camicia', 'camicie', 'shirt', 'blusa'],
  ['pantaloni', 'pantalone', 'jeans', 'trousers', 'pants', 'leggings'],
  ['giacca', 'giubbotto', 'giubbino', 'jacket', 'cappotto', 'coat', 'piumino'],
  ['scarpe', 'scarpa', 'sneakers', 'shoes', 'stivali', 'boots', 'sandali'],
  ['cappello', 'cappellino', 'berretto', 'cap', 'hat', 'beanie', 'cuffia'],
  ['borsa', 'borse', 'bag', 'zaino', 'backpack', 'pochette', 'tote'],
  ['tazza', 'tazze', 'mug', 'cup'],
  ['candela', 'candele', 'candle'],
  ['bottiglia', 'bottle', 'borraccia'],
  ['whisky', 'whiskey', 'scotch', 'bourbon'],
  ['vino', 'vini', 'wine'],
  ['gioiello', 'gioielli', 'jewelry', 'collana', 'bracciale', 'anello', 'orecchini', 'necklace', 'ring'],
  ['poster', 'stampa', 'print', 'quadro'],
  ['adesivo', 'adesivi', 'sticker', 'stickers'],
]

export const norm = (s: string) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/(\w)-(\w)/g, '$1$2').replace(/[^a-z0-9'\s]/g, ' ')

/** "felpe" → "felp", "magliette" → "magliett", "shoes" → "shoe"; short words stay as they are. */
export const stem = (w: string) => (w.length >= 5 ? w.replace(/(i|e|a|o|s)$/, '') : w)

export type Terms = { words: string[]; stems: string[] }

/** The product words of a request with their synonyms, as stems (at most 12). Empty = a generic request. */
export function termsOf(keywords: string): Terms {
  const words = norm(keywords).split(/\s+/).map((w) => w.replace(/^'|'$/g, '')).filter((w) => w.length > 1 && !GENERIC.has(w) && !/^\d+$/.test(w)).slice(0, 8)
  const all = new Set<string>()
  for (const w of words) {
    all.add(w)
    const st = stem(w)
    for (const g of SYNONYMS) if (g.some((x) => x === w || stem(x) === st)) g.forEach((x) => all.add(x))
  }
  const stems = [...new Set([...all].map(stem))].filter((x) => x.length > 1).slice(0, 12)
  return { words, stems }
}

/** Whether a product matches the terms: a word of its name, type, tags or options starts with one of the stems. */
export function matches(p: Product, t: Terms) {
  if (!t.stems.length) return true
  const text = norm([p.title, p.type, p.vendor, ...p.tags, ...p.variants.flatMap((v) => v.options.map((o) => o.value)), p.description.slice(0, 200)].join(' '))
  const tokens = text.split(/\s+/).filter(Boolean)
  return t.stems.some((s) => tokens.some((tok) => tok.startsWith(s)))
}

/** How well: the name counts more than the rest, so "Felpa" comes before a t-shirt that mentions a sweatshirt. */
export function score(p: Product, t: Terms) {
  const title = norm(p.title).split(/\s+/)
  return t.stems.reduce((n, s) => n + (title.some((x) => x.startsWith(s)) ? 3 : 0), 0) + (matches(p, t) ? 1 : 0)
}
