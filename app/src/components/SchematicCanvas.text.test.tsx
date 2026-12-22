// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { onlyText } from "./SchematicCanvas";
import { SchematicViewer } from "./SchematicViewer";

vi.mock("../api/client", () => ({ api: { renderSchematic: vi.fn() } }));
vi.mock("../editor/SourceEditor", () => ({ SourceEditor: ({ value }: { value: string }) => <pre>{value}</pre> }));
// @ts-ignore Node built-ins have no types here.
const { readFileSync } = await import("node:fs");
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const settling = readFileSync("../examples/rc-transient/cace/templates/settling.sch", "utf8") as string;
const EMPTY = "v {xschem version=3.4.6 file_version=1.2}\nG {}\nK {}\nV {}\nS {}\nE {}\n";

let root: Root | null = null;
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = null; document.body.innerHTML = ""; });
async function open(source: string) {
  const mountPoint = document.createElement("div"); document.body.append(mountPoint);
  root = createRoot(mountPoint);
  await act(async () => root!.render(<SchematicViewer root="C:/p" path="a.sch" source={source} revision="saved" onChange={() => undefined} />));
}
const notice = () => document.querySelector(".schematic-text-only");

it("says that a file holds only text, and opens its source", async () => {
  await open(settling);
  expect(notice()?.textContent).toContain("This schematic has no parts and no wires. The file has only text.");
  expect(document.querySelector(".schematic-edit-canvas")).not.toBeNull(); // a drawing can still be started here
  await act(async () => notice()!.querySelector("button")!.click());
  expect(document.querySelector("pre")?.textContent).toContain(".control");
});

it("says nothing about a new file or a drawing", async () => {
  await open(EMPTY);
  expect(notice()).toBeNull();
  expect(onlyText(settling.replace(/\r?\n/g, "\r\n"))).toBe(true);
  expect(onlyText(settling.replace(/\r\n/g, "\n"))).toBe(true);
  expect(onlyText(`${settling}\nC {res.sym} 300 -100 1 0 {name=R1 value=1k}`)).toBe(false);
  expect(onlyText(`${settling}\nN 270 -100 160 -100 {lab=in}`)).toBe(false);
  // Xschem writes long properties over several lines; a line or a box is a drawing too.
  const spread = settling + "\nN 380 -290 380 -260 {\nlab=VSS}\nC {res.sym} 360 -290 0 0 {name=R1\nvalue=1k}\n";
  expect(onlyText(spread)).toBe(false);
  expect(onlyText(`${settling}\nL 4 0 0 10 10 {}`)).toBe(false);
  expect(onlyText("")).toBe(false);
});
