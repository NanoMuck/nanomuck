/**
 * The analog slot of the command registry (frozen by W3b-1, owned by W5a and W5b from then on): the analog keymap of NAV-06
 * (time, one-sample stepping, cursors, log and dB axes, autoscale, trace selection, undo and redo) and the menu-only lane
 * commands. Expressions, crossings and the measure panel are W5b's.
 */
import { isDescending } from "../../query/analog";
import { ZOOM_BASE } from "../../view/viewport";
import { laneOf } from "../../ui/analog/lanes";
import { dbUnit } from "../../model/analog";
import { S } from "../../ui/strings";
import { canRedo, canUndo } from "../history";
import { KEYMAP } from "../keymap";
import { analogActions, focusedLane, shownTraces, type AnalogSliceState } from "../slices/analog";
import { ENABLED, type Command, type CommandHost, type Enabled } from "./types";

const modes = ["analog"] as const;
const when = (ok: boolean, reason: string): Enabled => (ok ? ENABLED : { ok: false, reason });
const ready = (host: CommandHost): Enabled => (host.analog?.model && host.state.analog.traces.length > 0 ? ENABLED : { ok: false, reason: S.disabled.noModel });
const withModel = (check: (a: AnalogSliceState, host: CommandHost) => Enabled) => (host: CommandHost): Enabled => {
  const base = ready(host);
  return base.ok ? check(host.state.analog, host) : base;
};

const selectedLane = (a: AnalogSliceState) => (a.selected ? laneOf(a.edits.present.lanes, a.selected) : undefined);
const hasMag = (a: AnalogSliceState) => {
  const lane = focusedLane(a);
  return lane !== undefined && lane.traces.some((name) => a.traces.some((t) => t.name === name && t.role === "mag"));
};
const bodeTraces = (a: AnalogSliceState) => a.xUnit === "Hz" && a.traces.some((t) => t.role === "mag" || t.role === "phase");

/** The next sample of `trace` to the right (`1`) or left (`-1`) of `at` in x; gaps are skipped; null at the end. */
export function stepSample(x: ArrayLike<number>, y: ArrayLike<number> | null, at: number, direction: 1 | -1): number | null {
  const n = x.length;
  const descending = isDescending(x);
  const value = (k: number) => x[descending ? n - 1 - k : k]!;
  // The first ascending position strictly after `at` (right) or at or after `at` (left).
  let lo = 0, hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (direction > 0 ? value(mid) <= at : value(mid) < at) lo = mid + 1; else hi = mid;
  }
  for (let k = direction > 0 ? lo : lo - 1; k >= 0 && k < n; k += direction) {
    const i = descending ? n - 1 - k : k;
    if (!y || y[i] === y[i]) return x[i]!;
  }
  return null;
}

function step(host: CommandHost, direction: 1 | -1): void {
  const a = host.state.analog;
  const model = host.analog?.model;
  if (!model) return;
  const which = a.cursors.active;
  const view = a.zoom.present.x;
  const at = a.cursors[which] ?? (view.from + view.to) / 2;
  const target = stepSample(model.x, a.selected ? host.analog!.values(a.selected) : null, at, direction);
  if (target === null) { host.announce(direction > 0 ? S.analog.noLaterSample : S.analog.noEarlierSample); return; }
  host.dispatch(analogActions.cursor(which, target, true));
}

function select(host: CommandHost, direction: 1 | -1): void {
  const a = host.state.analog;
  const names = a.traces.map((t) => t.name);
  if (names.length === 0) return;
  const at = a.selected ? names.indexOf(a.selected) : -1;
  const to = at < 0 ? (direction > 0 ? 0 : names.length - 1) : Math.min(names.length - 1, Math.max(0, at + direction));
  host.dispatch(analogActions.select(names[to]!));
}

