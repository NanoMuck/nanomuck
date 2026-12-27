/**
 * The digital slot of the command registry (frozen by W3b-1, owned by W4 from then on): edge and glitch navigation, the second
 * cursor, markers, find value, go to time, groups and dividers, bus expansion, value names and the measure panel. Keys are
 * unique per mode (the keymap test checks the merged registry) and live in `state/keymap.ts` with the others; every command has a
 * menu path. Commands that need a panel (find box, marker table, names editor) ask the document through `host.digital`.
 */
import { formatTime, timeDigits } from "../../model/time";
import { STATE_CHARS, type Store } from "../../model/types";
import { curveAllowed } from "../../query/curve";
import { changeAt, detectLanguage, nextEdge, nextUnionTime, prevEdge, stopAt, type EdgeHit } from "../../query/digital";
import { S, fill } from "../../ui/strings";
import { MAX_EXPANDED_CHANGES, bitsShown, canExpand, expansionCost, setExpanded, showingText } from "../../ui/digital/bits";
import { clockView } from "../../ui/digital/readout";
import { findMessage, markerAfter, markerBefore, nextMarkerName, runFind } from "../../ui/digital/inputs";
import { addDivider, groupSelected, nextName, ungroupSelected } from "../../ui/digital/rowsOps";
import { CURVE_HEIGHT, CURVE_HEIGHTS } from "../../view/layout";
import { addMarker, removeMarker } from "../../view/markers";
import { KEYMAP } from "../keymap";
import { digitalActions } from "../slices/digital";
import type { RowView } from "../selectors";
import { ENABLED, type Command, type CommandHost, type Enabled } from "./types";

const digital = ["digital"] as const;
const D = S.digital;
const ready = (host: CommandHost): Enabled => (host.model ? ENABLED : { ok: false, reason: S.disabled.noModel });
const when = (ok: boolean, reason: string): Enabled => (ok ? ENABLED : { ok: false, reason });
const panels = (host: CommandHost): Enabled => (host.model ? (host.digital ? ENABLED : { ok: false, reason: S.unavailable }) : { ok: false, reason: S.disabled.noModel });

/** The time the cursor readout and every search start from: the active cursor, else the other one. */
export function activeTime(host: CommandHost): number | null {
  const cursors = host.state.cursors;
  return cursors[cursors.active] ?? cursors.a ?? cursors.b;
}

const selectedSignals = (host: CommandHost): RowView[] => {
  const selected = new Set(host.state.selection);
  return host.views.filter((view) => view.kind === "signal" && selected.has(view.key));
};

// ---------------------------------------------------------------------------------------------------------------------
// Edges and glitches (NAV-07)

/** How many changes the busiest of `stores` has at exactly `t` (2 or more is a glitch), 0 when none changes then. */
export function glitchCount(times: Float64Array, stores: readonly Store[], t: number): number {
  let most = 0;
  for (const store of stores) {
    const i = changeAt(times, store, t);
    if (i >= 0 && times[store.ts[i]!] === t) most = Math.max(most, stopAt(times, store, i).count);
  }
  return most;
}

/** Says `glitch, 3 changes` when a row changes several times at `t`. */
export function announceGlitch(host: CommandHost, stores: readonly Store[], t: number): void {
  const model = host.model;
  if (!model) return;
  const n = glitchCount(model.times, stores, t);
  if (n >= 2) host.announce(fill(D.say.glitch, { n }));
}

type EdgeRow = { ok: true; view: RowView; store: Store } | { ok: false; reason: string };

/** The one single-bit row the edge commands act on: the last selected row, which must be a scalar. */
function edgeRow(host: CommandHost): EdgeRow {
  const picked = selectedSignals(host);
  const view = picked[picked.length - 1];
  if (!view) return { ok: false, reason: D.disabled.selectBit };
  const store = view.store;
  if (view.width !== 1 || !store || store.kind !== "bit") return { ok: false, reason: D.disabled.edgesBit };
  return { ok: true, view, store };
}

const edgeEnabled = (host: CommandHost): Enabled => {
  if (!host.model) return { ok: false, reason: S.disabled.noModel };
  const row = edgeRow(host);
  return row.ok ? ENABLED : { ok: false, reason: row.reason };
};

