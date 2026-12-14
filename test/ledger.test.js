import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeRecord, readLedger, writeLedger } from '../js/csv.js';
import {
  totals, matches, people, accounts, tabTotals, pairedTransfers, isOrphanTransfer, validateEntry, entryRecords,
  entryRows, entryForm, replaceEntry, removeEntry, entryChanges, MAX_ACCOUNTS, NEW_ACCOUNT,
} from '../js/ledger.js';

const rec = (date, description, inAmt, outAmt, person = '', note = '', account = '') =>
  normalizeRecord({ account, date, description, person, in: String(inAmt ?? ''), out: String(outAmt ?? ''), note });

const rows = [
  rec('2026-01-01', 'Salary', 50000, null),
  rec('2026-01-03', 'Groceries', null, 1200, '', 'weekly shop'),
  rec('2026-01-05', 'Lent to Asha', null, 10000, 'Asha'),
  rec('2026-02-02', 'Asha paid back', 4000, null, 'asha'),
  rec('2026-02-06', 'Fuel', null, 800.55),
  rec('2026-02-07', 'Odd', 'lots', null),
];

const sample = () => readLedger(readFileSync(new URL('../sample.csv', import.meta.url), 'utf8')).records;
const valid = { type: 'out', account: 'Personal', newAccount: '', date: '2026-03-01', description: 'Tea', person: 'Ravi', amount: '120.50', note: '' };
const transferForm = { type: 'transfer', from: 'Personal', to: 'Savings', date: '2026-03-02', amount: '5000', note: 'March', description: '' };

// ---------- totals and filters ----------

test('totals: in, out and balance; unreadable amounts count as 0', () => {
  assert.deepEqual(totals(rows), { totalIn: 54000, totalOut: 12000.55, balance: 41999.45 });
});

test('totals do not drift with decimals, and nothing totals to zero', () => {
  assert.deepEqual(totals([rec('2026-01-01', 'a', 0.1, null), rec('2026-01-01', 'b', 0.2, null)]), { totalIn: 0.3, totalOut: 0, balance: 0.3 });
  assert.deepEqual(totals([]), { totalIn: 0, totalOut: 0, balance: 0 });
});

test('filters: date range inclusive, search over description and note, person case-insensitive', () => {
  const pick = (f) => rows.filter((r) => matches(r, f)).map((r) => r.description);
  assert.deepEqual(pick({ from: '2026-01-03', to: '2026-02-02' }), ['Groceries', 'Lent to Asha', 'Asha paid back']);
  assert.deepEqual(pick({ search: 'WEEKLY' }), ['Groceries']);
  assert.deepEqual(pick({ person: 'ASHA' }), ['Lent to Asha', 'Asha paid back']);
  assert.equal(pick({}).length, rows.length);
});

test('people lists distinct names, first spelling wins, and skips transfer rows', () => {
  assert.deepEqual(people(rows), ['Asha']);
  assert.ok(!people(sample()).some((p) => /^[→←]/.test(p)));
});

// ---------- accounts ----------

test('accounts in order of first appearance; Personal when the file is empty', () => {
  assert.deepEqual(accounts(sample()), ['Personal', 'Savings', 'Business']);
  assert.deepEqual(accounts([]), ['Personal']);
});

test('per-account totals: the account filter picks one account, case-insensitively', () => {
  const recs = sample();
  const forAcct = (a) => totals(recs.filter((r) => matches(r, { account: a })));
  assert.deepEqual(forAcct('Personal'), { totalIn: 297675, totalOut: 117210, balance: 180465 });
  assert.deepEqual(forAcct('business'), { totalIn: 42000, totalOut: 27299, balance: 14701 });
  assert.deepEqual(forAcct('Savings'), { totalIn: 20312.45, totalOut: 0, balance: 20312.45 });
});

test('All tab: complete transfers are left out of the totals; per-account tabs include them', () => {
  const recs = sample();
  const paired = pairedTransfers(recs);
  assert.deepEqual([...paired].sort(), ['t3x8b1z', 't7k2m9q']);
  assert.deepEqual(tabTotals(recs, { all: true, paired }), { totalIn: 324987.45, totalOut: 109509, balance: 215478.45 });
  // the same as the per-account balances added up
  const sum = accounts(recs).reduce((s, a) => s + totals(recs.filter((r) => matches(r, { account: a }))).balance, 0);
  assert.equal(Math.round(sum * 100) / 100, 215478.45);
  const savings = recs.filter((r) => matches(r, { account: 'Savings' }));
  assert.deepEqual(tabTotals(savings, { all: false, paired }), totals(savings));
});

