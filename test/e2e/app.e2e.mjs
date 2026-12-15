// End-to-end tests in headless Chromium. Not part of `npm test` (they need a browser):
//   PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core CHROME=/path/to/chrome npm run e2e
// The pickers are simulated: they return real File System Access handles from the test browser's private
// origin storage, standing in for the user's folder. (The app itself never writes to browser storage.)
// Set SHOTS=/some/dir to save screenshots. Set E2E_URL to test a deployed copy instead of a local server
// (the update-prompt part of the offline test then is skipped: it needs to change the served version).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { cpSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const repo = fileURLToPath(new URL('../..', import.meta.url));
const SAMPLE = readFileSync(join(repo, 'sample.csv'), 'utf8');
const SHOTS = process.env.SHOTS;
const VERSION = /APP_VERSION = '([^']+)'/.exec(readFileSync(join(repo, 'js/version.js'), 'utf8'))[1];

// A copy of the app, so the update test can change its version without touching the repo.
const root = mkdtempSync(join(tmpdir(), 'amui-e2e-'));
cpSync(repo, root, { recursive: true, filter: (p) => !/[\\/](\.git|node_modules|\.claude)([\\/]|$)/.test(p) });
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.csv': 'text/csv',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = join(root, path.endsWith('/') ? path + 'index.html' : path);
  if (!file.startsWith(root)) { res.writeHead(403).end(); return; }
  try {
    const body = readFileSync(file);
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' }).end(body);
  } catch { res.writeHead(404).end(); }
});
let browser, URL_;

before(async () => {
  if (process.env.E2E_URL) URL_ = process.env.E2E_URL;
  else {
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    URL_ = `http://127.0.0.1:${server.address().port}/`;
  }
  browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
});
after(async () => { await browser?.close(); if (server.listening) server.close(); rmSync(root, { recursive: true, force: true }); });

/** A fresh browser profile with a simulated user folder holding `files`. */
async function open(files = { 'money.csv': SAMPLE }, { noFS = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  await ctx.addInitScript((files) => {
    const folder = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('My ledger', { create: true });
    window.__seed = async () => {
      if (localStorage.getItem('e2e.seeded')) return;
      const dir = await folder();
      for (const [name, text] of Object.entries(files)) {
        const path = name.split('/');
        let d = dir;
        for (const part of path.slice(0, -1)) d = await d.getDirectoryHandle(part, { create: true });
        const w = await (await d.getFileHandle(path.at(-1), { create: true })).createWritable();
        await w.write(text); await w.close();
      }
      localStorage.setItem('e2e.seeded', '1');
    };
    window.showDirectoryPicker = async () => { await window.__seed(); return folder(); };
    const sub = async (path) => { let d = await folder(); for (const p of path.split('/').filter(Boolean)) d = await d.getDirectoryHandle(p); return d; };
    window.__read = async (path) => {
      const parts = path.split('/');
      const f = await (await (await sub(parts.slice(0, -1).join('/'))).getFileHandle(parts.at(-1))).getFile();
      return new TextDecoder('utf-8', { ignoreBOM: true }).decode(await f.arrayBuffer()); // keeps the BOM, so bytes compare exactly
    };
    window.__write = async (name, text) => {
      const w = await (await (await folder()).getFileHandle(name, { create: true })).createWritable();
      await w.write(text); await w.close();
    };
    window.__list = async (path) => {
      const d = await sub(path).catch(() => null);
      if (!d) return null;
      const names = [];
      for await (const e of d.values()) names.push(e.name);
      return names.sort();
    };
    // Simulated failure of writing money.csv itself (for example Excel holding a lock): fails __failWrite times.
    const realWritable = FileSystemFileHandle.prototype.createWritable;
    FileSystemFileHandle.prototype.createWritable = function (opts) {
      if (window.__failWrite > 0 && this.name.toLowerCase() === 'money.csv') {
        window.__failWrite--;
        return Promise.reject(new DOMException('The file is locked by another program (simulated)', 'NoModificationAllowedError'));
      }
      return realWritable.call(this, opts);
    };
    // Simulated failure of the backups folder (for example a full disk).
    const real = FileSystemDirectoryHandle.prototype.getDirectoryHandle;
    FileSystemDirectoryHandle.prototype.getDirectoryHandle = function (name, opts) {
      if (window.__failBackup && name === 'backups') return Promise.reject(new DOMException('The disk is full (simulated)', 'QuotaExceededError'));
      return real.call(this, name, opts);
    };
  }, files);
  if (noFS) await ctx.addInitScript(() => { delete window.showDirectoryPicker; delete window.showOpenFilePicker; delete window.showSaveFilePicker; });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  await page.goto(URL_);
  return { ctx, page };
}

const read = (page, path = 'money.csv') => page.evaluate((p) => window.__read(p), path);
const backups = async (page) => ((await page.evaluate(() => window.__list('backups'))) ?? []).filter((n) => n.startsWith('money-'));
const idle = (page) => page.waitForFunction(() => !document.querySelector('.modal.show, .modal.fade.show, .modal-backdrop'));
async function saved(page) {
  await page.waitForFunction(() => /Saved|Restored|Not saved/.test(document.getElementById('saveState').textContent));
}

async function openFolder(page) {
  await page.click('#startFolderBtn');
  await page.waitForSelector('#ledger:not([hidden])');
}

async function addEntry(page, { desc, amount = '100', person = 'E2E', type = 'in' }) {
  await page.click('#addBtn');
  await page.waitForSelector('#entryModal.show');
  await page.click(`#entryForm label[for="type${type[0].toUpperCase() + type.slice(1)}"]`);
  if (type === 'transfer') {
    await page.selectOption('#eFrom', 'Personal');
    await page.selectOption('#eTo', 'Savings');
  } else await page.fill('#ePerson', person);
  await page.fill('#eAmount', amount);
  await page.fill('#eDescription', desc);
  await page.click('#entrySave');
  await idle(page);
  await saved(page);
}

async function confirm(page, expectText) {
  await page.waitForSelector('#confirmModal.show');
  const body = await page.textContent('#confirmModal');
  if (expectText) assert.match(body, expectText);
  await page.click('#confirmOk');
  await idle(page);
  return body;
}

async function undoIt(page, how = 'button', expectText) {
  if (how === 'button') await page.click('#undoBtn');
  else { await page.click('.page-title'); await page.keyboard.press('Control+z'); }
  const body = await confirm(page, expectText);
  await saved(page);
  return body;
}

async function shot(page, name) {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, name) });
}

