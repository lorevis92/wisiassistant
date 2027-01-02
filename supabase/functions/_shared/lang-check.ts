// deno-lint-ignore-file no-explicit-any
/**
 * The texts the model writes for a report in another language must really be in that language. The instructions to
 * the model are in Italian and so are many data (questions, pages), so a model can answer in Italian even when asked
 * for English: looksItalian() recognises that, and inLanguage() then translates the texts before they are saved.
 * Used for the narrative texts (report-text.ts), the theme names (report-data.ts), the frequent-question titles
 * (faq.ts) and the summaries of the examples (report-examples.ts). An Italian report is never touched.
 */
import { llm } from './common.ts'

/** The report's language as named in the (Italian) instructions to the model. */
export const LANG_FOR_MODEL: Record<string, string> = { it: 'italiano', en: 'inglese (britannico)', de: 'tedesco', fr: 'francese', es: 'spagnolo' }

// words that are Italian and not English, German, French or Spanish
const IT_WORDS = new Set(['il', 'di', 'per', 'dove', 'quando', 'cosa', 'quali', 'quale', 'orari', 'costi', 'richiesta', 'richieste', 'della', 'delle', 'degli', 'dello', 'dei', 'che', 'sono', 'è', 'nel', 'nella', 'nelle', 'negli', 'gli', 'anche', 'più', 'questo', 'questa', 'questi', 'queste', 'alla', 'alle', 'agli', 'dalla', 'dalle', 'sulla', 'sulle', 'perché', 'hanno', 'stato', 'stata', 'essere', 'molto', 'utenti', 'domande', 'risposte', 'periodo', 'conversazioni', 'informazioni', 'sito', 'ufficio', 'uffici'])

/** True when a text is mostly Italian (share of typically Italian words). */
export function looksItalian(text: string) {
  const words = String(text || '').toLowerCase().replace(/\[[^\]]*\]\([^)]*\)/g, ' ').split(/[^a-zàèéìòù]+/).filter(Boolean)
  if (words.length < 6) return false
  const it = words.filter((w) => IT_WORDS.has(w)).length
  return it >= 2 && it / words.length >= 0.07
}

/**
 * values written in `lang`: when the report is not Italian and the joined values look Italian, one call translates
 * them (same keys, Markdown, links, numbers and quoted questions kept). On any failure the values are returned as
 * they are.
 */
export async function inLanguage<T extends Record<string, string>>(model: string, lang: string, values: T): Promise<T> {
  if (!lang || lang === 'it' || !LANG_FOR_MODEL[lang]) return values
  const joined = Object.values(values).filter((v) => typeof v === 'string').join('\n')
  if (!looksItalian(joined)) return values
  try {
    const r = await llm(model, [{
      role: 'user',
      content: `Traduci in ${LANG_FOR_MODEL[lang]} i valori di questo oggetto JSON, in modo naturale (non parola per parola). Mantieni le chiavi, il Markdown (grassetto, elenchi "- "), i link [testo](url) con lo stesso indirizzo, i segnaposto tra parentesi quadre (es. [nome]), i numeri e le percentuali. Le domande degli utenti citate tra virgolette restano come sono. Una stringa vuota resta vuota.
Rispondi SOLO con il JSON tradotto.

${JSON.stringify(values)}`,
    }], { temperature: 0.1, max_tokens: 4000 })
    const m = /\{[\s\S]*\}/.exec(String(r.text || ''))
    if (!m) return values
    const j = JSON.parse(m[0])
    const out: any = { ...values }
    for (const k of Object.keys(values)) if (typeof j[k] === 'string' && (j[k].trim() || !values[k])) out[k] = j[k].trim()
    return out
  } catch (e) {
    console.warn('report language', (e as Error).message)
    return values
  }
}
