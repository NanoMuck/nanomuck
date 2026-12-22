import { expect, it } from "vitest";

// Vitest replaces CSS imports (even ?raw ones) with an empty string, so the files are read from disk. Node built-ins
// have no types in this app's tsconfig, hence the ts-ignore; the test itself runs in Node.
// @ts-ignore
const { readFileSync, readdirSync } = await import("node:fs");
const here = new URL("./", import.meta.url);
const styles = readFileSync(new URL("../styles.css", import.meta.url), "utf8") as string;

// The kit's stylesheets may only use the semantic tokens of the generated THEME block, every one of them in every
// theme, and no hard-coded colour. tests/daemon/test_packaging.py applies the same rule to src/components/*.css only;
// this test covers src/ui/*.css.
const sheets: Record<string, string> = Object.fromEntries((readdirSync(here) as string[]).filter(name => name.endsWith(".css")).map(name => [`./${name}`, readFileSync(new URL(name, here), "utf8") as string]));
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

const generated = styles.slice(0, styles.indexOf("/* THEME:END */"));
function tokensOf(selector: string): Set<string> {
  const start = generated.indexOf(`${selector} {`);
  expect(start, `${selector} block in the THEME block`).toBeGreaterThanOrEqual(0);
  const block = generated.slice(start, generated.indexOf("}", start));
  return new Set([...block.matchAll(/(--[a-z0-9-]+)\s*:/g)].map(match => match[1]!));
}
const themes = { dark: tokensOf(":root"), light: tokensOf(':root[data-theme="light"]'), contrast: tokensOf(':root[data-theme="contrast"]'), soft: tokensOf(':root[data-theme="soft"]') };
/** Scale tokens are emitted once, in the dark :root block every theme inherits. */
const scale = /^--(fs|font|sp|r|h|row)-/;

const css = Object.entries(sheets).map(([file, text]) => ({ file, text: strip(text) }));
const ui = css.find(sheet => sheet.file === "./ui.css")!;

it("finds the kit's stylesheets", () => {
  expect(css.map(sheet => sheet.file).sort()).toEqual(["./UiKitGallery.css", "./ui.css"]);
  expect(themes.dark.size).toBeGreaterThan(40);
});

