// The interface. Stock Tabler markup and components (window.tabler) and AG Grid's default Quartz theme (window.agGrid).
// Data logic lives in csv.js / ledger.js (pure, unit tested) and file access in storage.js.
import { readLedger, writeLedger, TEMPLATE_CSV } from './csv.js';
import { guardAmount } from './amount.js';
import {
  tabTotals, matches, people, accounts, pairedTransfers, isOrphanTransfer, validateEntry, entryRecords, entryRows,
  entryForm, replaceEntry, removeEntry, entryChanges, entryAccount, MAX_ACCOUNTS,
  isOpening, openingRow, validateOpening, openingRecord, openingForm, openingChanges, personTotals,
} from './ledger.js';
import * as fs from './storage.js';
import { KEEP_BACKUPS, BACKUP_DIR } from './backups.js';
import { MONEY_CSV } from './storage.js';
import { createUndo, undoStep, UNDO_LIMIT } from './undo.js';
import { initPWA } from './pwa.js';

const $ = (id) => document.getElementById(id);

const state = {
  records: [],
  extras: [],
  // { handle, name: 'money.csv', lastModified, dir }: money.csv in the folder you picked.
  source: null,
  dirty: false,
  saving: Promise.resolve(),
  dir: null,
  tab: '', // '' is the All tab
  view: 'entries', // 'entries' | 'people': kept across tab switches, back to entries on file open
  editing: null, // { rows, form } while the form edits an existing entry
};
let grid = null;
let peopleGrid = null;
let paired = new Set();
let fileOrder = new Map(); // record -> its index in money.csv, the tie-break for same-date rows
let userSorted = false; // the user clicked a header since this file was opened
const DEFAULT_SORT = { state: [{ colId: 'date', sort: 'desc' }], defaultState: { sort: null } };
const undo = createUndo();

// ---------- formatting ----------
const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
const fmtMoney = (v) => (typeof v === 'number' ? money.format(v) : (v ?? ''));
const fmtDate = (iso) => /^\d{4}-\d{2}-\d{2}$/.test(iso || '')
  ? new Date(iso + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
  : (iso || '');
const isoDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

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
const icon = (name, cls = '') => h('i', { class: `ti ti-${name} icon ${cls}`.trim() });

// ---------- theme: Tabler's data-bs-theme and AG Grid's own data-ag-theme-mode switch together ----------
function setTheme(mode) {
  document.documentElement.setAttribute('data-bs-theme', mode);
  document.body.dataset.agThemeMode = mode;
  localStorage.setItem('amui.theme', mode);
  $('themeBtn').replaceChildren(icon(mode === 'dark' ? 'sun' : 'moon'));
}

// ---------- modals (Tabler's bundled Bootstrap Modal) ----------
const modal = (id) => tabler.Modal.getOrCreateInstance($(id));
const modalOpen = () => !!document.querySelector('.modal.show');
function hideThen(id, fn) {
  if (!$(id).classList.contains('show')) { fn(); return; }
  $(id).addEventListener('hidden.bs.modal', fn, { once: true });
  modal(id).hide();
}

/** Tabler confirm modal. Resolves true when OK is pressed, false when it is closed any other way. */
function confirmModal({ title, body, ok, danger = false }) {
  return new Promise((resolve) => {
    let answer = false;
    $('confirmTitle').textContent = title;
    $('confirmBody').replaceChildren(body);
    $('confirmStatus').className = 'modal-status ' + (danger ? 'bg-danger' : 'bg-primary');
    $('confirmOk').className = 'btn ms-auto ' + (danger ? 'btn-danger' : 'btn-primary');
    $('confirmOk').replaceChildren(icon(danger ? 'trash' : 'check'), ok);
    $('confirmOk').onclick = () => { answer = true; modal('confirmModal').hide(); };
    $('confirmModal').addEventListener('shown.bs.modal', () => $('confirmOk').focus(), { once: true });
    $('confirmModal').addEventListener('hidden.bs.modal', () => resolve(answer), { once: true });
    modal('confirmModal').show();
  });
}

// ---------- opening the folder ----------
// The app works on one file, money.csv, in a folder you pick. Other files in the folder are ignored.
function showError(msg) {
  $('startError').textContent = msg;
  $('startError').hidden = !msg;
}

function load(text, source) {
  const parsed = readLedger(text);
  if (parsed.missing.length && parsed.records.length) {
    throw new Error(`${MONEY_CSV} has no ${parsed.missing.join(' or ')} column. Expected columns: account, date, description, person, in, out, note, transfer_id.`);
  }
  Object.assign(state, { records: parsed.records, extras: parsed.extras, source, dirty: false, tab: '' });
  showError('');
  $('start').hidden = true;
  $('ledger').hidden = false;
  $('pageHeader').hidden = false;
  $('fileStatus').hidden = false;
  $('openFolderBtn').hidden = false;
  $('filters').reset();
  undo.clear();
  updateUndo();
  $('saveAlert').hidden = true;
  userSorted = false; // a newly opened file starts newest first again
  render();
  setView('entries');
  setSaveState('Saved', 'ok');
}

/** Open money.csv in `dir`, or ask what to do when the folder has none. */
async function openFolder(dir) {
  if (!(await fs.ensurePermission(dir))) throw new Error(PERMISSION_DENIED);
  state.dir = dir;
  const handle = await fs.findMoneyCSV(dir);
  if (!handle) { showMissing(dir); return; }
  const { text, lastModified } = await fs.readHandle(handle);
  load(text, { handle, name: MONEY_CSV, lastModified, dir });
  await fs.remember({ kind: 'folder', handle: dir });
  if (!state.records.length) openAccountForm({ kind: 'first' }); // a new or empty money.csv: set up the first account
}

const pickAndOpen = async () => { const dir = await fs.pickFolder(); if (showStart()) await openFolder(dir); };

const guard = (fn) => async (...a) => {
  try { await fn(...a); }
  catch (e) { if (e?.name !== 'AbortError') { showStart(true); showError(e?.message || String(e)); } }
};

function showMissing(dir, again = false) {
  showStart(true);
  $('missingFolder').textContent = dir.name;
  $('missingAgain').hidden = !again;
  if (!$('missingModal').classList.contains('show')) modal('missingModal').show();
}

/** Back to the start screen. Returns false if the user chose to stay. */
function showStart(force = false) {
  if (!force && state.dirty && !confirm('Your last change is not saved to money.csv yet.\n\nOK: discard it and open the other folder.\nCancel: stay here and click Try again to save it.')) return false;
  state.dirty = false;
  for (const id of ['ledger', 'pageHeader', 'fileStatus', 'openFolderBtn']) $(id).hidden = true;
  $('start').hidden = false;
  initReconnect(); // a folder opened since the page loaded is now the remembered one
  return true;
}

/** Start screen: with a remembered folder, a large Reconnect button first and "Open a different folder" under it. */
async function initReconnect() {
  const saved = await fs.recall();
  const has = saved?.kind === 'folder' && !!saved.handle; // a single file remembered by v1.2 or older is not reopened
  $('reconnectGroup').hidden = !has;
  $('forgetBtn').hidden = !has;
  $('startFolderBtn').className = has ? 'btn btn-outline-secondary w-100' : 'btn btn-primary';
  $('startFolderBtn').replaceChildren(icon('folder-open'), has ? 'Open a different folder' : 'Open folder');
  if (!has) return;
  const name = saved.handle.name;
  $('reconnectBtn').replaceChildren(icon('folder'), `Reconnect "${name}"`);
  // The browser asks again for permission to the folder (requestPermission, readwrite), then money.csv opens.
  $('reconnectBtn').onclick = guard(async () => {
    try { await openFolder(saved.handle); }
    catch (e) {
      if (e?.name === 'AbortError') throw e;
      throw new Error(e?.name === 'NotFoundError'
        ? `Couldn't reconnect: the folder "${name}" was moved, renamed or deleted. Use Open a different folder to pick it where it is now.`
        : e?.message === PERMISSION_DENIED
          ? `Couldn't reconnect: permission to edit "${name}" was not given. Press Reconnect again and choose Allow, or use Open a different folder.`
          : `Couldn't reconnect to "${name}": ${e?.message || e}. Use Open a different folder.`);
    }
  });
}
const PERMISSION_DENIED = 'Permission to edit the folder was not given.';

// ---------- saving ----------
function setSaveState(text, kind = '') {
  $('folderName').textContent = state.source?.dir.name ?? '';
  $('saveState').replaceChildren(
    kind === 'ok' ? icon('check', 'text-green') : kind === 'busy' ? icon('loader-2') : kind ? icon('alert-triangle', 'text-yellow') : '',
    ' ', text);
}

function persist() {
  const text = writeLedger(state.records, state.extras);
  state.dirty = true; // until the write succeeds: leaving the page or opening another folder asks first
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
      if (!(await backupFirst(src))) return;
      src.lastModified = await fs.writeHandle(src.handle, text);
      state.dirty = false;
      $('saveAlert').hidden = true;
      setSaveState('Saved', 'ok');
    } catch (e) {
      // The write failed (Excel holding a lock, say) and the file is as it was. The change stays here until Try again saves it.
      notSaved('Not saved — close money.csv in Excel, then click Try again',
        `${e?.message || e}. ${src.name} was not changed. Your change is still shown here and is kept until it is saved.`);
    }
  });
}

