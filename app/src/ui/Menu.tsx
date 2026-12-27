import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { layerProps } from "./util";
import "./ui.css";

/**
 * One row of a menu. Toggles are `check` rows (role menuitemcheckbox); headings are visual only. A `submenu` row opens its entries in
 * place of the list (with a Back row on top); it is how one button holds File, Panels and Help without a second popup. A disabled row
 * may say why in `reason`: it is the row's tooltip and its accessible description. `gone`: the reason once the row has left the entries
 * while its menu is open (see `steady` of MenuList).
 */
export type MenuEntry =
  | { kind?: "item"; id: string; label: string; onSelect: () => void; disabled?: boolean; shortcut?: string; reason?: string; gone?: string }
  | { kind: "check"; id: string; label: string; checked: boolean; onSelect: () => void; disabled?: boolean; shortcut?: string; reason?: string; /** One of a row of colour swatches (the stylesheet draws it; the label stays its name). Left and Right move along the row. */ swatch?: number }
  | { kind: "submenu"; id: string; label: string; entries: MenuEntry[]; disabled?: boolean; reason?: string }
  | { kind: "separator"; id: string }
  | { kind: "heading"; id: string; label: string };

type Submenu = Extract<MenuEntry, { kind: "submenu" }>;
type Actionable = Exclude<MenuEntry, { kind: "separator" | "heading" }>;
const actionable = (entry: MenuEntry): entry is Actionable => entry.kind !== "separator" && entry.kind !== "heading";

/** What a row is known by: its id. An id that stands twice names nobody: the sort and the words of the row count then too, so that no row takes the place of another. */
const knownBy = (...lists: MenuEntry[][]) => {
  const twice = new Set(lists.flatMap(rows => rows.map(row => row.id).filter((id, at, ids) => ids.indexOf(id) !== at)));
  return (row: MenuEntry) => twice.has(row.id) ? [row.id, actionable(row) ? "row" : row.kind, "label" in row ? row.label : ""].join("\n") : row.id;
};
const GONE = "This has changed while the menu was open. Open the menu again.";
/** The rows of an open list keep their places, because a press may be on its way to one of them: a row that has left the entries stays and is switched off, and a new one comes at the end. */
const inPlace = (before: MenuEntry[], now: MenuEntry[]): MenuEntry[] => {
  const name = knownBy(before, now), live = new Map(now.map(entry => [name(entry), entry])), known = new Set(before.map(name));
  return [...before.map(entry => live.get(name(entry)) ?? (actionable(entry) ? { ...entry, disabled: true, reason: ("gone" in entry && entry.gone) || GONE } : entry)), ...now.filter(entry => !known.has(name(entry)) && actionable(entry))];
};

export type MenuDismiss = "escape" | "tab" | "select";
const BACK_ID = "menu-back";
/** A mouse that rests this long on a submenu row opens it. It counts from the last movement: a mouse on its way to another row opens nothing. */
const REST_MS = 200;
/** A press this soon after a list came by itself was begun for the row that stood there before. */
const MEANT_MS = 600;
type Box = Pick<DOMRect, "left" | "top" | "right" | "bottom">;
/** Where the mouse was last seen over a menu, and the row it was on. A list that comes under a mouse that stands still is not a movement. */
let mouse: { x: number; y: number; row: Box | null } = { x: -1, y: -1, row: null };
/** On this place, or so near its edge that a hand that trembles gets there. */
const near = (box: Box | null, { clientX: x, clientY: y }: { clientX: number; clientY: number }) => box !== null && x > box.left - 4 && x < box.right + 4 && y > box.top - 4 && y < box.bottom + 4;

/**
 * The list of a menu: roving tabindex (one item is tabbable, the others are reached with the arrow keys),
 * Home and End, Escape. Disabled rows are skipped. The caller decides where it is shown and what dismissing does.
 * With `back`, the list opens a level below another: its first row goes back, ArrowLeft too.
 */
