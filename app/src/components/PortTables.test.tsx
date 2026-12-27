// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import schema from "../../../schemas/project.schema.json";
import { api } from "../api/client";
import type { DesignPort, PortTiming, TimingUse } from "../ide/portTimes";
import { SETTING_NAME, SETTING_START, SETTING_USUAL } from "../ide/settingHelp";
import type { ProjectFile, ProjectInfo } from "../types";
import { ProjectSettingsPanel, settingProblem, type SettingSchema } from "./ProjectSettingsPanel";

vi.mock("../api/client", () => ({ api: { settingsSchema: vi.fn(), openProject: vi.fn(), saveSettings: vi.fn(), readFile: vi.fn(), writeFile: vi.fn(), projectModules: vi.fn(async () => null), portTiming: vi.fn(), usePortTiming: vi.fn() } }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type Verification = { constraints?: { ioDelays?: unknown }; cdc?: { inputDomains?: unknown } };
const port = (name: string, direction: DesignPort["direction"], range = "", width: number | null = 1): DesignPort => ({ name, direction, range, width });
const PORTS = [port("clk", "input"), port("sys_rst", "input"), port("din", "input", "[15:0]", 16), port("dout", "output", "[15:0]", 16)];
const FILE = "constraints/cpu.sdc";
const usual: TimingUse = { uses: "usual", file: FILE, asks: false, text: "The chip build does not use this table yet." };
const answer = (more: Partial<PortTiming> = {}): PortTiming => ({ top: "cpu", ports: PORTS, clocks: ["clk"], unread: null, sdc: "create_clock -name clk\n", held: null, notes: [], wrong: null, build: usual, ...more });
const owner = (digitalVerification: Verification, asic = {}): ProjectInfo => ({ root: "demo", descriptorPath: "demo/cpu.nanomuck", descriptor: {
  schemaVersion: 1, name: "Cpu", design: { top: "cpu", sources: ["src/cpu.v"], testbenches: [] }, simulation: { engine: "verilator", top: "cpu_tb", trace: true },
  asic: { flow: "librelane", pdk: "sky130A", scl: "sky130_fd_sc_hd", clock: { port: "clk", periodNs: 10 }, ...asic }, digitalVerification,
} } as unknown as ProjectInfo);

let root: Root | null = null;
beforeEach(() => { vi.useFakeTimers(); });
afterEach(async () => { await act(async () => root?.unmount()); root = null; vi.useRealTimers(); vi.clearAllMocks(); document.body.innerHTML = ""; });
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(400); });
async function open(project: ProjectInfo, seen: PortTiming | Error = answer(), files?: ProjectFile[]) {
  vi.mocked(api.settingsSchema).mockResolvedValue(schema as unknown as SettingSchema);
  vi.mocked(api.openProject).mockResolvedValue(project);
  if (seen instanceof Error) vi.mocked(api.portTiming).mockRejectedValue(seen); else vi.mocked(api.portTiming).mockResolvedValue(seen);
  const place = document.createElement("div"); document.body.append(place); root = createRoot(place);
  await act(async () => root!.render(<ProjectSettingsPanel project={project} files={files} beforeSave={async () => {}} onSaved={async () => {}} onClose={() => {}} />));
  await settle();
}
const field = <T extends HTMLElement = HTMLInputElement>(label: string) => document.querySelector<T>(`[aria-label="${label}"]`)!;
const button = (text: string) => [...document.querySelectorAll("button")].find(item => item.textContent === text || item.getAttribute("aria-label") === text)!;
const press = (text: string) => act(async () => button(text).click());
async function write(label: string, value: string) {
  const element = field<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(label);
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!.call(element, value);
    element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
  await settle();
}
const table = (name: string) => document.querySelector<HTMLTableElement>(`table[aria-label="${name}"]`);
const held = () => field<HTMLElement>("Fields to correct")?.textContent ?? "";
const page = () => document.body.textContent!;
/** What Validate & apply sends. */
async function saved(): Promise<Verification> {
  vi.mocked(api.saveSettings).mockImplementation(async (project, descriptor) => ({ ...project, descriptor }));
  await press("Validate & apply");
  return (vi.mocked(api.saveSettings).mock.calls.at(-1)![1] as unknown as { digitalVerification: Verification }).digitalVerification;
}

