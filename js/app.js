// UI: Tabler page, Tabulator grid. Data logic lives in csv.js / ledger.js / storage.js.
import { readLedger, writeLedger, normalizeRecord, newId, TEMPLATE_CSV } from './csv.js';
import { totals, matches, people } from './ledger.js';
import * as fs from './storage.js';
import { initPWA } from './pwa.js';

const $ = (id) => document.getElementById(id);
const FIELDS = ['date', 'description', 'person', 'in', 'out', 'note'];

const state = {
  records: [],
  extras: [],
  source: null, // { kind: 'file', handle, name, lastModified } | { kind: 'memory', name }
  dirty: false,
  saving: Promise.resolve(),
  dir: null,
  freshId: null, // the row just added with Add row, until something is typed into it
};
let grid = null;
let editingCell = null;

// ---------- formatting ----------
const money = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmt = (n) => money.format(n);
const fmtDate = (iso) => /^\d{4}-\d{2}-\d{2}$/.test(iso || '')
  ? new Date(iso + 'T00:00:00').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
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
function setTheme(mode) {
  document.documentElement.setAttribute('data-bs-theme', mode);
  localStorage.setItem('amui.theme', mode);
  $('themeBtn').replaceChildren(icon(mode === 'dark' ? 'sun' : 'moon'));
}

// ---------- opening files ----------
function showError(msg) {
  $('startError').textContent = msg;
  $('startError').hidden = !msg;
}

function load(text, source) {
  const parsed = readLedger(text);
  if (parsed.missing.length && parsed.records.length) {
    throw new Error(`This CSV has no ${parsed.missing.join(' or ')} column. Expected columns: date, description, person, in, out, note.`);
  }
  Object.assign(state, { records: parsed.records, extras: parsed.extras, source, dirty: false, freshId: null });
  showError('');
  $('start').hidden = true;
  $('ledger').hidden = false;
  $('fileStatus').hidden = false;
  $('filters').reset();
  fitGrid();
  grid.redraw(true); // the grid was built while hidden; re-measure the header now it is visible
  grid.replaceData(state.records.map(toRow)).then(refresh);
  setSaveState(source.kind === 'file' ? 'Saved' : 'Not saved to a file yet', source.kind === 'file' ? 'ok' : '');
}

async function openHandle(handle, dir = null) {
  if (!(await fs.ensurePermission(handle))) throw new Error('Permission to edit the file was not given.');
  const { text, lastModified, name } = await fs.readHandle(handle);
  load(text, { kind: 'file', handle, name, lastModified });
  await fs.remember(dir ? { kind: 'folder', handle: dir, file: name } : { kind: 'file', handle });
}

const guard = (fn) => async (...a) => {
  try { await fn(...a); }
  catch (e) { if (e?.name !== 'AbortError') { showStart(true); showError(e?.message || String(e)); } }
};

/** Back to the start card (to pick another file). Returns false if the user chose to stay. */
function showStart(force = false) {
  if (!force && state.dirty && !confirm('You have changes that are not downloaded yet. Leave them?')) return false;
  state.dirty = false;
  $('ledger').hidden = true;
  $('start').hidden = false;
  $('fileStatus').hidden = true;
  $('downloadBtn').hidden = true;
  return true;
}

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

async function initReconnect() {
  if (!fs.hasFS) return;
  const saved = await fs.recall();
  if (!saved?.handle) return;
  $('reconnectBtn').replaceChildren(icon('plug-connected', 'me-2'),
    saved.kind === 'folder' ? `Reopen ${saved.file}` : `Reopen ${saved.handle.name}`);
  $('reconnectBtn').onclick = guard(async () => {
    if (saved.kind === 'folder') {
      if (!(await fs.ensurePermission(saved.handle))) throw new Error('Permission to the folder was not given.');
      const fh = await saved.handle.getFileHandle(saved.file).catch(() => null);
      if (fh) await openHandle(fh, saved.handle); else await showFolder(saved.handle);
    } else {
      await openHandle(saved.handle);
    }
  });
  $('reconnectBtn').hidden = false;
  $('forgetBtn').hidden = false;
}