test('folder mode: a backup equal to the file before the save is made before every save', async () => {
  const { ctx, page } = await open();
  await openFolder(page);
  assert.equal(await page.isVisible('#backupsBtn'), true);
  assert.equal(await page.isDisabled('#undoBtn'), true);
  assert.equal(await page.textContent('#folderName'), 'My ledger');
  assert.match(await page.textContent('#fileStatus'), /money\.csv/);
  const before = await read(page);
  assert.deepEqual(await page.evaluate(() => window.__list('backups')), null); // created on first save
  await addEntry(page, { desc: 'E2E first' });
  const [b1] = await backups(page);
  assert.match(b1, /^money-\d{4}-\d{2}-\d{2}-\d{6}\.csv$/);
  assert.equal(await read(page, `backups/${b1}`), before);
  const afterFirst = await read(page);
  assert.ok(afterFirst.includes('E2E first'));
  await addEntry(page, { desc: 'E2E second' });
  const list = await backups(page);
  assert.equal(list.length, 2);
  assert.equal(await read(page, `backups/${list[1]}`), afterFirst);
  assert.deepEqual(page.errors, []);
  await page.fill('#fSearch', '');
  await shot(page, 'v1.3.0-main-light.png');
  await page.click('#themeBtn');
  await page.waitForTimeout(300);
  await shot(page, 'v1.3.0-main-dark.png');
  await ctx.close();
});

test('rotation: the 21st save deletes the oldest backup and nothing else', async () => {
  const decoys = { 'backups/notes.txt': 'x', 'backups/other-2026-01-01-000000.csv': 'x', 'backups/money-2026-01-01-000000.csv.bak': 'x', 'backups/money-notes.csv': 'x' };
  const { ctx, page } = await open({ 'money.csv': SAMPLE, ...decoys });
  await openFolder(page);
  const original = await read(page);
  for (let i = 1; i <= 20; i++) await addEntry(page, { desc: `R${i}` });
  let list = await backups(page);
  assert.equal(list.filter((n) => /^money-\d{4}-\d{2}-\d{2}-\d{6}\.csv$/.test(n)).length, 20);
  const oldest = list.filter((n) => /\d{6}\.csv$/.test(n))[0];
  assert.equal(await read(page, `backups/${oldest}`), original);
  await addEntry(page, { desc: 'R21' });
  const all = await page.evaluate(() => window.__list('backups'));
  list = all.filter((n) => /^money-\d{4}-\d{2}-\d{2}-\d{6}\.csv$/.test(n));
  assert.equal(list.length, 20);
  assert.ok(!list.includes(oldest), 'the oldest backup is deleted');
  for (const d of Object.keys(decoys)) assert.ok(all.includes(d.slice('backups/'.length)), `${d} is kept`);
  await ctx.close();
});

