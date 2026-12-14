// CSV parsing, header mapping, row normalisation and serialisation.
// Pure functions, no DOM: shared by the app and the Node tests.

export const COLUMNS = ['id', 'date', 'type', 'person', 'category', 'amount', 'note'];

export const TYPES = ['expense', 'income', 'lent', 'borrowed', 'repayment_received', 'repayment_paid'];

export const TYPE_LABELS = {
  expense: 'Expense',
  income: 'Income',
  lent: 'Lent',
  borrowed: 'Borrowed',
  repayment_received: 'Repayment received',
  repayment_paid: 'Repayment paid',
};

// Header names we recognise, lower-cased with spaces/underscores/dashes removed.
const HEADER_ALIASES = {
  id: ['id', 'txnid', 'transactionid', 'ref', 'reference'],
  date: ['date', 'txndate', 'transactiondate', 'day', 'when', 'paymentdate'],
  type: ['type', 'kind', 'txntype', 'transactiontype', 'entrytype'],
  person: ['person', 'name', 'party', 'counterparty', 'with', 'contact', 'whom', 'payee', 'payer'],
  category: ['category', 'cat', 'head', 'group', 'tag'],
  amount: ['amount', 'amt', 'value', 'sum', 'rs', 'inr', 'money'],
  note: ['note', 'notes', 'description', 'desc', 'memo', 'remarks', 'remark', 'details', 'comment'],
  direction: ['direction', 'dir', 'flow', 'inout', 'drcr'],
};

const TYPE_ALIASES = {
  expense: ['expense', 'expenses', 'spent', 'spend', 'debit', 'dr', 'out', 'outflow', 'payment', 'purchase', 'bill'],
  income: ['income', 'credit', 'cr', 'in', 'inflow', 'salary', 'received', 'receipt', 'deposit'],
  lent: ['lent', 'lend', 'loangiven', 'gave', 'given', 'lentto', 'advance'],
  borrowed: ['borrowed', 'borrow', 'loantaken', 'took', 'taken', 'borrowedfrom'],
  repayment_received: ['repaymentreceived', 'repaidtome', 'gotback', 'received back', 'receivedback', 'collected'],
  repayment_paid: ['repaymentpaid', 'repaid', 'paidback', 'ipaid', 'returned', 'loanreturned', 'settled'],
};

const squash = (s) => String(s ?? '').toLowerCase().replace(/[\s_\-./]+/g, '');

/** RFC 4180-style parser: quoted fields, "" escapes, commas and newlines inside quotes, CRLF/LF/CR. */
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
  // Drop fully blank lines.
  return rows.filter((r) => r.some((f) => f.trim() !== ''));
}

/** Map header cells to canonical column names. Unknown headers are kept as extra columns. */
export function mapHeaders(headerRow) {
  const map = [];
  const used = new Set();
  const extras = [];
  headerRow.forEach((h, idx) => {
    const key = squash(h);
    let canon = null;
    for (const [col, aliases] of Object.entries(HEADER_ALIASES)) {
      if (!used.has(col) && aliases.includes(key)) { canon = col; break; }
    }
    if (canon) { used.add(canon); map[idx] = canon; }
    else { const name = String(h).trim() || `column_${idx + 1}`; map[idx] = { extra: name }; extras.push(name); }
  });
  const renamed = headerRow.some((h, idx) => typeof map[idx] === 'string' && String(h).trim() !== map[idx]);
  return { map, extras, renamed, found: used };
}

export function normalizeType(value, direction) {
  const key = squash(value);
  if (key) {
    for (const [type, aliases] of Object.entries(TYPE_ALIASES)) {
      if (type.replace(/_/g, '') === key || aliases.map(squash).includes(key)) return type;
    }
  }
  const dir = squash(direction);
  if (!key || key === 'cash' || key === 'txn') {
    if (['in', 'inflow', 'credit', 'cr', '+'].includes(dir)) return 'income';
    if (['out', 'outflow', 'debit', 'dr', '-'].includes(dir)) return 'expense';
  }
  return null;
}

