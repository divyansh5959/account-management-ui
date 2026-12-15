import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCSV, readLedger, writeLedger, parseDate, parseAmount, mapHeaders, decodeBytes, BOM, COLUMNS, DEFAULT_ACCOUNT } from '../js/csv.js';

const strip = (records) => records.map(({ id, ...r }) => r); // ids are in-memory only

test('parseCSV handles quotes, escaped quotes, commas and newlines inside quotes, CRLF and blank lines', () => {
  const text = 'a,b,c\r\n1,"hello, world","say ""hi"""\r\n\r\n2,"multi\nline",x\n3,,\n';
  assert.deepEqual(parseCSV(text), [['a', 'b', 'c'], ['1', 'hello, world', 'say "hi"'], ['2', 'multi\nline', 'x'], ['3', '', '']]);
});

test('headers map case-insensitively, including common bank and Excel names; unknown columns are kept', () => {
  const { map, extras } = mapHeaders(['DATE', 'Particulars', 'Name', 'Credit', 'Debit', 'Remarks', 'Branch']);
  assert.deepEqual(map.slice(0, 6), ['date', 'description', 'person', 'in', 'out', 'note']);
  assert.deepEqual(extras, ['Branch']);
});

test('parseDate reads ISO, day-first, month-first when forced, and month names', () => {
  assert.equal(parseDate('2026-03-04'), '2026-03-04');
  assert.equal(parseDate('04/03/2026'), '2026-03-04');
  assert.equal(parseDate('12/25/2026'), '2026-12-25');
  assert.equal(parseDate('5-Jan-26'), '2026-01-05');
  assert.equal(parseDate('Jan 5, 2026'), '2026-01-05');
  assert.equal(parseDate('31/02/2026'), null);
});

test('parseAmount strips currency and separators; empty is null; junk is NaN', () => {
  assert.equal(parseAmount('₹1,25,000.50'), 125000.5);
  assert.equal(parseAmount('Rs. 300/-'), 300);
  assert.equal(parseAmount(''), null);
  assert.ok(Number.isNaN(parseAmount('abc')));
});

test('Excel-style input: UTF-8 BOM, CRLF, upper-case headers and quoted amounts', () => {
  const bytes = new TextEncoder().encode('﻿Date,Description,Person,In,Out,Note\r\n05/01/2026,Rent,,,"₹22,000","Jan, flat"\r\n');
  const { records, missing } = readLedger(decodeBytes(bytes));
  assert.deepEqual(missing, []);
  assert.equal(records[0].date, '2026-01-05');
  assert.equal(records[0].out, 22000);
  assert.equal(records[0].in, null);
  assert.equal(records[0].note, 'Jan, flat');
});

test('Windows-1252 ("ANSI") bytes are decoded instead of garbled', () => {
  assert.equal(decodeBytes(Uint8Array.from([0x63, 0x61, 0x66, 0xe9])), 'café');
});

test('a single signed amount column splits into in and out', () => {
  const { records } = readLedger('date,description,amount\n2026-01-01,Pay,500\n2026-01-02,Shop,-120\n2026-01-03,Fee,(30)\n');
  assert.deepEqual(records.map((r) => [r.in, r.out]), [[500, null], [null, 120], [null, 30]]);
});

test('round trip: write(read(sample.csv)) is stable and keeps every field', () => {
  const text = readFileSync(new URL('../sample.csv', import.meta.url), 'utf8');
  const first = readLedger(text);
  assert.equal(first.records.length, 28);
  assert.equal(first.records.filter((r) => r.issues.length).length, 0);
  const out = writeLedger(first.records, first.extras);
  const second = readLedger(out);
  assert.deepEqual(strip(second.records), strip(first.records));
  assert.equal(writeLedger(second.records, second.extras), out);
});