test('an orphaned transfer side is flagged, still counts in All, and does not crash editing or deleting', () => {
  const recs = sample().filter((r) => !(r.transfer_id === 't3x8b1z' && r.account === 'Personal'));
  const paired = pairedTransfers(recs);
  const orphan = recs.find((r) => r.transfer_id === 't3x8b1z');
  assert.ok(isOrphanTransfer(orphan, paired));
  assert.ok(!isOrphanTransfer(recs.find((r) => r.transfer_id === 't7k2m9q'), paired));
  assert.equal(tabTotals([orphan], { all: true, paired }).totalOut, 15000);
  assert.deepEqual(entryRows(orphan, recs), [orphan]);
  assert.equal(entryForm(orphan, recs).type, 'out');
  assert.equal(removeEntry(recs, orphan).length, recs.length - 1);
});

// ---------- validation ----------

test('validation: a normal entry needs account, date, person and an amount over 0', () => {
  assert.deepEqual(validateEntry(valid, ['Personal']), {});
  const e = validateEntry({ ...valid, account: '', date: '', person: '  ', amount: '' }, ['Personal']);
  assert.deepEqual(Object.keys(e).sort(), ['account', 'amount', 'date', 'person']);
  assert.ok(validateEntry({ ...valid, type: '' }).type);
});

test('validation: amounts are numbers only, at most 2 decimals, no negatives, more than 0', () => {
  const amountError = (amount) => validateEntry({ ...valid, amount }, ['Personal']).amount;
  for (const ok of ['1', '1250', '1250.5', '1250.50', '0.01']) assert.equal(amountError(ok), undefined, ok);
  for (const bad of ['-5', '0', '0.00', '1.234', '1,250', 'abc', '1e3', '₹100', '.']) assert.ok(amountError(bad), bad);
});

test('validation: at most 10 accounts; an existing name typed as new is fine', () => {
  const ten = Array.from({ length: MAX_ACCOUNTS }, (_, i) => `A${i}`);
  assert.match(validateEntry({ ...valid, account: NEW_ACCOUNT, newAccount: 'Eleventh' }, ten).newAccount, /up to 10 accounts/);
  assert.deepEqual(validateEntry({ ...valid, account: NEW_ACCOUNT, newAccount: 'a3' }, ten), {});
  assert.deepEqual(validateEntry({ ...valid, account: NEW_ACCOUNT, newAccount: 'Ninth' }, ten.slice(0, 9)), {});
  assert.ok(validateEntry({ ...valid, account: NEW_ACCOUNT, newAccount: ' ' }, ['Personal']).newAccount);
});

test('validation: a transfer needs from, to (different), date and amount; person is not needed', () => {
  assert.deepEqual(validateEntry(transferForm, ['Personal', 'Savings']), {});
  assert.ok(validateEntry({ ...transferForm, to: 'personal' }).to);
  assert.deepEqual(Object.keys(validateEntry({ ...transferForm, from: '', to: '', amount: '0' })).sort(), ['amount', 'from', 'to']);
});

// ---------- entries and transfers ----------

test('a normal entry becomes one row; In or Out from the type', () => {
  const [r] = entryRecords({ ...valid, account: NEW_ACCOUNT, newAccount: ' personal ' }, ['Personal']);
  assert.deepEqual([r.account, r.in, r.out, r.person, r.transfer_id], ['Personal', null, 120.5, 'Ravi', '']);
  assert.equal(entryRecords({ ...valid, type: 'in' })[0].in, 120.5);
});