/** Keep the unsaved change on screen and offer Try again, which runs the whole save again (backup, then write). */
function notSaved(title, text) {
  state.dirty = true;
  $('saveAlertTitle').textContent = title;
  $('saveAlertText').textContent = text;
  $('saveAlert').hidden = false;
  setSaveState('Not saved', 'err');
}

/** Copy the file as it is on disk into backups/ before it is written. False (and nothing is saved) if that fails. */
async function backupFirst(src) {
  try {
    await fs.backupNow(src.dir, src.handle, src.name);
    $('saveAlert').hidden = true;
    return true;
  } catch (e) {
    notSaved('Not saved: the backup could not be made',
      `${e?.message || e}. Nothing was written to ${src.name}, so the file is as it was before this change. `
      + `Your change is still shown here: press Try again once the problem is fixed.`);
    return false;
  }
}

// ---------- backups ----------
const kb = new Intl.NumberFormat('en-IN', { style: 'unit', unit: 'kilobyte', maximumFractionDigits: 1 });
const fmtSize = (bytes) => (bytes < 1024 ? `${bytes} bytes` : kb.format(bytes / 1024));
const fmtTime = (d) => d.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });

async function openBackups() {
  const src = state.source;
  if (!src?.dir || modalOpen()) return;
  $('backupsIntro').textContent = `Copies of ${src.name} as it was before each save, in the ${src.dir.name}/${BACKUP_DIR} folder. The newest ${KEEP_BACKUPS} are kept.`;
  $('backupsError').hidden = true;
  let list = [];
  try { list = await fs.listBackups(src.dir, src.name); }
  catch (e) { $('backupsError').textContent = `Could not read the backups folder: ${e?.message || e}`; $('backupsError').hidden = false; }
  $('backupsList').replaceChildren(...(list.length
    ? list.map((b) => h('tr', {},
      h('td', {}, fmtTime(b.time)),
      h('td', { class: 'text-secondary' }, fmtSize(b.size)),
      h('td', { class: 'text-secondary' }, b.name),
      h('td', {}, h('button', { type: 'button', class: 'btn btn-sm', 'data-backup': b.name, onclick: () => restoreBackup(b) }, icon('restore'), 'Restore'))))
    : [h('tr', {}, h('td', { colspan: '4', class: 'text-secondary' }, 'No backups yet. One is made before every save.'))]));
  modal('backupsModal').show();
}

