// The amount field accepts only digits and one '.', with at most 2 decimals, while you type, paste or drop.
// The rules are pure functions (unit tested); guardAmount() wires them to an <input type="text" inputmode="decimal">.
// validateEntry() in ledger.js still checks the amount on save.

/** True for a value that is an amount, or on its way to one while typing: '', '12', '12.', '12.5', '12.50'. */
export const isPartialAmount = (s) => /^\d*(\.\d{0,2})?$/.test(s);

/** The field's value after replacing the selection [start, end) with `text`. */
export const withInsert = (value, start, end, text) => value.slice(0, start) + text + value.slice(end);

/** Can `text` be typed into `value` over the selection [start, end)? */
export const canType = (value, start, end, text) => isPartialAmount(withInsert(value, start, end, text));

// Thousands separators, Indian (1,00,000) or international (100,000): accepted on paste and dropped.
const GROUPED = /^\d{1,3}(?:(?:,\d{3})+|(?:,\d{2})*,\d{3})(?:\.\d+)?$/;

/**
 * Pasted or dropped text as an amount, or null when it isn't one. Surrounding spaces and correctly placed
 * thousands commas are removed; anything else ('abc', '-5', '1e3', '12.345', '12,5') rejects the whole paste,
 * so the value is never silently changed into a different number.
 */
export function sanitizeAmount(text) {
  let t = String(text ?? '').trim();
  if (t.includes(',')) {
    if (!GROUPED.test(t)) return null;
    t = t.replace(/,/g, '');
  }
  return /^\d+(\.\d{1,2})?$/.test(t) ? t : null;
}

/** Block invalid input on `input`. `reject(message)` is called when a paste or drop is refused. */
export function guardAmount(input, reject) {
  const sel = () => [input.selectionStart ?? input.value.length, input.selectionEnd ?? input.value.length];
  const put = (text, start, end) => {
    input.setRangeText(text, start, end, 'end');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const refuse = () => reject('Paste a number with at most 2 decimals, for example 1250 or 1,250.50.');

  input.addEventListener('beforeinput', (e) => {
    if (!e.inputType.startsWith('insert') || e.inputType === 'insertFromPaste' || e.inputType === 'insertFromDrop') return;
    const [start, end] = sel();
    if (!canType(input.value, start, end, e.data ?? '')) e.preventDefault();
  });
  input.addEventListener('paste', (e) => {
    e.preventDefault();
    const clean = sanitizeAmount(e.clipboardData?.getData('text/plain'));
    const [start, end] = sel();
    if (clean === null || !canType(input.value, start, end, clean)) { refuse(); return; }
    put(clean, start, end);
  });
  // A drop replaces the whole value: the drop point inside a short number is rarely what was meant.
  input.addEventListener('drop', (e) => {
    e.preventDefault();
    const clean = sanitizeAmount(e.dataTransfer?.getData('text/plain'));
    if (clean === null) { refuse(); return; }
    input.focus();
    put(clean, 0, input.value.length);
  });
}