describe("Times outside the chip", () => {
  it("shows the times of a port whose name every object has already", async () => {
    const ports = [port("clk", "input"), port("constructor", "input"), port("toString", "input")];
    await open(owner({ constraints: { ioDelays: { constructor: { minNs: 1, maxNs: 3 } } } }), answer({ ports }));
    expect([field("Min in ns, constructor").value, field("Max in ns, constructor").value]).toEqual(["1", "3"]);
    expect([field("Min in ns, toString").value, held()]).toEqual(["", ""]);
  });
  it("says that saved times of such a port are no numbers", async () => {
    await open(owner({ constraints: { ioDelays: { constructor: { minNs: "1", maxNs: 3 } } } }), answer({ ports: [port("clk", "input"), port("constructor", "input")] }));
    expect(held()).toContain("constructor: Its two times are no numbers.");
  });
  it("has a row for each port of the design, without the clock, and fills all inputs with one press", async () => {
    await open(owner({ constraints: { ioDelays: {} } }));
    const rows = [...table("Times outside the chip")!.querySelectorAll("tbody tr")].map(row => [...row.querySelectorAll("th,td")].slice(0, 3).map(cell => cell.textContent));
    expect(rows).toEqual([["The same for all inputs", "", ""], ["sys_rst", "1", "Input"], ["din", "16", "Input"], ["dout", "16", "Output"]]);
    expect(page()).toContain("Usual start values: 0 and 20 % of the clock period, here 2 ns.");
    expect(page()).not.toContain("a new value arrives Min to Max after the edge");
    await press("About Min and Max");
    expect(page()).toContain("Inputs: a new value arrives Min to Max after the edge.");
    expect(field("Max in ns, all inputs").value).toBe("2");
    await write("Min in ns, all inputs", "0,2");
    await press("Fill in all inputs");
    await write("Min in ns, dout", "-0.2");
    expect(held()).toContain("dout: Fill in Max too.");
    expect(field("digitalVerification.constraints.ioDelays as text").hasAttribute("readonly")).toBe(true);
    await write("Max in ns, dout", "2");
    expect(held()).toBe("");
    expect((await saved()).constraints!.ioDelays).toEqual({ sys_rst: { minNs: 0.2, maxNs: 2 }, din: { minNs: 0.2, maxNs: 2 }, dout: { minNs: -0.2, maxNs: 2 } });
    expect(page()).toContain('The chip build does not use the new times yet. Press "Use these times in the chip build" beside the table.');
  });
  it("says at the field what is wrong and keeps the last right times", async () => {
    await open(owner({ constraints: { ioDelays: { din: { minNs: 0, maxNs: 2 } } } }));
    await write("Min in ns, din", "3");
    expect(table("Times outside the chip")!.textContent).toContain("Min is larger than Max. Exchange them or correct one.");
    expect(held()).toContain("din: Min is larger than Max");
    expect(button("Use these times in the chip build").disabled).toBe(true);
    await write("Min in ns, din", "two");
    expect(held()).toContain("Min in ns, din");
    await write("Min in ns, din", "0.5");
    expect(held()).toBe("");
    await write("Max in ns, din", "12");
    expect(page()).toContain("The clock period is 10 ns. A Max of 12 ns leaves no time inside the chip.");
    expect((await saved()).constraints!.ioDelays).toEqual({ din: { minNs: 0.5, maxNs: 12 } });
  });
  it("shows an entry for a port that is gone, and takes a name with bits as the port", async () => {
    await open(owner({ constraints: { ioDelays: { old_port: { minNs: 0, maxNs: 1 }, clk: { minNs: 0, maxNs: 1 }, "din[3]": { minNs: 0, maxNs: 1 } } } }));
    expect(page()).toContain("cpu has no port old_port.");
    expect(page()).toContain("clk is a clock and needs no times here.");
    expect(held()).toContain("din[3]: Write din in place of din[3]. An entry counts for the whole port, not for some of its bits.");
    await press("Remove the times of old_port"); await press("Remove the times of clk"); await press("Use din");
    expect(held()).toBe("");
    await write("digitalVerification.constraints.ioDelays as text", JSON.stringify({ "din[*]": { minNs: 0, maxNs: 3 }, "dout[15:0]": { minNs: 0, maxNs: 4 } }));
    expect(field("Max in ns, din").value).toBe("3");
    expect((await saved()).constraints!.ioDelays).toEqual({ din: { minNs: 0, maxNs: 3 }, dout: { minNs: 0, maxNs: 4 } });
  });
  it("does not lose or hide an entry that was written as text and is no pair of numbers", async () => {
    await open(owner({ constraints: { ioDelays: { din: { minNs: "0", maxNs: 2 } } } }));
    expect(held()).toContain("din: Its two times are no numbers. Fill them in, or remove the entry.");
    await press("Remove the times of din");
    expect(held()).toBe("");
  });
  it("lets the names be typed when the ports cannot be read", async () => {
    await open(owner({ constraints: { ioDelays: {} } }), answer({ ports: [], clocks: [], unread: "The module cpu was not found in the circuit files, so its ports are not known here.", sdc: null, build: null }));
    expect(page()).toContain("so its ports are not known here. You can type the names.");
    await write("Name of a port with times", "din[3]"); await press("Add the port");
    expect(page()).toContain("Write din in place of din[3].");
    await write("Name of a port with times", "din[*]"); await press("Add the port");
    expect([field("Min in ns, din").value, field("Max in ns, din").value]).toEqual(["0", "2"]);
    await write("Name of a port with times", "din"); await press("Add the port");
    expect(page()).toContain("din is in the table already.");
    expect((await saved()).constraints!.ioDelays).toEqual({ din: { minNs: 0, maxNs: 2 } });
  });
  it("stays usable when the service does not answer", async () => {
    await open(owner({ constraints: { ioDelays: {} } }), new Error("No answer."));
    expect(page()).toContain("The ports could not be read. No answer. You can type the names.");
  });
});

