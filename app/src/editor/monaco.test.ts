// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { SOFT_EDITOR_THEME } from "../ide/theme";
// @ts-ignore: Node built-ins have no types in this app's tsconfig
const { readFileSync } = await import("node:fs");

const themes = vi.hoisted(() => [] as [string, any][]);

vi.mock("@monaco-editor/react", () => ({ loader: { config: vi.fn() } }));
vi.mock("monaco-editor", () => ({ editor: { defineTheme: (name: string, data: unknown) => themes.push([name, data]) } }));
vi.mock("monaco-editor/editor/editor.worker?worker", () => ({ default: class EditorWorker {} }));
vi.mock("monaco-editor/language/json/json.worker?worker", () => ({ default: class JsonWorker {} }));

it("gives the JSON language (.sbproj, .json) its own worker and every other editor the plain one", async () => {
  await import("./monaco");
  const worker = (label: string) => (self.MonacoEnvironment!.getWorker!("workerMain.js", label) as object).constructor.name;
  expect(worker("json")).toBe("JsonWorker");
  expect(worker("editorWorkerService")).toBe("EditorWorker");
}, 60_000); // it loads the whole editor, which takes long on a busy PC

describe("the text area in Soft light", () => {
  // Vitest runs in app/. An editor theme takes no CSS variables, so its colours are written out a second time.
  const styles = readFileSync("src/styles.css", "utf8") as string;
  const block = styles.slice(styles.indexOf(':root[data-theme="soft"] {'));
  const token = (name: string) => new RegExp(`--${name}: (#[0-9a-f]{6});`).exec(block)![1]!;
  const theme = async () => {
    await import("./monaco");
    const [name, data] = themes[0]!;
    const rule = (wanted: string) => `#${(data.rules as { token: string; foreground: string }[]).find(item => item.token === wanted)?.foreground}`;
    return { name, data, rule };
  };
  const light = (hex: string) => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16) / 255).map(part => part <= .04045 ? part / 12.92 : ((part + .055) / 1.055) ** 2.4)
    .reduce((sum, part, index) => sum + part * [.2126, .7152, .0722][index]!, 0);

  it("has the surface, the text and the code colours of the page", async () => {
    const { name, data, rule } = await theme();
    expect(name).toBe(SOFT_EDITOR_THEME); // Monaco takes its white theme for a name it does not know
    expect(data).toMatchObject({ base: "vs", inherit: true });
    expect(data.colors).toMatchObject({ "editor.background": token("panel"), "editor.foreground": token("text"), "editorLineNumber.foreground": token("muted") });
    expect(rule("")).toBe(token("text"));
    for (const code of ["comment", "keyword", "type", "number"]) expect(rule(code), code).toBe(token(`syn-${code}`));
  });

  it("has no text under 4.5:1, also where the colour of the white theme would be too faint", async () => {
    const { data } = await theme();
    const names = (data.rules as { token: string }[]).map(item => item.token);
    expect(names).toEqual(expect.arrayContaining(["keyword.flow", "variable.predefined", "annotation", "metatag", "attribute.name", "constant", "invalid"]));
    const texts = [...(data.rules as { token: string; foreground: string }[]).map(item => [item.token, `#${item.foreground}`]), ["line number", data.colors["editorLineNumber.foreground"]]];
    for (const [text, colour] of texts) expect((light(data.colors["editor.background"]) + .05) / (light(colour) + .05), text).toBeGreaterThanOrEqual(4.5);
  });
});