test('restore: backs up the current file, then replaces it and reloads the grid', async () => {
  const { ctx, page } = await open();
  await openFolder(page);
  const original = await read(page);
  const count0 = await page.textContent('#rowCount');
  await addEntry(page, { desc: 'Restore A' });
  await addEntry(page, { desc: 'Restore B' });
  const current = await read(page);
  await page.click('#backupsBtn');
  await page.waitForSelector('#backupsModal.show');
  assert.equal(await page.locator('#backupsList tr').count(), 2);
  await page.waitForTimeout(300);
  await shot(page, 'v1.3.0-backups-modal.png');
  await page.locator('#backupsList tr').last().locator('button:has-text("Restore")').click(); // the oldest: the file as opened
  await confirm(page, /Restore this backup\?/);
  await page.waitForFunction(() => /Restored/.test(document.getElementById('saveState').textContent));
  assert.equal(await read(page), original);
  assert.equal(await page.textContent('#rowCount'), count0);
  assert.equal(await page.isDisabled('#undoBtn'), true);
  const list = await backups(page);
  assert.equal(list.length, 3);
  assert.equal(await read(page, `backups/${list.at(-1)}`), current); // the file before the restore
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

test('a failed backup blocks the save and shows an alert; Try again saves', async () => {
  const { ctx, page } = await open();
  await openFolder(page);
  await addEntry(page, { desc: 'OK first' });
  const before = await read(page);
  const n = (await backups(page)).length;
  await page.evaluate(() => { window.__failBackup = true; });
  await addEntry(page, { desc: 'Blocked' });
  await page.waitForSelector('#saveAlert:not([hidden])');
  assert.match(await page.textContent('#saveAlert'), /disk is full/);
  assert.match(await page.textContent('#saveState'), /Not saved/);
  assert.equal(await read(page), before, 'the file is untouched');
  await page.evaluate(() => { window.__failBackup = false; });
  assert.equal((await backups(page)).length, n, 'no backup was written either');
  await page.click('#saveRetryBtn');
  await page.waitForFunction(() => document.getElementById('saveState').textContent.trim() === 'Saved');
  assert.ok((await read(page)).includes('Blocked'));
  assert.equal(await page.isHidden('#saveAlert'), true);
  assert.equal((await backups(page)).length, n + 1);
  await ctx.close();
});

test('undo: add, edit, delete and transfer, each through the save path', async () => {
  const { ctx, page } = await open();
  await openFolder(page);
  const original = await read(page);

  await addEntry(page, { desc: 'Undo add' });
  assert.equal(await page.isEnabled('#undoBtn'), true);
  await undoIt(page, 'button', /Undo adding this entry\?[\s\S]*Undo add/);
  // The first write puts the original rows in the app's own format (BOM, CRLF, ISO dates); after that, compare exactly.
  const canonical = await read(page);
  const lines = (t) => t.replace(/^\uFEFF/, '').trim().split(/\r?\n/).length;
  assert.equal(lines(canonical), lines(original));
  assert.ok(!canonical.includes('Undo add'));
  assert.equal(await page.isDisabled('#undoBtn'), true);

  await page.fill('#fSearch', 'Salary');
  await page.waitForTimeout(200);
  await page.dblclick('#grid .ag-row >> nth=0');
  await page.waitForSelector('#entryModal.show');
  await page.fill('#eDescription', 'Salary EDITED');
  await page.click('#entrySave');
  await confirm(page);
  await saved(page);
  assert.ok((await read(page)).includes('Salary EDITED'));
  await undoIt(page, 'keyboard', /Undo the changes to this entry\?[\s\S]*Salary EDITED/);
  assert.equal(await read(page), canonical);

  await page.click('#grid [aria-label="Delete entry"] >> nth=0');
  await confirm(page);
  await saved(page);
  const salaries = (t) => t.split(',Salary,').length - 1;
  assert.equal(salaries(await read(page)), salaries(canonical) - 1);
  await undoIt(page, 'button', /Undo deleting this entry\?/);
  assert.equal(await read(page), canonical);
  await page.fill('#fSearch', '');

  await addEntry(page, { type: 'transfer', amount: '4321', desc: 'Undo transfer' });
  assert.equal((await read(page)).split('Undo transfer').length - 1, 2);
  const body = await undoIt(page, 'keyboard', /Undo adding this transfer\?/);
  assert.equal(body.split('Undo transfer').length - 1, 2, 'the summary lists both rows');
  assert.equal(await read(page), canonical);

  assert.equal((await backups(page)).length, 8); // every save and every undo made a backup first
  assert.deepEqual(page.errors, []);

  await addEntry(page, { desc: 'Before another file' });
  await page.click('#openFolderBtn');
  await page.waitForFunction(() => document.getElementById('undoBtn').disabled, null, { timeout: 5000 }); // opening the folder again clears undo
  await ctx.close();
});

test('remembered folder: Reconnect is first and primary, "Open a different folder" is an outline button under it', async () => {
  const { ctx, page } = await open();
  await openFolder(page);
  assert.equal(await page.getAttribute('#openFolderBtn', 'class'), 'btn btn-outline-secondary', 'header button is outline once open');
  assert.equal(await page.isVisible('#openFolderBtn'), true);
  await page.reload();
  await page.waitForSelector('#reconnectGroup:not([hidden])');
  const btns = await page.$$eval('#start .empty-action button', (els) => els.filter((e) => e.offsetParent).map((e) => ({ id: e.id, cls: e.className, text: e.textContent.trim() })));
  assert.deepEqual(btns, [
    { id: 'reconnectBtn', cls: 'btn btn-primary btn-lg w-100', text: 'Reconnect "My ledger"' },
    { id: 'startFolderBtn', cls: 'btn btn-outline-secondary w-100', text: 'Open a different folder' },
  ]);
  assert.match(await page.textContent('#reconnectGroup .text-secondary.small'), /Opens the same folder and money\.csv again — no need to pick it\./);
  assert.ok(await page.$('#reconnectBtn i.ti-folder'));
  assert.equal(await page.isHidden('#openFolderBtn'), true, 'no folder control in the header on the start screen');
  assert.equal(await page.locator('header #reconnectBtn').count(), 0);
  await page.mouse.move(5, 300); // the pointer still rests where Open folder was clicked; don't shoot a hover
  await page.waitForTimeout(300);
  await shot(page, 'v1.3.1-reconnect.png');
  await page.click('#reconnectBtn');
  await page.waitForSelector('#ledger:not([hidden])');
  assert.equal(await page.isVisible('#backupsBtn'), true);
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

test('no remembered folder: only the primary Open folder button', async () => {
  const { ctx, page } = await open();
  await page.waitForSelector('#startFolderBtn');
  await page.waitForTimeout(300); // initReconnect has looked
  const btns = await page.$$eval('#start .empty-action button', (els) => els.filter((e) => e.offsetParent).map((e) => ({ id: e.id, cls: e.className, text: e.textContent.trim() })));
  assert.deepEqual(btns, [{ id: 'startFolderBtn', cls: 'btn btn-primary', text: 'Open folder' }]);
  assert.equal(await page.isHidden('#openFolderBtn'), true);
  await ctx.close();
});

test('Reconnect: denied permission or a deleted folder shows an alert, and Open a different folder still works', async () => {
  const { ctx, page } = await open();
  await openFolder(page);
  await page.reload();
  await page.waitForSelector('#reconnectGroup:not([hidden])');
  await page.evaluate(() => {
    FileSystemHandle.prototype.queryPermission = async () => 'prompt';
    FileSystemHandle.prototype.requestPermission = async () => 'denied';
  });
  await page.click('#reconnectBtn');
  await page.waitForSelector('#startError:not([hidden])');
  assert.match(await page.textContent('#startError'), /permission to edit "My ledger" was not given/);
  assert.equal(await page.isEnabled('#startFolderBtn'), true);

  await page.reload();
  await page.waitForSelector('#reconnectGroup:not([hidden])');
  await page.evaluate(async () => (await navigator.storage.getDirectory()).removeEntry('My ledger', { recursive: true }));
  await page.click('#reconnectBtn');
  await page.waitForSelector('#startError:not([hidden])');
  assert.match(await page.textContent('#startError'), /"My ledger" was moved, renamed or deleted/);
  // pick another folder: it replaces the remembered one
  await page.evaluate(() => localStorage.removeItem('e2e.seeded'));
  await page.click('#startFolderBtn');
  await page.waitForSelector('#ledger:not([hidden])');
  await ctx.close();
});

test('offline: the app reloads without a network and still saves with a backup; an update shows the prompt', async () => {
  const { ctx, page } = await open();
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  assert.equal(await page.evaluate(() => !!navigator.serviceWorker.controller), true);
  await ctx.setOffline(true);
  await page.reload();
  assert.equal(await page.textContent('#appVersion'), `v${VERSION}`);
  assert.equal(await page.textContent('#offlineState'), 'Offline.');
  await openFolder(page);
  await addEntry(page, { desc: 'Offline save' });
  assert.ok((await read(page)).includes('Offline save'));
  assert.equal((await backups(page)).length, 1);
  await ctx.setOffline(false);
  if (process.env.E2E_URL) { assert.deepEqual(page.errors, []); await ctx.close(); return; }

  const vfile = join(root, 'js/version.js');
  const v = readFileSync(vfile, 'utf8');
  writeFileSync(vfile, v.replace(`'${VERSION}'`, "'9.9.9'"));
  try {
    await page.reload();
    await page.waitForSelector('#updateToast.show', { timeout: 15000 });
    assert.ok((await page.textContent('#updateText')).includes(`v${VERSION} → v9.9.9`));
  } finally { writeFileSync(vfile, v); }
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

test('start: Open folder is the only way in; no Open CSV / New CSV / download / sample controls', async () => {
  const { ctx, page } = await open();
  await page.waitForSelector('#startFolderBtn');
  assert.match(await page.getAttribute('#startFolderBtn', 'class'), /\bbtn-primary\b/);
  const html = await page.content();
  for (const gone of ['openFileBtn', 'startOpenBtn', 'newBtn', 'startNewBtn', 'downloadBtn', 'fileInput', 'folderInput', 'sampleBtn', 'backupsOffAlert', 'folderList']) {
    assert.equal(await page.locator(`#${gone}`).count(), 0, `#${gone} is gone`);
  }
  assert.doesNotMatch(html, /Open CSV|New CSV|Download updated CSV/);
  assert.equal(await page.isHidden('#unsupportedAlert'), true);
  await shot(page, 'v1.3.0-empty.png');
  await ctx.close();
});

test('a folder with Money.CSV (other case) and other CSVs opens that file and ignores the rest', async () => {
  const { ctx, page } = await open({ 'Money.CSV': SAMPLE, 'other.csv': 'account,date,in\r\nX,2026-01-01,1\r\n' });
  await openFolder(page);
  assert.match(await page.textContent('#rowCount'), /of 28 entries/);
  await addEntry(page, { desc: 'Case' });
  const names = await page.evaluate(() => window.__list(''));
  assert.ok(names.includes('Money.CSV') && !names.includes('money.csv'), 'writes go to the file that is there');
  assert.match((await backups(page))[0], /^money-\d{4}-\d{2}-\d{2}-\d{6}\.csv$/);
  await ctx.close();
});

test('no money.csv: the modal offers Check again, Create new and Choose another folder', async () => {
  const { ctx, page } = await open({ 'notes.csv': 'a,b\r\n' });
  await page.click('#startFolderBtn');
  await page.waitForSelector('#missingModal.show');
  assert.match(await page.textContent('#missingModal'), /No money\.csv in this folder[\s\S]*copy it into this folder and click Check again[\s\S]*create a new empty one here/);
  assert.equal(await page.textContent('#missingFolder'), 'My ledger');
  await page.waitForTimeout(300);
  await shot(page, 'v1.3.0-no-money-csv-modal.png');
  await page.click('#missingCheck');
  await page.waitForSelector('#missingAgain:not([hidden])');
  assert.equal(await page.isVisible('#missingModal'), true);
  // copy an existing file in, then Check again opens it
  await page.evaluate((t) => window.__write('money.csv', t), SAMPLE);
  await page.click('#missingCheck');
  await page.waitForSelector('#ledger:not([hidden])');
  await idle(page);
  assert.match(await page.textContent('#rowCount'), /of 28 entries/);
  await ctx.close();
});

test('no money.csv: Create new writes the header with BOM and CRLF, then opens it', async () => {
  const { ctx, page } = await open({ 'notes.txt': 'x' });
  await page.click('#startFolderBtn');
  await page.waitForSelector('#missingModal.show');
  await page.click('#missingCreate');
  await page.waitForSelector('#ledger:not([hidden])');
  // first run: set up the first account
  await page.waitForSelector('#accountModal.show');
  assert.equal(await read(page), '﻿account,date,description,person,in,out,note,transfer_id,kind\r\n');
  assert.equal(await page.textContent('#accountTitle'), 'Set up your first account');
  assert.equal(await page.inputValue('#aName'), 'Personal');
  assert.equal(await page.inputValue('#aAmount'), '0');
  await page.waitForTimeout(300);
  await shot(page, 'v1.4.0-first-run.png');
  await page.fill('#aAmount', '2500');
  await page.click('#accountSave');
  await idle(page);
  await saved(page);
  const today = await page.evaluate(() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; });
  assert.equal(await read(page), `﻿account,date,description,person,in,out,note,transfer_id,kind\r\nPersonal,${today},Opening balance,,2500,,,,opening\r\n`);
  assert.equal(await page.isHidden('#noAccountsAlert'), true);
  assert.equal(await page.isEnabled('#addBtn'), true);
  await addEntry(page, { desc: 'First entry' });
  assert.ok((await read(page)).includes('First entry'));
  await ctx.close();
});

test('first run: Cancel leaves a hint, and Add entry is disabled with "Add an account first"', async () => {
  const { ctx, page } = await open({ 'money.csv': '﻿account,date,description,person,in,out,note,transfer_id\r\n' }); // an empty money.csv
  await openFolder(page);
  await page.waitForSelector('#accountModal.show');
  await page.click('#accountForm .btn-close');
  await idle(page);
  assert.equal(await page.isVisible('#noAccountsAlert'), true);
  assert.equal(await page.isDisabled('#addBtn'), true);
  assert.equal(await page.getAttribute('#addWrap', 'data-bs-original-title') ?? await page.getAttribute('#addWrap', 'title'), 'Add an account first');
  await page.keyboard.press('n');
  await page.waitForTimeout(300);
  assert.equal(await page.isHidden('#entryModal'), true, 'N does nothing either');
  await page.click('#noAccountsAdd');
  await page.waitForSelector('#accountModal.show');
  assert.equal(await page.textContent('#accountTitle'), 'Add account');
  await ctx.close();
});

test('no money.csv: Choose another folder opens the picker again', async () => {
  const { ctx, page } = await open({ 'notes.txt': 'x' });
  await page.click('#startFolderBtn');
  await page.waitForSelector('#missingModal.show');
  await page.evaluate((t) => window.__write('money.csv', t), SAMPLE); // the "other" folder (same simulated one) now has it
  await page.click('#missingOther');
  await page.waitForSelector('#ledger:not([hidden])');
  await ctx.close();
});

test('unsupported browser: an alert, and Open folder is disabled', async () => {
  const { ctx, page } = await open(undefined, { noFS: true });
  await page.waitForSelector('#unsupportedAlert:not([hidden])');
  assert.match(await page.textContent('#unsupportedAlert'), /This app needs Google Chrome or Microsoft Edge on a computer/);
  assert.equal(await page.isDisabled('#startFolderBtn'), true);
  assert.equal(await page.isDisabled('#openFolderBtn'), true);
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

test('amount field: letters and extra dots or decimals are blocked while typing; bad pastes are refused whole', async () => {
  const { ctx, page } = await open();
  await openFolder(page);
  await page.click('#addBtn');
  await page.waitForSelector('#entryModal.show');
  assert.equal(await page.getAttribute('#eAmount', 'type'), 'text');
  assert.equal(await page.getAttribute('#eAmount', 'inputmode'), 'decimal');
  await page.click('#eAmount');
  await page.keyboard.type('abc');
  assert.equal(await page.inputValue('#eAmount'), '', 'letters do nothing');
  await page.keyboard.type('1e2-+3.4.56');
  assert.equal(await page.inputValue('#eAmount'), '123.45');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Home');
  await page.keyboard.type('9');
  assert.equal(await page.inputValue('#eAmount'), '9123.4', 'editing keys still work');
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Delete');
  const paste = (text) => page.evaluate((t) => {
    const el = document.getElementById('eAmount');
    const dt = new DataTransfer();
    dt.setData('text/plain', t);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    return el.value;
  }, text);
  assert.equal(await paste('12.345'), '', '12.345 is refused');
  assert.equal(await page.isVisible('#eAmount.is-invalid'), true);
  for (const bad of ['abc', '-5', '1e3']) assert.equal(await paste(bad), '', bad);
  assert.equal(await paste('1,000'), '1000');
  await page.fill('#eAmount', '');
  assert.equal(await paste('  42.5 '), '42.5');
  await page.click('#entryForm .btn-close');
  await idle(page);
  await ctx.close();
});

test('the Add/Edit modal has a quiet type cue in stock Tabler classes', async () => {
  const { ctx, page } = await open();
  await openFolder(page);
  await page.click('#addBtn');
  await page.waitForSelector('#entryModal.show');
  const cue = () => page.evaluate(() => ({
    status: document.getElementById('entryStatus').className,
    icon: document.getElementById('entryIcon').className,
    save: document.getElementById('entrySave').className,
    labels: [...document.querySelectorAll('#entryForm .btn-group label')].map((l) => l.className),
  }));
  const expect = { in: ['success', 'arrow-down-left'], out: ['danger', 'arrow-up-right'], transfer: ['primary', 'arrows-exchange'] };
  for (const [type, [color, iconName]] of Object.entries(expect)) {
    await page.click(`#entryForm label[for="type${type[0].toUpperCase() + type.slice(1)}"]`);
    const c = await cue();
    assert.equal(c.status, `modal-status bg-${color}`, type);
    assert.equal(c.icon, `ti ti-${iconName} icon text-${color} me-2`, type);
    assert.equal(c.save, `btn btn-${color} ms-auto`, type);
    assert.deepEqual(c.labels, ['btn btn-outline-success', 'btn btn-outline-danger', 'btn btn-outline-primary']);
    assert.equal(await page.isChecked(`#type${type[0].toUpperCase() + type.slice(1)}`), true);
    await page.waitForTimeout(250);
    await shot(page, `v1.3.0-modal-${type}.png`);
  }
  await page.click('#entryForm .btn-close');
  await idle(page);
  // Edit opens with the row's type: a money-out row
  await page.fill('#fSearch', 'Flat rent');
  await page.waitForTimeout(200);
  await page.dblclick('#grid .ag-row:has-text("Mr. Kulkarni") >> nth=0');
  await page.waitForSelector('#entryModal.show');
  assert.equal((await cue()).status, 'modal-status bg-danger');
  await ctx.close();
});

test('a failed write keeps the change; opening another folder asks first; Try again saves it', async () => {
  const { ctx, page } = await open();
  await openFolder(page);
  const before = await read(page);
  await page.evaluate(() => { window.__failWrite = 1; });
  await addEntry(page, { desc: 'Locked by Excel' });
  await page.waitForSelector('#saveAlert:not([hidden])');
  assert.match(await page.textContent('#saveAlertTitle'), /Not saved — close money\.csv in Excel, then click Try again/);
  assert.match(await page.textContent('#saveAlert'), /locked by another program/);
  assert.equal(await read(page), before, 'money.csv is untouched');
  await page.fill('#fSearch', 'Locked by Excel');
  await page.waitForFunction(() => /Showing 1 of/.test(document.getElementById('rowCount').textContent));
  await page.fill('#fSearch', '');

  // leaving is guarded
  assert.equal(await page.evaluate(() => { const e = new Event('beforeunload', { cancelable: true }); dispatchEvent(e); return e.defaultPrevented; }), true);
  // opening another folder asks; Cancel keeps everything
  let asked = '';
  page.once('dialog', (d) => { asked = d.message(); d.dismiss(); });
  await page.click('#openFolderBtn');
  await page.waitForFunction(() => true);
  await page.waitForTimeout(300);
  assert.match(asked, /not saved/);
  assert.equal(await page.isVisible('#ledger'), true);
  assert.equal(await page.isVisible('#saveAlert'), true);

  const n = (await backups(page)).length;
  await page.click('#saveRetryBtn');
  await page.waitForFunction(() => document.getElementById('saveState').textContent.trim() === 'Saved');
  assert.ok((await read(page)).includes('Locked by Excel'));
  assert.equal(await page.isHidden('#saveAlert'), true);
  assert.equal((await backups(page)).length, n + 1, 'Try again backs up first');
  assert.equal(await page.evaluate(() => { const e = new Event('beforeunload', { cancelable: true }); dispatchEvent(e); return e.defaultPrevented; }), false);
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

const today = (page) => page.evaluate(() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; });

test('start screen: the How to use card, only there', async () => {
  const { ctx, page } = await open();
  await page.waitForSelector('#howTo');
  assert.equal(await page.textContent('#howTo .card-title'), 'How to use');
  const steps = await page.$$eval('#howTo ol li', (els) => els.map((e) => e.textContent));
  assert.deepEqual(steps, [
    'Make one folder on your computer (for example Documents\\Hisaab) and open it here.',
    'No money.csv in it? The app will make one for you. All your entries are saved in this file only.',
    'Before every save, a copy goes in the "backups" folder. The last 20 copies are kept.',
    'Make separate accounts — like Personal, Shop 1, Shop 2.',
    'Add Money in or Money out in any account, or use Transfer to move money from one account to another.',
    "Click People to see each person's total in, out and balance. Click a name to see their entries.",
    'Nothing goes on the internet. Your data stays on your computer.',
  ]);
  const [a, b] = await page.$$eval('#start .card', (els) => els.map((e) => e.getBoundingClientRect().width));
  assert.equal(a, b, 'same width as the start card');
  assert.ok(a >= 700, `the start cards are at least 700px wide at a 1400px viewport (got ${a})`);
  const [ca, cb] = await page.$$eval('#start .card', (els) => els.map((e) => { const r = e.getBoundingClientRect(); return r.left + r.width / 2; }));
  assert.ok(Math.abs(ca - 700) < 2 && Math.abs(cb - 700) < 2, 'both cards are centred');
  await shot(page, 'v2.0.0-start.png');
  await openFolder(page);
  assert.equal(await page.isHidden('#howTo'), true);
  await ctx.close();
});

/** The grid's visible header cells, left to right: col-id, label, and whether the label is cut off. */
const headers = (page) => page.$$eval('#grid .ag-header-row-column .ag-header-cell', (els) => els
  .map((e) => {
    const label = e.querySelector('.ag-header-cell-text');
    return { id: e.getAttribute('col-id'), text: label?.textContent ?? '', left: e.getBoundingClientRect().left,
      cut: !!label && label.scrollWidth > label.clientWidth };
  })
  .sort((a, b) => a.left - b.left));
/** Waits until AG Grid has finished sizing its columns: each header lines up with its first-row cell. */
const gridSettled = (page) => page.waitForFunction(() => {
  const cells = [...document.querySelectorAll('#grid .ag-row[row-index="0"] .ag-cell')];
  return cells.length && cells.every((c) => {
    const hd = document.querySelector(`#grid .ag-header-cell[col-id="${c.getAttribute('col-id')}"]`);
    return hd && Math.abs(hd.getBoundingClientRect().left - c.getBoundingClientRect().left) < 1;
  });
});

const firstRow = (page) => page.$eval('#grid .ag-row[row-index="0"]', (r) => ({
  date: r.querySelector('[col-id="date"]').textContent, description: r.querySelector('[col-id="description"]').textContent }));
const dateSort = (page) => page.getAttribute('#grid .ag-header-cell[col-id="date"]', 'aria-sort');

test('the grid opens newest first (Date ↓); same date: last added first; a header click holds until the next open', async () => {
  const { ctx, page } = await open();
  await openFolder(page);
  await gridSettled(page);
  const maxIso = SAMPLE.split(/\r?\n/).slice(1).map((l) => l.split(',')[1]).filter(Boolean).sort().at(-1);
  assert.equal(maxIso, '2026-12-11');
  assert.deepEqual(await firstRow(page), { date: '11 Dec 2026', description: 'Laptop repair' }, 'the first row has the latest date');
  assert.equal(await dateSort(page), 'descending', 'the sort indicator shows Date ↓');
  assert.equal(await page.locator('#grid .ag-header-cell[col-id="date"] .ag-sort-descending-icon:not(.ag-hidden)').count(), 1);
  // Two entries on a newer date, added one after the other: the last added is on top.
  for (const desc of ['First today', 'Second today']) await addEntry(page, { desc });
  assert.equal((await firstRow(page)).description, 'Second today');
  await page.click('#accountTabs [data-account="Savings"]');
  assert.equal(await dateSort(page), 'descending', 'a tab switch keeps newest first');
  // The user sorts by Description: that holds across tab switches and saves...
  await page.click('#accountTabs [data-account=""]');
  await page.click('#grid .ag-header-cell[col-id="description"] .ag-header-cell-label');
  assert.equal(await page.getAttribute('#grid .ag-header-cell[col-id="description"]', 'aria-sort'), 'ascending');
  await page.click('#accountTabs [data-account="Personal"]');
  await addEntry(page, { desc: 'Third today' });
  assert.equal(await page.getAttribute('#grid .ag-header-cell[col-id="description"]', 'aria-sort'), 'ascending');
  assert.notEqual(await dateSort(page), 'descending');
  // ...until the next file open, which goes back to newest first.
  await page.reload();
  await page.click('#startFolderBtn');
  await page.waitForSelector('#ledger:not([hidden])');
  await gridSettled(page);
  assert.equal(await dateSort(page), 'descending');
  assert.equal((await firstRow(page)).description, 'Third today');
  await ctx.close();
});

test('grid headers: exactly Account | Date | Description | Person | In | Out | Note | actions, none cut off', async () => {
  const { ctx, page } = await open();
  await openFolder(page);
  await gridSettled(page);
  const all = await headers(page);
  assert.deepEqual(all.map((c) => c.text), ['Account', 'Date', 'Description', 'Person', 'In', 'Out', 'Note', '']);
  assert.deepEqual(all.map((c) => c.id), ['account', 'date', 'description', 'person', 'in', 'out', 'note', 'actions']);
  assert.deepEqual(all.filter((c) => c.cut).map((c) => c.text), [], 'no header label is cut off by its icons');
  assert.equal(await page.locator('#grid .ag-header-cell[col-id="kind"], #grid .ag-header-cell[col-id="transfer_id"]').count(), 0);
  // Each label comes before its own filter icon, so no icon sits alone between two labels.
  assert.ok(await page.$$eval('#grid .ag-header-row-column .ag-header-cell[col-id="in"], #grid .ag-header-row-column .ag-header-cell[col-id="out"]',
    (els) => els.every((e) => {
      const label = e.querySelector('.ag-header-cell-text').getBoundingClientRect();
      const icon = e.querySelector('.ag-header-cell-filter-button, .ag-header-icon');
      return !icon || icon.getBoundingClientRect().left >= label.right;
    })), 'In and Out labels come before their filter icons');
  await page.click('#accountTabs [data-account="Personal"]');
  await page.waitForFunction(() => !document.querySelector('#grid .ag-header-cell[col-id="account"]'));
  assert.deepEqual((await headers(page)).map((c) => c.text), ['Date', 'Description', 'Person', 'In', 'Out', 'Note', '']);
  await ctx.close();
});

/** The People grid's rows, top to bottom, as the cells read. */
const peopleRows = async (page) => { await page.waitForFunction(() => {
  const n = Number(/^(\d+) (person|people)$/.exec(document.getElementById('rowCount').textContent)?.[1] ?? -1);
  const rows = [...document.querySelectorAll('#peopleGrid .ag-row')];
  return rows.length === n && rows.every((r) => r.querySelector('[col-id="balance"]') && r.querySelector('[col-id="last"]'));
}); return page.$$eval('#peopleGrid .ag-row', (els) => {
  const seen = new Map();
  for (const r of els) {
    const cell = (c) => r.querySelector(`[col-id="${c}"]`)?.textContent ?? '';
    seen.set(r.getAttribute('row-id'), { i: Number(r.getAttribute('row-index')), person: cell('person'), entries: cell('entries'),
      in: cell('totalIn'), out: cell('totalOut'), balance: cell('balance'), balanceClass: r.querySelector('[col-id="balance"]')?.className ?? '', last: cell('last') });
  }
  return [...seen.values()].sort((a, b) => a.i - b.i).map(({ i, ...rest }) => rest);
}); };
const view = (page) => page.$eval('#viewSwitch .nav-link.active', (e) => e.dataset.view);

test('People: Entries | People switch in the same card; the view stays across tabs and resets on file open', async () => {
  const { ctx, page } = await open();
  await openFolder(page);
  assert.deepEqual(await page.$$eval('#viewSwitch .nav-link', (els) => els.map((e) => e.textContent.trim())), ['Entries', 'People']);
  assert.match(await page.getAttribute('#viewSwitch', 'class'), /\bnav nav-segmented\b/);
  assert.equal(await view(page), 'entries');
  assert.equal(await page.isHidden('#peopleGrid'), true);
  await page.click('#viewPeople');
  assert.equal(await view(page), 'people');
  assert.equal(await page.isVisible('#peopleGrid'), true);
  assert.equal(await page.isHidden('#grid'), true);
  assert.equal(await page.isHidden('#fPersonCol'), true, 'Person filter is hidden in People');
  assert.equal(await page.isVisible('#fSearch'), true, 'Search stays: it filters which entries are counted');
  assert.equal((await page.textContent('#peopleNote')).trim(), 'Balance = money in from them − money out to them. Transfers and opening balances are left out.');
  assert.match(await page.getAttribute('#peopleNote', 'class'), /text-secondary small/);
  assert.equal(await page.getAttribute('#peopleGrid .ag-header-cell[col-id="balance"]', 'aria-sort'), 'descending');
  await page.click('#accountTabs [data-account="Business"]');
  assert.equal(await view(page), 'people', 'a tab switch keeps the view');
  await page.waitForFunction(() => ![...document.querySelectorAll('#peopleGrid .ag-row')].some((r) => /Kabir Singh/.test(r.textContent)));
  const biz = (await peopleRows(page)).map((r) => r.person);
  assert.ok(biz.includes('Fixit') && !biz.includes('Kabir Singh'), 'only Business people in the Business tab');
  await page.click('#viewEntries');
  assert.equal(await view(page), 'entries');
  await page.click('#viewPeople');
  await page.reload();
  await page.click('#startFolderBtn');
  await page.waitForSelector('#ledger:not([hidden])');
  assert.equal(await view(page), 'entries', 'a file open starts in Entries');
  assert.equal(await page.isVisible('#grid'), true);
  await ctx.close();
});

test('People: numbers for sample.csv, largest balance first, transfers and openings left out', async () => {
  const { ctx, page } = await open();
  await openFolder(page);
  await page.click('#viewPeople');
  await page.waitForSelector('#peopleGrid .ag-row');
  const list = await peopleRows(page);
  const kabir = list.find((r) => r.person === 'Kabir Singh');
  assert.deepEqual({ ...kabir, balanceClass: undefined }, { person: 'Kabir Singh', entries: '2', in: '₹1,500.00', out: '₹2,000.00', balance: '-₹500.00', balanceClass: undefined, last: '9 Dec 2026' });
  assert.match(kabir.balanceClass, /\btext-danger\b/);
  assert.match(list.find((r) => r.person === 'Acme Labs').balanceClass, /\btext-success\b/);
  assert.ok(!list.some((r) => /^[→←]|^$|\(no name\)/.test(r.person)), 'no transfer sides, no opening rows');
  const sizes = list.map((r) => Math.abs(Number(r.balance.replace(/[^\d.-]/g, ''))));
  assert.deepEqual(sizes, [...sizes].sort((a, b) => b - a), 'largest balance first');
  assert.equal(await page.textContent('#rowCount'), `${list.length} people`);
  // The From/To range applies: before 1 Dec, Kabir has only the 2,000 out.
  await page.fill('#fTo', '2026-11-30');
  await page.waitForFunction(() => [...document.querySelectorAll('#peopleGrid .ag-row')].some((r) => /Kabir Singh/.test(r.textContent) && /-₹2,000\.00/.test(r.textContent)));
  await page.click('#fClear');
  await ctx.close();
});

test('People: a row click opens Entries for that person; "See all people" goes back', async () => {
  const { ctx, page } = await open();
  await openFolder(page);
  assert.equal(await page.isHidden('#seeAllPeopleCol'), true);
  await page.click('#viewPeople');
  await page.click('#peopleGrid .ag-row:has-text("Kabir Singh") [col-id="person"]');
  assert.equal(await view(page), 'entries');
  assert.equal(await page.inputValue('#fPerson'), 'Kabir Singh');
  assert.equal(await page.textContent('#rowCount'), 'Showing 2 of 28 entries');
  assert.equal(await page.isVisible('#seeAllPeople'), true);
  assert.equal((await page.textContent('#seeAllPeople')).trim(), 'See all people');
  await page.waitForFunction(() => document.querySelectorAll('#grid .ag-row').length === 2, null, { timeout: 5000 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.mouse.move(0, 0);
  await gridSettled(page);
  await page.waitForTimeout(500); // AG Grid's row animation
  await shot(page, 'v2.1.0-entries-filtered.png');
  await page.click('#seeAllPeople');
  assert.equal(await view(page), 'people');
  assert.equal(await page.inputValue('#fPerson'), '', 'People shows everyone');
  // The "View entries" icon does the same.
  await page.click('#peopleGrid .ag-row:has-text("Meera Iyer") button[title="View entries"]');
  assert.equal(await view(page), 'entries');
  assert.equal(await page.inputValue('#fPerson'), 'Meera Iyer');
  // Choosing Everyone by hand hides the link.
  await page.selectOption('#fPerson', '');
  assert.equal(await page.isHidden('#seeAllPeopleCol'), true);
  await ctx.close();
});

test('People updates after adding an entry', async () => {
  const { ctx, page } = await open();
  await openFolder(page);
  await page.click('#viewPeople');
  await addEntry(page, { desc: 'Kabir again', amount: '700', person: 'Kabir Singh', type: 'in' });
  await addEntry(page, { desc: 'New friend', amount: '250', person: 'Zoya Khan', type: 'out' });
  assert.equal(await view(page), 'people', 'still People after saving');
  const list = await peopleRows(page);
  const kabir = list.find((r) => r.person === 'Kabir Singh');
  assert.deepEqual([kabir.entries, kabir.in, kabir.out, kabir.balance], ['3', '₹2,200.00', '₹2,000.00', '₹200.00']);
  assert.match(kabir.balanceClass, /\btext-success\b/, 'the balance turned positive');
  const zoya = list.find((r) => r.person === 'Zoya Khan');
  assert.deepEqual([zoya?.entries, zoya?.in, zoya?.out, zoya?.balance], ['1', '₹0.00', '₹250.00', '-₹250.00'], 'a new person appears');
  await ctx.close();
});

test('People screenshot', async () => {
  const { ctx, page } = await open();
  await openFolder(page);
  await page.click('#viewPeople');
  await page.mouse.move(0, 0);
  await page.waitForSelector('#peopleGrid .ag-row');
  await page.waitForTimeout(300);
  await shot(page, 'v2.1.0-people.png');
  await ctx.close();
});

test('Accounts: add Shop 1 with money owed; the list shows openings and balances', async () => {
  const { ctx, page } = await open();
  await openFolder(page);
  await page.mouse.move(0, 0);
  await gridSettled(page);
  await shot(page, 'v2.0.0-main.png');
  assert.match(await page.getAttribute('#accountsBtn', 'class'), /btn-outline/);
  await page.click('#accountsBtn');
  await page.waitForSelector('#accountsModal.show');
  assert.deepEqual(await page.$$eval('#accountsList tr', (els) => els.map((e) => e.dataset.account)), ['Personal', 'Savings', 'Business']);
  assert.match(await page.textContent('#accountsList tr[data-account="Business"]'), /Owe ₹5,000\.00 \(30 Sept? 2026\).*₹9,701\.00.*Edit opening balance/);
  await page.waitForTimeout(300);
  await shot(page, 'v1.4.0-accounts.png');
  await page.click('#addAccountBtn');
  await page.waitForSelector('#accountModal.show');
  assert.equal(await page.textContent('#accountTitle'), 'Add account');
  assert.equal(await page.inputValue('#aDate'), await today(page));
  await page.click('#accountSave'); // no name
  assert.match(await page.textContent('#accountForm .invalid-feedback[data-for="name"]'), /Enter a name/);
  await page.fill('#aName', ' business ');
  await page.click('#accountSave');
  assert.match(await page.textContent('#accountForm .invalid-feedback[data-for="name"]'), /already an account called "Business"/);
  await page.fill('#aName', '  Shop 1 ');
  await page.click('#aAmount');
  await page.keyboard.type('1x5.0.05');
  assert.equal(await page.inputValue('#aAmount'), '15.00', 'the opening amount takes digits and one dot only');
  await page.fill('#aAmount', '1500');
  await page.click('#accountForm label[for="sideOwe"]');
  await page.fill('#aDate', '2026-11-01');
  await page.waitForTimeout(250);
  await shot(page, 'v1.4.0-add-account.png');
  await page.click('#accountSave');
  await idle(page);
  await saved(page);
  assert.ok((await read(page)).includes('\r\nShop 1,2026-11-01,Opening balance,,,1500,,,opening\r\n'));
  assert.equal(await page.textContent('#accountTabs .nav-link.active'), 'Shop 11');
  assert.equal(await page.textContent('#balance'), '-₹1,500.00');
  assert.equal(await page.textContent('#totalOut'), '₹0.00', 'Total out leaves the opening out');
  assert.equal(await page.textContent('#openingNote'), 'includes opening -₹1,500.00');
  await ctx.close();
});

test('the Add entry and Transfer selects list existing accounts only, with no "New account" option', async () => {
  const { ctx, page } = await open();
  await openFolder(page);
  await page.click('#addBtn');
  await page.waitForSelector('#entryModal.show');
  const opts = (sel) => page.$$eval(`${sel} option`, (els) => els.map((e) => e.textContent));
  assert.deepEqual(await opts('#eAccount'), ['Personal', 'Savings', 'Business']);
  await page.click('#entryForm label[for="typeTransfer"]');
  assert.deepEqual(await opts('#eFrom'), ['Personal', 'Savings', 'Business']);
  assert.deepEqual(await opts('#eTo'), ['Personal', 'Savings', 'Business']);
  assert.doesNotMatch(await page.textContent('#entryModal'), /New account/);
  assert.equal(await page.locator('#eNewAccount').count(), 0);
  await ctx.close();
});

test('a legacy file: Set opening balance adds the kind column and an Opening row; Balance includes it, Total in does not; undo', async () => {
  const legacy = 'account,date,description,person,in,out,note,transfer_id\r\nPersonal,2026-01-05,Salary,Acme,500,,,\r\nPersonal,2026-01-06,Tea,Ravi,,200,,\r\n';
  const { ctx, page } = await open({ 'money.csv': legacy });
  await openFolder(page);
  await idle(page);
  assert.equal(await page.isHidden('#accountModal'), true, 'not a first run');
  assert.equal(await page.textContent('#balance'), '₹300.00');
  assert.equal(await page.isHidden('#openingNote'), true);
  await page.click('#accountsBtn');
  await page.waitForSelector('#accountsModal.show');
  assert.match(await page.textContent('#accountsList tr[data-account="Personal"]'), /Not set.*Set opening balance/);
  await page.click('#accountsList tr[data-account="Personal"] button');
  await page.waitForSelector('#accountModal.show');
  assert.equal(await page.textContent('#accountTitle'), 'Set opening balance: Personal');
  assert.equal(await page.isHidden('#aNameRow'), true);
  await page.fill('#aAmount', '2000');
  await page.fill('#aDate', '2026-01-01');
  await page.click('#accountSave');
  const body = await confirm(page, /Save the opening balance of Personal\?[\s\S]*Money I have 2000/);
  assert.ok(body);
  await saved(page);
  const text = await read(page);
  assert.ok(text.startsWith('﻿account,date,description,person,in,out,note,transfer_id,kind\r\n'));
  assert.ok(text.includes('\r\nPersonal,2026-01-01,Opening balance,,2000,,,,opening\r\n'));
  assert.equal(await page.textContent('#totalIn'), '₹500.00');
  assert.equal(await page.textContent('#balance'), '₹2,300.00');
  assert.equal(await page.textContent('#openingNote'), 'includes opening ₹2,000.00');
  // the grid: an Opening badge, no delete; its pencil opens the opening form
  const openingRowSel = '#grid .ag-row:has(.badge:text-is("Opening"))';
  await page.waitForSelector(openingRowSel);
  assert.equal(await page.locator(`${openingRowSel} [aria-label="Delete entry"]`).count(), 0);
  await page.click(`${openingRowSel} [aria-label="Edit opening balance"]`);
  await page.waitForSelector('#accountModal.show');
  assert.equal(await page.textContent('#accountTitle'), 'Edit opening balance: Personal');
  assert.equal(await page.inputValue('#aAmount'), '2000');
  await page.fill('#aAmount', '3000');
  await page.click('#accountSave');
  await confirm(page, /Money I have 2000[\s\S]*Money I have 3000/);
  await saved(page);
  assert.ok((await read(page)).includes(',Opening balance,,3000,,,,opening\r\n'));
  // undo the opening change
  await undoIt(page, 'button', /Undo the opening balance change for "Personal"\?/);
  assert.ok((await read(page)).includes(',Opening balance,,2000,,,,opening\r\n'));
  assert.equal(await page.textContent('#balance'), '₹2,300.00');
  // and the setting of it
  await undoIt(page, 'keyboard', /Undo the opening balance change for "Personal"\?/);
  assert.ok(!(await read(page)).includes('opening\r\n'));
  assert.equal(await page.textContent('#balance'), '₹300.00');
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

test('undo of adding an account removes it; 10 accounts is the most', async () => {
  const ten = ['account,date,description,person,in,out,note,transfer_id,kind',
    ...Array.from({ length: 10 }, (_, i) => `Acc ${i + 1},2026-01-01,Opening balance,,,,,,opening`)].join('\r\n') + '\r\n';
  const { ctx, page } = await open({ 'money.csv': ten });
  await openFolder(page);
  await page.click('#accountsBtn');
  await page.waitForSelector('#accountsModal.show');
  await page.click('#addAccountBtn');
  await page.waitForSelector('#accountModal.show');
  assert.equal(await page.isVisible('#accountLimitAlert'), true);
  assert.match(await page.textContent('#accountLimitAlert'), /already have 10 accounts/);
  assert.equal(await page.isDisabled('#accountSave'), true);
  await page.click('#accountForm .btn-close');
  await idle(page);
  await ctx.close();

  const two = await open();
  await openFolder(two.page);
  await two.page.click('#accountsBtn');
  await two.page.waitForSelector('#accountsModal.show');
  await two.page.click('#addAccountBtn');
  await two.page.waitForSelector('#accountModal.show');
  await two.page.fill('#aName', 'Shop 2');
  await two.page.click('#accountSave');
  await idle(two.page);
  await saved(two.page);
  assert.ok((await read(two.page)).includes('\r\nShop 2,'));
  await undoIt(two.page, 'button', /Undo adding the account "Shop 2"\?/);
  assert.ok(!(await read(two.page)).includes('Shop 2'));
  assert.equal(await two.page.locator('#accountTabs [data-account="Shop 2"]').count(), 0);
  await two.ctx.close();
});
