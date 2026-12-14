// UI: Tabler layout, Tabulator grid, ApexCharts. Data logic lives in csv.js / ledger.js / storage.js.
import { readLedger, writeLedger, normalizeRecord, newId, TYPES, TYPE_LABELS, TEMPLATE_CSV } from './csv.js';
import { summary, monthly, byDateDesc, balanceSeries, EFFECTS, isValid } from './ledger.js';
import * as fs from './storage.js';
import { initPWA } from './pwa.js';

const $ = (id) => document.getElementById(id);
const LOAN_TYPES = new Set(['lent', 'borrowed', 'repayment_received', 'repayment_paid']);
const BLUE = '#066fd1', RED = '#d63939';

const state = {
  records: [],
  extras: [],
  source: null, // { kind: 'file', handle, name, lastModified } | { kind: 'memory', name }
  dirty: false,
  saving: Promise.resolve(),
  drafts: new Map(), // id -> record for added rows not yet complete enough to save
  dir: null,
};
let grid = null;
let editingCell = null;
const charts = {};

// ---------- formatting ----------
let currency = localStorage.getItem('amui.currency') || 'INR';
let money, moneyShort;
function setCurrency(code) {
  currency = code;
  localStorage.setItem('amui.currency', code);
  const locale = code === 'INR' ? 'en-IN' : 'en-US';
  money = new Intl.NumberFormat(locale, { style: 'currency', currency: code, maximumFractionDigits: 2 });
  moneyShort = new Intl.NumberFormat(locale, { style: 'currency', currency: code, notation: 'compact', maximumFractionDigits: 1 });
}
setCurrency(currency);
const fmt = (n) => money.format(n);
const fmtShort = (n) => moneyShort.format(n);
const signed = (n) => (n > 0 ? '+' : n < 0 ? '−' : '') + fmt(Math.abs(n));
const fmtDate = (iso) => /^\d{4}-\d{2}-\d{2}$/.test(iso || '')
  ? new Date(iso + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
  : (iso || '');
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function h(tag, props = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) n.append(c);
  return n;
}
const icon = (name, cls = '') => h('i', { class: `ti ti-${name} ${cls}`.trim() });

// ---------- theme ----------
const isDark = () => document.documentElement.getAttribute('data-bs-theme') === 'dark';
function setTheme(mode) {
  document.documentElement.setAttribute('data-bs-theme', mode);
  localStorage.setItem('amui.theme', mode);
  $('themeBtn').replaceChildren(icon(mode === 'dark' ? 'sun' : 'moon'));
  for (const c of Object.values(charts)) c.updateOptions({ theme: { mode } }, false, false);
}

// ---------- loading ----------
function showError(msg) {
  $('startError').textContent = msg;
  $('startError').hidden = !msg;
}

function load(text, source) {
  const parsed = readLedger(text);
  if (parsed.missing.length && parsed.records.length) {
    throw new Error(`This CSV has no ${parsed.missing.join(', ')} column. See the CSV format in the README, or start a new ledger.`);
  }
  Object.assign(state, { records: parsed.records, extras: parsed.extras, source, dirty: false, renamed: parsed.renamed });
  state.drafts.clear();
  showError('');
  $('start').hidden = true;
  $('dashboard').hidden = false;
  $('fileStatus').hidden = false;
  $('switchBtn').hidden = false;
  grid.redraw(true); // the grid was built while hidden; size its columns now
  grid.replaceData(state.records.map(toRow)).then(() => updateTxSummary());
  render();
  setSaveState(source.kind === 'file' ? 'Connected: changes save to the file' : 'Not saved to a file yet', source.kind === 'file' ? 'ok' : '');
}

async function openHandle(handle, dir = null) {
  if (!(await fs.ensurePermission(handle))) throw new Error('Permission to edit the file was not given.');
  const { text, lastModified, name } = await fs.readHandle(handle);
  load(text, { kind: 'file', handle, name, lastModified });
  await fs.remember(dir ? { kind: 'folder', handle: dir, file: name } : { kind: 'file', handle });
}

const guard = (fn) => async (...a) => {
  try { await fn(...a); }
  catch (e) { if (e?.name !== 'AbortError') showError(e?.message || String(e)); }
};

