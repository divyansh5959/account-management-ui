// File access: File System Access API when present, upload/download otherwise.
// Handles are remembered in IndexedDB (this browser only) so the page can reconnect in one click.
// Nothing here makes a network request.
import { decodeBytes } from './csv.js';

export const hasFS = typeof window !== 'undefined' && 'showOpenFilePicker' in window && 'showDirectoryPicker' in window;

const CSV_TYPES = [{ description: 'CSV ledger', accept: { 'text/csv': ['.csv'] } }];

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
export async function pickFile() {
  const [handle] = await window.showOpenFilePicker({ types: CSV_TYPES, multiple: false });
  return handle;
}

export async function pickFolder() {
  return window.showDirectoryPicker({ mode: 'readwrite' });
}

export async function listCSVs(dir) {
  const out = [];
  for await (const entry of dir.values()) {
    if (entry.kind === 'file' && /\.csv$/i.test(entry.name)) out.push(entry);
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Create a new CSV in a folder. Refuses to overwrite an existing file. */
export async function createInFolder(dir, name, text) {
  const exists = await dir.getFileHandle(name).then(() => true, () => false);
  if (exists) throw new Error(`${name} already exists in this folder. Pick another name.`);
  const handle = await dir.getFileHandle(name, { create: true });
  await writeHandle(handle, text);
  return handle;
}

/** Save as a new file through the browser's save dialog (Chromium). */
export async function saveAsNew(suggestedName, text) {
  const handle = await window.showSaveFilePicker({ suggestedName, types: CSV_TYPES });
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

// --- Fallback ------------------------------------------------------------
export function readUpload(file) {
  return file.arrayBuffer().then((buf) => ({ text: decodeBytes(buf), lastModified: file.lastModified, name: file.name }));
}

export function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
