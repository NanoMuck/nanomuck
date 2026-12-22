/**
 * The analog document (W5a: AXS-01 to AXS-07, AXS-10, AXS-12, MRK-08, SIG-13, NAV-06; docs/WAVEFORM_V2.md 3.2): the strip,
 * the legend, the plot (or the values table), the cursor readouts, the status line and the states, over the same store,
 * engine, strip, state views and shortcut sheet as the digital document. `components/AnalogWaveformViewer.tsx` wraps it.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { dbUnit, joinPhase } from "../../model/analog";
import type { AnalogModel, AnalogTrace, Stimulus, WaveInput, WaveSourceRef } from "../../model/types";
import { createStatsPublisher, type StatsPublisher } from "../../render/contract";
import { observeSize } from "../../render/frame";
import { commandById, commandForKey, commandsFor, runCommand } from "../../state/commands";
import { isMeasurement, measurementsFor } from "../../state/commands/analog-measure";
import type { Command, CommandHost } from "../../state/commands/types";
import { analogActions, shownTraces, type AnalogMode } from "../../state/slices/analog";
import { measureActions } from "../../state/slices/analog-measure";
import { createWaveStore, useWaveSelector, type WaveStore } from "../../state/store";
import { Menu } from "../../../ui/Menu";
import { formatSI } from "../../view/units";
import { CursorSlider } from "../CursorSlider";
import { ShortcutSheet } from "../ShortcutSheet";
import { IssueChips, StateView, issueChips } from "../StateViews";
import { Strip, stripLayout } from "../Strip";
import { LiveRegion } from "../ValuesTable";
import { NO_PLAN, deriveState, formatBytes, useWaveLoad, type WaveEnv } from "../WaveDocument";
import { ViewerBoundary } from "../ViewerBoundary";
import { MIN_DOCUMENT, S, fill, plural } from "../strings";
import { Legend } from "./Legend";
import { PlotPane } from "./PlotPane";
import { AnalogTable, AxisPopover, ReadoutGrid, formatValue } from "./Readout";
import { laneOf, visibleLanes } from "./lanes";
import { PlotData, hasNegative, hiddenOnLog, laneUnit, layoutPlot, readAt, type PlotFrame } from "./plot";
import { axisOf } from "./viewport";
import { ExprPanel } from "./expr/ExprPanel";
import { withComputed } from "./expr/computed";
import { Spectrum } from "./expr/Spectrum";
import { AcrossRuns, RunBar, RunPicker, RunReadout } from "./overlay/OverlayPanels";
import { BAND_FROM, combineExtensions, effectiveColourBy, overlayCsv, overlayExtension, runLabel, saveText, worstRun, type OverlayCandidate, type OverlayDrawing } from "./overlay/runs";
import { useRuns } from "./overlay/useRuns";
import { MeasurePanel } from "./measure/MeasurePanel";
import { acrossValue, computeMeasurement, crossingsOf, measureSpan } from "./measure/compute";
import { guideExtension } from "./measure/guides";

export type { OverlayCandidate };

/** The Pan or Zoom mode is remembered per viewer (AXS-07). */
export const MODE_KEY = "nanomuck.wave.analog.mode";
const PAIRS = 4;
/** Below this height of the document the readout table would leave no room for the curves. */
const LOW_DOCUMENT = 420;

export interface AnalogCompanion {
  /** The file name, `phase.csv`. */
  name: string;
  source?: string;
  src?: WaveSourceRef;
}

export interface AnalogDocumentProps {
  /** A URL served by the service; the engine fetches it. */
  src?: WaveSourceRef | null;
  /** The text of a CSV (the compatibility prop). */
  source?: string | null;
  sourceName?: string;
  /** What the run of this file is called beside other runs; without it the file name stands there. */
  runName?: string;
  /** Files of the same job: `phase.csv` joins an AC result (AXS-05). */
  companions?: readonly AnalogCompanion[];
  /** What drove an AC run, for the dB label. */
  stimulus?: Stimulus;
  /** AXS-09: the runs the host offers to overlay (recorded runs, pvt/ files); the file itself is left out. */
  overlayCandidates?: readonly OverlayCandidate[];
  onProbe?: (signal: string) => void;
  onShowRaw?: () => void;
  onRun?: () => void;
  onOpenNative?: () => void;
  onRequestExpand?: () => void;
  /** INT-03: a hidden document stops drawing and releases its canvases. */
  hidden?: boolean;
  toolsHost?: HTMLElement | null;
  env?: WaveEnv;
}