function edgeText(kind: "rise" | "fall", hit: EdgeHit, store: Store): string {
  const word = kind === "rise" ? D.say.rising : D.say.falling;
  const before = hit.index > 0 ? store.state![hit.index - 1]! : 2;
  const after = store.state![hit.index]!;
  const unknown = (state: number): boolean => state !== 0 && state !== 1 && state !== 6 && state !== 7;
  if (!hit.unknown) return fill(D.say.edge, { kind: word });
  return unknown(before) ? fill(D.say.edgeFrom, { kind: word, state: STATE_CHARS[before] ?? "x" }) : fill(D.say.edgeTo, { kind: word, state: STATE_CHARS[after] ?? "x" });
}

function stepEdge(host: CommandHost, kind: "rise" | "fall", direction: 1 | -1): void {
  const model = host.model;
  const row = edgeRow(host);
  if (!model || !row.ok) return;
  const at = activeTime(host);
  const from = at ?? (direction > 0 ? -Infinity : Infinity);
  const language = detectLanguage(model);
  const hit = direction > 0 ? nextEdge(model.times, row.store, from, kind, language) : prevEdge(model.times, row.store, from, kind, language);
  const word = kind === "rise" ? D.say.rising : D.say.falling;
  if (!hit) { host.announce(fill(direction > 0 ? D.say.noLaterEdge : D.say.noEarlierEdge, { kind: word })); return; }
  host.dispatch({ type: "cursor/set", time: hit.time, which: host.state.cursors.active, reveal: true });
  host.announce(edgeText(kind, hit, row.store));
  announceGlitch(host, [row.store], hit.time);
}

const edgeCommand = (id: keyof typeof KEYMAP, title: string, kind: "rise" | "fall", direction: 1 | -1): Command => ({
  id, title, keys: KEYMAP[id], menu: [S.menu.cursors, title], modes: digital, enabled: edgeEnabled, run: (host) => stepEdge(host, kind, direction),
});

// ---------------------------------------------------------------------------------------------------------------------
// A bus as a curve

export type CurveKind = "numbers" | "steps" | "line";
const KINDS: readonly CurveKind[] = ["numbers", "steps", "line"];
export const curveKind = (view: RowView): CurveKind => (view.curve ? view.curve.line ? "line" : "steps" : "numbers");

/** The buses of `views` that can be a curve; with `on`, those that are one. */
export const curveRows = (views: readonly RowView[], on = false): RowView[] =>
  views.filter((view) => view.kind === "signal" && !view.missing && view.bitOf === undefined && (on ? view.curve !== undefined : curveAllowed(view.store, view.width)));
const keysOf = (views: readonly RowView[]): string[] => views.map((view) => view.key);

export function setCurve(host: CommandHost, views: readonly RowView[], kind: CurveKind): void {
  host.dispatch({ type: "rows/curve", keys: keysOf(views), curve: kind === "numbers" ? null : kind });
  host.announce(D.curve[kind]);
}

export function setCurveSign(host: CommandHost, views: readonly RowView[], signed: boolean): void {
  host.dispatch({ type: "rows/curve", keys: keysOf(views), signed });
  host.announce(signed ? D.curve.signOn : D.curve.signOff);
}

/** The next height up or down for the selected curves; null when there is none. */
function nextHeight(host: CommandHost, step: 1 | -1): number | null {
  const now = curveRows(selectedSignals(host), true)[0]?.height ?? CURVE_HEIGHT;
  return (step > 0 ? CURVE_HEIGHTS.find((height) => height > now) : [...CURVE_HEIGHTS].reverse().find((height) => height < now)) ?? null;
}

const curveEnabled = (host: CommandHost): Enabled => when(curveRows(selectedSignals(host), true).length > 0, D.disabled.noCurve);
const heightCommand = (id: "rows.higher" | "rows.lower", title: string, step: 1 | -1): Command => ({
  id, title, keys: KEYMAP[id], menu: [S.menu.rows, title], modes: digital,
  enabled: (host) => { const curve = curveEnabled(host); return curve.ok ? when(nextHeight(host, step) !== null, step > 0 ? D.disabled.highest : D.disabled.lowest) : curve; },
  run: (host) => {
    const height = nextHeight(host, step);
    if (height === null) return;
    host.dispatch({ type: "rows/curve", keys: keysOf(curveRows(selectedSignals(host), true)), height });
    host.announce(fill(D.curve.height, { n: height }));
  },
});

