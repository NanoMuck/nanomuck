// The key of a table row stays with its entry when the entry is changed and when another row goes away, so a wrong text in one
// row cannot move to the next one. The entries of a form have no name of their own that would stay the same.
const keys = new WeakMap<object, number>();
let count = 0;

export const rowKey = (row: object): number => { if (!keys.has(row)) keys.set(row, count++); return keys.get(row)!; };

/** `row` with the changes, as the same row of its table. */
export function changedRow<T extends object>(row: T, patch: Partial<T>): T {
  const next = { ...row, ...patch };
  keys.set(next, rowKey(row));
  return next;
}
