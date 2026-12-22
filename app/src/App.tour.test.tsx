// @vitest-environment jsdom
// "Learn the IDE" on the whole window (App.tsx) with its service, editor and dock replaced: how the lessons open, that the strip sees
// what the person does, and the three small repairs that came with them (the node of a native program, the state after saving, the drawing page).
import { act, useEffect, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { tour } from "./learning/tourStore";
import type { ProjectOverview } from "./types";

const h = vi.hoisted(() => {
  const calls: Record<string, any[][]> = {};
  const impl: Record<string, (...args: any[]) => any> = {};
  // Every service call is recorded; one without an answer stays pending, like a slow service.
  const api = new Proxy({} as Record<string, any>, {
    get: (_target, name: string) => (...args: any[]) => { (calls[name] ??= []).push(args); return impl[name] ? impl[name](...args) : new Promise(() => undefined); },
  });
  return { calls, impl, api, behind: null as string | null, front: null as null | (() => void), run: null as null | ((command: string) => void), saved: null as null | ((next: unknown) => Promise<void>) };
});

vi.mock("./api/client", async importOriginal => ({ ...(await importOriginal<Record<string, unknown>>()), api: h.api }));
vi.mock("./runtime/useDaemon", () => ({ useDaemon: () => ({ connection: "connected", health: null, lastEvent: null, runsEnded: 0, endedRuns: {}, runsChanged: 0, runsRevision: () => "0", retry: () => undefined, refreshHealth: async () => null }) }));
vi.mock("@monaco-editor/react", () => ({
  default: function FakeEditor({ value, onChange, onMount }: { value: string; onChange?: (value: string) => void; onMount?: (editor: unknown, monaco: unknown) => void }) {
    const area = useRef<HTMLTextAreaElement>(null);
    useEffect(() => { onMount?.({ getModel: () => null, onDidChangeModelContent: () => undefined, onDidChangeModel: () => undefined, onDidChangeCursorPosition: () => undefined, setPosition: () => undefined, revealLineInCenter: () => undefined, trigger: () => undefined, focus: () => area.current?.focus(), saveViewState: () => null, restoreViewState: () => undefined, onDidBlurEditorText: () => undefined }, { KeyMod: {}, KeyCode: {} }); }, []);
    return <textarea ref={area} aria-label="Editor text" value={value} onChange={event => onChange?.(event.target.value)} />;
  },
}));
vi.mock("./components/TileWorkspace", async () => {
  const React = await import("react");
  return { WorkspaceTile: () => null, TileWorkspace: ({ children, ref, onFrontChange }: any) => {
    React.useImperativeHandle(ref, () => new Proxy({ isShown: (id: string) => id !== h.behind }, { get: (own: any, name: string) => own[name] ?? (() => undefined) }));
    h.front = onFrontChange;
    return <div>{React.Children.toArray(children).filter(React.isValidElement).map((tile: any) =>
    <section key={tile.props.id} data-tile={tile.props.id}>{tile.props.children}</section>)}</div>; } };
});
vi.mock("./components/Dashboard", () => ({ Dashboard: ({ onAction }: any) => { h.run = onAction; return <div>Overview</div>; } }));
vi.mock("./components/MicrofabricationPanel", () => ({ MicrofabricationPanel: ({ onSaved }: any) => { h.saved = onSaved; return <div>Microfabrication</div>; } }));
vi.mock("./components/EmbeddedToolViewer", () => ({ EmbeddedToolViewer: () => <div>Native program</div> }));
vi.mock("@xterm/xterm", () => ({ Terminal: class { options = {}; cols = 80; rows = 24; loadAddon() {} open() {} write() {} focus() {} dispose() {} onData() { return { dispose() {} }; } } }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));

const project = (name: string, descriptor: Record<string, unknown> = {}) => ({ root: `C:/p/${name}`, descriptorPath: `C:/p/${name}/${name}.sbproj`,
  descriptor: { schemaVersion: 1, name, design: { top: "counter", sources: ["rtl/counter.v"], testbenches: ["tb/counter_tb.v"], includeDirs: [], defines: {} }, simulation: { top: "counter_tb", testbench: "tb/counter_tb.v" }, ...descriptor } });
const analog = (pdk: string) => ({ simulation: undefined, design: undefined, analog: { engine: "ngspice", netlist: "analog/inverter.cir", pdk, analysis: { type: "transient", step: "1n", stop: "1u", signals: ["v(out)"] } } });
let projects: ReturnType<typeof project>[];
let files: string[];
let overview: Partial<ProjectOverview>;
let root: Root; let host: HTMLElement;
const settle = async (turns = 6) => { for (let turn = 0; turn < turns; turn++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); }); };
const open = async (first?: ReturnType<typeof project>) => {
  projects = first ? [first] : [];
  if (first) localStorage.setItem("nanomuck.lastProject", first.descriptorPath);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<App />));
  await settle();
};
const button = (name: string) => [...document.querySelectorAll("button")].find(item => (item.getAttribute("aria-label") ?? item.textContent?.trim()) === name);
const click = async (name: string) => { const found = button(name); expect(found, `button ${name}`).toBeDefined(); await act(async () => found!.click()); await settle(); };
const command = async (id: string) => { await act(async () => h.run!(id)); await settle(); };
const key = async (init: KeyboardEventInit) => { await act(async () => { (document.activeElement ?? window).dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })); }); await settle(2); };
const list = () => document.querySelector('[aria-label="Lessons about the IDE"]');
const strip = () => document.querySelector<HTMLElement>(".tour-strip");
const state = () => strip()?.querySelector(".tour-state")?.textContent;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never;
  vi.stubGlobal("fetch", () => new Promise(() => undefined));
  vi.stubGlobal("WebSocket", class { static OPEN = 1; readyState = 0; send() {} close() {} });
  localStorage.clear(); h.behind = null; h.run = null; h.saved = null; overview = {}; files = ["rtl/counter.v", "tb/counter_tb.v", "README.md"];
  for (const name of Object.keys(h.calls)) delete h.calls[name];
  Object.assign(h.impl, {
    openProject: async (path: string) => projects.find(found => found.descriptorPath === path)!,
    listFiles: async () => files.map(path => ({ path, kind: "file", size: 1 })),
    readFile: async (_root: string, path: string) => `text of ${path}\n`,
    earlierRuns: async () => ({ runs: [], notShown: 0 }),
    projectOverview: async () => ({ name: "x", root: "C:/p", target: { kind: "none", title: "" }, technology: {}, results: [], problems: [], counts: { error: 0, warning: 0, info: 0 }, guide: [], next: null, waivers: [], runs: [], ...overview }),
    verilatorStatus: async () => ({ available: true, detail: "ready", version: "Verilator 5" }),
    launchEmbeddedTool: async (tool: string) => ({ id: "t", tool, status: "running", url: "http://127.0.0.1:1/", path: null }),
  });
});
afterEach(async () => {
  await act(async () => { tour.again("window"); tour.close(); });
  await act(async () => root.unmount()); host.remove(); document.body.innerHTML = "";
  vi.unstubAllGlobals(); vi.restoreAllMocks();
});