type Key = keyof typeof KEYMAP;
const command = (id: string, title: string, menu: string, run: (host: CommandHost) => void, enabled: (host: CommandHost) => Enabled = ready): Command => ({
  id, title, keys: KEYMAP[id as Key] ?? [], menu: [menu, title], modes, enabled, run: (host) => { run(host); },
  ...(KEYMAP[id as Key] ? {} : { noKeyReason: id === "analog.bode" ? S.analog.fromToolbar : S.sheet.menuOnly }),
});
const time = (id: string, title: string, run: (host: CommandHost) => void, enabled?: (host: CommandHost) => Enabled) => command(id, title, S.menu.time, run, enabled);
const cursor = (id: string, title: string, run: (host: CommandHost) => void, enabled?: (host: CommandHost) => Enabled) => command(id, title, S.menu.cursors, run, enabled);
const lane = (id: string, title: string, run: (host: CommandHost) => void, enabled?: (host: CommandHost) => Enabled) => command(id, title, S.menu.lanes, run, enabled);
const view = (id: string, title: string, run: (host: CommandHost) => void, enabled?: (host: CommandHost) => Enabled) => command(id, title, S.menu.view, run, enabled);

export const ANALOG_COMMANDS: readonly Command[] = [
  time("analog.fit", S.cmd.fit, (h) => h.dispatch(analogActions.fit())),
  time("analog.zoomIn", S.cmd.zoomIn, (h) => h.dispatch(analogActions.zoom(1 / ZOOM_BASE))),
  time("analog.zoomOut", S.cmd.zoomOut, (h) => h.dispatch(analogActions.zoom(ZOOM_BASE))),
  time("analog.back", S.cmd.back, (h) => h.dispatch(analogActions.back()), withModel((a) => when(canUndo(a.zoom), S.disabled.noEarlierView))),
  time("analog.forward", S.cmd.forward, (h) => h.dispatch(analogActions.forward()), withModel((a) => when(canRedo(a.zoom), S.disabled.noLaterView))),
  time("analog.zoomCursors", S.cmd.zoomCursors, (h) => h.dispatch(analogActions.zoomCursors()),
    withModel((a) => when(a.cursors.a !== null || a.cursors.b !== null, S.disabled.noCursor))),
  time("analog.mode", S.analog.cmd.mode, (h) => {
    const zoom = h.state.analog.mode === "pan";
    h.dispatch(analogActions.mode(zoom ? "region" : "pan"));
    h.announce(zoom ? S.analog.zoomMode : S.regionOff);
  }),
  time("analog.panLeft", S.cmd.panLeft, (h) => h.dispatch(analogActions.panFraction(-0.9))),
  time("analog.panRight", S.cmd.panRight, (h) => h.dispatch(analogActions.panFraction(0.9))),
  time("analog.start", S.cmd.start, (h) => h.dispatch(analogActions.edge("start"))),
  time("analog.end", S.cmd.end, (h) => h.dispatch(analogActions.edge("end"))),

  cursor("analog.stepLeft", S.analog.cmd.stepLeft, (h) => step(h, -1)),
  cursor("analog.stepRight", S.analog.cmd.stepRight, (h) => step(h, 1)),
  cursor("analog.second", S.analog.cmd.second, (h) => h.dispatch(analogActions.second())),
  cursor("analog.removeSecond", S.analog.cmd.removeSecond, (h) => h.dispatch(analogActions.cursor("b", null)),
    withModel((a) => when(a.cursors.b !== null, S.analog.disabled.noSecond))),

  lane("analog.logX", S.analog.cmd.logX, (h) => {
    const on = h.state.analog.edits.present.xScale !== "log";
    h.dispatch(analogActions.logX(on));
    h.announce(on ? S.analog.logXOn : S.analog.logXOff);
  }, withModel((a) => when(a.axis.positive > 0, S.analog.disabled.noPositive))),
  lane("analog.logY", S.analog.cmd.logY, (h) => {
    const at = focusedLane(h.state.analog);
    if (at) h.dispatch(analogActions.laneScale(at.id, at.scale === "log" ? "lin" : "log"));
  }, withModel((a) => { const at = focusedLane(a); return when(at !== undefined && !at.logic && at.scale !== "db", S.analog.disabled.noLane); })),
  lane("analog.db", S.analog.cmd.db, (h) => {
    const at = focusedLane(h.state.analog);
    if (at) h.dispatch(analogActions.laneScale(at.id, at.scale === "db" ? "lin" : "db"));
  }, withModel((a) => when(hasMag(a), S.analog.disabled.noMag))),
  lane("analog.autoscale", S.analog.cmd.autoscale, (h) => { h.dispatch(analogActions.autoscale()); h.announce(S.analog.autoscaled); }),
  lane("analog.bode", S.analog.cmd.bode, (h) => h.dispatch(analogActions.bode(dbUnit(h.analog?.model?.stimulus))),
    withModel((a) => when(bodeTraces(a), S.analog.disabled.notAc))),
  lane("analog.selectPrev", S.analog.cmd.selectPrevTrace, (h) => select(h, -1)),
  lane("analog.selectNext", S.analog.cmd.selectNextTrace, (h) => select(h, 1)),
  lane("analog.toggle", S.analog.cmd.toggleTrace, (h) => { const name = h.state.analog.selected; if (name) h.dispatch(analogActions.toggle(name)); },
    withModel((a) => when(a.selected !== null, S.analog.disabled.noTrace))),
  lane("analog.newLane", S.analog.cmd.newLane, (h) => h.dispatch(analogActions.newLane(h.state.analog.selected!)),
    withModel((a) => { const at = selectedLane(a); return when(at !== undefined && at.traces.length > 1, S.analog.disabled.ownLane); })),
  lane("analog.onePerTrace", S.analog.cmd.onePerTrace, (h) => h.dispatch(analogActions.onePerTrace())),
  lane("analog.removeLane", S.analog.cmd.removeLane, (h) => { const at = focusedLane(h.state.analog); if (at) h.dispatch(analogActions.removeLane(at.id)); },
    withModel((a) => when(focusedLane(a) !== undefined, S.analog.disabled.noLane))),
  lane("analog.plotAbs", S.analog.cmd.plotAbs, (h) => { const at = focusedLane(h.state.analog); if (at) h.dispatch(analogActions.plotAbs(at.id)); },
    withModel((a) => { const at = focusedLane(a); return when(at !== undefined && !at.logic, S.analog.disabled.noLane); })),
  lane("analog.logic", S.analog.cmd.logic, (h) => {
    const name = h.state.analog.selected!;
    h.dispatch(analogActions.logic(name, !selectedLane(h.state.analog)?.logic));
  }, withModel((a) => when(selectedLane(a) !== undefined, S.analog.disabled.noTrace))),
  lane("analog.axisRange", S.analog.cmd.axisRange, (h) => { const at = focusedLane(h.state.analog); if (at) h.analog!.openAxis(at.id); },
    withModel((a) => { const at = focusedLane(a); return when(at !== undefined && !at.logic, S.analog.disabled.noLane); })),
  lane("analog.showAll", S.analog.cmd.showAll, (h) => h.dispatch(analogActions.showAll()),
    withModel((a) => when(shownTraces(a).length < a.traces.length, S.analog.disabled.allShown))),

  view("analog.undo", S.cmd.undo, (h) => h.dispatch({ type: "history/undo" }), withModel((a) => when(canUndo(a.edits), S.disabled.nothingToUndo))),
  view("analog.redo", S.cmd.redo, (h) => h.dispatch({ type: "history/redo" }), withModel((a) => when(canRedo(a.edits), S.disabled.nothingToRedo))),
  { id: "analog.cancel", title: S.cmd.cancel, keys: KEYMAP["analog.cancel"], menu: [S.menu.view, S.cmd.cancel], modes, enabled: () => ENABLED, run: (h) => h.cancel() },
];
