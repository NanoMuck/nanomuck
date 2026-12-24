import { Children, createContext, isValidElement, useCallback, useContext, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type Ref } from "react";
import {
  DockviewReact, type DockviewApi, type DockviewGroupPanel, type DockviewReadyEvent, type DockviewWillDropEvent, type DockviewWillShowOverlayLocationEvent,
  type IDockviewHeaderActionsProps, type IDockviewPanel, type IDockviewPanelHeaderProps, type IDockviewPanelProps,
} from "dockview-react";
import {
  Activity, BoxSelect, Bug, ChevronRight, Code2, Component, Copy, Cpu, FileCode2, FileText, FolderOpen, Layers, ListTree, MoreHorizontal, MousePointer2,
  Play, Settings2, ShieldAlert, ShieldCheck, SlidersHorizontal, SquareTerminal, TriangleAlert, X, Zap, type LucideIcon,
} from "lucide-react";
import { ask } from "../ide/ask";
import { homeOf } from "../ide/commands";
import { unsavedWork } from "../ide/unsaved";
import { createFocusRequester } from "../layout/focus";
import { revealActiveTab, toolsGoBelow } from "../layout/tabs";
import {
  DEFAULT_PRESET, MAX_DOCUMENTS, MINIMUM, PREFERRED, PRESETS, RAIL, SIDE_REGIONS, canSplit, isDropAllowed, parseSnapshot, planBudget, planDocuments, presetActive, reconcilePlacement,
  serializeSnapshot, touch, type DocumentEntry, type GroupSnapshot, type LayoutSnapshot, type Placement, type PresetId, type Region, type RegionMode, type RegionSnapshot, type SideRegion,
} from "../layout/regions";
import { viewerFits } from "../layout/viewers";
import { Menu, type MenuEntry } from "../ui/Menu";
import { StripContext } from "./PanelTools";
import { usePanelContributions } from "./panelMenu";
import "dockview-react/dist/styles/dockview.css";
import "./panel-strip.css";
import "./tile-workspace.css";

/** A small status mark on the tab and on the rail: icon-and-colour state with a word for assistive technology. */
export interface TileMark { text: string; tone: "ok" | "warn" | "danger" | "info" | "idle"; label: string }
export interface TileProps {
  id: string; title: string; children: ReactNode;
  /** The tooltip of the tab, when it says more than the title. */
  hint?: string;
  /** The panel's home region. It defaults to the one the command registry names (`homeOf`); nothing is placed by source order. */
  region?: Region;
  /** Opens in the second centre column (Split right) when the window can hold two columns: a comparison sits beside the document. */
  beside?: boolean;
  /** A viewer document (layout, waveform, evidence, native tool): when the centre cannot give it 360 x 240 px it opens Expanded. */
  viewer?: boolean;
  /** A run opened this by itself: it replaces only another document a run opened, never a preview the user chose. */
  background?: boolean;
  /** Viewers and the terminal keep `always`; every other panel is detached from the page while it is not the visible tab. */
  renderer?: "always" | "onlyWhenVisible";
  mark?: TileMark;
  /** `replaced` when the workspace closes a preview because the next preview opened (not the user's close). */
  onClose?: (reason?: "replaced") => void;
  /** Asked before the user's close (the x, the menu, the shortcut): false keeps the tab. */
  mayClose?: () => boolean | Promise<boolean>;
}
/** Declarative panel registration; Dockview owns positioning, not panel CSS. */
export function WorkspaceTile(_props: TileProps) { return null; }

/** What the rest of the app may ask of the workspace (the palette, View > Layout). All act on the panel the user is in unless given an id. */
export interface WorkspaceHandle {
  activePanelId(): string | undefined;
  isExpanded(): boolean;
  /** The panel is on screen: the front tab of its group, in a region that is open, and not under an enlarged panel. */
  isShown(id: string): boolean;
  /** Expand fills the workspace with one panel; the same call restores it. */
  toggleExpand(id?: string): void;
  /** Ends Expand when this panel would open behind the enlarged one. For a place that somebody asked to see; a run that starts leaves the large view alone. */
  uncover(id: string): void;
  close(id?: string): void;
  /** A box that floats inside the window. A real window (dockview popout) waits for the desktop-shell check of docs/DOCKVIEW_SPIKE.md section 5. */
  popOut(id?: string): void;
  /** Back to the preset's arrangement: tabs, sizes and rails. Nothing is closed, so there is nothing to confirm. */
  reset(): void;
  /** The panels at the sides that the stage does not ask for. Documents, terminals, open tools and what holds unsaved work are not counted. */
  others(): number;
  /** Closes them, and says how many it closed. */
  closeOthers(): number;
  /** A preview document becomes a kept tab. */
  pin(id: string): void;
  /** Moves a panel to another region (the panel menu); the only way to change region, dragging between regions is refused. */
  moveTo(id: string, region: Region): void;
  /** The second centre column (Split right is Compare); the same call on a panel of column 2 moves it back. False when the window has no room for a second column. */
  splitRight(id: string): boolean;
  /** Whether the window can hold two document columns now. */
  canSplit(): boolean;
  collapseRegion(region: SideRegion): void;
  /** Sets only active tabs, sizes and collapsed regions of the preset; never closes a document. */
  applyPreset(preset: PresetId): void;
}

const TileContext = createContext<Record<string, TileProps>>({});
interface PanelInfo { region: Region; columns: number; inColumn: number; tabsInGroup: number; preview: boolean; pinned: boolean; canSplit: boolean }
interface WorkspaceUi {
  tiles: Record<string, TileProps>; slots: Record<string, HTMLElement>; expandedGroup: string | null; registerSlot(groupId: string, element: HTMLElement | null): void; handle: WorkspaceHandle; info(id: string): PanelInfo | null; isPreview(id: string): boolean;
  /** Groups whose strip is too narrow for the front panel's tools: they show them below the strip. */
  narrow: Record<string, boolean>; setNarrow(groupId: string, value: boolean): void;
  /** The element each panel renders its tools into: one per panel, moved between the strip and the row below it. */
  hosts: Map<string, HTMLElement>;
}
const WorkspaceContext = createContext<WorkspaceUi | null>(null);

const ICONS: Record<string, LucideIcon> = {
  explorer: FolderOpen, design: FileCode2, overview: Activity, results: Layers, review: ShieldAlert, problems: TriangleAlert, simulation: Play, terminal: SquareTerminal,
  flow: SlidersHorizontal, pipeline: ListTree, inference: Cpu, readiness: ShieldCheck, diagnostics: Settings2, suite: Component, characterization: Zap, "design-health": Bug,
  learning: Code2, "cross-probe": MousePointer2, native: BoxSelect, pinned: Copy,
};
const iconFor = (id: string): LucideIcon => ICONS[id] ?? FileText;
const REGION_NAME: Record<Region, string> = { left: "Explorer", centre: "documents", right: "right panels", bottom: "console" };

/** A saved output or a native viewer is a preview: the next preview replaces it unless it was kept. The editor and the tool documents are opened on purpose and stay. */
const previewCapable = (id: string) => id.startsWith("output:");