export function MenuList({ entries, label, start = "first", onDismiss, onSubmenu, back, className, id, beforeSelect, rested = false, steady = false }: {
  entries: MenuEntry[]; label: string; start?: "first" | "last"; onDismiss: (reason: MenuDismiss) => void;
  /** A submenu row was chosen (Enter, click or ArrowRight), or the mouse rested on it (`rested`). The list itself stays as it is. */
  onSubmenu?: (entry: Submenu, rested?: boolean) => void;
  /** This list came by itself under a mouse that rested: a press that was meant for the row before it runs nothing here. */
  rested?: boolean;
  /** The entries can change by themselves while the list is open: no row moves then. */
  steady?: boolean;
  /** The way back to the level above: a first row, and ArrowLeft. */
  back?: { label: string; onBack: () => void };
  className?: string; id?: string;
  /** Runs just before the action of a chosen row, while the list is still shown. */
  beforeSelect?: () => void;
}) {
  const placed = useRef(entries);
  placed.current = steady ? inPlace(placed.current, entries) : entries;
  const rows: MenuEntry[] = back ? [{ id: BACK_ID, label: `‹ ${back.label}`, onSelect: back.onBack }, ...placed.current] : placed.current;
  const enabled = rows.flatMap((entry, index) => actionable(entry) && !entry.disabled ? [index] : []);
  const items = useRef(new Map<number, HTMLButtonElement>());
  const [current, setCurrent] = useState(() => (start === "last" ? enabled.at(-1) : (back ? enabled[1] : undefined) ?? enabled[0]) ?? -1);
  useEffect(() => { items.current.get(current)?.focus(); }, []); // first focus only
  const move = (to: number | undefined) => { if (to === undefined) return; setCurrent(to); items.current.get(to)?.focus(); };
  const typed = useRef({ text: "", timer: 0 });
  useEffect(() => () => window.clearTimeout(typed.current.timer), []);
  /** Typeahead: a letter jumps to the next row that starts with it; more letters within 700 ms narrow the prefix. */
  const typeahead = (char: string) => {
    const state = typed.current;
    window.clearTimeout(state.timer);
    state.text += char.toLowerCase();
    state.timer = window.setTimeout(() => { state.text = ""; }, 700);
    const count = enabled.length;
    const prefix = [...state.text].every(letter => letter === state.text[0]) ? state.text[0]! : state.text; // "ss" cycles the rows starting with s
    const first = enabled.indexOf(current) + (prefix.length === 1 ? 1 : 0);
    const order = enabled.map((_, step) => enabled[(((first + step) % count) + count) % count]!);
    move(order.find(index => (rows[index] as Actionable).label.toLowerCase().startsWith(prefix)));
  };
  const resting = useRef(0);
  const stopRest = () => window.clearTimeout(resting.current);
  useEffect(() => stopRest, []);
  /** The list came under the mouse: until the mouse has left the place of the row it was on, no row opens by itself. */
  const [came] = useState(() => ({ time: Date.now(), row: mouse.row }));
  const left = useRef(false), stray = useRef(false);
  const onMove = (event: ReactPointerEvent<HTMLButtonElement>, entry: Actionable) => {
    if (event.pointerType !== "mouse" || (event.clientX === mouse.x && event.clientY === mouse.y)) return;
    mouse = { x: event.clientX, y: event.clientY, row: event.currentTarget.getBoundingClientRect() };
    stopRest();
    left.current ||= !near(came.row, event);
    if (left.current && entry.kind === "submenu" && !entry.disabled) resting.current = window.setTimeout(() => onSubmenu?.(entry, true), REST_MS);
  };
  const choose = (entry: Actionable) => {
    if (entry.disabled) return;
    if (entry.kind === "submenu") { onSubmenu?.(entry); return; }
    if (entry.id !== BACK_ID) beforeSelect?.();
    entry.onSelect();
    if (entry.id === BACK_ID) return; // going back keeps the menu open
    onDismiss("select");
  };
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    stopRest();
    // The row with the focus can have been switched off meanwhile: the arrows go on from its place.
    const at = enabled.indexOf(current), below = enabled.find(index => index > current), above = enabled.filter(index => index < current).at(-1);
    const count = enabled.length;
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onDismiss("escape"); return; }
    if (event.key === "Tab") { onDismiss("tab"); return; }
    const inSwatches = (row: MenuEntry | undefined) => row?.kind === "check" && row.swatch !== undefined;
    if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && inSwatches(rows[current])) {
      const to = enabled[at + (event.key === "ArrowRight" ? 1 : -1)];
      event.preventDefault();
      if (to !== undefined && inSwatches(rows[to])) move(to);
      return;
    }
    if (event.key === "ArrowLeft" && back) { event.preventDefault(); back.onBack(); return; }
    if (event.key === "ArrowRight") {
      const row = rows[current];
      if (row && row.kind === "submenu" && !row.disabled) { event.preventDefault(); onSubmenu?.(row); }
      return;
    }
    if (!count) return;
    if (event.key === "ArrowDown") { event.preventDefault(); move(below ?? enabled[0]); }
    else if (event.key === "ArrowUp") { event.preventDefault(); move(above ?? enabled.at(-1)); }
    else if (event.key === "Home") { event.preventDefault(); move(enabled[0]); }
    else if (event.key === "End") { event.preventDefault(); move(enabled.at(-1)); }
    else if (event.key.length === 1 && event.key !== " " && !event.ctrlKey && !event.metaKey && !event.altKey) typeahead(event.key);
  };
  return <div role="menu" id={id} aria-label={label} className={`ui-menu-list${className ? ` ${className}` : ""}`} onKeyDown={onKeyDown}>
    {rows.map((entry, index) => {
      if (entry.kind === "separator") return <div key={entry.id} role="separator" className="ui-menu-sep" />;
      if (entry.kind === "heading") return <div key={entry.id} aria-hidden="true" className="ui-menu-heading">{entry.label}</div>;
      const toggle = entry.kind === "check";
      const sub = entry.kind === "submenu";
      const shortcut = sub ? undefined : entry.shortcut;
      const why = entry.disabled ? entry.reason : undefined;
      return <button key={entry.id} type="button" role={toggle ? "menuitemcheckbox" : "menuitem"}
        aria-checked={toggle ? entry.checked : undefined} aria-disabled={entry.disabled ? true : undefined} aria-haspopup={sub ? "menu" : undefined}
        aria-keyshortcuts={shortcut} aria-description={why} title={why ?? (toggle && entry.swatch !== undefined ? entry.label : undefined)} tabIndex={index === current ? 0 : -1} className="ui-menu-item" data-back={entry.id === BACK_ID ? "" : undefined}
        data-swatch={toggle ? entry.swatch : undefined}
        ref={node => { if (node) items.current.set(index, node); else items.current.delete(index); }}
        onFocus={() => setCurrent(index)}
        onPointerMove={event => onMove(event, entry)} onPointerLeave={event => { stopRest(); left.current ||= !near(came.row, event); }}
        onPointerDown={event => { stopRest(); stray.current = rested && Date.now() - came.time < MEANT_MS && near(came.row, event); }}
        onClick={event => { if (event.detail > 0 && stray.current) return; choose(entry); }}>
        <span className="ui-menu-mark" aria-hidden="true">{toggle && entry.checked ? "✓" : ""}</span>
        <span className="ui-menu-label">{entry.label}</span>
        {shortcut && <kbd className="ui-menu-keys">{shortcut}</kbd>}
        {sub && <span className="ui-menu-keys" aria-hidden="true">›</span>}
      </button>;
    })}
  </div>;
}

