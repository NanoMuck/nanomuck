/**
 * The digital slot of the document's UI (frozen by W3b-1, owned by W4 from then on): the controller that opens and closes the
 * panels, the dock that shows them under the rows, and what the row list needs to draw groups, dividers, bus chevrons and
 * in-place renaming. The document mounts one `DigitalPanels` and takes `host` for its command host; nothing else of the digital
 * features is known to it.
 */
import { useCallback, useMemo, useState, type ReactNode, type RefObject } from "react";
import type { MenuEntry } from "../../../ui/Menu";
import type { DigitalModel } from "../../model/types";
import { commandById, runCommand } from "../../state/commands";
import { curveEnds, curveRange } from "../../query/curve";
import { curveKind, curveRows, setCurve, setCurveSign, toggleExpand, type CurveKind } from "../../state/commands/digital";
import type { CommandHost, DigitalHost } from "../../state/commands/types";
import { describeKey } from "../../state/keymap";
import { rowKeyOf, type RowView } from "../../state/selectors";
import type { WaveStore } from "../../state/store";
import { S, fill, plural } from "../strings";
import { canExpand } from "./bits";
import { Overview, OVERVIEW_MIN_DOCUMENT_HEIGHT } from "./overview";
import { FindBox, GoToBox, MarkerTable, MeasurePanel, NamesDialog, RenameField } from "./panels";
import { groupSize, renameRow, setCollapsed } from "./rowsOps";

export type Renaming = { kind: "marker"; index: number } | { kind: "row"; key: string };

export interface DigitalController {
  host: DigitalHost;
  findOpen: boolean;
  /** Counts the times the find box was asked for, so a second `V` selects the text again. */
  findToken: number;
  gotoOpen: boolean;
  markersOpen: boolean;
  measureOpen: boolean;
  namesFor: string | null;
  renaming: Renaming | null;
  setRenaming(next: Renaming | null): void;
  closeFind(): void;
  closeGoTo(): void;
  closeMarkers(): void;
  closeMeasure(): void;
  closeNames(): void;
  /** Esc: closes an open find or go to box; says whether there was one. */
  cancel(): boolean;
}

/** The open state of the panels and the `DigitalHost` the commands call. `rootRef` is where focus returns when a panel closes. */
export function useDigitalPanels(store: WaveStore, rootRef: RefObject<HTMLElement | null>): DigitalController {
  const [findOpen, setFindOpen] = useState(false);
  const [findToken, setFindToken] = useState(0);
  const [gotoOpen, setGotoOpen] = useState(false);
  const [markersOpen, setMarkersOpen] = useState(false);
  const [measureOpen, setMeasureOpen] = useState(false);
  const [namesFor, setNamesFor] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<Renaming | null>(null);
  const refocus = useCallback(() => {
    queueMicrotask(() => rootRef.current?.querySelector<HTMLElement>('[role="slider"]')?.focus());
  }, [rootRef]);

  const host = useMemo<DigitalHost>(() => ({
    openFind: () => { setGotoOpen(false); setFindOpen(true); setFindToken((n) => n + 1); },
    openGoTo: () => { setFindOpen(false); setGotoOpen(true); },
    toggleMarkers: () => setMarkersOpen((on) => !on),
    toggleMeasure: () => setMeasureOpen((on) => !on),
    openNames: (key) => setNamesFor(key),
    rename: () => {
      const state = store.getState();
      if (state.digital.markerSel !== null) { setMarkersOpen(true); setRenaming({ kind: "marker", index: state.digital.markerSel }); return; }
      const key = state.selection.length === 1 ? state.selection[0] : undefined;
      if (key !== undefined) setRenaming({ kind: "row", key });
    },
  }), [store]);

  return {
    host, findOpen, findToken, gotoOpen, markersOpen, measureOpen, namesFor, renaming, setRenaming,
    closeFind: () => { setFindOpen(false); refocus(); },
    closeGoTo: () => { setGotoOpen(false); refocus(); },
    closeMarkers: () => { setMarkersOpen(false); setRenaming((r) => (r?.kind === "marker" ? null : r)); refocus(); },
    closeMeasure: () => { setMeasureOpen(false); refocus(); },
    closeNames: () => { setNamesFor(null); refocus(); },
    cancel: () => {
      if (findOpen) { setFindOpen(false); return true; }
      if (gotoOpen) { setGotoOpen(false); return true; }
      return false;
    },
  };
}