const COMMANDS_FOR_SHEET = commandsFor("analog");
const TOOLS = [
  { id: "analog.fit", tier: 0 }, { id: "analog.zoomOut", tier: 1 }, { id: "analog.zoomIn", tier: 1 }, { id: "analog.mode", tier: 1 },
  { id: "analog.bode", tier: 1 }, { id: "analog.logX", tier: 2 }, { id: "analog.undo", tier: 2 }, { id: "analog.redo", tier: 2 },
] as const;
/** The long menu. The measurements have a button of their own; where it has no room they follow here. */
const MENU_ONLY = [...COMMANDS_FOR_SHEET.filter((c) => c.id.startsWith("analog.") && c.id !== "analog.cancel" && !isMeasurement(c.id) && !TOOLS.some((t) => t.id === c.id)).map((c) => c.id), "view.shortcuts"];

const keyOf = (src: WaveSourceRef | null | undefined, text: string | null | undefined): string =>
  src ? `${src.url}|${src.key}` : typeof text === "string" ? `text:${text.length}:${text.slice(0, 64)}:${text.slice(-64)}` : "";

/** The gain that a response measurement starts with: the first one that changes over the sweep. The driven input is as strong at every frequency. */
function firstResponse(model: AnalogModel): AnalogTrace | undefined {
  return model.xAxis.unit !== "Hz" ? undefined : model.traces.find((t) => (t.role === "mag" || t.role === "db") && t.y.some((v) => Math.abs(v - t.y[0]!) > 1e-6 * Math.abs(t.y[0]!)));
}

function storedMode(): AnalogMode | null {
  try { const mode = window.localStorage.getItem(MODE_KEY); return mode === "pan" || mode === "region" ? mode : null; } catch { return null; }
}

export function AnalogDocument(props: AnalogDocumentProps) {
  return (
    <ViewerBoundary subject={props.src?.url ?? props.source?.slice(0, 200) ?? ""} onShowRaw={props.onShowRaw}>
      <PlotDocument {...props} />
    </ViewerBoundary>
  );
}

