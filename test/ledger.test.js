import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeRecord, readLedger } from '../js/csv.js';
import { totals, matches, people } from '../js/ledger.js';

const rec = (date, description, inAmt, outAmt, person = '', note = '') =>
  normalizeRecord({ date, description, person, in: String(inAmt ?? ''), out: String(outAmt ?? ''), note });

const rows = [
  rec('2026-01-01', 'Salary', 50000, null),
  rec('2026-01-03', 'Groceries', null, 1200, '', 'weekly shop'),
  rec('2026-01-05', 'Lent to Asha', null, 10000, 'Asha'),
  rec('2026-02-02', 'Asha paid back', 4000, null, 'asha'),
  rec('2026-02-06', 'Fuel', null, 800.55),
  rec('2026-02-07', 'Odd', 'lots', null),
];

test('totals: in, out and balance; unreadable amounts count as 0', () => {
  assert.deepEqual(totals(rows), { totalIn: 54000, totalOut: 12000.55, balance: 41999.45 });
});

test('totals do not drift with decimals', () => {
  assert.deepEqual(totals([rec('2026-01-01', 'a', 0.1, null), rec('2026-01-01', 'b', 0.2, null)]), { totalIn: 0.3, totalOut: 0, balance: 0.3 });
});

test('totals of nothing are zero', () => {
  assert.deepEqual(totals([]), { totalIn: 0, totalOut: 0, balance: 0 });
});

test('filters: date range inclusive, search over description and note, person case-insensitive', () => {
  const pick = (f) => rows.filter((r) => matches(r, f)).map((r) => r.description);
  assert.deepEqual(pick({ from: '2026-01-03', to: '2026-02-02' }), ['Groceries', 'Lent to Asha', 'Asha paid back']);
  assert.deepEqual(pick({ search: 'WEEKLY' }), ['Groceries']);
  assert.deepEqual(pick({ person: 'ASHA' }), ['Lent to Asha', 'Asha paid back']);
  assert.equal(pick({}).length, rows.length);
});

test('totals over filtered rows', () => {
  assert.deepEqual(totals(rows.filter((r) => matches(r, { person: 'Asha' }))), { totalIn: 4000, totalOut: 10000, balance: -6000 });
});

test('people lists distinct names, first spelling wins', () => {
  assert.deepEqual(people(rows), ['Asha']);
});

test('sample.csv totals', () => {
  const { records } = readLedger(readFileSync(new URL('../sample.csv', import.meta.url), 'utf8'));
  assert.deepEqual(totals(records), { totalIn: 294675, totalOut: 131820, balance: 162855 });
});
