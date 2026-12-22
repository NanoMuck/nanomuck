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

const viewer = (path = "a.sch", revision = "v {}", source = revision) =>
  <SchematicViewer root="C:/p" path={path} source={source} revision={revision} onChange={() => {}} />;
const status = () => document.querySelector('[role="status"]')?.textContent;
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

it("opens on the drawing, which runs nothing, also in a project with a process", async () => {
  const mountPoint = document.createElement("div"); document.body.append(mountPoint);
  const root = createRoot(mountPoint);
  await act(async () => root.render(<SchematicViewer path="a.sch" source="v {}" pdk="sky130A" onChange={() => {}} />));
  expect(document.body.textContent).toContain("graphical editor");
  expect(document.querySelector(".output-toolbar strong")!.textContent).toBe("SKY130A schematic");
  expect(button("Xschem preview")).toBeUndefined(); // without the folder of the project there is no picture
  await act(async () => root.render(<SchematicViewer root="C:/p" path="a.sch" source="v {}" pdk="sky130A" onChange={() => {}} />));
  await click("Xschem preview");
  expect(button("Run Xschem and render")).toBeDefined();
  expect(api.renderSchematic).not.toHaveBeenCalled();
  await click("Drawing");
  expect(document.body.textContent).toContain("graphical editor");
  await act(async () => root.unmount());
});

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

    // The last picture stays when the sheet changes, and the page says that it is older. Nothing runs by itself.
    expect(status()).toBeUndefined();
    await act(async () => root.render(viewer("a.sch", "v {}", "typed")));
    expect(status()).toContain("not in this picture");
    await act(async () => root.render(viewer("a.sch", "saved again")));
    expect(picture()!.getAttribute("src")).toBe("blob:picture-2");
    expect(status()).toContain("The sheet changed after this picture was made.");
    expect(api.renderSchematic).toHaveBeenCalledTimes(2);
    await click("Draw it again");
    expect(picture()!.getAttribute("src")).toBe("blob:picture-3");
    expect(status()).toBeUndefined();
    // Another file is not covered by an earlier click.
    await act(async () => root.render(viewer("b.sch")));
    expect(picture()).toBeNull();
    expect(button("Run Xschem and render")).toBeDefined();
    expect(api.renderSchematic).toHaveBeenCalledTimes(3);
    await act(async () => root.unmount());
    expect(revoke).toHaveBeenCalledWith("blob:picture-3");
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
