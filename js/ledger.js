// Totals, filters, accounts, entry validation and transfers. Pure functions, no DOM: shared by the app and the tests.
import { normalizeRecord } from './csv.js';

export const MAX_ACCOUNTS = 10;

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const round2 = (n) => Math.round(n * 100) / 100;
const same = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();

/** { totalIn, totalOut, balance } where balance = in − out. Sums in paise/cents to avoid float drift. */
export function totals(records) {
  let i = 0, o = 0;
  for (const r of records) { i += Math.round(num(r.in) * 100); o += Math.round(num(r.out) * 100); }
  return { totalIn: round2(i / 100), totalOut: round2(o / 100), balance: round2((i - o) / 100) };
}

/** transfer_ids that have exactly two rows: one money out and one money in. */
export function pairedTransfers(records) {
  const groups = new Map();
  for (const r of records) if (r.transfer_id) groups.set(r.transfer_id, [...(groups.get(r.transfer_id) ?? []), r]);
  const ok = new Set();
  for (const [id, rows] of groups) {
    if (rows.length === 2 && rows.some((r) => num(r.out) > 0) && rows.some((r) => num(r.in) > 0)) ok.add(id);
  }
  return ok;
}

/** A transfer row whose other side is missing (or the pair is malformed), e.g. after a hand edit. */
export const isOrphanTransfer = (r, paired) => !!r.transfer_id && !paired.has(r.transfer_id);

/** An account's opening balance row (kind=opening). */
export const isOpening = (r) => String(r.kind ?? '').trim().toLowerCase() === 'opening';

/**
 * Totals for the rows shown in a tab: { totalIn, totalOut, opening, balance }.
 * Total in and Total out leave out opening rows, and in the All tab also complete transfers: money moved between
 * your own accounts is not money in or out (an orphaned side still counts, because it does not net to zero).
 * Balance = opening + in − out, where opening is what the opening rows hold (In is money you have, Out money you owe).
 */
export function tabTotals(rows, { all = false, paired = new Set() } = {}) {
  const opening = totals(rows.filter(isOpening)).balance;
  const moves = totals(rows.filter((r) => !isOpening(r) && !(all && r.transfer_id && paired.has(r.transfer_id))));
  return { totalIn: moves.totalIn, totalOut: moves.totalOut, opening, balance: round2(opening + moves.balance) };
}

/**
 * Filter rows. account '' means every account; from/to are ISO dates (inclusive); search matches description
 * and note; person matches exactly (case-insensitive). Empty values match everything.
 */
export function matches(r, { account = '', from = '', to = '', search = '', person = '' } = {}) {
  if (account && !same(r.account, account)) return false;
  if (from && !(r.date >= from)) return false;
  if (to && !(r.date <= to)) return false;
  if (person && (isOpening(r) || !same(String(r.person ?? '').trim() || NO_NAME, person))) return false;
  const q = search.trim().toLowerCase();
  if (q && !`${r.description}\n${r.note}`.toLowerCase().includes(q)) return false;
  return true;
}

/** Distinct values of a field, first spelling wins, in order of first appearance. */
function distinct(records, field) {
  const seen = new Map();
  for (const r of records) { const v = String(r[field] ?? '').trim(); if (v && !seen.has(v.toLowerCase())) seen.set(v.toLowerCase(), v); }
  return [...seen.values()];
}

/** Distinct person names, sorted. Transfer rows ("→ Savings") and opening rows are not people; a blank is "(no name)". */
export const people = (records) => distinct(records.filter((r) => !r.transfer_id && !isOpening(r))
  .map((r) => ({ person: String(r.person ?? '').trim() || NO_NAME })), 'person').sort((a, b) => a.localeCompare(b));

export const NO_NAME = '(no name)';

/**
 * One row per person for the People view, in `account` ('' = every account):
 * { person, entries, totalIn, totalOut, balance, last } with balance = in − out and last the latest ISO date.
 * Opening rows and transfer rows are left out (a transfer's person is an account). Names group case-insensitively,
 * first spelling wins; a blank person (only possible in a hand-edited file) groups under "(no name)".
 * Sorted by the size of the balance, largest first, then by name.
 */