function folderItem(label, onclick) {
  return h('button', { type: 'button', class: 'list-group-item list-group-item-action d-flex align-items-center', onclick },
    icon('file-spreadsheet', 'me-2 text-green'), label);
}

async function showFolder(dir) {
  state.dir = dir;
  const files = await fs.listCSVs(dir);
  $('folderTitle').textContent = files.length ? `CSV files in ${dir.name}` : `No CSV files in ${dir.name} yet`;
  $('folderList').replaceChildren(...files.map((f) => folderItem(f.name, guard(() => openHandle(f, dir)))));
  $('folderPanel').hidden = false;
  $('newFileForm').hidden = false;
}

function showFallbackFolder(fileList) {
  const files = [...fileList].filter((f) => /\.csv$/i.test(f.name)).sort((a, b) => a.name.localeCompare(b.name));
  $('folderTitle').textContent = files.length ? 'CSV files in that folder' : 'No CSV files in that folder';
  $('folderList').replaceChildren(...files.map((f) => folderItem(f.webkitRelativePath || f.name, guard(async () => {
    const { text, name } = await fs.readUpload(f);
    load(text, { kind: 'memory', name });
  }))));
  $('folderPanel').hidden = false;
  $('newFileForm').hidden = true;
}

function backToStart() {
  if (state.dirty && !confirm('You have changes that are not downloaded yet. Leave anyway?')) return;
  state.dirty = false;
  $('dashboard').hidden = true;
  $('start').hidden = false;
  $('fileStatus').hidden = true;
  $('switchBtn').hidden = true;
  $('downloadBtn').hidden = true;
  if (state.dir) showFolder(state.dir).catch(() => {});
  initReconnect();
}

async function initReconnect() {
  $('reconnect').hidden = true;
  if (!fs.hasFS) return;
  const saved = await fs.recall();
  if (!saved?.handle) return;
  $('reconnectBtn').replaceChildren(icon('plug-connected', 'me-2'),
    saved.kind === 'folder' ? `Reopen ${saved.file} in ${saved.handle.name}` : `Reopen ${saved.handle.name}`);
  $('reconnectBtn').onclick = guard(async () => {
    if (saved.kind === 'folder') {
      if (!(await fs.ensurePermission(saved.handle))) throw new Error('Permission to the folder was not given.');
      const fh = await saved.handle.getFileHandle(saved.file).catch(() => null);
      if (fh) await openHandle(fh, saved.handle); else await showFolder(saved.handle);
    } else {
      await openHandle(saved.handle);
    }
  });
  $('reconnect').hidden = false;
}

// ---------- saving ----------
function setSaveState(text, kind = '') {
  $('fileName').textContent = state.source?.name ?? '';
  const s = $('saveState');
  s.replaceChildren(kind === 'ok' ? icon('check', 'me-1 text-green') : kind === 'err' || kind === 'warn' ? icon('alert-triangle', 'me-1 text-yellow') : '', text);
  $('downloadBtn').hidden = state.source?.kind !== 'memory' && kind !== 'err';
}

function persist() {
  const text = writeLedger(state.records, state.extras);
  if (state.source.kind !== 'file') {
    state.dirty = true;
    setSaveState('Changes not saved yet: download the updated CSV to keep them', 'warn');
    return;
  }
  setSaveState('Saving…');
  state.saving = state.saving.then(async () => {
    const src = state.source;
    try {
      const current = await src.handle.getFile();
      if (current.lastModified > src.lastModified) {
        const ok = confirm(`${src.name} was changed outside this page since it was opened.\n\nOK: overwrite it with what you see here.\nCancel: keep the file and reload it (your last change here is dropped).`);
        if (!ok) {
          const { text: fresh, lastModified } = await fs.readHandle(src.handle);
          load(fresh, { ...src, lastModified });
          setSaveState('Reloaded from file', 'warn');
          return;
        }
      }
      src.lastModified = await fs.writeHandle(src.handle, text);
      state.dirty = false;
      setSaveState(`Saved to file at ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`, 'ok');
    } catch (e) {
      state.dirty = true;
      setSaveState(`Could not save (${e.message}). Close the file in Excel, or download a copy.`, 'err');
    }
  });
}