/** Amount: strips currency symbols, spaces and thousands separators; "(500)" or "-500" -> 500. */
export function parseAmount(value) {
  let s = String(value ?? '').trim();
  if (!s) return null;
  s = s.replace(/^\((.*)\)$/, '$1');
  s = s.replace(/^[^\d\-]+/, '').replace(/[^\d]+$/, ''); // leading "Rs. ", "₹", trailing "/-"
  s = s.replace(/[^\d.,\-]/g, '').replace(/,/g, '').replace(/^-/, '');
  if (!/^\d*\.?\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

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
export function newId() {
  idCounter = (idCounter + 1) % 1296;
  return 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6) + idCounter.toString(36);
}

/**
 * Turn a raw row (object keyed by canonical column) into a record.
 * Rows that cannot be understood keep their original text so a save never loses data;
 * they carry `issues` and are left out of the figures.
 */
export function normalizeRecord(raw) {
  const issues = [];
  const date = parseDate(raw.date);
  if (!date) issues.push(raw.date ? `Unreadable date "${raw.date}"` : 'Missing date');
  const type = normalizeType(raw.type, raw.direction);
  if (!type) issues.push(raw.type ? `Unknown type "${raw.type}"` : 'Missing type');
  const amount = parseAmount(raw.amount);
  if (amount === null) issues.push(raw.amount ? `Unreadable amount "${raw.amount}"` : 'Missing amount');
  const person = String(raw.person ?? '').trim();
  if (type && ['lent', 'borrowed', 'repayment_received', 'repayment_paid'].includes(type) && !person) {
    issues.push('Loans and repayments need a person');
  }
  return {
    id: String(raw.id ?? '').trim() || newId(),
    date: date ?? String(raw.date ?? ''),
    type: type ?? String(raw.type ?? ''),
    person,
    category: String(raw.category ?? '').trim(),
    amount: amount ?? String(raw.amount ?? ''),
    note: String(raw.note ?? ''),
    extra: raw.extra ?? {},
    issues,
  };
}

/** Parse CSV text into { records, extras, renamed, missing }. */
export function readLedger(text) {
  const rows = parseCSV(text);
  if (!rows.length) return { records: [], extras: [], renamed: false, missing: [] };
  const { map, extras, renamed, found } = mapHeaders(rows[0]);
  const missing = ['date', 'type', 'amount'].filter((c) => !found.has(c) && !(c === 'type' && found.has('direction')));
  const records = rows.slice(1).map((cells) => {
    const raw = { extra: {} };
    map.forEach((col, idx) => {
      const v = cells[idx] ?? '';
      if (typeof col === 'string') raw[col] = v; else raw.extra[col.extra] = v;
    });
    return normalizeRecord(raw);
  });
  return { records, extras, renamed, missing };
}

export function escapeField(v) {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\r\n]/.test(s) || /^\s|\s$/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export function formatAmount(n) {
  if (typeof n !== 'number') return String(n ?? '');
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

/**
 * Records back to CSV text: canonical columns first, then any extra columns from the source file.
 * Starts with a UTF-8 BOM and uses CRLF line endings so Excel on Windows opens it cleanly (₹ and accents intact).
 */
export function writeLedger(records, extras = []) {
  const header = [...COLUMNS, ...extras];
  const lines = [header.map(escapeField).join(',')];
  for (const r of records) {
    const cells = [r.id, r.date, r.type, r.person, r.category, formatAmount(r.amount), r.note,
      ...extras.map((e) => r.extra?.[e] ?? '')];
    lines.push(cells.map(escapeField).join(','));
  }
  return BOM + lines.join('\r\n') + '\r\n';
}

export const BOM = '\uFEFF';

export const TEMPLATE_CSV = BOM + COLUMNS.join(',') + '\r\n';

/** Decode file bytes: UTF-8 (with or without BOM); if the bytes are not valid UTF-8, assume an Excel "ANSI" export (Windows-1252). */
export function decodeBytes(buf) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); }
  catch { return new TextDecoder('windows-1252').decode(buf); }
}
