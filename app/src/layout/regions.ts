/**
 * The layout rules of docs/UI_DESIGN_V2.md section 1 as pure functions (phase 2.2).
 *
 * Nothing here imports dockview, React or the DOM, so every rule is tested without a browser:
 * the width and height budget (which regions are open, which are rails, every size), the drop rules that
 * keep the four regions, the preview-tab policy for documents, presets, and the saved layout (version 2).
 * `TileWorkspace` is the only caller; it turns the answers into dockview calls.
 */
import type { Region } from "../ide/commands";

export type { Region };
/** The regions that collapse to a rail. The centre holds the documents and never collapses. */
export type SideRegion = Exclude<Region, "centre">;
export const SIDE_REGIONS: readonly SideRegion[] = ["left", "right", "bottom"];
/** open: expanded; rail: collapsed to a 36 px strip of icons and marks; hidden: not drawn at all (an empty region, or a preset that hides it). */
export type RegionMode = "open" | "rail" | "hidden";

export const RAIL = 36;
/** Width of the separator between two panes. */
export const SASH = 4;
/** One tab strip per group (`--row-strip`). */
export const STRIP = 32;
/** Section 1: Explorer 200 wide, right panels 320 wide, console 120 high, a centre column 360 wide and 240 high. */
export const MINIMUM = { left: 200, right: 320, bottom: 120, column: 360, centreHeight: 240 } as const;
/** Sizes of a first launch (width for left and right, height for the bottom). */
export const PREFERRED: Readonly<Record<SideRegion, number>> = { left: 280, right: 380, bottom: 240 };
export const MAX_COLUMNS = 2;
export const MAX_DOCUMENTS = 12;
/** A tab never shrinks below this width; what does not fit goes into the chevron menu. */
export const MIN_TAB_WIDTH = 96;

/** How many panes may be visible at once, by window width (rule 2: 5 from 1252 px, 4 from 892, 3 from 608, 1 below). */
export function paneCap(width: number): number {
  return width >= 1252 ? 5 : width >= 892 ? 4 : width >= 608 ? 3 : 1;
}

export interface BudgetInput {
  /** The size workspace area, in px. */
  width: number;
  height: number;
  /** Centre columns now (1 or 2). */
  columns: number;
  /** What the user, or the preset, wants for each region. */
  mode: Readonly<Record<SideRegion, RegionMode>>;
  /** Whether the region holds at least one panel; an empty region is never drawn. */
  present: Readonly<Record<SideRegion, boolean>>;
  /** Wanted sizes (width for left and right, height for the bottom). */
  preferred: Readonly<Record<SideRegion, number>>;
  /** Regions the user touched, most recent first. A region that is not in the list counts as least recently used. */
  recent: readonly SideRegion[];
  /** A side region the user has just opened. It opens even when the window cannot hold it beside a centre column at its minimum (see `centreMinimum`). */
  focus?: SideRegion | null;
}
export type RegionPlan = { mode: "hidden" } | { mode: "rail" } | { mode: "open"; size: number };
export interface BudgetPlan {
  columns: 1 | 2;
  regions: Readonly<Record<SideRegion, RegionPlan>>;
  /** Visible panes: centre columns plus the open regions. */
  panes: number;
  /** Regions that wanted to be open and were collapsed to a rail because the window cannot give them their minimum. */
  squeezed: SideRegion[];
  /** The minimum width of a centre column: 360, or 0 while a region the user opened is squeezing the documents (a window under about 724 px). */
  centreMinimum: number;
}

/** Regions from the most to the least recently used; regions the user never touched come last, in the order left, right, bottom. */
const mostRecentFirst = (recent: readonly SideRegion[]): SideRegion[] => {
  const rank = (region: SideRegion) => { const index = recent.indexOf(region); return index < 0 ? SIDE_REGIONS.length + SIDE_REGIONS.indexOf(region) : index; };
  return [...SIDE_REGIONS].sort((a, b) => rank(a) - rank(b));
};