test('round trip keeps tricky text, extra columns and unreadable values verbatim', () => {
  const text = 'Date,Description,Person,In,Out,Note,Branch\n' +
    '01/02/2026,"Lunch, team",Rao,,450,"said ""next week""\nmaybe",HDFC\n' +
    'someday,Odd row,,lots,,keep me,Cash\n';
  const { records, extras } = readLedger(text);
  assert.equal(records[0].description, 'Lunch, team');
  assert.equal(records[1].issues.length, 2);
  const back = readLedger(writeLedger(records, extras)).records;
  assert.equal(back[0].note, 'said "next week"\nmaybe');
  assert.equal(back[0].extra.Branch, 'HDFC');
  assert.equal(back[1].date, 'someday');
  assert.equal(back[1].in, 'lots');
});

test('written CSV has the standard header, a UTF-8 BOM and CRLF only', () => {
  const out = writeLedger(readLedger('date,in\n2026-01-01,5\n').records);
  assert.ok(out.startsWith(BOM + COLUMNS.join(',') + '\r\n'));
  assert.equal(out.replace(/\r\n/g, '').includes('\n'), false);
  assert.ok(out.endsWith('\r\n'));
});

test('readLedger reports missing required columns', () => {
  assert.deepEqual(readLedger('person,note\nA,b\n').missing, ['date', 'in or out']);
});

test('account and transfer_id columns are read, and Account/Transfer ID headers map case-insensitively', () => {
  const { records, missing } = readLedger('Account,Date,In,Out,Transfer ID\nBusiness,2026-01-01,500,,\n Savings ,2026-01-02,,20,tabc123\n');
  assert.deepEqual(missing, []);
  assert.deepEqual(records.map((r) => [r.account, r.transfer_id]), [['Business', ''], ['Savings', 'tabc123']]);
});

test('legacy v1.0.0 CSV without an account column loads as Personal and gains the column on save', () => {
  const legacy = 'date,description,person,in,out,note\r\n2026-01-01,Salary,,500,,\r\n';
  const { records, extras } = readLedger(legacy);
  assert.equal(records[0].account, DEFAULT_ACCOUNT);
  assert.equal(records[0].account, 'Personal');
  const out = writeLedger(records, extras);
  assert.ok(out.startsWith(BOM + 'account,date,description,person,in,out,note,transfer_id,kind\r\n'));
  assert.ok(out.includes('\r\nPersonal,2026-01-01,Salary,,500,,,,\r\n'));
});

test('a v1.3 file without the kind column loads with every kind blank, and gains the column on save', () => {
  const v13 = 'account,date,description,person,in,out,note,transfer_id\r\nShop 1,2026-01-01,Sale,Ravi,500,,,\r\n';
  const { records, extras } = readLedger(v13);
  assert.equal(records[0].kind, '');
  assert.deepEqual(extras, []);
  const out = writeLedger(records, extras);
  assert.ok(out.startsWith(BOM + 'account,date,description,person,in,out,note,transfer_id,kind\r\n'));
  assert.ok(out.includes('\r\nShop 1,2026-01-01,Sale,Ravi,500,,,,\r\n'));
});

test('opening rows: kind=opening is read and written back, a 0 opening keeps In and Out empty', () => {
  const text = BOM + 'account,date,description,person,in,out,note,transfer_id,kind\r\n'
    + 'Personal,2026-01-01,Opening balance,,5000,,,,opening\r\n'
    + 'Shop 1,2026-01-01,Opening balance,,,1200.50,,,opening\r\n'
    + 'Shop 2,2026-01-01,Opening balance,,,,,,opening\r\n';
  const { records } = readLedger(text);
  assert.deepEqual(records.map((r) => [r.account, r.in, r.out, r.kind]),
    [['Personal', 5000, null, 'opening'], ['Shop 1', null, 1200.5, 'opening'], ['Shop 2', null, null, 'opening']]);
  assert.equal(writeLedger(records), text);
  assert.equal(readLedger('account,date,in,Kind\n,2026-01-01,5,OPENING\n').records[0].kind, 'OPENING');
});

test('a blank account cell also defaults to Personal', () => {
  assert.equal(readLedger('account,date,in\n,2026-01-01,5\n').records[0].account, 'Personal');
});
