// CSV parsing, header mapping, row normalisation and serialisation.
// Pure functions, no DOM: shared by the app and the Node tests.
//
// Schema: account,date,description,person,in,out,note,transfer_id,kind
//   in / out are plain positive amounts; one of them is empty.
//   account defaults to "Personal" when the column is missing or blank (files from v1.0.0).
//   transfer_id is blank for normal rows; the two rows of a transfer between accounts share one value.
//   kind is blank for normal rows and "opening" for an account's opening balance (In: money I have, Out: money I owe,
//   both empty for 0). Files without the column (before v1.4.0) load fine; it is added on the next save.

export const COLUMNS = ['account', 'date', 'description', 'person', 'in', 'out', 'note', 'transfer_id', 'kind'];
export const DEFAULT_ACCOUNT = 'Personal';

// Header names we recognise, matched case-insensitively with spaces, underscores, dashes and dots removed.
const HEADER_ALIASES = {
  account: ['account', 'acct', 'accountname', 'wallet', 'book', 'ledger', 'bank'],
  transfer_id: ['transferid', 'transfer', 'xfer', 'xferid', 'transferref'],
  kind: ['kind', 'rowkind'],
  date: ['date', 'txndate', 'transactiondate', 'day', 'when', 'paymentdate', 'valuedate'],
  description: ['description', 'desc', 'details', 'particulars', 'narration', 'item', 'title', 'what', 'purpose'],
  person: ['person', 'name', 'party', 'counterparty', 'with', 'contact', 'whom', 'payee', 'payer', 'from', 'to'],
  in: ['in', 'moneyin', 'inflow', 'credit', 'cr', 'received', 'income', 'deposit', 'receipt', 'amountin'],
  out: ['out', 'moneyout', 'outflow', 'debit', 'dr', 'paid', 'spent', 'expense', 'withdrawal', 'payment', 'amountout'],
  note: ['note', 'notes', 'memo', 'remarks', 'remark', 'comment', 'comments'],
  amount: ['amount', 'amt', 'value', 'sum'], // a single signed column: + is in, − is out
};

const squash = (s) => String(s ?? '').toLowerCase().replace(/[\s_\-./]+/g, '');

/** RFC 4180-style parser: quoted fields, "" escapes, commas and newlines inside quotes, CRLF/LF/CR, BOM. */
export function parseCSV(text) {
  const src = String(text ?? '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let i = 0;
  let inQuotes = false;
  while (i < src.length) {
    const c = src[i];
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i += 2; continue; }
        inQuotes = false; i++; continue;
      }
      field += c; i++; continue;
    }
    if (c === '"' && field.trim() === '') { field = ''; inQuotes = true; i++; continue; }
    if (c === ',') { row.push(field); field = ''; i++; continue; }
    if (c === '\r' || c === '\n') {
      row.push(field); field = '';
      rows.push(row); row = [];
      if (c === '\r' && src[i + 1] === '\n') i++;
      i++; continue;
    }
    field += c; i++;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((f) => f.trim() !== '')); // drop blank lines
}

/** Map header cells to canonical column names. Unknown headers are kept as extra columns. */
export function mapHeaders(headerRow) {
  const map = [];
  const used = new Set();
  const extras = [];
  headerRow.forEach((h, idx) => {
    const key = squash(h);
    const canon = Object.keys(HEADER_ALIASES).find((col) => !used.has(col) && HEADER_ALIASES[col].includes(key));
    if (canon) { used.add(canon); map[idx] = canon; }
    else { const name = String(h).trim() || `column_${idx + 1}`; map[idx] = { extra: name }; extras.push(name); }
  });
  return { map, extras, found: used };
}

/** Amount text to a positive number: strips currency, spaces and thousands separators. Empty -> null. */
export function parseAmount(value) {
  let s = String(value ?? '').trim();
  if (!s) return null;
  s = s.replace(/^\((.*)\)$/, '$1');
  s = s.replace(/^[^\d\-]+/, '').replace(/[^\d]+$/, ''); // leading "Rs. ", "₹", trailing "/-"
  s = s.replace(/[^\d.,\-]/g, '').replace(/,/g, '').replace(/^-/, '');
  if (!/^\d*\.?\d+$/.test(s)) return NaN;
  return Math.round(Number(s) * 100) / 100;
}