function TileContent({ api, containerApi }: IDockviewPanelProps) {
  const tile = useContext(TileContext)[api.id];
  const ui = useContext(WorkspaceContext);
  // Every visible panel shows its tools, not only the one with the focus: a row below the strip must not appear on a click.
  const [where, setWhere] = useState(() => ({ group: api.group.id, shown: api.isVisible }));
  useEffect(() => {
    const sync = () => setWhere({ group: api.group.id, shown: api.isVisible });
    sync();
    const subscriptions = [api.onDidActiveChange(sync), api.onDidGroupChange(sync), api.onDidVisibilityChange(sync)];
    return () => subscriptions.forEach(subscription => subscription.dispose());
  }, [api]);
  // The tools keep one element of their own and it is moved, so React keeps their state (and the keyboard its place).
  const [host] = useState(() => Object.assign(document.createElement("span"), { className: "tool-host" }));
  const [row, setRow] = useState<HTMLDivElement | null>(null);
  const below = where.shown && Boolean(ui?.narrow[where.group]);
  const target = !where.shown ? null : below ? row : ui?.slots[where.group] ?? null;
  useLayoutEffect(() => {
    if (!target) { host.remove(); return; }
    if (host.parentElement === target) return;
    const focused = host.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
    target.appendChild(host);
    focused?.focus({ preventScroll: true });
  }, [host, target]);
  const hosts = ui?.hosts;
  useEffect(() => { hosts?.set(api.id, host); return () => { hosts?.delete(api.id); host.remove(); }; }, [hosts, api.id, host]);
  return <StripContext.Provider value={{ slot: where.shown ? host : null, panelId: api.id, menu: true }}>
    <div className={below ? "tile-content with-tools" : "tile-content"} tabIndex={-1} data-workspace-panel={api.id} data-region={regionOf(containerApi, api.group)} data-expanded={ui?.expandedGroup === where.group ? "true" : undefined} aria-label={tile?.title}
      onBlur={event => { delete event.currentTarget.dataset.quietFocus; }}>
      <div ref={setRow} className="tile-tools-row" role="toolbar" aria-label={`${tile?.title ?? "Panel"} tools`} hidden={!below} />
      {tile?.children}
    </div>
  </StripContext.Provider>;
}

/** The tab: an icon (all the rail shows), the title, a mark, and the close button. Preview tabs are in italics. */
function TileTab({ api }: IDockviewPanelHeaderProps) {
  const tile = useContext(TileContext)[api.id];
  const ui = useContext(WorkspaceContext);
  const [title, setTitle] = useState(api.title ?? tile?.title ?? api.id);
  useEffect(() => {
    setTitle(api.title ?? tile?.title ?? api.id);
    const subscription = api.onDidTitleChange(event => setTitle(event.title));
    return () => subscription.dispose();
  }, [api, tile?.title]);
  const Icon = iconFor(api.id);
  const mark = tile?.mark;
  /**
   * Dockview collapses a side region when its active tab is clicked again. A region collapses on its own button, never by a stray click; a rail still opens on any click.
   * The guard sits on dockview's own tab element, before its handler: that element has an edge of 8 px around what is drawn here, and a click there collapsed the region.
   */
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const tab = content.current?.closest(".dv-tab") ?? content.current;
    const keepOpen = (event: Event) => {
      const group = api.group;
      if (group.api.location.type === "edge" && group.activePanel?.id === api.id && !group.api.isCollapsed()) event.preventDefault();
    };
    tab?.addEventListener("click", keepOpen, { capture: true });
    return () => tab?.removeEventListener("click", keepOpen, { capture: true });
  }, [api]);
  return <div ref={content} className="dv-default-tab tile-tab" data-preview={ui?.isPreview(api.id) ? "true" : undefined} title={tile?.hint ?? (mark ? `${title}, ${mark.label}` : title)}>
    <Icon className="tile-tab-icon" size={14} aria-hidden="true" />
    <span className="dv-default-tab-content">{title}</span>
    {mark && <span className={`tile-mark tone-${mark.tone}`} role="img" aria-label={mark.label}>{mark.text}</span>}
    <div className="dv-default-tab-action" onPointerDown={event => event.preventDefault()} onClick={event => { event.preventDefault(); if (ui) ui.handle.close(api.id); else api.close(); }}><X size={12} aria-hidden="true" /></div>
  </div>;
}

/** Shown in the centre while no document is open. */
function EmptyCentre() {
  return <div className="tile-empty" role="status">No document is open. Pick a file in the Explorer.</div>;
}

/** The right side of every group's tab strip: the active panel's tools, then the panel menu (and the collapse button of a side region). */
function GroupActions({ group, activePanel }: IDockviewHeaderActionsProps) {
  const ui = useContext(WorkspaceContext);
  const register = ui?.registerSlot;
  const slotRef = useCallback((element: HTMLElement | null) => register?.(group.id, element), [register, group.id]);
  const current = group.activePanel ?? group.panels[0]; // the activePanel prop is stale after the active panel moved out of the group
  const contributed = usePanelContributions(current?.id ?? "");
  // The front tab stays in view when it changes, when this strip's tools take room and when the group is resized.
  const actions = useRef<HTMLDivElement>(null);
  const frontId = current?.id;
  useEffect(() => {
    const node = actions.current;
    const view = node?.closest<HTMLElement>(".dv-groupview");
    if (!node || !view) return;
    // Two frames: after the dock has restyled its own strip for the same change.
    let frame = 0;
    let watched: HTMLElement | undefined;
    /** Whether the front panel's tools fit beside the tabs; the answer moves them below the strip or back. */
    const place = () => {
      const strip = view.querySelector<HTMLElement>(".dv-tabs-and-actions-container");
      const anchor = node.querySelector<HTMLElement>(".strip-tools");
      const host = frontId ? ui?.hosts.get(frontId) : undefined;
      if (host && host !== watched) { watched = host; content?.observe(host, { childList: true, subtree: true, characterData: true, attributes: true }); }
      if (!strip || !anchor || !host || group.api.isCollapsed?.()) { ui?.setNarrow(group.id, false); return; }
      // A wrapper that draws no box (the viewer's own tool slot) is measured by what it holds.
      const boxes = (parent: Element): number[] => [...parent.children].flatMap(item => getComputedStyle(item).display === "contents" ? boxes(item) : [item.getBoundingClientRect().width]);
      const items = boxes(host);
      // A very narrow strip drops the space around its menu (by width alone), so a readable front tab still fits.
      node.dataset.tight = String(strip.clientWidth < 240);
      if (items.length && items.every(width => width === 0)) return; // not drawn: nothing to measure, keep the answer
      const natural = (tab: HTMLElement) => {
        const title = tab.querySelector<HTMLElement>(".dv-default-tab-content");
        return tab.offsetWidth + (title ? Math.max(0, title.scrollWidth - title.clientWidth) : 0);
      };
      // A viewer's tools belong to the strip (docs/UI_DESIGN_V2.md section 2): they leave it only when even a 96 px front tab has no room.
      const front = view.querySelector<HTMLElement>(".dv-tabs-container .dv-tab.dv-active-tab");
      const all = [...view.querySelectorAll<HTMLElement>(".dv-tabs-container .dv-tab")];
      // Beside other tabs the front one also needs room for the chevron that counts the hidden ones.
      const tabs = ui?.tiles[frontId!]?.viewer ? Math.min(front ? natural(front) : 0, 96) + (all.length > 1 ? CHEVRON : 0)
        : all.reduce((sum, tab) => sum + natural(tab), 0);
      const tools = items.reduce((sum, width) => sum + width, 0) + Math.max(0, items.length - 1) * 4;
      ui?.setNarrow(group.id, toolsGoBelow({ strip: strip.clientWidth, tabs, tools, fixed: node.offsetWidth - anchor.offsetWidth }));
    };
    const reveal = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => { frame = window.requestAnimationFrame(() => { place(); revealActiveTab(view); }); });
    };
    const content = typeof MutationObserver !== "undefined" ? new MutationObserver(reveal) : null;
    reveal();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(reveal);
    observer?.observe(node);
    observer?.observe(view);
    // The list itself too: it narrows when the overflow chevron appears, and tabs join or change after this effect ran.
    const list = view.querySelector(".dv-tabs-container");
    const changes = list && typeof MutationObserver !== "undefined" ? new MutationObserver(reveal) : null;
    if (list) { observer?.observe(list); changes?.observe(list, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] }); }
    return () => { observer?.disconnect(); changes?.disconnect(); content?.disconnect(); window.cancelAnimationFrame(frame); };
  }, [frontId, activePanel?.id, Boolean(ui)]);
  if (!ui || !current) return null;
  const id = current.id;
  const tile = ui.tiles[id];
  const info = ui.info(id);
  const expanded = ui.expandedGroup === group.id;
  const docked = ["grid", "edge"].includes(group.api?.location?.type ?? "grid"); // a floating or popped-out window cannot be expanded
  const side = info && info.region !== "centre" && !group.api.isCollapsed() ? info.region : null; // a rail opens on a click of its tab
  const entries: MenuEntry[] = [
    { id: "expand", label: expanded ? "Restore" : "Expand", shortcut: "Alt+M", disabled: !docked, onSelect: () => ui.handle.toggleExpand(id) },
  ];
  if (info?.preview) entries.push({ id: "keep", label: "Keep open", onSelect: () => ui.handle.pin(id) });
  if (info?.region === "centre") entries.push({
    id: "split", label: info.columns > 1 ? (info.inColumn === 0 ? "Move to right column" : "Move to left column") : "Split right",
    disabled: info.columns < 2 && (!info.canSplit || info.tabsInGroup < 2), onSelect: () => ui.handle.splitRight(id),
  });
  entries.push({ kind: "separator", id: "separator-move" });
  for (const region of ["left", "right", "bottom", "centre"] as const) if (info && region !== info.region) entries.push({ id: `move-${region}`, label: `Move to ${region}`, onSelect: () => ui.handle.moveTo(id, region) });
  entries.push(
    { kind: "separator", id: "separator" },
    { id: "popout", label: "Float inside the window", disabled: !docked, onSelect: () => ui.handle.popOut(id) },
    { id: "close", label: "Close", disabled: !tile?.onClose, onSelect: () => ui.handle.close(id) },
  );
  // The tools the content adds (a viewer's commands) come first, under their own heading: the header has one menu.
  const all: MenuEntry[] = contributed.length === 0 ? entries : [
    { kind: "heading", id: "heading-content", label: "Viewer" }, ...contributed,
    { kind: "separator", id: "separator-content" }, { kind: "heading", id: "heading-panel", label: "Panel" }, ...entries,
  ];
  return <div ref={actions} className="strip-actions" data-testid="panel-strip-actions">
    <span className="strip-tools" ref={slotRef} />
    {side && <button type="button" className="strip-btn region-collapse" data-region={side} data-testid="region-collapse" aria-label={`Collapse ${REGION_NAME[side]} to a rail`} title={`Collapse ${REGION_NAME[side]}`} onClick={() => ui.handle.collapseRegion(side)}><ChevronRight size={16} aria-hidden="true" /></button>}
    <Menu label={`Panel menu, ${tile?.title ?? id}`} testId="panel-menu" triggerClassName="strip-btn" trigger={<MoreHorizontal size={16} aria-hidden="true" />} entries={all} />
  </div>;
}

