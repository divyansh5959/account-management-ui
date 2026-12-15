// Backup file names and rotation (pure, unit tested). The files themselves are written by storage.js,
// into a backups/ folder next to the CSV, in the folder you opened. Nothing is kept in browser storage.

export const BACKUP_DIR = 'backups';
export const KEEP_BACKUPS = 20;

const pad = (n, w = 2) => String(n).padStart(w, '0');
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const baseName = (csvName) => csvName.replace(/\.csv$/i, '');

/** `<csvname-without-ext>-YYYY-MM-DD-HHmmss.csv`, in local time. */
export function backupName(csvName, date) {
  const d = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `${baseName(csvName)}-${d}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}.csv`;
}

const pattern = (csvName) => new RegExp(`^${escapeRe(baseName(csvName))}-(\\d{4})-(\\d{2})-(\\d{2})-(\\d{2})(\\d{2})(\\d{2})\\.csv$`);

/** The local time a backup of `csvName` was made, or null when `fileName` is not exactly one of its backups. */
export function backupTime(csvName, fileName) {
  const m = pattern(csvName).exec(fileName);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
  return new Date(y, mo - 1, d, h, mi, s);
}

/** Backups of `csvName` among `names`, newest first. Other files are ignored. */
export function backupsOf(csvName, names) {
  return names.filter((n) => backupTime(csvName, n)).sort().reverse(); // the timestamp format sorts as text
}

/** The backups to delete so that only the newest `keep` remain. Only exact matches of the name pattern are ever listed. */
export const backupsToDelete = (csvName, names, keep = KEEP_BACKUPS) => backupsOf(csvName, names).slice(keep);

/**
 * A free backup name for `date`. Two saves in the same second would share a name, so the time moves on a second
 * until the name is free: an earlier backup is never overwritten, and names still sort in save order.
 */
export function freeBackupName(csvName, date, taken) {
  const t = new Set(taken);
  let d = new Date(date);
  while (t.has(backupName(csvName, d))) d = new Date(d.getTime() + 1000);
  return backupName(csvName, d);
}
