/**
 * The wave document (docs/WAVEFORM_V2.md 4.1, 5.1): opens a source through the engine, shows the state it is in, and once the
 * model is there composes the name column, the value column and the wave pane around one state store. Keys are handled here, on
 * the viewer root, through the command registry; heavy work (parsing) stays in the worker. The digital document is complete
 * for the first beta; the analog document is W5a's. `env` is for tests and diagnostics, like the third argument of `openWave`.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { NO_STORE, declCount, keyAt, signalAt } from "../model/packed";
import { formatTime, timeDigits } from "../model/time";
import type { DigitalModel, Radix, ViewRow, WaveInput, WaveModel, WaveSourceRef } from "../model/types";
import { defaultRows, type DefaultRows } from "../query/defaults";
import { activityCounts } from "../query/digital";
import { createStatsPublisher, type StatsPublisher } from "../render/contract";
import { observeSize, type FrameEnv } from "../render/frame";
import { commandForKey, commandsFor, runCommand } from "../state/commands";
import type { Command, CommandHost, SurfaceHost } from "../state/commands/types";
import {
  buildRowViews, createDeclIndex, displayNames, flatRows, readoutPairs, rowKeyOf, rowValue, shownCount, paneGeometry, type DeclIndex, type RowView,
} from "../state/selectors";
import { createWaveStore, useWaveSelector, type WaveState, type WaveStore } from "../state/store";
import { MIN_DOCUMENT } from "./strings";
import { curveRange } from "../query/curve";
import { openWave } from "../worker/engine";
import { ViewerBoundary } from "./ViewerBoundary";
import { PROTOCOL, type EngineEnv, type PartialInfo, type SessionHeader, type SessionProgress, type WaveSession } from "../worker/protocol";
import { IssueChips, StateView, issueChips, type StateParams } from "./StateViews";
import { RowList, type SelectMode } from "./RowList";
import { ValueColumn } from "./ValueColumn";
import { WaveCanvas } from "./WaveCanvas";
import { ChooseSignals } from "./ChooseSignals";
import { CursorSlider } from "./CursorSlider";
import { ShortcutSheet } from "./ShortcutSheet";
import { SignalTree, decodeDrag, formatCount, rowForDecl, type AddInfo } from "./SignalTree";
import { Strip, stripLayout } from "./Strip";
import { DigitalPanels, rowDecor, useDigitalPanels } from "./digital";
import { signalOfRow, toAnalogEntry } from "./toAnalog";
import { normalizeBits } from "./digital/bits";
import { ClockChip } from "./digital/panels";
import { CursorBar } from "./CursorBar";
import { clockView, deltaReadout } from "./digital/readout";
import { digitalActions } from "../state/slices/digital";
import { useDigitalIntegration, type WaveHandle } from "../integration/useDigitalIntegration";
import { compactLayout, useShellStrip } from "../integration/useShellStrip";
import type { ViewFileStore } from "../integration/persistence";
import type { WaveFocusRequest, WaveViewState } from "../model/types";
import { FileTools, NARROW_MENU, Notices, RunHeader, TIGHT_MENU, ViewChips } from "./common";
import { ANNOUNCE_ROWS, LiveRegion, ValuesTable } from "./ValuesTable";
import { S, fill, plural, type StateActionId, type StateId } from "./strings";

export interface WaveEnv {
  engine?: EngineEnv;
  frame?: FrameEnv;
  /** The state store the document uses (default: its own). The handle of W6 and the tests read the state through it. */
  store?: WaveStore;
}

export interface WaveDocumentProps {
  /** A URL served by the service; the engine fetches it (no text in the host). */
  src?: WaveSourceRef | null;
  /** The compatibility prop: the text of a VCD. */
  source?: string | null;
  /** The name a text source shows in states (default `waveform.vcd`). */
  sourceName?: string;
  /** Cross-probe: the hierarchical path of a signal (Enter or double-click on its name). */
  onProbe?: (signal: string) => void;
  /** Takes a digital signal into an analog circuit. The name has [3] for one wire of a bundle. */
  onUseInAnalog?: (signal: { path: string; width: number }) => void;
  onShowRaw?: () => void;
  onRun?: () => void;
  /** INT-07: opens the file in GTKWave; resolving to "not-installed" shows state M7. */
  onOpenNative?: () => void | Promise<unknown>;
  onSetupTools?: () => void;
  /** W6: identifies the project and turns on session memory; with `viewStore` also saved views (PER-01). */
  project?: string;
  viewStore?: ViewFileStore | null;
  /** INT-02: show a failure; the same id again does nothing. */
  focus?: WaveFocusRequest | null;
  onStatus?: (status: { title: string; subtitle: string }) => void;
  onViewChange?: (view: WaveViewState) => void;
  /** INT-03: the handle of the document. */
  ref?: React.Ref<WaveHandle>;
  onRequestExpand?: () => void;
  /** INT-03: a hidden document stops drawing and releases its canvases. */
  hidden?: boolean;
  /** The shell's strip: the tools render into it by portal; without it the viewer draws its own compact toolbar (INT-03). */
  toolsHost?: HTMLElement | null;
  env?: WaveEnv;
}

