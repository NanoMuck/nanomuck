// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { DesignSuitePanel, type SuiteState } from "./DesignSuitePanel";
import type { ProjectInfo } from "../types";
import { unsavedWork } from "../ide/unsaved";
import { click, mount, typeText } from "../ui/testing";
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
import { NotStarted } from "../ide/startQuestion";
vi.mock("../api/client", () => ({ api: { suiteState: vi.fn(), listFiles: vi.fn(), saveSuite: vi.fn(), checkSuite: vi.fn(), exportSuite: vi.fn(), aiReview: vi.fn(), startSimulation: vi.fn() } }));
const project = { root: "/lab", descriptorPath: "/lab/lab.sbproj", descriptor: { name: "lab", schemaVersion: 1, design: { top: "counter", sources: ["src/counter.sv"], testbenches: [] } } } as ProjectInfo;
const initial: SuiteState = { manifest: { schemaVersion: 1, name: "Test suite", tools: {} }, sha256: "initial", bindings: {}, catalogue: [{ id: "verilator", name: "Verilator", domain: "RTL", support: "Integrated simulation", url: "https://verilator.org" }], presets: { rtl: ["verilator"], analog: [] }, limits: "Direct adapter executables only" };
beforeEach(() => {
  vi.clearAllMocks(); vi.mocked(api.suiteState).mockResolvedValue(structuredClone(initial));
  vi.mocked(api.listFiles).mockResolvedValue([{ path: "lab.sbproj", kind: "file" }, { path: "src/counter.sv", kind: "file" }, { path: ".env", kind: "file" }, { path: "README.md", kind: "file" }]);
  vi.mocked(api.saveSuite).mockImplementation(async (_, state) => ({ ...state, sha256: "saved" }));
});
async function setup(selectedProject = project) {
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  const onWorkflow = vi.fn();
  await act(async () => root.render(<DesignSuitePanel project={selectedProject} beforeAction={async () => {}} onWorkflow={onWorkflow} />));
  const click = async (text: string) => act(async () => [...host.querySelectorAll("button")].find(button => button.textContent === text)!.click());
  const field = (text: string) => [...host.querySelectorAll("label")].find(label => label.textContent?.trim() === text)!.querySelector<HTMLInputElement | HTMLTextAreaElement>("input,textarea")!;
  const set = async (text: string, value: string) => act(async () => { const element = field(text); Object.getOwnPropertyDescriptor(element instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype, "value")!.set!.call(element, value); element.dispatchEvent(new Event("input", { bubbles: true })); });
  return { host, click, field, set, onWorkflow, close: async () => { await act(async () => root.unmount()); host.remove(); } };
}
it("selects and saves tool combinations with explicit limits and workflow navigation", async () => {
  const ui = await setup();
  try {
    await ui.click("RTL combination"); await ui.set("Requested Verilator version", "5.020"); await ui.set("Local Verilator executable", "/opt/verilator/bin/verilator");
    await ui.click("Save toolchain");
    expect(api.saveSuite).toHaveBeenCalledWith("/lab/lab.sbproj", expect.objectContaining({ bindings: { verilator: "/opt/verilator/bin/verilator" }, manifest: expect.objectContaining({ tools: { verilator: { enabled: true, version: "5.020" } } }) }));
    expect(ui.host.textContent).toContain("does not download or execute arbitrary installers");
    await ui.click("Verification & analysis"); expect(ui.onWorkflow).toHaveBeenCalledWith("tools.characterization");
  } finally { await ui.close(); }
});
it("marks the chosen combination and names the ticked tools beside it", async () => {
  const yosys = { id: "yosys", name: "Yosys", domain: "RTL", support: "", url: "https://example.org" };
  vi.mocked(api.suiteState).mockResolvedValue({ ...structuredClone(initial), catalogue: [...initial.catalogue, yosys], presets: { rtl: ["verilator", "yosys"], formal: ["verilator", "yosys"], analog: [] } });
  const ui = await setup();
  const marked = () => [...ui.host.querySelectorAll('button[aria-pressed="true"]')].map(button => button.textContent).filter(name => name!.endsWith("combination"));
  try {
    expect(marked()).toEqual([]); // nor the one that has no tools at all
    expect(ui.host.textContent).toContain("Nothing chosen: every run uses the tools that are there.");
    await ui.click("FORMAL combination"); // the same two tools as RTL: the pressed one is marked
    expect(marked()).toEqual(["FORMAL combination"]);
    expect(ui.host.textContent).toContain("Chosen: Verilator, Yosys");
    await act(async () => (ui.field("Yosys") as HTMLInputElement).click());
    expect(marked()).toEqual([]);
    expect(ui.host.textContent).toContain("Chosen: Verilator.");
  } finally { await ui.close(); }
});
it("is cut into named pages, and a tool that is not ticked is folded away until it is wanted", async () => {
  vi.mocked(api.suiteState).mockResolvedValue(tools({ verilator: { enabled: true, version: "auto" } }));
  const ui = await setup();
  const page = () => [...ui.host.querySelectorAll<HTMLElement>(".suite-page")].filter(part => !part.hidden).map(part => part.querySelector("h3")!.textContent);
  try {
    expect([...ui.host.querySelectorAll("nav button")].map(button => button.textContent)).toEqual(["Tools & workflow", "Timing by hand", "GTKWave", "Tool versions", "Share / import", "AI assistant"]);
    const other = [...ui.host.querySelectorAll("details")].find(part => part.querySelector("summary")!.textContent === "Other tools (2)")!;
    expect([other.open, other.contains(ui.field("Icarus Verilog")), other.contains(ui.field("Verilator"))]).toEqual([false, true, false]);
    await act(async () => (ui.field("Icarus Verilog") as HTMLInputElement).click());
    expect(other.contains(ui.field("Icarus Verilog"))).toBe(true); // it does not jump away under the hand
    expect(page()).toEqual(["Continue with"]);
    await ui.click("Timing by hand");
    expect(page()).toEqual(["Timing by hand (OpenSTA)"]);
    expect(ui.host.textContent).toContain("Every chip build already checks the timing. Use this form only for files from elsewhere.");
    await ui.set("Gate netlist", "mapped.v");
    await ui.click("See timing paths");
    expect(ui.onWorkflow).toHaveBeenCalledWith("tools.characterization");
    await ui.click("Tool versions");
    expect(page()).toEqual(["Install an exact repository package version"]);
    await ui.click("Timing by hand");
    const netlist = [...ui.host.querySelectorAll("label")].find(label => label.textContent!.startsWith("Gate netlist"))!;
    expect(netlist.querySelector("textarea")!.value).toBe("mapped.v"); // what was typed is still there
  } finally { await ui.close(); }
});
it("starts the explicitly selected simulator and identifies its run", async () => {
  vi.mocked(api.startSimulation).mockResolvedValue({ id: "sim-test" } as Awaited<ReturnType<typeof api.startSimulation>>);
  const ui = await setup({ ...project, descriptor: { ...project.descriptor, simulation: { engine: "verilator", top: "counter_tb", trace: true } } });
  try {
    expect(api.startSimulation).not.toHaveBeenCalled();
    await ui.click("Simulate with Icarus");
    expect(api.startSimulation).toHaveBeenCalledWith("/lab/lab.sbproj", "iverilog");
    expect(ui.host.textContent).toContain("Icarus Verilog has started (sim-test). Run output shows it like every simulation.");
  } finally { await ui.close(); }
});
it("AI is opt-in, explicit context only, memory-only key, and no execution", async () => {
  vi.mocked(api.aiReview).mockResolvedValue({ text: "Suggested RTL — verify it" });
  const ui = await setup();
  try {
    await ui.click("AI assistant"); await ui.set("Model ID", "user-model"); await ui.set("API key (memory only; optional for local models)", "canary-key"); await ui.set("Generate or review request", "Explain counter");
    const ask = [...ui.host.querySelectorAll("button")].find(button => button.textContent === "Ask AI — no tool execution")!;
    expect(ask.disabled).toBe(true);
    await act(async () => [...ui.host.querySelectorAll("label")].find(label => label.textContent?.includes("Send this prompt"))!.querySelector("input")!.click());
    await ui.click("Ask AI — no tool execution");
    expect(api.aiReview).toHaveBeenCalledWith(expect.objectContaining({ files: [], apiKey: "canary-key", consent: true }));
    expect(ui.host.textContent).toContain("No project files changed and no tools ran");
    expect(ask.disabled).toBe(true);
    await ui.click("Clear key"); expect(ui.field("API key (memory only; optional for local models)").value).toBe("");
  } finally { await ui.close(); }
});
it("in the desktop window each install page is a link that opens in the browser", async () => {
  Object.assign(window, { __TAURI_INTERNALS__: {} });
  const ui = await setup();
  try {
    expect([...ui.host.querySelectorAll('a[target="_blank"]')]).toEqual([]);
    expect(ui.host.querySelector<HTMLAnchorElement>('a[href^="https://verilator.org"]')?.title).toMatch(/^Opens in your browser: /);
  } finally { await ui.close(); delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__; }
});
it("says that tool choices are not saved until they are saved or taken back", async () => {
  const ui = await setup();
  const unsaved = () => [ui.host.textContent!.includes("Not saved yet"), unsavedWork("suite")];
  const tick = () => act(async () => ui.host.querySelector<HTMLInputElement>(".eng-card input[type=checkbox]")!.click());
  try {
    expect(unsaved()).toEqual([false, []]);
    await tick();
    expect(unsaved()).toEqual([true, ["Design suite: tool choices"]]);
    await tick(); // taken back: a tool that is off is the same as one that was never named
    expect(unsaved()).toEqual([false, []]);
    await tick(); await ui.set("Local Verilator executable", "/opt/verilator");
    await ui.click("Check saved toolchain"); // the check looks at the file and saves nothing
    expect(unsaved()).toEqual([true, ["Design suite: tool choices"]]);
    vi.mocked(api.saveSuite).mockRejectedValueOnce(new Error("The file has changed"));
    await ui.click("Save toolchain");
    expect(unsaved()[0]).toBe(true);
    await ui.click("Save toolchain");
    expect(unsaved()).toEqual([false, []]);
    await ui.click("ANALOG combination");
    expect(unsaved()[0]).toBe(true);
  } finally { await ui.close(); }
  expect(unsavedWork()).toEqual([]);
});
const icarus = { id: "iverilog", name: "Icarus Verilog", domain: "RTL", support: "", url: "https://example.org" }, vvp = { ...icarus, id: "vvp", name: "Icarus vvp" };
const simulated = { ...project, descriptor: { ...project.descriptor, simulation: { engine: "verilator", top: "counter_tb", trace: true } } } as ProjectInfo;
const tools = (next: SuiteState["manifest"]["tools"], extra: Partial<SuiteState> = {}): SuiteState =>
  ({ ...structuredClone(initial), catalogue: [...initial.catalogue, icarus, vvp], ...extra, manifest: { ...initial.manifest, tools: next } });