// ---------- saving ----------
function setSaveState(text, kind = '') {
  $('fileName').textContent = state.source?.name ?? '';
  $('saveState').replaceChildren(
    kind === 'ok' ? icon('check', 'me-1 text-green') : kind === 'busy' ? icon('loader-2', 'me-1') : kind ? icon('alert-triangle', 'me-1 text-yellow') : '',
    text);
  $('downloadBtn').hidden = state.source?.kind !== 'memory' && kind !== 'err';
}

function persist() {
  const text = writeLedger(state.records, state.extras);
  if (state.source.kind !== 'file') {
    state.dirty = true;
    setSaveState('Not saved: download the updated CSV to keep your changes', 'warn');
    return;
  }
  setSaveState('Saving…', 'busy');
  state.saving = state.saving.then(async () => {
    const src = state.source;
    try {
      const current = await src.handle.getFile();
      if (current.lastModified > src.lastModified) {
        const ok = confirm(`${src.name} was changed outside this app since it was opened.\n\nOK: overwrite it with what you see here.\nCancel: keep the file and reload it (your last change here is dropped).`);
        if (!ok) {
          const { text: fresh, lastModified } = await fs.readHandle(src.handle);
          load(fresh, { ...src, lastModified });
          return;
        }
      }
      src.lastModified = await fs.writeHandle(src.handle, text);
      state.dirty = false;
      setSaveState('Saved', 'ok');
    } catch (e) {
      state.dirty = true;
      setSaveState(`Not saved (${e.message}). Close the file in Excel and edit again, or download a copy.`, 'err');
    }
  });
}

function downloadCSV() {
  fs.download(state.source?.name || 'money.csv', writeLedger(state.records, state.extras));
  if (state.source?.kind === 'memory') {
    state.dirty = false;
    setSaveState('Downloaded: replace your old CSV with the downloaded file', 'ok');
  }
}

window.addEventListener('beforeunload', (e) => { if (state.dirty) { e.preventDefault(); e.returnValue = ''; } });

// ---------- grid ----------
const toRow = (r) => ({ ...r, issues: [...r.issues] });
const filterValues = () => ({ from: $('fFrom').value, to: $('fTo').value, search: $('fSearch').value, person: $('fPerson').value });

function amountCell(color) {
  return (c) => {
    const v = c.getValue();
    if (v === null || v === undefined || v === '') return '';
    if (typeof v !== 'number') return `<span class="text-yellow">${esc(v)}</span>`;
    return `<span class="text-${color}">${esc(fmt(v))}</span>`;
  };
}