// ---------------------------------------------------------------------------------------------------------------------
// Loading

/** W5a: the analog document loads the same way (these four are shared with ui/analog/). */
export interface Load {
  phase: "none" | "opening" | "header" | "loading" | "done" | "limit" | "error" | "cancelled";
  progress: SessionProgress | null;
  header: SessionHeader | null;
  model: WaveModel | null;
  partial: PartialInfo | null;
  error: { code: string; message: string; status?: number; format?: string } | null;
  limit: { reason: string; projected: number; budget: number } | null;
  session: WaveSession | null;
}

/** What the next session asks the engine for: a subset to keep (Choose signals), or signals to add to the loaded ones (PRF-05). */
export interface LoadPlan { subset: string[] | null; more: string[] | null; version: number }
export const NO_PLAN: LoadPlan = { subset: null, more: null, version: 0 };

const NO_LOAD: Load = { phase: "none", progress: null, header: null, model: null, partial: null, error: null, limit: null, session: null };

export interface LoadControls {
  cancel(): void;
  keepPartial(): void;
  /**
   * A newer pass replaced a finished one, but its model may still be on screen (a document takes the new one over in an
   * effect). The owner calls this from an effect, naming the model on screen then: every other replaced session is disposed
   * (its buffers are detached), so no render ever reads a detached model.
   */
  releaseReplaced(inUse: WaveModel | null): void;
}