/** Restore: confirm, back up the file as it is now, replace it with the backup, reload the grid. */
function restoreBackup(b) {
  const src = state.source;
  hideThen('backupsModal', async () => {
    const ok = await confirmModal({
      title: 'Restore this backup?',
      body: h('div', {}, 'This replaces ', h('strong', {}, src.name), ' with the backup from ', h('strong', {}, fmtTime(b.time)),
        '. The file as it is now is backed up first, so you can go back to it. Undo history is cleared.'),
      ok: 'Restore',
    });
    if (!ok) { openBackups(); return; }
    setSaveState('Restoring…', 'busy');
    state.saving = state.saving.then(async () => {
      try {
        // Read the backup before backing up the current file: making that backup may rotate this one away.
        const bytes = await (await b.handle.getFile()).arrayBuffer();
        try { await fs.backupNow(src.dir, src.handle, src.name); }
        catch (e) { setSaveState(`Not restored: the file as it is now could not be backed up (${e?.message || e}). Nothing was changed.`, 'err'); return; }
        await fs.writeHandle(src.handle, bytes);
        const { text, lastModified } = await fs.readHandle(src.handle);
        load(text, { ...src, lastModified });
        setSaveState(`Restored the backup from ${fmtTime(b.time)}`, 'ok');
      } catch (e) {
        setSaveState(`Not restored (${e?.message || e}). Close the file in Excel and try again.`, 'err');
      }
    });
  });
}

// ---------- undo (this session only, in memory) ----------
const rowAmount = (r) => money.format(typeof r.out === 'number' ? r.out : typeof r.in === 'number' ? r.in : 0);
const rowLine = (r) => `${r.description || '(no description)'} · ${r.account} · ${fmtDate(r.date)} · ${typeof r.out === 'number' ? 'out' : 'in'} ${rowAmount(r)}`;

function updateUndo() {
  $('undoBtn').disabled = !undo.size;
  $('undoBtn').title = undo.size ? `Undo the last change (Ctrl+Z). ${undo.size} of the last ${UNDO_LIMIT} changes can be undone.` : 'Nothing to undo';
}

/** Call before state.records changes: remembers the records as they are now. */
function remember(before, after) {
  undo.push(undoStep(state.records, before, after));
  updateUndo();
}

function undoSummary(step) {
  const opening = [...step.before, ...step.after].find(isOpening);
  if (opening) {
    const acct = opening.account;
    const isNew = !step.before.length && !accounts(step.records).some((a) => a.toLowerCase() === acct.toLowerCase());
    const before = openingForm(step.before[0] ?? null), after = openingForm(step.after[0] ?? null);
    return {
      title: isNew ? `Undo adding the account "${acct}"?` : `Undo the opening balance change for "${acct}"?`,
      body: h('div', {}, isNew ? `The account ${acct} and its opening balance are removed from the file.`
        : 'The opening balance goes back to how it was.', isNew ? '' : changesTable(openingChanges(after, before))),
    };
  }
  const what = step.transfer ? 'transfer' : 'entry';
  const title = { add: `Undo adding this ${what}?`, edit: `Undo the changes to this ${what}?`, delete: `Undo deleting this ${what}?` }[step.action];
  const list = (label, rows) => rows.length ? [h('div', { class: 'mt-2 fw-bold' }, label), h('ul', { class: 'mb-0' }, rows.map((r) => h('li', {}, rowLine(r))))] : [];
  const lines = step.action === 'edit'
    ? [h('div', {}, step.transfer ? 'Both sides of the transfer go back to how they were.' : 'The entry goes back to how it was.'),
      changesTable(entryChanges(entryForm(step.after[0], state.records), entryForm(step.before[0], step.records), accounts(step.records)))]
    : [...list('Removed from the file:', step.after), ...list('Put back in the file:', step.before)];
  return { title, body: h('div', {}, ...lines) };
}

async function undoLast() {
  const step = undo.peek();
  if (!step || !state.source || modalOpen()) return;
  const { title, body } = undoSummary(step);
  if (!(await confirmModal({ title, body, ok: 'Undo' })) || undo.peek() !== step) return;
  undo.pop();
  updateUndo();
  state.records = step.records;
  render();
  persist();
}

window.addEventListener('beforeunload', (e) => { if (state.dirty) { e.preventDefault(); e.returnValue = ''; } });

// ---------- grid (AG Grid, default Quartz theme, read-only) ----------
const filterValues = () => ({ account: state.tab, from: $('fFrom').value, to: $('fTo').value, search: $('fSearch').value, person: $('fPerson').value });
const amountCompare = (a, b) => (typeof a === 'number' ? a : -Infinity) - (typeof b === 'number' ? b : -Infinity);

function descriptionCell(p) {
  const r = p.data;
  const out = h('div', { class: 'd-flex align-items-center gap-2 h-100' }, h('span', { class: 'text-truncate' }, r.description));
  if (isOpening(r)) out.append(h('span', { class: 'badge bg-secondary-lt', title: `The opening balance of ${r.account}` }, 'Opening'));
  if (r.transfer_id) {
    out.append(isOrphanTransfer(r, paired)
      ? h('span', { class: 'badge bg-yellow-lt', title: `The other side of transfer ${r.transfer_id} is missing from the file.` }, icon('alert-triangle'), 'Transfer, one side only')
      : h('span', { class: 'badge bg-blue-lt', title: `Transfer ${r.transfer_id}: both sides are in the file` }, 'Transfer'));
  }
  if (r.issues.length) out.append(h('span', { class: 'badge bg-yellow-lt', title: r.issues.join('. ') }, icon('alert-triangle'), 'Check'));
  return out;
}