function downloadCSV() {
  fs.download(state.source?.name || 'ledger.csv', writeLedger(state.records, state.extras));
  if (state.source?.kind === 'memory') {
    state.dirty = false;
    setSaveState('Downloaded: replace your old CSV with the downloaded file', 'ok');
  }
}

window.addEventListener('beforeunload', (e) => { if (state.dirty) { e.preventDefault(); e.returnValue = ''; } });

// ---------- grid ----------
const toRow = (r) => ({ ...r, issues: [...r.issues] });

function typeBadge(type, valid = true) {
  const inflow = EFFECTS[type]?.cash > 0;
  const color = !valid || !EFFECTS[type] ? 'yellow' : inflow ? 'blue' : 'red';
  return `<span class="badge bg-${color}-lt">${esc(TYPE_LABELS[type] ?? (type || 'Missing type'))}</span>`;
}

function buildGrid() {
  const typeValues = Object.fromEntries(TYPES.map((t) => [t, TYPE_LABELS[t]]));
  const personRequired = (cell, value) => !LOAN_TYPES.has(cell.getRow().getData().type) || String(value ?? '').trim() !== '';
  const suggest = { valuesLookup: 'all', autocomplete: true, freetext: true, allowEmpty: true, listOnEmpty: true };
  grid = new Tabulator('#grid', {
    index: 'id',
    height: '560px',
    layout: 'fitColumns',
    placeholder: 'No entries. Press Add entry to record your first one.',
    initialSort: [{ column: 'date', dir: 'desc' }],
    validationMode: 'blocking',
    // Tabulator's auto-resize observer redraws every row when the grid scrolls into view, which closes an open
    // cell editor. Resize on window size changes instead.
    autoResize: false,
    // Tabulator 6.7.1 maps printable characters to legacy key codes, so typing ' " ! # $ % & ( fires its
    // navigation/scroll bindings. Turn them off; Tab / Shift+Tab are handled below.
    keybindings: false,
    rowFormatter: (row) => row.getElement().classList.toggle('row-invalid', row.getData().issues?.length > 0),
    columns: [
      { title: 'Date', field: 'date', width: 140, sorter: 'string', editor: 'date', validator: ['required'],
        formatter: (c) => esc(fmtDate(c.getValue())), headerFilter: 'input', headerFilterPlaceholder: 'YYYY-MM' },
      { title: 'Type', field: 'type', width: 190, editor: 'list', editorParams: { values: typeValues }, validator: ['required'],
        formatter: (c) => typeBadge(c.getValue(), !c.getRow().getData().issues?.length),
        headerFilter: 'list', headerFilterParams: { values: typeValues, clearable: true }, headerFilterPlaceholder: 'All types' },
      { title: 'Person', field: 'person', width: 170, editor: 'list', editorParams: suggest, validator: [{ type: personRequired }],
        headerFilter: 'input', headerFilterPlaceholder: 'Anyone', formatter: (c) => esc(c.getValue()) },
      { title: 'Category', field: 'category', width: 150, editor: 'list', editorParams: suggest,
        headerFilter: 'input', headerFilterPlaceholder: 'Any', formatter: (c) => esc(c.getValue()) },
      { title: 'Amount', field: 'amount', width: 150, hozAlign: 'right', headerHozAlign: 'right', sorter: 'number',
        editor: 'number', editorParams: { min: 0.01, step: 0.01, selectContents: true }, validator: ['required', 'min:0.01'],
        formatter: (c) => {
          const r = c.getRow().getData();
          if (typeof r.amount !== 'number' || !EFFECTS[r.type]) return esc(r.amount);
          const inflow = EFFECTS[r.type].cash > 0;
          return `<span class="fw-bold text-${inflow ? 'blue' : 'red'}">${inflow ? '+' : '−'}${esc(fmt(r.amount))}</span>`;
        },
        headerFilter: 'number', headerFilterPlaceholder: 'At least', headerFilterFunc: '>=' },
      { title: 'Note', field: 'note', minWidth: 200, editor: 'input', headerFilter: 'input', headerFilterPlaceholder: 'Search notes',
        formatter: (c) => {
          const issues = c.getRow().getData().issues ?? [];
          return esc(c.getValue()) + (issues.length ? ` <span class="badge bg-yellow-lt ms-1" title="${esc(issues.join('. '))}"><i class="ti ti-alert-triangle me-1"></i>${esc(issues[0])}</span>` : '');
        } },
      { title: '', field: '_del', width: 56, headerSort: false, hozAlign: 'center', resizable: false,
        formatter: () => '<button type="button" class="btn btn-ghost-danger btn-icon btn-sm" aria-label="Delete entry" title="Delete entry"><i class="ti ti-trash"></i></button>',
        cellClick: (e, cell) => deleteRow(cell.getRow()) },
    ],
  });
  window.addEventListener('resize', () => { if (!$('dashboard').hidden && !document.querySelector('#grid .tabulator-editing')) grid.redraw(); });
  grid.on('cellEditing', (c) => { editingCell = c; });
  grid.on('cellEdited', () => { editingCell = null; });
  grid.on('cellEditCancelled', () => { editingCell = null; });
  // Tab / Shift+Tab: save this cell and open the next (or previous) one in the same row.
  const EDIT_ORDER = ['date', 'type', 'person', 'category', 'amount', 'note'];
  $('grid').addEventListener('keydown', (e) => {
    const c = editingCell;
    if (e.key !== 'Tab' || !c || !c.getElement().classList.contains('tabulator-editing')) return;
    const next = EDIT_ORDER[EDIT_ORDER.indexOf(c.getField()) + (e.shiftKey ? -1 : 1)];
    if (!next) return; // past the last cell: let Tab leave the grid
    e.preventDefault();
    e.stopPropagation();
    const row = c.getRow();
    document.activeElement?.blur(); // commits the current editor
    setTimeout(() => row.getCell(next).edit(true));
  }, true); // capture phase: runs before the editor's own key handling
  grid.on('cellEdited', onCellEdited);
  // Esc on a just-added row with nothing typed yet discards the row.
  grid.on('cellEditCancelled', (cell) => {
    const row = cell.getRow(), d = row.getData();
    if (state.drafts.has(d.id) && d.amount === '' && !d.person && !d.note) { state.drafts.delete(d.id); row.delete(); updateTxSummary(); }
  });
  grid.on('dataFiltered', (filters, rows) => updateTxSummary(rows));
}

