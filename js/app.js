// The interface. Stock Tabler markup and components (window.tabler) and AG Grid's default Quartz theme (window.agGrid).
// Data logic lives in csv.js / ledger.js (pure, unit tested) and file access in storage.js.
import { readLedger, writeLedger, TEMPLATE_CSV } from './csv.js';
import {
  tabTotals, matches, people, accounts, pairedTransfers, isOrphanTransfer, validateEntry, entryRecords, entryRows,
  entryForm, replaceEntry, removeEntry, entryChanges, entryAccount, MAX_ACCOUNTS, NEW_ACCOUNT,
} from './ledger.js';
import * as fs from './storage.js';
import { initPWA } from './pwa.js';

const $ = (id) => document.getElementById(id);

const state = {
  records: [],
  extras: [],
  source: null, // { kind: 'file', handle, name, lastModified } | { kind: 'memory', name }
  dirty: false,
  saving: Promise.resolve(),
  dir: null,
  tab: '', // '' is the All tab
  editing: null, // { rows, form } while the form edits an existing entry
};
let grid = null;
let paired = new Set();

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

// ---------- opening files ----------
function showError(msg) {
  $('startError').textContent = msg;
  $('startError').hidden = !msg;
}

function load(text, source) {
  const parsed = readLedger(text);
  if (parsed.missing.length && parsed.records.length) {
    throw new Error(`This CSV has no ${parsed.missing.join(' or ')} column. Expected columns: account, date, description, person, in, out, note, transfer_id.`);
  }
  Object.assign(state, { records: parsed.records, extras: parsed.extras, source, dirty: false, tab: '' });
  showError('');
  $('start').hidden = true;
  $('ledger').hidden = false;
  $('pageHeader').hidden = false;
  $('fileStatus').hidden = false;
  $('filters').reset();
  render();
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

/** Back to the start screen (to pick another file). Returns false if the user chose to stay. */
function showStart(force = false) {
  if (!force && state.dirty && !confirm('You have changes that are not downloaded yet. Leave them?')) return false;
  state.dirty = false;
  for (const id of ['ledger', 'pageHeader', 'fileStatus', 'downloadBtn']) $(id).hidden = true;
  $('start').hidden = false;
  return true;
}

function folderItem(label, onclick) {
  return h('button', { type: 'button', class: 'list-group-item list-group-item-action', onclick }, icon('file-spreadsheet', 'text-green me-2'), label);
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
  $('reconnectBtn').replaceChildren(icon('plug-connected'), saved.kind === 'folder' ? `Reopen ${saved.file}` : `Reopen ${saved.handle.name}`);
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
    kind === 'ok' ? icon('check', 'text-green') : kind === 'busy' ? icon('loader-2') : kind ? icon('alert-triangle', 'text-yellow') : '',
    ' ', text);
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
      setSaveState(`Not saved (${e.message}). Close the file in Excel and try again, or download a copy.`, 'err');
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

// ---------- grid (AG Grid, default Quartz theme, read-only) ----------
const filterValues = () => ({ account: state.tab, from: $('fFrom').value, to: $('fTo').value, search: $('fSearch').value, person: $('fPerson').value });
const amountCompare = (a, b) => (typeof a === 'number' ? a : -Infinity) - (typeof b === 'number' ? b : -Infinity);

function descriptionCell(p) {
  const r = p.data;
  const out = h('div', { class: 'd-flex align-items-center gap-2 h-100' }, h('span', { class: 'text-truncate' }, r.description));
  if (r.transfer_id) {
    out.append(isOrphanTransfer(r, paired)
      ? h('span', { class: 'badge bg-yellow-lt', title: `The other side of transfer ${r.transfer_id} is missing from the file.` }, icon('alert-triangle'), 'Transfer, one side only')
      : h('span', { class: 'badge bg-blue-lt', title: `Transfer ${r.transfer_id}: both sides are in the file` }, 'Transfer'));
  }
  if (r.issues.length) out.append(h('span', { class: 'badge bg-yellow-lt', title: r.issues.join('. ') }, icon('alert-triangle'), 'Check'));
  return out;
}

function actionsCell(p) {
  return h('div', { class: 'd-flex align-items-center gap-1 h-100' },
    h('button', { type: 'button', class: 'btn btn-sm btn-icon btn-ghost-primary', 'aria-label': 'Edit entry', title: 'Edit', onclick: () => openEntry(p.data) }, icon('pencil')),
    h('button', { type: 'button', class: 'btn btn-sm btn-icon btn-ghost-danger', 'aria-label': 'Delete entry', title: 'Delete', onclick: () => deleteEntry(p.data) }, icon('trash')));
}

function buildGrid() {
  const { createGrid, themeQuartz, ModuleRegistry, AllCommunityModule } = agGrid;
  if (ModuleRegistry && AllCommunityModule) ModuleRegistry.registerModules([AllCommunityModule]);
  const amountCol = (field, headerName, cellClass) => ({
    field, headerName, type: 'rightAligned', cellClass, filter: 'agNumberColumnFilter', comparator: amountCompare,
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
      { field: 'date', headerName: 'Date', sort: 'asc', maxWidth: 150, valueFormatter: (p) => fmtDate(p.value),
        filter: 'agDateColumnFilter', filterParams: { comparator: (f, v) => (v < isoDate(f) ? -1 : v > isoDate(f) ? 1 : 0) } },
      { field: 'description', headerName: 'Description', flex: 2, minWidth: 200, cellRenderer: descriptionCell },
      { field: 'person', headerName: 'Person' },
      amountCol('in', 'In', 'text-success'),
      amountCol('out', 'Out', 'text-danger'),
      { field: 'note', headerName: 'Note', flex: 2 },
      { colId: 'actions', headerName: '', sortable: false, filter: false, resizable: false, flex: 0, width: 100, minWidth: 100, cellRenderer: actionsCell },
    ],
    isExternalFilterPresent: () => true,
    doesExternalFilterPass: (node) => matches(node.data, filterValues()),
    onModelUpdated: showTotals,
    onRowDoubleClicked: (e) => openEntry(e.data),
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
  const inTab = state.records.filter((r) => matches(r, { account: state.tab })).length;
  $('rowCount').textContent = `Showing ${rows.length} of ${inTab} ${inTab === 1 ? 'entry' : 'entries'}`;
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
  grid.setColumnsVisible(['account'], !state.tab);
  grid.setGridOption('rowData', state.records);
  grid.onFilterChanged();
  showTotals();
}

// ---------- add / edit form ----------
const FIELD_IDS = { account: 'eAccount', newAccount: 'eNewAccount', from: 'eFrom', to: 'eTo', date: 'eDate', amount: 'eAmount', person: 'ePerson' };
const formType = () => document.querySelector('#entryForm input[name="type"]:checked')?.value ?? 'in';

function defaultAccount(list) {
  const last = localStorage.getItem('amui.account');
  return state.tab || list.find((a) => a === last) || list[0];
}

function fillSelect(sel, list, value, withNew = false) {
  const full = list.length >= MAX_ACCOUNTS;
  sel.replaceChildren(...list.map((a) => h('option', { value: a }, a)),
    withNew ? h('option', { value: NEW_ACCOUNT, disabled: full }, full ? `+ New account (limit of ${MAX_ACCOUNTS} reached)` : '+ New account…') : null);
  sel.value = value ?? '';
}

function syncFormType() {
  const t = formType();
  $('normalFields').hidden = t === 'transfer';
  $('transferFields').hidden = t !== 'transfer';
  $('personRow').hidden = t === 'transfer';
  $('newAccountRow').hidden = t === 'transfer' || $('eAccount').value !== NEW_ACCOUNT;
  $('eDescription').placeholder = t === 'transfer' ? 'Transfer' : '';
}

function clearErrors() {
  for (const el of document.querySelectorAll('#entryForm .is-invalid')) el.classList.remove('is-invalid');
  for (const el of document.querySelectorAll('#entryForm .invalid-feedback')) el.textContent = '';
}

function openEntry(row = null) {
  if (!state.source) return;
  const list = accounts(state.records);
  const f = row ? entryForm(row, state.records) : null;
  state.editing = row ? { rows: entryRows(row, state.records), form: f } : null;
  const acct = f?.account || defaultAccount(list);
  const other = list.find((a) => a !== acct) ?? '';
  $('entryTitle').textContent = !row ? 'Add entry' : f.type === 'transfer' ? 'Edit transfer' : 'Edit entry';
  for (const r of document.querySelectorAll('#entryForm input[name="type"]')) r.checked = r.value === (f?.type ?? 'in');
  fillSelect($('eAccount'), list, f ? (f.type === 'transfer' ? acct : f.account) : acct, true);
  $('accountLimit').hidden = list.length < MAX_ACCOUNTS;
  $('accountLimit').textContent = `You have ${MAX_ACCOUNTS} accounts, the most this app allows.`;
  fillSelect($('eFrom'), list, f?.type === 'transfer' ? f.from : acct);
  fillSelect($('eTo'), list, f?.type === 'transfer' ? f.to : other);
  $('eNewAccount').value = '';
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
  type: formType(), account: $('eAccount').value, newAccount: $('eNewAccount').value, from: $('eFrom').value, to: $('eTo').value,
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
      apply(replaceEntry(state.records, editing.rows, newRows), f, newRows);
    });
    return;
  }
  modal('entryModal').hide();
  apply([...state.records, ...newRows], f, newRows);
}

