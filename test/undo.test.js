import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createUndo, undoStep, UNDO_LIMIT } from '../js/undo.js';
import { readLedger } from '../js/csv.js';
import { entryRecords, replaceEntry, removeEntry, entryRows, accounts } from '../js/ledger.js';

const base = () => readLedger([
  'account,date,description,person,in,out,note,transfer_id',
  'Personal,2026-10-01,Salary,Acme,85000,,,',
  'Personal,2026-10-10,Saving,→ Savings,,20000,,t1',
  'Savings,2026-10-10,Saving,← Personal,20000,,,t1',
].join('\r\n')).records;

test('push / pop / peek / size / clear', () => {
  const u = createUndo();
  assert.equal(u.size, 0);
  assert.equal(u.pop(), undefined);
  u.push({ n: 1 });
  u.push({ n: 2 });
  assert.equal(u.size, 2);
  assert.deepEqual(u.peek(), { n: 2 });
  assert.deepEqual(u.pop(), { n: 2 });
  assert.deepEqual(u.pop(), { n: 1 });
  assert.equal(u.size, 0);
  u.push({ n: 3 });
  u.clear();
  assert.equal(u.size, 0);
  assert.equal(u.peek(), undefined);
});

test('keeps only the last 20 steps', () => {
  const u = createUndo();
  assert.equal(UNDO_LIMIT, 20);
  for (let i = 1; i <= 25; i++) u.push({ n: i });
  assert.equal(u.size, 20);
  const popped = [];
  while (u.size) popped.push(u.pop().n);
  assert.deepEqual(popped, Array.from({ length: 20 }, (_, i) => 25 - i)); // 25 … 6; 1–5 dropped
});

test('undoStep names the action and spots transfers', () => {
  const r = base();
  assert.equal(undoStep(r, [], [r[0]]).action, 'add');
  assert.equal(undoStep(r, [r[0]], []).action, 'delete');
  assert.equal(undoStep(r, [r[0]], [r[0]]).action, 'edit');
  assert.equal(undoStep(r, [r[1], r[2]], []).transfer, true);
  assert.equal(undoStep(r, [r[0]], []).transfer, false);
});

test('undo of an added transfer removes both rows', () => {
  const u = createUndo();
  let records = base();
  const list = accounts(records);
  const rows = entryRecords({ type: 'transfer', from: 'Personal', to: 'Savings', date: '2026-11-01', amount: '500', description: '', note: '' }, list);
  u.push(undoStep(records, [], rows));
  records = [...records, ...rows];
  assert.equal(records.length, 5);
  records = u.pop().records;
  assert.equal(records.length, 3);
  assert.ok(!records.some((r) => r.transfer_id === rows[0].transfer_id));
});

test('undo of a deleted or edited transfer puts back both original rows, in place', () => {
  const u = createUndo();
  const original = base();
  let records = original;
  const pair = entryRows(records[1], records);
  assert.equal(pair.length, 2);
  u.push(undoStep(records, pair, []));
  records = removeEntry(records, records[1]);
  assert.equal(records.length, 1);
  const list = accounts(original);
  const edited = entryRecords({ type: 'transfer', from: 'Personal', to: 'Savings', date: '2026-10-11', amount: '999', description: 'x', note: '', transferId: 't1' }, list);
  u.push(undoStep(records, [], edited)); // a later change on top
  records = [...records, ...edited];
  records = u.pop().records;
  records = u.pop().records;
  assert.deepEqual(records, original);
  assert.deepEqual(records.filter((r) => r.transfer_id === 't1'), pair); // both sides, same order

  const step = undoStep(original, pair, edited);
  const afterEdit = replaceEntry(original, pair, edited);
  assert.equal(afterEdit.filter((r) => r.transfer_id === 't1').every((r) => r.date === '2026-10-11'), true);
  assert.equal(step.transfer, true);
  assert.deepEqual(step.records.filter((r) => r.transfer_id === 't1'), pair);
});