describe("the timing file from the table", () => {
  const times = { sys_rst: { minNs: 0, maxNs: 2 } };
  it("says which times the build uses, copies the text, and one press uses the table", async () => {
    const copied = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText: copied }, configurable: true });
    const project = owner({ constraints: { ioDelays: times } });
    await open(project, answer(), [{ path: "src/cpu.v", kind: "file" }]);
    const part = field<HTMLElement>("Timing file from this table");
    expect(part.textContent).toContain("The chip build does not use this table yet.");
    expect(document.querySelector(".port-sdc pre")!.textContent).toBe("create_clock -name clk\n");
    await press("Copy the text");
    expect(copied).toHaveBeenCalledWith("create_clock -name clk\n");
    const written = { ...project, descriptor: { ...project.descriptor, asic: { ...project.descriptor.asic!, sdc: FILE } } };
    vi.mocked(api.usePortTiming).mockResolvedValue({ path: FILE, project: written, trashed: null });
    vi.mocked(api.portTiming).mockResolvedValue(answer({ build: { uses: "table", file: FILE, asks: false, text: `The chip build uses these times. They are in ${FILE}.` } }));
    await press("Use these times in the chip build"); await settle();
    expect(api.usePortTiming).toHaveBeenCalledWith(project, project.descriptor, false);
    expect(api.saveSettings).not.toHaveBeenCalled();
    expect(document.querySelector(".settings-answer")!.textContent).toMatch(/^Settings saved\. The next chip build uses the times of the table: constraints\/cpu\.sdc\./);
    expect(field("asic.sdc").value).toBe(FILE);
    expect(page()).not.toContain("Not in the project yet"); // the Explorer has not read the folder again
    expect(button("Use these times in the chip build")).toBeUndefined();
  });
  it("asks before it replaces a file that a person wrote", async () => {
    const project = owner({ constraints: { ioDelays: times } }, { sdc: FILE });
    await open(project, answer({ build: { uses: "file", file: FILE, asks: true, text: `The chip build uses the file ${FILE}, not this table.` } }));
    await press("Use these times in the chip build");
    expect(api.usePortTiming).not.toHaveBeenCalled();
    expect(field<HTMLElement>("Replace the timing file?").textContent).toContain(`${FILE} has another text, perhaps your own. Replace it? The old file goes to the trash of the project.`);
    await press("Keep the file");
    expect(field("Replace the timing file?")).toBeNull();
    vi.mocked(api.usePortTiming).mockResolvedValue({ path: FILE, project, trashed: ".trash/cpu.sdc" });
    await press("Use these times in the chip build"); await press("Replace the file"); await settle();
    expect(api.usePortTiming).toHaveBeenCalledWith(project, project.descriptor, true);
    expect(page()).toContain("The old file is in the trash of the project: .trash/cpu.sdc.");
  });
  it("shows why it cannot be used, and nothing changes when the service refuses", async () => {
    const project = owner({ constraints: { ioDelays: {} } });
    await open(project, answer({ held: "Give din times first." }));
    expect(button("Use these times in the chip build").disabled).toBe(true);
    expect(field<HTMLElement>("Timing file from this table").textContent).toContain("Give din times first.");
    vi.mocked(api.portTiming).mockResolvedValue(answer());
    await write("Min in ns, din", "0"); await write("Max in ns, din", "2");
    vi.mocked(api.usePortTiming).mockRejectedValue(new Error("Project settings changed on disk. Reload before applying."));
    await press("Use these times in the chip build"); await settle();
    expect(document.querySelector('.settings-answer[role="alert"]')!.textContent).toContain("changed on disk");
    expect(document.querySelector('[aria-label="asic.sdc"]')).toBeNull();
    expect(field("Max in ns, din").value).toBe("2");
  });
  it("offers no file where the build has times of its own", async () => {
    await open(owner({ constraints: { ioDelays: times } }), answer({ build: { uses: "none", file: null, asks: false, text: "The build for ASAP7 does not use this table." } }));
    expect(page()).toContain("The build for ASAP7 does not use this table.");
    expect(button("Use these times in the chip build")).toBeUndefined();
  });
});

