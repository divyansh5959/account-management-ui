// File access through the File System Access API (Chrome and Edge on a computer). There is no other path.
// Handles are remembered in IndexedDB (this browser only) so the page can reconnect in one click.
// Nothing here makes a network request.
import { decodeBytes } from './csv.js';
import { BACKUP_DIR, backupsOf, backupsToDelete, backupTime, freeBackupName } from './backups.js';

export const hasFS = typeof window !== 'undefined' && 'showDirectoryPicker' in window;

/** The one file the app works on, in the folder you pick. */
export const MONEY_CSV = 'money.csv';

// --- IndexedDB key/value -------------------------------------------------
const DB = 'account-management-ui';
const STORE = 'handles';

function db() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idb(mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => { d.close(); resolve(req?.result); };
    tx.onerror = () => { d.close(); reject(tx.error); };
  });
}

export const remember = (value) => idb('readwrite', (s) => s.put(value, 'last')).catch(() => {});
export const recall = () => idb('readonly', (s) => s.get('last')).catch(() => undefined);
export const forget = () => idb('readwrite', (s) => s.delete('last')).catch(() => {});

// --- Permissions ---------------------------------------------------------
export async function ensurePermission(handle, ask = true) {
  const opts = { mode: 'readwrite' };
  if ((await handle.queryPermission?.(opts)) === 'granted') return true;
  if (!ask) return false;
  return (await handle.requestPermission?.(opts)) === 'granted';
}

// --- Pickers -------------------------------------------------------------
export async function pickFolder() {
  return window.showDirectoryPicker({ mode: 'readwrite' });
}

/** money.csv in `dir` (any letter case), or null. */
export async function findMoneyCSV(dir) {
  for await (const entry of dir.values()) {
    if (entry.kind === 'file' && entry.name.toLowerCase() === MONEY_CSV) return entry;
  }
  return null;
}

/** Create a new CSV in a folder. Refuses to overwrite an existing file. */
export async function createInFolder(dir, name, text) {
  const exists = await dir.getFileHandle(name).then(() => true, () => false);
  if (exists) throw new Error(`${name} already exists in this folder. Pick another name.`);
  const handle = await dir.getFileHandle(name, { create: true });
  await writeHandle(handle, text);
  return handle;
}

export async function readHandle(handle) {
  const file = await handle.getFile();
  return { text: decodeBytes(await file.arrayBuffer()), lastModified: file.lastModified, name: file.name };
}

/** Writes go to a temporary swap file and replace the original only on close, so a failed write leaves the file intact. */
export async function writeHandle(handle, text) {
  const w = await handle.createWritable();
  try { await w.write(text); await w.close(); }
  catch (e) { await w.abort?.().catch(() => {}); throw e; }
  return (await handle.getFile()).lastModified;
}

// --- Backups (folder mode) -------------------------------------------------
// Real files in <folder>/backups/, never browser storage.

const backupsDir = (dir, create) => dir.getDirectoryHandle(BACKUP_DIR, { create });

/**
 * Copy the CSV as it is on disk right now, byte for byte, to backups/<name>-YYYY-MM-DD-HHmmss.csv, then delete all but
 * the newest KEEP_BACKUPS of that CSV's backups. Throws if the copy can't be written; a failed clean-up is only logged.
 */
export async function backupNow(dir, handle, csvName = handle.name, now = new Date()) {
  const bytes = await (await handle.getFile()).arrayBuffer();
  const bdir = await backupsDir(dir, true);
  const names = [];
  for await (const entry of bdir.values()) if (entry.kind === 'file') names.push(entry.name);
  const name = freeBackupName(csvName, now, names);
  await writeHandle(await bdir.getFileHandle(name, { create: true }), bytes);
  for (const old of backupsToDelete(csvName, [...names, name])) {
    await bdir.removeEntry(old).catch((e) => console.warn(`Could not delete old backup ${old}:`, e));
  }
  return name;
}

/** This CSV's backups, newest first: [{ name, time, size, handle }]. Empty when there is no backups/ folder yet. */
export async function listBackups(dir, csvName) {
  const bdir = await backupsDir(dir, false).catch((e) => { if (e?.name === 'NotFoundError') return null; throw e; });
  if (!bdir) return [];
  const handles = new Map();
  for await (const entry of bdir.values()) if (entry.kind === 'file') handles.set(entry.name, entry);
  return Promise.all(backupsOf(csvName, [...handles.keys()]).map(async (name) => {
    const handle = handles.get(name);
    return { name, time: backupTime(csvName, name), size: (await handle.getFile()).size, handle };
  }));
}