// ---------------------------------------------------------------------------------------------------------------------
// The second cursor (MRK-02)

function placeSecond(host: CommandHost): void {
  const model = host.model;
  const cursors = host.state.cursors;
  if (!model) return;
  if (cursors.b !== null) {
    // C again: the other cursor becomes the active one.
    const other = cursors.active === "a" ? "b" : "a";
    const time = cursors[other];
    if (time === null) return;
    host.dispatch({ type: "cursor/set", time, which: other });
    host.announce(fill(D.say.activeCursor, { name: other.toUpperCase() }));
    return;
  }
  const a = cursors.a;
  if (a === null) return;
  // B lands one clock period after A when a clock is known (the distance of its next two rising edges), else on the next change,
  // else a tenth of the view away.
  let target: number | null = null;
  const clock = clockView(host.views, host.state.digital.clockKey);
  if (clock?.store) {
    const language = detectLanguage(model);
    const first = nextEdge(model.times, clock.store, a, "rise", language);
    const second = first ? nextEdge(model.times, clock.store, first.time, "rise", language) : null;
    target = first && second ? a + (second.time - first.time) : first ? first.time : null;
  }
  if (target === null) {
    const picked = selectedSignals(host).filter((view) => view.store);
    const pool = (picked.length > 0 ? picked : host.views.filter((view) => view.kind === "signal" && view.bitOf === undefined && view.store)).map((view) => view.store!);
    target = nextUnionTime(model.times, pool, a);
  }
  if (target === null) target = a + Math.max(1, Math.round((host.state.view.to - host.state.view.from) * 0.1));
  host.dispatch({ type: "cursor/set", time: target, which: "b", reveal: true });
  host.announce(D.say.secondOn);
}

// ---------------------------------------------------------------------------------------------------------------------
// Markers (MRK-03)

/** Removes the selected marker; false when no marker is selected (Delete then removes rows). */
export function removeSelectedMarker(host: CommandHost): boolean {
  const index = host.state.digital.markerSel;
  const marker = index === null ? undefined : host.state.markers[index];
  if (index === null || !marker) return false;
  host.dispatch({ type: "markers/set", markers: removeMarker(host.state.markers, index) });
  host.dispatch(digitalActions.selectMarker(null));
  host.announce(fill(D.say.markerRemoved, { name: marker.name }));
  return true;
}

function selectMarker(host: CommandHost, index: number): void {
  host.dispatch({ type: "select", keys: [], anchor: null });
  host.dispatch(digitalActions.selectMarker(index));
}

function addMarkerHere(host: CommandHost): void {
  const t = activeTime(host);
  if (t === null) return;
  const markers = host.state.markers;
  const here = markers.findIndex((marker) => marker.time === t);
  if (here >= 0) { selectMarker(host, here); host.announce(fill(D.say.markerHere, { name: markers[here]!.name })); return; }
  const marker = { name: nextMarkerName(markers), time: t };
  const next = addMarker(markers, marker);
  if (!next) { host.announce(fill(D.say.markerLimit, { n: markers.length })); return; }
  host.dispatch({ type: "markers/set", markers: next });
  selectMarker(host, next.findIndex((m) => m === marker));
  host.announce(fill(D.say.markerAdded, { name: marker.name }));
}

function stepMarker(host: CommandHost, direction: 1 | -1): void {
  const model = host.model;
  const markers = host.state.markers;
  if (!model) return;
  const at = activeTime(host) ?? (direction > 0 ? -Infinity : Infinity);
  const index = direction > 0 ? markerAfter(markers, at) : markerBefore(markers, at);
  const marker = markers[index];
  if (index < 0 || !marker) { host.announce(direction > 0 ? D.say.noLaterMarker : D.say.noEarlierMarker); return; }
  host.dispatch({ type: "cursor/set", time: marker.time, which: host.state.cursors.active, reveal: true });
  selectMarker(host, index);
  host.announce(fill(D.say.atMarker, { name: marker.name, time: formatTime(marker.time, model.timescale, { significant: timeDigits(marker.time, host.state.view.to - host.state.view.from) }) }));
}