describe("Learn the IDE in the window", () => {
  it("opens from the start screen without a project; a lesson gives the place back and shows its strip", async () => {
    await open();
    expect(strip()).toBeNull();
    await click("Learn the IDE");
    expect(list()).not.toBeNull();
    await click("Start this lesson");
    expect(list()).toBeNull();
    expect(strip()!.textContent).toContain("Step 1 of 7");
    expect(state()).toBe("Not done yet.");
  });
  it("sees that the search box was opened, whichever way, and keeps it after the box was closed", async () => {
    await open();
    await act(async () => tour.start("window"));
    await key({ key: "P", ctrlKey: true, shiftKey: true });
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(state()).toBe("Done.");
    await key({ key: "Escape" });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(state()).toBe("Done.");
  });
  it("the remembered project is not a step that was done; what it recorded before is named as already so", async () => {
    overview = { runs: [{ id: "sim-1", kind: "simulation", status: "succeeded" }], results: [{ kind: "simulation", state: "passed", job: "sim-1" }] } as unknown as Partial<ProjectOverview>;
    await act(async () => tour.start("project"));
    await open(project("alpha"));
    expect(strip()!.textContent).toContain("Step 1 of 9");
    expect(state()).toBe("Not done yet.");
    await act(async () => { tour.start("simulate"); tour.pass(); });
    await settle();
    expect(state()).toBe("Already so here.");
  });
  it("a project without what a lesson needs is told so, with the sample that fits", async () => {
    await open(project("alpha"));
    await act(async () => tour.start("analog"));
    expect(state()).toBe("This step needs a project with an analog circuit.");
    expect(strip()!.textContent).toContain("A sample that fits: RC low-pass.");
  });
  it("counts a panel only while it is in front of the other tabs", async () => {
    await open(project("alpha"));
    h.behind = "overview";
    await act(async () => h.front!());
    await act(async () => { tour.start("panels"); while (tour.view().step!.id !== "panels.overview") tour.pass(); });
    await settle();
    expect(state()).toBe("Not done yet.");
    h.behind = null;
    await act(async () => h.front!());
    expect(state()).toBe("Done.");
  });
  it("sees a file go to the trash and come back once more, after both were done one step too early", async () => {
    h.impl.fileOperation = async (_path: string, action: string, path: string) => {
      if (action === "trash") { files = files.filter(item => item !== path); return { trashed: `.wafersmith/trash/${path}`, path }; }
      files = [...files, "README.md"]; return { path: "README.md" };
    };
    h.impl.fileUses = async () => [];
    await open(project("alpha"));
    const turn = async () => {
      await act(async () => document.querySelector<HTMLElement>('.tree-row[title="README.md"]')!.click()); await settle();
      await command("file.trash");
      await click("Move to trash");
      await settle();
      const first = state();
      await command("file.restore");
      return [first, state()];
    };
    await act(async () => { tour.start("project"); while (tour.view().step!.id !== "project.trash") tour.pass(); });
    expect(await turn()).toEqual(["Done.", "Done."]);
    await act(async () => tour.pass());
    expect(tour.view().step!.id).toBe("project.restore");
    expect(state()).toBe("Not done yet.");
    expect(await turn()).toEqual(["Not done yet.", "Done."]);
  });
  it("Go to the current lesson step opens a closed strip; without a lesson it opens the list", async () => {
    await open(project("alpha"));
    await act(async () => { tour.start("panels"); tour.close(); });
    expect(strip()).toBeNull();
    await command("help.learn-step");
    await vi.waitFor(() => expect(document.activeElement).toBe(strip()));
    await command("help.learn");
    expect(list()).not.toBeNull();
  });
});

