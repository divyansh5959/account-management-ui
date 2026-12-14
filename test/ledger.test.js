import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRecord } from '../js/csv.js';
import { summary, people, monthly, categories, byDateDesc, balanceSeries } from '../js/ledger.js';

const rec = (date, type, amount, person = '', category = '') => normalizeRecord({ date, type, amount: String(amount), person, category });

const book = [
  rec('2026-01-01', 'income', 50000, '', 'Salary'),
  rec('2026-01-03', 'expense', 1200, '', 'Groceries'),
  rec('2026-01-05', 'lent', 10000, 'Asha'),
  rec('2026-01-10', 'borrowed', 3000, 'Vikram'),
  rec('2026-02-02', 'repayment_received', 4000, 'asha '),
  rec('2026-02-04', 'repayment_paid', 1000, 'Vikram'),
  rec('2026-02-06', 'expense', 800, '', 'Fuel'),
  rec('2026-02-07', 'lent', 500, 'Meera'),
  rec('2026-02-08', 'repayment_received', 500, 'Meera'),
  rec('bad', 'expense', 99999),
];

test('per-person balances follow the type rules and merge names case-insensitively', () => {
  const ppl = people(book);
  const byName = Object.fromEntries(ppl.map((p) => [p.name, p]));
  assert.equal(byName.Asha.balance, 6000);
  assert.equal(byName.Asha.lent, 10000);
  assert.equal(byName.Asha.received, 4000);
  assert.equal(byName.Vikram.balance, -2000);
  assert.equal(byName.Meera.balance, 0);
  assert.equal(byName.Asha.lastPayment.date, '2026-02-02');
  assert.equal(byName.Vikram.lastPayment.type, 'repayment_paid');
  assert.equal(ppl[0].name, 'Asha');
});

test('summary totals: owed, owe, net, cash flow, this month, last payment, invalid rows excluded', () => {
  const s = summary(book, '2026-02-15');
  assert.equal(s.owedToMe, 6000);
  assert.equal(s.iOwe, 2000);
  assert.equal(s.netBalance, 4000);
  assert.equal(s.inflow, 50000 + 3000 + 4000 + 500);
  assert.equal(s.outflow, 1200 + 10000 + 1000 + 800 + 500);
  assert.equal(s.cashFlow, 57500 - 13500);
  assert.equal(s.spent, 2000);
  assert.equal(s.monthIn, 4500);
  assert.equal(s.monthOut, 2300);
  assert.equal(s.lastPayment.person, 'Meera');
  assert.equal(s.invalid, 1);
  assert.equal(s.count, 9);
});

test('decimal amounts do not accumulate float error', () => {
  const s = summary([rec('2026-01-01', 'lent', 0.1, 'A'), rec('2026-01-02', 'lent', 0.2, 'A')], '2026-01-31');
  assert.equal(s.owedToMe, 0.3);
});

test('monthly buckets cover the window, oldest first, zero-filled', () => {
  const m = monthly(book, 3, '2026-03-10');
  assert.deepEqual(m.map((x) => x.month), ['2026-01', '2026-02', '2026-03']);
  assert.equal(m[0].inflow, 53000);
  assert.equal(m[0].outflow, 11200);
  assert.equal(m[2].inflow, 0);
});

test('monthly window wraps across the year boundary', () => {
  assert.deepEqual(monthly([], 3, '2026-01-15').map((x) => x.month), ['2025-11', '2025-12', '2026-01']);
});

test('categories sums expenses only', () => {
  assert.deepEqual(categories(book), [{ category: 'Groceries', total: 1200 }, { category: 'Fuel', total: 800 }]);
});

test('byDateDesc sorts newest first and keeps later-entered rows first on ties', () => {
  const a = rec('2026-01-01', 'income', 1), b = rec('2026-01-01', 'income', 2), c = rec('2026-02-01', 'income', 3);
  assert.deepEqual(byDateDesc([a, b, c]), [c, b, a]);
});

test('balanceSeries gives one running point per day, ending at the summary figures', () => {
  const series = balanceSeries(book);
  const s = summary(book, '2026-02-15');
  assert.equal(series.length, new Set(book.filter((r) => !r.issues.length).map((r) => r.date)).size);
  assert.deepEqual(series[0], { date: '2026-01-01', net: 0, cash: 50000 });
  assert.equal(series.at(-1).net, s.netBalance);
  assert.equal(series.at(-1).cash, s.cashFlow);
});