function onCellEdited(cell) {
  const row = cell.getRow();
  const data = row.getData();
  const isDraft = state.drafts.has(data.id);
  const prev = isDraft ? state.drafts.get(data.id) : state.records.find((r) => r.id === data.id);
  const rec = normalizeRecord({ ...data, extra: prev?.extra ?? {} });
  if (isDraft) {
    state.drafts.set(data.id, rec);
    row.update({ issues: [...rec.issues] }).then(() => row.reformat());
    if (rec.issues.length) return; // keep filling in; nothing is saved until the entry is complete
    state.drafts.delete(data.id);
    state.records.push(rec);
  } else {
    state.records[state.records.findIndex((r) => r.id === data.id)] = rec;
    // Re-render the row only when normalising changed something (it would close an editor opened by Tab).
    const changed = ['date', 'type', 'person', 'category', 'amount', 'note'].some((f) => rec[f] !== data[f]) || rec.issues.length !== (data.issues?.length ?? 0);
    if (changed) row.update(toRow(rec)).then(() => row.reformat());
  }
  render();
  persist();
}

function addEntry() {
  const id = newId();
  const draft = { id, date: today(), type: 'expense', person: '', category: '', amount: '', note: '', issues: ['Missing amount'], extra: {} };
  state.drafts.set(id, draft);
  grid.clearHeaderFilter();
  grid.addRow(toRow(draft), true).then((row) => { row.scrollTo(); row.getCell('amount').edit(); });
}

// Tabulator marks failed validation in a setTimeout; deleting the row in the same tick makes that throw.
// So close any open editor first and remove the row one tick later.
function removeRow(row) {
  if (editingCell?.getElement().classList.contains('tabulator-editing')) editingCell.cancelEdit();
  setTimeout(() => { row.delete(); updateTxSummary(); });
}

function deleteRow(row) {
  const r = row.getData();
  if (state.drafts.has(r.id)) { state.drafts.delete(r.id); removeRow(row); return; }
  const what = `${TYPE_LABELS[r.type] ?? r.type} of ${typeof r.amount === 'number' ? fmt(r.amount) : r.amount}${r.person ? ` with ${r.person}` : ''} on ${fmtDate(r.date)}`;
  if (!confirm(`Delete this entry?\n\n${what}`)) return;
  state.records = state.records.filter((x) => x.id !== r.id);
  removeRow(row);
  render();
  persist();
}

