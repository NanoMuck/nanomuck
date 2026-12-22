import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { Download, FileText, Maximize2, Minus, Plus } from "lucide-react";
import {
  KEY_ZOOM, MAX_FILE_BYTES, buildModel, cellAt, computeStats, describeHit, describeStats, downloadName, drawRaster, eventsToCsv, fitRange,
  formatCount, formatRate, formatSteps, headerOf, hitTest, keyAction, layoutOf, limitsFor, panPixels, panRange, parseEventCsv,
  preferredHeight, readPalette, rowAt, statsToCsv, tableNotes, xToStep, zoomRange,
} from "../ide/spikeRaster";
import type {
  CellInfo, DrawSummary, EventKind, HitInfo, ParseIssue, RangeLimits, RasterLayout, RasterModel, RasterPalette, RasterStats,
  StepRange, ViewAction,
} from "../ide/spikeRaster";
import "./spikeRaster.css";

// The spike raster / event-trace viewer: draws the rows of a bench's spikes.csv ("step,neuron") and,
// optionally, inputs.csv ("step,address") on a canvas, with per-neuron statistics beside it. The rules
// (parsing, statistics, binning, view maths, drawing, hit testing) live in ide/spikeRaster.ts; this file is
// the browser side. It never invents an event: an empty file says so, a malformed one is rejected with the
// line numbers, and what it shows is exactly what the file holds.

/** Loads the text of a CSV file; the signal aborts when the viewer no longer needs the answer. */
export type TextLoader = (signal: AbortSignal) => Promise<string>;
/**
 * Where a CSV comes from: its text, a url the viewer fetches itself, or a function that returns the text
 * (memoise it, or prefer a url: a new function on every render loads the file again every time).
 */
export type TextSource = string | { url: string } | TextLoader;

export interface SpikeRasterViewerProps {
  /** The spike events: CSV text with a "step,neuron" header line, or where to load it. */
  spikes: TextSource;
  /** Optional input events ("step,address"), drawn in a band above the neurons. */
  inputs?: TextSource;
  /** Heading and download name; defaults to "Spike raster". */
  title?: string;
  /** Neurons in the network (from the design's parameters): silent neurons then get a row of their own. */
  neurons?: number;
  /** Input addresses of the design: rows of the input band. */
  addresses?: number;
  /** Length of the run in steps (from the bench's result): makes every rate exact. */
  steps?: number;
  /** Where the data came from, for example "tb/lif_array_tb.sv, run 3f2a"; shown as the source. */
  provenance?: string;
  /** Overrides of the canvas colours (any CSS colour); default: the theme, through the --sr-* variables of spikeRaster.css. */
  palette?: Partial<RasterPalette>;
  /** Rows loaded per file (default and ceiling 2,000,000). */
  maxEvents?: number;
  /**
   * Adds a "Raw CSV" button to the toolbar, and "Open the file as text" to the message about a malformed spike file,
   * that call this, so the host can open the spike file as plain text (for example in the editor). Without it there is no button.
   */
  onOpenRaw?: () => void;
}

const FALLBACK_SIZE = { width: 640, height: 400 };
const HINT = "Scroll to zoom, drag to pan, double-click to fit. With the raster focused: + and - zoom, left and right arrows pan, 0 fits. Click a neuron number to highlight its row.";
const PAGE = 100;
const MORE = 500;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const plural = (count: number, word: string, many = `${word}s`) => (count === 1 ? word : many);

function formatBytes(bytes: number): string {
  return bytes >= 1024 ** 2 ? `${(bytes / 1024 ** 2).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

async function fetchText(url: string, signal: AbortSignal): Promise<string> {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}`.trim());
  const size = Number(response.headers.get("content-length") ?? "0");
  if (size > MAX_FILE_BYTES) throw new Error(`The file is ${formatBytes(size)}; the viewer reads at most ${formatBytes(MAX_FILE_BYTES)}. Filter it first (for example, keep a range of steps).`);
  return response.text();
}

type Loaded = { status: "loading" } | { status: "ready"; text: string } | { status: "error"; message: string };

