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
  assert.match(await page.textContent('#rowCount'), /of 25 entries/);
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
  assert.match(await page.textContent('#rowCount'), /of 25 entries/);
  await ctx.close();
});

test('no money.csv: Create new writes the header with BOM and CRLF, then opens it', async () => {
  const { ctx, page } = await open({ 'notes.txt': 'x' });
  await page.click('#startFolderBtn');
  await page.waitForSelector('#missingModal.show');
  await page.click('#missingCreate');
  await page.waitForSelector('#ledger:not([hidden])');
  await idle(page);
  assert.equal(await read(page), '﻿account,date,description,person,in,out,note,transfer_id\r\n');
  assert.match(await page.textContent('#rowCount'), /Showing 0 of 0/);
  await addEntry(page, { desc: 'First entry' });
  assert.ok((await read(page)).includes('First entry'));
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
  await page.fill('#fSearch', 'Rent');
  await page.waitForTimeout(200);
  await page.dblclick('#grid .ag-row >> nth=0');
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
