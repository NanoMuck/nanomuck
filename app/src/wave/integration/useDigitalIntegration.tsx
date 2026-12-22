/**
 * Everything between the digital document and its host (docs/WAVEFORM_V2.md PER-01, PER-02, EXP, INT-01 to INT-04, INT-07):
 * saved views and session memory, reload in place, the focus request, follow selection, the exports, the handle and the
 * run header. Call it before the document's model effect: its first effect keeps the view of the model about to go.
 */
import { useEffect, useImperativeHandle, useMemo, useRef, useState, type RefObject } from "react";
import type { DigitalModel, ViewRow, WaveViewState, WaveFocusRequest } from "../model/types";
import { declCount, isAlias, keyAt, pathAt, signalAt } from "../model/packed";
import { formatTime, tickText } from "../model/time";
import { digitalCell, digitalCsv, rowName, type CsvResult } from "../export/csv";
import { copyImage, copyText, downloadBlob, downloadCsv, exportName, valuesText } from "../export/files";
import { digitalPng, digitalRange } from "../export/png";
import { changeAt } from "../query/digital";
import { isForcedColors, readFont, readPalette } from "../render/palette";
import { COMMANDS, commandById, commandsFor, runCommand, type CommandHost } from "../state/commands";
import type { FilesHost } from "../state/commands/types";
import { describeKey } from "../state/keymap";
import { matchView, serializeView, validateViewState } from "../state/persist";
import { buildRowViews, displayNames, flatRows, type DeclIndex, type RowView } from "../state/selectors";
import { NAME_WIDTH, VALUE_WIDTH } from "../state/slices/common";
import type { WaveStore } from "../state/store";
import type { Marker } from "../view/markers";
import { normalizeBits } from "../ui/digital/bits";
import { rowForDecl } from "../ui/SignalTree";
import { S, fill } from "../ui/strings";
import { digitalIdentity, digitalSnapshot, focusRows, focusTimeText, focusWindow, restoreDigital, ticksOf } from "./digital";
import { createViewPersistence, type ViewFileStore, type ViewPersistence } from "./persistence";
import type { ViewChip } from "../state/session";

export interface WaveCommandInfo { id: string; title: string; key?: string; enabled: boolean; reason?: string }

/** INT-03: what a host can do with a document through its `ref`. */
export interface WaveHandle {
  getState(): WaveViewState | null;
  /** False when the value is not a view of this data. */
  setState(view: unknown): boolean;
  getViewport(): { from: string; to: string } | null;
  setViewport(viewport: { from: string; to: string }): void;
  onViewChange(listener: (view: WaveViewState) => void): () => void;
  focus(): void;
  /** Adds rows and returns the paths that were not found. */
  addSignals(paths: readonly string[]): string[];
  commands(): WaveCommandInfo[];
  runCommand(id: string): boolean;
  exportImage(options?: { caption?: boolean }): Promise<Blob>;
  exportCsv(range?: "view" | "all"): CsvResult;
}

export interface IntegrationProps {
  src?: { name: string; key: string; url: string; formerKey?: string } | null;
  sourceName?: string;
  /** Identifies the project: turns on saved views and session memory. */
  project?: string;
  /** Reads and writes `waveform-views/` in the project. */
  viewStore?: ViewFileStore | null;
  focus?: WaveFocusRequest | null;
  onProbe?: (signal: string) => void;
  onStatus?: (status: { title: string; subtitle: string }) => void;
  onViewChange?: (view: WaveViewState) => void;
  /** GTKWave: resolving to "not-installed" shows state M7. */
  onOpenNative?: () => void | Promise<unknown>;
  ref?: React.Ref<WaveHandle>;
}

/**
 * The document's finished model, with the rows and the cursor of its smart default view. `carried`: Load more signals read
 * it again.
 */
interface Ready { model: DigitalModel; index: DeclIndex; rows: readonly ViewRow[]; cursor: number | null; carried?: boolean }

export const FOLLOW_MS = 150;

