// Undo for this session's changes (pure, unit tested). Kept in memory only, and cleared when another file is opened.
// Each step holds the records as they were before the change, plus the rows it removed and added for the summary.
// Record arrays are never changed in place (see replaceEntry), so holding the old array is enough to go back.

export const UNDO_LIMIT = 20;

export function createUndo(limit = UNDO_LIMIT) {
  let stack = [];
  return {
    /** step: { action: 'add' | 'edit' | 'delete', records, before: rows removed, after: rows added } */
    push(step) { stack = [...stack, step].slice(-limit); },
    pop() { const step = stack.at(-1); stack = stack.slice(0, -1); return step; },
    peek: () => stack.at(-1),
    clear() { stack = []; },
    get size() { return stack.length; },
  };
}

/** The undo step for replacing `before` rows with `after` rows in `records`. */
export function undoStep(records, before, after) {
  const action = !before.length ? 'add' : !after.length ? 'delete' : 'edit';
  return { action, records, before, after, transfer: before.length === 2 || after.length === 2 };
}