function buildGrid() {
  const amountEditor = { min: 0, step: 0.01, selectContents: true };
  grid = new Tabulator('#grid', {
    index: 'id',
    height: '400px', // set to fill the window in fitGrid()
    layout: 'fitColumns',
    placeholder: 'No rows. Press Add row to start.',
    validationMode: 'blocking',
    // Tabulator's auto-resize observer redraws every row when the grid scrolls into view, which closes an open
    // cell editor; fitGrid() handles window resizes instead.
    autoResize: false,
    // Tabulator 6.7.1 maps printable characters to legacy key codes, so typing ' " ! # $ % & ( fires its
    // navigation/scroll bindings. Turn them off; Tab / Shift+Tab are handled below.
    keybindings: false,
    rowFormatter: (row) => {
      const issues = row.getData().issues ?? [];
      row.getElement().classList.toggle('row-invalid', issues.length > 0);
      row.getElement().title = issues.join('. ');
    },
    columns: [
      { title: 'Date', field: 'date', width: 130, sorter: 'string', editor: 'date', formatter: (c) => esc(fmtDate(c.getValue())) },
      { title: 'Description', field: 'description', minWidth: 220, editor: 'input', formatter: (c) => esc(c.getValue()) },
      { title: 'Person', field: 'person', width: 170, editor: 'list', formatter: (c) => esc(c.getValue()),
        editorParams: { valuesLookup: 'all', autocomplete: true, freetext: true, allowEmpty: true, listOnEmpty: true } },
      { title: 'In', field: 'in', width: 140, hozAlign: 'right', headerHozAlign: 'right', cssClass: 'num', sorter: 'number',
        editor: 'number', editorParams: amountEditor, validator: ['min:0'], formatter: amountCell('blue') },
      { title: 'Out', field: 'out', width: 140, hozAlign: 'right', headerHozAlign: 'right', cssClass: 'num', sorter: 'number',
        editor: 'number', editorParams: amountEditor, validator: ['min:0'], formatter: amountCell('red') },
      { title: 'Note', field: 'note', minWidth: 200, editor: 'input', formatter: (c) => esc(c.getValue()) },
      { title: '', field: '_del', width: 52, headerSort: false, hozAlign: 'center', resizable: false,
        formatter: () => '<button type="button" class="btn btn-ghost-danger btn-icon btn-sm" aria-label="Delete row" title="Delete row"><i class="ti ti-trash"></i></button>',
        cellClick: (e, cell) => deleteRow(cell.getRow()) },
    ],
  });
  grid.on('dataFiltered', (filters, rows) => showTotals(rows.map((r) => r.getData())));
  grid.on('cellEditing', (c) => { editingCell = c; });
  grid.on('cellEdited', (c) => { editingCell = null; onCellEdited(c); });
  grid.on('cellEditCancelled', (c) => {
    editingCell = null;
    // Esc on a just-added row with nothing typed yet discards the row.
    const d = c.getRow().getData();
    if (d.id === state.freshId && !d.description && !d.person && !d.note && d.in === null && d.out === null) {
      state.freshId = null;
      state.records = state.records.filter((r) => r.id !== d.id);
      removeRow(c.getRow());
      persist();
    }
  });
  // Tab / Shift+Tab: save this cell and open the next (or previous) one in the same row.
  $('grid').addEventListener('keydown', (e) => {
    const c = editingCell;
    if (e.key !== 'Tab' || !c || !c.getElement().classList.contains('tabulator-editing')) return;
    const next = FIELDS[FIELDS.indexOf(c.getField()) + (e.shiftKey ? -1 : 1)];
    if (!next) return; // past the last cell: let Tab leave the grid
    e.preventDefault();
    e.stopPropagation();
    const row = c.getRow();
    document.activeElement?.blur(); // commits the current editor
    setTimeout(() => row.getCell(next).edit(true));
  }, true); // capture phase: runs before the editor's own key handling
  grid.setFilter((data) => matches(data, filterValues()));
}

/** Make the grid fill the window below its own top edge. */
function fitGrid() {
  if ($('ledger').hidden || !grid) return;
  const top = $('grid').getBoundingClientRect().top + window.scrollY;
  const footer = document.querySelector('.footer').offsetHeight;
  grid.setHeight(Math.max(240, window.innerHeight - top - footer - 24));
}

function onCellEdited(cell) {
  const row = cell.getRow();
  const data = row.getData();
  const i = state.records.findIndex((r) => r.id === data.id);
  const rec = normalizeRecord({ ...data, in: data.in ?? '', out: data.out ?? '', extra: state.records[i]?.extra ?? {} });
  state.records[i] = rec;
  if (data.id === state.freshId) state.freshId = null;
  // Re-render the row only when normalising changed something (that would close an editor opened by Tab).
  const changed = FIELDS.some((f) => rec[f] !== data[f]) || rec.issues.length !== (data.issues?.length ?? 0);
  if (changed) row.update(toRow(rec)).then(() => row.reformat());
  refresh();
  persist();
}

function addRow() {
  if (!state.source) return;
  const rec = normalizeRecord({ id: newId(), date: today() });
  state.records.push(rec);
  state.freshId = rec.id;
  $('filters').reset();
  grid.refreshFilter();
  grid.addRow(toRow(rec), false).then((row) => {
    row.scrollTo();
    row.getCell('description').edit(true);
    refresh();
  });
  persist();
}

// Tabulator marks failed validation in a setTimeout; deleting the row in the same tick makes that throw.
// So close any open editor first and remove the row one tick later.
function removeRow(row) {
  if (editingCell?.getElement().classList.contains('tabulator-editing')) editingCell.cancelEdit();
  setTimeout(() => { row.delete().then(refresh); });
}

function deleteRow(row) {
  const r = row.getData();
  const amount = typeof r.in === 'number' ? `in ${fmt(r.in)}` : typeof r.out === 'number' ? `out ${fmt(r.out)}` : '';
  if (!confirm(`Delete this row?\n\n${fmtDate(r.date)}  ${r.description || '(no description)'}  ${amount}`)) return;
  state.records = state.records.filter((x) => x.id !== r.id);
  removeRow(row);
  persist();
}