/**
 * Rule 4: auto-collapse is the only focus mode. Regions are opened from the most to the least recently used for as
 * long as the window gives every open region its minimum and the number of visible panes stays within `paneCap`; what
 * does not fit stays a rail (so the least recently used region collapses first, and opening a rail collapses the next
 * least recently used). A window that cannot hold two centre columns even with both side regions as rails merges the
 * second into the first. Preferred sizes are granted most recently used first and clipped to what is left. A region
 * the user has just opened (`focus`) is the exception to the minimum of the centre: a window too narrow for it
 * beside a document column still opens it, at its own minimum, and the documents keep what is left (so the pane
 * count can then exceed the cap by one). Dockview enforces none of this, so the workspace runs this plan on every
 * resize, every region change and after every load.
 */
export function planBudget(input: BudgetInput): BudgetPlan {
  const { width, height } = input;
  const shown = { left: false, right: false, bottom: false } as Record<SideRegion, boolean>;
  const wanted = { left: false, right: false, bottom: false } as Record<SideRegion, boolean>;
  const open = { left: false, right: false, bottom: false } as Record<SideRegion, boolean>;
  for (const region of SIDE_REGIONS) {
    shown[region] = input.present[region] && input.mode[region] !== "hidden";
    wanted[region] = shown[region] && input.mode[region] === "open";
  }
  let columns: 1 | 2 = input.columns >= 2 ? 2 : 1;
  let centreMinimum: number = MINIMUM.column;
  const widthNeeded = () => {
    let need = columns * centreMinimum;
    let boundaries = columns - 1;
    for (const region of ["left", "right"] as const) if (shown[region]) { need += open[region] ? MINIMUM[region] : RAIL; boundaries += 1; }
    return need + SASH * boundaries;
  };
  if (widthNeeded() > width && columns === 2) columns = 1;
  const panes = () => columns + SIDE_REGIONS.filter(region => open[region]).length;
  const cap = paneCap(width);
  const order = mostRecentFirst(input.recent);
  const bottomRoom = height - MINIMUM.centreHeight - SASH;
  for (const region of order) {
    if (!wanted[region] || panes() + 1 > cap) continue;
    if (region === "bottom") { if (bottomRoom >= MINIMUM.bottom) open.bottom = true; continue; }
    open[region] = true;
    if (widthNeeded() > width) open[region] = false;
  }
  // A region the user has just opened is never left as a rail: it opens, the other side regions become rails and the centre keeps what is left.
  const focus = input.focus && input.focus !== "bottom" && wanted[input.focus] ? input.focus : null;
  const squeeze = focus !== null && !open[focus];
  if (focus && squeeze) {
    open.left = false; open.right = false; open[focus] = true;
    columns = 1; centreMinimum = 0;
  }

  const sizes: Partial<Record<SideRegion, number>> = {};
  let spare = width - widthNeeded();
  for (const region of order) {
    if (region === "bottom" || !open[region]) continue;
    const extra = squeeze ? 0 : Math.max(0, Math.min(input.preferred[region] - MINIMUM[region], spare));
    sizes[region] = MINIMUM[region] + extra;
    spare -= extra;
  }
  if (open.bottom) sizes.bottom = Math.round(Math.min(Math.max(input.preferred.bottom, MINIMUM.bottom), bottomRoom));
  const plan = (region: SideRegion): RegionPlan => !shown[region] ? { mode: "hidden" } : open[region] ? { mode: "open", size: sizes[region] ?? MINIMUM[region] } : { mode: "rail" };
  return {
    columns, panes: panes(),
    regions: { left: plan("left"), right: plan("right"), bottom: plan("bottom") },
    squeezed: SIDE_REGIONS.filter(region => wanted[region] && !open[region]),
    centreMinimum,
  };
}

/** Moves a region to the front of the recently used list. */
export const touch = (recent: readonly SideRegion[], region: Region): SideRegion[] =>
  region === "centre" ? [...recent] : [region, ...recent.filter(item => item !== region)];

/** Whether two centre columns can exist in a window this wide (both side regions as rails). */
export const canSplit = (width: number, sidesPresent = 2): boolean => 2 * MINIMUM.column + RAIL * sidesPresent + SASH * (1 + sidesPresent) <= width;

export type DropKind = "tab" | "header_space" | "content" | "edge";
/**
 * Rule 1 and the home-region rule. A drop is refused when it would make a group (a window edge, or the side of a
 * group's content) and when it would move a panel to another region; reordering tabs and moving between the two
 * centre columns stay possible. "Move to" in the panel menu is the way to change region.
 */
