/** Colour themes and colour families. Both are generated into styles.css (scripts/generate-themes.py);
 * this file picks them and keeps Monaco's editor theme in step. */
export type ThemeName = "dark" | "soft" | "light" | "contrast" | "system";
export type ResolvedTheme = Exclude<ThemeName, "system">;
/** A colour family changes surfaces, text and accent of the dark, soft and light themes. High contrast ignores it. */
export type PaletteName = "mint" | "ocean" | "violet" | "paper" | "rose" | "graphite" | "christmas";

export const THEME_LABELS: Record<ThemeName, string> = {
  dark: "Dark", soft: "Soft light", light: "Light", contrast: "High contrast", system: "Match Windows (light or dark)",
};
export const PALETTE_LABELS: Record<PaletteName, string> = {
  mint: "Mint", ocean: "Ocean", violet: "Violet", paper: "Paper", rose: "Rose", graphite: "Graphite", christmas: "Christmas",
};

export function resolveTheme(theme: ThemeName, prefersLight = typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: light)").matches): ResolvedTheme {
  return theme === "system" ? (prefersLight ? "light" : "dark") : theme;
}

/** Monaco's theme for the look of the page: its own one for high contrast, else one in the colours of the page (editor/editorTheme.ts). */
export function monacoTheme(): string {
  const { theme = "dark", palette = "mint" }: DOMStringMap = typeof document !== "undefined" ? document.documentElement.dataset : {};
  return theme === "contrast" ? "hc-black" : `nanomuck-${theme}-${palette}`;
}

let define: () => void = () => undefined;
/** `now` makes the editor's theme for the look on the page: now, and before anything asks for the next one (Monaco takes its white theme for a name that it does not know). */
export function defineWithLook(now: () => void): void { define = now; now(); }

/** Puts the look on the page, at once. Without a family the page keeps the one it has. */
export function showLook(theme: ThemeName, palette?: PaletteName): void {
  const { dataset } = document.documentElement;
  dataset.theme = resolveTheme(theme);
  if (palette === "mint") delete dataset.palette;
  else if (palette) dataset.palette = palette;
  define();
}

export async function applyTheme(theme: ThemeName, palette?: PaletteName): Promise<void> {
  showLook(theme, palette);
  try {
    const { loader } = await import("@monaco-editor/react");
    const monaco = await loader.init();
    monaco.editor.setTheme(monacoTheme());
  } catch { /* the editor is not loaded yet: it picks the theme up when it is */ }
}