function actionsCell(p) {
  if (isOpening(p.data)) { // edited through its opening balance form; to remove it, set it to 0
    return h('div', { class: 'd-flex align-items-center gap-1 h-100' },
      h('button', { type: 'button', class: 'btn btn-sm btn-icon btn-ghost-primary', 'aria-label': 'Edit opening balance', title: 'Edit opening balance', onclick: () => openOpening(p.data.account) }, icon('pencil')));
  }
  return h('div', { class: 'd-flex align-items-center gap-1 h-100' },
    h('button', { type: 'button', class: 'btn btn-sm btn-icon btn-ghost-primary', 'aria-label': 'Edit entry', title: 'Edit', onclick: () => openEntry(p.data) }, icon('pencil')),
    h('button', { type: 'button', class: 'btn btn-sm btn-icon btn-ghost-danger', 'aria-label': 'Delete entry', title: 'Delete', onclick: () => deleteEntry(p.data) }, icon('trash')));
}

function buildGrid() {
  const { createGrid, themeQuartz, ModuleRegistry, AllCommunityModule } = agGrid;
  if (ModuleRegistry && AllCommunityModule) ModuleRegistry.registerModules([AllCommunityModule]);
  // Amount cells are right-aligned with AG Grid's own class; the header stays left-aligned like the others, so its
  // filter icon sits after the label (type: 'rightAligned' puts it before, next to Person's, like an empty column).
  const amountCol = (field, headerName, cellClass) => ({
    field, headerName, cellClass: ['ag-right-aligned-cell', cellClass], filter: 'agNumberColumnFilter', comparator: amountCompare,
    valueFormatter: (p) => fmtMoney(p.value), maxWidth: 170,
  });
  grid = createGrid($('grid'), {
    theme: themeQuartz,
    rowData: [],
    getRowId: (p) => p.data.id,
    domLayout: 'autoHeight',
    pagination: true,
    paginationPageSize: 50,
    overlayNoRowsTemplate: 'No entries here yet. Press Add entry to start.',
    defaultColDef: { editable: false, sortable: true, filter: true, resizable: true, flex: 1, minWidth: 110 },
    columnDefs: [
      { field: 'account', headerName: 'Account', hide: true, maxWidth: 160 },
      // Same date: file order, so newest-first (descending) puts the last-added row on top.
      { field: 'date', headerName: 'Date', sort: 'desc', maxWidth: 150, valueFormatter: (p) => fmtDate(p.value),
        comparator: (a, b, na, nb) => (a < b ? -1 : a > b ? 1 : (fileOrder.get(na?.data) ?? 0) - (fileOrder.get(nb?.data) ?? 0)),
        filter: 'agDateColumnFilter', filterParams: { comparator: (f, v) => (v < isoDate(f) ? -1 : v > isoDate(f) ? 1 : 0) } },
      { field: 'description', headerName: 'Description', flex: 2, minWidth: 200, cellRenderer: descriptionCell },
      { field: 'person', headerName: 'Person', minWidth: 150 },
      amountCol('in', 'In', 'text-success'),
      amountCol('out', 'Out', 'text-danger'),
      { field: 'note', headerName: 'Note', flex: 2 },
      { colId: 'actions', headerName: '', sortable: false, filter: false, resizable: false, flex: 0, width: 100, minWidth: 100, cellRenderer: actionsCell },
    ],
    isExternalFilterPresent: () => true,
    doesExternalFilterPass: (node) => matches(node.data, filterValues()),
    onModelUpdated: showTotals,
    onSortChanged: (e) => { if (e.source === 'uiColumnSorted') userSorted = true; },
    onRowDoubleClicked: (e) => (isOpening(e.data) ? openOpening(e.data.account) : openEntry(e.data)),
  });
  const sign = (p) => (p.value > 0 ? ['ag-right-aligned-cell', 'text-success'] : p.value < 0 ? ['ag-right-aligned-cell', 'text-danger'] : ['ag-right-aligned-cell']);
  peopleGrid = createGrid($('peopleGrid'), {
    theme: themeQuartz,
    rowData: [],
    getRowId: (p) => p.data.person.toLowerCase(),
    domLayout: 'autoHeight',
    pagination: true,
    paginationPageSize: 50,
    overlayNoRowsTemplate: 'No people here yet.',
    suppressColumnVirtualisation: true, // few columns; it is built while hidden, so render them all
    defaultColDef: { editable: false, sortable: true, filter: true, resizable: true, flex: 1, minWidth: 110 },
    columnDefs: [
      { field: 'person', headerName: 'Person', flex: 2, minWidth: 180 },
      { field: 'entries', headerName: 'Entries', cellClass: 'ag-right-aligned-cell', filter: 'agNumberColumnFilter', maxWidth: 130 },
      amountCol('totalIn', 'Total in', 'text-success'),
      amountCol('totalOut', 'Total out', 'text-danger'),
      // Largest balance first, whichever way it goes; same size: by name.
      { field: 'balance', headerName: 'Balance', cellClass: sign, filter: 'agNumberColumnFilter', maxWidth: 170, sort: 'desc',
        valueFormatter: (p) => fmtMoney(p.value),
        comparator: (a, b, na, nb) => Math.abs(a) - Math.abs(b) || (nb?.data?.person ?? '').localeCompare(na?.data?.person ?? '') },
      { field: 'last', headerName: 'Last entry', maxWidth: 160, valueFormatter: (p) => fmtDate(p.value), filter: 'agDateColumnFilter' },
      { colId: 'actions', headerName: '', sortable: false, filter: false, resizable: false, flex: 0, width: 70, minWidth: 70,
        cellRenderer: (p) => h('div', { class: 'd-flex align-items-center h-100' },
          h('button', { type: 'button', class: 'btn btn-sm btn-icon btn-ghost-primary', 'aria-label': `View entries for ${p.data.person}`, title: 'View entries',
            onclick: () => showPersonEntries(p.data.person) }, icon('list-search'))) },
    ],
    onRowClicked: (e) => showPersonEntries(e.data.person),
  });
}