/** The width of dockview's hidden-tab chevron with its count. */
const CHEVRON = 48;

const components = { tile: TileContent };
const tabComponents = { tile: TileTab };
export function tileDefinitions(children: ReactNode): Record<string, TileProps> {
  return Object.fromEntries(Children.toArray(children).filter(isValidElement).map(element => {
    const props = element.props as TileProps;
    return [props.id, props];
  }));
}

/* ---- dockview geometry helpers: the region of a group, the centre columns, the edge groups ---- */

const regionOf = (api: DockviewApi, group: { id: string }): Region => SIDE_REGIONS.find(position => api.getEdgeGroup(position)?.id === group.id) ?? "centre";
/** The smallest width and height of the middle in dockview (CenterView and MiddleColumnView, a fixed number there). */
const MIDDLE = 100;
const columnsOf = (api: DockviewApi): DockviewGroupPanel[] => api.groups.filter(group => group.api.location.type === "grid").sort((a, b) => a.element.getBoundingClientRect().left - b.element.getBoundingClientRect().left);
const edgeOf = (api: DockviewApi, region: SideRegion): DockviewGroupPanel | undefined => {
  const id = api.getEdgeGroup(region)?.id;
  return id ? api.groups.find(group => group.id === id) : undefined;
};
const tileRegion = (tile: TileProps): Region => tile.region ?? homeOf(tile.id);

interface LayoutState { mode: Record<SideRegion, RegionMode>; preferred: Record<SideRegion, number>; recent: SideRegion[]; pinned: Set<string>; /** The region the user opened last in this session; the budget keeps it open (not saved). */ focus: SideRegion | null }
const SEED_RECENT: SideRegion[] = ["left", "right", "bottom"];
/** The first layout of a preset (and what Reset returns to). A region that already holds panels is never hidden by a first layout. */
function freshState(preset: PresetId, present: Record<SideRegion, boolean>, pinned: Set<string> = new Set()): LayoutState {
  const modes = PRESETS[preset].modes;
  const mode = Object.fromEntries(SIDE_REGIONS.map(region => [region, modes[region] === "hidden" && present[region] ? "open" : modes[region]])) as Record<SideRegion, RegionMode>;
  return { mode, preferred: { ...PREFERRED }, recent: [...SEED_RECENT], pinned, focus: null };
}
const fromSnapshot = (saved: LayoutSnapshot): LayoutState => ({
  mode: { left: saved.regions.left.mode, right: saved.regions.right.mode, bottom: saved.regions.bottom.mode },
  preferred: { left: saved.regions.left.size, right: saved.regions.right.size, bottom: saved.regions.bottom.size },
  recent: saved.recent.length ? [...saved.recent] : [...SEED_RECENT], pinned: new Set(saved.pinned), focus: null,
});

