/**
 * The name column (SIG-04, SIG-07, SIG-12, FMT-01): the rows as a `role="listbox"` of options with a roving tab stop, a
 * colour swatch, the name (leaf plus range, the full path as tooltip) and a row menu for radix, colour, copy path and remove.
 * Only the rows in view are in the DOM (B10). Names are untrusted text and only ever reach React text nodes and props.
 */
import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { MenuList, type MenuEntry } from "../../ui/Menu";
import { ContextMenu } from "./ContextMenu";
import type { Radix } from "../model/types";
import { RADIX_CYCLE, decimalAllowed } from "../query/radix";
import type { RowView } from "../state/selectors";
import { RULER_HEIGHT, visibleRows, type PaneGeometry } from "../view/layout";
import { RenameField } from "./digital/panels";
import { WAVE_SIGNAL_MIME } from "./SignalTree";
import { S, fill } from "./strings";

export type SelectMode = "replace" | "toggle" | "range";

export interface RowListProps {
  views: readonly RowView[];
  /** One display label per view (the shortest unique suffix; see `displayNames`). */
  labels: readonly string[];
  /** The scope every row shares, shown once. */
  badge: string;
  geometry: PaneGeometry;
  width: number;
  selected: ReadonlySet<string>;
  /** The row that holds the roving tab stop. */
  active: string | null;
  onSelect(view: RowView, mode: SelectMode): void;
  /** A plain click or Enter on a signal of the file: the host cross-probes (`onProbe`). */
  onActivate(view: RowView, by: "click" | "key"): void;
  onRadix(keys: string[], radix: Radix): void;
  onColor(keys: string[], color: number | undefined): void;
  onRemove(keys: string[]): void;
  onCopyPath(view: RowView): void;
  onScroll(deltaPx: number): void;
  /** Drag reorder (SIG-04): move these top-level rows before the row with key `before` (null: to the end). */
  onReorder?(keys: string[], before: string | null): void;
  /** Signals dropped from the signal tree: the text of the drag data, which the host validates. */
  onDropText?(text: string): void;
  /** W4: what sits before a row's swatch (the chevrons of groups and buses) and after its name (a group's summary). */
  lead?(view: RowView): ReactNode;
  trail?(view: RowView): ReactNode;
  /** W4: the group or divider whose name is edited in place. */
  rename?: { key: string; onCommit(text: string): void; onCancel(): void } | null;
  /** A double click on the name of a group or divider. */
  onRename?(view: RowView): void;
  /** W4: entries of the row menu, above Remove. */
  extraMenu?(view: RowView, keys: string[]): MenuEntry[];
}

/** Where a dragged row would land: the top-level row it goes before, or null for the end. */
export function dropTarget(views: readonly RowView[], index: number): string | null {
  for (let i = Math.max(0, index); i < views.length; i++) if (views[i]!.depth === 0) return views[i]!.key;
  return null;
}

interface MenuState { key: string; x: number; y: number }

function menuEntries(view: RowView, keys: string[], props: RowListProps): MenuEntry[] {
  const entries: MenuEntry[] = [];
  if (view.kind === "signal" && view.width > 1) {
    entries.push({ kind: "heading", id: "h-radix", label: S.menuRadix });
    const options: Radix[] = view.names ? [...RADIX_CYCLE, "names"] : [...RADIX_CYCLE];
    for (const radix of options) {
      const tooWide = (radix === "udec" || radix === "sdec") && !decimalAllowed(view.width);
      entries.push({
        kind: "check", id: `radix-${radix}`, label: tooWide ? `${S.radix[radix]} (${S.tooWideForDecimal})` : S.radix[radix],
        checked: (view.radix ?? "hex") === radix, disabled: tooWide, onSelect: () => props.onRadix(keys, radix),
      });
    }
    entries.push({ kind: "separator", id: "s-radix" });
  }
  if (view.kind === "signal") {
    entries.push({ kind: "heading", id: "h-colour", label: S.menuColour });
    // One row of swatches: the default first, then the eight trace colours.
    entries.push({ kind: "check", id: "colour-default", label: S.menuDefaultColour, swatch: 0, checked: view.color === undefined, onSelect: () => props.onColor(keys, undefined) });
    for (let n = 1; n <= 8; n++) entries.push({ kind: "check", id: `colour-${n}`, label: fill(S.menuColourN, { n }), swatch: n, checked: view.color === n, onSelect: () => props.onColor(keys, n) });
    entries.push({ kind: "separator", id: "s-colour" });
    entries.push({ kind: "item", id: "copy", label: S.menuCopyPath, onSelect: () => props.onCopyPath(view) });
  }
  if (props.extraMenu) entries.push(...props.extraMenu(view, keys));
  entries.push({ kind: "item", id: "remove", label: S.menuRemove, shortcut: "Delete", onSelect: () => props.onRemove(keys) });
  return entries;
}

