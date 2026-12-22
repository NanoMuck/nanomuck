/**
 * The strip (INT-03, docs/WAVEFORM_V2.md 4.1): the tools of a document. With a `toolsHost` the shell passes, the strip renders
 * into the host's own strip by portal; without one the viewer draws its compact toolbar itself. What fits follows the width of
 * the document (a container query by `ResizeObserver`, never the viewport): the rest moves into the `...` menu, so every command
 * has a menu path and a disabled one says why. The Signals button opens the browser, Table swaps the canvas for the tables, and
 * the (i) popover holds the short help. In the dock strip (`compact`) the zoom pair is one group that stays at every width, and
 * the `tight` layout moves Table into the `...` menu.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { usePanelMenuEntries } from "../../components/panelMenu";
import { useViewerInfo } from "../../components/ViewerDocument";
import { MenuList, type MenuEntry } from "../../ui/Menu";
import { ContextMenu } from "./ContextMenu";
import { Popover } from "../../ui/Popover";
import { COMMANDS, commandById, type Command, type CommandHost } from "../state/commands";
import { describeKey } from "../state/keymap";
import { S, fill } from "./strings";

/** `tight` is only for the dock strip, which shares its row with the tabs and the tools of the viewer document. */
export type StripLayout = "wide" | "medium" | "narrow" | "tight";

/** The strip's layout from the width of the document in CSS px (unknown: wide). */
export function stripLayout(width: number | null): StripLayout {
  if (width === null || width >= 720) return "wide";
  return width >= 480 ? "medium" : "narrow";
}

/** The tools in priority order: the highest tier that fits the layout stays in the strip, the rest goes to the `...` menu. */
const TOOLS: readonly { id: string; tier: 0 | 1 | 2 }[] = [
  { id: "time.fit", tier: 0 }, { id: "time.zoomOut", tier: 1 }, { id: "time.zoomIn", tier: 1 }, { id: "view.undo", tier: 2 }, { id: "view.redo", tier: 2 },
  { id: "find.open", tier: 1 }, { id: "markers.table", tier: 1 }, { id: "view.measure", tier: 2 },
];
const MAX_TIER: Record<StripLayout, number> = { wide: 2, medium: 1, narrow: 0, tight: 0 };
/** In the shell strip the zoom pair stays in the strip at every width, as the two marks of one group named Zoom. */
const ZOOM_MARKS: Readonly<Record<string, string>> = { "time.zoomOut": S.strip.zoomOutMark, "time.zoomIn": S.strip.zoomInMark };

export interface StripProps {
  host: CommandHost;
  layout: StripLayout;
  run(command: Command): void;
  /** The signal browser button; the analog document shows it only for its narrow trace popover, with its own label (W5a). */
  signals?: { open: boolean; count: number; controls: string; onToggle(): void; label?: string } | undefined;
  /** The tools and their tiers (default: the digital ones). */
  tools?: readonly { id: string; tier: 0 | 1 | 2 }[] | undefined;
  /** Toggle state of the tools that are modes (`aria-pressed`). */
  pressed?: Readonly<Record<string, boolean>> | undefined;
  table: { on: boolean; onToggle(): void };
  /** Commands that live in the `...` menu whatever the width (the shortcut sheet). */
  menuOnly: readonly string[];
  /** The shell's strip, when it passes one. */
  toolsHost?: HTMLElement | null | undefined;
  /** The tools are in the dock strip: the zoom pair is one compact group that never leaves it. */
  compact?: boolean | undefined;
  /** More entries of the `...` menu, after the commands (toggles that are not commands). */
  menuExtra?: readonly MenuEntry[] | undefined;
  info?: ReactNode;
  /** W6: Save view, Export and follow selection. */
  extra?: ReactNode;
}