export function TileWorkspace({ children, storageKey, legacyKey, preset = DEFAULT_PRESET, runExists = false, active, maximizedPanel, focusRequest, onNotice, onFrontChange, ref }: {
  children: ReactNode;
  /** The saved layout of this project and preset: `layoutKey(project, preset)`. */
  storageKey: string;
  /** The key of the old free-tiling layout; when only it exists the first load says once that the layout changed. It is never deleted. */
  legacyKey?: string;
  /** The stage: its preset says which regions are open and which tabs are in front. A change saves this stage's layout and takes up the next one's. */
  preset?: PresetId;
  /** The project has a recorded run (the Build preset then shows the pipeline instead of the settings). */
  runExists?: boolean;
  active?: string; maximizedPanel?: string;
  /** `before`: the panels asked for in the same step. They come to the front of their groups; the focus goes to `id`. */
  focusRequest?: { id: string; sequence: number; quiet?: boolean; passive?: boolean; before?: string[] };
  onNotice?: (message: string) => void;
  /** Another set of panels is on the screen: a tab came to the front, a side was opened or closed, or a panel was enlarged. */
  onFrontChange?: () => void;
  ref?: Ref<WorkspaceHandle>;
}) {
  const tiles = tileDefinitions(children);
  const latest = useRef(tiles); latest.current = tiles;
  const apiRef = useRef<DockviewApi | null>(null);
  const layout = useRef<LayoutState>(freshState(preset, { left: true, right: true, bottom: true }));
  /** The preset and the saved-layout key in force now. The props move them when the stage changes; saving and Reset follow these, not the first render. */
  const live = useRef({ key: storageKey, preset });
  const hasRun = useRef(runExists); hasRun.current = runExists;
  const front = () => ({ run: hasRun.current });
  const suppress = useRef(false);
  const applying = useRef(false);
  /** What the budget last asked of each region. Dockview reports a collapse after the call returns, so a report that matches this is ours, not the user's. */
  const planned = useRef<Partial<Record<SideRegion, RegionMode>>>({});
  const expand = useRef<{ id: string; group: string; centre: boolean; /** Puts the enlarged side panel to the size of the workspace again. */ fit?: () => void; undo: Array<() => void> } | null>(null);
  /** Panels that a run wanted to show while one panel filled the workspace: they come to the front when it is restored. */
  const waiting = useRef(new Set<string>());
  const subscriptions = useRef<Array<{ dispose(): void }>>([]);
  const used = useRef(new Map<string, number>());
  /** The documents that a run opened by itself, as of the last look. */
  const grounds = useRef(new Set<string>());
  const timers = useRef({ plan: 0, save: 0 });
  const sash = useRef(false);
  const lastColumn = useRef<string | null>(null);
  /** The documents the saved layout kept in the second centre column: a tile that arrives after the layout loaded (a saved output is fetched first) goes back there. */
  const secondColumn = useRef(new Set<string>());
  /** A focus request for a panel that is not in the dock yet (its tile arrives a render later) is carried out when it arrives. */
  const pendingFocus = useRef<{ id: string; quiet?: boolean; passive?: boolean } | null>(null);
  const [ready, setReady] = useState(false);
  const loaded = useRef(false);
  const [warning, setWarning] = useState("");
  const [slots, setSlots] = useState<Record<string, HTMLElement>>({});
  const [narrow, setNarrowState] = useState<Record<string, boolean>>({});
  const setNarrow = useCallback((groupId: string, value: boolean) => setNarrowState(previous => Boolean(previous[groupId]) === value ? previous : { ...previous, [groupId]: value }), []);
  const [hosts] = useState(() => new Map<string, HTMLElement>());
  const [expandedGroup, setExpandedGroup] = useState<string | null>(null);
  const [, bump] = useState(0);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const [requestFocus] = useState(() => createFocusRequester());
  /** `quiet`: the app moved the focus there itself (a project loaded), so the panel is not outlined as if it were selected.
   * `held`: what had the focus before. Moving a panel takes it away, and somebody who types goes on where they were. */
  const focusPanel = (id: string, quiet = false, held: Element | null = null) => requestFocus(() => {
    const found = [...(workspaceRef.current?.querySelectorAll<HTMLElement>("[data-workspace-panel]") ?? [])].find(element => element.dataset.workspacePanel === id);
    if ((held instanceof HTMLElement || held instanceof SVGElement) && found?.contains(held)) return held; // the parts of a drawing are SVG
    if (found && quiet) found.dataset.quietFocus = "true";
    return found;
  });
  const notice = useRef(onNotice); notice.current = onNotice;
  const frontChange = useRef(onFrontChange); frontChange.current = onFrontChange;
  const inFront = useRef("");
  const tellFront = () => {
    const shown = Object.keys(latest.current).filter(id => handle.isShown(id)).join("|");
    if (shown !== inFront.current) { inFront.current = shown; frontChange.current?.(); }
  };
  const registerSlot = useCallback((groupId: string, element: HTMLElement | null) => setSlots(previous => {
    if (element) return previous[groupId] === element ? previous : { ...previous, [groupId]: element };
    if (!(groupId in previous)) return previous;
    const next = { ...previous }; delete next[groupId]; return next;
  }), []);

  const refs = () => Object.values(latest.current).map(tile => ({ id: tile.id, home: tileRegion(tile), ...(tile.beside ? { beside: true } : {}) }));
  const presentNow = (api: DockviewApi): Record<SideRegion, boolean> => ({
    left: (edgeOf(api, "left")?.panels.length ?? 0) > 0, right: (edgeOf(api, "right")?.panels.length ?? 0) > 0, bottom: (edgeOf(api, "bottom")?.panels.length ?? 0) > 0,
  });
  const measure = () => { const box = workspaceRef.current?.getBoundingClientRect(); return { width: box?.width ?? 0, height: box?.height ?? 0 }; };

  /** The budget (section 1, rule 4): every size and every rail, from the window. Dockview enforces none of it. */
  const applyPlan = () => {
    const api = apiRef.current;
    // Not while a sash is held: the sizes the plan would set are the ones the drag is leaving. The release plans again.
    if (expand.current?.fit) { expand.current.fit(); return; }
    if (!api || expand.current || sash.current) return;
    const { width, height } = measure();
    if (width < 1 || height < 1) return; // hidden: nothing to lay out, and a 0x0 box must not collapse every region
    applying.current = true;
    try {
      const columns = columnsOf(api).length || 1;
      const plan = planBudget({ width, height, columns, mode: layout.current.mode, present: presentNow(api), preferred: layout.current.preferred, recent: layout.current.recent, focus: layout.current.focus });
      for (const column of columnsOf(api)) column.api.setConstraints({ minimumWidth: plan.centreMinimum, minimumHeight: MINIMUM.centreHeight });
      if (plan.columns < columns) {
        const [first, ...others] = columnsOf(api);
        for (const other of others) for (const panel of [...other.panels]) panel.api.moveTo({ group: first!, skipSetActive: true });
      }
      for (const region of SIDE_REGIONS) {
        const edge = api.getEdgeGroup(region);
        if (!edge) continue;
        const wanted = plan.regions[region];
        planned.current[region] = wanted.mode;
        if (wanted.mode === "hidden") { if (api.isEdgeGroupVisible(region)) api.setEdgeGroupVisible(region, false); continue; }
        if (!api.isEdgeGroupVisible(region)) api.setEdgeGroupVisible(region, true);
        if (wanted.mode === "rail") { if (!edge.isCollapsed() || edge.getHeaderPosition() !== region) { edge.setHeaderPosition(region); if (!edge.isCollapsed()) edge.collapse(); } continue; }
        if (edge.isCollapsed()) edge.expand();
        if (edge.getHeaderPosition() !== "top") edge.setHeaderPosition("top");
        edge.setSize(region === "bottom" ? { height: wanted.size } : { width: wanted.size });
      }
    } catch { /* a layout that cannot be applied leaves dockview's own sizes; the next resize tries again */ } finally { applying.current = false; }
    bump(value => value + 1);
  };
  const planSoon = () => {
    if (timers.current.plan) return;
    timers.current.plan = window.requestAnimationFrame(() => { timers.current.plan = 0; applyPlan(); });
  };

  const snapshot = (api: DockviewApi): LayoutSnapshot => {
    const group = (source: DockviewGroupPanel | undefined): GroupSnapshot => ({ tabs: source?.panels.map(panel => panel.id) ?? [], ...(source?.activePanel ? { active: source.activePanel.id } : {}) });
    const regions = Object.fromEntries(SIDE_REGIONS.map(region => [region, { ...group(edgeOf(api, region)), mode: layout.current.mode[region], size: layout.current.preferred[region] } satisfies RegionSnapshot])) as Record<SideRegion, RegionSnapshot>;
    const columns = columnsOf(api).map(group);
    return { v: 2, regions, centre: columns.length ? columns : [{ tabs: [] }], recent: layout.current.recent, pinned: [...layout.current.pinned] };
  };
  const save = () => {
    const api = apiRef.current;
    if (!api || !loaded.current) return;
    try { localStorage.setItem(live.current.key, serializeSnapshot(snapshot(api))); } catch { setWarning("Layout could not be saved in local storage."); }
  };
  const saveSoon = () => { window.clearTimeout(timers.current.save); timers.current.save = window.setTimeout(() => { timers.current.save = 0; save(); }, 250); };
  /** A change still waiting for its timer is written now: the page may be about to go (a reload, a closed window, another project). */
  const flushSave = () => { if (!timers.current.save) return; window.clearTimeout(timers.current.save); timers.current.save = 0; try { save(); } catch { /* the dock is already gone */ } };
  const touchRegion = (region: Region) => { if (region !== "centre") layout.current.recent = touch(layout.current.recent, region); };

  /** Opening a panel in a region: the region opens (a rail or hidden region expands), it becomes the most recently used one, and the budget collapses the least recently used if the window is short. */
  const showRegion = (region: Region) => {
    if (region === "centre") return;
    layout.current.mode[region] = "open";
    layout.current.focus = region;
    touchRegion(region);
  };
  const ensureCentre = (api: DockviewApi): DockviewGroupPanel => columnsOf(api)[0] ?? api.addGroup();
  const ensureEdges = (api: DockviewApi) => {
    for (const region of SIDE_REGIONS) if (!api.getEdgeGroup(region)) api.addEdgeGroup(region, { id: `region-${region}`, initialSize: layout.current.preferred[region], minimumSize: MINIMUM[region], collapsedSize: RAIL });
  };
  const put = (api: DockviewApi, tile: TileProps, group: DockviewGroupPanel, index?: number): IDockviewPanel => {
    const existing = api.getPanel(tile.id);
    if (existing) {
      if (existing.group.id !== group.id || (index !== undefined && group.panels.indexOf(existing) !== index)) existing.api.moveTo({ group, ...(index === undefined ? {} : { index }), skipSetActive: true });
      return existing;
    }
    return api.addPanel({ id: tile.id, title: tile.title, component: "tile", tabComponent: "tile", renderer: tile.renderer ?? "onlyWhenVisible", inactive: true, position: { referenceGroup: group.id, direction: "within" } });
  };
  /** Makes the dock match a placement. Panels that exist are moved (they are not re-created, so a terminal keeps its sessions), missing ones are added. */
  const arrange = (api: DockviewApi, placement: Placement) => {
    const known = latest.current;
    ensureEdges(api);
    const first = ensureCentre(api);
    const centre = placement.centre[0]?.tabs ?? [];
    centre.forEach((id, index) => { const tile = known[id]; if (tile) put(api, tile, first, index); });
    const second = placement.centre[1]?.tabs ?? [];
    if (second.length) {
      let column: DockviewGroupPanel | undefined = columnsOf(api)[1];
      const lead = known[second[0]!];
      if (!column && lead) {
        const existing = api.getPanel(lead.id);
        if (existing) existing.api.moveTo({ group: first, position: "right", skipSetActive: true });
        else api.addPanel({ id: lead.id, title: lead.title, component: "tile", tabComponent: "tile", renderer: lead.renderer ?? "onlyWhenVisible", inactive: true, position: { referenceGroup: first.id, direction: "right" } });
        column = api.getPanel(lead.id)?.group;
      }
      if (column) second.forEach((id, index) => { const tile = known[id]; if (tile) put(api, tile, column, index); });
    }
    for (const region of SIDE_REGIONS) {
      const edge = edgeOf(api, region);
      if (edge) placement.regions[region].tabs.forEach((id, index) => { const tile = known[id]; if (tile) put(api, tile, edge, index); });
    }
  };
  const chooseActive = (api: DockviewApi, placement: Placement, fallback: boolean) => {
    const choose = (region: Region, group: GroupSnapshot) => {
      const wanted = group.active ?? (fallback ? presetActive(live.current.preset, region, group.tabs, front()) ?? group.tabs[0] : undefined);
      if (wanted) api.getPanel(wanted)?.api.setActive();
    };
    for (const region of SIDE_REGIONS) choose(region, placement.regions[region]);
    placement.centre.forEach(group => choose("centre", group));
    const main = placement.centre[0]?.active ?? presetActive(live.current.preset, "centre", placement.centre[0]?.tabs ?? [], front()) ?? placement.centre[0]?.tabs[0];
    if (main) api.getPanel(main)?.api.setActive();
  };

  const documentsOpen = (api: DockviewApi): DocumentEntry[] => api.panels.filter(panel => regionOf(api, panel.group) === "centre").map(panel => ({
    id: panel.id, pinned: !previewCapable(panel.id) || layout.current.pinned.has(panel.id), dirty: false, lastUsed: used.current.get(panel.id) ?? 0,
  }));
  const closeDocument = (api: DockviewApi, id: string) => {
    const panel = api.getPanel(id);
    latest.current[id]?.onClose?.("replaced");
    if (panel) { suppress.current = true; try { api.removePanel(panel); } finally { suppress.current = false; } }
  };
  /** A new panel goes to its home region (never by source order); a new preview replaces the previous one; at most 12 documents. */
  const addTile = (api: DockviewApi, tile: TileProps) => {
    const region = tileRegion(tile);
    const second = !!tile.beside || secondColumn.current.has(tile.id);
    if (region === "centre") {
      // A document a run opened by itself (`background`) replaces only one an earlier run opened, never a preview the user chose.
      const open = documentsOpen(api).map(entry => tile.background && !latest.current[entry.id]?.background ? { ...entry, pinned: true } : entry);
      for (const id of planDocuments(open, { id: tile.id, pin: !previewCapable(tile.id) || second }, MAX_DOCUMENTS)) closeDocument(api, id);
    }
    const columns = columnsOf(api);
    if (region === "centre" && second) {
      if (columns[1]) return put(api, tile, columns[1]);
      const present = presentNow(api);
      if (columns[0] && canSplit(measure().width, Number(present.left) + Number(present.right))) {
        layout.current.pinned.add(tile.id);
        return api.addPanel({ id: tile.id, title: tile.title, component: "tile", tabComponent: "tile", renderer: tile.renderer ?? "onlyWhenVisible", inactive: true, position: { referenceGroup: columns[0].id, direction: "right" } });
      }
    }
    const target = region === "centre" ? columns.find(column => column.id === lastColumn.current) ?? columns[0] ?? ensureCentre(api) : edgeOf(api, region) ?? ensureCentre(api);
    return put(api, tile, target);
  };
  /** `passive`: the panel comes to the front of its group and nothing else happens: the keyboard focus stays and no viewer expands. */
  const reveal = (api: DockviewApi, id: string, quiet = false, passive = false) => {
    const panel = api.getPanel(id);
    if (!panel) return;
    // What opens by itself does not touch the panel that somebody made large.
    if (passive && expand.current && expand.current.group !== panel.group.id) { waiting.current.add(id); return; }
    // A document somebody opened from an enlarged Results: it would open behind it, and nothing would seem to happen.
    if (!passive && expand.current && latest.current[id]?.viewer && expand.current.group !== panel.group.id) restoreExpand();
    const region = regionOf(api, panel.group);
    showRegion(region);
    used.current.set(id, Date.now());
    // The dock takes the page of a panel out and puts it in again each time the panel is made active, also when it stands in front already:
    // the cursor would leave its field, and the page would go back to its top.
    (panel.group.activePanel === panel ? panel.group.api : panel.api).setActive();
    applyPlan();
    if (!passive) {
      if (latest.current[id]?.viewer) window.requestAnimationFrame(() => fitViewer(api, id));
      focusPanel(id, quiet);
    }
    saveSoon();
  };

  /** A viewer document needs 360 x 240 px (section 1): in a centre that cannot give it that, it opens Expanded and Esc restores. */
  const fitViewer = (api: DockviewApi, id: string) => {
    const panel = api.getPanel(id);
    if (!panel || expand.current || panel.group.api.location.type !== "grid") return;
    const box = panel.group.element.getBoundingClientRect();
    if (viewerFits({ width: box.width, height: box.height })) return;
    expandPanel(api, panel);
    // The region the user clicked in (Results) is hidden now: put the focus in the document, so Esc reaches the workspace and restores it.
    focusPanel(id);
  };

  /* ---- expand: one panel fills the workspace; Esc restores ---- */
  const restoreExpand = () => {
    const state = expand.current;
    if (!state) return;
    expand.current = null;
    for (const undo of [...state.undo].reverse()) { try { undo(); } catch { /* the group is gone */ } }
    setExpandedGroup(null);
    applyPlan();
    const api = apiRef.current, late = [...waiting.current];
    waiting.current.clear();
    if (api) for (const id of late) reveal(api, id, true, true);
  };
  /** The dock ends the large view by itself when a column is added or goes; the regions that were hidden for it come back then, too. */
  const endLostExpand = (api: DockviewApi) => { if (expand.current?.centre && !api.hasMaximizedGroup()) restoreExpand(); };
  const expandPanel = (api: DockviewApi, panel: IDockviewPanel) => {
    const region = regionOf(api, panel.group);
    panel.api.setActive();
    const undo: Array<() => void> = [];
    let fit: (() => void) | undefined;
    for (const position of SIDE_REGIONS) if (position !== region && api.isEdgeGroupVisible(position)) { api.setEdgeGroupVisible(position, false); undo.push(() => api.setEdgeGroupVisible(position, true)); }
    if (region === "centre") {
      api.maximizeGroup(panel);
      undo.push(() => { if (api.hasMaximizedGroup()) api.exitMaximizedGroup(); });
    } else {
      const edge = api.getEdgeGroup(region);
      for (const column of columnsOf(api)) { column.api.setConstraints({ minimumWidth: 0, minimumHeight: 0 }); undo.push(() => column.api.setConstraints({ minimumWidth: MINIMUM.column, minimumHeight: MINIMUM.centreHeight })); }
      // The groups of the other regions share an axis with the documents and keep dockview's 100 px minimum there: lift it too, so the documents can give way entirely.
      for (const position of SIDE_REGIONS) {
        const other = api.getEdgeGroup(position);
        if (!other || position === region) continue;
        other.setConstraints({ minimumWidth: 0, minimumHeight: 0 });
        undo.push(() => other.setConstraints({ minimumWidth: 100, minimumHeight: 100 }));
      }
      if (edge) {
        if (edge.isCollapsed()) edge.expand();
        if (edge.getHeaderPosition() !== "top") edge.setHeaderPosition("top");
        // Dockview never makes the middle smaller than MIDDLE, whatever stands in it. So the dock is made larger by that much, and the workspace cuts the middle off.
        const frame = workspaceRef.current, wide = region === "bottom" ? 0 : MIDDLE, high = region === "bottom" ? MIDDLE : 0;
        let last = "";
        fit = () => {
          const { width, height } = measure();
          if (width < 1 || height < 1 || last === `${width}x${height}`) return;
          last = `${width}x${height}`;
          api.layout(width + wide, height + high, true);
          edge.setSize(region === "bottom" ? { height } : { width });
        };
        if (frame) frame.dataset.enlarged = region;
        undo.push(() => { if (frame) delete frame.dataset.enlarged; const { width, height } = measure(); if (width > 0 && height > 0) api.layout(width, height, true); });
        fit();
      }
    }
    panel.group.element.classList.add("tile-expanded-group");
    undo.push(() => panel.group.element.classList.remove("tile-expanded-group"));
    expand.current = { id: panel.id, group: panel.group.id, centre: region === "centre", ...(fit ? { fit } : {}), undo };
    setExpandedGroup(panel.group.id);
  };

  const panelInfo = (id: string): PanelInfo | null => {
    const api = apiRef.current; const panel = api?.getPanel(id);
    if (!api || !panel) return null;
    const region = regionOf(api, panel.group);
    const columns = columnsOf(api);
    return {
      region, columns: columns.length, inColumn: Math.max(0, columns.findIndex(column => column.id === panel.group.id)), tabsInGroup: panel.group.panels.length,
      preview: region === "centre" && previewCapable(id) && !layout.current.pinned.has(id), pinned: layout.current.pinned.has(id), canSplit: canSplit(measure().width, Number(presentNow(api).left) + Number(presentNow(api).right)),
    };
  };
  /** See `others`. The panel the user works in stays, too. */
  const otherPanels = (): IDockviewPanel[] => {
    const api = apiRef.current; if (!api) return [];
    const asked = new Set(Object.values(PRESETS[live.current.preset].active).flat().map(id => id.replace(/^run:/, "")));
    return api.panels.filter(panel => {
      const tile = latest.current[panel.id];
      return regionOf(api, panel.group) !== "centre" && panel.group.api.location.type === "edge" && panel.id !== api.activePanel?.id && !["explorer", "terminal"].includes(panel.id) && !asked.has(panel.id)
        && tile?.onClose !== undefined && !tile.viewer && !tile.mayClose && unsavedWork(panel.id).length === 0;
    });
  };
  const handle: WorkspaceHandle = {
    activePanelId: () => apiRef.current?.activePanel?.id,
    isExpanded: () => expand.current !== null,
    isShown: id => {
      const api = apiRef.current, panel = api?.getPanel(id);
      if (!api || !panel || panel.group.activePanel?.id !== id || (expand.current && expand.current.group !== panel.group.id)) return false;
      const region = regionOf(api, panel.group);
      return region === "centre" || (api.isEdgeGroupVisible(region) && !api.getEdgeGroup(region)?.isCollapsed());
    },
    toggleExpand: id => {
      const api = apiRef.current;
      const panel = id ? api?.getPanel(id) : api?.activePanel;
      if (!api || !panel || !["grid", "edge"].includes(panel.group.api.location.type)) return;
      // Without a name it is the key or the palette's Restore: whatever is enlarged goes back, also when another panel came to the front behind it.
      const large = expand.current?.id;
      const again = large !== undefined && (id === undefined || large === panel.id), held = document.activeElement;
      restoreExpand();
      if (!again) expandPanel(api, panel);
      // The panel the user clicked in may be hidden now and the focus on the page, where no key reaches the workspace.
      // After a restore they go on in the panel that was enlarged, unless another tab stands in front of it now.
      const back = again ? api.getPanel(large) : undefined;
      const on = back && back.group.activePanel?.id === back.id ? back : panel;
      if (again) on.api.setActive();
      focusPanel(on.id, false, held);
    },
    uncover: id => { if (expand.current && apiRef.current?.getPanel(id)?.group.id !== expand.current.group) restoreExpand(); },
    close: id => {
      const panel = id ? apiRef.current?.getPanel(id) : apiRef.current?.activePanel;
      if (!panel) return;
      const close = () => apiRef.current?.getPanel(panel.id)?.api.close();
      const unsaved = unsavedWork(panel.id), mayClose = latest.current[panel.id]?.mayClose;
      const asked = unsaved.length ? ask({ title: "Unsaved changes", message: "These changes are not saved:", list: unsaved, yes: "Discard and close", no: "Go back", danger: "yes" }).then(answer => answer === "yes") : true;
      const free = asked === true ? mayClose?.() ?? true : asked.then(yes => yes && (mayClose?.() ?? true));
      if (free === true) close(); else if (free) void free.then(yes => { if (yes) close(); });
    },
    popOut: id => {
      const api = apiRef.current;
      const panel = id ? api?.getPanel(id) : api?.activePanel;
      if (!api || !panel) return;
      const { width, height } = measure();
      api.addFloatingGroup(panel, { width: Math.max(320, Math.min(640, (width || 720) - 80)), height: Math.max(240, Math.min(420, (height || 500) - 80)), position: { left: 40, top: 40 } });
    },
    reset: () => {
      const api = apiRef.current; if (!api) return;
      const keep = api.activePanel?.id;
      restoreExpand();
      suppress.current = true;
      try {
        const placement = reconcilePlacement(null, refs());
        layout.current = freshState(live.current.preset, { left: placement.regions.left.tabs.length > 0, right: placement.regions.right.tabs.length > 0, bottom: placement.regions.bottom.tabs.length > 0 }, layout.current.pinned);
        const columns = columnsOf(api);
        const [first, ...others] = columns;
        for (const other of others) for (const panel of [...other.panels]) panel.api.moveTo({ group: first!, skipSetActive: true });
        arrange(api, placement);
        chooseActive(api, placement, true);
      } finally { suppress.current = false; }
      if (keep && api.getPanel(keep)) api.getPanel(keep)?.api.setActive();
      applyPlan(); saveSoon();
    },
    others: () => otherPanels().length,
    closeOthers: () => {
      const found = otherPanels();
      restoreExpand();
      for (const panel of found) apiRef.current?.getPanel(panel.id)?.api.close();
      return found.length;
    },
    pin: id => { layout.current.pinned.add(id); bump(value => value + 1); saveSoon(); },
    moveTo: (id, region) => {
      const api = apiRef.current; const panel = api?.getPanel(id);
      if (!api || !panel) return;
      restoreExpand();
      const target = region === "centre" ? columnsOf(api)[0] ?? ensureCentre(api) : edgeOf(api, region);
      if (!target || target.id === panel.group.id) return;
      panel.api.moveTo({ group: target });
      if (region === "centre") layout.current.pinned.add(id);
      reveal(api, id);
    },
    splitRight: id => {
      const api = apiRef.current; const panel = api?.getPanel(id);
      if (!api || !panel || regionOf(api, panel.group) !== "centre") return false;
      restoreExpand();
      const columns = columnsOf(api);
      if (columns.length >= 2) { const other = columns.find(column => column.id !== panel.group.id); if (other) panel.api.moveTo({ group: other }); }
      else if (panel.group.panels.length > 1 && canSplit(measure().width, Number(presentNow(api).left) + Number(presentNow(api).right))) panel.api.moveTo({ group: panel.group, position: "right" });
      else return false;
      layout.current.pinned.add(id);
      applyPlan(); saveSoon();
      return true;
    },
    canSplit: () => { const api = apiRef.current; return !!api && (columnsOf(api).length >= 2 || canSplit(measure().width, Number(presentNow(api).left) + Number(presentNow(api).right))); },
    collapseRegion: region => { layout.current.mode[region] = "rail"; if (layout.current.focus === region) layout.current.focus = null; applyPlan(); saveSoon(); },
    applyPreset: next => {
      const api = apiRef.current; if (!api) return;
      restoreExpand();
      layout.current.mode = { ...PRESETS[next].modes };
      for (const region of ["centre", ...SIDE_REGIONS] as const) {
        const group = region === "centre" ? columnsOf(api)[0] : edgeOf(api, region);
        const wanted = group && presetActive(next, region, group.panels.map(panel => panel.id), front());
        if (wanted) api.getPanel(wanted)?.api.setActive();
      }
      applyPlan(); saveSoon();
    },
  };
  /**
   * A stage was chosen: the layout of the project in the previous stage is saved under its own key, then the stage's own arrangement
   * is taken up: its saved layout (modes, sizes, front tabs) or, the first time, the preset. Nothing is closed, moved or re-created.
   */
  const switchPreset = (api: DockviewApi, next: PresetId, nextKey: string) => {
    window.clearTimeout(timers.current.save); timers.current.save = 0;
    save(); // under the key of the stage that is being left
    live.current = { key: nextKey, preset: next };
    let saved: LayoutSnapshot | null = null;
    try { saved = parseSnapshot(localStorage.getItem(nextKey)); } catch { /* storage unavailable: the preset's own arrangement */ }
    restoreExpand();
    const bring = (id: string | undefined, group: DockviewGroupPanel | undefined) => { if (id && group?.panels.some(panel => panel.id === id)) api.getPanel(id)?.api.setActive(); return !!id && !!group?.panels.some(panel => panel.id === id); };
    if (saved) {
      layout.current.mode = { left: saved.regions.left.mode, right: saved.regions.right.mode, bottom: saved.regions.bottom.mode };
      layout.current.preferred = { left: saved.regions.left.size, right: saved.regions.right.size, bottom: saved.regions.bottom.size };
      if (saved.recent.length) layout.current.recent = [...saved.recent];
      // What this stage kept open or in the second column is still kept when one of those documents arrives after the change.
      for (const id of saved.pinned) layout.current.pinned.add(id);
      for (const id of saved.centre[1]?.tabs ?? []) secondColumn.current.add(id);
    } else layout.current.mode = { ...PRESETS[next].modes };
    for (const region of ["centre", ...SIDE_REGIONS] as const) {
      const groups = region === "centre" ? columnsOf(api) : [edgeOf(api, region)];
      groups.forEach((group, index) => {
        const savedFront = saved ? (region === "centre" ? saved.centre[index]?.active : saved.regions[region].active) : undefined;
        if (bring(savedFront, group)) return;
        const wanted = group && presetActive(next, region, group.panels.map(panel => panel.id), front());
        if (wanted) api.getPanel(wanted)?.api.setActive();
      });
    }
    layout.current.focus = null;
    applyPlan(); saveSoon();
  };
  useEffect(() => {
    if (live.current.key === storageKey && live.current.preset === preset) return;
    const api = apiRef.current;
    if (!api || !loaded.current) { live.current = { key: storageKey, preset }; return; }
    switchPreset(api, preset, storageKey);
  }, [preset, storageKey]);
  useImperativeHandle(ref, () => handle);

  /** A drag may reorder tabs and move a panel between the two centre columns; it may never make a group or change region. */
  const deny = (api: DockviewApi, event: DockviewWillDropEvent | DockviewWillShowOverlayLocationEvent) => {
    const data = event.getData();
    const from = data?.groupId ? api.getGroup(data.groupId) : undefined;
    const panelId = data?.panelId;
    const source = from?.api.location.type === "floating" ? (panelId ? tileRegion(latest.current[panelId] ?? { id: panelId, title: panelId, children: null }) : undefined) : from ? regionOf(api, from) : undefined; // a floated panel may go back to its home region
    return !isDropAllowed({ kind: event.kind, position: event.position, ...(source ? { from: source } : {}), ...(event.group ? { to: regionOf(api, event.group) } : {}) });
  };

  /** The panel that refuses the dragged tab under the mouse: dimmed until the mouse leaves it. How to move a tab is said once. */
  const refused = useRef<Element | null>(null), refusalTold = useRef(false);
  const markRefused = (place: Element | null) => {
    if (refused.current === place) return;
    refused.current?.classList.remove("drop-refused"); place?.classList.add("drop-refused"); refused.current = place;
  };
  useEffect(() => {
    const over = (event: DragEvent) => { if (refused.current && !(event.target instanceof Node && refused.current.contains(event.target))) markRefused(null); };
    const end = () => {
      if (refused.current && !refusalTold.current) { refusalTold.current = true; notice.current?.("A tab can be dragged only within its own part of the window. Use Move to in the panel menu."); }
      markRefused(null);
    };
    window.addEventListener("dragover", over, true); window.addEventListener("dragend", end, true);
    return () => { window.removeEventListener("dragover", over, true); window.removeEventListener("dragend", end, true); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const onReady = ({ api }: DockviewReadyEvent) => {
    apiRef.current = api;
    let saved: LayoutSnapshot | null = null;
    let migrated = false;
    try {
      saved = parseSnapshot(localStorage.getItem(storageKey));
      migrated = !saved && !!legacyKey && localStorage.getItem(legacyKey) !== null;
    } catch { /* storage unavailable: a fresh layout */ }
    const build = (from: LayoutSnapshot | null) => {
      const placement = reconcilePlacement(from, refs());
      layout.current = from ? fromSnapshot(from) : freshState(preset, { left: placement.regions.left.tabs.length > 0, right: placement.regions.right.tabs.length > 0, bottom: placement.regions.bottom.tabs.length > 0 });
      arrange(api, placement);
      chooseActive(api, placement, !from);
    };
    secondColumn.current = new Set(saved?.centre[1]?.tabs ?? []);
    suppress.current = true;
    try { build(saved); } catch {
      setWarning("Saved layout could not be restored. Using a fresh layout; project files are unchanged.");
      try { build(null); } catch { /* the dock stays as dockview left it */ }
    } finally { suppress.current = false; }
    const own = SIDE_REGIONS.map(region => api.getEdgeGroup(region)?.onDidCollapsedChange(event => {
      const ours = event.isCollapsed ? planned.current[region] === "rail" : planned.current[region] === "open";
      if (applying.current || expand.current || ours) return;
      layout.current.mode[region] = event.isCollapsed ? "rail" : "open";
      if (!event.isCollapsed) { touchRegion(region); layout.current.focus = region; } else if (layout.current.focus === region) layout.current.focus = null;
      planSoon(); saveSoon();
    }));
    subscriptions.current = [...own.filter((item): item is { dispose(): void } => !!item),
      api.onWillShowOverlay(event => {
        const no = deny(api, event);
        markRefused(no ? event.group?.element ?? null : null);
        if (!no) return;
        event.preventDefault();
        const drag = event.nativeEvent as Partial<DragEvent> | undefined;
        if (drag?.dataTransfer) drag.dataTransfer.dropEffect = "none"; // the dock takes every drag as possible: without this the mouse shows no sign
      }),
      api.onWillDrop(event => { if (deny(api, event)) event.preventDefault(); }),
      api.onWillDragGroup(event => event.nativeEvent.preventDefault()),
      api.onDidRemovePanel(panel => {
        used.current.delete(panel.id); layout.current.pinned.delete(panel.id);
        if (!suppress.current) latest.current[panel.id]?.onClose?.();
        planSoon(); saveSoon();
      }),
      api.onDidAddPanel(() => planSoon()),
      api.onDidMovePanel(() => planSoon()),
      api.onDidAddGroup(group => { if (group.api.location.type === "grid") group.api.setConstraints({ minimumWidth: MINIMUM.column, minimumHeight: MINIMUM.centreHeight }); planSoon(); }),
      api.onDidRemoveGroup(() => { window.setTimeout(() => { if (apiRef.current && !expand.current && columnsOf(apiRef.current).length === 0) { try { apiRef.current.addGroup(); } catch { /* disposed */ } } planSoon(); }, 0); }),
      api.onDidActivePanelChange(event => {
        const panel = event?.panel; if (!panel) return;
        used.current.set(panel.id, Date.now());
        const region = regionOf(api, panel.group);
        if (region === "centre") lastColumn.current = panel.group.id;
        saveSoon(); tellFront();
      }),
      api.onDidLayoutChange(() => { saveSoon(); tellFront(); }),
    ];
    loaded.current = true;
    setReady(true);
    if (migrated) notice.current?.("This version arranges panels in four regions, so your earlier tiled layout is not used. Nothing was closed and your files are unchanged.");
    planSoon();
  };
  useEffect(() => {
    const flush = () => flushSave();
    window.addEventListener("pagehide", flush);
    window.addEventListener("beforeunload", flush);
    return () => { window.removeEventListener("pagehide", flush); window.removeEventListener("beforeunload", flush); flushSave(); };
  }, []);
  useEffect(() => () => { subscriptions.current.forEach(subscription => subscription.dispose()); window.clearTimeout(timers.current.save); window.cancelAnimationFrame(timers.current.plan); }, []);
  useEffect(() => {
    const element = workspaceRef.current; if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => planSoon());
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const finish = () => {
      if (!sash.current) return;
      sash.current = false;
      const api = apiRef.current; if (!api) return;
      for (const region of SIDE_REGIONS) {
        const edge = edgeOf(api, region);
        if (!edge || layout.current.mode[region] !== "open" || api.getEdgeGroup(region)?.isCollapsed() || !api.isEdgeGroupVisible(region)) continue;
        const box = edge.element.getBoundingClientRect();
        const size = Math.round(region === "bottom" ? box.height : box.width);
        if (size >= MINIMUM[region]) layout.current.preferred[region] = size;
      }
      planSoon(); saveSoon();
    };
    // A press that is cancelled ends the drag too: the plan must not stay held.
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    window.addEventListener("contextmenu", finish);
    return () => { window.removeEventListener("pointerup", finish); window.removeEventListener("pointercancel", finish); window.removeEventListener("contextmenu", finish); };
  }, []);
  useEffect(() => {
    const api = apiRef.current; if (!api || !ready) return;
    suppress.current = true;
    try {
      for (const panel of [...api.panels]) if (!tiles[panel.id]) api.removePanel(panel);
      for (const tile of Object.values(tiles)) {
        const panel = api.getPanel(tile.id);
        if (!panel) {
          addTile(api, tile); used.current.set(tile.id, Date.now());
          const wanted = pendingFocus.current;
          if (wanted?.id === tile.id) { pendingFocus.current = null; reveal(api, tile.id, wanted.quiet, wanted.passive); }
          // A panel that arrives after the first layout was opened by a command, and opening a panel opens its region (a stage may have hidden
          // it, or it may be a rail): two panels opened in one command each get their region, not only the last one asked for.
          else if (loaded.current && tileRegion(tile) !== "centre") showRegion(tileRegion(tile));
        } else {
          if (panel.api.title !== tile.title) panel.api.setTitle(tile.title);
          // Asked for now: from here on it is a preview the user chose, so the one the user chose before gives way, as if this had just been opened.
          if (grounds.current.has(tile.id) && !tile.background && previewCapable(tile.id) && !layout.current.pinned.has(tile.id))
            for (const entry of documentsOpen(api)) if (entry.id !== tile.id && !entry.pinned && !grounds.current.has(entry.id)) closeDocument(api, entry.id);
        }
      }
      grounds.current = new Set(Object.values(tiles).filter(tile => tile.background).map(tile => tile.id));
      endLostExpand(api);
    } finally { suppress.current = false; }
    planSoon(); saveSoon();
  }, [children, ready]);
  useEffect(() => { if (ready && active && apiRef.current) reveal(apiRef.current, active); }, [active, ready]);
  useEffect(() => {
    if (!ready || !focusRequest || !apiRef.current) return;
    for (const id of focusRequest.before ?? []) reveal(apiRef.current, id, true, true);
    if (apiRef.current.getPanel(focusRequest.id)) reveal(apiRef.current, focusRequest.id, focusRequest.quiet, focusRequest.passive); else pendingFocus.current = focusRequest;
  }, [focusRequest, ready]);
  useEffect(() => {
    const api = apiRef.current; if (!api || !ready) return;
    const panel = maximizedPanel ? api.getPanel(maximizedPanel) : undefined;
    if (panel) { if (expand.current?.id !== panel.id) { restoreExpand(); expandPanel(api, panel); } } else if (expand.current) restoreExpand();
  }, [maximizedPanel, ready]);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    // Alt+M works in the text too. Ctrl+M, the older key, does not: there it is the text's own switch (editor/editorKeys.ts). AltGr comes as both.
    if ((event.ctrlKey || event.metaKey) !== event.altKey && !event.shiftKey && event.key.toLowerCase() === "m") { event.preventDefault(); handle.toggleExpand(); return; }
    const target = event.target as Element;
    // The text editor keeps an Escape that it uses itself (a list, the search field), and the key does not come here then.
    if (event.key === "Escape" && expand.current !== null && !event.defaultPrevented && !event.nativeEvent.isComposing
      && (target.closest?.(".monaco-editor") || !target.closest?.("input:not([type=checkbox]):not([type=radio]), textarea, select, [contenteditable=true], [role=menu], [role=dialog]"))) {
      event.preventDefault();
      restoreExpand();
    }
  };
  // With the focus on the page no key comes to the workspace: what had it is gone or hidden. An open dialog has kept its Escape already.
  useEffect(() => {
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape" && !event.defaultPrevented && expand.current !== null && event.target === document.body) { event.preventDefault(); restoreExpand(); } };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const onDoubleClick = (event: ReactMouseEvent<HTMLDivElement>) => { if ((event.target as Element).closest?.(".dv-tab")) handle.toggleExpand(); };
  /** A press in a region makes it the most recently used one, so the budget keeps the regions the user works in. */
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const target = event.target as Element;
    if (target.closest?.(".dv-sash")) { sash.current = true; return; }
    const api = apiRef.current; const element = target.closest?.(".dv-groupview");
    const group = api && element ? api.groups.find(item => item.element === element) : undefined;
    if (api && group) { const region = regionOf(api, group); touchRegion(region); if (region === "centre") lastColumn.current = group.id; }
  };
  const ui: WorkspaceUi = { tiles, slots, expandedGroup, registerSlot, narrow, setNarrow, hosts, handle, info: panelInfo, isPreview: id => !!panelInfo(id)?.preview };
  return <TileContext.Provider value={tiles}><WorkspaceContext.Provider value={ui}>
    <div className={expandedGroup ? "tile-workspace tile-expanded" : "tile-workspace"} ref={workspaceRef} data-region-modes={ready ? SIDE_REGIONS.map(region => `${region}:${layout.current.mode[region]}>${planned.current[region] ?? "-"}`).join(" ") : undefined} onKeyDown={onKeyDown} onDoubleClick={onDoubleClick} onPointerDownCapture={onPointerDown}>
      {warning && <div role="status">{warning}</div>}
      <DockviewReact
        className="dockview-theme-dark" components={components} tabComponents={tabComponents} defaultTabComponent={TileTab}
        rightHeaderActionsComponent={GroupActions} watermarkComponent={EmptyCentre} noPanelsOverlay="emptyGroup" onReady={onReady}
        dndEdges={false} disableFloatingGroups floatingGroupBounds="boundedWithinViewport"
      />
    </div>
  </WorkspaceContext.Provider></TileContext.Provider>;
}