export function isDropAllowed({ kind, position, from, to }: { kind: DropKind; position?: string; from?: Region; to?: Region }): boolean {
  if (kind === "edge") return false;
  if (kind === "content" && position !== undefined && position !== "center") return false;
  return !(from && to && from !== to);
}

export interface DocumentEntry { id: string; pinned: boolean; dirty: boolean; lastUsed: number }
/**
 * Rule 3: documents open as preview tabs. The next preview replaces the previous one; a pinned tab (edited, kept,
 * split) stays; never more than `max` documents. Returns the ids to close before `incoming` is shown. A tab with
 * unsaved changes is never closed by this rule.
 */
export function planDocuments(open: readonly DocumentEntry[], incoming: { id: string; pin: boolean }, max = MAX_DOCUMENTS): string[] {
  const others = open.filter(entry => entry.id !== incoming.id);
  const close = new Set<string>();
  const isNew = others.length === open.length;
  if (isNew && !incoming.pin) for (const entry of others) if (!entry.pinned && !entry.dirty) close.add(entry.id);
  const remaining = others.filter(entry => !close.has(entry.id));
  const over = remaining.length + 1 - max;
  if (over > 0) for (const entry of remaining.filter(item => !item.dirty).sort((a, b) => a.lastUsed - b.lastUsed).slice(0, over)) close.add(entry.id);
  return [...close];
}

/* ---- presets (section 1, rule 5) ---- */

export type PresetId = "write" | "simulate" | "build" | "review";
export const PRESET_IDS: readonly PresetId[] = ["write", "simulate", "build", "review"];
export interface Preset {
  id: PresetId; label: string;
  modes: Readonly<Record<SideRegion, RegionMode>>;
  /** Tabs to bring to the front, per region, in order of preference; an entry ending in `*` matches a prefix, one starting with `run:` counts only once the project has a recorded run. The first that is open wins. */
  active: Readonly<Partial<Record<Region, readonly string[]>>>;
}
/** A preset sets only active tabs, sizes and collapsed regions; it never closes a document or touches a file. */
export const PRESETS: Readonly<Record<PresetId, Preset>> = {
  write: { id: "write", label: "Write", modes: { left: "open", right: "open", bottom: "hidden" }, active: { left: ["explorer"], centre: ["design"], right: ["overview"] } },
  simulate: { id: "simulate", label: "Simulate", modes: { left: "open", right: "rail", bottom: "open" }, active: { left: ["explorer"], centre: ["output:*", "design"], bottom: ["simulation"] } },
  build: { id: "build", label: "Build", modes: { left: "open", right: "open", bottom: "open" }, active: { left: ["explorer"], centre: ["design"], right: ["run:pipeline", "flow", "pipeline"], bottom: ["simulation"] } },
  review: { id: "review", label: "Review", modes: { left: "rail", right: "open", bottom: "open" }, active: { centre: ["output:*", "design"], right: ["pipeline", "results"], bottom: ["problems"] } },
};
export const DEFAULT_PRESET: PresetId = "write";
export function presetActive(preset: PresetId, region: Region, tabs: readonly string[], context: { run?: boolean } = {}): string | undefined {
  for (const wanted of PRESETS[preset].active[region] ?? []) {
    const onceRun = wanted.startsWith("run:");
    if (onceRun && !context.run) continue;
    const name = onceRun ? wanted.slice(4) : wanted;
    const found = name.endsWith("*") ? tabs.find(id => id.startsWith(name.slice(0, -1))) : tabs.find(id => id === name);
    if (found) return found;
  }
  return undefined;
}

/* ---- the saved layout (version 2) ---- */

export const layoutKey = (project: string, preset: string) => `nanomuck.layout.v2:${project}:${preset}`;
/** The key of today's free-tiling layout. It is never read for geometry and never deleted. */
export const legacyLayoutKey = (project: string) => `nanomuck.tiles.v1:${project}`;

