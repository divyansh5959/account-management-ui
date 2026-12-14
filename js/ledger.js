// Totals over rows. Empty or unreadable amounts count as 0.

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const round2 = (n) => Math.round(n * 100) / 100;

/** { totalIn, totalOut, balance } where balance = in − out. Sums in paise/cents to avoid float drift. */
export function totals(records) {
  let i = 0, o = 0;
  for (const r of records) { i += Math.round(num(r.in) * 100); o += Math.round(num(r.out) * 100); }
  return { totalIn: round2(i / 100), totalOut: round2(o / 100), balance: round2((i - o) / 100) };
}

/**
 * Filter rows. from/to are ISO dates (inclusive), search matches description and note, person matches exactly
 * (case-insensitive). Empty values match everything.
 */
export function matches(r, { from = '', to = '', search = '', person = '' } = {}) {
  if (from && !(r.date >= from)) return false;
  if (to && !(r.date <= to)) return false;
  if (person && r.person.toLowerCase() !== person.toLowerCase()) return false;
  const q = search.trim().toLowerCase();
  if (q && !`${r.description}\n${r.note}`.toLowerCase().includes(q)) return false;
  return true;
}

/** Distinct person names, first spelling wins, sorted. */
export function people(records) {
  const seen = new Map();
  for (const r of records) if (r.person && !seen.has(r.person.toLowerCase())) seen.set(r.person.toLowerCase(), r.person);
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}
