/**
 * The commands every digital document has (W3b-1): time (fit, zoom, history, pan), the cursor stepping and snap, row
 * selection, move, remove and radix, undo and redo, Esc. Edge navigation, the second cursor, markers, find, go to time,
 * groups and bus expansion are W4's and live in `digital.ts`; analog in `analog.ts`.
 */
import { nextRadix } from "../../query/radix";
import { nextUnionTime, prevUnionTime } from "../../query/digital";
import { S } from "../../ui/strings";
import { ZOOM_BASE } from "../../view/viewport";
import { canRedo, canUndo } from "../history";
import { KEYMAP } from "../keymap";
import { announceGlitch, removeSelectedMarker } from "./digital";
import type { RowView } from "../selectors";
import { ENABLED, type Command, type CommandHost, type Enabled } from "./types";

const both = ["digital"] as const;
/** Saving, reverting and exporting work in both documents (W6). */
const files = ["digital", "analog"] as const;
const ready = (host: CommandHost): Enabled => (host.model ? ENABLED : { ok: false, reason: S.disabled.noModel });
const when = (ok: boolean, reason: string): Enabled => (ok ? ENABLED : { ok: false, reason });

function selectedSignals(host: CommandHost): RowView[] {
  const selected = new Set(host.state.selection);
  return host.views.filter((view) => view.kind === "signal" && selected.has(view.key));
}

/** The rows that decide where the arrows go: the selected rows, else every displayed row that has changes loaded. */
function steppingStores(host: CommandHost) {
  const selected = selectedSignals(host).filter((view) => view.store);
  const pool = selected.length > 0 ? selected : host.views.filter((view) => view.kind === "signal" && view.bitOf === undefined && view.store);
  return pool.map((view) => view.store!);
}

function stepCursor(host: CommandHost, direction: 1 | -1): boolean {
  const model = host.model;
  if (!model) return false;
  const cursors = host.state.cursors;
  const at = cursors[cursors.active];
  const from = at ?? (direction > 0 ? -Infinity : Infinity);
  const stores = steppingStores(host);
  const target = direction > 0 ? nextUnionTime(model.times, stores, from) : prevUnionTime(model.times, stores, from);
  if (target === null) { host.announce(direction > 0 ? S.noLaterChange : S.noEarlierChange); return false; }
  host.dispatch({ type: "cursor/set", time: target, which: cursors.active, reveal: true });
  announceGlitch(host, stores, target);
  return true;
}

/** Arrow Up and Down move the selection by one row; with `extend` the range from the anchor grows (Shift). */
function moveSelection(host: CommandHost, delta: -1 | 1, extend: boolean): void {
  const views = host.views;
  if (views.length === 0) return;
  const { selection, anchor } = host.state;
  const end = selection[selection.length - 1] ?? anchor;
  const at = end === null ? -1 : views.findIndex((view) => view.key === end);
  const to = at < 0 ? (delta < 0 ? views.length - 1 : 0) : Math.min(views.length - 1, Math.max(0, at + delta));
  const target = views[to]!;
  if (!extend) {
    host.dispatch({ type: "select", keys: [target.key], anchor: target.key });
  } else {
    const from = Math.max(0, views.findIndex((view) => view.key === (anchor ?? end)));
    const step = to >= from ? 1 : -1;
    const keys: string[] = [];
    for (let i = from; i !== to + step; i += step) keys.push(views[i]!.key);
    host.dispatch({ type: "select", keys, anchor: anchor ?? views[from]!.key });
  }
  host.dispatch({ type: "scroll/reveal", index: to });
}

function cycleRadix(host: CommandHost, reverse: boolean): void {
  const rows = selectedSignals(host).filter((view) => view.width > 1);
  const first = rows[0];
  if (!first) return;
  const radix = nextRadix(first.radix, { hasNames: first.names !== null, width: first.width, reverse });
  host.dispatch({ type: "rows/radix", keys: rows.map((view) => view.key), radix });
  host.announce(S.radixSet.replace("{name}", S.radix[radix]));
}

const timeCommand = (id: string, title: string, key: keyof typeof KEYMAP, run: (host: CommandHost) => void, enabled: (host: CommandHost) => Enabled = ready): Command => ({
  id, title, keys: KEYMAP[key], menu: [S.menu.time, title], modes: both, enabled, run,
});