const isNegative = (value) => /^\s*(-|\()/.test(String(value ?? '').replace(/^[^\d\-(]+/, ''));

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function iso(y, m, d) {
  if (y < 100) y += 2000;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/**
 * Dates to ISO YYYY-MM-DD. Accepts YYYY-MM-DD, DD/MM/YYYY (default for slashes and dashes),
 * MM/DD/YYYY when the day cannot be the first part, and 5-Jan-2026 / 5 Jan 2026 / Jan 5, 2026.
 * shortcut: ambiguous 03/04/2026 is read day-first (India/UK); add a locale switch if US users need it.
 */
export function parseDate(value) {
  const s = String(value ?? '').trim();
  if (!s) return null;
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ].*)?$/);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
  if (m) {
    const a = +m[1], b = +m[2], y = +m[3];
    if (b > 12 && a <= 12) return iso(y, a, b);
    return iso(y, b, a);
  }
  m = s.match(/^(\d{1,2})[-\s/]([A-Za-z]{3,})[-\s/,]+(\d{2,4})$/);
  if (m) { const mi = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()); if (mi >= 0) return iso(+m[3], mi + 1, +m[1]); }
  m = s.match(/^([A-Za-z]{3,})\s+(\d{1,2}),?\s+(\d{2,4})$/);
  if (m) { const mi = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()); if (mi >= 0) return iso(+m[3], mi + 1, +m[2]); }
  return null;
}

let idCounter = 0;
/** In-memory row id for the grid. Not written to the file. */
export function newId() {
  idCounter = (idCounter + 1) % 1296;
  return 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6) + idCounter.toString(36);
}

/**
 * Turn a raw row (object keyed by canonical column) into a record.
 * Text that cannot be read (a bad date or amount) is kept as typed so a save never loses data;
 * the row carries `issues` and its unreadable amounts count as 0 in the totals.
 */
export function normalizeRecord(raw) {
  const issues = [];
  const date = parseDate(raw.date);
  if (raw.date && !date) issues.push(`Unreadable date "${raw.date}"`);
  let inText = raw.in, outText = raw.out;
  if (inText === undefined && outText === undefined && raw.amount !== undefined) {
    // single signed "amount" column
    if (isNegative(raw.amount)) outText = raw.amount; else inText = raw.amount;
  }
  const amount = (text, label) => {
    const n = parseAmount(text);
    if (Number.isNaN(n)) { issues.push(`Unreadable ${label} amount "${text}"`); return String(text); }
    return n; // number, or null when empty
  };
  return {
    id: raw.id || newId(),
    account: String(raw.account ?? '').trim() || DEFAULT_ACCOUNT,
    date: date ?? String(raw.date ?? '').trim(),
    description: String(raw.description ?? ''),
    person: String(raw.person ?? '').trim(),
    in: amount(inText, 'in'),
    out: amount(outText, 'out'),
    note: String(raw.note ?? ''),
    transfer_id: String(raw.transfer_id ?? '').trim(),
    kind: String(raw.kind ?? '').trim(),
    extra: raw.extra ?? {},
    issues,
  };
}

/** Parse CSV text into { records, extras, missing }. `missing` lists required columns not found. */
export function readLedger(text) {
  const rows = parseCSV(text);
  if (!rows.length) return { records: [], extras: [], missing: [] };
  const { map, extras, found } = mapHeaders(rows[0]);
  const missing = [];
  if (!found.has('date')) missing.push('date');
  if (!found.has('in') && !found.has('out') && !found.has('amount')) missing.push('in or out');
  const records = rows.slice(1).map((cells) => {
    const raw = { extra: {} };
    map.forEach((col, idx) => {
      const v = cells[idx] ?? '';
      if (typeof col === 'string') raw[col] = v; else raw.extra[col.extra] = v;
    });
    return normalizeRecord(raw);
  });
  return { records, extras, missing };
}

export function escapeField(v) {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\r\n]/.test(s) || /^\s|\s$/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export function formatAmount(n) {
  if (n === null || n === undefined) return '';
  if (typeof n !== 'number') return String(n);
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

export const BOM = '\uFEFF';

/**
 * Records back to CSV text: the standard columns, then any extra columns from the source file.
 * Starts with a UTF-8 BOM and uses CRLF line endings so Excel on Windows opens it cleanly (₹ and accents intact).
 */
export function writeLedger(records, extras = []) {
  const lines = [[...COLUMNS, ...extras].map(escapeField).join(',')];
  for (const r of records) {
    const cells = [r.account, r.date, r.description, r.person, formatAmount(r.in), formatAmount(r.out), r.note, r.transfer_id, r.kind ?? '',
      ...extras.map((e) => r.extra?.[e] ?? '')];
    lines.push(cells.map(escapeField).join(','));
  }
  return BOM + lines.join('\r\n') + '\r\n';
}

export const TEMPLATE_CSV = BOM + COLUMNS.join(',') + '\r\n';

/** Decode file bytes: UTF-8 (with or without BOM); if the bytes are not valid UTF-8, assume an Excel "ANSI" export (Windows-1252). */
export function decodeBytes(buf) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); }
  catch { return new TextDecoder('windows-1252').decode(buf); }
}