export interface DigitalPanelsProps {
  panels: DigitalController;
  store: WaveStore;
  model: DigitalModel;
  views: readonly RowView[];
  host: CommandHost;
  announce(text: string): void;
  /** Where the wave pane starts: the overview lines up under it. */
  gap: number;
  /** The height of the document; the overview is hidden under 300 px (NAV-08). */
  docHeight: number | null;
  /** A hidden document stops drawing and gives its canvas back (INT-03). */
  hidden?: boolean;
}

/** The dock under the rows: find, go to time, the marker table, the measure panel and the overview strip, and the names dialog. */
export function DigitalPanels(props: DigitalPanelsProps) {
  const { panels, store, model, views } = props;
  const namesRow = panels.namesFor !== null ? views.find((view) => view.key === panels.namesFor) : undefined;
  const markerRenaming = panels.renaming?.kind === "marker" ? panels.renaming.index : null;
  return (
    <>
      <div className="wave-dock">
        {/* The overview sits under the wave and before the tables: the focus order is wave, overview, tables (spec 7.5). */}
        {props.docHeight !== null && props.docHeight >= OVERVIEW_MIN_DOCUMENT_HEIGHT ? <Overview store={store} model={model} views={views} gap={props.gap} hidden={props.hidden === true} /> : null}
        {panels.findOpen ? <FindBox store={store} host={props.host} focusToken={panels.findToken} onClose={panels.closeFind} /> : null}
        {panels.gotoOpen ? <GoToBox store={store} model={model} onClose={panels.closeGoTo} /> : null}
        {panels.markersOpen ? (
          <MarkerTable
            store={store} model={model} renaming={markerRenaming} announce={props.announce} onClose={panels.closeMarkers}
            onRenaming={(index) => panels.setRenaming(index === null ? null : { kind: "marker", index })}
          />
        ) : null}
        {panels.measureOpen ? <MeasurePanel store={store} model={model} views={views} onClose={panels.closeMeasure} /> : null}
      </div>
      {namesRow ? <NamesDialog store={store} row={namesRow} announce={props.announce} onClose={panels.closeNames} /> : null}
    </>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// What the row list shows for groups, dividers and buses

export interface RowDecor {
  lead(view: RowView): ReactNode;
  trail(view: RowView): ReactNode;
  rename: { key: string; onCommit(text: string): void; onCancel(): void } | null;
  extraMenu(view: RowView, keys: string[]): MenuEntry[];
}

export function rowDecor(host: CommandHost, store: WaveStore, panels: DigitalController, announce: (text: string) => void): RowDecor {
  const R = S.digital.row;
  const toggleGroup = (key: string) => {
    const rows = store.getState().edits.present.rows;
    const group = rows.find((row) => rowKeyOf(row) === key);
    if (!group || group.type !== "group") return;
    const next = setCollapsed(rows, key, !group.collapsed);
    if (next) store.dispatch({ type: "rows/replace", rows: next });
  };
  const commitRow = (key: string, text: string) => {
    panels.setRenaming(null);
    const result = renameRow(store.getState().edits.present.rows, key, text);
    if ("error" in result) { announce(result.error === "empty" ? S.digital.say.nameEmpty : fill(S.digital.say.nameTaken, { name: text.trim() })); return; }
    if (result.key === key) return;
    store.dispatch({ type: "rows/replace", rows: result.rows });
    store.dispatch({ type: "select", keys: [result.key], anchor: result.key });
    announce(fill(S.digital.say.renamed, { name: result.key.slice(result.key.indexOf(":") + 1) }));
  };
  const item = (id: string): MenuEntry | null => {
    const command = commandById(id);
    if (!command) return null;
    const state = command.enabled(host);
    const key = command.keys[0];
    return {
      kind: "item", id: command.id, label: state.ok ? command.title : `${command.title} (${state.reason ?? ""})`, disabled: !state.ok,
      ...(key ? { shortcut: describeKey(key) } : {}), onSelect: () => { runCommand(command, host); },
    };
  };
  // A bus as numbers or as a curve; the sign and the height only while it is one.
  const curveMenu = (view: RowView, keys: string[]): MenuEntry[] => {
    if (curveRows([view]).length === 0) return [];
    const buses = curveRows(host.views.filter((row) => keys.includes(row.key))), C = S.digital.curve;
    const kinds = (["numbers", "steps", "line"] as const).map((kind: CurveKind): MenuEntry => ({ kind: "check", id: `curve-${kind}`, label: C[kind], checked: curveKind(view) === kind, onSelect: () => setCurve(host, buses, kind) }));
    const more: (MenuEntry | null)[] = view.curve
      ? [{ kind: "check", id: "curve-signed", label: C.signed, checked: view.curve.signed, onSelect: () => setCurveSign(host, curveRows(buses, true), !view.curve!.signed) }, item("rows.higher"), item("rows.lower")]
      : [];
    return [{ kind: "heading", id: "h-curve", label: C.heading }, ...kinds, ...more.filter((entry): entry is MenuEntry => entry !== null), { kind: "separator", id: "s-curve" }];
  };
  const chevron = (open: boolean, label: string, kind: string, onClick: () => void): ReactNode => (
    <button
      type="button" className="wave-chevron" data-chevron={kind} aria-expanded={open} aria-label={label} tabIndex={-1}
      onClick={(event) => { event.stopPropagation(); onClick(); }} onDoubleClick={(event) => event.stopPropagation()}
    >
    </button>
  );
  const renaming = panels.renaming?.kind === "row" ? panels.renaming.key : null;
  return {
    lead: (view) => {
      if (view.kind === "group") return chevron(!view.collapsed, fill(view.collapsed ? R.openGroup : R.closeGroup, { name: view.label }), "group", () => toggleGroup(view.key));
      if (view.kind === "signal" && view.bitOf === undefined && view.width > 1 && (view.expanded === true || canExpand(view.store, view.width))) {
        return chevron(view.expanded === true, fill(view.expanded ? R.collapseBus : R.expandBus, { name: view.label }), "bus", () => toggleExpand(host, view.key));
      }
      return null;
    },
    trail: (view) => {
      if (view.curve && view.store && host.model) {
        const range = curveRange(host.model.times, view.store, view.width, view.curve, store.getState().view);
        const kind = S.digital.curve[curveKind(view)].toLowerCase();
        return <span className="wave-sr-only">{range ? fill(S.digital.curve.spoken, { kind, ...curveEnds(range) }) : fill(S.digital.curve.spokenNone, { kind })}</span>;
      }
      if (view.kind !== "group") return null;
      const group = store.getState().edits.present.rows.find((row) => rowKeyOf(row) === view.key);
      return <span className="wave-row-note">{plural(group ? groupSize(group) : 0, S.signal, S.signals)}</span>;
    },
    rename: renaming === null ? null : { key: renaming, onCommit: (text) => commitRow(renaming, text), onCancel: () => panels.setRenaming(null) },
    extraMenu: (view, keys) => {
      const ids = view.kind === "group" ? ["rows.rename", "rows.ungroup"] : view.kind === "divider" ? ["rows.rename"]
        : [...(view.width > 1 && view.bitOf === undefined ? ["rows.expand", "rows.names"] : []), "rows.group"];
      const entries = [...ids, "rows.divider"].map(item).filter((entry): entry is MenuEntry => entry !== null);
      return entries.length === 0 ? [] : [...curveMenu(view, keys), ...entries, { kind: "separator", id: "s-digital" }];
    },
  };
}

export { RenameField };