function updateTxSummary(rows = grid.getRows('active')) {
  const data = rows.map((r) => r.getData()).filter(isValid);
  const inflow = data.filter((r) => EFFECTS[r.type].cash > 0).reduce((s, r) => s + r.amount, 0);
  const outflow = data.filter((r) => EFFECTS[r.type].cash < 0).reduce((s, r) => s + r.amount, 0);
  $('txSummary').textContent = `${rows.length} of ${state.records.length + state.drafts.size} entries shown. In ${fmt(inflow)}, out ${fmt(outflow)}.`;
}

// ---------- charts ----------
function baseChart(type, height) {
  return {
    chart: { type, height, fontFamily: 'inherit', background: 'transparent', toolbar: { show: false }, animations: { enabled: false }, parentHeightOffset: 0 },
    theme: { mode: isDark() ? 'dark' : 'light' },
    grid: { strokeDashArray: 4, padding: { left: 4, right: 8 } },
    dataLabels: { enabled: false },
    legend: { position: 'top', horizontalAlign: 'right' },
    tooltip: { y: { formatter: (v) => fmt(v) } },
  };
}

function upsertChart(key, el, options) {
  if (charts[key]) { charts[key].updateOptions(options, true, false); return charts[key]; }
  charts[key] = new ApexCharts(el, options);
  charts[key].render();
  return charts[key];
}

const CASH_SERIES = 'Cash flow (all money in minus out)';

function renderCharts(s) {
  const months = monthly(state.records, 12, today());
  upsertChart('monthly', $('chartMonthly'), {
    ...baseChart('bar', 300),
    series: [{ name: 'In', data: months.map((m) => m.inflow) }, { name: 'Out', data: months.map((m) => m.outflow) }],
    colors: [BLUE, RED],
    plotOptions: { bar: { columnWidth: '55%', borderRadius: 3, borderRadiusApplication: 'end' } },
    stroke: { show: true, width: 2, colors: ['transparent'] },
    xaxis: { categories: months.map((m) => new Date(m.month + '-01T00:00:00').toLocaleDateString('en-GB', { month: 'short', year: '2-digit' })) },
    yaxis: { labels: { formatter: (v) => fmtShort(v) } },
  });

  const open = s.people.filter((p) => p.balance !== 0).slice(0, 12);
  $('peopleChartEmpty').hidden = open.length > 0;
  $('chartPeople').hidden = open.length === 0;
  upsertChart('people', $('chartPeople'), {
    ...baseChart('bar', Math.max(160, 48 + open.length * 34)),
    series: [{ name: 'Balance', data: open.map((p) => p.balance) }],
    xaxis: { categories: open.map((p) => p.name), labels: { formatter: (v) => fmtShort(v) } },
    yaxis: { labels: { maxWidth: 160 } },
    grid: { strokeDashArray: 4, padding: { left: 16, right: 8 } },
    plotOptions: { bar: { horizontal: true, barHeight: '60%', borderRadius: 3, borderRadiusApplication: 'end',
      colors: { ranges: [{ from: -1e15, to: -0.001, color: RED }, { from: 0, to: 1e15, color: BLUE }] } } },
    colors: [BLUE],
    legend: { show: false },
    tooltip: { y: { formatter: (v) => (v >= 0 ? `Owes you ${fmt(v)}` : `You owe ${fmt(-v)}`), title: { formatter: () => '' } } },
  });

  const series = balanceSeries(state.records);
  const first = !charts.balance;
  const chart = upsertChart('balance', $('chartBalance'), {
    ...baseChart('area', 280),
    series: [
      { name: 'Net balance (owed to you minus you owe)', data: series.map((p) => ({ x: p.date, y: p.net })) },
      { name: CASH_SERIES, data: series.map((p) => ({ x: p.date, y: p.cash })) },
    ],
    colors: [BLUE, '#2fb344'],
    stroke: { curve: 'stepline', width: 2 },
    fill: { type: 'solid', opacity: 0.08 },
    xaxis: { type: 'datetime', labels: { datetimeUTC: false } },
    yaxis: { labels: { formatter: (v) => fmtShort(v) } },
    tooltip: { x: { format: 'dd MMM yyyy' }, y: { formatter: (v) => fmt(v) } },
  });
  // Cash flow runs on a much larger scale, so it starts hidden to keep the net balance readable; the legend shows it.
  if (first) setTimeout(() => chart.hideSeries(CASH_SERIES), 0);
}