function showTotals() {
  if (!grid) return;
  const rows = [];
  grid.forEachNodeAfterFilter((n) => { if (n.data) rows.push(n.data); });
  const t = tabTotals(rows, { all: !state.tab, paired });
  $('totalIn').textContent = money.format(t.totalIn);
  $('totalOut').textContent = money.format(t.totalOut);
  $('balance').textContent = money.format(t.balance);
  $('balance').className = 'h2 mb-0 ' + (t.balance < 0 ? 'text-danger' : 'text-primary');
  $('balanceIcon').className = 'text-white avatar ' + (t.balance < 0 ? 'bg-red' : 'bg-blue');
  $('openingNote').hidden = !t.opening;
  $('openingNote').textContent = `includes opening ${money.format(t.opening)}`;
  const inTab = state.records.filter((r) => matches(r, { account: state.tab })).length;
  $('rowCount').textContent = `Showing ${rows.length} of ${inTab} ${inTab === 1 ? 'entry' : 'entries'}`;
  renderPeople();
}

// ---------- People view: one row per person, from the same filters (except Person) ----------
function renderPeople() {
  if (!peopleGrid) return;
  const f = { ...filterValues(), person: '' };
  const list = personTotals(state.records.filter((r) => matches(r, f)), state.tab);
  peopleGrid.setGridOption('rowData', list);
  if (state.view === 'people') $('rowCount').textContent = `${list.length} ${list.length === 1 ? 'person' : 'people'}`;
}

/** Show the Entries or the People view. */
function setView(view) {
  state.view = view;
  for (const b of document.querySelectorAll('#viewSwitch [data-view]')) {
    const on = b.dataset.view === view;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  }
  const people = view === 'people';
  if (people && $('fPerson').value) { $('fPerson').value = ''; grid.onFilterChanged(); } // People lists everyone
  $('grid').hidden = people;
  $('peopleGrid').hidden = !people;
  $('peopleNote').hidden = !people;
  $('fPersonCol').hidden = people;
  $('seeAllPeopleCol').hidden = people || !$('fPerson').value;
  showTotals();
}

/** Entries, filtered to one person. */
function showPersonEntries(person) {
  setView('entries');
  $('fPerson').value = person;
  $('seeAllPeopleCol').hidden = false;
  grid.onFilterChanged();
}

function renderTabs() {
  const list = accounts(state.records);
  if (state.tab && !list.some((a) => a.toLowerCase() === state.tab.toLowerCase())) state.tab = '';
  const tab = (value, label, count) => h('li', { class: 'nav-item', role: 'presentation' },
    h('button', { type: 'button', role: 'tab', class: 'nav-link' + (state.tab === value ? ' active' : ''), 'aria-selected': String(state.tab === value),
      'data-account': value, onclick: () => { state.tab = value; render(); } },
    label, h('span', { class: 'badge bg-secondary-lt ms-2' }, String(count))));
  $('accountTabs').replaceChildren(
    tab('', 'All', state.records.length),
    ...list.map((a) => tab(a, a, state.records.filter((r) => matches(r, { account: a })).length)));
}

/** Redraw everything after the records or the tab change. */
function render() {
  paired = pairedTransfers(state.records);
  renderTabs();
  $('allNote').hidden = !!state.tab;
  const tabRows = state.records.filter((r) => matches(r, { account: state.tab }));
  const sel = $('fPerson'), cur = sel.value, names = people(tabRows);
  sel.replaceChildren(h('option', { value: '' }, 'Everyone'), ...names.map((n) => h('option', { value: n }, n)));
  sel.value = names.includes(cur) ? cur : '';
  $('seeAllPeopleCol').hidden = state.view === 'people' || !sel.value;
  grid.setColumnsVisible(['account'], !state.tab);
  fileOrder = new Map(state.records.map((r, i) => [r, i]));
  if (!userSorted) grid.applyColumnState(DEFAULT_SORT);
  grid.setGridOption('rowData', state.records);
  grid.onFilterChanged();
  showTotals();
  // No accounts yet: Add entry waits for one (a disabled button gets no hover, so the tooltip sits on its wrapper).
  const none = !accounts(state.records).length;
  $('addBtn').disabled = none;
  $('noAccountsAlert').hidden = !none;
  const tip = tabler.Tooltip.getInstance($('addWrap'));
  if (none && !tip) { $('addWrap').title = 'Add an account first'; tabler.Tooltip.getOrCreateInstance($('addWrap')); }
  if (!none && tip) { tip.dispose(); $('addWrap').removeAttribute('title'); }
}

// ---------- add / edit form ----------
const FIELD_IDS = { account: 'eAccount', from: 'eFrom', to: 'eTo', date: 'eDate', amount: 'eAmount', person: 'ePerson' };
const formType = () => document.querySelector('#entryForm input[name="type"]:checked')?.value ?? 'in';

function defaultAccount(list) {
  const last = localStorage.getItem('amui.account');
  return state.tab || list.find((a) => a === last) || list[0];
}

function fillSelect(sel, list, value) {
  sel.replaceChildren(...list.map((a) => h('option', { value: a }, a)));
  sel.value = value ?? '';
}

function syncFormType() {
  const t = formType();
  $('normalFields').hidden = t === 'transfer';
  $('transferFields').hidden = t !== 'transfer';
  $('personRow').hidden = t === 'transfer';
  $('eDescription').placeholder = t === 'transfer' ? 'Transfer' : '';
  // A quiet cue for the type, in stock Tabler classes: the top strip, the title icon and the Save button.
  const { color, name } = TYPE_CUE[t];
  $('entryStatus').className = `modal-status bg-${color}`;
  $('entryIcon').className = `ti ti-${name} icon text-${color} me-2`;
  $('entrySave').className = `btn btn-${color} ms-auto`;
}
const TYPE_CUE = { in: { color: 'success', name: 'arrow-down-left' }, out: { color: 'danger', name: 'arrow-up-right' }, transfer: { color: 'primary', name: 'arrows-exchange' } };