export interface GroupSnapshot { tabs: string[]; active?: string }
export interface RegionSnapshot extends GroupSnapshot { mode: RegionMode; size: number }
export interface LayoutSnapshot {
  v: 2;
  regions: Record<SideRegion, RegionSnapshot>;
  /** One or two columns. */
  centre: GroupSnapshot[];
  /** Regions most recently used first. */
  recent: SideRegion[];
  /** Documents the user kept (edited, split, "Keep open"). */
  pinned: string[];
}
/** `beside`: a comparison that opens in the second centre column. */
export interface PanelRef { id: string; home: Region; beside?: boolean }

const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
const group = (value: unknown): GroupSnapshot | null => {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const tabs = strings(record.tabs);
  return { tabs, ...(typeof record.active === "string" && tabs.includes(record.active) ? { active: record.active } : {}) };
};
/** Reads a saved layout; anything unexpected gives `null` (a fresh layout), never an exception. */
export function parseSnapshot(text: string | null | undefined): LayoutSnapshot | null {
  if (!text) return null;
  try {
    const raw = JSON.parse(text) as Record<string, unknown>;
    if (!raw || raw.v !== 2 || typeof raw.regions !== "object" || !raw.regions || !Array.isArray(raw.centre)) return null;
    const regions = {} as Record<SideRegion, RegionSnapshot>;
    for (const region of SIDE_REGIONS) {
      const value = (raw.regions as Record<string, unknown>)[region];
      const base = group(value);
      if (!base) return null;
      const record = value as Record<string, unknown>;
      const mode: RegionMode = record.mode === "open" || record.mode === "rail" || record.mode === "hidden" ? record.mode : "open";
      const size = typeof record.size === "number" && Number.isFinite(record.size) ? Math.max(MINIMUM[region], Math.round(record.size)) : PREFERRED[region];
      regions[region] = { ...base, mode, size };
    }
    const centre = raw.centre.slice(0, MAX_COLUMNS).map(group).filter((item): item is GroupSnapshot => item !== null);
    return { v: 2, regions, centre: centre.length ? centre : [{ tabs: [] }], recent: strings(raw.recent).filter((item): item is SideRegion => item === "left" || item === "right" || item === "bottom"), pinned: strings(raw.pinned) };
  } catch { return null; }
}
export const serializeSnapshot = (snapshot: LayoutSnapshot): string => JSON.stringify(snapshot);
/** Whether this project already has a saved layout: a project that does opens as it was left, nothing is brought to the front on load. */
export function hasSavedLayout(project: string, preset: string = DEFAULT_PRESET): boolean {
  try { return parseSnapshot(globalThis.localStorage?.getItem(layoutKey(project, preset))) !== null; } catch { return false; }
}

/** Where every panel goes. */
export interface Placement { regions: Record<SideRegion, GroupSnapshot>; centre: GroupSnapshot[] }
/**
 * What to build: the saved arrangement with panels that no longer exist dropped, and panels the layout does not know
 * added at the end of their home region. A panel the user moved to another region stays where they put it.
 */
export function reconcilePlacement(saved: LayoutSnapshot | null, panels: readonly PanelRef[]): Placement {
  const known = new Map(panels.map(panel => [panel.id, panel.home]));
  const placed = new Set<string>();
  const keep = (source: GroupSnapshot | undefined): GroupSnapshot => {
    const tabs = (source?.tabs ?? []).filter(id => known.has(id) && !placed.has(id));
    for (const id of tabs) placed.add(id);
    return { tabs, ...(source?.active && tabs.includes(source.active) ? { active: source.active } : {}) };
  };
  const regions = { left: keep(saved?.regions.left), right: keep(saved?.regions.right), bottom: keep(saved?.regions.bottom) };
  let centre = (saved?.centre ?? [{ tabs: [] }]).map(keep).filter(column => column.tabs.length > 0);
  if (centre.length === 0) centre = [{ tabs: [] }];
  for (const panel of panels) {
    if (placed.has(panel.id)) continue;
    placed.add(panel.id);
    if (panel.home === "centre" && panel.beside && centre.length < MAX_COLUMNS) centre.push({ tabs: [panel.id] });
    else if (panel.home === "centre" && panel.beside) centre[centre.length - 1]!.tabs.push(panel.id);
    else (panel.home === "centre" ? centre[0]! : regions[panel.home]).tabs.push(panel.id);
  }
  return { regions, centre };
}