/** The text behind a source: immediate for a string, loaded (and cancelled on change or unmount) otherwise. null without a source. */
function useTextSource(source: TextSource | undefined, attempt: number): Loaded | null {
  const [state, setState] = useState<{ key: unknown; attempt: number; value: Loaded } | null>(null);
  const key: unknown = source === undefined || typeof source === "string" ? null : typeof source === "function" ? source : source.url;
  useEffect(() => {
    if (key === null || source === undefined || typeof source === "string") return;
    let alive = true;
    const controller = new AbortController();
    const settle = (value: Loaded) => { if (alive) setState({ key, attempt, value }); };
    let pending: Promise<string>;
    try { pending = typeof source === "function" ? source(controller.signal) : fetchText(source.url, controller.signal); }
    catch (error) { pending = Promise.reject(error); }
    Promise.resolve(pending).then(
      (text) => settle({ status: "ready", text: String(text ?? "") }),
      (error: unknown) => settle({ status: "error", message: messageOf(error) }),
    );
    return () => { alive = false; controller.abort(); };
    // Only the key (a function's identity, or a url) restarts the load; a new object around the same url does not.
  }, [key, attempt]); // eslint-disable-line react-hooks/exhaustive-deps
  if (source === undefined) return null;
  if (typeof source === "string") return { status: "ready", text: source };
  return state && state.key === key && state.attempt === attempt ? state.value : { status: "loading" };
}