function clearErrors() {
  for (const el of document.querySelectorAll('#entryForm .is-invalid')) el.classList.remove('is-invalid');
  for (const el of document.querySelectorAll('#entryForm .invalid-feedback')) el.textContent = '';
}

function openEntry(row = null) {
  if (!state.source) return;
  const list = accounts(state.records);
  if (!list.length) return; // add an account first
  const f = row ? entryForm(row, state.records) : null;
  state.editing = row ? { rows: entryRows(row, state.records), form: f } : null;
  const acct = f?.account || defaultAccount(list);
  const other = list.find((a) => a !== acct) ?? '';
  $('entryTitle').textContent = !row ? 'Add entry' : f.type === 'transfer' ? 'Edit transfer' : 'Edit entry';
  for (const r of document.querySelectorAll('#entryForm input[name="type"]')) r.checked = r.value === (f?.type ?? 'in');
  fillSelect($('eAccount'), list, f ? (f.type === 'transfer' ? acct : f.account) : acct);
  fillSelect($('eFrom'), list, f?.type === 'transfer' ? f.from : acct);
  fillSelect($('eTo'), list, f?.type === 'transfer' ? f.to : other);
  $('eDate').value = f?.date || isoDate(new Date());
  $('eAmount').value = f?.amount ?? '';
  $('ePerson').value = f?.person ?? '';
  $('eDescription').value = f?.description ?? '';
  $('eNote').value = f?.note ?? '';
  $('personList').replaceChildren(...people(state.records).map((p) => h('option', { value: p })));
  $('entrySave').replaceChildren(icon('device-floppy'), row ? 'Save changes' : 'Save entry');
  // A hand-edited row with both In and Out: say plainly what saving will do (the form holds the net).
  $('mixedAlert').hidden = !f?.mixed;
  if (f?.mixed) {
    const net = f.mixed.in - f.mixed.out;
    $('mixedText').textContent = `This row has both In (${money.format(f.mixed.in)}) and Out (${money.format(f.mixed.out)}). ` + (net
      ? `Saving will keep the net, ${money.format(Math.abs(net))}, as Money ${net > 0 ? 'in' : 'out'}.`
      : 'They cancel out to ₹0.00, which can\'t be saved as an entry: change the amount, or delete the row.');
  }
  clearErrors();
  syncFormType();
  $('entryModal').addEventListener('shown.bs.modal', () => (row ? $('eDate') : $('eAmount')).focus(), { once: true });
  modal('entryModal').show();
}

const readForm = () => ({
  type: formType(), account: $('eAccount').value, from: $('eFrom').value, to: $('eTo').value,
  date: $('eDate').value, amount: $('eAmount').value.trim(), person: $('ePerson').value, description: $('eDescription').value,
  note: $('eNote').value, transferId: state.editing?.form.type === 'transfer' ? state.editing.form.transferId : '',
});

function showErrors(errors) {
  clearErrors();
  let first = null;
  for (const [field, msg] of Object.entries(errors)) {
    const input = $(FIELD_IDS[field]);
    if (!input) continue;
    input.classList.add('is-invalid');
    document.querySelector(`#entryForm .invalid-feedback[data-for="${field}"]`).textContent = msg;
    if (!first || (first.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_PRECEDING)) first = input;
  }
  first?.focus();
}

function changesTable(changes) {
  return h('table', { class: 'table table-sm table-vcenter mb-0 mt-2' },
    h('thead', {}, h('tr', {}, h('th', {}, 'Field'), h('th', {}, 'Before'), h('th', {}, 'After'))),
    h('tbody', {}, changes.map((c) => h('tr', {},
      h('td', {}, c.label), h('td', { class: 'text-secondary' }, show(c.label, c.from) || '—'), h('td', { class: 'fw-bold' }, show(c.label, c.to) || '—')))));
}
const show = (label, v) => (label === 'Date' ? fmtDate(v) : label === 'Amount' && v !== '' ? money.format(Number(v))
  : label === 'In / Out' ? v.replace(/\d+(\.\d+)?/g, (n) => money.format(Number(n))) : v);

async function submitEntry(e) {
  e.preventDefault();
  if (!$('entryModal').classList.contains('show')) return; // a stray Enter while the form is closing
  const list = accounts(state.records);
  const f = readForm();
  const errors = validateEntry(f, list);
  if (Object.keys(errors).length) { showErrors(errors); return; }
  clearErrors();
  const editing = state.editing;
  const newRows = entryRecords(f, list, editing?.rows[0]?.extra ?? {});
  newRows.forEach((r, i) => { if (editing?.rows[i]) r.id = editing.rows[i].id; }); // the grid updates the same rows in place
  if (editing) {
    const changes = entryChanges(editing.form, f, list);
    if (!changes.length) { modal('entryModal').hide(); return; }
    hideThen('entryModal', async () => {
      const ok = await confirmModal({
        title: editing.form.type === 'transfer' || f.type === 'transfer' ? 'Save changes to this transfer?' : 'Save changes to this entry?',
        body: h('div', {}, editing.rows.length === 2 ? 'Both sides of the transfer are updated.' : '', changesTable(changes)),
        ok: 'Save changes',
      });
      if (!ok) { modal('entryModal').show(); return; } // back to the form, as it was
      apply(replaceEntry(state.records, editing.rows, newRows), f, newRows, editing.rows);
    });
    return;
  }
  modal('entryModal').hide();
  apply([...state.records, ...newRows], f, newRows);
}

function apply(records, f, newRows, oldRows = []) {
  remember(oldRows, newRows);
  state.records = records;
  state.editing = null;
  if (f.type !== 'transfer') localStorage.setItem('amui.account', entryAccount(f, accounts(records)));
  if (state.tab && !newRows.some((r) => r.account === state.tab)) state.tab = newRows[0].account;
  render();
  persist();
}

