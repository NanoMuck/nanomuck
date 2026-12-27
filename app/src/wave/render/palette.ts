/**
 * The palette reader and the theme observer (PRF-02, ACC-01; docs/WAVEFORM_V2.md 4.3, 5.8).
 *
 * Canvas code never names a colour: it calls `readPalette(getComputedStyle(root))` once per frame batch and paints with the
 * strings it gets back. `--wave-*` variables are authored in `scripts/generate-themes.py` for every theme and aliased
 * or overridden in `wave.css` (system colours under `forced-colors: active`). When a variable is missing (a detached element,
 * jsdom) the fallback is a CSS system colour, which is also what the palette resolves to under forced colours, so even then
 * the drawing follows the user's own colours.
 *
 * `observeTheme` reports what changes the palette without a reload: `data-theme` and `data-palette` on the document element,
 * `forced-colors` and `prefers-contrast` (and the colour scheme); the caller turns each report into a `theme` invalidation.
 */
import { PALETTE_KEYS, PALETTE_VARIABLES, type FontSpec, type Palette, type StyleReader } from "./contract";

/** System colours: valid canvas colours that need no literal and follow forced colours. */
export const FALLBACK_PALETTE: Palette = Object.freeze({
  bg: "Canvas", rowAlt: "Canvas", grid: "GrayText", ruler: "Canvas", text: "CanvasText", textMuted: "GrayText", laneSep: "GrayText",
  cursor: "CanvasText", cursorB: "GrayText", marker: "LinkText", flag: "Highlight", x: "Highlight", z: "GrayText", density: "LinkText",
  select: "Highlight", focus: "Highlight", trace1: "LinkText", trace2: "VisitedText", trace3: "ActiveText", trace4: "Highlight",
  trace5: "CanvasText", trace6: "GrayText", trace7: "SelectedItem", trace8: "AccentColor",
});

/** The palette in force on an element; a missing or empty variable falls back to the system colour of its role. */
export function readPalette(style: StyleReader | null | undefined, fallback: Palette = FALLBACK_PALETTE): Palette {
  const palette = { ...fallback } as { -readonly [K in keyof Palette]: string };
  if (!style) return palette;
  for (const key of PALETTE_KEYS) {
    const value = style.getPropertyValue(PALETTE_VARIABLES[key]).trim();
    if (value !== "") palette[key] = value;
  }
  return palette;
}

/** The colours on a selected row under forced colours: its band is Highlight there, which one of the traces may be as well. */
export function onHighlight(palette: Palette): Palette {
  const on = { ...palette } as { -readonly [K in keyof Palette]: string };
  for (const key of ["text", "textMuted", "x", "z", "density", "trace1", "trace2", "trace3", "trace4", "trace5", "trace6", "trace7", "trace8"] as const) on[key] = "HighlightText";
  return on;
}

export function samePalette(a: Palette, b: Palette): boolean {
  return PALETTE_KEYS.every((key) => a[key] === b[key]);
}

/** The shell's type tokens: `--font-ui`, `--font-mono` and `--fs-body` (CSS px; `rem` is taken as 16 px). */
export function readFont(style: StyleReader | null | undefined): FontSpec {
  const read = (name: string): string => style?.getPropertyValue(name).trim() ?? "";
  const size = read("--fs-body");
  const number = Number.parseFloat(size);
  const px = !Number.isFinite(number) || number <= 0 ? 13 : /rem$/.test(size) ? number * 16 : number;
  return { ui: read("--font-ui") || "sans-serif", mono: read("--font-mono") || "monospace", size: px };
}

export interface MediaQueryListLike {
  matches: boolean;
  addEventListener?(type: "change", listener: () => void): void;
  removeEventListener?(type: "change", listener: () => void): void;
}

/** What `observeTheme` and the media readers need from the page; every part defaults to the real one when it exists. */
export interface ThemeEnv {
  root?: Element | null;
  matchMedia?: ((query: string) => MediaQueryListLike) | null;
  MutationObserver?: (new (callback: () => void) => { observe(target: Element, options: { attributes: boolean; attributeFilter: string[] }): void; disconnect(): void }) | null;
}

export const MEDIA_FORCED_COLORS = "(forced-colors: active)";
export const MEDIA_CONTRAST_MORE = "(prefers-contrast: more)";
export const MEDIA_SCHEME_DARK = "(prefers-color-scheme: dark)";

function mediaOf(env: ThemeEnv): ((query: string) => MediaQueryListLike) | null {
  if (env.matchMedia !== undefined) return env.matchMedia;
  return typeof window !== "undefined" && typeof window.matchMedia === "function" ? (query) => window.matchMedia(query) : null;
}

function matches(env: ThemeEnv, query: string): boolean {
  try { return mediaOf(env)?.(query).matches === true; } catch { return false; }
}

/** `forced-colors: active`: the palette holds system colours and the non-colour channel must carry the meaning. */
export function isForcedColors(env: ThemeEnv = {}): boolean {
  return matches(env, MEDIA_FORCED_COLORS);
}

export function prefersMoreContrast(env: ThemeEnv = {}): boolean {
  return matches(env, MEDIA_CONTRAST_MORE);
}

/**
 * Calls `onChange` when `data-theme`, `data-palette` (or `class`) of the document element changes and when `forced-colors`,
 * `prefers-contrast` or the colour scheme change. Returns the function that stops it. Works without a part of the
 * environment (jsdom has no `matchMedia`): the rest still reports.
 */
export function observeTheme(onChange: () => void, env: ThemeEnv = {}): () => void {
  const disposers: (() => void)[] = [];
  const root = env.root !== undefined ? env.root : typeof document !== "undefined" ? document.documentElement : null;
  const Observer = env.MutationObserver !== undefined ? env.MutationObserver : typeof MutationObserver !== "undefined" ? MutationObserver : null;
  if (root && Observer) {
    const observer = new Observer(() => onChange());
    observer.observe(root, { attributes: true, attributeFilter: ["data-theme", "data-palette", "class"] });
    disposers.push(() => observer.disconnect());
  }
  const media = mediaOf(env);
  if (media) {
    for (const query of [MEDIA_FORCED_COLORS, MEDIA_CONTRAST_MORE, MEDIA_SCHEME_DARK]) {
      let list: MediaQueryListLike | null = null;
      try { list = media(query); } catch { list = null; }
      if (!list?.addEventListener) continue;
      const listener = () => onChange();
      list.addEventListener("change", listener);
      disposers.push(() => list.removeEventListener?.("change", listener));
    }
  }
  return () => { for (const dispose of disposers.splice(0)) dispose(); };
}
