/**
 * The analog document with the parts W6 adds (docs/WAVEFORM_V2.md PER-01, PER-02, EXP-01, EXP-03, EXP-04, INT-03): saved
 * views and session memory, the exports and the handle. The document keeps drawing and handling input; this component owns
 * the store it uses, so a view is read and written through the state. The data is parsed again, once per input, only when
 * an export asks for it.
 */
import { useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { analogCsv, MAX_CSV_LINES, type CsvResult } from "../export/csv";
import { copyImage, copyText, downloadBlob, downloadCsv, exportName, valuesText } from "../export/files";
import { analogPng, type PngResult } from "../export/png";
import { inferTrace, joinPhase } from "../model/analog";
import type { AnalogModel, WaveInput, WaveViewState } from "../model/types";
import { isForcedColors, readFont, readPalette } from "../render/palette";
import { COMMANDS, commandById, commandsFor } from "../state/commands";
import type { CommandHost, FilesHost } from "../state/commands/types";
import { describeKey } from "../state/keymap";
import { matchView, serializeView, validateViewState } from "../state/persist";
import type { ViewChip } from "../state/session";
import { analogActions, shownTraces } from "../state/slices/analog";
import { measureActions } from "../state/slices/analog-measure";
import { createWaveStore, useWaveSelector, type WaveStore } from "../state/store";
import { AnalogDocument, type AnalogDocumentProps } from "../ui/analog";
import { withComputed } from "../ui/analog/expr/computed";
import { overlayCsv, runLabel, spelled, type OverlayCandidate } from "../ui/analog/overlay/runs";
import { PlotData, readAt } from "../ui/analog/plot";
import { FileTools, Notices } from "../ui/common";
import { S, fill } from "../ui/strings";
import { formatSI } from "../view/units";
import { currentBudget } from "../worker/cache";
import { openWave } from "../worker/engine";
import { ViewerBoundary } from "../ui/ViewerBoundary";
import { analogIdentity, analogKey, analogRestoreOf, analogSnapshot } from "./analog";
import { createViewPersistence, type ViewFileStore, type ViewPersistence } from "./persistence";
import type { WaveHandle } from "./useDigitalIntegration";

/** INT-03 for an analog document; its CSV may have to read the data first. */
export type AnalogWaveHandle = Omit<WaveHandle, "exportCsv"> & { exportCsv(range?: "view" | "all"): Promise<CsvResult> };

export interface AnalogIntegrationProps extends AnalogDocumentProps {
  /** Identifies the project: turns on session memory. */
  project?: string;
  /** Reads and writes `waveform-views/` in the project. */
  viewStore?: ViewFileStore | null;
  /** The artifact's path in its run, or a file's project path: the base of the view key (default: the source's key). */
  viewPath?: string;
  /** `"auto"` adds the analysis kind of the x column, a text adds that kind (`postlayout`, `mc`), null adds none. */
  analysis?: string | null;
  /** The testbench the run recorded: part of the view key, so benches that write the same file name keep their own view. */
  bench?: string | null;
  /** The name that this bench had in the view key before. */
  formerBench?: string | null;
  onStatus?: (status: { title: string; subtitle: string }) => void;
  onViewChange?: (view: WaveViewState) => void;
  ref?: React.Ref<AnalogWaveHandle>;
}

/** The phase file of an AC result is read after the first draw. Its rows count as missing when they are not there after this time. */
const PHASE_WAIT_MS = 10_000;

const FILE_COMMAND = /^(export\.|view\.(save|revert)$)/;

type WaveSession = ReturnType<typeof openWave>;

/** The model of one input, read through the same engine the document uses. */
function readModel(input: WaveInput, engine: Parameters<typeof openWave>[2], sessions: WaveSession[]): Promise<AnalogModel> {
  return new Promise((resolve, reject) => {
    // An export reads the shown file again for a moment: it is not held back by the copy on screen.
    const session = openWave(input, { maxModelBytes: engine?.budgetBytes?.() ?? currentBudget() }, engine);
    sessions.push(session);
    session.subscribe((event) => {
      if (event.type === "done") { if (event.model.kind === "analog") resolve(event.model); else reject(new Error(S.export.noRows)); }
      else if (event.type === "error") reject(new Error(event.message));
      else if (event.type === "limit") reject(new Error(event.reason));
    });
  });
}

const sliced = (model: AnalogModel, from: number, to: number): AnalogModel => {
  const kept: number[] = [];
  for (let i = 0; i < model.x.length; i++) if (model.x[i]! >= from && model.x[i]! <= to) kept.push(i);
  return { ...model, x: Float64Array.from(kept, (i) => model.x[i]!), traces: model.traces.map((t) => ({ ...t, y: Float64Array.from(kept, (i) => t.y[i]!) })) };
};

export function AnalogIntegration(props: AnalogIntegrationProps) {
  return (
    <ViewerBoundary subject={props.src?.url ?? props.source?.slice(0, 200) ?? ""} onShowRaw={props.onShowRaw}>
      <IntegratedPlot {...props} />
    </ViewerBoundary>
  );
}

function IntegratedPlot(props: AnalogIntegrationProps) {
  const { project, viewStore, viewPath, analysis = "auto", bench = null, formerBench = null, onStatus: _status, onViewChange: _change, ref, ...doc } = props;
  const own = useMemo<WaveStore>(() => createWaveStore("analog"), []);
  const store = doc.env?.store ?? own;
  const env = useMemo(() => ({ ...doc.env, store }), [doc.env, store]);
  const name = doc.src?.name ?? doc.sourceName ?? "waveforms.csv";
  const path = viewPath ?? doc.src?.key ?? name;
  const rootRef = useRef<HTMLDivElement>(null);
  const [opened, setOpened] = useState(false);
  const [chip, setChip] = useState<ViewChip | null>(null);
  const [missing, setMissing] = useState<string[]>([]);
  const [dirty, setDirty] = useState(false);
  const [caption, setCaption] = useState(true);
  const [message, announce] = useState("");
  const live = useRef(props);
  live.current = props;
  const view = useRef<{ key: string; identity: ReturnType<typeof analogIdentity>; session: ViewPersistence | null } | null>(null);
  const listeners = useRef(new Set<(state: WaveViewState) => void>());
  const phaseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** Names the rows of the saved view that this result does not have; the rows of a phase file that is still on its way get their time. */
  const nameMissing = (saved: WaveViewState): void => {
    if (phaseTimer.current !== null) clearTimeout(phaseTimer.current);
    phaseTimer.current = null;
    if (!view.current) return;
    const { analog, measure } = store.getState();
    view.current.identity = analogIdentity(analog, new Set(measure.exprs.map((e) => e.name)));
    const gone = matchView(saved, view.current.identity).missing;
    const coming = live.current.companions?.some((c) => /(^|[\\/])phase\.csv$/i.test(c.name)) && !analog.traces.some((t) => t.role === "phase") ? gone.filter((n) => inferTrace(n).role === "phase") : [];
    setMissing(gone.filter((n) => !coming.includes(n)));
    if (coming.length > 0) phaseTimer.current = setTimeout(() => {
      const here = new Set(store.getState().analog.traces.map((t) => t.name));
      setMissing((last) => [...last, ...coming.filter((n) => !here.has(n))]);
    }, PHASE_WAIT_MS);
  };

  const snapshot = (): WaveViewState => analogSnapshot(store.getState(), view.current!.key, view.current!.identity);

  /** Computed traces first (the document derives them), then the lanes that use them; `done` runs once. */
  const apply = (saved: WaveViewState, done: () => void): (() => void) => {
    const kept = new Map((saved.exprs ?? []).map((e) => [e.name, e.expr]));
    for (const e of store.getState().measure.exprs) if (kept.get(e.name) !== e.expr) store.dispatch(measureActions.removeExpr(e.name));
    for (const expr of saved.exprs ?? []) store.dispatch(measureActions.addExpr(expr));
    const wanted = (saved.exprs ?? []).map((e) => e.name);
    const present = (): boolean => { const names = new Set(store.getState().analog.traces.map((t) => t.name)); return wanted.every((n) => names.has(n)); };
    let finished = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stop = (): void => undefined;
    const cancel = (): void => { finished = true; stop(); if (timer !== null) clearTimeout(timer); };
    const finish = (): void => {
      if (finished) return;
      cancel();
      store.dispatch(analogActions.restore(analogRestoreOf(saved)));
      const runs = saved.runs;
      store.dispatch(measureActions.setRuns(runs?.files.map((file) => file.key) ?? []));
      for (const file of runs?.files ?? []) if (!file.visible) store.dispatch(measureActions.runVisible(file.key, false));
      store.dispatch(measureActions.colourBy(!runs ? "auto" : runs.colourBy === "corner" ? "run" : runs.colourBy));
      nameMissing(saved);
      done();
    };
    if (present()) finish();
    else { stop = store.subscribe(() => { if (present()) finish(); }); timer = setTimeout(finish, 1000); }
    return cancel;
  };

  const inputKey = doc.src ? `${doc.src.url}|${doc.src.key}` : `${doc.source?.length ?? 0}:${doc.source?.slice(0, 64) ?? ""}:${doc.source?.slice(-64) ?? ""}`;

  // Once per view: open it when the first model arrives, then remember every change. A re-run reloads in place (the
  // document keeps the view), and the traces that are gone are named.
  useEffect(() => {
    let cancelled = false, started = false, tracking = false;
    let cancelApply = (): void => undefined;
    let last: unknown[] = [];
    let traces: readonly { name: string }[] = [];
    let session: ViewPersistence | null = null;
    // While the saved view is read: the view as loading has left it, and whether the person has changed anything since.
    let reading: WaveViewState | null = null, touched = false;
    view.current = null;
    setOpened(false); setChip(null); setMissing([]); setDirty(false);
    const parts = (): unknown[] => { const s = store.getState(); return [s.analog.edits.present, s.analog.zoom.present, s.analog.cursors, s.measure.exprs, s.measure.runs, s.measure.colourBy, s.layout]; };
    const computed = (): Set<string> => new Set(store.getState().measure.exprs.map((e) => e.name));
    // `shown`: the view as it was when the read began, when there is no saved view to put over it.
    const begin = (shown?: WaveViewState): void => {
      if (cancelled) return;
      const before = shown ?? snapshot();
      session?.baseline(before);
      last = parts(); traces = store.getState().analog.traces; tracking = true;
      if (shown && serializeView(shown) !== serializeView(snapshot())) session?.changed(snapshot);
      setOpened(true);
      const { axis, xUnit } = store.getState().analog;
      live.current.onStatus?.({ title: name, subtitle: `${formatSI(axis.bounds.start, xUnit)} to ${formatSI(axis.bounds.end, xUnit)}` });
    };
    const step = (): void => {
      const state = store.getState();
      if (state.analog.traces.length === 0) return;
      if (!started) {
        started = true;
        const key = analogKey(path, analysis, state.analog.xName, bench);
        const former = (bench === null ? [] : formerBench === null || formerBench === bench ? [null] : [formerBench, null]).map((name) => analogKey(path, analysis, state.analog.xName, name));
        const identity = analogIdentity(state.analog, computed());
        if (project !== undefined || viewStore) session = createViewPersistence({ key, formerKey: former, ...(project === undefined ? {} : { project }), files: viewStore ?? null, onDirty: setDirty });
        view.current = { key, identity, session };
        // The traces are on screen while the saved view is read: what the person changes then is a change like any other.
        reading = snapshot();
        last = parts(); traces = state.analog.traces;
        void (session ? session.open(identity) : Promise.resolve({ state: null, chip: null })).then((chosen) => {
          if (cancelled) return;
          setChip(chosen.chip);
          const shown = reading!;
          reading = null;
          if (chosen.state) cancelApply = apply(chosen.state, () => begin()); else begin(shown);
        });
        return;
      }
      if (!tracking) {
        if (!reading) return;
        // Traces and lanes that loading adds (phase.csv of an AC result) are not the person's change.
        const next = parts();
        if (state.analog.traces !== traces) {
          traces = state.analog.traces;
          view.current!.identity = analogIdentity(state.analog, computed());
          if (!touched) reading = snapshot();
        } else if (next.some((value, i) => value !== last[i])) touched = true;
        last = next;
        return;
      }
      if (state.analog.traces !== traces) {
        const now = new Set(state.analog.traces.map((t) => t.name)), derived = computed();
        const gone = traces.map((t) => t.name).filter((n) => !now.has(n) && !derived.has(n));
        traces = state.analog.traces;
        view.current!.identity = analogIdentity(state.analog, derived);
        if (gone.length > 0) setMissing(gone);
        else setMissing((last) => (last.some((n) => now.has(n)) ? last.filter((n) => !now.has(n)) : last));
      }
      const next = parts();
      if (next.every((value, i) => value === last[i])) return;
      last = next;
      session?.changed(snapshot);
      if (live.current.onViewChange || listeners.current.size > 0) {
        const changed = snapshot();
        live.current.onViewChange?.(changed);
        for (const listener of listeners.current) listener(changed);
      }
    };
    const unsubscribe = store.subscribe(step);
    step();
    return () => { cancelled = true; cancelApply(); if (phaseTimer.current !== null) clearTimeout(phaseTimer.current); unsubscribe(); if (tracking) session?.flush(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per view
  }, [store, path, analysis, bench, formerBench, project]);

  // The exports read the data of this input once; overlay runs are read for each export and let go again.
  const data = useRef<{ key: string; main: Promise<AnalogModel>; sessions: WaveSession[] } | null>(null);
  const release = (): void => { for (const session of data.current?.sessions ?? []) session.dispose(); data.current = null; };
  useEffect(() => release, []);
  const withPhase = async (input: WaveInput, phase: WaveInput | undefined, sessions: WaveSession[]): Promise<AnalogModel> => {
    const main = await readModel(input, live.current.env?.engine, sessions);
    if (!phase || main.analysis !== "ac") return main;
    return joinPhase(main, await readModel(phase, live.current.env?.engine, sessions)).model;
  };
  const shownModel = async (): Promise<AnalogModel> => {
    if (data.current?.key !== inputKey) {
      release();
      const sessions: WaveSession[] = [];
      const input: WaveInput = doc.src ?? { text: doc.source ?? "", name, key: name };
      const phase = doc.companions?.find((c) => /(^|[\\/])phase\.csv$/i.test(c.name));
      const phaseInput = phase?.src ?? (phase?.source === undefined ? undefined : { text: phase.source, name: phase.name, key: phase.name });
      const entry = { key: inputKey, sessions, main: withPhase(input, phaseInput, sessions) };
      data.current = entry;
      // A read that failed is tried again by the next export; what it did open no longer counts against the memory budget.
      entry.main.catch(() => { for (const session of sessions) session.dispose(); if (data.current === entry) data.current = null; });
    }
    const main = await data.current!.main;
    const model = doc.stimulus ? { ...main, stimulus: doc.stimulus } : main;
    return withComputed(model, store.getState().measure.exprs).model;
  };

  const csv = async (range: "view" | "all"): Promise<CsvResult> => {
    if (!view.current) return { ok: false, message: S.export.noRows };
    const { analog, measure } = store.getState();
    const { from, to } = range === "view" ? analog.zoom.present.x : { from: -Infinity, to: Infinity };
    const model = await shownModel();
    const shown = shownTraces(analog).map((t) => t.name);
    const runs = measure.runs.flatMap((run): OverlayCandidate[] => (run.visible ? (live.current.overlayCandidates ?? []).filter((c) => c.src.key === run.key) : []));
    if (runs.length === 0) return analogCsv({ model, traces: shown, from, to });
    // EXP-03: overlays are written as `run,x,trace,value`.
    const sessions: WaveSession[] = [];
    try {
      const reads = runs.map(async (run) => ({ label: runLabel(run), model: withComputed(spelled(await withPhase(run.src, run.phase, sessions), model), measure.exprs).model }));
      // Every read has ended before any of them is let go, also when one fails.
      await Promise.allSettled(reads);
      const others = await Promise.all(reads);
      const all = [{ label: doc.runName ?? runLabel({ label: name, src: { text: "", name, key: name } }), model }, ...others].map((run) => ({ label: run.label, model: sliced(run.model, from, to) }));
      const lines = all.reduce((n, run) => n + run.model.x.length * shown.filter((s) => run.model.traces.some((t) => t.name === s)).length, 0);
      return lines > MAX_CSV_LINES ? { ok: false, message: S.export.tooMany } : { ok: true, parts: [overlayCsv(all, shown)], lines };
    } finally {
      // The text is built: the runs' models, and their share of the memory budget, are released.
      for (const session of sessions) session.dispose();
    }
  };

  const image = async (withCaption = caption): Promise<PngResult> => {
    const root = rootRef.current;
    if (!view.current || !root) throw new Error(S.export.noRows);
    const model = await shownModel();
    const { analog } = store.getState();
    const style = getComputedStyle(root.querySelector<HTMLElement>(".wave-doc") ?? root);
    const plot = root.querySelector<HTMLElement>(".wave-plot"), legend = root.querySelector<HTMLElement>(".wave-legend");
    const x = analog.zoom.present.x;
    return analogPng({
      data: new PlotData(model), state: analog, plotWidth: plot?.clientWidth || 640, plotHeight: plot?.clientHeight || 320, legendWidth: legend?.clientWidth || 200,
      palette: readPalette(style), font: readFont(style), forcedColors: isForcedColors(),
      caption: withCaption ? fill(S.export.captionAnalog, { name, x: analog.xName, from: formatSI(x.from, analog.xUnit), to: formatSI(x.to, analog.xUnit) }) : null,
    });
  };

  const failed = (error: unknown): void => announce(fill(S.export.failed, { reason: error instanceof Error ? error.message : String(error) }));
  const files: FilesHost = {
    canSave: view.current?.session?.canSave === true,
    ready: opened,
    save: () => {
      const session = view.current?.session;
      if (!session) return;
      void session.save(snapshot()).then((result) => { announce(result.ok ? fill(S.view.saved, { path: session.path }) : result.message); if (result.ok) setChip(null); });
    },
    revert: () => {
      const at = view.current;
      if (!at?.session) return;
      const session = at.session;
      void session.revert(at.identity).then((chosen) => {
        setChip(chosen.chip);
        if (chosen.state) { apply(chosen.state, () => { session.forget(); announce(S.view.reverted); }); return; }
        const { analog, measure } = store.getState();
        const computed = new Set(measure.exprs.map((e) => e.name));
        for (const expr of measure.exprs) store.dispatch(measureActions.removeExpr(expr.name));
        store.dispatch(measureActions.setRuns([]));
        store.dispatch(measureActions.colourBy("auto"));
        store.dispatch(analogActions.ready({ traces: analog.traces.filter((t) => !computed.has(t.name)), axis: analog.axis, xName: analog.xName, xUnit: analog.xUnit }));
        setMissing([]);
        session.forget();
        announce(S.view.revertedDefault);
      });
    },
    exportImage: () => {
      void image().then((png) => { downloadBlob(exportName(name, "png"), png.blob); announce(png.cut ? S.export.cut : fill(S.export.saved, { name: exportName(name, "png") })); }).catch(failed);
    },
    copyImage: () => {
      let cut = false;
      void copyImage(image().then((png) => { cut = png.cut; return png.blob; })).then((ok) => announce(!ok ? S.export.copyFailed : cut ? S.export.cut : S.export.copied));
    },
    exportCsv: (range) => {
      void csv(range).then((result) => {
        if (!result.ok) { announce(result.message); return; }
        downloadCsv(exportName(name, "csv"), result.parts);
        announce(fill(S.export.saved, { name: exportName(name, "csv") }));
      }).catch(failed);
    },
    copyValues: () => {
      void shownModel().then(async (model) => {
        const { analog } = store.getState();
        const a = analog.cursors.a ?? analog.cursors.b, b = analog.cursors.a === null ? null : analog.cursors.b;
        if (a === null) { announce(S.export.noRows); return; }
        const plot = new PlotData(model);
        const rows = shownTraces(analog).map((trace) => ({
          name: trace.name,
          at: (x: number) => ({ text: String(Number(readAt(plot, trace.name, { mode: "lin", abs: false }, analog.edits.present.xScale, x).value.toPrecision(12))), numeric: true }),
        }));
        const ok = await copyText(valuesText(rows, a, b, (x) => formatSI(x, analog.xUnit), analog.xName));
        announce(ok ? S.export.valuesCopied : S.export.valuesFailed);
      }).catch(failed);
    },
  };
  // The file commands read the state and the file host only; Copy values follows the cursors.
  useWaveSelector(store, (s) => s.analog.cursors);
  const host = { mode: "analog", files, state: store.getState() } as unknown as CommandHost;

  useImperativeHandle(ref, (): AnalogWaveHandle => ({
    getState: () => (view.current && opened ? snapshot() : null),
    setState(value) {
      const at = view.current;
      const saved = validateViewState(value).state;
      if (!at || !saved || !matchView(saved, at.identity).ok) return false;
      apply(saved, () => undefined);
      return true;
    },
    getViewport: () => {
      if (!view.current) return null;
      const { x } = store.getState().analog.zoom.present;
      return { from: String(x.from), to: String(x.to) };
    },
    setViewport({ from, to }) {
      const range = { from: Number(from), to: Number(to) };
      if (Number.isFinite(range.from) && Number.isFinite(range.to) && range.to > range.from) store.dispatch(analogActions.view(range));
    },
    onViewChange(listener) { listeners.current.add(listener); return () => { listeners.current.delete(listener); }; },
    focus: () => { (rootRef.current?.querySelector<HTMLElement>('[role="slider"]') ?? rootRef.current?.querySelector<HTMLElement>(".wave-doc"))?.focus(); },
    addSignals(paths) {
      const known = new Set(store.getState().analog.traces.map((t) => t.name));
      for (const trace of paths) if (known.has(trace)) store.dispatch(analogActions.toggle(trace, true));
      return paths.filter((trace) => !known.has(trace));
    },
    commands: () => commandsFor("analog", COMMANDS).filter((command) => FILE_COMMAND.test(command.id)).map((command) => {
      const state = command.enabled(host), first = command.keys[0];
      return { id: command.id, title: command.title, enabled: state.ok, ...(first ? { key: describeKey(first) } : {}), ...(state.reason ? { reason: state.reason } : {}) };
    }),
    runCommand(id) {
      const command = FILE_COMMAND.test(id) ? commandById(id) : undefined;
      if (!command || !command.enabled(host).ok) return false;
      command.run(host);
      return true;
    },
    exportImage: (options) => image(options?.caption ?? true).then((png) => png.blob),
    exportCsv: (range = "view") => csv(range),
  }));

  const missingText = missing.length === 0 ? null : missing.length === 1 ? S.view.rowMissing : fill(S.view.rowsMissing, { n: missing.length });
  const tools = { caption, toggleCaption: () => setCaption((on) => !on), follow: false, toggleFollow: () => undefined, dirty };
  return (
    <div ref={rootRef} className="wave-root wave-analog-host">
      <div className="wave-analog-files" role="group" aria-label={S.export.toolbar}>
        <FileTools integration={tools} host={host} run={(command) => command.run(host)} canProbe={false} />
      </div>
      <Notices integration={{ banner: null, dismissBanner: () => undefined, chip, missing, missingText }} />
      <AnalogDocument {...doc} env={env} />
      <div className="wave-sr-only" role="status" aria-live="polite" aria-atomic="true">{message}</div>
    </div>
  );
}