function saveText(text: string, name: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function sameHit(a: HitInfo | null, b: HitInfo | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.kind === b.kind && a.index === b.index && Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5;
}

function sameSummary(a: DrawSummary | null, b: DrawSummary): boolean {
  return !!a && a.layout === b.layout && a.spikesInView === b.spikesInView && a.inputsInView === b.inputsInView
    && a.spikeMode === b.spikeMode && a.inputMode === b.inputMode && a.spikeCellSteps === b.spikeCellSteps
    && a.inputCellSteps === b.inputCellSteps && a.ticksDrawn === b.ticksDrawn && a.cellsDrawn === b.cellsDrawn
    && a.inputTicksDrawn === b.inputTicksDrawn && a.inputCellsDrawn === b.inputCellsDrawn;
}

// --- pieces -----------------------------------------------------------------------------------

/** A file that could not be read: what is wrong, on which lines, and how to fix it. */
function ParseFailure({ label, kind, issues, more, onOpenRaw }: { label: string; kind: EventKind; issues: ParseIssue[]; more: boolean; onOpenRaw?: () => void }) {
  return (
    <div className="sr-banner sr-bad" role="alert">
      <strong>{label} could not be read.</strong>
      <span>
        {issues.length === 1 ? "One row is malformed" : `${issues.length}${more ? " or more" : ""} rows are malformed`}. The viewer never skips a row, so nothing from this file is drawn.
        Fix the {plural(issues.length, "line")} below (each row is two whole numbers, like 12,3, under the header {headerOf(kind)}) or run the bench again.
      </span>
      <ul className="sr-issues">
        {issues.map((issue) => <li key={issue.line}>Line {issue.line}: {issue.message} <code>{issue.text}</code></li>)}
      </ul>
      {more && <span>Only the first {issues.length} problems are listed; the rest of the file was not checked.</span>}
      {onOpenRaw && <button type="button" title="Open the file as plain text to see the lines named above" onClick={onOpenRaw}><FileText size={13} aria-hidden="true" /> Open the file as text</button>}
    </div>
  );
}

function LoadFailure({ label, message, onRetry }: { label: string; message: string; onRetry: () => void }) {
  return (
    <div className="sr-banner sr-bad" role="alert">
      <strong>{label} could not be loaded.</strong>
      <span>{message}</span>
      <span>Check that the run finished and wrote the file, then retry.</span>
      <button type="button" onClick={onRetry}>Retry</button>
    </div>
  );
}

function EmptyMessage({ hasHeader }: { hasHeader: boolean }) {
  return (
    <div className="sr-message" role="status">
      {hasHeader ? (
        <>
          <strong>No spikes in this file</strong>
          <p>The spike file has its header line and no rows, so there is nothing to draw: the network did not fire in this run. Common reasons are an input too weak to reach the firing threshold, a run too short for any neuron to get there, or a bench that stopped early.</p>
          <p>Try a stronger or longer input, or read the simulation log for errors.</p>
        </>
      ) : (
        <>
          <strong>The spike file is empty</strong>
          <p>It has no content at all, not even the header line {headerOf("spikes")}, so the bench most likely stopped before it wrote the file.</p>
          <p>Run the simulation again and read the log for the error.</p>
        </>
      )}
    </div>
  );
}

type SortOrder = "neuron" | "most" | "fewest";

/** One row per neuron: the table behind the picture, for the keyboard, for screen readers and for exact numbers. */
const StatsTable = memo(function StatsTable({ stats, selected, onSelect, onDownload }: {
  stats: RasterStats; selected: number | null; onSelect: (neuron: number) => void; onDownload: () => void;
}) {
  const [order, setOrder] = useState<SortOrder>("neuron");
  const [limit, setLimit] = useState(PAGE);
  const rows = useMemo(() => {
    if (order === "neuron") return stats.perNeuron;
    const sorted = [...stats.perNeuron];
    sorted.sort((a, b) => (order === "most" ? b.count - a.count : a.count - b.count) || a.neuron - b.neuron);
    return sorted;
  }, [stats, order]);
  const shown = rows.slice(0, limit);
  const na = (title: string) => <td className="sr-na" title={title}>n/a</td>;
  return (
    <>
      <div className="sr-table-tools">
        <label>Sort by
          <select value={order} onChange={(event) => setOrder(event.target.value as SortOrder)}>
            <option value="neuron">Neuron number</option>
            <option value="most">Most spikes first</option>
            <option value="fewest">Fewest spikes first</option>
          </select>
        </label>
        <button type="button" onClick={onDownload}><Download size={13} aria-hidden="true" /> Statistics CSV</button>
      </div>
      <div className="sr-table-wrap" role="region" aria-label="Per-neuron statistics, scrollable" tabIndex={0}>
        <table className="sr-table" aria-label="Per-neuron statistics">
          <thead>
            <tr>
              <th scope="col" style={{ textAlign: "left" }}>Neuron</th>
              <th scope="col">Spikes</th>
              <th scope="col" title="Spikes divided by the number of steps in the observation window">Rate (per step)</th>
              <th scope="col" title="Inter-spike interval: steps between two consecutive spikes of one neuron">ISI min</th>
              <th scope="col" title="Inter-spike interval: steps between two consecutive spikes of one neuron">ISI mean</th>
              <th scope="col" title="Inter-spike interval: steps between two consecutive spikes of one neuron">ISI max</th>
              <th scope="col">First step</th>
              <th scope="col">Last step</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((row) => (
              <tr key={row.neuron} className={selected === row.neuron ? "sr-selected" : undefined}>
                <th scope="row">
                  <button type="button" aria-pressed={selected === row.neuron} aria-label={`Neuron ${row.neuron}`} title={`Highlight neuron ${row.neuron}'s row in the raster`} onClick={() => onSelect(row.neuron)}>{row.neuron}</button>
                </th>
                <td>{formatCount(row.count)}</td>
                <td>{formatRate(row.rate)}</td>
                {row.isi ? <><td>{formatSteps(row.isi.min)}</td><td>{formatSteps(row.isi.mean)}</td><td>{formatSteps(row.isi.max)}</td></> : <>{na("Needs at least two spikes")}{na("Needs at least two spikes")}{na("Needs at least two spikes")}</>}
                {row.first === null ? na("This neuron has no spikes") : <td>{formatCount(row.first)}</td>}
                {row.last === null ? na("This neuron has no spikes") : <td>{formatCount(row.last)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > shown.length && (
        <p className="sr-legend">
          Showing {formatCount(shown.length)} of {formatCount(rows.length)} neurons.{" "}
          <button type="button" onClick={() => setLimit((current) => current + MORE)}>Show {formatCount(Math.min(MORE, rows.length - shown.length))} more</button>
        </p>
      )}
      <p className="sr-legend">
        ISI (inter-spike interval) is the number of steps between two consecutive spikes of one neuron, so a neuron needs at least two spikes to have one. Rate is spikes per step: the spike count divided by the {formatCount(stats.windowSteps)} steps of the observation window
        {stats.windowSource === "run" ? " (the run length given by the bench)." : " (from step 0 to the last event in the files; the run may have been longer, which would lower every rate)."}
      </p>
    </>
  );
});

// --- the viewer ---------------------------------------------------------------------------------

interface Live {
  model: RasterModel | null;
  limits: RangeLimits | null;
  range: StepRange | null;
  layout: RasterLayout | null;
  /** Pointer position in canvas pixels, or null when it is outside. */
  pointer: { x: number; y: number } | null;
  drag: { id: number; x: number; range: StepRange; moved: boolean } | null;
}

export function SpikeRasterViewer({ spikes, inputs, title, neurons, addresses, steps, provenance, palette, maxEvents, onOpenRaw }: SpikeRasterViewerProps) {
  const hintId = useId();
  const [spikeAttempt, setSpikeAttempt] = useState(0);
  const [inputAttempt, setInputAttempt] = useState(0);
  const spikeSource = useTextSource(spikes, spikeAttempt);
  const inputSource = useTextSource(inputs, inputAttempt);
  const spikeText = spikeSource?.status === "ready" ? spikeSource.text : null;
  const inputText = inputSource?.status === "ready" ? inputSource.text : null;
  const parsedSpikes = useMemo(() => (spikeText === null ? null : parseEventCsv(spikeText, "spikes", maxEvents)), [spikeText, maxEvents]);
  const parsedInputs = useMemo(() => (inputText === null ? null : parseEventCsv(inputText, "inputs", maxEvents)), [inputText, maxEvents]);
  const inputTable = parsedInputs?.ok ? parsedInputs.table : null;
  const model = useMemo(
    () => (parsedSpikes?.ok ? buildModel(parsedSpikes.table, { inputs: inputTable, neurons, addresses, steps }) : null),
    [parsedSpikes, inputTable, neurons, addresses, steps],
  );
  const stats = useMemo(() => (model ? computeStats(model) : null), [model]);
  const limits = useMemo(() => (model ? limitsFor(model) : null), [model]);
  const fit = useMemo(() => (limits ? fitRange(limits) : null), [limits]);

  const [view, setView] = useState<{ model: RasterModel; range: StepRange } | null>(null);
  const range = model && fit ? (view && view.model === model ? view.range : fit) : null;
  const [stageEl, setStageEl] = useState<HTMLDivElement | null>(null);
  const [canvasEl, setCanvasEl] = useState<HTMLCanvasElement | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0, dpr: 1 });
  const [hover, setHover] = useState<HitInfo | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [drawn, setDrawn] = useState<DrawSummary | null>(null);
  const [noCanvas, setNoCanvas] = useState(false);
  const [themeTick, setThemeTick] = useState(0);
  const [saved, setSaved] = useState("");

  const width = size.width || FALLBACK_SIZE.width;
  const height = size.height || FALLBACK_SIZE.height;
  const layout = useMemo(() => (model ? layoutOf(model, width, height) : null), [model, width, height]);

  // What the event handlers need, kept current without re-registering them.
  const liveRef = useRef<Live>({ model: null, limits: null, range: null, layout: null, pointer: null, drag: null });
  useLayoutEffect(() => {
    Object.assign(liveRef.current, { model, limits, range, layout });
  }, [model, limits, range, layout]);

  useEffect(() => { setSelected(null); setHover(null); setSaved(""); }, [model]);

  const commit = useCallback((next: StepRange) => {
    const live = liveRef.current;
    if (!live.model || !live.range || (next.start === live.range.start && next.end === live.range.end)) return;
    live.range = next;
    setView({ model: live.model, range: next });
    const point = live.pointer;
    const hit = !point || live.drag || !live.layout ? null : hitTest(live.model, next, live.layout, point.x, point.y);
    setHover((previous) => (sameHit(previous, hit) ? previous : hit));
  }, []);

  const perform = useCallback((action: ViewAction) => {
    const { limits: bounds, range: current } = liveRef.current;
    if (!bounds || !current) return;
    if (action.kind === "fit") commit(fitRange(bounds));
    else if (action.kind === "zoom") commit(zoomRange(current, (current.start + current.end) / 2, action.factor, bounds));
    else commit(panRange(current, action.fraction * (current.end - current.start), bounds));
  }, [commit]);

  const localPoint = useCallback((event: { clientX: number; clientY: number }) => {
    const rect = canvasEl?.getBoundingClientRect();
    return { x: event.clientX - (rect?.left ?? 0), y: event.clientY - (rect?.top ?? 0) };
  }, [canvasEl]);

  // The stage's size, followed as the tile is resized.
  useEffect(() => {
    if (!stageEl) return;
    const measure = () => {
      const rect = stageEl.getBoundingClientRect();
      const dpr = clamp(typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1, 1, 3);
      // A hidden tile measures 0: keep the last size until it is shown.
      setSize((previous) => {
        const nextWidth = rect.width > 0 ? Math.round(rect.width) : previous.width;
        const nextHeight = rect.height > 0 ? Math.round(rect.height) : previous.height;
        return nextWidth === previous.width && nextHeight === previous.height && dpr === previous.dpr ? previous : { width: nextWidth, height: nextHeight, dpr };
      });
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(stageEl);
    // Page zoom, or a move to a display with another pixel ratio, changes the ratio without resizing the stage.
    window.addEventListener("resize", measure);
    return () => { observer?.disconnect(); window.removeEventListener("resize", measure); };
  }, [stageEl]);

  // Colours are read at paint time, so the drawing follows the theme: repaint when it changes.
  useEffect(() => {
    if (typeof MutationObserver === "undefined" || typeof document === "undefined") return;
    const observer = new MutationObserver(() => setThemeTick((tick) => tick + 1));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-palette"] });
    return () => observer.disconnect();
  }, []);

  // The wheel needs a non-passive listener (a React handler could not stop the page from scrolling).
  useEffect(() => {
    if (!canvasEl) return;
    const onWheel = (event: WheelEvent) => {
      const { model: current, limits: bounds, range: visible, layout: lay } = liveRef.current;
      if (!current || !bounds || !visible || !lay) return;
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
      if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
        commit(panPixels(visible, -event.deltaX * unit, lay.plotWidth, bounds));
        return;
      }
      const factor = clamp(Math.exp(-event.deltaY * unit * 0.0015), 0.5, 2);
      const point = localPoint(event);
      commit(zoomRange(visible, xToStep(visible, lay.left, lay.plotWidth, clamp(point.x, lay.left, lay.right)), factor, bounds));
    };
    canvasEl.addEventListener("wheel", onWheel, { passive: false });
    return () => canvasEl.removeEventListener("wheel", onWheel);
  }, [canvasEl, commit, localPoint]);

  // Paint: on every change of data, view, size, hover, selection or theme.
  useEffect(() => {
    if (!canvasEl || !model || !range || !layout) return;
    const ctx = canvasEl.getContext("2d");
    if (!ctx) { setNoCanvas(true); return; }
    const wantWidth = Math.max(1, Math.round(width * size.dpr));
    const wantHeight = Math.max(1, Math.round(height * size.dpr));
    if (canvasEl.width !== wantWidth) canvasEl.width = wantWidth;
    if (canvasEl.height !== wantHeight) canvasEl.height = wantHeight;
    ctx.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
    const style = typeof getComputedStyle === "function" ? getComputedStyle(canvasEl) : null;
    const summary = drawRaster(ctx, model, range, {
      width, height, layout, palette: readPalette(style, palette), fontFamily: style?.fontFamily || undefined, hit: hover, neuron: selected,
    });
    setDrawn((previous) => (sameSummary(previous, summary) ? previous : summary));
  }, [canvasEl, model, range, layout, width, height, size.dpr, hover, selected, palette, themeTick]);

  // --- pointer and keyboard on the canvas ---
  const onKeyDown = (event: ReactKeyboardEvent<HTMLCanvasElement>) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const action = keyAction(event.key);
    if (!action) return;
    event.preventDefault();
    perform(action);
  };
  const onPointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0 && event.button !== 1) return;
    const live = liveRef.current;
    live.drag = live.range ? { id: event.pointerId, x: event.clientX, range: live.range, moved: false } : null;
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* not a real pointer: nothing to capture */ }
    event.currentTarget.dataset.dragging = "true";
    event.currentTarget.focus({ preventScroll: true });
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const live = liveRef.current;
    const point = localPoint(event);
    live.pointer = point;
    const drag = live.drag;
    if (drag && drag.id === event.pointerId && live.limits && live.layout) {
      const dx = event.clientX - drag.x;
      if (Math.abs(dx) > 3) drag.moved = true;
      if (drag.moved) {
        setHover(null); // no tooltip while the content is being carried along, even where the view cannot move
        commit(panPixels(drag.range, dx, live.layout.plotWidth, live.limits));
        return;
      }
    }
    const hit = !live.model || !live.range || !live.layout || live.drag?.moved ? null : hitTest(live.model, live.range, live.layout, point.x, point.y);
    setHover((previous) => (sameHit(previous, hit) ? previous : hit));
  };
  const onPointerEnd = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const live = liveRef.current;
    const drag = live.drag;
    if (!drag || drag.id !== event.pointerId) return;
    live.drag = null;
    delete event.currentTarget.dataset.dragging;
    try { event.currentTarget.releasePointerCapture(event.pointerId); } catch { /* already released */ }
    // A click (no drag) on a neuron's number highlights its row.
    if (event.type === "pointerup" && !drag.moved && event.button === 0 && live.layout && live.model) {
      const point = localPoint(event);
      const row = point.x < live.layout.left ? rowAt(live.layout.spikes, point.y) : null;
      if (row !== null && row < live.model.neurons) setSelected((current) => (current === row ? null : row));
    }
  };
  const onPointerLeave = () => {
    liveRef.current.pointer = null;
    setHover(null);
  };

  // --- derived text ---
  const name = title ?? "Spike raster";
  const spikeNotes = parsedSpikes?.ok ? tableNotes(parsedSpikes.table, "Spike file") : [];
  const inputNotes = inputTable ? tableNotes(inputTable, "Input file") : [];
  const notes = [...(model?.warnings ?? []), ...spikeNotes, ...inputNotes];
  const isEmpty = !!stats && stats.total === 0 && !(inputTable && inputTable.count > 0);
  const whole = !!(range && limits && range.start <= limits.start + 1e-9 && range.end >= limits.end - 1e-9);

  const fileBase = (title ?? "spikes").replace(/\.csv$/i, "");
  const download = (kind: EventKind) => {
    if (!model || !range) return;
    const table = kind === "spikes" ? model.spikes : model.inputs;
    if (!table) return;
    try {
      const text = eventsToCsv(table, whole ? null : range);
      const file = downloadName(kind === "spikes" ? fileBase : `${fileBase}-inputs`, range, whole);
      saveText(text, file);
      const count = text.split("\n").length - 2; // the header and the final empty piece are not events
      setSaved(`Saved ${file}: ${formatCount(count)} ${kind === "spikes" ? plural(count, "spike") : plural(count, "input event")}.`);
    } catch (error) { setSaved(`Could not save the file: ${messageOf(error)}`); }
  };
  const downloadStats = useCallback(() => {
    if (!stats) return;
    try {
      const file = `${downloadName(fileBase, null, true).replace(/\.csv$/, "")}-statistics.csv`;
      saveText(statsToCsv(stats), file);
      setSaved(`Saved ${file}: ${formatCount(stats.neurons)} ${plural(stats.neurons, "neuron")}.`);
    } catch (error) { setSaved(`Could not save the file: ${messageOf(error)}`); }
  }, [stats, fileBase]);
  const toggleNeuron = useCallback((neuron: number) => setSelected((current) => (current === neuron ? null : neuron)), []);

  const cellFor = (hit: HitInfo): CellInfo | null => {
    if (!model || !drawn) return null;
    if (hit.kind === "spike") return drawn.spikeCellSteps > 1 ? cellAt(model.byNeuron, hit.id, hit.step, drawn.spikeCellSteps) : null;
    return drawn.inputCellSteps > 1 && model.byAddress ? cellAt(model.byAddress, hit.id, hit.step, drawn.inputCellSteps) : null;
  };
  const tip = hover ? describeHit(hover, cellFor(hover)) : null;
  // The tooltip sits beside the event; where the right or bottom edge leaves no room it moves to the event's left or above it,
  // and it is never put outside the drawing. Its size is measured after it renders (before the browser paints).
  const tipRef = useRef<HTMLDivElement | null>(null);
  const tipKey = tip ? `${tip.heading}|${tip.lines.join("|")}` : "";
  useLayoutEffect(() => {
    const element = tipRef.current;
    if (!element || !hover) return;
    const gap = 12;
    const edge = 4;
    const boxWidth = element.offsetWidth;
    const boxHeight = element.offsetHeight;
    let left = hover.x + gap;
    let top = hover.y + gap;
    if (left + boxWidth > width - edge) left = hover.x - gap - boxWidth;
    if (top + boxHeight > height - edge) top = hover.y - gap - boxHeight;
    element.style.left = `${clamp(left, edge, Math.max(edge, width - boxWidth - edge))}px`;
    element.style.top = `${clamp(top, edge, Math.max(edge, height - boxHeight - edge))}px`;
  }, [hover, tipKey, width, height]);
  const firstVisible = range ? Math.max(0, Math.ceil(range.start)) : 0;
  const lastVisible = range ? Math.max(0, Math.ceil(range.end) - 1) : 0;
  const subject = title ? `Spike raster of ${title}` : "Spike raster";
  const canvasLabel = stats
    ? `${subject}: ${formatCount(stats.total)} ${plural(stats.total, "spike")} from ${formatCount(stats.active)} of ${formatCount(stats.neurons)} ${plural(stats.neurons, "neuron")} over ${formatCount(stats.windowSteps)} steps.`
    : `${subject}.`;
  const noun = (count: number) => plural(count, "spike");
  const hasHeader = parsedSpikes?.ok ? parsedSpikes.table.hasHeader : true;

  // --- states other than ready ---
  const shell = (children: ReactNode) => (
    <section className="sr-viewer" aria-label={title ? `Spike raster viewer: ${title}` : "Spike raster viewer"} aria-busy={spikeSource?.status === "loading"}>{children}</section>
  );
  if (!spikeSource) return shell(<div className="sr-message"><strong>No spike file given</strong><p>The viewer needs the text or the location of a spikes CSV with the header {headerOf("spikes")}.</p></div>);
  if (spikeSource.status === "loading") return shell(<div className="sr-message" role="status"><strong>Loading spike events…</strong><p>Reading {name}.</p></div>);
  if (spikeSource.status === "error") return shell(<LoadFailure label="The spike file" message={spikeSource.message} onRetry={() => setSpikeAttempt((count) => count + 1)} />);
  if (parsedSpikes && !parsedSpikes.ok) return shell(<ParseFailure label="The spike file" kind="spikes" issues={parsedSpikes.issues} more={parsedSpikes.more} onOpenRaw={onOpenRaw} />);
  if (!model || !stats || !limits || !range || !layout) return shell(null);
  if (isEmpty) return shell(<><EmptyMessage hasHeader={hasHeader} />{notes.length > 0 && <ul className="sr-notes">{notes.map((note) => <li key={note}>{note}</li>)}</ul>}</>);

  return shell(
    <>
      <div className="sr-toolbar" role="group" aria-label="Raster view controls">
        <strong className="sr-title">{name}</strong>
        <span className="sr-spacer" />
        <button type="button" aria-label="Zoom in" title="Zoom in (+)" onClick={() => perform({ kind: "zoom", factor: KEY_ZOOM })}><Plus size={13} aria-hidden="true" /></button>
        <button type="button" aria-label="Zoom out" title="Zoom out (-)" onClick={() => perform({ kind: "zoom", factor: 1 / KEY_ZOOM })}><Minus size={13} aria-hidden="true" /></button>
        <button type="button" aria-label="Fit the whole run in the window" title="Fit the whole run (0 or Home)" disabled={whole} onClick={() => perform({ kind: "fit" })}><Maximize2 size={13} aria-hidden="true" /> Fit</button>
        <button type="button" title={whole ? "Download every spike as step,neuron CSV" : `Download the spikes in the visible steps (${formatCount(firstVisible)} to ${formatCount(lastVisible)}) as step,neuron CSV`} onClick={() => download("spikes")}><Download size={13} aria-hidden="true" /> Download CSV</button>
        {model.inputs && <button type="button" title="Download the input events in the visible steps as step,address CSV" onClick={() => download("inputs")}><Download size={13} aria-hidden="true" /> Inputs CSV</button>}
        {onOpenRaw && <button type="button" title="Open the spike file as plain text, exactly as the bench wrote it" onClick={onOpenRaw}><FileText size={13} aria-hidden="true" /> Raw CSV</button>}
      </div>
      {inputSource?.status === "loading" && <p className="sr-banner">Loading input events… the spikes are shown without them until they arrive.</p>}
      {inputSource?.status === "error" && (
        <div className="sr-banner sr-bad" role="alert">
          <strong>The input file could not be loaded.</strong>
          <span>{inputSource.message}</span>
          <span>The spikes are shown without the input band.</span>
          <button type="button" onClick={() => setInputAttempt((count) => count + 1)}>Retry</button>
        </div>
      )}
      {parsedInputs && !parsedInputs.ok && <ParseFailure label="The input file" kind="inputs" issues={parsedInputs.issues} more={parsedInputs.more} />}
      {notes.length > 0 && <ul className="sr-notes" aria-label="Notes about this data">{notes.map((note) => <li key={note}>{note}</li>)}</ul>}
      {stats.total === 0 && (hasHeader
        ? <p className="sr-banner">No spikes in the spike file: inputs arrived, but no neuron fired. The raster below shows the inputs only. Try a stronger or longer input, or read the simulation log.</p>
        : <p className="sr-banner">The spike file is empty: it has no content at all, not even the header line {headerOf("spikes")}, so the bench most likely stopped before it wrote the spikes. The raster below shows the inputs only. Run the simulation again and read the log for the error.</p>)}
      <div className="sr-stage" ref={setStageEl} style={{ minHeight: preferredHeight(model) }}>
        <canvas data-own-zoom=""
          ref={setCanvasEl} className="sr-canvas" role="img" tabIndex={0} aria-label={canvasLabel} aria-describedby={hintId}
          onKeyDown={onKeyDown} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerEnd}
          onPointerCancel={onPointerEnd} onPointerLeave={onPointerLeave} onDoubleClick={() => perform({ kind: "fit" })}
        />
        {noCanvas && <div className="sr-overlay">This environment cannot draw the raster, so the picture is unavailable. The statistics below hold the same data.</div>}
        {tip && hover && (
          <div className="sr-tooltip" ref={tipRef} aria-hidden="true" style={{ left: hover.x + 12, top: hover.y + 12 }}>
            <strong>{tip.heading}</strong>
            {tip.lines.map((line) => <span key={line}>{line}</span>)}
          </div>
        )}
      </div>
      <p className="sr-hint" id={hintId}>{HINT}</p>
      <p className="sr-summary" role="status">{describeStats(stats)}</p>
      <p className="sr-readout" aria-live="off">
        <span>{whole ? `Whole run: steps ${formatCount(firstVisible)} to ${formatCount(lastVisible)}` : `Steps ${formatCount(firstVisible)} to ${formatCount(lastVisible)} of ${formatCount(Math.max(0, Math.ceil(limits.start)))} to ${formatCount(Math.max(0, Math.ceil(limits.end) - 1))}`}</span>
        {drawn && (
          <span>
            {formatCount(drawn.spikesInView)} {noun(drawn.spikesInView)} in view,{" "}
            {drawn.spikeMode === "ticks" ? "one tick each" : `shaded cells of ${formatCount(drawn.spikeCellSteps)} ${plural(drawn.spikeCellSteps, "step")} (zoom in for single ticks)`}
          </span>
        )}
        <span className="sr-pointer" title={tip ? `${tip.heading}. ${tip.lines.join(" ")}` : undefined}>{tip ? `Pointer: ${tip.heading}. ${tip.lines.join(" ")}` : "Pointer: hover an event for its details"}</span>
        {saved && <span aria-live="polite">{saved}</span>}
      </p>
      <details className="sr-details">
        <summary>How to read this view</summary>
        <ul className="sr-how">
          <li><span className="sr-swatch sr-swatch-spike" aria-hidden="true" />Each tick is one spike: the neuron named on the left fired at the simulation step on the axis below.</li>
          {model.inputs && <li><span className="sr-swatch sr-swatch-input" aria-hidden="true" />The top band holds the input events delivered to the network, one row per input address.</li>}
          <li><span className="sr-swatch sr-swatch-rate" aria-hidden="true" />The curve under the raster counts all neurons' spikes per step.</li>
          <li><span className="sr-swatch sr-swatch-hit" aria-hidden="true" />The ringed tick is the event under the pointer; its details are in the tooltip and in the line above.</li>
          <li>Zoomed far out, ticks would overlap, so shading counts the spikes in each cell instead: more spikes, more opaque.</li>
          <li>A step is one tick of the design, not a unit of time: rates are spikes per step.</li>
        </ul>
      </details>
      <details className="sr-details" open>
        <summary>Per-neuron statistics ({formatCount(stats.neurons)} {plural(stats.neurons, "neuron")})</summary>
        <StatsTable stats={stats} selected={selected} onSelect={toggleNeuron} onDownload={downloadStats} />
      </details>
      <p className="sr-note">
        {provenance ? `Source: ${provenance}. ` : ""}
        {formatCount(model.spikes.count)} spike {plural(model.spikes.count, "row")}{model.inputs ? ` and ${formatCount(model.inputs.count)} input ${plural(model.inputs.count, "row")}` : ""} read. This view shows the rows of the file and nothing else: it does not smooth, interpolate or add events, so an event the design dropped before it reached the file (a full output queue, for example) is not here. It is a record of one simulation, not a measurement of hardware and not a model of a biological neuron.
      </p>
    </>,
  );
}