export function Strip(props: StripProps) {
  const { host, layout } = props;
  const [menuOpen, setMenuOpen] = useState(false);
  const [place, setPlace] = useState({ x: 0, y: 0 });
  const more = useRef<HTMLButtonElement>(null);
  const wrap = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!menuOpen) return undefined;
    const close = (event: Event) => { if (!wrap.current?.contains(event.target as Node)) setMenuOpen(false); };
    document.addEventListener("pointerdown", close, true);
    return () => document.removeEventListener("pointerdown", close, true);
  }, [menuOpen]);

  const resolved = (props.tools ?? TOOLS).map((tool) => ({ ...tool, command: commandById(tool.id, COMMANDS) })).filter((tool): tool is typeof tool & { command: Command } => tool.command !== undefined);
  const marked = (id: string) => (props.compact ? ZOOM_MARKS[id] : undefined);
  const shownInline = (tool: (typeof resolved)[number]) => tool.tier <= MAX_TIER[layout] || marked(tool.command.id) !== undefined;
  const inline = resolved.filter(shownInline);
  const overflow = [...resolved.filter((tool) => !shownInline(tool)).map((tool) => tool.command), ...props.menuOnly.flatMap((id) => commandById(id, COMMANDS) ?? [])];
  const entry = (command: Command): MenuEntry => {
    const state = command.enabled(host);
    const key = command.keys[0];
    return {
      id: command.id, label: state.ok ? command.title : `${command.title} (${state.reason ?? ""})`, disabled: !state.ok,
      ...(key ? { shortcut: describeKey(key) } : {}), onSelect: () => { setMenuOpen(false); props.run(command); more.current?.focus(); },
    };
  };

  const tight = layout === "tight";
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  const menu: MenuEntry[] = [
    ...(tight ? [{ kind: "check" as const, id: "table", label: S.strip.table, shortcut: "T", checked: props.table.on, onSelect: props.table.onToggle }] : []),
    ...overflow.map(entry),
    ...(props.menuExtra ?? []),
  ];
  // One (i) and one `...` per viewer header: inside a viewer document and a dock panel these join the ones already there.
  const inPanelMenu = usePanelMenuEntries(menu);
  const inViewerInfo = useViewerInfo(props.info ?? S.helpText);
  const signalsLabel = props.signals?.label ?? (layout === "narrow" ? fill(S.strip.signalsN, { n: props.signals?.count ?? 0 }) : S.strip.addSignals);
  const button = (command: Command) => {
    const state = command.enabled(host);
    const mark = marked(command.id);
    return (
      <button
        key={command.id} type="button" className="wave-tool" data-command={command.id} aria-disabled={state.ok ? undefined : true} aria-pressed={props.pressed?.[command.id]}
        title={state.ok ? command.title : `${command.title}: ${state.reason ?? ""}`} onClick={() => props.run(command)}
      >
        {mark === undefined ? command.title : <><span aria-hidden="true">{mark}</span><span className="wave-sr-only">{command.title}</span></>}
      </button>
    );
  };
  const zoom = inline.filter((tool) => marked(tool.command.id) !== undefined).map((tool) => tool.command);
  const bar = (
    <div className="wave-toolbar" role="toolbar" aria-label={S.toolbar} data-layout={layout}>
      {inline.map(({ command }) => {
        if (!zoom.includes(command)) return button(command);
        return command === zoom[0] ? <span key="zoom" role="group" aria-label={S.strip.zoom} className="wave-strip-zoom">{zoom.map(button)}</span> : null;
      })}
      {props.signals ? (
        <button
          type="button" className="wave-tool" data-tool="signals" aria-pressed={props.signals.open} aria-expanded={props.signals.open} aria-controls={props.signals.controls} onClick={props.signals.onToggle}
          title={props.signals.label ?? `${S.strip.addSignals} (A)`}
        >
          {signalsLabel}
        </button>
      ) : null}
      {tight ? null : (
        <button type="button" className="wave-tool" data-tool="table" aria-pressed={props.table.on} onClick={props.table.onToggle} title={`${S.strip.table} (T)`}>
          {S.strip.table}
        </button>
      )}
      {props.extra}
      {inViewerInfo ? null : <Popover label={S.helpLabel}>{props.info ?? S.helpText}</Popover>}
      {menu.length > 0 && !inPanelMenu ? (
        <span ref={wrap} className="wave-strip-more">
          <button
            ref={more} type="button" className="wave-tool" data-tool="more" aria-haspopup="menu" aria-expanded={menuOpen} aria-label={S.strip.more} title={S.strip.more}
            onClick={(event) => { const box = event.currentTarget.getBoundingClientRect(); setPlace({ x: box.left, y: box.bottom }); setMenuOpen((open) => !open); }}
          >
            {S.strip.moreMark}
          </button>
          {menuOpen ? (
            <ContextMenu x={place.x} y={place.y} className="wave-tools-menu" onClose={closeMenu}>
              <MenuList entries={menu} label={S.strip.more} onDismiss={() => { setMenuOpen(false); more.current?.focus(); }} />
            </ContextMenu>
          ) : null}
        </span>
      ) : null}
    </div>
  );
  return props.toolsHost ? createPortal(bar, props.toolsHost) : bar;
}
