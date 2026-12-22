/**
 * The digital slot of the state (frozen by W3b-1, owned by W4 from then on): the clock the second cursor counts edges of, the
 * selected marker and the last find (SRC-01). Nothing here is saved in the view: the clock is found again by name, markers are
 * in the common slice and a find is a session matter. Expanded buses are rows (`expanded` on the row), so they are in the
 * history; groups and names are rows too. Actions are `ext/digital/...`; the common reducer ignores them.
 */
import type { WaveAction } from "../actions";
import type { CommonState } from "./common";

/** What the last search told the user; the find box shows it and the status line repeats it. */
export interface FindStatus {
  /** `3 matches`, `1 match`, `999+ matches`, or "" when nothing was counted. */
  count: string;
  /** `Wrapped to the first match` or "". */
  note: string;
  /** The row an all-rows search found the match in, or "". */
  row: string;
  /** `No match for 0x0F`, or why the pattern is wrong, or "". */
  miss: string;
}

export interface FindState {
  /** The text as typed; the row's radix and names decide what it means. */
  pattern: string;
  /** `row`: the selected row; `all`: every displayed row (SRC-05). */
  scope: "row" | "all";
  /** The direction Enter takes; Shift+Enter flips it, F3 and Shift+F3 are always later and earlier. */
  direction: "forward" | "backward";
  status: FindStatus | null;
}

export interface DigitalSliceState {
  /** The row key of the clock the user chose, or null for the first row with a clock name. */
  clockKey: string | null;
  /** Index into the markers of the selected marker, or null. Rows and a marker are never selected together. */
  markerSel: number | null;
  find: FindState;
}

export const NO_FIND: FindState = { pattern: "", scope: "row", direction: "forward", status: null };

export function initialDigital(): DigitalSliceState {
  return { clockKey: null, markerSel: null, find: NO_FIND };
}

export const DIGITAL_ACTION = {
  clock: "ext/digital/clock", marker: "ext/digital/marker", find: "ext/digital/find",
} as const;

/** The actions of this slot, as the commands and the panels dispatch them. */
export const digitalActions = {
  setClock: (key: string | null): WaveAction => ({ type: DIGITAL_ACTION.clock, payload: { key } }),
  selectMarker: (index: number | null): WaveAction => ({ type: DIGITAL_ACTION.marker, payload: { index } }),
  setFind: (change: Partial<FindState>): WaveAction => ({ type: DIGITAL_ACTION.find, payload: change }),
};

export function reduceDigital(state: DigitalSliceState, action: WaveAction, common: CommonState): DigitalSliceState {
  switch (action.type) {
    case DIGITAL_ACTION.clock: {
      const key = (action as { payload?: { key?: string | null } }).payload?.key ?? null;
      return key === state.clockKey ? state : { ...state, clockKey: key };
    }
    case DIGITAL_ACTION.marker: {
      const wanted = (action as { payload?: { index?: number | null } }).payload?.index ?? null;
      const index = wanted !== null && wanted >= 0 && wanted < common.markers.length ? wanted : null;
      return index === state.markerSel ? state : { ...state, markerSel: index };
    }
    case DIGITAL_ACTION.find: {
      const change = (action as { payload?: Partial<FindState> }).payload ?? {};
      const find = { ...state.find, ...change };
      const same = find.pattern === state.find.pattern && find.scope === state.find.scope && find.direction === state.find.direction && find.status === state.find.status;
      return same ? state : { ...state, find };
    }
    case "model/ready":
      return state.markerSel === null && state.clockKey === null ? state : { ...state, markerSel: null, clockKey: null };
    case "select": {
      const keys = (action as { keys?: readonly string[] }).keys ?? [];
      return keys.length > 0 && state.markerSel !== null ? { ...state, markerSel: null } : state;
    }
    default:
      return state.markerSel !== null && state.markerSel >= common.markers.length ? { ...state, markerSel: null } : state;
  }
}
