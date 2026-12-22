/** What stands in the fields of one calculator, by the key of the input. */
export type Numbers = Record<string, string>;

/** The chosen calculator, what stands in the fields of each one, and own numbers over which an example or the films of the process were put. */
export interface CalcMemory { area: string; selected: string | null; values: Partial<Record<string, Numbers>>; own: Partial<Record<string, Numbers>>;
  /** The table as it came from the process, for as long as it is the one that is filled in. */
  films?: Partial<Record<string, Numbers>> }

const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const numbersOf = (value: unknown) => Object.fromEntries(Object.entries(record(value)).filter((entry): entry is [string, Numbers] => {
  const numbers = record(entry[1]);
  return numbers === entry[1] && Object.values(numbers).every(text => typeof text === "string");
}));

/**
 * The memory of a project's calculators. It is kept in the browser's storage, so that closing the window or a restart takes
 * nothing away. What cannot be read counts as empty; without a storage it lasts as long as its owner.
 */
export function calcMemory(descriptorPath: string): { current: CalcMemory } {
  const key = `nanomuck.calculators.${descriptorPath}`;
  let stored: Record<string, unknown> = {};
  try { stored = record(JSON.parse(localStorage.getItem(key) ?? "null")); } catch { /* no storage, or a damaged entry */ }
  let now: CalcMemory = {
    area: typeof stored.area === "string" ? stored.area : "film", selected: typeof stored.selected === "string" ? stored.selected : null,
    values: numbersOf(stored.values), own: numbersOf(stored.own), films: numbersOf(stored.films),
  };
  return {
    get current() { return now; },
    set current(next) {
      if (next === now) return;
      now = next;
      try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* the storage is full or switched off */ }
    },
  };
}