export function personTotals(rows, account = '') {
  const groups = new Map();
  for (const r of rows) {
    if (isOpening(r) || r.transfer_id || (account && !same(r.account, account))) continue;
    const name = String(r.person ?? '').trim() || NO_NAME;
    const g = groups.get(name.toLowerCase()) ?? { person: name, entries: 0, i: 0, o: 0, last: '' };
    g.entries++;
    g.i += Math.round(num(r.in) * 100);
    g.o += Math.round(num(r.out) * 100);
    if (/^\d{4}-\d{2}-\d{2}$/.test(r.date ?? '') && r.date > g.last) g.last = r.date;
    groups.set(name.toLowerCase(), g);
  }
  return [...groups.values()]
    .map(({ person, entries, i, o, last }) => ({ person, entries, totalIn: round2(i / 100), totalOut: round2(o / 100), balance: round2((i - o) / 100), last }))
    .sort((a, b) => Math.abs(b.balance) - Math.abs(a.balance) || a.person.localeCompare(b.person));
}

/** Account names in the order they first appear in the file, opening rows included. Empty for an empty file. */
export const accounts = (records) => distinct(records, 'account');

// ---------- accounts and opening balances ----------
// An opening form is { name?, amount, side: 'have' | 'owe', date }. amount '' means 0.

/** The opening row of an account, or null. If a hand edit left several, the first one is the account's opening. */
export const openingRow = (records, account) => records.find((r) => isOpening(r) && same(r.account, account)) ?? null;

/** Field name -> message for an opening balance form; with `existingAccounts`, the name of a new account is checked too. */
export function validateOpening(f, existingAccounts = null) {
  const e = {};
  if (existingAccounts) {
    const name = String(f.name ?? '').trim();
    if (!name) e.name = 'Enter a name for the account.';
    else if (name.length > 40) e.name = 'Keep the name under 40 characters.';
    else if (existingAccounts.some((a) => same(a, name))) e.name = `There is already an account called "${existingAccounts.find((a) => same(a, name))}".`;
    else if (existingAccounts.length >= MAX_ACCOUNTS) e.name = `You already have ${MAX_ACCOUNTS} accounts, the most this app allows.`;
  }
  const amount = String(f.amount ?? '').trim();
  if (amount && !AMOUNT_RE.test(amount)) e.amount = 'Use numbers only, with at most 2 decimals (for example 5000 or 5000.50).';
  if (f.side !== 'have' && f.side !== 'owe') e.side = 'Choose Money I have or Money I owe.';
  if (!String(f.date ?? '').trim()) e.date = 'Enter a date.';
  else if (!ISO_RE.test(f.date)) e.date = 'Enter a valid date.';
  return e;
}

/** The opening row for a valid form. A 0 opening keeps both In and Out empty, so the account stays in the file. */
export function openingRecord(account, f, extra = {}) {
  const amount = Number(String(f.amount ?? '').trim() || 0) > 0 ? String(f.amount).trim() : '';
  return normalizeRecord({ account: String(account).trim(), date: f.date, description: 'Opening balance', person: '',
    in: f.side === 'have' ? amount : '', out: f.side === 'owe' ? amount : '', note: '', transfer_id: '', kind: 'opening', extra: { ...extra } });
}

/** The opening form for an existing opening row (or for none: 0, as money you have). */
export function openingForm(row, today = '') {
  if (!row) return { amount: '', side: 'have', date: today };
  const owe = num(row.out) > 0 && !(num(row.in) > 0);
  return { amount: amountText(owe ? row.out : num(row.in) > 0 ? row.in : ''), side: owe ? 'owe' : 'have', date: row.date };
}