describe("Clock of each input", () => {
  it("offers the clocks of the design and no clock, and one press fills all", async () => {
    await open(owner({ cdc: { inputDomains: {} } }));
    expect([...table("Clock of each input")!.querySelectorAll("tbody th")].map(cell => cell.textContent)).toEqual(["sys_rst", "din"]);
    expect([...field<HTMLSelectElement>("Clock of din").options].map(option => option.textContent)).toEqual(["Not chosen", "clk", "No clock (asynchronous)"]);
    await press("About an input without a clock");
    expect(page()).toContain("for example a button: the check then looks for a synchronizer behind it.");
    await press("All inputs follow clk"); await write("Clock of sys_rst", "async");
    expect((await saved()).cdc!.inputDomains).toEqual({ sys_rst: "async", din: "clk" });
    await write("Clock of din", "");
    expect((await saved()).cdc!.inputDomains).toEqual({ sys_rst: "async" });
  });
  it("shows what does not fit the design any more", async () => {
    await open(owner({ cdc: { inputDomains: { din: "clk2", gone: "clk", dout: "clk", "sys_rst[*]": "clk" } } }));
    expect(field<HTMLSelectElement>("Clock of din").value).toBe("clk2");
    expect(page()).toContain("NanoMuck found no clock input clk2 in the design.");
    expect(page()).toContain("cpu has no port gone.");
    expect(page()).toContain("dout is no input. The check takes only inputs here.");
    expect(held()).toContain("sys_rst[*]: Write sys_rst in place of sys_rst[*].");
    await press("Use sys_rst"); await press("Remove the clock of gone"); await press("Remove the clock of dout"); await write("Clock of din", "clk");
    expect(held()).toBe("");
    expect((await saved()).cdc!.inputDomains).toEqual({ din: "clk", sys_rst: "clk" });
  });
});