// ---------- dashboard ----------
function render() {
  const s = summary(state.records, today());
  $('netFigure').textContent = signed(s.netBalance);
  $('netFigure').className = 'h1 mb-0 ' + (s.netBalance > 0 ? 'text-blue' : s.netBalance < 0 ? 'text-red' : '');
  $('netSentence').textContent = s.netBalance > 0 ? 'More is owed to you than you owe' : s.netBalance < 0 ? 'You owe more than you are owed' : 'Even';
  const owers = s.people.filter((p) => p.balance > 0).length, owed = s.people.filter((p) => p.balance < 0).length;
  $('owedToMe').textContent = fmt(s.owedToMe);
  $('owedCount').textContent = owers ? `${owers} ${owers === 1 ? 'person' : 'people'}` : 'Nobody';
  $('iOwe').textContent = fmt(s.iOwe);
  $('oweCount').textContent = owed ? `To ${owed} ${owed === 1 ? 'person' : 'people'}` : 'Nobody';
  const lp = s.lastPayment;
  $('lastPayment').textContent = lp ? `${fmt(lp.amount)} ${lp.type === 'repayment_received' ? 'from' : 'to'} ${lp.person}` : 'None yet';
  $('lastPaymentWhen').textContent = lp ? fmtDate(lp.date) : '';
  $('monthIn').textContent = fmt(s.monthIn);
  $('monthOut').textContent = fmt(s.monthOut);
  $('cashFlow').textContent = signed(s.cashFlow);

  const notes = [];
  if (s.invalid) notes.push(`${s.invalid} ${s.invalid === 1 ? 'row needs' : 'rows need'} fixing and ${s.invalid === 1 ? 'is' : 'are'} left out of the figures. They are highlighted in Entries.`);
  if (state.renamed && state.source?.kind === 'file') notes.push('Your column names were matched to the standard ones; saving writes the standard header row.');
  $('attention').textContent = notes.join(' ');
  $('attention').hidden = !notes.length;

  renderCharts(s);
  renderRecent();
  renderPeople(s.people);
  if (grid) updateTxSummary();
}

function renderRecent() {
  const recent = byDateDesc(state.records.filter(isValid)).slice(0, 7);
  $('recentList').replaceChildren(...(recent.length ? recent.map((r) => {
    const inflow = EFFECTS[r.type].cash > 0;
    return h('div', { class: 'list-group-item py-2' },
      h('div', { class: 'row align-items-center g-2' },
        h('div', { class: 'col-auto' }, h('span', { class: `avatar avatar-sm bg-${inflow ? 'blue' : 'red'}-lt` }, icon(inflow ? 'arrow-down-left' : 'arrow-up-right'))),
        h('div', { class: 'col text-truncate' },
          h('div', { class: 'text-body text-truncate' }, r.person || r.category || TYPE_LABELS[r.type]),
          h('div', { class: 'text-secondary small' }, `${TYPE_LABELS[r.type]}, ${fmtDate(r.date)}`)),
        h('div', { class: `col-auto fw-bold text-${inflow ? 'blue' : 'red'}` }, (inflow ? '+' : '−') + fmt(r.amount))));
  }) : [h('div', { class: 'list-group-item text-secondary' }, 'Nothing yet. Add your first entry below.')]));
}

