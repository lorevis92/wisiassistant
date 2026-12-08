/**
 * Plain words for crawl errors. The client and the agency never read library names or stack lines: a page that fails
 * gets one sentence, a file gets "Questo è un file, non una pagina web", and the crawler's own text stays available
 * behind "Dettagli tecnici" (TechDetails in components/CrawlErrors.jsx).
 */

// files that are not web pages (same list as FILE_EXT in crawler/main.py; PDFs are not here)
const FILE_EXT = /\.(rtf|odt|ods|odp|odg|docx?|docm|dotx?|xlsx?|xlsm|xlsb|xltx?|csv|tsv|pptx?|ppsx?|potx?|key|pages|numbers|zip|rar|7z|gz|tgz|tar|bz2|xz|jpe?g|png|gif|webp|svg|bmp|tiff?|heic|heif|avif|ico|psd|ai|eps|indd|mp3|mp4|m4a|m4v|wav|ogg|oga|opus|flac|webm|avi|mov|wmv|flv|mkv|mpe?g|exe|msi|dmg|pkg|apk|iso|bin|ics|vcf|epub|mobi|woff2?|ttf|otf|eot|dwg|dxf|stl|kmz?|gpx)$/i

export function isFileUrl(url) {
  let path = String(url || '')
  try { path = new URL(path).pathname } catch { path = path.split(/[?#]/)[0] }
  return FILE_EXT.test(path)
}

export const PAGE_FAIL = 'Questa pagina non ha dato risultati: non si apre o non è una pagina leggibile.'
export const FILE_FAIL = 'Questo è un file, non una pagina web.'

/** One failed page: { file, text, tech }. */
export function pageError(url, detail) {
  const tech = String(detail || '').replace(/^Ultimo tentativo fallito:\s*/, '')
  const file = isFileUrl(url) || /^File, non una pagina web/i.test(tech)
  return { file, text: file ? FILE_FAIL : PAGE_FAIL, tech }
}

// leftovers of a technical message (library names, code lines, network codes)
const TECH = /traceback|exception|error:|errno|crawl4ai|playwright|chromium|browsertype|net::|err_[a-z_]+|file "|line \d+|\.py\b|asyncio|httpx|runtimeerror|keyerror|typeerror|valueerror|status code|http \d{3}/i
const GENERIC = 'Il crawling si è fermato per un problema tecnico del servizio di lettura: riprova tra qualche minuto.'

/**
 * A job's message (wa_crawl_jobs.error, wa_clients.last_recrawl_error): { text, tech }. The crawler writes the readable
 * part first and the technical cause after "Motivo principale"; older messages are rewritten in the same words.
 */
export function jobMessage(msg) {
  const m = String(msg || '').trim()
  if (!m) return { text: '', tech: '' }
  let text = m, tech = ''
  const old = m.match(/^(Controllo iniziale: .*?) \(motivo principale, \d+: (.*)\)\. (Il sito potrebbe.*)$/) // before 2026-12
  if (old) { text = `${old[1]}. ${old[3]}`; tech = old[2] } else {
    const i = m.search(/\s*Motivo principale/)
    if (i >= 0) { text = m.slice(0, i).trim(); tech = m.slice(i).trim().replace(/^Motivo principale\s*/, '').replace(/^:\s*/, '') }
  }
  let r
  if ((r = text.match(/^Tutte le (\d+) pagine sono fallite\.?$/))) {
    text = r[1] === '1' ? 'La pagina non ha dato risultati: non si apre o non è una pagina leggibile.' : `Nessuna delle ${r[1]} pagine ha dato risultati: non si aprono o non sono pagine leggibili.`
  } else if ((r = text.match(/^(\d+) pagine su (\d+) non riuscite(.*)$/))) {
    text = `${r[1]} ${r[1] === '1' ? 'pagina' : 'pagine'} su ${r[2]} non ${r[1] === '1' ? 'ha' : 'hanno'} dato risultati${r[3]}`
  } else if ((r = text.match(/^Attenzione: il browser del crawler non si è avviato \((.*)\); le pagine sono state lette senza browser\.?$/))) {
    text = 'Attenzione: le pagine sono state lette in modo semplificato perché il browser del servizio di lettura non si è avviato.'; tech = r[1]
  }
  if (TECH.test(text)) { tech = [text, tech].filter(Boolean).join(' · '); text = GENERIC }
  return { text, tech }
}

export const toCheckLabel = (n) => `${n} ${n === 1 ? 'pagina' : 'pagine'} da controllare`

/**
 * What a finished job means: 'check' when it read its pages and only a few failed (fewer than the pages read), so
 * "Completato, 1 pagina da controllare" and never a red "Errore"; else the job's status. Jobs from before this rule
 * that were marked 'error' with as many failures as successes count as 'check' too.
 */
export function jobOutcome(j) {
  const errs = j?.error_count || 0, ok = j?.done_count || 0
  if (j?.status === 'done') return errs ? { kind: 'check', toCheck: errs } : { kind: 'done', toCheck: 0 }
  if (j?.status === 'error' && ok > 0 && errs > 0 && errs <= ok && /pagine su \d+ non (riuscite|hanno dato)/.test(j.error || '')) return { kind: 'check', toCheck: errs, legacy: true }
  return { kind: j?.status || '', toCheck: 0 }
}
