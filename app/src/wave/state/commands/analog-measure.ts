/**
 * The W5b slot of the command registry: one menu entry per measurement (MEA-01 to MEA-05), N and Shift+N over the crossings
 * (MEA-03), the expression field (X, MTH-01), the FFT lane (MTH-03), run overlay and the across-runs table (AXS-09, MEA-06).
 */
import { S } from "../../ui/strings";
import { KEYMAP } from "../keymap";
import { analogActions, shownTraces } from "../slices/analog";
import { kindFits, measureActions, type MeasureKind } from "../slices/analog-measure";
import { ENABLED, type Command, type CommandHost, type Enabled } from "./types";

const modes = ["analog"] as const;
const C = S.measure.cmd;
const when = (ok: boolean, reason: string): Enabled => (ok ? ENABLED : { ok: false, reason });
const ready = (host: CommandHost): Enabled => (host.analog?.model && host.state.analog.traces.length > 0 && host.measure ? ENABLED : { ok: false, reason: S.disabled.noModel });
const need = (check: (host: CommandHost) => Enabled) => (host: CommandHost): Enabled => {
  const base = ready(host);
  return base.ok ? check(host) : base;
};
const selected = need((h) => when(h.state.analog.selected !== null || shownTraces(h.state.analog).length > 0, S.analog.disabled.noTrace));

/** The next (`1`) or previous (`-1`) of the crossing positions from cursor A. */
function crossing(host: CommandHost, direction: 1 | -1): void {
  if (host.state.measure.panel !== "crossings") host.dispatch(measureActions.open("crossings"));
  const list = host.measure!.crossings();
  const at = host.state.analog.cursors.a ?? (direction > 0 ? -Infinity : Infinity);
  const ahead = list.filter((x) => (direction > 0 ? x > at : x < at));
  if (ahead.length === 0) { host.announce(direction > 0 ? C.noLaterCrossing : C.noEarlierCrossing); return; }
  host.dispatch(analogActions.cursor("a", direction > 0 ? Math.min(...ahead) : Math.max(...ahead), true));
}

type Key = keyof typeof KEYMAP;
const command = (id: string, title: string, run: (host: CommandHost) => void, enabled: (host: CommandHost) => Enabled = ready): Command => ({
  id, title, keys: KEYMAP[id as Key] ?? [], menu: [S.measure.menu, title], modes, enabled, run: (host) => { run(host); },
  ...(KEYMAP[id as Key] ? {} : { noKeyReason: C.fromMenu }),
});
const kinds = new Map<string, MeasureKind>();
const open = (id: string, title: string, kind: MeasureKind, reading: string | null, enabled = selected) => {
  kinds.set(id, kind);
  return command(id, title, (h) => h.dispatch(measureActions.open(kind, reading)),
    need((h) => (kindFits(kind, h.state.analog.xUnit) ? enabled(h) : { ok: false, reason: kind === "response" ? C.notFrequency : C.notTime })));
};
/** The measurements that suit an x axis, what only this axis has first: the entries of the Measure button. */
export const measurementsFor = (xUnit: string): string[] => {
  const fitting = [...kinds].filter(([, kind]) => kindFits(kind, xUnit)), general = (kind: MeasureKind) => kind === "window" || kind === "crossings";
  return [...fitting.filter(([, kind]) => !general(kind)), ...fitting.filter(([, kind]) => general(kind))].map(([id]) => id);
};
/** Every one of them, for the lists that leave them to the button. */
export const isMeasurement = (id: string): boolean => kinds.has(id);

export const MEASURE_COMMANDS: readonly Command[] = [
  command("analog.measure", C.panel, (h) => h.dispatch(measureActions.toggle())),
  open("analog.measure.window", C.window, "window", null, ready),
  open("analog.measure.crossings", C.crossings, "crossings", null),
  open("analog.measure.rise", C.rise, "edge", "rise"),
  open("analog.measure.overshoot", C.overshoot, "edge", "overshoot"),
  open("analog.measure.settling", C.settling, "edge", "settling"),
  open("analog.measure.delay", C.delay, "delay", "delay", need((h) => when(h.state.analog.traces.length > 1, C.oneTrace))),
  open("analog.measure.period", C.period, "pulse", "period"),
  open("analog.measure.gain", C.gain, "response", "gain"),
  open("analog.measure.bandwidth", C.bandwidth, "response", "bandwidth"),
  open("analog.measure.unity", C.unity, "response", "unity"),
  open("analog.measure.margins", C.margins, "response", "margins"),
  command("analog.nextCrossing", C.nextCrossing, (h) => crossing(h, 1), selected),
  command("analog.prevCrossing", C.prevCrossing, (h) => crossing(h, -1), selected),
  command("analog.expr", C.expr, (h) => h.dispatch(measureActions.exprOpen(true))),
  command("analog.fft", C.fft, (h) => {
    const name = h.state.analog.selected ?? shownTraces(h.state.analog)[0]!.name;
    h.dispatch(measureActions.fft({ trace: name, window: h.state.measure.fft?.window ?? "hann" }));
  }, need((h) => (h.state.analog.xUnit !== "s" ? { ok: false, reason: C.notTransient } : selected(h)))),
  command("analog.overlay", C.overlay, (h) => h.dispatch(measureActions.picker(true)), need((h) => when(h.measure!.candidates > 0, C.noCandidates))),
  command("analog.across", C.across, (h) => h.dispatch(measureActions.across(!h.state.measure.across)), need((h) => when(h.state.measure.runs.length > 0, C.noRuns))),
  command("analog.overlayCsv", C.overlayCsv, (h) => h.measure!.exportCsv(), need((h) => when(h.state.measure.runs.length > 0, C.noRuns))),
];