/**
 * A button that opens a menu. Enter, Space and ArrowDown open it on the first item, ArrowUp on the last;
 * Escape closes it and returns focus to the button; choosing an item closes it and returns focus to the button
 * unless the action moved focus somewhere else. A submenu row replaces the list with its own (Escape or the Back row returns).
 */
export function Menu({ label, trigger, entries, align = "end", triggerClassName, testId }: {
  label: string; trigger: ReactNode; entries: MenuEntry[]; align?: "start" | "end"; triggerClassName?: string; testId?: string;
}) {
  const [open, setOpen] = useState<"first" | "last" | null>(null);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  /** The submenus entered, outermost first (by id, so the list below follows the live entries). */
  const [path, setPath] = useState<string[]>([]);
  /** The list on screen came by itself, because the mouse rested on its row. */
  const rested = useRef(false);
  const menuId = useId();
  const button = useRef<HTMLButtonElement>(null);
  const openAt = (start: "first" | "last") => { mouse = { ...mouse, row: null }; setAnchor(button.current?.getBoundingClientRect() ?? null); setPath([]); rested.current = false; setOpen(start); };
  const close = () => { setOpen(null); setPath([]); };
  const dismiss = (reason: MenuDismiss) => {
    if (reason === "escape" && path.length) { rested.current = false; setPath(previous => previous.slice(0, -1)); return; }
    close();
    if (reason === "escape") button.current?.focus();
    else if (reason === "tab") button.current?.focus(); // the browser then moves on from the button, not from the removed menu
    else if (reason === "select") queueMicrotask(() => { const active = document.activeElement; if (!active || active === document.body) button.current?.focus(); });
  };
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      const target = event.target as Element | null;
      if (button.current?.contains(target) || target?.closest?.(".ui-menu-pop")) return;
      close();
    };
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", close);
    return () => { document.removeEventListener("pointerdown", outside, true); window.removeEventListener("resize", close); };
  }, [open]);
  // The entries on screen: follow the path through the live entries.
  let levels: { label: string; entries: MenuEntry[] }[] = [{ label, entries }];
  for (const id of path) {
    const parent = levels[levels.length - 1]!;
    const next = parent.entries.find((entry): entry is Submenu => entry.kind === "submenu" && entry.id === id);
    if (!next) break;
    levels = [...levels, { label: next.label, entries: next.entries }];
  }
  // A submenu that has gone leaves the menu at its parent. That list came by itself, too.
  if (levels.length <= path.length) { rested.current = true; setPath(path.slice(0, levels.length - 1)); }
  const shown = levels[levels.length - 1]!;
  const above = levels[levels.length - 2];
  const top = (anchor?.bottom ?? 0) + 4;
  return <>
    <button ref={button} type="button" className={`ui-menu-trigger${triggerClassName ? ` ${triggerClassName}` : ""}`} aria-haspopup="menu" aria-expanded={open !== null} aria-controls={open ? menuId : undefined}
      aria-label={label} data-testid={testId} onClick={() => open ? close() : openAt("first")}
      onKeyDown={event => {
        if (event.key === "ArrowDown") { event.preventDefault(); openAt("first"); }
        else if (event.key === "ArrowUp") { event.preventDefault(); openAt("last"); }
      }}>{trigger}</button>
    {open && createPortal(
      <div className="ui-menu-pop" {...layerProps} style={{ top, maxHeight: `calc(100vh - ${top + 8}px)`, ...(align === "end" ? { right: Math.max(8, window.innerWidth - (anchor?.right ?? 0)) } : { left: Math.max(8, anchor?.left ?? 0) }) }}>
        {/* The focus goes back to the button before the action runs: a dialog that the action opens then returns it there, not to a row that is gone. */}
        <MenuList key={path.join("/") || "root"} id={menuId} entries={shown.entries} label={shown.label} start={path.length ? "first" : open} onDismiss={dismiss}
          steady beforeSelect={() => button.current?.focus()}
          rested={rested.current} onSubmenu={(entry, byRest = false) => { rested.current = byRest; setPath(previous => [...previous, entry.id]); }}
          back={above ? { label: above.label, onBack: () => { rested.current = false; setPath(previous => previous.slice(0, -1)); } } : undefined} />
      </div>, document.body)}
  </>;
}
