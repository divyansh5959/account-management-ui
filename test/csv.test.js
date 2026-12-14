import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCSV, readLedger, writeLedger, parseDate, parseAmount, normalizeType, mapHeaders, decodeBytes, BOM } from '../js/csv.js';

test('parseCSV handles quotes, escaped quotes, commas and newlines inside quotes, CRLF and blank lines', () => {
  const text = 'a,b,c\r\n1,"hello, world","say ""hi"""\r\n\r\n2,"multi\nline",x\n3,,\n';
  assert.deepEqual(parseCSV(text), [
    ['a', 'b', 'c'],
    ['1', 'hello, world', 'say "hi"'],
    ['2', 'multi\nline', 'x'],
    ['3', '', ''],
  ]);
});

test('parseCSV strips a BOM and handles a last line without newline', () => {
  assert.deepEqual(parseCSV('﻿x,y\n1,2'), [['x', 'y'], ['1', '2']]);
});

test('mapHeaders maps aliases and keeps unknown columns as extras', () => {
  const { map, extras, renamed } = mapHeaders(['Date', 'Kind', 'Name', 'Amt', 'Remarks', 'Account']);
  assert.deepEqual(map.slice(0, 5), ['date', 'type', 'person', 'amount', 'note']);
  assert.deepEqual(extras, ['Account']);
  assert.equal(renamed, true);
});

test('parseDate reads ISO, day-first, month-first when forced, and month names', () => {
  assert.equal(parseDate('2026-03-04'), '2026-03-04');
  assert.equal(parseDate('04/03/2026'), '2026-03-04');
  assert.equal(parseDate('12/25/2026'), '2026-12-25');
  assert.equal(parseDate('5-Jan-26'), '2026-01-05');
  assert.equal(parseDate('Jan 5, 2026'), '2026-01-05');
  assert.equal(parseDate('31/02/2026'), null);
  assert.equal(parseDate('soon'), null);
});

test('parseAmount strips currency, separators and signs', () => {
  assert.equal(parseAmount('₹1,25,000.50'), 125000.5);
  assert.equal(parseAmount('Rs. 300'), 300);
  assert.equal(parseAmount('(450)'), 450);
  assert.equal(parseAmount('-20'), 20);
  assert.equal(parseAmount('abc'), null);
  assert.equal(parseAmount(''), null);
});

test('normalizeType maps synonyms and falls back to direction', () => {
  assert.equal(normalizeType('Loan Given'), 'lent');
  assert.equal(normalizeType('loan_taken'), 'borrowed');
  assert.equal(normalizeType('Repayment Received'), 'repayment_received');
  assert.equal(normalizeType('paid back'), 'repayment_paid');
  assert.equal(normalizeType('', 'in'), 'income');
  assert.equal(normalizeType('', 'out'), 'expense');
  assert.equal(normalizeType('mystery'), null);
});

test('round-trip: write(read(x)) is stable and keeps every field', () => {
  const text = readFileSync(new URL('../sample.csv', import.meta.url), 'utf8');
  const first = readLedger(text);
  assert.equal(first.records.filter((r) => r.issues.length).length, 0);
  const out = writeLedger(first.records, first.extras);
  const second = readLedger(out);
  assert.deepEqual(second.records, first.records);
  assert.equal(writeLedger(second.records, second.extras), out);
});

test('round-trip keeps tricky text, extra columns and unreadable rows verbatim', () => {
  const text = 'Date,Type,Person,Amount,Note,Account\n' +
    '01/02/2026,lent,"Rao, K",500,"said ""next week""\nmaybe",HDFC\n' +
    'someday,expense,,12,keep me,Cash\n';
  const { records, extras } = readLedger(text);
  assert.deepEqual(extras, ['Account']);
  assert.equal(records[0].person, 'Rao, K');
  assert.equal(records[0].note, 'said "next week"\nmaybe');
  assert.equal(records[0].date, '2026-02-01');
  assert.equal(records[1].issues.length, 1);
  const back = readLedger(writeLedger(records, extras)).records;
  assert.equal(back[0].note, records[0].note);
  assert.equal(back[0].extra.Account, 'HDFC');
  assert.equal(back[1].date, 'someday');
  assert.equal(back[1].note, 'keep me');
  assert.equal(back[1].id, records[1].id);
});

test('Excel-style input: UTF-8 BOM, CRLF and quoted fields are read cleanly', () => {
  const bytes = new TextEncoder().encode('﻿Date,Type,Person,Amount,Note\r\n05/01/2026,Loan given,"Iyer, A","₹2,500","rent, Jan"\r\n');
  const { records } = readLedger(decodeBytes(bytes));
  assert.equal(records.length, 1);
  assert.equal(records[0].date, '2026-01-05');
  assert.equal(records[0].type, 'lent');
  assert.equal(records[0].person, 'Iyer, A');
  assert.equal(records[0].amount, 2500);
  assert.equal(records[0].note, 'rent, Jan');
});

test('Windows-1252 ("ANSI") bytes are decoded instead of garbled', () => {
  const bytes = Uint8Array.from([0x6e, 0x6f, 0x74, 0x65, 0x0d, 0x0a, 0x63, 0x61, 0x66, 0xe9]); // "note\r\ncafé" in cp1252
  assert.equal(decodeBytes(bytes), 'note\r\ncafé');
});

test('written CSV starts with a UTF-8 BOM and uses CRLF only', () => {
  const out = writeLedger(readLedger('date,type,amount\n2026-01-01,income,5\n').records);
  assert.ok(out.startsWith(BOM));
  assert.equal(out.replace(/\r\n/g, '').includes('\n'), false);
  assert.ok(out.endsWith('\r\n'));
});

test('readLedger reports missing required columns', () => {
  assert.deepEqual(readLedger('person,note\nA,b\n').missing, ['date', 'type', 'amount']);
});