// ---------------------------------------------------------------------------------------------------------------------
// Find (SRC-01)

/** Runs the search of the find box from the cursor; F3 and Shift+F3 call it with an absolute direction. */
export function applyFind(host: CommandHost, direction: "forward" | "backward"): void {
  const model = host.model;
  if (!model) return;
  const find = host.state.digital.find;
  const outcome = runFind({ model, views: host.views, selection: host.state.selection, find, from: activeTime(host), direction });
  host.dispatch(digitalActions.setFind({ status: outcome.status }));
  if (outcome.time !== null) {
    host.dispatch({ type: "cursor/set", time: outcome.time, which: host.state.cursors.active, reveal: true });
    if (find.scope === "all" && outcome.key) host.dispatch({ type: "select", keys: [outcome.key], anchor: outcome.key });
  }
  host.announce(findMessage(outcome));
}

// ---------------------------------------------------------------------------------------------------------------------
// Groups, dividers and bus expansion (SIG-05, SIG-09)

const rowsOf = (host: CommandHost) => host.state.edits.present.rows;

function groupRows(host: CommandHost): void {
  const rows = rowsOf(host);
  const result = groupSelected(rows, new Set(host.state.selection), nextName(rows, "group"));
  if (!result) return;
  host.dispatch({ type: "rows/replace", rows: result.rows });
  host.dispatch({ type: "select", keys: [result.key], anchor: result.key });
  host.announce(fill(D.say.grouped, { n: result.moved, name: result.key.slice("group:".length) }));
}

function ungroupRows(host: CommandHost): void {
  const result = ungroupSelected(rowsOf(host), new Set(host.state.selection));
  if (!result) return;
  host.dispatch({ type: "rows/replace", rows: result.rows });
  host.dispatch({ type: "select", keys: result.keys, anchor: result.keys[0] ?? null });
  host.announce(fill(D.say.ungrouped, { n: result.keys.length }));
}

function insertDivider(host: CommandHost): void {
  const anchor = host.state.anchor ?? host.state.selection[host.state.selection.length - 1] ?? null;
  const result = addDivider(rowsOf(host), anchor);
  host.dispatch({ type: "rows/replace", rows: result.rows });
  host.dispatch({ type: "select", keys: [result.key], anchor: result.key });
  host.announce(fill(D.say.dividerAdded, { name: result.key.slice("divider:".length) }));
}

/** The bus row a selected row stands for: a bit row stands for its bus. */
function busOf(host: CommandHost, view: RowView): RowView | undefined {
  return view.bitOf !== undefined ? host.views.find((candidate) => candidate.key === view.bitOf) : view;
}

function expandTargets(host: CommandHost): RowView[] {
  const seen = new Set<string>();
  const out: RowView[] = [];
  for (const view of selectedSignals(host)) {
    const bus = busOf(host, view);
    if (!bus || seen.has(bus.key) || !(bus.expanded || canExpand(bus.store, bus.width))) continue;
    seen.add(bus.key);
    out.push(bus);
  }
  return out;
}

/** Expands the bus `key`, or collapses it when it is expanded (the E key and the chevron). */
export function toggleExpand(host: CommandHost, key: string): void {
  const view = host.views.find((candidate) => candidate.key === key);
  const bus = view ? busOf(host, view) : undefined;
  if (!bus) return;
  if (bus.expanded) {
    const rows = setExpanded(rowsOf(host), bus.key, false, 0);
    if (rows) host.dispatch({ type: "rows/replace", rows });
    host.dispatch({ type: "select", keys: [bus.key], anchor: bus.key });
    host.announce(fill(D.say.collapsed, { name: bus.label }));
    return;
  }
  if (!bus.store || !canExpand(bus.store, bus.width)) { host.announce(D.say.cannotExpand); return; }
  if (expansionCost(bus.store, bus.width) > MAX_EXPANDED_CHANGES) { host.announce(D.say.tooManyChanges); return; }
  const bits = bitsShown(bus.width);
  const rows = setExpanded(rowsOf(host), bus.key, true, bits);
  if (!rows) return;
  host.dispatch({ type: "rows/replace", rows });
  host.announce(showingText(bus.width) || fill(D.say.expanded, { name: bus.label, n: bits }));
}

