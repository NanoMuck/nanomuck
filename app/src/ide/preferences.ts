import { PALETTE_LABELS, THEME_LABELS, type PaletteName, type ThemeName } from "./theme";

/** Comfortable (controls 28 and 36 px, rows 32) or Compact (24 and 32, rows 28): the control and row tokens change, see styles.css. */
export type Density = "comfortable" | "compact";
/** The interface zoom, in percent (section 3: 90 to 150). */
export const ZOOM_STEPS: readonly number[] = [90, 100, 110, 125, 150];
export const DEFAULT_ZOOM = 100;
/** The next zoom step up or down; 0 goes back to 100. A value between steps snaps to the nearest step first. */
export function nextZoom(current: number, direction: -1 | 0 | 1): number {
  if (direction === 0) return DEFAULT_ZOOM;
  const at = ZOOM_STEPS.reduce((best, step, index) => Math.abs(step - current) < Math.abs(ZOOM_STEPS[best]! - current) ? index : best, 0);
  return ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, Math.max(0, at + direction))]!;
}

export interface Preferences {
  editorFontSize: number;
  tabSize: number;
  wordWrap: boolean;
  minimap: boolean;
  autoSave: "off" | "afterDelay";
  autoSaveDelayMs: number;
  terminalFontSize: number;
  confirmTrash: boolean;
  /** Folder new projects are created in ("" asks each time). */
  projectsFolder: string;
  /** Colour theme. */
  theme: ThemeName;
  /** Colour family of the theme. */
  palette: PaletteName;
  density: Density;
  /** Interface zoom in percent, one of ZOOM_STEPS. */
  zoom: number;
}

export const DEFAULT_PREFERENCES: Preferences = {
  editorFontSize: 13, tabSize: 2, wordWrap: false, minimap: false,
  autoSave: "off", autoSaveDelayMs: 1500, terminalFontSize: 13, confirmTrash: true,
  projectsFolder: "",
  theme: "dark", palette: "mint", density: "comfortable", zoom: DEFAULT_ZOOM,
};

const KEY = "nanomuck.preferences.v1";
const clamp = (value: unknown, low: number, high: number, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) ? Math.min(high, Math.max(low, Math.round(value))) : fallback;
const oneOf = <T extends string>(value: unknown, labels: Record<T, string>, fallback: T): T =>
  typeof value === "string" && Object.keys(labels).includes(value) ? value as T : fallback;

/** Parse stored preferences defensively; unknown or out-of-range values fall back to defaults. */
export function normalizePreferences(raw: unknown): Preferences {
  const value = (raw && typeof raw === "object" ? raw : {}) as Partial<Record<keyof Preferences, unknown>>;
  return {
    editorFontSize: clamp(value.editorFontSize, 8, 32, DEFAULT_PREFERENCES.editorFontSize),
    tabSize: clamp(value.tabSize, 1, 8, DEFAULT_PREFERENCES.tabSize),
    wordWrap: typeof value.wordWrap === "boolean" ? value.wordWrap : DEFAULT_PREFERENCES.wordWrap,
    minimap: typeof value.minimap === "boolean" ? value.minimap : DEFAULT_PREFERENCES.minimap,
    autoSave: value.autoSave === "afterDelay" ? "afterDelay" : "off",
    autoSaveDelayMs: clamp(value.autoSaveDelayMs, 300, 60000, DEFAULT_PREFERENCES.autoSaveDelayMs),
    terminalFontSize: clamp(value.terminalFontSize, 8, 32, DEFAULT_PREFERENCES.terminalFontSize),
    confirmTrash: typeof value.confirmTrash === "boolean" ? value.confirmTrash : DEFAULT_PREFERENCES.confirmTrash,
    projectsFolder: typeof value.projectsFolder === "string" ? value.projectsFolder.trim().slice(0, 1024) : "",
    theme: oneOf(value.theme, THEME_LABELS, DEFAULT_PREFERENCES.theme),
    palette: oneOf(value.palette, PALETTE_LABELS, DEFAULT_PREFERENCES.palette),
    density: value.density === "compact" ? "compact" : "comfortable",
    zoom: typeof value.zoom === "number" && ZOOM_STEPS.includes(value.zoom) ? value.zoom : DEFAULT_ZOOM,
  };
}

export function loadPreferences(): Preferences {
  try { return normalizePreferences(JSON.parse(window.localStorage.getItem(KEY) ?? "{}")); }
  catch { return DEFAULT_PREFERENCES; }
}

export function savePreferences(preferences: Preferences): void {
  try { window.localStorage.setItem(KEY, JSON.stringify(preferences)); } catch { /* storage unavailable */ }
}