/** Where the key list says the two commands of the saved view are; the exports are all in the Export menu (`FileTools`, ui/common). */
const PLACE: Readonly<Record<string, string>> = { "view.save": S.view.saveAt, "view.revert": S.view.revertAt };
/** W6: the saved view and the exports; they ask the document's file host. */
const fileCommand = (id: string, title: string, menu: string, run: (files: NonNullable<CommandHost["files"]>) => void, extra?: (host: CommandHost) => Enabled): Command => ({
  id, title, keys: [], noKeyReason: PLACE[id] ?? S.export.inMenu, menu: [menu, title], modes: files,
  enabled: (h) => (!h.files ? { ok: false, reason: S.unavailable } : !h.files.ready ? { ok: false, reason: S.disabled.noModel } : extra?.(h) ?? ENABLED),
  run: (h) => { if (h.files) run(h.files); },
});

export const FILE_COMMANDS: readonly Command[] = [
  fileCommand("view.save", S.view.save, S.menu.view, (f) => f.save(), (h) => when(h.files!.canSave, S.view.noProject)),
  fileCommand("view.revert", S.view.revert, S.menu.view, (f) => f.revert()),
  fileCommand("export.image", S.export.image, S.menu.export, (f) => f.exportImage()),
  fileCommand("export.copyImage", S.export.copyImage, S.menu.export, (f) => f.copyImage()),
  fileCommand("export.csv", S.export.csv, S.menu.export, (f) => f.exportCsv("view")),
  fileCommand("export.csvAll", S.export.csvAll, S.menu.export, (f) => f.exportCsv("all")),
  fileCommand("export.copyValues", S.export.copyValues, S.menu.export, (f) => f.copyValues(),
    (h) => when([h.mode === "analog" ? h.state.analog.cursors : h.state.cursors].some((c) => c.a !== null || c.b !== null), S.disabled.noCursor)),
];