it("hard-codes no colour (no hex, rgb, hsl, named colour or legacy --c- token)", () => {
  for (const { file, text } of css) {
    expect(text.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [], `${file}: hex colours`).toEqual([]);
    expect(text.match(/\b(?:rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch)\(/g) ?? [], `${file}: colour functions`).toEqual([]);
    expect(text.match(/:\s*(?:white|black|red|green|blue|gray|grey|yellow|orange|purple|pink|silver|navy|teal|maroon|olive|lime|aqua|fuchsia)\b/g) ?? [], `${file}: named colours`).toEqual([]);
    expect(text.match(/--c-[0-9a-f]{8}/g) ?? [], `${file}: legacy tokens`).toEqual([]);
  }
});

it("uses only tokens that exist: every colour token in every theme, every scale token in the base block", () => {
  for (const { file, text } of css) {
    const local = new Set([...text.matchAll(/(--[a-z0-9-]+)\s*:/g)].map(match => match[1]!)); // defined by the sheet itself, from tokens
    const used = new Set([...text.matchAll(/var\(\s*(--[a-z0-9-]+)/g)].map(match => match[1]!));
    const missing: string[] = [];
    for (const token of used) {
      if (local.has(token)) continue;
      if (scale.test(token)) { if (!themes.dark.has(token)) missing.push(`${token} (dark)`); continue; }
      for (const [theme, defined] of Object.entries(themes)) if (!defined.has(token)) missing.push(`${token} (${theme})`);
    }
    expect(missing, `${file}: tokens missing from the THEME block`).toEqual([]);
    expect(used.size, `${file} uses tokens`).toBeGreaterThan(0);
  }
});

it("draws the focus ring as 2 px --focus everywhere it sets one", () => {
  const outlines = ui.text.match(/outline:[^;}]*/g) ?? [];
  const rings = outlines.filter(outline => !/outline:\s*(none|0)\b/.test(outline));
  for (const selector of [".ui-answer:focus-visible", ".ui-btn:focus-visible", ".ui-info:focus-visible", ".ui-pop-docs:focus-visible", ".ui-pop:focus-visible", ".ui-modal:focus-visible",
    ".ui-menu-item:focus-visible", ".ui-menu-trigger:focus-visible", ".ui-field-control:focus-within"]) expect(ui.text, `a focus ring for ${selector}`).toContain(selector);
  expect(rings).toHaveLength(8); // one declaration per rule above (the menu rule serves two selectors)
  for (const ring of rings) expect(ring).toMatch(/^outline:\s*2px solid var\(--focus\)/);
  expect(ui.text).toMatch(/\.ui-btn:focus-visible\s*\{\s*outline:\s*2px solid var\(--focus\)/);
});

it("sizes controls from the tokens: 28 and 36 px buttons, a 28 px field box and icon target, a 20 px chip", () => {
  expect(ui.text).toMatch(/\.ui-btn\s*\{[^}]*\bheight:\s*var\(--h-ctl\)/);
  expect(ui.text).toMatch(/\.ui-btn\[data-size="36"\]\s*\{[^}]*\bheight:\s*var\(--h-ctl-lg\)/);
  expect(ui.text).toMatch(/\.ui-btn--icon\s*\{[^}]*\bwidth:\s*var\(--h-ctl\)/);
  expect(ui.text).toMatch(/\.ui-field-control\s*\{[^}]*\bheight:\s*var\(--h-ctl\)/);
  expect(ui.text).toMatch(/\.ui-info\s*\{[^}]*\bwidth:\s*var\(--h-ctl\)/);
  expect(ui.text).toMatch(/\.ui-chip\s*\{[^}]*\bheight:\s*20px/);
});

it("draws a secondary button with the 3:1 control outline and Not run with a dashed border", () => {
  expect(ui.text).toMatch(/\.ui-btn\s*\{[^}]*\bborder:\s*1px solid var\(--border-control\)/);
  expect(ui.text).toMatch(/\.ui-field-control\s*\{[^}]*\bborder:\s*1px solid var\(--border-control\)/);
  expect(ui.text).toMatch(/\.ui-chip\[data-status="not-run"\]\s*\{[^}]*border-style:\s*dashed/);
});

it("stacks a form under 480 px of container width and keeps motion optional", () => {
  expect(ui.text).toMatch(/@container \(width < 480px\)\s*\{\s*\.ui-form-grid\s*\{\s*grid-template-columns:\s*minmax\(0, 1fr\)/);
  expect(ui.text).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{[^}]*\.ui-spin[^}]*animation:\s*none/);
  expect(ui.text).toMatch(/@media \(forced-colors: active\)/);
});

it("layers the kit above the page in the documented order", () => {
  const z = (selector: RegExp) => Number(ui.text.match(selector)?.[1]);
  expect(z(/\.ui-scrim\s*\{[^}]*z-index:\s*(\d+)/)).toBe(1000);
  expect(z(/\.ui-pop\s*\{[^}]*z-index:\s*(\d+)/)).toBe(2000);
  expect(z(/\.ui-menu-pop\s*\{[^}]*z-index:\s*(\d+)/)).toBe(2000);
  expect(z(/\.ui-toast-viewport\s*\{[^}]*z-index:\s*(\d+)/)).toBe(3000);
  expect(z(/\.ui-tip\s*\{[^}]*z-index:\s*(\d+)/)).toBe(3100);
});

it("keeps the colour of good (--ok) and the colour of the theme (--accent) apart in every style sheet", () => {
  // In Mint both are the same green. In a theme with a gold or a red accent "Simulation finished" would look like a warning.
  const src = new URL("../", import.meta.url);
  const files = (readdirSync(src, { recursive: true }) as string[]).filter(name => name.endsWith(".css"));
  expect(files.length).toBeGreaterThan(25);
  const wrong: string[] = [];
  for (const file of files) {
    const text = strip(readFileSync(new URL(file.replace(/\\/g, "/"), src), "utf8") as string);
    for (const [, selector, rule] of text.matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
      const name = selector!.trim();
      if (/(^|[^a-z])(ready|success|succeeded|passed|met|ok|available|completed|placed|saved)(?![a-z])/.test(name) && /var\(--accent/.test(rule!)) wrong.push(`${file}: ${name} is good, so it takes --ok`);
      if (/\.(active|selected)(?![a-z])|aria-(pressed|selected|current)/.test(name) && /var\(--ok/.test(rule!)) wrong.push(`${file}: ${name} is chosen, so it takes --accent`);
    }
  }
  expect(wrong).toEqual([]);
});