it("says nothing when the person did not start the run after all", async () => {
  vi.mocked(api.startSimulation).mockRejectedValue(new NotStarted());
  const ui = await setup(simulated);
  try {
    await ui.click("Simulate with Icarus");
    expect(api.startSimulation).toHaveBeenCalled();
    expect(ui.host.querySelectorAll("[role=alert]")).toHaveLength(0);
  } finally { await ui.close(); }
});
it("the message stands under the pressed button", async () => {
  vi.mocked(api.startSimulation).mockRejectedValue(new Error("Icarus needs vvp too."));
  const ui = await setup(simulated);
  const under = (text: string) => [...ui.host.querySelectorAll("button")].find(button => button.textContent === text)!.closest(".eng-actions")!.nextElementSibling;
  try {
    await ui.click("Simulate with Icarus");
    expect(under("Simulate with Icarus")?.getAttribute("role")).toBe("alert");
    expect(under("Simulate with Icarus")?.textContent).toBe("Icarus needs vvp too.");
    await ui.click("Save toolchain");
    expect(under("Save toolchain")?.getAttribute("role")).toBe("status");
    expect(under("Save toolchain")?.textContent).toContain("saved");
    expect(ui.host.querySelectorAll("[role=alert]")).toHaveLength(0);
  } finally { await ui.close(); }
});
it("Icarus ticks vvp, by hand and in a combination", async () => {
  vi.mocked(api.suiteState).mockResolvedValue(tools({}, { presets: { rtl: ["iverilog"] } }));
  const ui = await setup(), box = (name: string) => ui.field(name) as HTMLInputElement;
  try {
    await act(async () => box("Icarus Verilog").click());
    expect([box("Icarus Verilog").checked, box("Icarus vvp").checked]).toEqual([true, true]);
    await ui.click("RTL combination");
    expect([box("Verilator").checked, box("Icarus Verilog").checked, box("Icarus vvp").checked]).toEqual([false, true, true]);
  } finally { await ui.close(); }
});
it("Use 5.020 takes the wish for another version away and saves", async () => {
  vi.mocked(api.suiteState).mockResolvedValue(tools({ verilator: { enabled: true, version: "5.038" } }));
  const other = { id: "verilator", state: "other_version", version: "Verilator 5.020 2024-01-01 rev x", requested: "5.038", matches: false, detail: "5.020 is installed. This project asks for 5.038." };
  vi.mocked(api.checkSuite).mockResolvedValueOnce({ checks: [other], requirementsMatched: false, qualified: false })
    .mockResolvedValueOnce({ checks: [{ ...other, state: "ready", matches: true, detail: "Installed: 5.020." }], requirementsMatched: true, qualified: false });
  const ui = await setup();
  try {
    await ui.click("Check saved toolchain");
    expect(ui.host.textContent).toContain("5.020 is installed. This project asks for 5.038.");
    expect(ui.host.textContent).not.toContain("not detected");
    await ui.click("Use 5.020");
    expect(api.saveSuite).toHaveBeenCalledWith("/lab/lab.sbproj", expect.objectContaining({ manifest: expect.objectContaining({ tools: { verilator: { enabled: true, version: "auto" } } }) }));
    expect(ui.host.textContent).toContain("Installed: 5.020.");
    expect([...ui.host.querySelectorAll("button")].some(button => button.textContent === "Use 5.020")).toBe(false);
  } finally { await ui.close(); }
});
it("without a ticked tool nothing is called missing", async () => {
  vi.mocked(api.checkSuite).mockResolvedValue({ checks: [], requirementsMatched: null, qualified: false });
  const ui = await setup();
  try {
    await ui.click("Check saved toolchain");
    expect(ui.host.textContent).toContain("No tool is ticked, so there is nothing to compare. Every run uses the tools that are there.");
    expect(ui.host.textContent).not.toMatch(/missing|mismatch/i);
  } finally { await ui.close(); }
});
it("a simulator that is switched off cannot be started, and says why", async () => {
  vi.mocked(api.suiteState).mockResolvedValue(tools({ verilator: { enabled: true, version: "auto" }, iverilog: { enabled: false, version: "auto" } }));
  const ui = await setup(simulated), button = (text: string) => [...ui.host.querySelectorAll("button")].find(item => item.textContent === text)!;
  try {
    expect([button("Simulate with Verilator").disabled, button("Simulate with Icarus").disabled]).toEqual([false, true]);
    // The card stands in the closed fold, so its name is said.
    expect(ui.host.textContent).toContain("Icarus Verilog is switched off in this project's tools. Tick it above, under Other tools, and save.");
  } finally { await ui.close(); }
});
it("saving with every tick taken away switches no tool off", async () => {
  vi.mocked(api.suiteState).mockResolvedValue(tools({ verilator: { enabled: true, version: "auto" }, iverilog: { enabled: false, version: "auto" }, vvp: { enabled: false, version: "auto" } }, { bindings: { verilator: "/opt/verilator" } }));
  const ui = await setup(simulated), button = (text: string) => [...ui.host.querySelectorAll("button")].find(item => item.textContent === text)!;
  try {
    await act(async () => (ui.field("Verilator") as HTMLInputElement).click());
    expect(ui.host.textContent).toContain("Nothing chosen: every run uses the tools that are there.");
    expect(ui.host.textContent).toContain("Not saved yet");
    await ui.click("Save toolchain");
    // A path goes too: its field is not on the page without the tick, and a run would still use it.
    expect(api.saveSuite).toHaveBeenCalledWith("/lab/lab.sbproj", expect.objectContaining({ bindings: {}, manifest: expect.objectContaining({ name: "Test suite", tools: {} }) }));
    expect(ui.host.textContent).toContain("Nothing chosen: every run uses the tools that are there.");
    expect(ui.host.textContent).not.toContain("switched off");
    expect([button("Simulate with Verilator").disabled, button("Simulate with Icarus").disabled]).toEqual([false, false]);
  } finally { await ui.close(); }
});
it("a project whose tools are all switched off says so, and saving once ends it", async () => {
  vi.mocked(api.suiteState).mockResolvedValue(tools({ verilator: { enabled: false, version: "auto" }, iverilog: { enabled: false, version: "auto" } }));
  vi.mocked(api.checkSuite).mockResolvedValue({ checks: [], requirementsMatched: null, qualified: false });
  const ui = await setup(simulated);
  try {
    expect(ui.host.textContent).toContain("Switched off: Verilator, Icarus Verilog. A run that needs one of them does not start. Press Save toolchain to switch them on again.");
    await ui.click("Check saved toolchain");
    expect(ui.host.textContent).toContain("No tool is ticked, so there is nothing to compare.");
    expect(ui.host.textContent).not.toContain("uses the tools that are there");
    await ui.click("Save toolchain");
    expect(ui.host.textContent).toContain("Nothing chosen: every run uses the tools that are there.");
    expect(ui.host.textContent).not.toMatch(/switched off/i);
  } finally { await ui.close(); }
});
it("goes to the tool choice when it is asked for, from any other page", async () => {
  const shown = vi.fn(), panel = (choose: boolean) => <DesignSuitePanel project={project} beforeAction={async () => {}} onWorkflow={vi.fn()} choose={choose} onChooseShown={shown} />;
  const { host, rerender } = await mount(panel(false));
  const pressed = () => host.querySelector('nav button[aria-pressed="true"]')!.textContent;
  await click([...host.querySelectorAll("button")].find(item => item.textContent === "Tool versions")!);
  expect([pressed(), shown.mock.calls.length]).toEqual(["Tool versions", 0]);
  await rerender(panel(true));
  expect([pressed(), shown.mock.calls.length]).toEqual(["Tools & workflow", 1]);
});
it("says beside the button that GTKWave is not installed, with the way to install it and the program's own viewer", async () => {
  const onNative = vi.fn(async () => "not-installed" as const), onOpenFile = vi.fn();
  const { host } = await mount(<DesignSuitePanel project={project} beforeAction={async () => {}} onWorkflow={vi.fn()} onNative={onNative} onOpenFile={onOpenFile} />);
  const button = (name: string) => [...host.querySelectorAll("button")].find(item => item.textContent === name);
  await click(button("GTKWave")!);
  const path = [...host.querySelectorAll("label")].find(label => label.textContent === "VCD or FST path")!.querySelector("input")!;
  await typeText(path, "waves/run.vcd");
  await click(button("Open native GTKWave")!);
  expect(onNative).toHaveBeenCalledWith("waves/run.vcd");
  const answer = button("Open native GTKWave")!.nextElementSibling!;
  expect(answer.getAttribute("role")).toBe("status");
  expect(answer.textContent).toContain("GTKWave is not installed.");
  await click(button("Open it in NanoMuck")!);
  expect(onOpenFile).toHaveBeenCalledWith("waves/run.vcd");
  await click(button("Install GTKWave…")!);
  const choice = [...host.querySelectorAll("label")].find(label => label.textContent?.startsWith("Tool package"))!.querySelector("select")!;
  expect(choice.value).toBe("gtkwave");
  expect(document.activeElement).toBe(choice);
  expect(choice.closest<HTMLElement>(".suite-page")!.hidden).toBe(false);
  // The viewer of the program cannot read an .fst file, and another path is another question.
  await typeText(path, "waves/run.fst");
  expect(host.textContent).not.toContain("GTKWave is not installed.");
  await click(button("Open native GTKWave")!);
  expect(host.textContent).toContain("GTKWave is not installed.");
  expect(button("Open it in NanoMuck")).toBeUndefined();
});
