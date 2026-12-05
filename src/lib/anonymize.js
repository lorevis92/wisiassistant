// Generated from supabase/functions/_shared/anonymize.ts (npx esbuild … --format=esm): keep the two in sync.
const PLACEHOLDER = {
  name: "[nome]",
  email: "[email]",
  phone: "[telefono]",
  address: "[indirizzo]",
  tax_code: "[codice fiscale]",
  iban: "[IBAN]",
  protocol: "[numero di protocollo]",
  document: "[numero di documento]",
  other: "[dato personale]"
};
const TYPE_LABEL = {
  name: "Nome",
  email: "Email",
  phone: "Telefono",
  address: "Indirizzo",
  tax_code: "Codice fiscale",
  iban: "IBAN",
  protocol: "Protocollo / pratica",
  document: "Documento",
  other: "Altro dato personale"
};
const RULES = [
  ["email", /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi],
  ["iban", /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}(?:\s?[A-Z0-9]{1,4})?\b/g],
  ["tax_code", /\b[A-Z]{6}\d{2}[A-EHLMPRST]\d{2}[A-Z]\d{3}[A-Z]\b/gi],
  ["phone", /(?<![\w/])(?:\+\d{1,3}[\s.-]?)?(?:\(?0\d{1,4}\)?[\s.-]?\d{3,4}[\s.-]?\d{2,5}|3\d{2}[\s.-]?\d{3}[\s.-]?\d{3,4})(?![\w/])/g],
  ["protocol", /\b(?:prot(?:ocollo)?\.?|pratica|fascicolo|istanza|domanda|segnalazione|ticket|richiesta)\s*(?:n\.?|nr\.?|num(?:ero)?\.?)?\s*[:#°]?\s*([A-Z]{0,4}[-/]?\d[\dA-Z/.-]{2,})/gi],
  ["document", /\b(?:carta d['’]identit[àa]|c\.?\s?i\.?|passaporto|patente|documento|tessera|codice cliente|n\.?\s?cliente|matricola|targa)\s*(?:n\.?|nr\.?|num(?:ero)?\.?)?\s*[:#°]?\s*([A-Z0-9]{2,}[A-Z0-9-]{3,})/gi],
  ["address", /\b(?:via|viale|piazza|piazzale|corso|vicolo|largo|strada|contrada|localit[àa]|loc\.)\s+(?:[A-ZÀ-Ý][\wÀ-ÿ'’.]*|d[ei]l?l?[aoe']?|de|di|del|della|san|santa)(?:\s+(?:[A-ZÀ-Ý][\wÀ-ÿ'’.]*|d[ei]l?l?[aoe']?|de|di|del|della)){0,4},?\s*\d{1,4}\s?[A-Za-z]?\b/g]
];
const NAME_INTRO = /\b(?:[Mm]i [Cc]hiamo|[Ii]l mio nome è|[Ii]l mio nome e'|[Ss]ono il signor|[Ss]ono la signora|[Ss]ono|SONO|[Ff]irmato|[Cc]ordiali saluti,?|[Ss]aluti,?|[Ss]ig\.?(?:ra)?|[Ss]ignor[a]?|[Dd]ott\.?(?:ssa)?|[Ii]ng\.|[Aa]vv\.|[Gg]eom\.)\s+((?:[A-ZÀ-Ý][a-zà-ÿ'’]+)(?:\s+[A-ZÀ-Ý][a-zà-ÿ'’]+){0,2})/g;
const NOT_NAMES = /* @__PURE__ */ new Set(["Buongiorno", "Buonasera", "Salve", "Ciao", "Grazie", "Sono", "Vorrei", "Volevo", "Interessato", "Interessata", "Residente", "Iscritto", "Iscritta", "Titolare", "Cliente", "Il", "La", "Un", "Una", "In", "Di", "Da", "Del", "Della", "Qui", "Nuovo", "Nuova"]);
function detectPersonal(userTexts, known = {}) {
  const found = /* @__PURE__ */ new Map();
  const add = (original, type) => {
    const o = original.trim().replace(/[.,;:]+$/, "");
    if (o.length < 3 || found.has(o.toLowerCase())) return;
    found.set(o.toLowerCase(), { original: o, placeholder: PLACEHOLDER[type] || PLACEHOLDER.other, type, enabled: true, auto: true });
  };
  const addName = (n) => {
    const parts = n.trim().split(/\s+/).filter((p) => /^[A-ZÀ-Ý][a-zà-ÿ'’]{2,}$/.test(p) && !NOT_NAMES.has(p));
    if (!parts.length) return;
    add(parts.join(" "), "name");
    if (parts.length > 1) for (const p of parts) add(p, "name");
  };
  for (const t of userTexts) {
    for (const [type, rx] of RULES) for (const m of String(t).matchAll(rx)) add(m[1] || m[0], type);
    for (const m of String(t).matchAll(NAME_INTRO)) addName(m[1]);
  }
  for (const n of known.names || []) if (n && /^[A-ZÀ-Ýa-zà-ÿ'’ ]{3,60}$/.test(n) && !/^(tg|wa|web|whatsapp|telegram|instagram|messenger)-/i.test(n)) addName(n.replace(/\b\w/g, (c) => c.toUpperCase()));
  for (const e of known.emails || []) if (e) add(e, "email");
  for (const p of known.phones || []) if (p) add(p, "phone");
  return [...found.values()];
}
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function applyReplacements(text, reps) {
  let out = String(text ?? "");
  const list = reps.filter((r) => r.enabled !== false && r.original && r.original.trim().length >= 2).sort((a, b) => b.original.length - a.original.length);
  for (const r of list) {
    const o = r.original.trim();
    const word = /^[\wÀ-ÿ]/.test(o) ? "(?<![\\w\xC0-\xFF])" : "";
    const end = /[\wÀ-ÿ]$/.test(o) ? "(?![\\w\xC0-\xFF])" : "";
    out = out.replace(new RegExp(`${word}${esc(o)}${end}`, "gi"), r.placeholder || PLACEHOLDER.other);
  }
  return out;
}
function mergeReplacements(a, b) {
  const seen = new Set(a.map((r) => r.original.toLowerCase()));
  return [...a, ...b.filter((r) => r.original && !seen.has(r.original.toLowerCase()))];
}
export {
  PLACEHOLDER,
  TYPE_LABEL,
  applyReplacements,
  detectPersonal,
  mergeReplacements
};