test('creating a transfer writes two rows that share a transfer_id', () => {
  const [out, inn] = entryRecords(transferForm, ['Personal', 'Savings']);
  assert.ok(/^t[a-z0-9]{6}$/.test(out.transfer_id));
  assert.equal(out.transfer_id, inn.transfer_id);
  assert.deepEqual([out.account, out.out, out.in, out.person, out.description], ['Personal', 5000, null, '→ Savings', 'Transfer']);
  assert.deepEqual([inn.account, inn.in, inn.out, inn.person, inn.note], ['Savings', 5000, null, '← Personal', 'March']);
  assert.ok(pairedTransfers([out, inn]).has(out.transfer_id));
  // and the file round-trips with both sides intact
  const back = readLedger(writeLedger([out, inn])).records;
  assert.deepEqual(back.map((r) => [r.account, r.transfer_id]), [['Personal', out.transfer_id], ['Savings', out.transfer_id]]);
});

test('editing either side of a transfer opens the transfer and updates both rows in place', () => {
  const recs = sample();
  const side = recs.find((r) => r.transfer_id === 't7k2m9q' && r.account === 'Savings');
  const form = entryForm(side, recs);
  assert.deepEqual([form.type, form.from, form.to, form.amount, form.date], ['transfer', 'Personal', 'Savings', '20000', '2026-10-10']);
  const edited = { ...form, amount: '25000', date: '2026-10-11', to: 'Business' };
  const changes = entryChanges(form, edited, accounts(recs));
  assert.deepEqual(changes.map((c) => `${c.label}: ${c.from} -> ${c.to}`), ['To account: Savings -> Business', 'Date: 2026-10-10 -> 2026-10-11', 'Amount: 20000 -> 25000']);
  const old = entryRows(side, recs);
  const next = replaceEntry(recs, old, entryRecords(edited, accounts(recs)));
  assert.equal(next.length, recs.length);
  const pair = next.filter((r) => r.transfer_id === 't7k2m9q');
  assert.deepEqual(pair.map((r) => [r.account, r.date, r.in, r.out]), [['Personal', '2026-10-11', null, 25000], ['Business', '2026-10-11', 25000, null]]);
  assert.equal(next.indexOf(pair[0]), recs.indexOf(old[0])); // stays where it was
});

test('deleting either side of a transfer deletes both', () => {
  const recs = sample();
  const side = recs.find((r) => r.transfer_id === 't3x8b1z' && r.account === 'Personal');
  const next = removeEntry(recs, side);
  assert.equal(next.length, recs.length - 2);
  assert.ok(!next.some((r) => r.transfer_id === 't3x8b1z'));
  assert.equal(removeEntry(recs, recs[0]).length, recs.length - 1);
});

test('editing a normal entry: the date is editable and the change list shows old -> new', () => {
  const recs = sample();
  const form = entryForm(recs[1], recs);
  assert.deepEqual([form.type, form.account, form.amount, form.date], ['out', 'Personal', '22000', '2026-10-02']);
  const edited = { ...form, date: '2026-10-03', amount: '22000.00' };
  assert.deepEqual(entryChanges(form, edited), [{ label: 'Date', from: '2026-10-02', to: '2026-10-03' }]);
  assert.deepEqual(entryChanges(form, form), []);
});

test('a row with both In and Out opens as its net and the confirm shows the change; nothing is dropped silently', () => {
  const row = normalizeRecord({ account: 'Personal', date: '2026-05-01', description: 'Shared bill', person: 'Neha', in: '500', out: '200.50' });
  const form = entryForm(row, [row]);
  assert.deepEqual([form.type, form.amount, form.mixed], ['in', '299.5', { in: 500, out: 200.5 }]);
  // saving the form untouched is still a change, and the confirm names it
  assert.deepEqual(entryChanges(form, { ...form }), [{ label: 'In / Out', from: 'In 500 and Out 200.5', to: 'Money in 299.5' }]);
  const [saved] = entryRecords(form, ['Personal']);
  assert.deepEqual([saved.in, saved.out], [299.5, null]);
  const neg = entryForm(normalizeRecord({ date: '2026-05-01', person: 'x', in: '100', out: '250' }), []);
  assert.deepEqual([neg.type, neg.amount], ['out', '150']);
  // a net of zero cannot be saved as an entry: the amount check says so
  const zero = entryForm(normalizeRecord({ date: '2026-05-01', person: 'x', in: '100', out: '100' }), []);
  assert.ok(validateEntry(zero, ['Personal']).amount);
});