const openingText = (f) => {
  const n = Number(String(f.amount ?? '').trim() || 0);
  return n > 0 ? `${f.side === 'owe' ? 'Money I owe' : 'Money I have'} ${String(n)}` : '0';
};

/** What changed between two opening forms, as [{ label, from, to }] for the confirm dialog. */
export function openingChanges(before, after) {
  return [
    { label: 'Opening balance', from: openingText(before), to: openingText(after) },
    { label: 'Opening date', from: before.date ?? '', to: after.date ?? '' },
  ].filter((c) => c.from !== c.to);
}

// ---------- entries: what the Add / Edit form works with ----------
// A form is { type: 'in' | 'out' | 'transfer', account, date, description, person, amount, note, from, to, transferId }.
// Accounts are made in the Accounts window, so the form only picks existing ones.

const AMOUNT_RE = /^\d+(\.\d{1,2})?$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Field name -> message, for every problem with the form. Empty object means valid. */
export function validateEntry(f, existingAccounts = []) {
  const e = {};
  const blank = (v) => !String(v ?? '').trim();
  if (blank(f.date)) e.date = 'Enter a date.';
  else if (!ISO_RE.test(f.date)) e.date = 'Enter a valid date.';
  const amount = String(f.amount ?? '').trim();
  if (!amount) e.amount = 'Enter an amount.';
  else if (amount.startsWith('-')) e.amount = 'Enter the amount without a minus sign.';
  else if (!AMOUNT_RE.test(amount)) e.amount = 'Use numbers only, with at most 2 decimals (for example 1250 or 1250.50).';
  else if (Number(amount) <= 0) e.amount = 'The amount must be more than 0.';
  if (f.type === 'transfer') {
    if (blank(f.from)) e.from = 'Choose the account the money leaves.';
    if (blank(f.to)) e.to = 'Choose the account the money goes to.';
    else if (!e.from && same(f.from, f.to)) e.to = 'Choose a different account from "From".';
  } else {
    if (f.type !== 'in' && f.type !== 'out') e.type = 'Choose Money in or Money out.';
    if (blank(f.account)) e.account = 'Choose an account.';
    else if (existingAccounts.length && !existingAccounts.some((a) => same(a, f.account))) e.account = 'Choose one of your accounts.';
    if (blank(f.person)) e.person = 'Enter who the money came from or went to.';
  }
  return e;
}

/** The account a normal entry goes to, in the spelling the file already uses. */
export function entryAccount(f, existingAccounts = []) {
  const name = String(f.account ?? '').trim();
  return existingAccounts.find((a) => same(a, name)) ?? name;
}

export const newTransferId = () => 't' + Math.random().toString(36).slice(2, 8).padEnd(6, '0');

/** Records for a valid form. A transfer gives two rows sharing one transfer_id. `extra` keeps unknown columns. */
export function entryRecords(f, existingAccounts = [], extra = {}) {
  const base = { date: f.date, note: String(f.note ?? ''), extra: { ...extra } };
  const amount = String(f.amount).trim();
  if (f.type === 'transfer') {
    const id = f.transferId || newTransferId();
    const from = existingAccounts.find((a) => same(a, f.from)) ?? f.from.trim();
    const to = existingAccounts.find((a) => same(a, f.to)) ?? f.to.trim();
    const description = String(f.description ?? '').trim() || 'Transfer';
    return [
      normalizeRecord({ ...base, account: from, description, person: `→ ${to}`, out: amount, transfer_id: id }),
      normalizeRecord({ ...base, account: to, description, person: `← ${from}`, in: amount, transfer_id: id }),
    ];
  }
  return [normalizeRecord({
    ...base, account: entryAccount(f, existingAccounts), description: String(f.description ?? '').trim(),
    person: f.person.trim(), in: f.type === 'in' ? amount : '', out: f.type === 'out' ? amount : '',
  })];
}

/** The rows that make up the entry a row belongs to: both sides of a complete transfer, otherwise the row. */
export function entryRows(row, records) {
  if (!row.transfer_id) return [row];
  const rows = records.filter((r) => r.transfer_id === row.transfer_id);
  return pairedTransfers(rows).has(row.transfer_id) ? rows : [row];
}

