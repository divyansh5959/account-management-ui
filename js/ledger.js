// Balance and analytics math. Pure functions over normalised records (see csv.js).
//
// Each type moves cash and/or a person's balance:
//   type                cash        person balance (+ = they owe you)
//   income              +amount     -
//   expense             -amount     -
//   lent                -amount     +amount
//   borrowed            +amount     -amount
//   repayment_received  +amount     -amount
//   repayment_paid      -amount     +amount

export const EFFECTS = {
  income: { cash: 1, person: 0 },
  expense: { cash: -1, person: 0 },
  lent: { cash: -1, person: 1 },
  borrowed: { cash: 1, person: -1 },
  repayment_received: { cash: 1, person: -1 },
  repayment_paid: { cash: -1, person: 1 },
};

export const REPAYMENTS = new Set(['repayment_received', 'repayment_paid']);

const round2 = (n) => Math.round(n * 100) / 100;

export const isValid = (r) => !r.issues?.length && EFFECTS[r.type] && typeof r.amount === 'number';

/** Sort newest first; ties keep later rows first (rows are appended in entry order). */
export function byDateDesc(records) {
  return records.map((r, i) => [r, i]).sort((a, b) => (a[0].date < b[0].date ? 1 : a[0].date > b[0].date ? -1 : b[1] - a[1])).map((x) => x[0]);
}

/** Per-person ledger. Person names are matched case-insensitively and trimmed; first spelling wins. */
export function people(records) {
  const map = new Map();
  for (const r of records) {
    if (!isValid(r) || !r.person) continue;
    const key = r.person.trim().toLowerCase();
    if (!map.has(key)) {
      map.set(key, { name: r.person.trim(), balance: 0, lent: 0, borrowed: 0, received: 0, paid: 0, count: 0, lastPayment: null, lastActivity: null });
    }
    const p = map.get(key);
    p.count++;
    p.balance = round2(p.balance + EFFECTS[r.type].person * r.amount);
    if (r.type === 'lent') p.lent = round2(p.lent + r.amount);
    if (r.type === 'borrowed') p.borrowed = round2(p.borrowed + r.amount);
    if (r.type === 'repayment_received') p.received = round2(p.received + r.amount);
    if (r.type === 'repayment_paid') p.paid = round2(p.paid + r.amount);
    if (!p.lastActivity || r.date >= p.lastActivity.date) p.lastActivity = r;
    if (REPAYMENTS.has(r.type) && (!p.lastPayment || r.date >= p.lastPayment.date)) p.lastPayment = r;
  }
  return [...map.values()].sort((a, b) => Math.abs(b.balance) - Math.abs(a.balance) || a.name.localeCompare(b.name));
}

/** Headline figures. `today` is an ISO date used for "this month". */
export function summary(records, today = new Date().toISOString().slice(0, 10)) {
  const valid = records.filter(isValid);
  const ppl = people(valid);
  let inflow = 0, outflow = 0, spent = 0, earned = 0, monthIn = 0, monthOut = 0;
  const month = today.slice(0, 7);
  let lastPayment = null, lastTransaction = null;
  for (const r of valid) {
    const sign = EFFECTS[r.type].cash;
    if (sign > 0) inflow += r.amount; else outflow += r.amount;
    if (r.type === 'expense') spent += r.amount;
    if (r.type === 'income') earned += r.amount;
    if (r.date.slice(0, 7) === month) { if (sign > 0) monthIn += r.amount; else monthOut += r.amount; }
    if (REPAYMENTS.has(r.type) && (!lastPayment || r.date >= lastPayment.date)) lastPayment = r;
    if (!lastTransaction || r.date >= lastTransaction.date) lastTransaction = r;
  }
  const owedToMe = round2(ppl.filter((p) => p.balance > 0).reduce((s, p) => s + p.balance, 0));
  const iOwe = round2(ppl.filter((p) => p.balance < 0).reduce((s, p) => s - p.balance, 0));
  return {
    owedToMe,
    iOwe,
    netBalance: round2(owedToMe - iOwe),
    inflow: round2(inflow),
    outflow: round2(outflow),
    cashFlow: round2(inflow - outflow),
    spent: round2(spent),
    earned: round2(earned),
    monthIn: round2(monthIn),
    monthOut: round2(monthOut),
    lastPayment,
    lastTransaction,
    count: valid.length,
    invalid: records.length - valid.length,
    people: ppl,
  };
}

/** Inflow vs outflow per calendar month, oldest first, for the last `months` months ending at the latest entry or `today`. */
export function monthly(records, months = 12, today = new Date().toISOString().slice(0, 10)) {
  const valid = records.filter(isValid);
  const latest = valid.reduce((m, r) => (r.date > m ? r.date : m), '');
  const end = latest && latest.slice(0, 7) > today.slice(0, 7) ? latest : today;
  let y = +end.slice(0, 4), m = +end.slice(5, 7);
  const keys = [];
  for (let i = 0; i < months; i++) {
    keys.unshift(`${y}-${String(m).padStart(2, '0')}`);
    m--; if (m === 0) { m = 12; y--; }
  }
  const buckets = new Map(keys.map((k) => [k, { month: k, inflow: 0, outflow: 0 }]));
  for (const r of valid) {
    const b = buckets.get(r.date.slice(0, 7));
    if (!b) continue;
    if (EFFECTS[r.type].cash > 0) b.inflow = round2(b.inflow + r.amount); else b.outflow = round2(b.outflow + r.amount);
  }
  return [...buckets.values()];
}

/** Spending by category (expenses only), largest first. */
export function categories(records) {
  const map = new Map();
  for (const r of records) {
    if (!isValid(r) || r.type !== 'expense') continue;
    const k = r.category || 'Uncategorised';
    map.set(k, round2((map.get(k) ?? 0) + r.amount));
  }
  return [...map.entries()].map(([category, total]) => ({ category, total })).sort((a, b) => b.total - a.total);
}

/** Running totals after each day with entries: net lending balance (owed to you − you owe) and cumulative cash flow. */
export function balanceSeries(records) {
  const valid = records.filter(isValid).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const out = [];
  let net = 0, cash = 0;
  for (const r of valid) {
    net = round2(net + EFFECTS[r.type].person * r.amount);
    cash = round2(cash + EFFECTS[r.type].cash * r.amount);
    const last = out[out.length - 1];
    if (last && last.date === r.date) { last.net = net; last.cash = cash; } else out.push({ date: r.date, net, cash });
  }
  return out;
}
