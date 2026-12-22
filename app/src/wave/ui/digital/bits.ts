/**
 * Bus expansion (SIG-09, docs/WAVEFORM_V2.md 3.1): `count [7:0]` expands into the single-bit rows `count[7]` to `count[0]`,
 * drawn from the bus data. The saved view holds only `expanded: true` on the bus row; the bit rows are derived. The document
 * puts a runtime `bits` count on an expanded row (the number of bit rows, at most 64), `flatRows` (state/selectors.ts) emits the
 * virtual bit rows right after it, and `buildRowViews` gives each one the single-bit `Store` made here. A bit store keeps only
 * the changes at which that bit changes, so a quiet bit costs little; it is built when a row asks for it and cached per bus.
 * Buses wider than 64 bits expand their 64 low bits, and the status says so.
 */
import type { StateCode, Store, ViewRow, ViewSignalRow } from "../../model/types";
import { bitState } from "../../query/radix";
import { S, fill } from "../strings";

/** SIG-09: a wider bus expands its 64 low bits. */
export const MAX_BITS = 64;
/** The bit rows of one bus may hold at most this many changes together (bits times changes of the bus): about 80 MB. */
export const MAX_EXPANDED_CHANGES = 16_000_000;

export const bitsShown = (width: number): number => Math.min(Math.max(0, Math.floor(width)), MAX_BITS);

/** The declared index of the bit at position `pos` (0 is the least significant): `[7:0]` gives pos, `[0:7]` counts down, `[11:4]` adds the offset. */
export function bitIndexOf(pos: number, range?: readonly [msb: number, lsb: number]): number {
  if (!range) return pos;
  return range[0] >= range[1] ? range[1] + pos : range[1] - pos;
}

/** `count[7]`: the leaf and the declared index of the bit (never the bus's own range text). */
export const bitLabel = (leaf: string, index: number): string => `${leaf}[${index}]`;

/** Can this row be expanded: a bus of two or more bits whose changes are loaded as a vector. */
export function canExpand(store: Store | null, width: number): boolean {
  return store !== null && store.kind === "vec" && width > 1;
}

/** Bits times changes of the bus: what its bit rows would hold together. */
export const expansionCost = (store: Store, width: number): number => store.n * bitsShown(width);

/** The status text of a bus wider than 64 bits (`Showing bits 63..0 of 512`), or "" for any other bus. */
export function showingText(width: number, range?: readonly [msb: number, lsb: number]): string {
  if (width <= MAX_BITS) return "";
  return fill(S.digital.bitsShowing, { hi: bitIndexOf(MAX_BITS - 1, range), lo: bitIndexOf(0, range), width });
}

const bitCache = new WeakMap<Store, Map<number, Store>>();

function buildBitStore(bus: Store, width: number, pos: number): Store {
  const n = bus.n;
  const keep = new Uint32Array(n);
  const state = new Uint8Array(n);
  let kept = 0;
  let last = -1;
  for (let i = 0; i < n; i++) {
    const s: StateCode = bus.kind === "vec" ? bitState(bus, width, i, pos) : 2;
    if (kept === 0 || s !== last) { keep[kept] = i; state[kept] = s; last = s; kept++; }
  }
  const ts = new Uint32Array(kept);
  for (let k = 0; k < kept; k++) ts[k] = bus.ts[keep[k]!]!;
  return { kind: "bit", n: kept, ts, state: state.slice(0, kept) };
}

/** The single-bit store of bit `pos` of a vector store: built once, cached for the life of the bus store. */
export function bitStoreOf(bus: Store, width: number, pos: number): Store {
  if (bus.kind === "bit") return bus;
  let perBus = bitCache.get(bus);
  if (!perBus) { perBus = new Map(); bitCache.set(bus, perBus); }
  const known = perBus.get(pos);
  if (known) return known;
  const built = buildBitStore(bus, width, pos);
  perBus.set(pos, built);
  return built;
}

/** The key of the virtual row of bit `pos` of the bus row `busKey`. */
export const bitKeyOf = (busKey: string, pos: number): string => `${busKey}#${pos}`;

/** The virtual bit row `flatRows` emits: a signal row that says which bus and which bit it shows. */
export function bitRowOf(bus: ViewSignalRow, busKey: string, pos: number): ViewSignalRow {
  const row: ViewSignalRow = { type: "signal", path: bus.path, key: bitKeyOf(busKey, pos), bitOf: busKey, bit: pos };
  if (bus.color !== undefined) row.color = bus.color;
  return row;
}

function mapSignalRows(rows: readonly ViewRow[], change: (row: ViewSignalRow) => ViewSignalRow): ViewRow[] | null {
  let touched = false;
  const next = rows.map((row) => {
    if (row.type === "group") {
      const inner = mapSignalRows(row.rows, change);
      if (!inner) return row;
      touched = true;
      return { ...row, rows: inner };
    }
    if (row.type !== "signal") return row;
    const changed = change(row);
    if (changed !== row) touched = true;
    return changed;
  });
  return touched ? next : null;
}

/** The rows with the bus `key` expanded to `bits` bit rows (`on`) or collapsed; null when nothing changes. */
export function setExpanded(rows: readonly ViewRow[], key: string, on: boolean, bits: number): ViewRow[] | null {
  return mapSignalRows(rows, (row) => {
    if ((row.key ?? row.path) !== key) return row;
    if (on) return row.expanded === true && row.bits === bits ? row : { ...row, expanded: true, bits };
    if (row.expanded !== true && row.bits === undefined) return row;
    const { expanded: _expanded, bits: _bits, ...rest } = row;
    return rest;
  });
}

/**
 * Makes the runtime `bits` of every expanded row agree with the model: a saved view only says `expanded`, and a row that is no
 * longer a bus (the file changed) loses the flag. Returns the same array when nothing changes.
 */
export function normalizeBits(rows: readonly ViewRow[], widthOf: (key: string) => number): readonly ViewRow[] {
  const next = mapSignalRows(rows, (row) => {
    if (row.expanded !== true) return row.bits === undefined ? row : (({ bits: _bits, ...rest }) => rest)(row);
    const width = widthOf(row.key ?? row.path);
    if (width <= 1) { const { expanded: _expanded, bits: _bits, ...rest } = row; return rest; }
    return row.bits === bitsShown(width) ? row : { ...row, bits: bitsShown(width) };
  });
  return next ?? rows;
}

/** The rows as they are saved: no runtime fields. Returns the same array when there is nothing to strip. */
export function stripBits(rows: readonly ViewRow[]): readonly ViewRow[] {
  const next = mapSignalRows(rows, (row) => (row.bits === undefined ? row : (({ bits: _bits, ...rest }) => rest)(row)));
  return next ?? rows;
}
