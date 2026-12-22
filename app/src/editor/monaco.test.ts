// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { PALETTE_LABELS, monacoTheme, showLook, type PaletteName } from "../ide/theme";
import { editorTheme } from "./editorTheme";
// @ts-ignore: Node built-ins have no types in this app's tsconfig
const { readFileSync } = await import("node:fs");

const themes = vi.hoisted(() => [] as [string, any][]);

vi.mock("@monaco-editor/react", () => ({ loader: { config: vi.fn() } }));
vi.mock("monaco-editor", () => ({ editor: { defineTheme: (name: string, data: unknown) => themes.push([name, data]), addCommand: () => undefined } }));
vi.mock("monaco-editor/editor/editor.worker?worker", () => ({ default: class EditorWorker {} }));
vi.mock("monaco-editor/language/json/json.worker?worker", () => ({ default: class JsonWorker {} }));

it("gives the JSON language (.sbproj, .json) its own worker and every other editor the plain one", async () => {
  await import("./monaco");
  const worker = (label: string) => (self.MonacoEnvironment!.getWorker!("workerMain.js", label) as object).constructor.name;
  expect(worker("json")).toBe("JsonWorker");
  expect(worker("editorWorkerService")).toBe("EditorWorker");
}, 60_000); // it loads the whole editor, which takes long on a busy PC

describe("the text editor has the colours of the page", () => {
  // Vitest runs in app/. The blocks of styles.css in their order: the page, the theme, the family.
  const styles = (readFileSync("src/styles.css", "utf8") as string).replaceAll("\r\n", "\n");
  const tokens = (theme: string, palette: string) => {
    const read: Record<string, string> = {};
    for (const head of [":root", `:root[data-theme="${theme}"]`, `:root[data-theme="${theme}"][data-palette="${palette}"]`]) {
      const at = styles.indexOf(`${head} {`);
      if (at >= 0) for (const [, name, value] of styles.slice(at, styles.indexOf("\n}", at)).matchAll(/--([\w-]+): ([^;]+);/g)) read[name!] = value!;
    }
    return read;
  };
  const light = (hex: string) => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16) / 255).map(part => part <= .04045 ? part / 12.92 : ((part + .055) / 1.055) ** 2.4)
    .reduce((sum, part, index) => sum + part * [.2126, .7152, .0722][index]!, 0);
  const contrast = (one: string, other: string) => { const [high, low] = [light(one), light(other)].sort((a, b) => b - a); return (high! + .05) / (low! + .05); };
  const looks = ["dark", "light", "soft"].flatMap(theme => Object.keys(PALETTE_LABELS).map(palette => [theme, palette] as const));

  it.each(looks)("%s, %s: the surface, the text and the code colours, and nothing too faint", (theme, palette) => {
    const page = tokens(theme, palette), made = editorTheme(theme !== "dark", name => page[name] ?? "")!;
    expect(made.base).toBe(theme === "dark" ? "vs-dark" : "vs");
    expect(made.colors).toMatchObject({ "editor.background": page.panel, "editor.foreground": page.text, "editorLineNumber.foreground": page.muted });
    const rule = (wanted: string) => `#${made.rules.find(item => item.token === wanted)?.foreground}`;
    for (const code of ["comment", "keyword", "type", "number"]) expect(rule(code), code).toBe(page[`syn-${code}`]);
    for (const { token, foreground } of made.rules) expect(contrast(page.panel!, `#${foreground}`), token).toBeGreaterThanOrEqual(4.5);
    expect(contrast(page.panel!, page.muted!)).toBeGreaterThanOrEqual(4.5);
  });

  it("is made before the editor asks for it by its name, and waits while the page has no colours", async () => {
    await import("./monaco");
    expect(themes).toEqual([]); // no style sheet in this test
    const page = tokens("dark", "ocean"), root = document.documentElement;
    for (const [name, value] of Object.entries(page)) root.style.setProperty(`--${name}`, value);
    showLook("dark", "ocean" as PaletteName);
    expect(themes.map(([name]) => name)).toEqual(["nanomuck-dark-ocean"]);
    expect(monacoTheme()).toBe("nanomuck-dark-ocean");
    showLook("contrast");
    expect([monacoTheme(), themes.length]).toEqual(["hc-black", 1]); // Monaco has that one
  });
});