// ---------------------------------------------------------------------------------------------------------------------
// The registry

export const DIGITAL_COMMANDS: readonly Command[] = [
  edgeCommand("cursor.prevRise", D.cmd.prevRise, "rise", -1),
  edgeCommand("cursor.nextRise", D.cmd.nextRise, "rise", 1),
  edgeCommand("cursor.prevFall", D.cmd.prevFall, "fall", -1),
  edgeCommand("cursor.nextFall", D.cmd.nextFall, "fall", 1),
  {
    id: "cursor.second", title: D.cmd.second, keys: KEYMAP["cursor.second"], menu: [S.menu.cursors, D.cmd.second], modes: digital,
    enabled: (host) => (host.model ? when(host.state.cursors.a !== null || host.state.cursors.b !== null, S.disabled.noCursor) : { ok: false, reason: S.disabled.noModel }),
    run: placeSecond,
  },
  {
    id: "cursor.removeSecond", title: D.cmd.removeSecond, keys: KEYMAP["cursor.removeSecond"], menu: [S.menu.cursors, D.cmd.removeSecond], modes: digital,
    enabled: (host) => when(host.state.cursors.b !== null, D.disabled.noSecond),
    run: (host) => { host.dispatch({ type: "cursor/set", which: "b", time: null }); host.announce(D.say.secondOff); },
  },
  {
    id: "cursor.clock", title: D.cmd.clock, keys: [], noKeyReason: S.sheet.menuOnly, menu: [S.menu.cursors, D.cmd.clock], modes: digital, enabled: edgeEnabled,
    run: (host) => {
      const row = edgeRow(host);
      if (!row.ok) return;
      host.dispatch(digitalActions.setClock(row.view.key));
      host.announce(fill(D.say.clockSet, { name: row.view.label }));
    },
  },

  {
    id: "find.open", title: D.cmd.find, keys: KEYMAP["find.open"], menu: [S.menu.cursors, D.cmd.find], modes: digital, enabled: panels, run: (host) => host.digital?.openFind(),
  },
  {
    id: "find.next", title: D.cmd.findNext, keys: KEYMAP["find.next"], menu: [S.menu.cursors, D.cmd.findNext], modes: digital,
    enabled: (host) => (host.model ? when(host.state.digital.find.pattern.trim() !== "", D.disabled.nothingToFind) : { ok: false, reason: S.disabled.noModel }),
    run: (host) => applyFind(host, "forward"),
  },
  {
    id: "find.prev", title: D.cmd.findPrev, keys: KEYMAP["find.prev"], menu: [S.menu.cursors, D.cmd.findPrev], modes: digital,
    enabled: (host) => (host.model ? when(host.state.digital.find.pattern.trim() !== "", D.disabled.nothingToFind) : { ok: false, reason: S.disabled.noModel }),
    run: (host) => applyFind(host, "backward"),
  },
  { id: "time.goto", title: D.cmd.goTo, keys: KEYMAP["time.goto"], menu: [S.menu.time, D.cmd.goTo], modes: digital, enabled: panels, run: (host) => host.digital?.openGoTo() },

  {
    id: "markers.add", title: D.cmd.addMarker, keys: KEYMAP["markers.add"], menu: [D.menu.markers, D.cmd.addMarker], modes: digital,
    enabled: (host) => (host.model ? when(activeTime(host) !== null, S.disabled.noCursor) : { ok: false, reason: S.disabled.noModel }), run: addMarkerHere,
  },
  {
    id: "markers.prev", title: D.cmd.prevMarker, keys: KEYMAP["markers.prev"], menu: [D.menu.markers, D.cmd.prevMarker], modes: digital,
    enabled: (host) => (host.model ? when(host.state.markers.length > 0, D.disabled.noMarkers) : { ok: false, reason: S.disabled.noModel }), run: (host) => stepMarker(host, -1),
  },
  {
    id: "markers.next", title: D.cmd.nextMarker, keys: KEYMAP["markers.next"], menu: [D.menu.markers, D.cmd.nextMarker], modes: digital,
    enabled: (host) => (host.model ? when(host.state.markers.length > 0, D.disabled.noMarkers) : { ok: false, reason: S.disabled.noModel }), run: (host) => stepMarker(host, 1),
  },
  { id: "markers.table", title: D.cmd.markerTable, keys: KEYMAP["markers.table"], menu: [D.menu.markers, D.cmd.markerTable], modes: digital, enabled: panels, run: (host) => host.digital?.toggleMarkers() },
  {
    id: "markers.remove", title: D.cmd.removeMarker, keys: [], noKeyReason: D.deleteKey, menu: [D.menu.markers, D.cmd.removeMarker], modes: digital,
    enabled: (host) => when(host.state.digital.markerSel !== null, D.disabled.noMarker), run: (host) => { removeSelectedMarker(host); },
  },
  {
    id: "rows.rename", title: D.cmd.rename, keys: KEYMAP["rows.rename"], menu: [S.menu.rows, D.cmd.rename], modes: digital,
    enabled: (host) => {
      if (!host.digital) return { ok: false, reason: S.unavailable };
      if (host.state.digital.markerSel !== null) return ENABLED;
      const picked = host.views.filter((view) => host.state.selection.includes(view.key));
      return when(picked.length === 1 && picked[0]!.kind !== "signal", D.disabled.renameWhat);
    },
    run: (host) => host.digital?.rename(),
  },

  {
    id: "rows.group", title: D.cmd.group, keys: KEYMAP["rows.group"], menu: [S.menu.rows, D.cmd.group], modes: digital,
    enabled: (host) => when(groupSelected(rowsOf(host), new Set(host.state.selection), "x") !== null, D.disabled.selectSignals), run: groupRows,
  },
  {
    id: "rows.ungroup", title: D.cmd.ungroup, keys: [], noKeyReason: S.sheet.menuOnly, menu: [S.menu.rows, D.cmd.ungroup], modes: digital,
    enabled: (host) => when(ungroupSelected(rowsOf(host), new Set(host.state.selection)) !== null, D.disabled.noGroup), run: ungroupRows,
  },
  { id: "rows.divider", title: D.cmd.divider, keys: [], noKeyReason: S.sheet.menuOnly, menu: [S.menu.rows, D.cmd.divider], modes: digital, enabled: ready, run: insertDivider },
  {
    id: "rows.expand", title: D.cmd.expand, keys: KEYMAP["rows.expand"], menu: [S.menu.rows, D.cmd.expand], modes: digital,
    enabled: (host) => when(expandTargets(host).length > 0, D.disabled.selectBus),
    run: (host) => { for (const bus of expandTargets(host)) toggleExpand(host, bus.key); },
  },
  {
    id: "rows.curve", title: D.cmd.curve, keys: KEYMAP["rows.curve"], menu: [S.menu.rows, D.cmd.curve], modes: digital,
    enabled: (host) => when(curveRows(selectedSignals(host)).length > 0, D.disabled.curveBus),
    run: (host) => { const buses = curveRows(selectedSignals(host)); setCurve(host, buses, KINDS[(KINDS.indexOf(curveKind(buses[0]!)) + 1) % KINDS.length]!); },
  },
  {
    id: "rows.curveSigned", title: D.cmd.curveSigned, keys: KEYMAP["rows.curveSigned"], menu: [S.menu.rows, D.cmd.curveSigned], modes: digital, enabled: curveEnabled,
    run: (host) => { const buses = curveRows(selectedSignals(host), true); setCurveSign(host, buses, !buses[0]!.curve!.signed); },
  },
  heightCommand("rows.higher", D.cmd.higher, 1),
  heightCommand("rows.lower", D.cmd.lower, -1),
  {
    id: "rows.names", title: D.cmd.names, keys: [], noKeyReason: S.sheet.menuOnly, menu: [S.menu.rows, D.cmd.names], modes: digital,
    enabled: (host) => (host.digital ? when(selectedSignals(host).some((view) => view.width > 1 && view.bitOf === undefined), D.disabled.selectBus) : { ok: false, reason: S.unavailable }),
    run: (host) => {
      const bus = selectedSignals(host).find((view) => view.width > 1 && view.bitOf === undefined);
      if (bus) host.digital?.openNames(bus.key);
    },
  },

  { id: "view.measure", title: D.cmd.measure, keys: KEYMAP["view.measure"], menu: [S.menu.view, D.cmd.measure], modes: digital, enabled: panels, run: (host) => host.digital?.toggleMeasure() },
];