export function useDigitalIntegration(args: {
  props: IntegrationProps; store: WaveStore; ready: Ready | null; inputKey: string; rootRef: RefObject<HTMLElement | null>;
  hostRef: RefObject<CommandHost | null>; subset: readonly string[] | null; announce(text: string): void;
}) {
  const { props, store, ready, inputKey, rootRef, hostRef, announce } = args;
  const name = props.src?.name ?? props.sourceName ?? "waveform.vcd";
  const key = props.src?.key ?? name;
  const [opened, setOpened] = useState<Ready | null>(null);
  const [chip, setChip] = useState<ViewChip | null>(null);
  const [missing, setMissing] = useState<string[]>([]);
  const [dirty, setDirty] = useState(false);
  const [flag, setFlag] = useState<Marker | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [follow, setFollow] = useState(false);
  const [caption, setCaption] = useState(true);
  const [nativeMissing, setNativeMissing] = useState(false);

  const live = useRef({ ready, key, name, props, subset: args.subset });
  live.current = { ready, key, name, props, subset: args.subset };
  const identity = useMemo(() => (ready ? digitalIdentity(ready.model) : null), [ready]);
  const identityRef = useRef(identity);
  identityRef.current = identity;
  const retained = useRef<WaveViewState | null>(null);
  const persistence = useRef<{ key: string; value: ViewPersistence } | null>(null);
  const listeners = useRef(new Set<(view: WaveViewState) => void>());
  const loaded = useRef<{ ready: Ready; identity: ReturnType<typeof digitalIdentity>; key: string } | null>(null);
  const seenFocus = useRef<{ id: string; group: string } | null>(null);

  const snapshot = (): WaveViewState => {
    const at = loaded.current!;
    return digitalSnapshot(store.getState(), at.key, at.identity, live.current.subset);
  };

  // PER-02: the input changes (a re-run, a changed file): keep the view of what is shown before the new model replaces it.
  useEffect(() => {
    retained.current = loaded.current && loaded.current.key === live.current.key ? snapshot() : null;
    persistence.current?.value.flush();
    loaded.current = null;
    setFlag(null);
    setBanner(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new input
  }, [inputKey]);

  const apply = (view: WaveViewState, target: Ready): string[] => {
    const restored = restoreDigital(view, target.model, target.index);
    const rows = [...normalizeBits(restored.rows, (rowKey) => { const decl = target.index.resolve(rowKey); return decl < 0 ? 0 : signalAt(target.model, decl).width; })];
    store.dispatch({ type: "rows/replace", rows, record: false });
    store.dispatch({ type: "layout", ...restored.layout });
    store.dispatch(restored.range ? { type: "view/set", view: restored.range } : { type: "view/fit" });
    store.dispatch({ type: "cursor/snap", on: restored.cursors.snap });
    store.dispatch({ type: "cursor/set", which: "b", time: restored.cursors.b });
    store.dispatch({ type: "cursor/set", which: "a", time: restored.cursors.a });
    if (restored.cursors.active === "b" && restored.cursors.b !== null) store.dispatch({ type: "cursor/set", which: "b", time: restored.cursors.b });
    store.dispatch({ type: "markers/set", markers: restored.markers });
    return restored.missing;
  };

  // A finished model: restore the view (reload in place, else the saved view or the memory), then remember changes. The
  // same document read again for more signals (PRF-05) keeps what is on screen: nothing is restored over it.
  useEffect(() => {
    if (!ready || !identity) { setOpened(null); return undefined; }
    let cancelled = false;
    let unsubscribe = (): void => undefined;
    const kept = retained.current;
    retained.current = null;
    const carried = !kept && ready.carried === true && loaded.current?.key === key;
    // The model before this one is released after this commit: nothing may read it from here on.
    loaded.current = null;
    const { project, viewStore } = live.current.props;
    if (project === undefined && !viewStore) persistence.current = null;
    else if (persistence.current?.key !== key) {
      const former = live.current.props.src?.formerKey;
      persistence.current = { key, value: createViewPersistence({ key, ...(former === undefined ? {} : { formerKey: former }), ...(project === undefined ? {} : { project }), files: viewStore ?? null, onDirty: setDirty }) };
    }
    const session = persistence.current?.value ?? null;
    const follow = (changedNow: boolean): void => {
      const parts = () => { const s = store.getState(); return [s.edits.present, s.view, s.cursors, s.markers, s.layout]; };
      let last: unknown[] = parts();
      const publish = (): void => {
        session?.changed(snapshot);
        const { onViewChange } = live.current.props;
        if (onViewChange || listeners.current.size > 0) {
          const view = snapshot();
          onViewChange?.(view);
          for (const listener of listeners.current) listener(view);
        }
      };
      unsubscribe = store.subscribe(() => {
        const next = parts();
        if (next.every((value, i) => value === last[i])) return;
        last = next;
        publish();
      });
      if (changedNow) publish();
      setOpened(ready);
      live.current.props.onStatus?.({ title: live.current.name, subtitle: formatTime(ready.model.endTime, ready.model.timescale) });
    };
    if (carried) {
      loaded.current = { ready, identity, key };
      follow(true);                                   // the added rows are a change of the view
    } else {
      void (async () => {
        let chosen: { state: WaveViewState | null; chip: ViewChip | null } = { state: null, chip: null };
        // The traces are on screen while the saved view is read: what the person changes then is a change like any other.
        const shown = digitalSnapshot(store.getState(), key, identity, live.current.subset);
        if (kept) chosen = matchView(kept, identity).ok ? { state: kept, chip: null } : { state: null, chip: "mismatch" };
        else if (session) chosen = await session.open(identity);
        if (cancelled) return;
        loaded.current = { ready, identity, key };
        setChip(chosen.chip);
        setMissing(chosen.state ? apply(chosen.state, ready) : []);
        const before = chosen.state ? snapshot() : shown;
        session?.baseline(before);
        follow(serializeView(before) !== serializeView(snapshot()));
      })();
    }
    return () => { cancelled = true; unsubscribe(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per model
  }, [ready, identity]);

  useEffect(() => () => { if (loaded.current) persistence.current?.value.flush(); }, []);

  const views = (): RowView[] => {
    const at = loaded.current?.ready;
    return at ? buildRowViews(at.model, store.getState().edits.present.rows, at.index) : [];
  };
  const resolveDecls = (paths: readonly string[], target: Ready): { decls: number[]; unknown: string[] } => {
    const wanted = new Map(paths.map((path) => [path, -1]));
    const count = declCount(target.model.header);
    for (let decl = 0; decl < count; decl++) {
      for (const text of [pathAt(target.model.header, decl), keyAt(target.model.header, decl)]) if (wanted.get(text) === -1) wanted.set(text, decl);
    }
    return { decls: paths.map((path) => wanted.get(path)!).filter((decl) => decl >= 0), unknown: paths.filter((path) => wanted.get(path)! < 0) };
  };

  // INT-02: each new id once; only viewport, cursor, flag and group are overridden.
  const focus = props.focus ?? null;
  useEffect(() => {
    if (!opened || !focus || seenFocus.current?.id === focus.id || loaded.current?.ready !== opened) return;
    const { model, index } = opened;
    const ticks = ticksOf(focus.time, model);
    const previous = seenFocus.current?.group ?? null;
    // `Run stopped at {time}`: the last time in this trace, in the trace's own unit (S-FAIL step 1).
    setBanner(focus.time === "end" && focus.banner === S.failure.stopped ? fill(S.failure.stopped, { time: focusTimeText(focus, model.endTime, model) }) : focus.banner ?? null);
    if (ticks === null) { seenFocus.current = { id: focus.id, group: previous ?? "" }; setFlag(null); return; }
    const group = fill(S.focus.group, { time: focusTimeText(focus, ticks, model) });
    seenFocus.current = { id: focus.id, group };
    const named = resolveDecls(focus.rows ?? [], opened).decls.map((decl) => { index.remember(keyAt(model.header, decl), decl); return rowForDecl(model.header, decl); });
    const wanted = (named.length > 0 ? named : opened.rows).flatMap((row) => (row.type === "signal" ? [row] : []));
    store.dispatch({ type: "rows/replace", rows: focusRows(store.getState().edits.present.rows, group, wanted, previous), record: false });
    store.dispatch({ type: "view/set", view: focusWindow(focus, ticks, model, views(), store.getState().digital.clockKey), record: true });
    store.dispatch({ type: "cursor/set", which: "a", time: Math.max(0, Math.min(model.endTime, ticks)) });
    setFlag({ name: focus.flag ?? S.focus.flag, time: ticks });
    // Temporary: what the request changed is not remembered until the person changes something.
    persistence.current?.value.forget();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new request or a new model
  }, [opened, focus?.id]);

  // INT-01: with follow on, selecting a row probes it once, when the selection has settled.
  useEffect(() => {
    if (!follow || !props.onProbe) return undefined;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let last = store.getState().selection;
    const stop = store.subscribe(() => {
      const state = store.getState();
      if (state.selection === last) return;
      last = state.selection;
      if (timer !== null) clearTimeout(timer);
      const rowKey = state.anchor ?? state.selection[state.selection.length - 1];
      if (rowKey === undefined || state.selection.length === 0) return;
      timer = setTimeout(() => {
        const view = views().find((item) => item.key === rowKey);
        if (view && view.kind === "signal" && !view.missing) live.current.props.onProbe?.(view.path);
      }, FOLLOW_MS);
    });
    return () => { stop(); if (timer !== null) clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the toggle
  }, [follow, props.onProbe !== undefined, store]);

  const image = async (withCaption = caption) => {
    const at = loaded.current?.ready, root = rootRef.current;
    if (!at || !root) throw new Error(S.export.noRows);
    const state = store.getState(), shown = views();
    const style = getComputedStyle(root);
    const range = digitalRange(state.view, at.model);
    return digitalPng({
      model: at.model, views: shown, labels: displayNames(shown).labels, view: state.view, cursors: state.cursors, markers: state.markers, flag,
      nameWidth: state.layout.nameWidth, valueWidth: state.layout.valueWidth, waveWidth: state.pane.width || 640,
      palette: readPalette(style), font: readFont(style), forcedColors: isForcedColors(),
      caption: withCaption ? fill(S.export.captionText, { name: live.current.name, ...range, timescale: `${at.model.timescale.count} ${at.model.timescale.unit}` }) : null,
    });
  };
  const csv = (range: "view" | "all"): CsvResult => {
    const at = loaded.current?.ready;
    if (!at) return { ok: false, message: S.export.noRows };
    const view = store.getState().view;
    return digitalCsv({ model: at.model, rows: views(), ...(range === "view" ? { from: view.from, to: view.to } : { from: 0, to: at.model.endTime }) });
  };

  const files: FilesHost = {
    canSave: persistence.current?.value.canSave === true,
    ready: loaded.current !== null,
    save: () => {
      const session = persistence.current?.value;
      if (!session || !loaded.current) return;
      void session.save(snapshot()).then((result) => { announce(result.ok ? fill(S.view.saved, { path: session.path }) : result.message); if (result.ok) setChip(null); });
    },
    revert: () => {
      const session = persistence.current?.value, at = loaded.current;
      if (!session || !at) return;
      void session.revert(at.identity).then((chosen) => {
        const view = chosen.state;
        setChip(chosen.chip);
        setFlag(null);
        setBanner(null);
        if (view) setMissing(apply(view, at.ready));
        else {
          // No saved view: everything a view holds goes back to what the trace opens with, not only the rows and the zoom.
          setMissing([]);
          store.dispatch({ type: "rows/replace", rows: [...at.ready.rows], record: false });
          store.dispatch({ type: "layout", nameWidth: NAME_WIDTH.initial, valueWidth: VALUE_WIDTH.initial });
          store.dispatch({ type: "view/fit" });
          store.dispatch({ type: "cursor/snap", on: true });
          store.dispatch({ type: "cursor/set", which: "b", time: null });
          store.dispatch({ type: "cursor/set", which: "a", time: at.ready.cursor });
          store.dispatch({ type: "markers/set", markers: [] });
        }
        session.forget();
        announce(view ? S.view.reverted : S.view.revertedDefault);
      });
    },
    exportImage: () => {
      void image().then((png) => { downloadBlob(exportName(live.current.name, "png"), png.blob); announce(png.cut ? S.export.cut : fill(S.export.saved, { name: exportName(live.current.name, "png") })); })
        .catch((error: unknown) => announce(fill(S.export.failed, { reason: error instanceof Error ? error.message : String(error) })));
    },
    copyImage: () => {
      let cut = false;
      void copyImage(image().then((png) => { cut = png.cut; return png.blob; })).then((ok) => announce(!ok ? S.export.copyFailed : cut ? S.export.cut : S.export.copied));
    },
    exportCsv: (range) => {
      const result = csv(range);
      if (!result.ok) { announce(result.message); return; }
      downloadCsv(exportName(live.current.name, "csv"), result.parts);
      announce(fill(S.export.saved, { name: exportName(live.current.name, "csv") }));
    },
    copyValues: () => {
      const at = loaded.current?.ready;
      if (!at) return;
      const { cursors } = store.getState();
      const a = cursors.a ?? cursors.b ?? 0, b = cursors.a !== null ? cursors.b : null;
      const rows = views().filter((view) => view.kind === "signal" && !view.missing).map((view) => ({
        name: rowName(view), at: (t: number) => digitalCell(view, view.store ? changeAt(at.model.times, view.store, t) : -1),
      }));
      void copyText(valuesText(rows, a, b, (t) => formatTime(t, at.model.timescale))).then((ok) => announce(ok ? S.export.valuesCopied : S.export.valuesFailed));
    },
  };

  useImperativeHandle(props.ref, (): WaveHandle => ({
    getState: () => (loaded.current ? snapshot() : null),
    setState(value) {
      const at = loaded.current;
      const view = validateViewState(value).state;
      if (!at || !view || !matchView(view, at.identity).ok) return false;
      setMissing(apply(view, at.ready));
      return true;
    },
    getViewport: () => {
      if (!loaded.current) return null;
      const view = store.getState().view;
      return { from: tickText(view.from), to: tickText(view.to) };
    },
    setViewport({ from, to }) {
      const range = { from: Number(from), to: Number(to) };
      if (Number.isFinite(range.from) && Number.isFinite(range.to) && range.to > range.from) store.dispatch({ type: "view/set", view: range });
    },
    onViewChange(listener) { listeners.current.add(listener); return () => { listeners.current.delete(listener); }; },
    focus: () => { (rootRef.current?.querySelector<HTMLElement>('[role="slider"]') ?? rootRef.current)?.focus(); },
    addSignals(paths) {
      const at = loaded.current?.ready;
      if (!at) return [...paths];
      const found = resolveDecls(paths, at);
      const rows = found.decls.map((decl) => { at.index.remember(keyAt(at.model.header, decl), decl); return rowForDecl(at.model.header, decl); });
      if (rows.length > 0) store.dispatch({ type: "rows/add", rows });
      return found.unknown;
    },
    commands() {
      const host = hostRef.current;
      if (!host) return [];
      return commandsFor("digital", COMMANDS).map((command) => {
        const state = command.enabled(host);
        const first = command.keys[0];
        return { id: command.id, title: command.title, enabled: state.ok, ...(first ? { key: describeKey(first) } : {}), ...(state.reason ? { reason: state.reason } : {}) };
      });
    },
    runCommand(id) {
      const command = commandById(id), host = hostRef.current;
      return command && host ? runCommand(command, host).ran : false;
    },
    exportImage: (options) => image(options?.caption ?? true).then((png) => png.blob),
    exportCsv: (range = "view") => csv(range),
  }));

  /** INT-04: the lines of the (i) popover. */
  const header = (bytes: number | null): [string, string][] => {
    const at = loaded.current?.ready ?? ready;
    if (!at) return [];
    const { model } = at, declared = declCount(model.header);
    let aliased = 0;
    for (let decl = 0; decl < declared; decl++) if (isAlias(model.header, decl)) aliased++;
    const shown = flatRows(store.getState().edits.present.rows).filter((row) => row.row.type === "signal").length;
    return [
      [S.header.size, bytes === null ? S.header.unknown : `${bytes.toLocaleString("en-US")} bytes`],
      [S.header.span, formatTime(model.endTime, model.timescale)],
      [S.header.timescale, `${model.timescale.count} ${model.timescale.unit}`],
      [S.header.producer, model.producer || S.header.unknown],
      [S.header.signals, fill(S.header.signalsValue, { declared, shown, aliased })],
      [S.header.changes, model.stats.changes.toLocaleString("en-US")],
      [S.header.loadTime, `${Math.round(model.stats.loadMs)} ms`],
    ];
  };

  const openNative = props.onOpenNative
    ? () => { void Promise.resolve(live.current.props.onOpenNative?.()).then((result) => setNativeMissing(result === "not-installed")); }
    : undefined;
  const missingText = missing.length === 0 ? null : missing.length === 1 ? S.view.rowMissing : fill(S.view.rowsMissing, { n: missing.length });

  return {
    name, files, flag, banner, dismissBanner: () => setBanner(null), chip, missing, missingText, dirty, follow, toggleFollow: () => setFollow((on) => !on),
    caption, toggleCaption: () => setCaption((on) => !on), header, nativeMissing, openNative, closeNative: () => setNativeMissing(false),
  };
}

export type DigitalIntegration = ReturnType<typeof useDigitalIntegration>;