function apply(records, f, newRows) {
  state.records = records;
  state.editing = null;
  if (f.type !== 'transfer') localStorage.setItem('amui.account', entryAccount(f, accounts(records)));
  if (state.tab && !newRows.some((r) => r.account === state.tab)) state.tab = newRows[0].account;
  render();
  persist();
}

async function deleteEntry(row) {
  const rows = entryRows(row, state.records);
  const amount = (r) => money.format(typeof r.out === 'number' ? r.out : typeof r.in === 'number' ? r.in : 0);
  const transfer = rows.length === 2;
  const out = rows.find((r) => typeof r.out === 'number') ?? rows[0];
  const body = transfer
    ? h('div', {}, 'This deletes both sides of the transfer: ', h('strong', {}, `${out.account} → ${rows.find((r) => r !== out).account}`), `, ${amount(out)} on ${fmtDate(out.date)}.`)
    : h('div', {}, h('strong', {}, row.description || '(no description)'), ` · ${row.account} · ${fmtDate(row.date)} · ${amount(row)}`);
  const ok = await confirmModal({ title: transfer ? 'Delete this transfer?' : 'Delete this entry?', body, ok: transfer ? 'Delete both sides' : 'Delete', danger: true });
  if (!ok) return;
  state.records = removeEntry(state.records, row);
  render();
  persist();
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
  if (!fs.hasFS) $('fallbackBanner').hidden = false;

  const openFile = guard(async () => {
    if (fs.hasFS) { const handle = await fs.pickFile(); if (showStart()) await openHandle(handle); }
    else $('fileInput').click();
  });
  const newFile = guard(async () => {
    if (fs.hasFS && 'showSaveFilePicker' in window) {
      const handle = await fs.saveAsNew('money.csv', TEMPLATE_CSV);
      if (showStart()) await openHandle(handle);
    } else if (showStart()) {
      load(TEMPLATE_CSV, { kind: 'memory', name: 'money.csv' });
    }
  });
  $('openFileBtn').addEventListener('click', openFile);
  $('startOpenBtn').addEventListener('click', openFile);
  $('newBtn').addEventListener('click', newFile);
  $('startNewBtn').addEventListener('click', newFile);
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
  $('sampleBtn').addEventListener('click', guard(async () => {
    const res = await fetch('sample.csv', { cache: 'no-store' });
    if (!res.ok) throw new Error('Could not load the sample file (it needs an internet connection).');
    load(await res.text(), { kind: 'memory', name: 'sample.csv' });
  }));
  $('forgetBtn').addEventListener('click', guard(async () => { await fs.forget(); $('reconnectBtn').hidden = true; $('forgetBtn').hidden = true; }));
  $('downloadBtn').addEventListener('click', downloadCSV);

  $('addBtn').addEventListener('click', () => openEntry());
  $('entryForm').addEventListener('submit', submitEntry);
  for (const r of document.querySelectorAll('#entryForm input[name="type"]')) r.addEventListener('change', () => { clearErrors(); syncFormType(); });
  $('eAccount').addEventListener('change', () => { syncFormType(); if ($('eAccount').value === NEW_ACCOUNT) $('eNewAccount').focus(); });
  $('entryForm').addEventListener('input', (e) => {
    e.target.classList.remove('is-invalid');
    if (e.target.id === 'eTo' || e.target.id === 'eFrom') { $('eTo').classList.remove('is-invalid'); $('eFrom').classList.remove('is-invalid'); }
  });

  const applyFilters = () => grid.onFilterChanged();
  for (const id of ['fFrom', 'fTo', 'fSearch', 'fPerson']) $(id).addEventListener('input', applyFilters);
  $('filters').addEventListener('submit', (e) => e.preventDefault());
  $('filters').addEventListener('reset', () => setTimeout(applyFilters));

  document.addEventListener('keydown', (e) => {
    if (e.key.toLowerCase() !== 'n' || e.ctrlKey || e.metaKey || e.altKey || $('ledger').hidden || modalOpen()) return;
    if (e.target.closest('input, select, textarea, [contenteditable]')) return;
    e.preventDefault();
    openEntry();
  });

  initReconnect();
}

init();