export const COMMON_COMMANDS: readonly Command[] = [
  ...FILE_COMMANDS,
  timeCommand("time.fit", S.cmd.fit, "time.fit", (h) => h.dispatch({ type: "view/fit" })),
  timeCommand("time.zoomIn", S.cmd.zoomIn, "time.zoomIn", (h) => h.dispatch({ type: "view/zoom", factor: 1 / ZOOM_BASE })),
  timeCommand("time.zoomOut", S.cmd.zoomOut, "time.zoomOut", (h) => h.dispatch({ type: "view/zoom", factor: ZOOM_BASE })),
  timeCommand("time.back", S.cmd.back, "time.back", (h) => h.dispatch({ type: "view/back" }), (h) => when(h.state.zoom.past.length > 0, S.disabled.noEarlierView)),
  timeCommand("time.forward", S.cmd.forward, "time.forward", (h) => h.dispatch({ type: "view/forward" }), (h) => when(h.state.zoom.future.length > 0, S.disabled.noLaterView)),
  timeCommand("time.zoomCursors", S.cmd.zoomCursors, "time.zoomCursors", (h) => h.dispatch({ type: "view/cursors" }),
    (h) => when([h.mode === "analog" ? h.state.analog.cursors : h.state.cursors].some((c) => c.a !== null || c.b !== null), S.disabled.noCursor)),
  timeCommand("time.region", S.cmd.region, "time.region", (h) => {
    const mode = h.state.pointerMode === "region" ? "pan" : "region";
    h.dispatch({ type: "pointer/mode", mode });
    h.announce(mode === "region" ? S.regionOn : S.regionOff);
  }),
  timeCommand("time.panLeft", S.cmd.panLeft, "time.panLeft", (h) => h.dispatch({ type: "view/pan", fraction: -0.9, record: true })),
  timeCommand("time.panRight", S.cmd.panRight, "time.panRight", (h) => h.dispatch({ type: "view/pan", fraction: 0.9, record: true })),
  timeCommand("time.start", S.cmd.start, "time.start", (h) => h.dispatch({ type: "view/edge", edge: "start" })),
  timeCommand("time.end", S.cmd.end, "time.end", (h) => h.dispatch({ type: "view/edge", edge: "end" })),

  { id: "cursor.prevChange", title: S.cmd.prevChange, keys: KEYMAP["cursor.prevChange"], menu: [S.menu.cursors, S.cmd.prevChange], modes: both, enabled: ready, run: (h) => { stepCursor(h, -1); } },
  { id: "cursor.nextChange", title: S.cmd.nextChange, keys: KEYMAP["cursor.nextChange"], menu: [S.menu.cursors, S.cmd.nextChange], modes: both, enabled: ready, run: (h) => { stepCursor(h, 1); } },
  {
    id: "cursor.snap", title: S.cmd.snap, keys: KEYMAP["cursor.snap"], menu: [S.menu.cursors, S.cmd.snap], modes: both, enabled: ready,
    run: (h) => { h.dispatch({ type: "cursor/snap" }); h.announce(h.state.cursors.snap ? S.snapOff : S.snapOn); },
  },

  { id: "rows.selectPrev", title: S.cmd.selectPrev, keys: KEYMAP["rows.selectPrev"], menu: [S.menu.rows, S.cmd.selectPrev], modes: both, enabled: (h) => when(h.views.length > 0, S.disabled.noSelection), run: (h) => moveSelection(h, -1, false) },
  { id: "rows.selectNext", title: S.cmd.selectNext, keys: KEYMAP["rows.selectNext"], menu: [S.menu.rows, S.cmd.selectNext], modes: both, enabled: (h) => when(h.views.length > 0, S.disabled.noSelection), run: (h) => moveSelection(h, 1, false) },
  { id: "rows.extendPrev", title: S.cmd.extendPrev, keys: KEYMAP["rows.extendPrev"], menu: [S.menu.rows, S.cmd.extendPrev], modes: both, enabled: (h) => when(h.views.length > 0, S.disabled.noSelection), run: (h) => moveSelection(h, -1, true) },
  { id: "rows.extendNext", title: S.cmd.extendNext, keys: KEYMAP["rows.extendNext"], menu: [S.menu.rows, S.cmd.extendNext], modes: both, enabled: (h) => when(h.views.length > 0, S.disabled.noSelection), run: (h) => moveSelection(h, 1, true) },
  {
    id: "rows.moveUp", title: S.cmd.moveUp, keys: KEYMAP["rows.moveUp"], menu: [S.menu.rows, S.cmd.moveUp], modes: both,
    enabled: (h) => when(h.state.selection.length > 0, S.disabled.noSelection), run: (h) => h.dispatch({ type: "rows/move", keys: h.state.selection, delta: -1 }),
  },
  {
    id: "rows.moveDown", title: S.cmd.moveDown, keys: KEYMAP["rows.moveDown"], menu: [S.menu.rows, S.cmd.moveDown], modes: both,
    enabled: (h) => when(h.state.selection.length > 0, S.disabled.noSelection), run: (h) => h.dispatch({ type: "rows/move", keys: h.state.selection, delta: 1 }),
  },
  {
    id: "rows.remove", title: S.cmd.remove, keys: KEYMAP["rows.remove"], menu: [S.menu.rows, S.cmd.remove], modes: both,
    enabled: (h) => when(h.state.selection.length > 0 || h.state.digital.markerSel !== null, S.disabled.noSelection),
    run: (h) => {
      // Delete removes the selected marker (MRK-03); rows and a marker are never selected together. Bit rows are derived: collapsing the bus removes them.
      if (removeSelectedMarker(h)) return;
      const keys = h.state.selection.filter((key) => !h.views.some((view) => view.key === key && view.bitOf !== undefined));
      if (keys.length === 0) { h.announce(S.digital.say.collapseToHide); return; }
      h.dispatch({ type: "rows/remove", keys });
      h.announce(S.removed.replace("{n}", String(keys.length)));
    },
  },
  {
    id: "rows.radixNext", title: S.cmd.radixNext, keys: KEYMAP["rows.radixNext"], menu: [S.menu.rows, S.cmd.radixNext], modes: both,
    enabled: (h) => when(selectedSignals(h).some((view) => view.width > 1), S.disabled.radixOnBus), run: (h) => cycleRadix(h, false),
  },
  {
    id: "rows.radixPrev", title: S.cmd.radixPrev, keys: KEYMAP["rows.radixPrev"], menu: [S.menu.rows, S.cmd.radixPrev], modes: both,
    enabled: (h) => when(selectedSignals(h).some((view) => view.width > 1), S.disabled.radixOnBus), run: (h) => cycleRadix(h, true),
  },

  { id: "view.undo", title: S.cmd.undo, keys: KEYMAP["view.undo"], menu: [S.menu.view, S.cmd.undo], modes: both, enabled: (h) => when(canUndo(h.state.edits), S.disabled.nothingToUndo), run: (h) => h.dispatch({ type: "history/undo" }) },
  { id: "view.redo", title: S.cmd.redo, keys: KEYMAP["view.redo"], menu: [S.menu.view, S.cmd.redo], modes: both, enabled: (h) => when(canRedo(h.state.edits), S.disabled.nothingToRedo), run: (h) => h.dispatch({ type: "history/redo" }) },
  { id: "view.cancel", title: S.cmd.cancel, keys: KEYMAP["view.cancel"], menu: [S.menu.view, S.cmd.cancel], modes: both, enabled: () => ENABLED, run: (h) => h.cancel() },
];