describe("the small repairs beside it", () => {
  it("Process nodes leads to the page where a process is chosen, and says why it cannot", async () => {
    await open(project("alpha"));
    await command("tools.nodes");
    const ways = () => [...document.querySelectorAll<HTMLButtonElement>(".node-ways button")];
    expect(ways().map(way => way.getAttribute("aria-disabled"))).toEqual([null, "true", null]); // no ASIC section: no whole chip
    await act(async () => ways()[2]!.click()); await settle();
    expect(document.querySelector(".node-ways")).toBeNull();
    expect(document.querySelector(".project-settings")).not.toBeNull();
  });
  it.each([["gf180mcuD", "gf180mcuD"], ["ihp-sg13g2", "ihp-sg13g2"], ["ihp-sg13cmos5l", "ihp-sg13cmos5l"], ["sky130A", "sky130A"], ["asap7", undefined]])("a native program gets the node of the project: %s", async (pdk, passed) => {
    await open(project("alpha", analog(pdk)));
    await command("tools.magic");
    expect(h.calls.launchEmbeddedTool).toHaveLength(1);
    expect(h.calls.launchEmbeddedTool![0]![3]).toBe(passed);
  });
  it("saved settings ask for the state of the results again", async () => {
    const first = project("alpha");
    await open(first);
    await command("tools.microfabrication");
    const before = h.calls.projectOverview!.length;
    await act(async () => { await h.saved!({ ...first, descriptor: { ...first.descriptor, description: "changed" } }); });
    await settle();
    expect(h.calls.projectOverview!.length).toBeGreaterThan(before);
  });
  it.each([["gf180mcuD", /GF180/], ["sky130A", /SKY130/]])("a drawing of %s opens as a drawing that names the process", async (pdk, words) => {
    files = ["schematic/inverter.sch", "README.md"];
    await open(project("alpha", analog(pdk)));
    await act(async () => document.querySelector<HTMLElement>('.tree-row[title="schematic/inverter.sch"]')?.click());
    await settle();
    expect(document.querySelector(".schematic-edit-canvas")).not.toBeNull();
    expect(button("Source")!.parentElement!.querySelector("strong")!.textContent).toMatch(words);
  });
});