const amountText = (n) => (typeof n === 'number' ? String(n) : String(n ?? ''));

/**
 * The form for editing a row's entry. A complete transfer opens as a transfer; an orphaned side opens as a
 * normal entry (saving it that way clears its transfer_id). A hand-edited row with both In and Out filled opens
 * as its net (In − Out) and carries `mixed: { in, out }` so the form can say so and the confirm can show it;
 * nothing is dropped without the user seeing it.
 */
export function entryForm(row, records) {
  const rows = entryRows(row, records);
  if (rows.length === 2) {
    const out = rows.find((r) => num(r.out) > 0), inn = rows.find((r) => r !== out);
    return { type: 'transfer', from: out.account, to: inn.account, date: out.date, description: out.description,
      amount: amountText(out.out), note: out.note, transferId: out.transfer_id, account: '', person: '' };
  }
  const base = { account: row.account, date: row.date, description: row.description, person: row.person,
    note: row.note, from: '', to: '', transferId: '' };
  if (num(row.in) > 0 && num(row.out) > 0) {
    const net = round2(row.in - row.out);
    return { ...base, type: net >= 0 ? 'in' : 'out', amount: String(Math.abs(net)), mixed: { in: row.in, out: row.out } };
  }
  const isIn = typeof row.in === 'number' && row.in > 0;
  return { ...base, type: isIn ? 'in' : (typeof row.out === 'number' && row.out > 0 ? 'out' : (row.in ? 'in' : 'out')),
    amount: amountText(isIn ? row.in : (row.out ?? row.in)) };
}

/** Replace an entry's rows with new ones, in the place the first old row was. Returns a new array. */
export function replaceEntry(records, oldRows, newRows) {
  const old = new Set(oldRows);
  const at = records.findIndex((r) => old.has(r));
  const rest = records.filter((r) => !old.has(r));
  const pos = at < 0 ? rest.length : records.slice(0, at).filter((r) => !old.has(r)).length;
  return [...rest.slice(0, pos), ...newRows, ...rest.slice(pos)];
}

/** Remove an entry: both sides of a complete transfer, otherwise just the row. */
export const removeEntry = (records, row) => replaceEntry(records, entryRows(row, records), []);

const LABELS = { type: 'Type', account: 'Account', from: 'From account', to: 'To account', date: 'Date',
  description: 'Description', person: 'Person', amount: 'Amount', note: 'Note' };
const TYPE_NAMES = { in: 'Money in', out: 'Money out', transfer: 'Transfer' };

/** What changed between two forms, as [{ label, from, to }] for the confirm dialog. */
export function entryChanges(before, after, existingAccounts = []) {
  const show = (f, k) => {
    if (k === 'type') return TYPE_NAMES[f.type] ?? '';
    if (k === 'account') return f.type === 'transfer' ? '' : entryAccount(f, existingAccounts);
    if (k === 'amount') return f.amount === '' || f.amount === undefined ? '' : String(Number(f.amount));
    if ((k === 'person') && f.type === 'transfer') return '';
    if ((k === 'from' || k === 'to') && f.type !== 'transfer') return '';
    return String(f[k] ?? '').trim();
  };
  const changes = Object.keys(LABELS)
    .filter((k) => !(before.mixed && (k === 'type' || k === 'amount')))
    .map((k) => ({ label: LABELS[k], from: show(before, k), to: show(after, k) }))
    .filter((c) => c.from !== c.to);
  if (before.mixed) { // a row with both In and Out is always rewritten, so the confirm always shows it
    const to = after.type === 'transfer' ? `Transfer ${show(after, 'amount')}` : `${TYPE_NAMES[after.type]} ${show(after, 'amount')}`;
    changes.unshift({ label: 'In / Out', from: `In ${before.mixed.in} and Out ${before.mixed.out}`, to });
  }
  return changes;
}