async function deleteEntry(row) {
  const rows = entryRows(row, state.records);
  const transfer = rows.length === 2;
  const out = rows.find((r) => typeof r.out === 'number') ?? rows[0];
  const body = transfer
    ? h('div', {}, 'This deletes both sides of the transfer: ', h('strong', {}, `${out.account} → ${rows.find((r) => r !== out).account}`), `, ${rowAmount(out)} on ${fmtDate(out.date)}.`)
    : h('div', {}, h('strong', {}, row.description || '(no description)'), ` · ${row.account} · ${fmtDate(row.date)} · ${rowAmount(row)}`);
  const ok = await confirmModal({ title: transfer ? 'Delete this transfer?' : 'Delete this entry?', body, ok: transfer ? 'Delete both sides' : 'Delete', danger: true });
  if (!ok) return;
  remember(rows, []);
  state.records = removeEntry(state.records, row);
  render();
  persist();
}

// ---------- accounts and opening balances ----------
const side = () => document.querySelector('#accountForm input[name="side"]:checked')?.value ?? 'have';
let accountMode = null; // { kind: 'add' | 'first' | 'opening', account?, row? }

function openAccounts() {
  if (!state.source || modalOpen()) return;
  const list = accounts(state.records);
  $('accountsList').replaceChildren(...(list.length ? list.map((a) => {
    const row = openingRow(state.records, a);
    const f = openingForm(row);
    const n = Number(f.amount || 0);
    const bal = tabTotals(state.records.filter((r) => matches(r, { account: a }))).balance;
    return h('tr', { 'data-account': a },
      h('td', { class: 'fw-bold' }, a),
      h('td', {}, !row ? h('span', { class: 'text-secondary' }, 'Not set')
        : h('span', { class: n && f.side === 'owe' ? 'text-danger' : '' }, n ? `${f.side === 'owe' ? 'Owe ' : ''}${money.format(n)}` : money.format(0),
          h('span', { class: 'text-secondary' }, ` (${fmtDate(f.date)})`))),
      h('td', { class: 'text-end ' + (bal < 0 ? 'text-danger' : '') }, money.format(bal)),
      h('td', {}, h('button', { type: 'button', class: 'btn btn-sm', onclick: () => hideThen('accountsModal', () => openOpening(a)) },
        icon('pencil'), row ? 'Edit opening balance' : 'Set opening balance')));
  }) : [h('tr', {}, h('td', { colspan: '4', class: 'text-secondary' }, 'No accounts yet. Press Add account.'))]));
  $('accountsHint').textContent = `${list.length} of ${MAX_ACCOUNTS} accounts. The opening balance is what the account had (or owed) when you started using this app.`;
  modal('accountsModal').show();
}

function clearAccountErrors() {
  for (const el of document.querySelectorAll('#accountForm .is-invalid')) el.classList.remove('is-invalid');
  for (const el of document.querySelectorAll('#accountForm .invalid-feedback')) el.textContent = '';
}

/** The account form: 'add' (a new account), 'first' (the first account of a new file) or the opening balance of `account`. */
function openAccountForm(mode) {
  accountMode = mode;
  const list = accounts(state.records);
  const f = mode.kind === 'opening' ? openingForm(mode.row, isoDate(new Date())) : { amount: mode.kind === 'first' ? '0' : '', side: 'have', date: isoDate(new Date()) };
  $('accountTitle').textContent = mode.kind === 'first' ? 'Set up your first account'
    : mode.kind === 'add' ? 'Add account' : `${mode.row ? 'Edit' : 'Set'} opening balance: ${mode.account}`;
  $('aNameRow').hidden = mode.kind === 'opening';
  $('aName').value = mode.kind === 'first' ? 'Personal' : '';
  $('aAmount').value = f.amount;
  $('aDate').value = f.date;
  for (const r of document.querySelectorAll('#accountForm input[name="side"]')) r.checked = r.value === f.side;
  const full = mode.kind !== 'opening' && list.length >= MAX_ACCOUNTS;
  $('accountLimitAlert').hidden = !full;
  $('accountLimitAlert').textContent = `You already have ${MAX_ACCOUNTS} accounts, the most this app allows. Use one of them for new entries.`;
  $('accountSave').disabled = full;
  $('accountSave').replaceChildren(icon('device-floppy'), mode.kind === 'opening' ? 'Save opening balance' : 'Add account');
  clearAccountErrors();
  $('accountModal').addEventListener('shown.bs.modal', () => (mode.kind === 'opening' ? $('aAmount') : $('aName')).focus(), { once: true });
  modal('accountModal').show();
}

const openOpening = (account) => {
  if (modalOpen()) return;
  openAccountForm({ kind: 'opening', account, row: openingRow(state.records, account) });
};