function showTotals(rows) {
  const t = totals(rows);
  $('totalIn').textContent = fmt(t.totalIn);
  $('totalOut').textContent = fmt(t.totalOut);
  $('balance').textContent = (t.balance < 0 ? '−' : '') + fmt(Math.abs(t.balance));
  $('balance').className = 'h2 mb-0 ' + (t.balance < 0 ? 'text-red' : 'text-blue');
  $('rowCount').textContent = `Showing ${rows.length} of ${state.records.length} rows`;
}

/** Recompute totals and the Person list after data changes. */
function refresh() {
  showTotals(grid.getData('active'));
  const sel = $('fPerson'), cur = sel.value, names = people(state.records);
  sel.replaceChildren(h('option', { value: '' }, 'Everyone'), ...names.map((n) => h('option', { value: n }, n)));
  sel.value = names.includes(cur) ? cur : '';
}

// ---------- wiring ----------
function init() {
  initPWA(() => state.dirty || !!document.querySelector('#grid .tabulator-editing'));
  if (!window.Tabulator) {
    showError('Some app files failed to load. Reload the page; if you are offline, open it once while online first.');
    return;
  }
  setTheme(localStorage.getItem('amui.theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
  buildGrid();

  $('themeBtn').addEventListener('click', () => setTheme(document.documentElement.getAttribute('data-bs-theme') === 'dark' ? 'light' : 'dark'));
  if (!fs.hasFS) $('fallbackBanner').hidden = false;

  $('openFileBtn').addEventListener('click', guard(async () => {
    if (fs.hasFS) { const handle = await fs.pickFile(); if (showStart()) await openHandle(handle); }
    else $('fileInput').click();
  }));
  $('fileInput').addEventListener('change', guard(async (e) => {
    const f = e.target.files[0];
    if (!f || !showStart()) return;
    const { text, name } = await fs.readUpload(f);
    e.target.value = '';
    load(text, { kind: 'memory', name });
  }));
  $('openFolderBtn').addEventListener('click', guard(async () => {
    if (fs.hasFS) { const dir = await fs.pickFolder(); if (showStart()) await showFolder(dir); }
    else $('folderInput').click();
  }));
  $('folderInput').addEventListener('change', guard((e) => { if (showStart()) showFallbackFolder(e.target.files); }));
  $('newFileForm').addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    const handle = await fs.createInFolder(state.dir, $('newFileName').value.trim(), TEMPLATE_CSV);
    await openHandle(handle, state.dir);
  }));
  $('newBtn').addEventListener('click', guard(async () => {
    if (fs.hasFS && 'showSaveFilePicker' in window) {
      const handle = await fs.saveAsNew('money.csv', TEMPLATE_CSV);
      if (showStart()) await openHandle(handle);
    } else if (showStart()) {
      load(TEMPLATE_CSV, { kind: 'memory', name: 'money.csv' });
    }
  }));
  $('sampleBtn').addEventListener('click', guard(async () => {
    const res = await fetch('sample.csv', { cache: 'no-store' });
    if (!res.ok) throw new Error('Could not load the sample file (it needs an internet connection).');
    load(await res.text(), { kind: 'memory', name: 'sample.csv' });
  }));
  $('forgetBtn').addEventListener('click', guard(async () => { await fs.forget(); $('reconnectBtn').hidden = true; $('forgetBtn').hidden = true; }));
  $('downloadBtn').addEventListener('click', downloadCSV);
  $('addBtn').addEventListener('click', addRow);

  const applyFilters = () => grid.refreshFilter();
  for (const id of ['fFrom', 'fTo', 'fSearch', 'fPerson']) $(id).addEventListener('input', applyFilters);
  $('filters').addEventListener('submit', (e) => e.preventDefault());
  $('filters').addEventListener('reset', () => setTimeout(applyFilters));

  window.addEventListener('resize', () => { if (!document.querySelector('#grid .tabulator-editing')) { fitGrid(); grid.redraw(); } });
  document.addEventListener('keydown', (e) => {
    if (e.key.toLowerCase() !== 'n' || e.ctrlKey || e.metaKey || e.altKey || $('ledger').hidden) return;
    if (e.target.closest('input, select, textarea, [contenteditable], .tabulator-editing')) return;
    e.preventDefault();
    addRow();
  });

  initReconnect();
}

init();