function PlotDocument(props: AnalogDocumentProps) {
  const { src, source, env } = props;
  const name = src?.name ?? props.sourceName ?? "waveforms.csv";
  const input = useMemo<WaveInput | null>(() => (src ? src : typeof source === "string" ? { text: source, name, key: name } : null), [src, source, name]);
  const [attempt, setAttempt] = useState(0);
  const load = useWaveLoad(input, keyOf(src, source), env?.engine, attempt, NO_PLAN);
  const phase = props.companions?.find((c) => /(^|[\\/])phase\.csv$/i.test(c.name));
  const phaseInput = useMemo<WaveInput | null>(() => (!phase ? null : phase.src ?? (phase.source !== undefined ? { text: phase.source, name: phase.name, key: phase.name } : null)), [phase]);
  const phaseLoad = useWaveLoad(phaseInput, keyOf(phase?.src, phase?.source), env?.engine, attempt, NO_PLAN);
  // After "Load again" a replaced pass is released once the newer model is on screen (see useWaveLoad).
  const { releaseReplaced } = load, releasePhase = phaseLoad.releaseReplaced;
  useEffect(() => { releaseReplaced(load.model); }, [load.model, releaseReplaced]);
  useEffect(() => { releasePhase(phaseLoad.model); }, [phaseLoad.model, releasePhase]);
  // A phase file that a limit paused is not joined (nor is an older pass of it): the status bar says so, and the paused
  // parse is ended, because it holds a worker and its share of the memory budget.
  const phaseLimit = phaseLoad.limit, phaseSession = phaseLoad.session;
  useEffect(() => { if (phaseLoad.phase === "limit") phaseSession?.cancel(); }, [phaseLoad.phase, phaseSession]);
  const phaseNote = phase && phaseLimit ? fill(phaseLimit.reason === "model-budget" ? S.analog.phaseNoRoom : S.analog.phaseOverLimit, {
    name: phase.name, needed: formatBytes(phaseLimit.projected), free: formatBytes(phaseLimit.budget),
  }) : null;

  const ownStore = useMemo<WaveStore>(() => createWaveStore("analog"), []);
  const store = env?.store ?? ownStore;
  const measure = useWaveSelector(store, (s) => s.measure);
  const fileModel = useMemo<AnalogModel | null>(() => {
    const main = load.model;
    if (!main || main.kind !== "analog") return null;
    const extra = phaseLimit ? null : phaseLoad.model;
    const joined = extra && extra.kind === "analog" && main.analysis === "ac" ? joinPhase(main, extra).model : main;
    return props.stimulus ? { ...joined, stimulus: props.stimulus } : joined;
  }, [load.model, phaseLoad.model, phaseLimit, props.stimulus]);
  const computed = useMemo(() => (fileModel ? withComputed(fileModel, measure.exprs) : null), [fileModel, measure.exprs]);
  const model = computed?.model ?? null;
  const data = useMemo(() => (model && model.x.length > 0 && model.traces.length > 0 ? new PlotData(model) : null), [model]);

  const rootRef = useRef<HTMLElement>(null);
  const [publisher, setPublisher] = useState<StatsPublisher | null>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [message, setMessage] = useState("");
  const [tableOpen, setTableOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [legendOpen, setLegendOpen] = useState(false);
  const [axisLane, setAxisLane] = useState<string | null>(null);
  const frame = useRef<PlotFrame | null>(null);
  const loaded = useRef(false);
  const legendId = useId();
  const state = useWaveSelector(store, (s) => s.analog);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return undefined;
    const stats = createStatsPublisher(root);
    setPublisher(stats);
    const stop = observeSize(root, (next) => setSize({ w: next.cssWidth, h: next.cssHeight }));
    return () => { stats.dispose(); stop(); setPublisher(null); };
  }, []);
  useEffect(() => { const mode = storedMode(); if (mode) store.dispatch(analogActions.mode(mode)); }, [store]);
  useEffect(() => { try { window.localStorage.setItem(MODE_KEY, state.mode); } catch { /* private mode: not remembered */ } }, [state.mode]);
  useEffect(() => {
    if (!data) return;
    const responds = loaded.current ? undefined : firstResponse(data.model);
    store.dispatch(analogActions.ready({
      traces: data.traces.map((t) => ({ name: t.name, unit: t.unit, role: t.role })), axis: axisOf(data.x),
      xName: data.model.xAxis.name, xUnit: data.model.xAxis.unit, keep: loaded.current, dbUnit: dbUnit(data.model.stimulus), ...(responds ? { select: responds.name } : {}),
    }));
    loaded.current = true;
  }, [data, store]);

  const ready = data !== null && state.traces.length === data.traces.length;

  // Esc cancels in a stated order: a drag, an open popover, the second cursor, the selection; else it bubbles.
  const cancels = useRef<{ order: number; cancel: () => boolean }[]>([]);
  const registerCancel = useCallback((order: number, cancel: () => boolean) => {
    const entry = { order, cancel };
    cancels.current.push(entry);
    return () => { cancels.current = cancels.current.filter((e) => e !== entry); };
  }, []);
  const open = useRef({ axis: false, legend: false });
  open.current = { axis: axisLane !== null, legend: legendOpen };
  const cancel = useCallback((): boolean => {
    for (const entry of [...cancels.current].sort((a, b) => a.order - b.order)) if (entry.cancel()) return true;
    if (open.current.axis) { setAxisLane(null); return true; }
    if (open.current.legend) { setLegendOpen(false); return true; }
    const analog = store.getState().analog;
    if (analog.cursors.b !== null) { store.dispatch(analogActions.cursor("b", null)); return true; }
    if (analog.selected !== null) { store.dispatch(analogActions.select(null)); return !analog.given; }
    return false;
  }, [store]);

  // AXS-09: the overlaid runs, how they are styled and the worst case from seven runs on.
  const mainKey = src?.key ?? name;
  const candidates = useMemo(() => (props.overlayCandidates ?? []).filter((c) => c.src.key !== mainKey), [props.overlayCandidates, mainKey]);
  const shownNames = useMemo(() => shownTraces(state).map((t) => t.name), [state.traces, state.edits.present]); // eslint-disable-line react-hooks/exhaustive-deps
  const { entries, shownRuns } = useRuns(measure.runs, candidates, env?.engine, data?.model ?? null, measure.exprs, shownNames);
  const counterpart = candidates.find((c) => c.counterpart);
  const comparing = counterpart !== undefined && measure.runs.some((run) => run.key === counterpart.src.key && run.visible);
  // Nothing is chosen: a comparison is about a trace that both runs have, not about a supply that only one lists.
  const absent = comparing ? entries.find((entry) => entry.key === counterpart.src.key)?.missing : undefined;
  const focusTrace = state.selected ?? shownNames.find((one) => !absent?.includes(one)) ?? shownNames[0] ?? null;
  const span = state.zoom.present.x;
  const worst = useMemo(
    () => (ready && focusTrace !== null && shownRuns.length + 1 >= BAND_FROM ? worstRun(data, shownRuns, focusTrace, span.from, span.to) : null),
    [ready, data, shownRuns, focusTrace, span.from, span.to],
  );
  const drawing = useMemo<OverlayDrawing | null>(
    () => (ready && shownRuns.length > 0 ? { main: { name, data }, runs: shownRuns, colourBy: effectiveColourBy(measure.colourBy, shownNames.length), worst: worst?.key ?? null } : null),
    [ready, data, name, shownRuns, measure.colourBy, shownNames.length, worst?.key],
  );
  const mainName = props.runName ?? name;
  const mainLabel = props.runName ?? runLabel({ label: name, src: { text: "", name, key: mainKey } });
  /** The circuit and its drawing in one picture with the table of both; pressed again, the other run goes. */
  const compare = () => {
    if (!ready || !counterpart) return;
    const key = counterpart.src.key, rest = measure.runs.map((run) => run.key).filter((other) => other !== key);
    store.dispatch(measureActions.setRuns(comparing ? rest : [key, ...rest]));
    if (comparing) return;
    store.dispatch(measureActions.runVisible(key, true));
    store.dispatch(measureActions.across(true));
    // What swings is compared by its frequency too: that is what the wires of a drawing change.
    const swings = (one: string) => acrossValue(data.model, one, "frequency", null, measureSpan(state), measure.params.loop, undefined, measure.params.level).value !== null;
    if (state.selected !== null ? swings(state.selected) : shownNames.some(swings)) store.dispatch(measureActions.acrossKind("frequency", true));
  };
  const exportCsv = () => {
    if (!ready) return;
    const main = { label: mainLabel, model: data.model };
    const others = entries.flatMap((e) => (e.visible && e.model ? [{ label: e.label, model: e.model }] : []));
    saveText("overlay.csv", overlayCsv([main, ...others], shownNames));
  };
  const measurement = useMemo(
    () => (ready && measure.panel ? computeMeasurement(data, state, measure.panel, measure.params) : null),
    [ready, data, state, measure.panel, measure.params],
  );
  const guides = measurement ? JSON.stringify(measurement.guides) : "";
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a new extension (and a repaint) only when a guide changes
  const extension = useMemo(
    () => combineExtensions(drawing ? overlayExtension(drawing) : undefined, measurement ? guideExtension(measurement.guides) : undefined),
    [guides, drawing],
  );
  /** The crossings N and Shift+N step through: the panel's level, over the whole sweep. */
  const allCrossings = (): number[] => {
    const analog = store.getState().analog, params = store.getState().measure.params;
    const trace = analog.selected ?? shownTraces(analog)[0]?.name;
    if (!ready || trace === undefined) return [];
    const level = crossingsOf(data, trace, measureSpan({ ...analog, cursors: { ...analog.cursors, b: null } }), params).level;
    const { start, end } = analog.axis.bounds;
    return level === null ? [] : crossingsOf(data, trace, { from: start, to: end, text: "" }, { ...params, level }).list.map((c) => c.x);
  };
  /** Closing a panel gives the focus back to the plot. */
  const backToPlot = () => setTimeout(() => rootRef.current?.querySelector<HTMLElement>('[role="slider"]')?.focus(), 0);

  const host: CommandHost = {
    mode: "analog", get state() { return store.getState(); }, dispatch: store.dispatch, model: null, views: [], announce: setMessage, cancel,
    ui: { openSignals: () => setLegendOpen(true), toggleTable: () => setTableOpen((on) => !on), openShortcuts: () => setSheetOpen(true) },
    analog: { model: ready ? data.model : null, values: (trace) => data?.trace(trace)?.y ?? null, openAxis: setAxisLane },
    measure: { candidates: candidates.length, crossings: allCrossings, exportCsv },
  };
  const runTool = (command: Command) => { const result = runCommand(command, host); if (result.reason) setMessage(result.reason); };
  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented) return;
    // Space presses a focused button; it only toggles the selected trace elsewhere.
    if (event.key === " " && (event.target as Element).closest?.("button, [role=menuitem], a")) return;
    const command = commandForKey(event.nativeEvent, "analog");
    if (!command) return;
    const result = runCommand(command, host);
    if (result.reason) setMessage(result.reason);
    if (result.handled) event.preventDefault();
  };

  const measurements = measurementsFor(state.xUnit);
  const layout = stripLayout(size?.w ?? null);
  const narrow = layout === "narrow";
  const tooSmall = size !== null && (size.w < MIN_DOCUMENT.width || size.h < MIN_DOCUMENT.height);
  const shown = ready ? shownTraces(state).length : 0;
  const xScale = state.edits.present.xScale;
  const view = state.zoom.present.x;
  const at = ready ? state.cursors[state.cursors.active] ?? state.cursors.a : null;
  const cursorText = at === null ? S.noCursor : formatSI(at, state.xUnit, 6);

  const pairs = ((): { label: string; value: string }[] => {
    if (!ready || at === null) return [];
    const traces = shownTraces(state);
    const ordered = [...traces.filter((t) => t.name === state.selected), ...traces.filter((t) => t.name !== state.selected)];
    return ordered.map((info) => {
      const lane = laneOf(state.edits.present.lanes, info.name);
      const scale = { mode: lane && !lane.logic ? lane.scale : "lin" as const, abs: lane?.abs === true };
      const unit = lane && !lane.logic ? laneUnit(lane, data.model.stimulus) : info.unit;
      return { label: info.name, value: formatValue(readAt(data, info.name, scale, xScale, at).value, unit) };
    });
  })();

  // At cursor A the values stand in the readout or in the table: the status line does not say them again.
  const barPairs = state.cursors.a === null ? pairs : [];

  const loading = deriveState(load, name, input !== null, null, 0);
  const derived = input === null ? { id: "E1" as const, params: {} }
    : load.phase === "error" || load.phase === "limit" || load.phase === "cancelled" ? (loading?.id === "R7" ? { ...loading, params: { ...loading.params, reason: "analog" } } : loading)
    : !model ? (load.phase === "done" ? { id: "R2" as const, params: { name } } : loading)
    : model.x.length === 0 ? { id: "E4" as const, params: {} }
    : model.traces.length === 0 ? { id: "R2" as const, params: { name } }
    : ready && shown === 0 && !tableOpen ? { id: "E5" as const, params: {} }
    : null;
  const actions = {
    ...(props.onShowRaw ? { raw: props.onShowRaw } : {}), ...(props.onRun ? { run: props.onRun } : {}),
    ...(props.onRequestExpand ? { expand: props.onRequestExpand } : {}), showAll: () => store.dispatch(analogActions.showAll()),
    cancel: load.cancel, loadAgain: () => setAttempt((n) => n + 1), retry: () => setAttempt((n) => n + 1), keepPartial: load.keepPartial,
  };

  const boxes = ready ? layoutPlot(data, state, 0).boxes : [];
  const hiddenPoints = ready ? hiddenOnLog(data, boxes, xScale) : 0;
  const signLane = ready ? boxes.find((box) => box.scale.mode === "log" && !box.scale.abs && !box.lane.logic && hasNegative(data, box.lane)) : undefined;
  const chips = model ? issueChips(model.issues, model.issuesCounted, { name, end: formatSI(model.x[model.x.length - 1] ?? 0, model.xAxis.unit) }) : [];
  const canvasName = fill(S.analog.canvasName, { n: shown, traces: shown === 1 ? S.analog.trace : S.analog.traces, span: formatSI(state.axis.bounds.end - state.axis.bounds.start, state.xUnit, 4) });
  const slider = <CursorSlider min={state.axis.bounds.start} max={state.axis.bounds.end} now={at ?? state.axis.bounds.start} text={cursorText} />;
  const closeLegend = () => { setLegendOpen(false); setTimeout(() => rootRef.current?.querySelector<HTMLElement>('[data-tool="signals"]')?.focus(), 0); };
  const axisAt = ready && axisLane !== null ? visibleLanes(state.edits.present.lanes, new Set(state.edits.present.hidden)).findIndex((l) => l.id === axisLane) : -1;
  const axisDrawn = axisLane !== null ? frame.current?.drawn.find((lane) => lane.box.id === axisLane) : undefined;
  const legend = ready ? <Legend data={data} host={host} onProbe={props.onProbe} popover={narrow} id={legendId} onClose={closeLegend} /> : null;

  const delta = ready && state.cursors.a !== null && state.cursors.b !== null;
  const body = tooSmall ? <StateView id="N1" actions={actions} />
    : derived && derived.id !== "E5" ? <StateView id={derived.id} params={derived.params} actions={actions} {...("progress" in derived && derived.progress !== undefined ? { progress: derived.progress } : {})} />
    : ready ? (
      <>
        {narrow ? (legendOpen ? legend : null) : legend}
        <div className="wave-analog-main" data-panels={measure.runs.length > 0 || measure.exprOpen || measure.fft !== null || measurement !== null ? "" : undefined}>
          {measure.runs.length > 0 ? (
            <RunBar
              mainName={mainName} entries={entries} measure={measure} drawing={drawing} worst={worst && focusTrace !== null ? { label: worst.label, trace: focusTrace } : null}
              dispatch={store.dispatch} onExport={exportCsv} onRemoved={backToPlot}
            />
          ) : null}
          {measure.picker ? (
            <RunPicker candidates={candidates} chosen={measure.runs.map((r) => r.key)} dispatch={store.dispatch} onClose={() => { store.dispatch(measureActions.picker(false)); backToPlot(); }} />
          ) : null}
          {derived?.id === "E5" ? <StateView id="E5" actions={actions} />
            : tableOpen ? <AnalogTable data={data} state={state} slider={slider} />
            : (
              <>
                <PlotPane
                  data={data} store={store} state={state} publisher={publisher} frameEnv={env?.frame} hidden={props.hidden === true} name={canvasName} extension={extension}
                  slider={slider} onAxis={setAxisLane} registerCancel={registerCancel} onFrame={(next) => { frame.current = next; }}
                />
                <ReadoutGrid data={data} state={state} low={size !== null && size.h < LOW_DOCUMENT} />
                {drawing ? <RunReadout drawing={drawing} mainName={mainName} state={state} traces={shownNames} /> : null}
              </>
            )}
          {measure.exprOpen ? (
            <ExprPanel
              names={data.model.traces.map((t) => t.name)} exprs={measure.exprs} problems={computed?.problems ?? []} units={new Map(data.model.traces.map((t) => [t.name, t.unit]))}
              dispatch={store.dispatch} onClose={() => { store.dispatch(measureActions.exprOpen(false)); backToPlot(); }}
            />
          ) : null}
          {measure.across && measure.runs.length > 0 && focusTrace !== null ? (
            <AcrossRuns
              runs={[{ key: "main", label: mainLabel, model: data.model }, ...entries.flatMap((e) => (e.visible && e.model ? [{ key: e.key, label: e.label, model: e.model }] : []))]}
              trace={focusTrace} state={state} measure={measure} dispatch={store.dispatch} onClose={() => { store.dispatch(measureActions.across(false)); backToPlot(); }}
            />
          ) : null}
          {measure.fft && data.trace(measure.fft.trace) ? <Spectrum data={data} state={state} fft={measure.fft} dispatch={store.dispatch} onClose={() => { store.dispatch(measureActions.fft(null)); backToPlot(); }} /> : null}
          {measurement ? (
            <MeasurePanel
              measurement={measurement} measure={measure} state={state} dispatch={store.dispatch}
              onSelect={(trace) => store.dispatch(analogActions.select(trace))} onCursor={(x) => store.dispatch(analogActions.cursor("a", x, true))}
              onClose={() => { store.dispatch(measureActions.close()); backToPlot(); }}
            />
          ) : null}
          {axisAt >= 0 && axisDrawn ? (
            <AxisPopover
              key={axisLane} state={state} laneId={axisLane!} number={axisAt + 1} range={axisDrawn.range} scale={axisDrawn.box.scale}
              hasMag={axisDrawn.box.traces.some((t) => t.role === "mag")} dispatch={store.dispatch} onClose={() => setAxisLane(null)}
            />
          ) : null}
        </div>
      </>
    ) : <StateView id="L2" params={{ name, read: "" }} actions={actions} />;

  return (
    <section ref={rootRef} tabIndex={-1} className="wave-root wave-doc wave-analog" aria-label={S.document} aria-busy={load.phase === "loading" || load.phase === "opening" || load.phase === "header" ? true : undefined} data-layout={layout} onKeyDown={onKeyDown}>
      {tooSmall ? null : (
        <Strip
          host={host} layout={layout} run={runTool} toolsHost={props.toolsHost} menuOnly={narrow ? [...measurements, ...MENU_ONLY] : MENU_ONLY} tools={TOOLS.filter((t) => t.id !== "analog.bode" || state.xUnit === "Hz")}
          pressed={{ "analog.mode": state.mode === "region", "analog.logX": xScale === "log" }}
          {...(narrow && ready ? { signals: { open: legendOpen, count: shown, controls: legendId, label: fill(S.analog.popover, { k: shown, n: state.traces.length }), onToggle: () => (legendOpen ? closeLegend() : setLegendOpen(true)) } } : {})}
          table={{ on: tableOpen, onToggle: () => setTableOpen((on) => !on) }}
          {...(narrow && ready && counterpart ? { menuExtra: [{ kind: "check" as const, id: "compare", label: S.overlay.compare, checked: comparing, onSelect: compare }] } : {})}
          extra={narrow || !ready ? null : (<>
            {counterpart ? (
              <button type="button" className="wave-tool" data-tool="compare" aria-pressed={comparing} title={fill(comparing ? S.overlay.compareOff : S.overlay.compareOn, { run: runLabel(counterpart) })} onClick={compare}>
                {S.overlay.compare}
              </button>
            ) : null}
            <Menu
              label={S.measure.title} trigger={S.measure.title} align="start" triggerClassName="wave-tool" testId="wave-measure"
              entries={measurements.map((id) => {
                const command = commandById(id)!, can = command.enabled(host);
                return { id, label: command.title, disabled: !can.ok, ...(can.ok ? {} : { reason: can.reason ?? "" }), onSelect: () => runTool(command) };
              })}
            />
          </>)}
        />
      )}
      <div className="wave-body wave-analog-body">{body}</div>
      {ready && !tooSmall ? (
        <div className="wave-statusbar">
          <div className="wave-cursor-bar">
            <b className="wave-cursor-text">{delta ? fill(S.analog.cursorPair, { a: formatSI(state.cursors.a!, state.xUnit, 6), b: formatSI(state.cursors.b!, state.xUnit, 6) }) : fill(S.cursor, { time: cursorText })}</b>
            {barPairs.slice(0, PAIRS).map((pair) => <span key={pair.label} className="wave-pair">{pair.label} = {pair.value}</span>)}
            {barPairs.length > PAIRS ? <span className="wave-pair">{fill(S.moreValues, { n: barPairs.length - PAIRS })}</span> : null}
          </div>
          <span className="wave-status">{fill(S.analog.shownCount, { k: shown, n: state.traces.length })}</span>
          {hiddenPoints > 0 ? <span className="wave-chip" role="status" data-chip="log-hidden">{fill(S.analog.logHidden, { n: hiddenPoints })}</span> : null}
          {signLane ? <button type="button" className="wave-tool" data-chip="plot-abs" onClick={() => store.dispatch(analogActions.plotAbs(signLane.id, true))}>{S.analog.cmd.plotAbs}</button> : null}
          {phaseNote ? <span className="wave-chip" role="status" data-chip="phase-limit">{phaseNote}</span> : null}
          <IssueChips chips={chips} />
          <span className="wave-message" role="status">{message}</span>
          <span className="wave-sr-only">{plural(shown, S.analog.trace, S.analog.traces)}</span>
          <LiveRegion time={cursorText} values={pairs} />
        </div>
      ) : null}
      {sheetOpen ? <ShortcutSheet open commands={COMMANDS_FOR_SHEET} pointerMap={S.analog.pointerMap} onClose={() => setSheetOpen(false)} /> : null}
    </section>
  );
}