function submitAccount(e) {
  e.preventDefault();
  if (!$('accountModal').classList.contains('show')) return;
  const mode = accountMode;
  const list = accounts(state.records);
  const f = { name: $('aName').value.trim(), amount: $('aAmount').value.trim(), side: side(), date: $('aDate').value };
  const errors = validateOpening(f, mode.kind === 'opening' ? null : list);
  clearAccountErrors();
  if (Object.keys(errors).length) {
    const ids = { name: 'aName', amount: 'aAmount', date: 'aDate' };
    for (const [k, msg] of Object.entries(errors)) {
      $(ids[k])?.classList.add('is-invalid');
      const fb = document.querySelector(`#accountForm .invalid-feedback[data-for="${k}"]`);
      if (fb) fb.textContent = msg;
    }
    $(ids[Object.keys(errors)[0]])?.focus();
    return;
  }
  if (mode.kind !== 'opening') { // a new account is its opening row
    const row = openingRecord(f.name, f);
    modal('accountModal').hide();
    remember([], [row]);
    state.records = [...state.records, row];
    state.tab = row.account;
    render();
    persist();
    return;
  }
  const before = openingForm(mode.row, '');
  const changes = openingChanges(before, f);
  if (mode.row && !changes.length) { modal('accountModal').hide(); return; }
  const row = openingRecord(mode.row?.account ?? mode.account, f, mode.row?.extra ?? {});
  if (mode.row) row.id = mode.row.id;
  hideThen('accountModal', async () => {
    const ok = await confirmModal({
      title: `Save the opening balance of ${mode.account}?`,
      body: h('div', {}, changesTable(changes.length ? changes : openingChanges({ amount: '', side: 'have', date: '' }, f))),
      ok: 'Save opening balance',
    });
    if (!ok) { modal('accountModal').show(); return; }
    const old = mode.row ? [mode.row] : [];
    remember(old, [row]);
    state.records = mode.row ? replaceEntry(state.records, old, [row]) : [...state.records, row];
    render();
    persist();
  });
}

// ---------- wiring ----------
function init() {
  initPWA(() => state.dirty || modalOpen());
  if (!window.agGrid || !window.tabler) {
    showError('Some app files failed to load. Reload the page; if you are offline, open it once while online first.');
    return;
  }
  setTheme(localStorage.getItem('amui.theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
  buildGrid();
  for (const el of document.querySelectorAll('[data-bs-toggle="tooltip"]')) tabler.Tooltip.getOrCreateInstance(el);

  $('themeBtn').addEventListener('click', () => setTheme(document.documentElement.getAttribute('data-bs-theme') === 'dark' ? 'light' : 'dark'));
  if (!fs.hasFS) {
    $('unsupportedAlert').hidden = false;
    for (const id of ['openFolderBtn', 'startFolderBtn']) $(id).disabled = true;
    return;
  }

  $('openFolderBtn').addEventListener('click', guard(pickAndOpen));
  $('startFolderBtn').addEventListener('click', guard(pickAndOpen));
  // No money.csv in the folder: check again, create one, or pick another folder.
  $('missingCheck').addEventListener('click', guard(async () => {
    const handle = await fs.findMoneyCSV(state.dir);
    if (!handle) { showMissing(state.dir, true); return; }
    hideThen('missingModal', guard(() => openFolder(state.dir)));
  }));
  $('missingCreate').addEventListener('click', guard(async () => {
    if (!(await fs.findMoneyCSV(state.dir))) await fs.createInFolder(state.dir, MONEY_CSV, TEMPLATE_CSV);
    hideThen('missingModal', guard(() => openFolder(state.dir)));
  }));
  $('missingOther').addEventListener('click', () => hideThen('missingModal', guard(pickAndOpen)));
  $('backupsBtn').addEventListener('click', openBackups);
  $('accountsBtn').addEventListener('click', openAccounts);
  $('addAccountBtn').addEventListener('click', () => hideThen('accountsModal', () => openAccountForm({ kind: 'add' })));
  $('noAccountsAdd').addEventListener('click', () => { if (!modalOpen()) openAccountForm({ kind: 'add' }); });
  $('accountForm').addEventListener('submit', submitAccount);
  $('accountForm').addEventListener('input', (e) => e.target.classList.remove('is-invalid'));
  guardAmount($('aAmount'), (msg) => {
    $('aAmount').classList.add('is-invalid');
    document.querySelector('#accountForm .invalid-feedback[data-for="amount"]').textContent = msg;
  });
  $('undoBtn').addEventListener('click', undoLast);
  $('saveRetryBtn').addEventListener('click', () => { $('saveAlert').hidden = true; persist(); });
  $('saveAlertClose').addEventListener('click', () => { $('saveAlert').hidden = true; });
  $('forgetBtn').addEventListener('click', guard(async () => { await fs.forget(); await initReconnect(); }));
  guardAmount($('eAmount'), (msg) => {
    $('eAmount').classList.add('is-invalid');
    document.querySelector('#entryForm .invalid-feedback[data-for="amount"]').textContent = msg;
  });

  $('addBtn').addEventListener('click', () => openEntry());
  $('entryForm').addEventListener('submit', submitEntry);
  for (const r of document.querySelectorAll('#entryForm input[name="type"]')) r.addEventListener('change', () => { clearErrors(); syncFormType(); });
  $('entryForm').addEventListener('input', (e) => {
    e.target.classList.remove('is-invalid');
    if (e.target.id === 'eTo' || e.target.id === 'eFrom') { $('eTo').classList.remove('is-invalid'); $('eFrom').classList.remove('is-invalid'); }
  });

  const applyFilters = () => { grid.onFilterChanged(); $('seeAllPeopleCol').hidden = state.view === 'people' || !$('fPerson').value; };
  for (const id of ['fFrom', 'fTo', 'fSearch', 'fPerson']) $(id).addEventListener('input', applyFilters);
  $('filters').addEventListener('submit', (e) => e.preventDefault());
  $('filters').addEventListener('reset', () => setTimeout(applyFilters));
  for (const b of document.querySelectorAll('#viewSwitch [data-view]')) b.addEventListener('click', () => setView(b.dataset.view));
  $('seeAllPeople').addEventListener('click', () => setView('people'));

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z') {
      // Inside a text field, Ctrl+Z stays the browser's own text undo.
      if ($('ledger').hidden || modalOpen() || e.target.closest('input, select, textarea, [contenteditable]')) return;
      e.preventDefault();
      undoLast();
      return;
    }
    if (e.key.toLowerCase() !== 'n' || e.ctrlKey || e.metaKey || e.altKey || $('ledger').hidden || modalOpen()) return;
    if (e.target.closest('input, select, textarea, [contenteditable]')) return;
    e.preventDefault();
    openEntry();
  });

  initReconnect();
}

init();
