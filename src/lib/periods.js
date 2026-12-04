// Generated from supabase/functions/_shared/periods.ts (npx esbuild … --format=esm): keep the two in sync.
const KIND_LABEL = { monthly: "Mensile", quarterly: "Trimestrale", semiannual: "Semestrale", annual: "Annuale", custom: "Periodo personalizzato" };
const MONTHS = ["gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno", "luglio", "agosto", "settembre", "ottobre", "novembre", "dicembre"];
const SPAN = { monthly: 1, quarterly: 3, semiannual: 6, annual: 12 };
const iso = (y, m, d) => new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);
const parts = (s) => {
  const [y, m, d] = s.split("-").map(Number);
  return { y, m: m - 1, d };
};
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
function periodOf(kind, ref) {
  const { y, m } = parts(ref);
  const span = SPAN[kind] || 1;
  const m0 = Math.floor(m / span) * span;
  return { start: iso(y, m0, 1), end: iso(y, m0 + span, 0) };
}
function periodLabel(kind, start, end) {
  const a = parts(start), b = parts(end);
  const whole = a.d === 1 && parts(iso(b.y, b.m + 1, 0)).d === b.d;
  if (whole && a.y === b.y) {
    const months = b.m - a.m + 1;
    if (months === 1) return cap(`${MONTHS[a.m]} ${a.y}`);
    if (months === 12) return `Anno ${a.y}`;
    const range = `${MONTHS[a.m]}\u2013${MONTHS[b.m]} ${a.y}`;
    if (months === 3 && a.m % 3 === 0) return `Trimestre ${range}`;
    if (months === 6 && a.m % 6 === 0) return `Semestre ${range}`;
    return cap(range);
  }
  const day = (p, withYear) => `${p.d} ${MONTHS[p.m]}${withYear ? ` ${p.y}` : ""}`;
  if (kind === "custom" || !whole) return a.y === b.y ? `${day(a, false)} \u2013 ${day(b, true)}` : `${day(a, true)} \u2013 ${day(b, true)}`;
  return `${cap(MONTHS[a.m])} ${a.y} \u2013 ${MONTHS[b.m]} ${b.y}`;
}
function previousPeriod(kind, start, end) {
  const a = parts(start);
  if (kind && SPAN[kind]) return periodOf(kind, iso(a.y, a.m, 0));
  const days = Math.round((Date.UTC(parts(end).y, parts(end).m, parts(end).d) - Date.UTC(a.y, a.m, a.d)) / 864e5) + 1;
  return { start: iso(a.y, a.m, a.d - days), end: iso(a.y, a.m, a.d - 1) };
}
function periodOptions(kind, today, n = 6) {
  if (!SPAN[kind]) return [];
  const out = [];
  let cur = periodOf(kind, today);
  for (let i = 0; i <= n; i++) {
    out.push({ ...cur, label: periodLabel(kind, cur.start, cur.end), current: i === 0 });
    cur = previousPeriod(kind, cur.start, cur.end);
  }
  return out;
}
function duePeriod(frequency, today) {
  if (!SPAN[frequency]) return null;
  const { y, m, d } = parts(today);
  if (d !== 1 || m % SPAN[frequency] !== 0) return null;
  return periodOf(frequency, iso(y, m, 0));
}
export {
  KIND_LABEL,
  duePeriod,
  periodLabel,
  periodOf,
  periodOptions,
  previousPeriod
};