export function RowList(props: RowListProps) {
  const { views, labels, badge, geometry, width, selected, active } = props;
  const list = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const drag = useRef<{ keys: string[]; startY: number; started: boolean } | null>(null);
  const suppressClick = useRef(false);
  const [drop, setDrop] = useState<number | null>(null);

  // The tab stop follows the active row; when focus is inside the list it moves with it (arrow keys through the commands).
  useEffect(() => {
    const element = list.current;
    if (!element || !element.contains(document.activeElement)) return;
    const target = element.querySelector<HTMLElement>('[data-active="true"]');
    if (target && target !== document.activeElement) target.focus();
  }, [active, geometry.scrollTop]);

  // A row that is removed or scrolled away takes the focus with it, and then no key reaches the viewer (Ctrl+Z after Delete). The active row
  // takes it over, or the list when that row is not drawn. A focus that was moved away before is left where it is.
  const focused = useRef<string | null>(null);
  useEffect(() => {
    const drawn = () => Array.from(list.current?.querySelectorAll<HTMLElement>("[data-row]") ?? []).some((row) => row.dataset.row === focused.current);
    if (focused.current === null || document.activeElement !== document.body || drawn()) return;
    focused.current = null;
    (list.current?.querySelector<HTMLElement>('[data-active="true"]') ?? list.current)?.focus({ preventScroll: true });
  }, [views, geometry.scrollTop]);

  useEffect(() => {
    if (!menu) return undefined;
    const close = (event: Event) => { if (!(event.target as Element | null)?.closest?.(".wave-row-menu")) setMenu(null); };
    document.addEventListener("pointerdown", close, true);
    return () => document.removeEventListener("pointerdown", close, true);
  }, [menu]);

  const { first, last } = visibleRows(geometry);
  const options = [];
  for (let index = first; index < last; index++) {
    const view = views[index];
    if (!view) continue;
    const isSelected = selected.has(view.key);
    const isActive = (active ?? views[0]?.key) === view.key;
    const open = (event: MouseEvent | KeyboardEvent, x: number, y: number) => {
      event.preventDefault();
      if (!isSelected) props.onSelect(view, "replace");
      setMenu({ key: view.key, x, y });
    };
    options.push(
      <div
        key={view.key} role="option" aria-selected={isSelected} id={`wave-row-${index}`} data-row={view.key} data-depth={view.depth} data-active={isActive ? true : undefined}
        tabIndex={isActive ? 0 : -1} title={view.missing ? `${view.path} (${S.notInFile})` : view.path}
        className={`wave-row wave-row-${view.kind}${isSelected ? " is-selected" : ""}${view.missing ? " is-missing" : ""}${view.depth > 0 ? " is-nested" : ""}${view.bitOf === undefined ? "" : " is-bit"}`}
        style={{ top: index * geometry.rowHeight - geometry.scrollTop, height: geometry.rowHeight }}
        onPointerDown={(event: PointerEvent) => {
          if (event.button !== 0 || view.kind !== "signal" || !props.onReorder || view.depth > 0) return;
          const keys = isSelected ? views.filter((v) => selected.has(v.key) && v.depth === 0).map((v) => v.key) : [view.key];
          drag.current = { keys, startY: event.clientY, started: false };
        }}
        onClick={(event) => {
          if (suppressClick.current) { suppressClick.current = false; return; }
          const mode = event.shiftKey ? "range" : event.ctrlKey || event.metaKey ? "toggle" : "replace";
          props.onSelect(view, mode);
          if (mode === "replace" && event.detail < 2 && view.kind === "signal" && !view.missing) props.onActivate(view, "click");
        }}
        onDoubleClick={(event) => { if (view.kind !== "signal" && !(event.target as Element).closest("button, input")) props.onRename?.(view); }}
        onContextMenu={(event) => open(event, event.clientX, event.clientY)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && drag.current) { event.preventDefault(); event.stopPropagation(); drag.current = null; setDrop(null); return; }
          if (event.key === "Enter" && view.kind === "signal" && !view.missing) { event.preventDefault(); props.onActivate(view, "key"); }
          else if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
            const box = event.currentTarget.getBoundingClientRect();
            open(event, box.left + 16, box.bottom);
          }
        }}
      >
        {props.lead?.(view)}
        {view.kind === "signal" ? <span className="wave-swatch" aria-hidden="true" data-color={view.color} /> : null}
        {props.rename && props.rename.key === view.key ? (
          <RenameField initial={view.label} label={S.digital.row.renameField} onCommit={props.rename.onCommit} onCancel={props.rename.onCancel} />
        ) : <span className="wave-row-name">{labels[index] ?? view.label}</span>}
        {props.trail?.(view)}
        {view.kind === "signal" && !view.missing && (!view.store || view.store.n === 0) ? <span className="wave-row-note">{S.notDumped}</span> : null}
        {view.kind === "signal" && view.alias ? <span className="wave-row-note">{S.sharesStore}</span> : null}
      </div>,
    );
  }

  const menuView = menu ? views.find((view) => view.key === menu.key) : undefined;
  const menuKeys = menuView ? (selected.has(menuView.key) ? [...selected] : [menuView.key]) : [];
  return (
    <div
      className="wave-names" style={{ width }} onWheel={(event) => { if (!event.ctrlKey) props.onScroll(event.deltaY); }}
      onDragOver={(event: DragEvent) => {
        if (props.onDropText && Array.from(event.dataTransfer?.types ?? []).includes(WAVE_SIGNAL_MIME)) { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; }
      }}
      onDrop={(event: DragEvent) => {
        const text = props.onDropText ? event.dataTransfer?.getData(WAVE_SIGNAL_MIME) : "";
        if (text) { event.preventDefault(); props.onDropText?.(text); }
      }}
    >
      <div className="wave-names-head" style={{ height: RULER_HEIGHT }}>
        {badge ? <span className="wave-scope-badge" title={S.scopeBadgeTitle}>{fill(S.scopeBadge, { scope: badge })}</span> : null}
      </div>
      <div
        ref={list} role="listbox" aria-label={S.rowList} aria-multiselectable="true" className="wave-rows-body" tabIndex={-1}
        style={{ height: Math.max(0, geometry.height - RULER_HEIGHT) }}
        onFocus={(event) => { focused.current = event.target.closest<HTMLElement>("[data-row]")?.dataset.row ?? null; }}
        onBlur={() => { focused.current = null; }}
        onPointerMove={(event: PointerEvent) => {
          const d = drag.current;
          if (!d) return;
          if (!d.started && Math.abs(event.clientY - d.startY) < 4) return;
          // The pointer is captured only once a drag has started: capturing it at pointer down retargets the click to the list, and a plain click never selects.
          if (!d.started) { d.started = true; try { list.current?.setPointerCapture?.(event.pointerId); } catch { /* a synthetic pointer */ } }
          const top = list.current?.getBoundingClientRect().top ?? 0;
          setDrop(Math.max(0, Math.min(views.length, Math.round((event.clientY - top + geometry.scrollTop) / geometry.rowHeight))));
        }}
        onPointerUp={() => {
          const d = drag.current;
          drag.current = null;
          const at = drop;
          setDrop(null);
          if (!d || !d.started || at === null) return;
          suppressClick.current = true;
          setTimeout(() => { suppressClick.current = false; }, 0);
          props.onReorder?.(d.keys, dropTarget(views, at));
        }}
        onPointerCancel={() => { drag.current = null; setDrop(null); }}
      >
        {options}
        {drop !== null ? <div className="wave-drop-line" aria-hidden="true" style={{ top: drop * geometry.rowHeight - geometry.scrollTop }} /> : null}
      </div>
      {menu && menuView ? (
        <ContextMenu x={menu.x} y={menu.y} className="wave-row-menu" onClose={() => setMenu(null)}>
          <MenuList
            entries={menuEntries(menuView, menuKeys, props)} label={S.rowMenu}
            onDismiss={() => { setMenu(null); Array.from(list.current?.querySelectorAll<HTMLElement>("[data-row]") ?? []).find((el) => el.dataset.row === menu.key)?.focus(); }}
          />
        </ContextMenu>
      ) : null}
    </div>
  );
}
