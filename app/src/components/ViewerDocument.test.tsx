// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { click, mount } from "../ui/testing";
import { EDITOR_DOCUMENT_ID, FileViewerDocument, ProbeContext, ViewerDocument, ViewerList, ViewerTools, useProbeSelect, type ProbeState } from "./ViewerDocument";
import { StripContext } from "./PanelTools";
import waveformGuide from "../../../docs/user-guide/WAVEFORMS.md?raw";
import workspaceGuide from "../../../docs/user-guide/WORKSPACE.md?raw";

const info = { run: "build-12", file: "counter.vcd", time: new Date(2026, 10, 25, 12, 5) };
const button = (host: Element, name: string | RegExp) => [...host.querySelectorAll("button")].find(item => typeof name === "string" ? item.textContent?.trim() === name || item.getAttribute("aria-label") === name : name.test(item.textContent ?? "") || name.test(item.getAttribute("aria-label") ?? ""));

/** A width for the document, as the browser would measure it. */
function widthOf(width: number) {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({ width, height: 400, left: 0, top: 0, right: width, bottom: 400, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect);
}
beforeEach(() => { vi.restoreAllMocks(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("Raw output in the desktop app (release-1)", () => {
  afterEach(() => { delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__; });

  it("offers no link, which the desktop window would drop: it says where the file is and copies the path", async () => {
    (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const path = String.raw`C:\chips\counter\.wafersmith\runs\build-12\counter.gds`;
    const place = { root: String.raw`C:\chips\counter`, path: ".wafersmith/runs/build-12/counter.gds" };
    const { host } = await mount(<ViewerDocument kind="layout" info={{ file: "counter.gds" }} raw={{ note: "This file is binary and has no text form.", href: "http://x/counter.gds", place }}>body</ViewerDocument>);
    await click(button(host, "Raw output")!);
    const region = host.querySelector('[role="region"][aria-label="Raw output"]')!;
    expect(region.querySelector("a")).toBeNull();
    expect(region.textContent).toContain(`The file is at: ${path}`);
    // It says where the file is, not what does not work. The app does open files in other programs (GTKWave, KLayout, from buttons beside this view).
    expect(region.textContent).not.toMatch(/does not work|another program/);
    expect(region.querySelector("code")!.textContent).toBe(path);
    await click(button(region, "Copy path")!);
    expect(writeText).toHaveBeenCalledWith(path);
    expect(region.querySelector('[role="status"]')!.textContent).toBe("Copied the path.");
  });

  it("keeps the link in a browser", async () => {
    const { host } = await mount(<ViewerDocument kind="layout" info={{ file: "a.gds" }} raw={{ note: "No text.", href: "http://x/a.gds", place: { root: "/home/a", path: "a.gds" } }}>body</ViewerDocument>);
    await click(button(host, "Raw output")!);
    const region = host.querySelector('[role="region"][aria-label="Raw output"]')!;
    expect(region.querySelector("a")!.getAttribute("href")).toBe("http://x/a.gds");
    expect(region.querySelector("code")).toBeNull();
    expect(region.textContent).not.toContain("The file is at:");
  });

  // The service sends a run's output as an attachment, so a browser saves it (e2e/viewers.spec.ts clicks the link).
  it("is described by the guides as it behaves: the link downloads, and only the link is missing in the desktop app", () => {
    for (const guide of [workspaceGuide, waveformGuide]) {
      const text = guide.replace(/\s+/g, " ");
      expect(text).toMatch(/\*\*Open the file\*\* downloads the file/);
      expect(text).toMatch(/that link does not work/);
      expect(text).not.toMatch(/another program/);
      expect(text).not.toMatch(/\*\*Open the file\*\*[^.]*new tab/);
    }
  });
});

describe("ViewerDocument: the chrome every viewer carries", () => {
  it("has Raw output always, and it swaps the viewer for the text without unmounting the viewer", async () => {
    const { host } = await mount(<ViewerDocument kind="waveform" info={info} raw={{ text: "$timescale 1ns $end\n#0\n", href: "http://x/counter.vcd" }}><div data-testid="viewer">drawing</div></ViewerDocument>);
    const raw = button(host, "Raw output")!;
    expect(raw).toBeTruthy();
    expect(raw.getAttribute("aria-pressed")).toBe("false");
    expect(host.querySelector(".viewer-body")!.hasAttribute("hidden")).toBe(false);
    await click(raw);
    expect(raw.getAttribute("aria-pressed")).toBe("true");
    expect(host.querySelector(".viewer-body")!.hasAttribute("hidden")).toBe(true);
    expect(host.querySelector('[data-testid="viewer"]')).not.toBeNull(); // still mounted: a canvas keeps its view
    const region = host.querySelector('[role="region"][aria-label="Raw output"]')!;
    expect(region.querySelector("pre")!.textContent).toBe("$timescale 1ns $end\n#0\n");
    expect(region.querySelector("a")!.getAttribute("href")).toBe("http://x/counter.vcd");
    await click(raw);
    expect(host.querySelector('[role="region"][aria-label="Raw output"]')).toBeNull();
  });
  it("shows a sentence when the output has no text form, and the clip notice when the text is cut", async () => {
    const { host } = await mount(<ViewerDocument kind="layout" info={{ file: "a.gds" }} raw={{ note: "This file is binary and has no text form.", href: "http://x/a.gds" }}>body</ViewerDocument>);
    await click(button(host, "Raw output")!);
    expect(host.querySelector('[role="region"][aria-label="Raw output"]')!.textContent).toContain("This file is binary and has no text form.");
    expect(host.querySelector("pre")).toBeNull();
    const big = "line of raw output\n".repeat(30000);
    const second = await mount(<ViewerDocument kind="waveform" info={info} raw={{ text: big }}>body</ViewerDocument>);
    await click(button(second.host, "Raw output")!);
    expect(second.host.querySelector(".viewer-raw-clip")!.textContent).toMatch(/Showing the first 256 KB of \d+(\.\d)? (KB|MB)/);
  });
  it("puts run, file and time on one line behind the (i)", async () => {
    const { host } = await mount(<ViewerDocument kind="waveform" info={info} raw={{}}>body</ViewerDocument>);
    expect(host.textContent).not.toContain("build-12");           // not in the body
    await click(button(host, "Run, file and time")!);
    expect(document.querySelector('[role="dialog"][aria-label="Run, file and time"]')!.textContent).toBe("Run build-12 · counter.vcd · 25 Nov 12:05");
  });
  it("is named by its kind and file, and carries no toolbar or title row of its own", async () => {
    const { host } = await mount(<ViewerDocument kind="layout" info={{ file: "counter.gds" }} raw={{}}>body</ViewerDocument>);
    expect(host.querySelector('[role="group"][aria-label="Layout viewer, counter.gds"]')).not.toBeNull();
    expect(host.querySelector(".output-toolbar, .gds-toolbar, h1, h2, h3")).toBeNull();
  });
  it("puts its tools in the dock strip when there is one, the viewer's first, in the DOM as on screen", async () => {
    const slot = document.createElement("span"); document.body.append(slot);
    const { host } = await mount(<StripContext.Provider value={{ slot, panelId: "output:a:b" }}>
      <ViewerDocument kind="waveform" info={info} raw={{ text: "x" }}><ViewerTools><button type="button">Zoom in</button></ViewerTools>body</ViewerDocument></StripContext.Provider>);
    expect(host.querySelector("button")).toBeNull();                            // nothing in the body
    const names = [...slot.querySelectorAll("button")].map(item => item.getAttribute("aria-label") ?? item.textContent!.trim());
    expect(names).toEqual(["Zoom in", "Raw output", "Run, file and time"]);     // the focus order is the order on screen
    slot.remove();
  });
});

describe("Cross-probe is a toggle in the strip, not a panel", () => {
  const probe = (patch: Partial<ProbeState> = {}): ProbeState => ({ enabled: false, signal: null, source: null, toggle: vi.fn(), select: vi.fn(), references: signal => <p>refs for {signal}</p>, ...patch });
  it("shows the toggle only on a viewer with signals, and only when the app offers cross-probe", async () => {
    const withProbe = await mount(<ProbeContext.Provider value={probe()}><ViewerDocument kind="waveform" info={info} raw={{}} probeable>body</ViewerDocument></ProbeContext.Provider>);
    expect(button(withProbe.host, "Cross-probe")!.getAttribute("aria-pressed")).toBe("false");
    const layout = await mount(<ProbeContext.Provider value={probe()}><ViewerDocument kind="layout" info={info} raw={{}}>body</ViewerDocument></ProbeContext.Provider>);
    expect(button(layout.host, "Cross-probe")).toBeUndefined();
    const bare = await mount(<ViewerDocument kind="waveform" info={info} raw={{}} probeable>body</ViewerDocument>);
    expect(button(bare.host, "Cross-probe")).toBeUndefined();
  });
  it("toggles through the app and opens the references only in the document the signal was chosen in", async () => {
    const toggle = vi.fn();
    const first = await mount(<ProbeContext.Provider value={probe({ enabled: true, signal: "clk", source: "output:a:one", toggle })}>
      <ViewerDocument id="output:a:one" kind="waveform" info={info} raw={{}} probeable>one</ViewerDocument>
      <ViewerDocument id="output:a:two" kind="waveform" info={info} raw={{}} probeable>two</ViewerDocument>
    </ProbeContext.Provider>);
    const regions = [...first.host.querySelectorAll('[role="region"][aria-label="Cross-probe"]')];
    expect(regions).toHaveLength(2);
    expect(regions[0]!.textContent).toBe("refs for clk");
    expect(regions[1]!.textContent).toBe("Choose a signal name to find it in the design.");
    await click(button(first.host, "Cross-probe")!);
    expect(toggle).toHaveBeenCalledTimes(1);
  });
  it("puts the references beside a wide drawing and below a narrow one; the drawing stays the same element", async () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    const view = (enabled: boolean) => <ProbeContext.Provider value={probe({ enabled })}><ViewerDocument kind="waveform" info={info} raw={{}} probeable><i>waves</i></ViewerDocument></ProbeContext.Provider>;
    const at = async (width: number) => { widthOf(width); const { host } = await mount(view(true)); return host.querySelector(".viewer-probe")!.parentElement!; };
    const wide = await at(900);
    expect(wide.dataset.probe).toBe("beside");
    expect(wide.querySelector(":scope > .viewer-body i")!.textContent).toBe("waves");
    expect((await at(600)).dataset.probe).toBe("below");
  });
  it("gives a viewer a signal handler only while the toggle is on", async () => {
    const select = vi.fn();
    function Probe({ id }: { id: string }) { const pick = useProbeSelect(id); return <button onClick={() => pick?.("q")} data-live={pick ? "yes" : "no"}>pick</button>; }
    const off = await mount(<ProbeContext.Provider value={probe({ select })}><Probe id="output:a:b" /></ProbeContext.Provider>);
    expect(off.host.querySelector("button")!.dataset.live).toBe("no");
    const on = await mount(<ProbeContext.Provider value={probe({ enabled: true, select })}><Probe id="output:a:b" /></ProbeContext.Provider>);
    await click(on.host.querySelector("button")!);
    expect(select).toHaveBeenCalledWith("q", "output:a:b");
  });
  it("a file viewer reports itself as the editor document", async () => {
    const select = vi.fn();
    const { host } = await mount(<ProbeContext.Provider value={probe({ enabled: true, select })}>
      <FileViewerDocument path="sim/waveforms.csv" kind="analog" source="time,v(out)\n0,0">{pick => <button onClick={() => pick?.("v(out)")}>probe</button>}</FileViewerDocument></ProbeContext.Provider>);
    await click([...host.querySelectorAll("button")].find(item => item.textContent === "probe")!);
    expect(select).toHaveBeenCalledWith("v(out)", EDITOR_DOCUMENT_ID);
  });
});

describe("ViewerList: layers and signals collapse inside the document", () => {
  const list = <ViewerList label="Layers" count="2 of 31 shown"><ul aria-label="Layer list"><li>met1</li><li>met2</li></ul></ViewerList>;
  it("sits beside the drawing from 480 px, and collapses to a rail on its own button", async () => {
    widthOf(520);
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    const { host } = await mount(<ViewerDocument kind="layout" info={info} raw={{}}>{list}</ViewerDocument>);
    expect(host.querySelector("aside.viewer-list")).not.toBeNull();
    expect(host.querySelector('[aria-label="Layer list"]')!.textContent).toBe("met1met2");
    const hide = button(host, "Hide layers")!;
    expect(hide.getAttribute("aria-expanded")).toBe("true");
    await click(hide);
    expect(host.querySelector('[aria-label="Layer list"]')).toBeNull();
    expect(host.querySelector("aside.viewer-list")!.getAttribute("data-open")).toBe("false");
    await click(button(host, "Show layers")!);
    expect(host.querySelector('[aria-label="Layer list"]')).not.toBeNull();
  });
  it("is a popover from the strip under 480 px, with the drawing keeping the room", async () => {
    widthOf(420);
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    const { host } = await mount(<ViewerDocument kind="layout" info={info} raw={{}}>{list}</ViewerDocument>);
    expect(host.querySelector("aside.viewer-list")).toBeNull();
    expect(document.querySelector('[aria-label="Layer list"]')).toBeNull();     // closed until asked for
    const trigger = button(host, /^\s*Layers/)!;
    expect(trigger.textContent!.trim()).toBe("Layers");                          // the strip says one word; the count is in the popup
    await click(trigger);
    const popup = document.querySelector('[role="dialog"][aria-label="Layers"]')!;
    expect(popup.textContent).toContain("2 of 31 shown");
    expect(popup.querySelector('[aria-label="Layer list"]')!.textContent).toBe("met1met2");
    await act(async () => { document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(document.querySelector('[role="dialog"][aria-label="Layers"]')).toBeNull();
  });
  it("reads a width it cannot measure as wide, so a viewer outside the dock keeps its list", async () => {
    const { host } = await mount(<ViewerDocument kind="layout" info={info} raw={{}}>{list}</ViewerDocument>);
    expect(host.querySelector("aside.viewer-list")).not.toBeNull();
    const bare = await mount(list);
    expect(bare.host.querySelector("aside.viewer-list")).not.toBeNull();
  });
});