describe("the chip part of the settings for a beginner", () => {
  const tick = (path: string) => act(async () => { const label = [...document.querySelectorAll<HTMLLabelElement>(".setting-enable")].find(item => item.querySelector(".setting-key")?.textContent === path)!; label.querySelector("input")!.click(); });
  it("explains a setting before it is ticked, and begins with the usual value", async () => {
    await open(owner({}, { tuning: {} }));
    expect(api.portTiming).not.toHaveBeenCalled(); // no table on the page
    expect(button("About Core utilization in percent")).toBeDefined();
    expect(page()).toContain("Usual value: 50, which a build also takes without this setting (40 for ASAP7).");
    expect(page()).toContain("Usual value: AREA 0, which a build also takes without this setting.");
    await tick("FP_CORE_UTIL"); await tick("PL_TARGET_DENSITY_PCT"); await tick("resources"); await tick("threads");
    expect(["asic.tuning.FP_CORE_UTIL", "asic.tuning.PL_TARGET_DENSITY_PCT", "asic.resources.threads"].map(path => field(path).value)).toEqual(["50", "60", "4"]);
    expect([...document.querySelectorAll("button")].filter(item => item.textContent === "About Core utilization in percent")).toHaveLength(1);
  });
  it("has usual and start values only for settings that exist, and only such as may be saved", () => {
    for (const path of [...Object.keys(SETTING_USUAL), ...Object.keys(SETTING_START)]) expect(SETTING_NAME[path], path).toBeDefined();
    const all = schema as unknown as SettingSchema;
    for (const [path, start] of Object.entries(SETTING_START)) {
      const place = path.split(".").reduce<SettingSchema>((at, key) => at.properties![key], all);
      expect(settingProblem(place, all, start), path).toBeNull();
    }
  });
  it("offers no size of its own for the chip, and says what happens without one", async () => {
    await open(owner({}));
    expect(page()).toContain("Not needed: the build then makes the chip about twice as large as its cells. Only a very small circuit, such as a counter, needs a size, for example 100 x 100 µm: the power lines do not fit otherwise.");
    await tick("dieArea");
    expect([field("Width of the chip in µm").value, field("Height of the chip in µm").value]).toEqual(["", ""]);
    expect(held()).toContain("Write the width and the height, or untick the size: the build then chooses it.");
    expect(document.querySelector(".die-size")?.textContent).toContain("Write the width and the height, or untick the size: the build then chooses it.");
    await write("Width of the chip in µm", "300"); expect(held()).toContain("Height of the chip in µm: Enter a number.");
    await write("Height of the chip in µm", "250"); expect(held()).toBe("");
    await saved();
    expect((vi.mocked(api.saveSettings).mock.calls.at(-1)![1] as unknown as { asic: { dieArea: number[] } }).asic.dieArea).toEqual([0, 0, 300, 250]);
  });
  it("takes the size of the chip as width and height", async () => {
    await open(owner({}, { dieArea: [10, 20, 210, 170] }));
    expect([field("Width of the chip in µm").value, field("Height of the chip in µm").value]).toEqual(["200", "150"]);
    expect(page()).toContain("The lower left corner stays at 10, 20 µm.");
    await write("Height of the chip in µm", "0"); expect(held()).toContain("Height of the chip in µm");
    await write("Height of the chip in µm", "80,5"); expect(held()).toBe("");
    await saved();
    expect((vi.mocked(api.saveSettings).mock.calls.at(-1)![1] as unknown as { asic: { dieArea: number[] } }).asic.dieArea).toEqual([10, 20, 210, 100.5]);
  });
});