function renderPeople(ppl) {
  const showSettled = $('showSettled').checked;
  const list = ppl.filter((p) => showSettled || p.balance !== 0);
  const cell = (v) => h('td', { class: 'text-end text-secondary' }, v ? fmt(v) : '');
  $('peopleTable').tBodies[0].replaceChildren(...list.map((p) => {
    const lp = p.lastPayment;
    const badge = p.balance > 0 ? h('span', { class: 'badge bg-blue-lt' }, `Owes you ${fmt(p.balance)}`)
      : p.balance < 0 ? h('span', { class: 'badge bg-red-lt' }, `You owe ${fmt(-p.balance)}`)
        : h('span', { class: 'badge bg-green-lt' }, 'Settled');
    return h('tr', {},
      h('td', {}, h('div', { class: 'd-flex align-items-center' },
        h('span', { class: 'avatar avatar-sm me-2' }, p.name.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase()), p.name)),
      h('td', {}, badge),
      cell(p.lent), cell(p.borrowed), cell(p.received), cell(p.paid),
      h('td', { class: 'text-secondary' }, lp ? `${lp.type === 'repayment_received' ? 'Got' : 'Paid'} ${fmt(lp.amount)} on ${fmtDate(lp.date)}` : 'No repayments yet'),
      h('td', {}, h('button', { type: 'button', class: 'btn btn-sm', onclick: () => {
        grid.clearHeaderFilter();
        grid.setHeaderFilterValue('person', p.name);
        $('transactions').scrollIntoView({ behavior: 'smooth' });
      } }, icon('list-search', 'me-1'), 'Entries')));
  }));
  $('peopleTable').hidden = !list.length;
  $('peopleEmpty').hidden = !!list.length;
  $('peopleEmpty').textContent = ppl.length ? 'Everyone is settled. Turn on "Show settled" to see them.' : 'No loans yet. Add a Lent or Borrowed entry and the person appears here.';
}

// ---------- wiring ----------
function init() {
  initPWA(() => state.dirty || state.drafts.size > 0 || !!document.querySelector('#grid .tabulator-editing'));
  if (!window.Tabulator || !window.ApexCharts) {
    showError('Some app files failed to load. Reload the page; if you are offline, open it once while online first.');
    return;
  }
  setTheme(localStorage.getItem('amui.theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
  buildGrid();

  $('currency').value = currency;
  $('currency').addEventListener('change', (e) => { setCurrency(e.target.value); if (state.source) { render(); grid.redraw(true); } });
  $('themeBtn').addEventListener('click', () => setTheme(isDark() ? 'light' : 'dark'));
  if (!fs.hasFS) $('fallbackBanner').hidden = false;

  $('openFileBtn').addEventListener('click', guard(async () => {
    if (fs.hasFS) await openHandle(await fs.pickFile()); else $('fileInput').click();
  }));
  $('fileInput').addEventListener('change', guard(async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    const { text, name } = await fs.readUpload(f);
    e.target.value = '';
    load(text, { kind: 'memory', name });
  }));
  $('openFolderBtn').addEventListener('click', guard(async () => {
    if (fs.hasFS) await showFolder(await fs.pickFolder()); else $('folderInput').click();
  }));
  $('folderInput').addEventListener('change', guard((e) => showFallbackFolder(e.target.files)));
  $('newFileForm').addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    const handle = await fs.createInFolder(state.dir, $('newFileName').value.trim(), TEMPLATE_CSV);
    await openHandle(handle, state.dir);
  }));
  $('newBtn').addEventListener('click', guard(async () => {
    if (fs.hasFS && 'showSaveFilePicker' in window) await openHandle(await fs.saveAsNew('ledger.csv', TEMPLATE_CSV));
    else load(TEMPLATE_CSV, { kind: 'memory', name: 'ledger.csv' });
  }));
  $('sampleBtn').addEventListener('click', guard(async () => {
    const res = await fetch('sample.csv', { cache: 'no-store' });
    if (!res.ok) throw new Error('Could not load the sample file.');
    load(await res.text(), { kind: 'memory', name: 'sample.csv' });
  }));
  $('forgetBtn').addEventListener('click', guard(async () => { await fs.forget(); $('reconnect').hidden = true; }));
  $('switchBtn').addEventListener('click', backToStart);
  $('downloadBtn').addEventListener('click', downloadCSV);
  $('addBtn').addEventListener('click', addEntry);
  $('clearFilters').addEventListener('click', () => grid.clearHeaderFilter());
  $('showSettled').addEventListener('change', () => renderPeople(summary(state.records, today()).people));
  document.addEventListener('keydown', (e) => {
    if (e.key.toLowerCase() !== 'n' || e.ctrlKey || e.metaKey || e.altKey || $('dashboard').hidden) return;
    if (e.target.closest('input, select, textarea, [contenteditable], .tabulator-editing')) return;
    e.preventDefault();
    addEntry();
  });

  initReconnect();
}

init();
