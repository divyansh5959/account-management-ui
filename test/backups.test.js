import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backupName, backupTime, backupsOf, backupsToDelete, freeBackupName, KEEP_BACKUPS } from '../js/backups.js';

test('backup name is <csv name without .csv>-YYYY-MM-DD-HHmmss.csv in local time', () => {
  assert.equal(backupName('money.csv', new Date(2026, 0, 5, 9, 3, 7)), 'money-2026-01-05-090307.csv');
  assert.equal(backupName('Family Ledger.CSV', new Date(2026, 11, 31, 23, 59, 59)), 'Family Ledger-2026-12-31-235959.csv');
});

test('backupTime reads the local time back, and only for exact matches', () => {
  assert.deepEqual(backupTime('money.csv', 'money-2026-01-05-090307.csv'), new Date(2026, 0, 5, 9, 3, 7));
  for (const n of ['money.csv', 'money-2026-01-05-0903.csv', 'money-2026-01-05-090307.csv.bak', 'Money-2026-01-05-090307.csv',
    'money-notes-2026-01-05-090307.csv', 'other-2026-01-05-090307.csv', 'xmoney-2026-01-05-090307.csv', 'money-2026-01-05-090307 (1).csv']) {
    assert.equal(backupTime('money.csv', n), null, n);
  }
});

test('names with regex characters are matched literally', () => {
  assert.ok(backupTime('a+b (1).csv', 'a+b (1)-2026-01-05-090307.csv'));
  assert.equal(backupTime('a+b (1).csv', 'aab (1)-2026-01-05-090307.csv'), null);
});

test('a CSV whose name looks like another CSV\'s backup prefix is kept apart', () => {
  const names = ['money-2026-01-01-000000.csv', 'money-2026-2026-01-01-000000.csv'];
  assert.deepEqual(backupsOf('money.csv', names), ['money-2026-01-01-000000.csv']);
  assert.deepEqual(backupsOf('money-2026.csv', names), ['money-2026-2026-01-01-000000.csv']);
});

test('rotation keeps the newest 20 and deletes only older exact matches', () => {
  const backups = Array.from({ length: 23 }, (_, i) => backupName('money.csv', new Date(2026, 0, 1, 0, 0, i)));
  const others = ['money.csv', 'notes.txt', 'other-2026-01-01-000000.csv', 'money-2026-01-01-000000.csv.bak'];
  const shuffled = [...backups.slice(10), ...others, ...backups.slice(0, 10)];
  const del = backupsToDelete('money.csv', shuffled);
  assert.equal(KEEP_BACKUPS, 20);
  assert.deepEqual(del, backups.slice(0, 3).reverse()); // the three oldest
  assert.ok(others.every((o) => !del.includes(o)));
  assert.deepEqual(backupsToDelete('money.csv', backups.slice(0, 20)), []);
  assert.deepEqual(backupsToDelete('money.csv', backups.slice(0, 21)), [backups[0]]);
});

test('two saves in the same second get different names, in order', () => {
  const t = new Date(2026, 0, 5, 9, 3, 7);
  const first = freeBackupName('money.csv', t, []);
  const second = freeBackupName('money.csv', t, [first]);
  const third = freeBackupName('money.csv', t, [first, second]);
  assert.equal(first, 'money-2026-01-05-090307.csv');
  assert.equal(second, 'money-2026-01-05-090308.csv');
  assert.equal(third, 'money-2026-01-05-090309.csv');
  assert.deepEqual(backupsOf('money.csv', [first, third, second]), [third, second, first]);
});
