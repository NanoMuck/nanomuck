// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { SchematicViewer } from "./SchematicViewer";

vi.mock("../api/client", () => ({ api: { renderSchematic: vi.fn() } }));
vi.mock("@monaco-editor/react", () => ({ default: () => null }));
vi.mock("./SchematicCanvas", () => ({ SchematicCanvas: () => <div>graphical editor</div> }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const revoke = vi.fn();
let pictures = 0;
beforeEach(() => {
  pictures = 0;
  URL.createObjectURL = () => `blob:picture-${++pictures}`;
  URL.revokeObjectURL = revoke;
});
afterEach(() => { vi.clearAllMocks(); document.body.innerHTML = ""; });

const viewer = (path = "a.sch", revision = "saved") =>
  <SchematicViewer root="C:/p" path={path} source="v {}" revision={revision} onChange={() => {}} />;
const button = (text: string) => [...document.querySelectorAll("button")].find(item => item.textContent?.trim() === text);
const picture = () => document.querySelector<HTMLImageElement>('img[alt="Analog circuit schematic"]');
const click = async (text: string) => { await act(async () => { button(text)!.click(); }); };
async function openPreview() {
  const mountPoint = document.createElement("div"); document.body.append(mountPoint);
  const root = createRoot(mountPoint);
  await act(async () => root.render(viewer()));
  await click("Xschem preview");
  return root;
}

// Xschem runs Tcl that the project controls, so looking at a schematic must not start it.
describe("the Xschem preview", () => {
  it("runs nothing until the person asks for the render, and says what it runs", async () => {
    vi.mocked(api.renderSchematic).mockImplementation(async () => new Blob(["<svg/>"]));
    const root = await openPreview();
    expect(document.body.textContent).toContain("Xschem runs Tcl code");
    expect(button("Refresh saved")).toBeUndefined();
    expect(picture()).toBeNull();
    expect(api.renderSchematic).not.toHaveBeenCalled();

    await click("Run Xschem and render");
    expect(picture()!.getAttribute("src")).toBe("blob:picture-1");
    expect(vi.mocked(api.renderSchematic).mock.calls).toEqual([["C:/p", "a.sch"]]);

    await click("Refresh saved");
    expect(picture()!.getAttribute("src")).toBe("blob:picture-2");
    expect(revoke).toHaveBeenCalledWith("blob:picture-1");

    // Another file, or newly saved content, is not covered by an earlier click.
    for (const next of [viewer("b.sch"), viewer("a.sch", "saved again")]) {
      await act(async () => root.render(next));
      expect(picture()).toBeNull();
      expect(button("Run Xschem and render")).toBeDefined();
    }
    expect(api.renderSchematic).toHaveBeenCalledTimes(2);
    await act(async () => root.unmount());
    expect(revoke).toHaveBeenCalledWith("blob:picture-2");
  });

  it("drops the answer of a file that is no longer shown", async () => {
    let answer: (blob: Blob) => void = () => {};
    vi.mocked(api.renderSchematic).mockImplementation(() => new Promise<Blob>(resolve => { answer = resolve; }));
    const root = await openPreview();
    await click("Run Xschem and render");
    expect(button("Rendering…")!.disabled).toBe(true);
    await act(async () => root.render(viewer("b.sch")));
    await act(async () => { answer(new Blob(["<svg/>"])); });
    expect(picture()).toBeNull();
    expect(button("Run Xschem and render")!.disabled).toBe(false);
    await act(async () => root.unmount());
  });

  it("says why a render failed and offers it again", async () => {
    vi.mocked(api.renderSchematic).mockRejectedValue(new Error("Xschem is unavailable in the runtime"));
    const root = await openPreview();
    await click("Run Xschem and render");
    expect(document.querySelector('[role="alert"]')!.textContent).toBe("Xschem is unavailable in the runtime");
    expect(button("Run Xschem and render")!.disabled).toBe(false);
    expect(picture()).toBeNull();
    await act(async () => root.unmount());
  });
});