export function useWaveLoad(input: WaveInput | null, key: string, env: EngineEnv | undefined, attempt: number, plan: LoadPlan): Load & LoadControls {
  const [load, setLoad] = useState<Load>(NO_LOAD);
  const shown = useRef<{ session: WaveSession; model: WaveModel; key: string } | null>(null);
  const replaced = useRef<{ session: WaveSession; model: WaveModel }[]>([]);
  const pending = useRef<WaveSession | null>(null);

  useEffect(() => {
    if (!input) { setLoad(NO_LOAD); return undefined; }
    const base = shown.current;
    // Load more signals reads the same file again; a changed input is a new file, opened with the same choice of signals.
    const chosen = plan.more ? { subset: [...new Set([...(base?.session.subset ?? plan.subset ?? []), ...plan.more])], keepSubset: true }
      : plan.subset ? { subset: plan.subset } : {};
    const session = plan.more && base && base.key === key ? base.session.loadMore(plan.more)
      : openWave(input, { ...chosen, ...(base ? { replaces: base.session.id } : {}) }, env);
    pending.current = session;
    // The model on show stays until the new one is done: a re-run reloads in place (L6).
    setLoad((previous) => ({ ...NO_LOAD, model: previous.model, session, phase: "opening" }));
    const update = (change: (previous: Load) => Load) => setLoad((previous) => (previous.session === session ? change(previous) : previous));
    const stop = session.subscribe((event) => {
      switch (event.type) {
        case "state": update((p) => ({ ...p, phase: event.state === "disposed" ? p.phase : event.state === "opening" || event.state === "header" || event.state === "loading" || event.state === "done" || event.state === "limit" || event.state === "error" || event.state === "cancelled" ? event.state : p.phase })); break;
        case "header": update((p) => ({ ...p, header: event.header })); break;
        case "progress": update((p) => ({ ...p, progress: event.progress })); break;
        case "limit": update((p) => ({ ...p, phase: "limit", limit: { reason: event.reason, projected: event.projected, budget: event.budget } })); break;
        case "done":
          if (shown.current && shown.current.session !== session) replaced.current.push(shown.current);
          shown.current = { session, model: event.model, key };
          pending.current = null;
          update((p) => ({ ...p, phase: "done", model: event.model, partial: event.partial ?? null, error: null, limit: null }));
          break;
        case "error": update((p) => ({ ...p, phase: "error", error: { code: event.code, message: event.message, ...(event.status !== undefined ? { status: event.status } : {}), ...(event.format ? { format: event.format } : {}) } })); break;
        default: break;
      }
    });
    session.done().catch(() => { /* the events above carry the failure */ });
    return () => {
      stop();
      if (pending.current === session) { session.cancel(); pending.current = null; }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the input is identified by `key`; `attempt` re-opens it
  }, [key, attempt, plan.version]);

  const releaseReplaced = useCallback((inUse: WaveModel | null) => {
    replaced.current = replaced.current.filter((old) => {
      if (old.model === inUse) return true;
      old.session.dispose();
      return false;
    });
  }, []);

  useEffect(() => () => {
    releaseReplaced(null);
    shown.current?.session.dispose();
    shown.current = null;
  }, [releaseReplaced]);

  return {
    ...load,
    cancel: () => { load.session?.cancel(); },
    keepPartial: () => { load.session?.keepPartial(); },
    releaseReplaced,
  };
}

/** `12.3 MB`: sizes in the states are rounded to one decimal. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return S.unknownSize;
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return `${unit === 0 ? Math.round(value) : Math.round(value * 10) / 10} ${units[unit]}`;
}

interface Derived { id: StateId; params: StateParams; progress?: number | null }

/** Which row of the STA table applies, from what the load reports; null when the document shows waves. */
export function deriveState(load: Load, name: string, hasInput: boolean, ready: DigitalModel | null, rowCount: number): Derived | null {
  if (!hasInput) return { id: "E1", params: {} };
  if (load.phase === "error" && load.error) {
    const { code, status, format } = load.error;
    if ((code === "not-a-vcd" || code === "not-analog") && load.progress?.bytes === 0) return { id: "R7", params: { name } };
    if (code === "not-a-vcd") return format === "fst" || format === "binary" ? { id: "M4", params: { name } } : { id: "R1", params: { name } };
    if (code === "not-analog") return { id: "R2", params: { name } };
    if (code === "network") return { id: "R3", params: { name } };
    if (code === "http") return { id: "R4", params: { name, status: status ?? "an error" } };
    if (code === "alloc" || code === "memory-budget") return { id: "R6", params: { name } };
    if (code === "too-large") return { id: "M3", params: { name, reason: "size" } };
    return { id: "R5", params: {} };
  }
  if (load.phase === "limit" && load.limit) {
    const total = load.progress?.total ?? null;
    const early = !load.progress || total === null || load.progress.bytes < 0.1 * total;
    if (load.limit.reason === "rows") return { id: "M5", params: { name, n: "more than 20 million" } };
    if (load.limit.reason === "columns") return { id: "M6", params: { name, n: "more than 512" } };
    if (load.limit.reason === "too-many-signals") return { id: "M3", params: { name, reason: "signals" } };
    if (load.limit.reason === "file-too-large") return { id: "M3", params: { name, reason: "size" } };
    if (!early && load.progress) {
      const done = load.progress.bytes / Math.max(1, total ?? 1);
      const at = load.progress.endTime;
      return { id: "M2", params: { time: formatTime(at, load.header?.timescale ?? { count: 1, unit: "ticks" }), end: `about ${formatTime(at / Math.max(done, 0.01), load.header?.timescale ?? { count: 1, unit: "ticks" })}` } };
    }
    return { id: "M1", params: { name, size: total === null ? S.unknownSize : formatBytes(total), n: load.header?.declared ?? "many", proj: formatBytes(load.limit.projected) } };
  }
  if (load.phase === "cancelled") return { id: "L5", params: { name } };
  if (!ready && (load.phase === "opening" || load.phase === "header" || load.phase === "loading" || load.phase === "none")) {
    const progress = load.progress;
    if (progress && progress.total !== null) {
      return { id: "L1", params: { name, read: formatBytes(progress.bytes), total: formatBytes(progress.total) }, progress: (100 * progress.bytes) / Math.max(1, progress.total) };
    }
    return { id: "L2", params: { name, read: formatBytes(progress?.bytes ?? 0) }, progress: null };
  }
  if (ready) {
    if (declCount(ready.header) === 0) return { id: "E2", params: {} };
    if (rowCount === 0) return { id: "E3", params: {} };
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------------
// The default view (SIG-13)

function defaultView(model: DigitalModel): { rows: ViewRow[]; defaults: DefaultRows; index: DeclIndex; cursor: number | null } {
  const defaults = defaultRows(model);
  const index = createDeclIndex(model);
  const rows: ViewRow[] = defaults.rows.map((decl) => {
    const meta = signalAt(model, decl);
    index.remember(meta.key, decl);
    return meta.key === meta.path ? { type: "signal", path: meta.path } : { type: "signal", path: meta.path, key: meta.key };
  });
  // The cursor starts at the first change after the initial dump, over the rows shown (MRK-01).
  let first: number | null = null;
  for (const decl of defaults.rows) {
    const store = model.stores[model.header.store[decl]!];
    if (store && store.n >= 2) { const t = model.times[store.ts[1]!]!; if (first === null || t < first) first = t; }
  }
  return { rows, defaults, index, cursor: first ?? (model.times.length > 0 ? model.times[0]! : 0) };
}

// ---------------------------------------------------------------------------------------------------------------------
// The document

const COMMANDS_FOR_SHEET = commandsFor("digital");
const selRows = (s: WaveState) => s.edits.present.rows;
const selSelection = (s: WaveState) => s.selection;
const selCursors = (s: WaveState) => s.cursors;
const selLayout = (s: WaveState) => s.layout;
const selPane = (s: WaveState) => s.pane;
const selScroll = (s: WaveState) => s.scrollTop;
const selEdits = (s: WaveState) => s.edits;
const selAnchor = (s: WaveState) => s.anchor;
const selView = (s: WaveState) => s.view;

export function WaveDocument(props: WaveDocumentProps) {
  return (
    <ViewerBoundary subject={props.src?.url ?? props.source?.slice(0, 200) ?? ""} onShowRaw={props.onShowRaw}>
      <DigitalDocument {...props} />
    </ViewerBoundary>
  );
}

function DigitalDocument(props: WaveDocumentProps) {
  const { src, source, env } = props;
  const name = src?.name ?? props.sourceName ?? "waveform.vcd";
  const input = useMemo<WaveInput | null>(() => (src ? src : typeof source === "string" ? { text: source, name, key: name } : null), [src, source, name]);
  const inputKey = src ? `${src.url}|${src.key}` : typeof source === "string" ? `text:${source.length}:${source.slice(0, 64)}:${source.slice(-64)}` : "";
  const [attempt, setAttempt] = useState(0);
  const [plan, setPlan] = useState<LoadPlan>(NO_PLAN);
  const load = useWaveLoad(input, inputKey, env?.engine, attempt, plan);
  /** The signals a Load more pass is to add (PRF-05), by row key, and the input they were asked for. */
  const pendingAdd = useRef<{ input: string; keys: string[] } | null>(null);

  const ownStore = useMemo<WaveStore>(() => createWaveStore("digital"), []);
  const store = env?.store ?? ownStore;
  const rootRef = useRef<HTMLElement>(null);
  const panels = useDigitalPanels(store, rootRef);
  const [focusedRow, setFocusedRow] = useState<string | null>(null);
  const panelsRef = useRef(panels);
  panelsRef.current = panels;
  const [publisher, setPublisher] = useState<StatsPublisher | null>(null);
  const [message, setMessage] = useState("");
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return undefined;
    const stats = createStatsPublisher(root);
    setPublisher(stats);
    const stop = observeSize(root, (next) => setSize({ w: next.cssWidth, h: next.cssHeight }));
    return () => { stats.dispose(); stop(); setPublisher(null); };
  }, []);
  useEffect(() => { if (load.progress) publisher?.set("inflightBytes", load.progress.inflightBytes); }, [publisher, load.progress]);

  // A finished digital model becomes the document: the smart default view (SIG-13), or what was there before.
  const [ready, setReady] = useState<{ model: DigitalModel; index: DeclIndex; defaults: DefaultRows; rows: ViewRow[]; cursor: number | null; carried: boolean } | null>(null);
  const hostRef = useRef<CommandHost | null>(null);
  const shell = useShellStrip(props.toolsHost);
  const integration = useDigitalIntegration({ props, store, ready, inputKey, rootRef, hostRef, subset: load.session?.subset ?? null, announce: setMessage });
  useEffect(() => {
    const model = load.model;
    if (!model || model.kind !== "digital") { if (!model) setReady(null); return; }
    const view = defaultView(model);
    const bounds = { start: 0, end: Math.max(1, model.endTime) };
    const added = pendingAdd.current?.input === inputKey ? pendingAdd.current.keys : null;
    pendingAdd.current = null;
    // Load more signals reads the same file again: rows, zoom, cursors, markers and undo stay as they are now.
    if (added) store.dispatch({ type: "model/grown", bounds });
    else {
      store.dispatch({
        type: "model/ready",
        rows: [...normalizeBits(view.rows, (key) => { const decl = view.index.resolve(key); return decl < 0 ? 0 : signalAt(model, decl).width; })], bounds, cursor: view.cursor,
      });
    }
    setReady({ model, index: view.index, defaults: view.defaults, rows: view.rows, cursor: view.cursor, carried: added !== null });
    if (added) {
      const decls = added.map((key) => view.index.resolve(key)).filter((decl) => decl >= 0);
      if (decls.length > 0) addToView(model, view.index, decls, { kind: decls.length === 1 ? "signal" : "scope", total: decls.length });
    }
  }, [load.model, store]);
  // A replaced pass is released once the newer model is the one on screen (after the integration let go of the old one).
  const { releaseReplaced } = load;
  useEffect(() => { releaseReplaced(ready?.model ?? null); }, [ready, releaseReplaced]);

  const rows = useWaveSelector(store, selRows);
  const selection = useWaveSelector(store, selSelection);
  const anchor = useWaveSelector(store, selAnchor);
  const cursors = useWaveSelector(store, selCursors);
  const layout = useWaveSelector(store, selLayout);
  const pane = useWaveSelector(store, selPane);
  const scrollTop = useWaveSelector(store, selScroll);
  const edits = useWaveSelector(store, selEdits);
  const selectedSet = useMemo(() => new Set(selection), [selection]);
  const [panel, setPanel] = useState<{ open: boolean; focus: { target: "filter" | "list"; n: number } | undefined }>({ open: false, focus: undefined });
  const [tableOpen, setTableOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [chooseOpen, setChooseOpen] = useState(false);
  const panelId = useId();
  const view = useWaveSelector(store, selView);
  const digitalState = useWaveSelector(store, (s) => s.digital);
  const shownKeys = useMemo(() => new Set(flatRows(rows).map((row) => row.key)), [rows]);
  const activity = useMemo(() => (ready ? activityCounts(ready.model) : null), [ready]);
  const hasSubset = load.session?.subset != null;

  const views = useMemo<RowView[]>(() => (ready ? buildRowViews(ready.model, rows, ready.index) : []), [ready, rows]);
  const names = useMemo(() => displayNames(views), [views]);
  const geometry = useMemo(() => ({ ...paneGeometry({ pane, scrollTop, edits }), rowCount: views.length }), [pane, scrollTop, edits, views.length]);

  // Esc cancels in a stated order: a drag, an open popover, the second cursor, the selection; else it bubbles.
  const cancels = useRef<{ order: number; cancel: () => boolean }[]>([]);
  const registerCancel = useCallback((order: number, cancel: () => boolean) => {
    const entry = { order, cancel };
    cancels.current.push(entry);
    return () => { cancels.current = cancels.current.filter((e) => e !== entry); };
  }, []);
  const cancel = useCallback((): boolean => {
    for (const entry of [...cancels.current].sort((a, b) => a.order - b.order)) if (entry.cancel()) return true;
    const state = store.getState();
    if (panelsRef.current.cancel()) return true;
    if (state.cursors.b !== null) { store.dispatch({ type: "cursor/set", which: "b", time: null }); return true; }
    if (state.digital.markerSel !== null) { store.dispatch(digitalActions.selectMarker(null)); return true; }
    if (state.selection.length > 0) { store.dispatch({ type: "select", keys: [], anchor: null }); return true; }
    return false;
  }, [store]);

  const ui = useMemo<SurfaceHost>(() => ({
    openSignals: (target) => setPanel((p) => ({ open: true, focus: { target, n: (p.focus?.n ?? 0) + 1 } })),
    toggleTable: () => setTableOpen((on) => !on),
    openShortcuts: () => setSheetOpen(true),
  }), []);
  const host = useMemo<CommandHost>(() => ({
    mode: "digital", get state() { return store.getState(); }, dispatch: store.dispatch, model: ready?.model ?? null, views, announce: setMessage, cancel, ui, digital: panels.host, files: integration.files,
  }), [store, ready, views, cancel, ui, panels.host, integration.files]);
  hostRef.current = host;
  const runTool = (command: Command) => { const result = runCommand(command, host); if (result.reason) setMessage(result.reason); };
  // Under 720 px the list is a popover over the wave: it takes the focus, so Escape closes it and gives the focus back (W8).
  const openFromStrip = () => setPanel((p) => ({ open: true, focus: panelLayout === "wide" ? undefined : { target: "filter", n: (p.focus?.n ?? 0) + 1 } }));
  const closePanel = () => {
    setPanel({ open: false, focus: undefined });
    setTimeout(() => (shell.host ?? rootRef.current)?.querySelector<HTMLElement>('[data-tool="signals"]')?.focus(), 0);
  };

  /** SIG-03: adds the rows, or selects the one that is already shown and says so. */
  function addToView(model: DigitalModel, index: DeclIndex, decls: number[], info: AddInfo): void {
    const header = model.header;
    const state = store.getState();
    const present = new Set(flatRows(state.edits.present.rows).map((row) => row.key));
    const fresh: ViewRow[] = [];
    const seen = new Set<string>();
    let existing: string | null = null;
    for (const decl of decls) {
      const key = keyAt(header, decl);
      if (present.has(key)) { existing ??= key; continue; }
      if (seen.has(key)) continue;
      seen.add(key);
      index.remember(key, decl);
      fresh.push(rowForDecl(header, decl));
    }
    const reveal = (key: string) => {
      const at = flatRows(store.getState().edits.present.rows).findIndex((row) => row.key === key);
      if (at >= 0) store.dispatch({ type: "scroll/reveal", index: at });
    };
    if (fresh.length === 0) {
      if (existing !== null) { store.dispatch({ type: "select", keys: [existing], anchor: existing }); reveal(existing); }
      setMessage(existing !== null || info.kind === "signal" ? S.tree.alreadyShown : S.tree.nothingToAdd);
      return;
    }
    store.dispatch({ type: "rows/add", rows: fresh, after: state.anchor ?? state.selection[state.selection.length - 1] ?? null });
    reveal(rowKeyOf(fresh[0]!));
    setMessage(info.kind === "signal" ? fill(S.tree.addedOne, { name: fresh[0]!.type === "signal" ? fresh[0]!.path : "" })
      : info.limit ? fill(S.tree.addedOf, { n: formatCount(fresh.length), total: formatCount(info.total), limit: info.limit }) : fill(S.tree.added, { n: formatCount(fresh.length) }));
  }
  const onReorder = (keys: string[], before: string | null) => {
    const current = store.getState().edits.present.rows;
    const moving = new Set(keys);
    const picked = current.filter((row) => moving.has(rowKeyOf(row)));
    const rest = current.filter((row) => !moving.has(rowKeyOf(row)));
    const at = before === null ? rest.length : rest.findIndex((row) => rowKeyOf(row) === before);
    if (picked.length === 0 || at < 0) return;
    const next = [...rest.slice(0, at), ...picked, ...rest.slice(at)];
    if (next.every((row, i) => row === current[i])) return;
    store.dispatch({ type: "rows/replace", rows: next });
  };
  /** Load more signals: the signals the user asked for are added once the new model is there (PRF-05). */
  const loadMore = (decls: number[]) => {
    if (!ready) return;
    // A pass still reading is replaced by this one, so what it was to add is asked for again with the new signals.
    const running = load.phase === "opening" || load.phase === "header" || load.phase === "loading";
    const waiting = running && pendingAdd.current?.input === inputKey ? pendingAdd.current.keys : [];
    const keys = [...new Set([...waiting, ...decls.map((decl) => keyAt(ready.model.header, decl))])];
    pendingAdd.current = { input: inputKey, keys };
    setPlan((p) => ({ subset: p.subset, more: keys, version: p.version + 1 }));
  };


  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented) return;
    const command = commandForKey(event.nativeEvent, "digital");
    if (!command) return;
    const result = runCommand(command, host);
    if (result.reason) setMessage(result.reason);
    if (result.handled) event.preventDefault();
  };

  const select = (view: RowView, mode: SelectMode) => {
    const state = store.getState();
    if (mode === "replace") { store.dispatch({ type: "select", keys: [view.key], anchor: view.key }); return; }
    if (mode === "toggle") {
      const keys = state.selection.includes(view.key) ? state.selection.filter((k) => k !== view.key) : [...state.selection, view.key];
      store.dispatch({ type: "select", keys, anchor: view.key });
      return;
    }
    const from = Math.max(0, views.findIndex((v) => v.key === (state.anchor ?? view.key)));
    const to = views.findIndex((v) => v.key === view.key);
    const step = to >= from ? 1 : -1;
    const keys: string[] = [];
    for (let i = from; i !== to + step; i += step) keys.push(views[i]!.key);
    store.dispatch({ type: "select", keys, anchor: state.anchor ?? view.key });
  };
  const active = anchor ?? selection[selection.length - 1] ?? null;
  const scrollBy = (deltaPx: number) => store.dispatch({ type: "scroll", top: store.getState().scrollTop + deltaPx });

  // ----------------------------------------------------------------------------------------------- derived text
  const model = ready?.model ?? null;
  const cursorTicks = cursors[cursors.active] ?? cursors.a ?? cursors.b;
  const viewTicks = view.to - view.from;
  const cursorText = model && cursorTicks !== null ? formatTime(cursorTicks, model.timescale, { significant: timeDigits(cursorTicks, viewTicks) }) : S.noCursor;
  const readAt = cursors[cursors.active] !== null ? cursors.active : cursors.a !== null ? "a" : cursors.b !== null ? "b" : null;
  const valueHeading = readAt === null ? S.valuesAtStart : fill(S.valuesAt, { name: S.cursorNames[readAt] });
  const valueText = (view: RowView) => rowValue(model ?? { times: new Float64Array(0) }, view, cursorTicks ?? 0);
  const readout = useMemo(
    () => (model ? readoutPairs(views, names.labels, selectedSet, (view) => rowValue(model, view, cursorTicks ?? 0).text) : { pairs: [], more: 0 }),
    [model, views, names, selectedSet, cursorTicks],
  );
  const clock = useMemo(() => clockView(views, digitalState.clockKey), [views, digitalState.clockKey]);
  const cursorLine = useMemo(
    () => (model && cursors.a !== null && cursors.b !== null ? deltaReadout(model, cursors.a, cursors.b, clock, viewTicks) : fill(S.cursor, { time: cursorText })),
    [model, cursors.a, cursors.b, clock, cursorText, viewTicks],
  );
  const shown = shownCount(rows);
  const canvasName = model ? fill(S.canvasName, { shown, signals: shown === 1 ? S.signal : S.signals, span: formatTime(model.endTime, model.timescale) }) : S.document;
  const status = !model || !ready ? "" : ready.defaults.hidden > 0 && shown === ready.defaults.rows.length
    ? fill(S.statusDefault, { shown, total: ready.defaults.directSignals, hidden: ready.defaults.hidden })
    : fill(S.statusShown, { shown, total: declCount(model.header) });
  const announced = useMemo(() => {
    if (!model) return [];
    const order = views.map((_, i) => i).filter((i) => views[i]!.kind === "signal" && !views[i]!.missing);
    const chosen = [...order.filter((i) => selectedSet.has(views[i]!.key)), ...order.filter((i) => !selectedSet.has(views[i]!.key))].slice(0, ANNOUNCE_ROWS);
    return chosen.map((i) => ({ label: names.labels[i] ?? views[i]!.label, value: rowValue(model, views[i]!, cursorTicks ?? 0).text }));
  }, [model, views, names, selectedSet, cursorTicks]);
  const chips = useMemo(() => (model ? issueChips(model.issues, model.issuesCounted, { name, end: formatTime(model.endTime, model.timescale) }) : []), [model, name]);

  const tooSmall = size !== null && size.w > 0 && size.h > 0 && (size.w < MIN_DOCUMENT.width || size.h < MIN_DOCUMENT.height);
  const adding = plan.more !== null && (load.phase === "opening" || load.phase === "header" || load.phase === "loading");
  const addingPct = load.progress && load.progress.total ? (100 * load.progress.bytes) / Math.max(1, load.progress.total) : null;
  const derived: Derived | null = adding && plan.more
    ? { id: "L7", params: { name, n: plan.more.length, pct: addingPct === null ? 0 : Math.round(addingPct) }, progress: addingPct }
    : deriveState(load, name, input !== null, ready?.model ?? null, shownCount(rows) + rows.filter((row) => row.type !== "signal").length);
  const reloading = ready !== null && (load.phase === "opening" || load.phase === "header" || load.phase === "loading") && load.session !== null;
  const busy = derived !== null && derived.id.startsWith("L");

  const actions: Partial<Record<StateActionId, () => void>> = {
    ...(props.onRun ? { run: props.onRun } : {}),
    ...(props.onShowRaw ? { raw: props.onShowRaw } : {}),
    ...(integration.openNative ? { gtkwave: integration.openNative } : {}),
    ...(props.onSetupTools ? { setupTools: props.onSetupTools } : {}),
    ...(props.onRequestExpand ? { expand: props.onRequestExpand } : {}),
    ...(load.header ? { chooseSignals: () => setChooseOpen(true) } : {}), add: () => ui.openSignals("list"),
    cancel: load.cancel, loadAgain: () => setAttempt((n) => n + 1), retry: () => setAttempt((n) => n + 1), keepPartial: load.keepPartial,
  };

  // ----------------------------------------------------------------------------------------------- splitters
  const resize = (which: "names" | "values", width: number) => store.dispatch({ type: "layout", ...(which === "names" ? { nameWidth: width } : { valueWidth: width }) });

  const decor = rowDecor(host, store, panels, setMessage);
  const body = tooSmall ? <StateView id="N1" actions={actions} />
    : integration.nativeMissing ? <><StateView id="M7" actions={actions} /><button type="button" className="wave-tool" onClick={integration.closeNative}>{S.native.close}</button></>
    : derived && derived.id !== "E3" ? <StateView id={derived.id} params={derived.params} actions={actions} {...(derived.progress !== undefined ? { progress: derived.progress } : {})} />
    : ready ? (
      <>
        <RowList
          views={views} labels={names.labels} badge={names.badge} geometry={geometry} width={layout.nameWidth} selected={selectedSet} active={active}
          onSelect={select} onActivate={(view, by) => { if (by === "key" || !integration.follow) props.onProbe?.(view.path); }}
          onRadix={(keys, radix: Radix) => store.dispatch({ type: "rows/radix", keys, radix })}
          onColor={(keys, color) => store.dispatch({ type: "rows/color", keys, color })}
          onRemove={(keys) => { store.dispatch({ type: "rows/remove", keys }); setMessage(fill(S.removed, { n: keys.length })); }}
          onCopyPath={(view) => { try { void navigator.clipboard?.writeText(view.path).catch(() => undefined); } catch { /* no clipboard */ } }}
          onScroll={scrollBy} onReorder={onReorder}
          lead={decor.lead} trail={decor.trail} rename={decor.rename} onRename={(view) => panels.setRenaming({ kind: "row", key: view.key })}
          extraMenu={(view, keys) => [...(view.kind === "signal" && !view.missing ? toAnalogEntry(props.onUseInAnalog, () => signalOfRow(view)) : []), ...decor.extraMenu(view, keys)]}
          onDropText={(text) => {
            const decls = decodeDrag(text, declCount(ready.model.header));
            if (decls.length > 0) addToView(ready.model, ready.index, decls, { kind: decls.length === 1 ? "signal" : "scope", total: decls.length });
          }}
        />
        <Splitter label={S.resizeNames} value={layout.nameWidth} min={96} max={480} onChange={(w) => resize("names", w)} onFit={() => resize("names", 24 + 7.5 * Math.max(0, ...names.labels.map((l) => l.length)))} />
        <ValueColumn views={views} geometry={geometry} width={layout.valueWidth} value={valueText} range={(v) => (v.curve && v.store ? curveRange(ready.model.times, v.store, v.width, v.curve, view) : null)} selected={selectedSet} onScroll={scrollBy} heading={valueHeading} focusKey={focusedRow} />
        <Splitter label={S.resizeValues} value={layout.valueWidth} min={72} max={240} onChange={(w) => resize("values", w)} onFit={() => resize("values", 16 + 8 * Math.max(0, ...views.map((v) => valueText(v).text.length)))} />
        {derived?.id === "E3" ? <StateView id="E3" actions={actions} /> : tableOpen ? (
          <ValuesTable
            model={ready.model} views={views} labels={names.labels} cursor={cursorTicks} view={view} selected={selectedSet} focusKey={active}
            onSelect={(key) => store.dispatch({ type: "select", keys: [key], anchor: key })}
            onSeek={(time) => store.dispatch({ type: "cursor/set", time, which: cursors.active, reveal: true })}
            slider={<CursorSlider min={0} max={ready.model.endTime} now={cursorTicks ?? 0} text={cursorText} />}
          />
        ) : (
          <WaveCanvas
            model={ready.model} views={views} store={store} publisher={publisher} hidden={props.hidden === true} name={canvasName}
            sliderText={cursorText} registerCancel={registerCancel} flag={integration.flag} {...(env?.frame ? { frameEnv: env.frame } : {})}
          />
        )}
      </>
    ) : null;
  const panelLayout = stripLayout(size?.w ?? null);
  // INT-03: in the dock the tools go into the tab strip; the room there, not only the width of the document, decides what stays.
  const toolsLayout = shell.compact ? compactLayout(shell.room, panelLayout) : panelLayout;
  const tight = toolsLayout === "tight";
  const follow = tight && props.onProbe !== undefined
    ? [{ kind: "check" as const, id: "follow", label: S.follow.toggle, checked: integration.follow, onSelect: integration.toggleFollow }]
    : undefined;
  const signalPanel = ready && panel.open && !tooSmall ? (
    <div id={panelId} className="wave-panel" data-layout={panelLayout === "wide" ? "drawer" : panelLayout === "medium" ? "sheet" : "overlay"}>
      <SignalTree
        header={ready.model.header} activity={activity} shown={shownKeys} focusRequest={panel.focus} onClose={closePanel} onUseInAnalog={props.onUseInAnalog}
        notLoaded={hasSubset ? (decl) => ready.model.header.store[decl] === NO_STORE : undefined}
        onAdd={(decls, info) => addToView(ready.model, ready.index, decls, info)} onLoadMore={loadMore}
      />
    </div>
  ) : null;

  return (
    <section ref={rootRef} tabIndex={-1} className="wave-root wave-doc" aria-label={S.document} aria-busy={busy ? true : undefined} onKeyDown={onKeyDown}>
      {tooSmall ? null : (
        <Strip
          host={host} layout={toolsLayout} run={runTool} toolsHost={shell.host} compact={shell.compact} menuExtra={follow}
          menuOnly={toolsLayout === "narrow" ? NARROW_MENU : tight ? TIGHT_MENU : ["view.shortcuts"]}
          {...(toolsLayout === "narrow" ? {} : { extra: <FileTools integration={integration} host={host} run={runTool} canProbe={props.onProbe !== undefined} tight={tight} /> })}
          {...(ready ? { info: <RunHeader integration={integration} bytes={load.progress?.total ?? null} onShowRaw={props.onShowRaw} /> } : {})}
          pressed={{ "view.measure": panels.measureOpen, "markers.table": panels.markersOpen }}
          signals={{ open: panel.open, count: shown, controls: panelId, onToggle: () => (panel.open ? closePanel() : openFromStrip()) }}
          table={{ on: tableOpen, onToggle: () => setTableOpen((on) => !on) }}
        />
      )}
      {shell.slot}
      {tooSmall ? null : <Notices integration={integration} />}
      <div
        className="wave-body" onBlur={() => setFocusedRow(null)}
        onFocus={(event) => setFocusedRow(event.target.classList.contains("wave-row") ? (event.target as HTMLElement).dataset.row ?? null : null)}
      >{signalPanel}{body}</div>
      {ready && !tooSmall && derived === null ? (
        <DigitalPanels
          panels={panels} store={store} model={ready.model} views={views} host={host} announce={setMessage}
          gap={layout.nameWidth + layout.valueWidth + 10} docHeight={size?.h ?? null} hidden={props.hidden === true}
        />
      ) : null}
      {tooSmall || !ready || derived?.id === "E2" ? null : (
        <div className="wave-statusbar">
          <CursorBar line={cursorLine} pairs={readout.pairs} more={readout.more}>
            <ClockChip views={views} clock={clock} onPick={(key) => host.dispatch(digitalActions.setClock(key))} />
          </CursorBar>
          <span className="wave-status-fit"><span className="wave-status">{status}</span></span>
          <ViewChips {...integration} />
          {reloading ? <span className="wave-chip" role="status">{S.reloading}</span> : null}
          <IssueChips chips={chips} />
          <span className="wave-message" role="status" title={message || undefined}>{message}</span>
          <span className="wave-sr-only">{plural(shown, S.signal, S.signals)}</span>
          <LiveRegion time={cursorText} values={announced} />
        </div>
      )}
      {sheetOpen ? <ShortcutSheet open commands={COMMANDS_FOR_SHEET} onClose={() => setSheetOpen(false)} /> : null}
      {chooseOpen && load.header ? (
        <ChooseSignals
          open header={load.header.packed} onCancel={() => setChooseOpen(false)}
          projectedAll={load.limit?.projected ?? (load.progress?.total ?? 0) * PROTOCOL.denseModelPerByte}
          budget={load.limit?.budget ?? 1024 * 1024 * 1024}
          onLoad={(keys) => { setChooseOpen(false); pendingAdd.current = null; setPlan((p) => ({ subset: keys, more: null, version: p.version + 1 })); }}
        />
      ) : null}
    </section>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// A splitter between columns (SIG-07): drag, arrow keys, Home and End, double-click to fit

function Splitter(props: { label: string; value: number; min: number; max: number; onChange(width: number): void; onFit(): void }) {
  const start = useRef<{ x: number; width: number } | null>(null);
  return (
    <div
      role="separator" aria-orientation="vertical" aria-label={props.label} aria-valuenow={props.value} aria-valuemin={props.min} aria-valuemax={props.max}
      tabIndex={0} className="wave-splitter"
      onPointerDown={(event) => { start.current = { x: event.clientX, width: props.value }; try { event.currentTarget.setPointerCapture?.(event.pointerId); } catch { /* synthetic */ } }}
      onPointerMove={(event) => { if (start.current) props.onChange(start.current.width + event.clientX - start.current.x); }}
      onPointerUp={() => { start.current = null; }}
      onDoubleClick={props.onFit}
      onKeyDown={(event) => {
        const delta = event.key === "ArrowLeft" ? -8 : event.key === "ArrowRight" ? 8 : 0;
        if (delta) { event.preventDefault(); props.onChange(props.value + delta); }
        else if (event.key === "Home") { event.preventDefault(); props.onChange(props.min); }
        else if (event.key === "End") { event.preventDefault(); props.onChange(props.max); }
      }}
    />
  );
}
