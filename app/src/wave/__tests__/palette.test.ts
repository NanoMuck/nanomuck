import { describe, expect, it } from "vitest";
import { PALETTE_VARIABLES, TRACE_KEYS } from "../render/contract";

// Vitest replaces CSS imports with an empty string, so the stylesheet is read from disk. Node built-ins have no types in
// this app's tsconfig (see ui/ui.tokens.test.ts); the test itself runs in Node.
// @ts-ignore
const { readFileSync } = await import("node:fs");
const styles = readFileSync(new URL("../../styles.css", import.meta.url), "utf8") as string;
const generated = styles.slice(0, styles.indexOf("/* THEME:END */"));

type Theme = "dark" | "light" | "contrast" | "soft";
const THEMES: Theme[] = ["dark", "light", "contrast", "soft"];
const SELECTORS: Record<Theme, string> = { dark: ":root", light: ':root[data-theme="light"]', contrast: ':root[data-theme="contrast"]', soft: ':root[data-theme="soft"]' };

/** `--name: value;` declarations of one theme block of the generated region, comments removed. */
function declarations(theme: Theme): Map<string, string> {
  const start = generated.indexOf(`${SELECTORS[theme]} {`);
  expect(start, `${theme} block`).toBeGreaterThanOrEqual(0);
  const block = generated.slice(start, generated.indexOf("\n}", start)).replace(/\/\*[\s\S]*?\*\//g, "");
  const out = new Map<string, string>();
  for (const match of block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) out.set(match[1]!, match[2]!.trim());
  return out;
}
const tokens: Record<Theme, Map<string, string>> = { dark: declarations("dark"), light: declarations("light"), contrast: declarations("contrast"), soft: declarations("soft") };

/** A token's value with `var(--other)` references followed inside the same theme block. */
function resolve(theme: Theme, name: string, depth = 0): string {
  const value = tokens[theme].get(name);
  expect(value, `${theme}: ${name} is defined`).toBeDefined();
  const ref = /^var\((--[a-z0-9-]+)\)$/.exec(value!);
  if (!ref) return value!;
  expect(depth, `${theme}: ${name} alias chain`).toBeLessThan(5);
  return resolve(theme, ref[1]!, depth + 1);
}

function rgb(hex: string): [number, number, number] {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  expect(m, `${hex} is #rrggbb`).not.toBeNull();
  const n = parseInt(m![1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const toLinear = (c: number) => { const v = c / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const luminance = (lin: number[]) => 0.2126 * lin[0]! + 0.7152 * lin[1]! + 0.0722 * lin[2]!;
const contrast = (a: [number, number, number], b: [number, number, number]) => {
  const la = luminance(a.map(toLinear)), lb = luminance(b.map(toLinear));
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};

// Colour-vision deficiency simulation: Machado, Oliveira and Fernandes (2009), severity 1.0, applied in linear RGB,
// then CIELAB (D65) and the CIE76 distance. No rounding between the steps.
const CVD: Record<"protanopia" | "deuteranopia" | "tritanopia", number[][]> = {
  protanopia: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deuteranopia: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.011820, 0.042940, 0.968881]],
  tritanopia: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.303900]],
};
const mul = (m: number[][], v: number[]) => m.map((row) => row[0]! * v[0]! + row[1]! * v[1]! + row[2]! * v[2]!);
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
function lab(lin: number[]): [number, number, number] {
  const [x, y, z] = mul([[0.4124564, 0.3575761, 0.1804375], [0.2126729, 0.7151522, 0.0721750], [0.0193339, 0.1191920, 0.9503041]], lin) as [number, number, number];
  const fx = f(x / 0.95047), fy = f(y), fz = f(z / 1.08883);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}
const simulate = (hex: string, kind: keyof typeof CVD) => lab(mul(CVD[kind], rgb(hex).map(toLinear)).map(clamp01));
const normal = (hex: string) => lab(rgb(hex).map(toLinear));
const delta = (a: number[], b: number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);

const traceColours = (theme: Theme) => TRACE_KEYS.map((key) => resolve(theme, PALETTE_VARIABLES[key]));

describe("W0-A3 wave palette (ACC-01, ACC-04)", () => {
  it("W0-A3: render/contract.ts names exactly the --wave-* tokens of the generated block, in every theme", () => {
    const wanted = Object.values(PALETTE_VARIABLES).sort();
    for (const theme of THEMES) {
      const present = [...tokens[theme].keys()].filter((name) => name.startsWith("--wave-")).sort();
      expect(present, theme).toEqual(wanted);
      for (const name of wanted) expect(resolve(theme, name), `${theme} ${name}`).toMatch(/^(#[0-9a-f]{6}|rgb\(.*\))$/i);
    }
    expect(TRACE_KEYS.map((key) => PALETTE_VARIABLES[key])).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map((n) => `--wave-trace-${n}`));
  });

  it("W0-A3: each --wave-trace-* colour reaches 3:1 against --wave-bg in every theme", () => {
    for (const theme of THEMES) {
      const bg = rgb(resolve(theme, "--wave-bg"));
      for (const key of TRACE_KEYS) {
        const ratio = contrast(rgb(resolve(theme, PALETTE_VARIABLES[key])), bg);
        expect(ratio, `${theme} ${key}`).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it("W0-A3: the eight trace colours are at least CIE76 20 apart pairwise under protanopia, deuteranopia and tritanopia", () => {
    for (const theme of THEMES) {
      const colours = traceColours(theme);
      expect(new Set(colours).size, `${theme} distinct`).toBe(8);
      const views: [string, (hex: string) => number[]][] = [
        ["normal vision", normal],
        ["protanopia", (hex) => simulate(hex, "protanopia")],
        ["deuteranopia", (hex) => simulate(hex, "deuteranopia")],
        ["tritanopia", (hex) => simulate(hex, "tritanopia")],
      ];
      for (const [view, see] of views) {
        const seen = colours.map(see);
        for (let i = 0; i < 8; i++) for (let j = i + 1; j < 8; j++) {
          expect(delta(seen[i]!, seen[j]!), `${theme} ${view}: trace ${i + 1} against ${j + 1}`).toBeGreaterThanOrEqual(20);
        }
      }
    }
  });

  it("W0-A3: the simulation maths is sane (white stays white, red and green collapse under protanopia and deuteranopia)", () => {
    for (const kind of Object.keys(CVD) as (keyof typeof CVD)[]) expect(delta(simulate("#ffffff", kind), normal("#ffffff"))).toBeLessThan(1);
    expect(delta(simulate("#ff0000", "protanopia"), simulate("#00a000", "protanopia"))).toBeLessThan(delta(normal("#ff0000"), normal("#00a000")) / 2);
    expect(delta(simulate("#ff0000", "deuteranopia"), simulate("#00a000", "deuteranopia"))).toBeLessThan(delta(normal("#ff0000"), normal("#00a000")) / 2);
  });

  it("W0-A3: text reaches 4.5:1 and cursors, marker, flag, x, z, density, lane separator and focus 3:1 against --wave-bg (ACC-04)", () => {
    const text = ["wave-text", "wave-text-muted"];
    const marks = ["wave-cursor", "wave-cursor-b", "wave-marker", "wave-flag", "wave-x", "wave-z", "wave-density", "wave-lane-sep", "wave-focus"];
    for (const theme of THEMES) {
      const bg = rgb(resolve(theme, "--wave-bg"));
      for (const name of text) expect(contrast(rgb(resolve(theme, `--${name}`)), bg), `${theme} ${name}`).toBeGreaterThanOrEqual(4.5);
      for (const name of marks) expect(contrast(rgb(resolve(theme, `--${name}`)), bg), `${theme} ${name}`).toBeGreaterThanOrEqual(3);
    }
  });

  it("W0-A3: the palette is the full eight colours in every theme (nothing had to shrink)", () => {
    for (const theme of THEMES) expect(traceColours(theme)).toHaveLength(8);
  });
});

describe("FIX1-7 the trace colours keep their hue and leave red to x and failures", () => {
  /** HSL hue in degrees and saturation 0 to 1. */
  const hsl = (hex: string): { hue: number; saturation: number } => {
    const [r, g, b] = rgb(hex).map((v) => v / 255) as [number, number, number];
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    if (d === 0) return { hue: 0, saturation: 0 };
    const sector = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return { hue: sector * 60, saturation: d / (1 - Math.abs(max + min - 1)) };
  };
  const redLike = (hue: number) => hue < 35 || hue > 330;

  it("FIX1-7 each slot is one hue family (or grey) in every theme", () => {
    for (let slot = 0; slot < 8; slot++) {
      const seen = THEMES.map((theme) => hsl(traceColours(theme)[slot]!));
      const grey = seen.map((c) => c.saturation < 0.25);
      expect(new Set(grey).size, `slot ${slot + 1} is grey in all themes or in none`).toBe(1);
      if (grey[0]) continue;
      for (const a of seen) for (const b of seen) expect(Math.min(Math.abs(a.hue - b.hue), 360 - Math.abs(a.hue - b.hue)), `slot ${slot + 1} hue`).toBeLessThanOrEqual(25);
    }
  });

  it("FIX1-7 no trace colour is red-like; x and the failure flag are", () => {
    for (const theme of THEMES) {
      traceColours(theme).forEach((hex, i) => { const c = hsl(hex); expect(c.saturation >= 0.25 && redLike(c.hue), `${theme} trace ${i + 1} ${hex}`).toBe(false); });
      for (const name of ["--wave-x", "--wave-flag"]) expect(redLike(hsl(resolve(theme, name)).hue), `${theme} ${name}`).toBe(true);
    }
  });
});
