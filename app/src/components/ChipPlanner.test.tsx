// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { autoPlan, padLayout, pinNameProblem, portBits, requiredDie, sideUsage, spreadPads, tooSmall } from "../chip/plan";
import type { ChipPlanResult, ProjectInfo } from "../types";
import { click, typeText } from "../ui/testing";
import { ChipPlanner } from "./ChipPlanner";

vi.mock("../api/client", () => ({ api: { chipCorePorts: vi.fn(), chipPlan: vi.fn(), saveSettings: vi.fn(), fileOperation: vi.fn(), writeFile: vi.fn(), designHierarchy: vi.fn() } }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ports = { clk: { direction: "input" as const, width: 1 }, rst_n: { direction: "input" as const, width: 1 }, count: { direction: "output" as const, width: 4 } };
const reference = {
  driveModes: { push_pull: { dm: "110", description: "strong 1 / strong 0" }, open_drain: { dm: "100", description: "high-Z 1 / strong 0" }, open_source: { dm: "101", description: "" }, pull_up_strong_low: { dm: "010", description: "" }, strong_high_pull_down: { dm: "011", description: "" } },
  supplies: { vccd: { master: "m", description: "core 1.8 V supply (clamped)" }, vssd: { master: "m", description: "" }, vddio: { master: "m", description: "" }, vssio: { master: "m", description: "" }, vdda: { master: "m", description: "" }, vssa: { master: "m", description: "" } },
};
const project: ProjectInfo = { root: "demo", descriptorPath: "demo/c.sbproj", descriptor: {
  schemaVersion: 1, name: "C", design: { top: "counter", sources: ["src/counter.sv"], testbenches: [] },
  asic: { flow: "librelane", pdk: "sky130A", scl: "sky130_fd_sc_hd", clock: { port: "clk", periodNs: 10 } },
} };

// The CPU of a customer: 34 signals and 6 supply pads. The plan said 1350 µm and "valid", and the build stopped where the pads clk and sys_rst met.
const cpu = { clk: { direction: "input" as const, width: 1 }, sys_rst: { direction: "input" as const, width: 1 }, din: { direction: "input" as const, width: 16 }, dout: { direction: "output" as const, width: 16 } };

describe("chip plan helpers", () => {
  it("auto-assigns every core bit, standard supplies and a fitting die", () => {
    expect(portBits(ports).map((bit) => bit.bit)).toEqual(["clk", "rst_n", "count[0]", "count[1]", "count[2]", "count[3]"]);
    const plan = autoPlan(ports);
    expect(plan.clockPin).toBe("clk");
    expect(plan.pins.filter((pin) => pin.kind === "output").every((pin) => pin.driveMode === "push_pull")).toBe(true);
    expect(plan.pins.map((pin) => pin.name)).toContain("count0");
    expect(plan.supplies.map((supply) => supply.kind).sort()).toEqual(["vccd", "vdda", "vddio", "vssa", "vssd", "vssio"]);
    expect(plan.dieArea[2]).toBe(requiredDie(plan));
    // The clock of the project counts, whatever its name is; without it a usual name does.
    const arty = { CLK100MHZ: { direction: "input" as const, width: 1 }, ...ports };
    expect(autoPlan(arty, "chip_top", "CLK100MHZ").clockPin).toBe("CLK100MHZ");
    expect(autoPlan(arty, "chip_top", "count").clockPin).toBe("clk");
    const usage = sideUsage(plan);
    expect(usage.south).toBe(80 + 150);
    expect(padLayout(plan)).toHaveLength(12);
    const south = padLayout(plan).filter((box) => box.side === "south");
    expect(south.every((box) => box.x >= 200 && box.x + box.w <= plan.dieArea[2] - 200)).toBe(true);
  });

  it("plans a chip whose pads do not meet at a corner", () => {
    const plan = autoPlan(cpu);
    expect(plan.pins.length + plan.supplies.length).toBe(40);
    expect(tooSmall({ ...plan, dieArea: [0, 0, 1350, 1350] })).toBe(true);
    expect(plan.dieArea).toEqual([0, 0, 1360, 1360]);
    expect(tooSmall(plan)).toBe(false);
    expect(tooSmall({ ...plan, dieArea: [0, 0, 1359, 1359] })).toBe(true);
    // Where the chip tool put them in that build: 5 µm beside the corner cell of 204 µm, behind the 6 µm of the seal ring.
    const built = padLayout({ ...plan, dieArea: [0, 0, 1350, 1350] });
    expect(built.find((box) => box.name === "sys_rst")).toMatchObject({ x: 6, y: 215, w: 210.965 });
    expect(built.find((box) => box.name === "vssa")).toMatchObject({ w: 197.965 });
  });

  // The gap between the pads grows by whole micrometres, and each time the room at the corners falls back. The same list stands in tests/daemon/test_chip_planner.py: service and window say the same.
  it("refuses the sizes that the service refuses, also above one that fits", () => {
    const plan = autoPlan(cpu), run = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => from + index);
    const refused = run(1351, 1511).filter((size) => tooSmall({ ...plan, dieArea: [0, 0, size, size] }));
    expect(refused).toEqual([...run(1351, 1359), ...run(1362, 1369), ...run(1374, 1379), ...run(1386, 1389), 1398, 1399]);
    for (const [width, height, small] of [[1360, 1350, true], [1360, 1360, false], [1350, 1360, false], [900, 2400, true], [1290, 2400, false], [2400, 1200, true], [2400, 1290, false], [1350.5, 1350, true]] as const) expect(tooSmall({ ...plan, dieArea: [0, 0, width, height] })).toBe(small);
  });

  it("spreads the pads for a smaller chip and moves as few as possible", () => {
    const plan = autoPlan(cpu), spread = spreadPads(plan);
    const moved = spread.pins.filter((pin, index) => pin.side !== plan.pins[index].side);
    expect(moved.map((pin) => pin.side)).toEqual(["north", "north"]);
    expect(spread.pins.map((pin) => pin.name)).toEqual(plan.pins.map((pin) => pin.name));
    expect(spread.supplies).toEqual(plan.supplies);
    const usage = Object.values(sideUsage(spread));
    expect(Math.max(...usage) - Math.min(...usage)).toBeLessThanOrEqual(80);
    expect(requiredDie(spread)).toBe(1320);
    expect(spreadPads(spread)).toEqual(spread);
  });

  it("takes the names that the project file takes", () => {
    for (const name of ["clk", "_n", "D7", "CLK_100"]) expect(pinNameProblem(name)).toBeNull();
    for (const name of ["", "CLK 100", "7seg", "clk-n", "d[0]", "\u00fcber"]) expect(pinNameProblem(name)).toBe("A pin name begins with a letter and holds only letters, digits and _.");
  });
});

let root: Root | null = null;
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = null; vi.clearAllMocks(); document.body.innerHTML = ""; });

describe("Chip planner", () => {
  it("offers no pad ring when the round supplies it, or when the process has other pads", async () => {
    const mountPoint = document.createElement("div"); document.body.append(mountPoint);
    root = createRoot(mountPoint);
    const onOpenTarget = vi.fn(), nothing = vi.fn();
    const draw = (descriptor: Partial<ProjectInfo["descriptor"]>) => act(async () => root!.render(<ChipPlanner key={JSON.stringify(descriptor)} project={{ ...project, descriptor: { ...project.descriptor, ...descriptor } }}
      beforeSave={nothing} saveProject={api.saveSettings} onSaved={nothing} onBuild={nothing} onOpenTarget={onOpenTarget} onClose={nothing} />));
    const text = () => document.body.textContent!, open = (name: string) => [...document.querySelectorAll("button")].find(button => button.textContent === name)!;
    await draw({ target: { profile: "tiny-tapeout-ihp27a", tiles: "1x2" } });
    expect(text()).toContain("This tile needs no pads. Tiny Tapeout supplies the ring, the power and the pads.");
    expect(text()).not.toMatch(/sky130_ef_io|Create a plan/);
    await click(open("Open pin table"));
    await draw({ target: { profile: "wafer-space-gf180-run3", slot: "0p5x0p5" } });
    expect(text()).toContain("The slot 0p5x0p5 brings its ring");
    await click(open("Open wafer.space"));
    expect(onOpenTarget).toHaveBeenCalledTimes(2);
    await draw({ asic: { ...project.descriptor.asic!, pdk: "gf180mcuD" } });
    expect(text()).toContain("This project uses gf180mcuD, so there is no ring to plan here.");
    expect(api.chipCorePorts).not.toHaveBeenCalled();
  });

  it("creates a plan from core ports, shows validation and saves it", async () => {
    vi.mocked(api.chipCorePorts).mockResolvedValue({ top: "counter", ports, ...reference });
    const valid: ChipPlanResult = { valid: true, error: null, ...reference, plan: { top: "chip_top", die: [0, 0, 1000, 1000], coreArea: [241, 241, 759, 759], ringDepth: 210.965, sideUsage: { south: { available: 600, used: 230 }, east: { available: 600, used: 310 }, north: { available: 600, used: 160 }, west: { available: 600, used: 230 } }, warnings: ["Core output count[3] is not brought to a pad"], clockPort: "clk_pad", ties: {}, pads: [] } };
    vi.mocked(api.chipPlan).mockResolvedValue(valid);
    vi.mocked(api.saveSettings).mockResolvedValue({ ...project });
    const mountPoint = document.createElement("div"); document.body.append(mountPoint);
    const host = document.body; /* dialogs render in a portal on the body, so queries start there */
    root = createRoot(mountPoint);
    const onSaved = vi.fn().mockResolvedValue(undefined); const beforeSave = vi.fn().mockResolvedValue(undefined); const onBuild = vi.fn();
    await act(async () => { root!.render(<ChipPlanner project={project} beforeSave={beforeSave} saveProject={api.saveSettings} onSaved={onSaved} onBuild={onBuild} onClose={() => {}} />); });
    const create = [...host.querySelectorAll("button")].find((button) => button.textContent?.startsWith("Create a plan"))!;
    await act(async () => { create.click(); });
    expect(host.querySelector('[aria-label="Pad ring preview"]')).not.toBeNull();
    expect(host.querySelector<HTMLSelectElement>('[aria-label="Pin count0 drive mode"]')!.value).toBe("push_pull");
    expect(host.textContent).toContain("push pull · DM=110");
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 600)); });
    expect(api.chipPlan).toHaveBeenCalledWith("demo/c.sbproj", expect.objectContaining({ clockPin: "clk" }));
    expect(host.textContent).toContain("Plan is valid");
    expect(host.textContent).toContain("clock on clk_pad");
    expect(host.textContent).toContain("count[3] is not brought to a pad");
    const build = [...host.querySelectorAll("button")].find((button) => button.textContent?.startsWith("Build chip"))!;
    expect(build.disabled).toBe(true); // unsaved edits must be saved first
    await act(async () => { [...host.querySelectorAll("button")].find((button) => button.textContent === "Save chip plan")!.click(); });
    expect(beforeSave).toHaveBeenCalledOnce();
    expect(api.saveSettings).toHaveBeenCalledWith(project, expect.objectContaining({ chip: expect.objectContaining({ pins: expect.any(Array) }) }));
    expect(onSaved).toHaveBeenCalled();
  });

  it("says when the timing file of the inner design is not used for the chip", async () => {
    const note = "constraints/top.sdc names clk, rst_n. The pins of the chip have other names: clk_pad, rst_n_pad. So the build does not use this file. It uses the clock and the I/O timing of Chip & pads.";
    const timed = { ...project, descriptor: { ...project.descriptor, asic: { ...project.descriptor.asic!, sdc: "constraints/top.sdc" } } } as ProjectInfo;
    vi.mocked(api.chipCorePorts).mockResolvedValue({ top: "counter", ports, ...reference });
    vi.mocked(api.chipPlan).mockResolvedValue({ valid: true, error: null, ...reference, plan: { top: "chip_top", die: [0, 0, 1000, 1000], coreArea: [241, 241, 759, 759], ringDepth: 210.965, sideUsage: {} as never, warnings: [note], clockPort: "clk_pad", ties: {}, pads: [] } });
    vi.mocked(api.saveSettings).mockResolvedValue(timed);
    const mountPoint = document.createElement("div"); document.body.append(mountPoint); root = createRoot(mountPoint);
    await act(async () => { root!.render(<ChipPlanner project={timed} beforeSave={vi.fn()} saveProject={api.saveSettings} onSaved={vi.fn()} onBuild={vi.fn()} onClose={() => {}} />); });
    const press = async (text: string) => act(async () => { [...document.querySelectorAll("button")].find((button) => button.textContent?.startsWith(text))!.click(); });
    await press("Create a plan");
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 600)); });
    expect(document.querySelector(".chip-validation")!.textContent).toContain(note);
    await press("Save chip plan");
    expect(document.querySelector("p[role=status]")!.textContent).toBe("Chip plan saved. Build ASIC now runs the LibreLane Chip flow with this pad ring. constraints/top.sdc names the ports of the inner design, so the chip is built with the clock and the I/O timing of this window.");
  });

  it("finds the clock of the project by its name, and promises no clock when there is none", async () => {
    const asic = { ...project.descriptor.asic!, clock: { port: "CLK100MHZ", periodNs: 10 }, sdc: "constraints/top.sdc" };
    const arty = { ...project, descriptor: { ...project.descriptor, asic } } as ProjectInfo;
    const note = "constraints/top.sdc names CLK100MHZ. The pins of the chip have other names: CLK100MHZ_pad. So the build does not use this file. It uses the I/O timing of Chip & pads.";
    vi.mocked(api.chipCorePorts).mockResolvedValue({ top: "counter", ports: { CLK100MHZ: ports.clk, rst_n: ports.rst_n }, ...reference });
    vi.mocked(api.chipPlan).mockResolvedValue({ valid: true, error: null, ...reference, plan: { top: "chip_top", die: [0, 0, 1000, 1000], coreArea: [241, 241, 759, 759], ringDepth: 210.965, sideUsage: {} as never, warnings: [note], clockPort: null, ties: {}, pads: [] } });
    const mountPoint = document.createElement("div"); document.body.append(mountPoint); root = createRoot(mountPoint);
    await act(async () => { root!.render(<ChipPlanner project={arty} beforeSave={vi.fn()} saveProject={vi.fn().mockResolvedValue(arty)} onSaved={vi.fn()} onBuild={vi.fn()} onClose={() => {}} />); });
    const press = async (text: string) => act(async () => { [...document.querySelectorAll("button")].find((button) => button.textContent?.startsWith(text))!.click(); });
    const clock = () => document.querySelector<HTMLSelectElement>('[aria-label="Clock pin"]')!;
    await press("Create a plan");
    expect(clock().value).toBe("CLK100MHZ");
    await act(async () => { clock().value = ""; clock().dispatchEvent(new Event("change", { bubbles: true })); });
    expect(clock().selectedOptions[0]!.textContent).toBe("CLK100MHZ (the clock of the design)"); // what the build takes then
    await press("Re-create");
    expect(clock().value).toBe("CLK100MHZ");
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 600)); });
    await press("Save chip plan");
    expect(document.querySelector("p[role=status]")!.textContent).toMatch(/so the build does not use it\. Choose the clock pin: without it no register is timed\.$/);
  });

  it.each([["no pad carries it", null, ["No input pad carries clk, the clock of the design."], "warn", "The plan has no clock pin"],
    ["a timing file of the project names it", null, [], "ok", "Plan is valid"], ["a pad carries it", "clk_pad", [], "ok", "Plan is valid"]])("the clock: %s", async (_case, clockPort, warnings, tone, heading) => {
    vi.mocked(api.chipCorePorts).mockResolvedValue({ top: "counter", ports, ...reference });
    vi.mocked(api.chipPlan).mockResolvedValue({ valid: true, error: null, ...reference, plan: { top: "chip_top", die: [0, 0, 1000, 1000], coreArea: [241, 241, 759, 759], ringDepth: 210.965, sideUsage: {} as never, warnings, clockPort, ties: {}, pads: [] } });
    const mountPoint = document.createElement("div"); document.body.append(mountPoint); root = createRoot(mountPoint);
    await act(async () => { root!.render(<ChipPlanner project={project} beforeSave={vi.fn()} saveProject={vi.fn()} onSaved={vi.fn()} onBuild={vi.fn()} onClose={() => {}} />); });
    await act(async () => { [...document.querySelectorAll("button")].find((button) => button.textContent?.startsWith("Create a plan"))!.click(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 600)); });
    const box = document.querySelector(".chip-validation")!;
    expect(box.classList.contains(tone)).toBe(true);
    expect(box.querySelector("strong")!.textContent).toBe(heading);
  });

  it("shows why a plan is not buildable", async () => {
    vi.mocked(api.chipCorePorts).mockResolvedValue({ top: "counter", ports, ...reference });
    vi.mocked(api.chipPlan).mockResolvedValue({ valid: false, error: "The sky130_ef_io ring carries core, I/O and analog rails; add supply pads for: vdda, vssa", ...reference });
    const mountPoint = document.createElement("div"); document.body.append(mountPoint);
    const host = document.body; /* dialogs render in a portal on the body, so queries start there */
    root = createRoot(mountPoint);
    const withChip = { ...project, descriptor: { ...project.descriptor, chip: { dieArea: [0, 0, 1000, 1000], pins: [{ name: "clk", kind: "input", side: "south", signal: "clk" }], supplies: [] } } } as ProjectInfo;
    await act(async () => { root!.render(<ChipPlanner project={withChip} beforeSave={vi.fn()} saveProject={api.saveSettings} onSaved={vi.fn()} onBuild={vi.fn()} onClose={() => {}} />); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 600)); });
    expect(host.textContent).toContain("Not buildable yet");
    expect(host.textContent).toContain("add supply pads for: vdda, vssa");
  });

  it("keeps the edited plan when a save was refused, unless the plan itself was changed in the file", async () => {
    vi.mocked(api.chipCorePorts).mockResolvedValue({ top: "counter", ports, ...reference });
    vi.mocked(api.chipPlan).mockResolvedValue({ valid: false, error: "x", ...reference });
    const chip = { dieArea: [0, 0, 1000, 1000], pins: [{ name: "clk", kind: "input", side: "south", signal: "clk" }], supplies: [] };
    const file = (description: string, width: number) => ({ ...project, descriptor: { ...project.descriptor, description, chip: { ...chip, dieArea: [0, 0, width, 1000] } } }) as unknown as ProjectInfo;
    const changed = [file("changed by Git", 1000), file("changed by Git", 1200)];
    const saveProject = vi.fn();
    function Window() { // as App does it: the file changed outside, it is read again and the save is refused
      const [held, hold] = useState(file("", 1000));
      saveProject.mockImplementation(async () => { hold(changed[saveProject.mock.calls.length - 1]!); throw new Error("The file was read again"); });
      return <ChipPlanner project={held} beforeSave={async () => undefined} saveProject={saveProject} onSaved={async () => undefined} onBuild={vi.fn()} onClose={vi.fn()} />;
    }
    const mountPoint = document.createElement("div"); document.body.append(mountPoint);
    root = createRoot(mountPoint);
    await act(async () => { root!.render(<Window />); });
    const width = () => document.querySelector<HTMLInputElement>('[aria-label="Die X max"]')!;
    const save = () => act(async () => { [...document.querySelectorAll("button")].find((button) => button.textContent === "Save chip plan")!.click(); });
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(width(), "1500"); width().dispatchEvent(new Event("input", { bubbles: true })); });
    await save();
    expect(document.body.textContent).toContain("The file was read again");
    expect(width().value).toBe("1500");
    await save();
    expect(saveProject.mock.calls[1]![1]).toMatchObject({ description: "changed by Git", chip: { dieArea: [0, 0, 1500, 1000] } });
    expect(width().value).toBe("1200"); // what is in the file now: the next save would write what stands here
  });

  it("keeps what is typed while the plan is being saved, also a half-typed number", async () => {
    vi.mocked(api.chipCorePorts).mockResolvedValue({ top: "counter", ports, ...reference });
    vi.mocked(api.chipPlan).mockResolvedValue({ valid: false, error: "x", ...reference });
    const chip = { dieArea: [0, 0, 1000, 1000], pins: [{ name: "clk", kind: "input", side: "south", signal: "clk" }], supplies: [] };
    let answer!: () => void;
    const saveProject = vi.fn();
    function Window() { // as App does it: the project is shown before the save is answered
      const [held, hold] = useState({ ...project, descriptor: { ...project.descriptor, chip } } as unknown as ProjectInfo);
      saveProject.mockImplementation(async (from: ProjectInfo, descriptor: ProjectInfo["descriptor"]) => { await new Promise<void>(resolve => { answer = resolve; }); const next = { ...from, descriptor }; hold(next); return next; });
      return <ChipPlanner project={held} beforeSave={async () => undefined} saveProject={saveProject} onSaved={async () => undefined} onBuild={vi.fn()} onClose={vi.fn()} />;
    }
    const mountPoint = document.createElement("div"); document.body.append(mountPoint);
    root = createRoot(mountPoint);
    await act(async () => { root!.render(<Window />); });
    const save = () => [...document.querySelectorAll("button")].find((item) => /^(Save chip plan|Saving…|Saved)$/.test(item.textContent!))!;
    const answered = async () => { await act(async () => answer()); await act(async () => { await Promise.resolve(); }); };
    await typeText(field("Die X max"), "1500"); await click(save());
    await typeText(field("Die X max"), "1600"); await typeText(field("Pin 0 name"), "clock");
    await answered();
    expect(saveProject.mock.calls[0]![1].chip.dieArea).toEqual([0, 0, 1500, 1000]);
    expect([field("Die X max").value, field("Pin 0 name").value, save().textContent]).toEqual(["1600", "clock", "Save chip plan"]);
    await click(save());
    await typeText(field("Die Y max"), "12x"); await answered(); // no number yet, and not thrown away
    expect(field("Die Y max").value).toBe("12x");
  });

  const field = (name: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${name}"]`)!;
  const button = (text: string) => [...document.querySelectorAll("button")].find((item) => item.textContent!.startsWith(text))!;
  /** The planner with a saved plan; what it saves is what the project holds afterwards. */
  async function open(ioTiming?: object) {
    vi.mocked(api.chipCorePorts).mockResolvedValue({ top: "counter", ports, ...reference });
    vi.mocked(api.chipPlan).mockResolvedValue({ valid: false, error: "x", ...reference });
    const chip = { dieArea: [0, 0, 1000, 1000], pins: [{ name: "clk", kind: "input", side: "south", signal: "clk" }], supplies: [], ioTiming };
    const saves: Array<{ dieArea: number[]; ioTiming?: object }> = [];
    function Window() {
      const [held, hold] = useState({ ...project, descriptor: { ...project.descriptor, chip } } as unknown as ProjectInfo);
      return <ChipPlanner project={held} beforeSave={async () => undefined} saveProject={async (_, descriptor) => { saves.push((descriptor as unknown as { chip: typeof saves[0] }).chip); return { ...held, descriptor }; }} onSaved={async (next) => hold(next)} onBuild={vi.fn()} onClose={vi.fn()} />;
    }
    const mountPoint = document.createElement("div"); document.body.append(mountPoint);
    root = createRoot(mountPoint);
    await act(async () => { root!.render(<Window />); });
    return saves;
  }

  it("keeps an emptied die field empty and does not save the plan until a number stands there", async () => {
    const saves = await open();
    await typeText(field("Die X max"), "");
    expect(field("Die X max").value).toBe("");
    expect(button("Save chip plan").disabled).toBe(true);
    expect(button("Save chip plan").title).toBe("Die X max: Enter a number.");
    expect(button("Build chip").disabled).toBe(true);
    await typeText(field("Die X max"), "0");
    expect(document.querySelector(".chip-side .ui-problem")!.textContent).toBe("Die X max: More than 0 µm.");
    await typeText(field("Die X max"), "1200,5");
    await typeText(field("Die X min"), "-5");
    expect(button("Save chip plan").title).toBe("Die X min: At least 0 µm.");
    await typeText(field("Die X min"), "0");
    await click(button("Save chip plan"));
    expect(saves).toEqual([expect.objectContaining({ dieArea: [0, 0, 1200.5, 1000] })]);
    expect(button("Saved").disabled).toBe(true);
  });

  it("says a wrong pin name in red at its field, and neither saves nor checks the plan with it", async () => {
    const rule = "A pin name begins with a letter and holds only letters, digits and _.";
    const saves = await open();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 600)); });
    expect(document.querySelector(".chip-validation")!.textContent).toBe("Not buildable yet: x");
    vi.mocked(api.chipPlan).mockClear();
    await typeText(field("Pin 0 name"), "CLK 100");
    const note = document.getElementById(field("Pin 0 name").getAttribute("aria-describedby")!)!;
    expect([note.textContent, field("Pin 0 name").getAttribute("aria-invalid")]).toEqual([rule, "true"]);
    expect(note.closest("tr")!.previousElementSibling).toBe(field("Pin 0 name").closest("tr"));
    expect([button("Save chip plan").disabled, button("Save chip plan").title]).toEqual([true, `CLK 100: ${rule}`]);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 600)); });
    expect(api.chipPlan).not.toHaveBeenCalled();
    expect(document.querySelector(".chip-validation")!.textContent).toBe("Not checked yet. Correct the pin name first.");
    await typeText(field("Pin 0 name"), "CLK_100");
    expect(field("Pin 0 name").getAttribute("aria-invalid")).toBeNull();
    expect(document.body.textContent).not.toContain(rule);
    await click(button("Add supply pad"));
    await typeText(field("Supply 0 name"), "");
    expect(field("Supply 0 name").getAttribute("aria-invalid")).toBe("true");
    expect(button("Save chip plan").title).toBe(rule);
    await typeText(field("Supply 0 name"), "vccd0");
    await click(button("Save chip plan"));
    expect(saves).toEqual([expect.objectContaining({ pins: [expect.objectContaining({ name: "CLK_100" })] })]);
  });

  it("keeps the pin table narrow: the drive stands under the core signal, and the last column removes the pin", async () => {
    await open();
    await click(button("Add pin"));
    const table = field("Pin 0 name").closest("table")!;
    expect([...table.querySelectorAll("th")].map((head) => head.querySelectorAll("button").length)).toEqual([1, 1, 2, 1, 0]); // each (i) stays
    expect(table.querySelectorAll("th")[2]!.textContent).toMatch(/^Core signal .*Drive \/ ESD/);
    const drive = document.querySelector('[aria-label="Pin pin1 drive mode"]')!;
    expect(drive.closest("td")).toBe(document.querySelector('[aria-label="Pin pin1 signal"]')!.closest("td"));
    expect(drive.closest("tr")!.lastElementChild!.querySelector("button")!.getAttribute("aria-label")).toBe("Remove pin pin1");
  });

  it("puts the numbers back with Discard edits and Fit die, also when the text was no number", async () => {
    await open();
    await typeText(field("Die X max"), "abc");
    expect(button("Save chip plan").disabled).toBe(true);
    await click(button("Discard edits"));
    expect(field("Die X max").value).toBe("1000");
    expect(button("Saved").title).toBe("");
    await typeText(field("Die X min"), "abc"); // the die that fits begins at 0 as well
    await click(button("Fit die to pads"));
    expect(field("Die X min").value).toBe("0");
    expect(document.querySelector(".chip-side .ui-problem")!.textContent).toBe("");
  });

  it("promises no more about a size than what is true: smaller ones can fit too, and larger ones can fail", async () => {
    await open();
    await click(button("Fit die to pads"));
    const sizes = () => document.querySelector(".chip-sizes")!;
    expect(field("Die X max").value).toBe("1000");
    expect(document.querySelector(".chip-size-verdict")!.textContent).toBe("1000 by 1000 µm is large enough for these pads.");
    expect(sizes().innerHTML).not.toContain("smallest"); // the chip of this project has one pad: 900 µm are enough
    expect(button("Fit die to pads").title).toBe("A square chip with room for every pad on the side where it is now: the first size that fits, in steps of 10 µm from 1000 µm on.");
    await typeText(field("Die X max"), "1500");
    expect(sizes().textContent).toContain("Or type your own size: a larger chip leaves more room for the design and costs more. Each size is checked at once, because a larger one can be too tight at the corners again.");
  });

  const BUSY_PLAN = { top: "chip_top", die: [0, 0, 1000, 1000], coreArea: [241, 241, 759, 759], ringDepth: 210.965, sideUsage: {} as never, warnings: [], clockPort: "clk_pad", ties: {}, pads: [] };
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 600)); });
  /** The planner with this plan, in a window that keeps what is saved. `gone`: what "Make the clocks equal" does to the project. `core`: the ports of its top module. */
  async function page(chip: object, asic: object = {}, gone?: (held: ProjectInfo) => ProjectInfo, core: Parameters<typeof autoPlan>[0] = ports) {
    vi.mocked(api.chipCorePorts).mockResolvedValue({ top: "counter", ports: core, ...reference });
    const now = { project: { ...project, descriptor: { ...project.descriptor, asic: { ...project.descriptor.asic, ...asic }, chip } } as unknown as ProjectInfo };
    function Window() {
      const [held, hold] = useState(now.project); now.project = held;
      return <ChipPlanner project={held} beforeSave={async () => undefined} saveProject={async (_, descriptor) => { now.project = { ...held, descriptor }; return now.project; }} onSaved={async (next) => hold(next)} onBuild={vi.fn()} onClose={vi.fn()} onEqual={async () => { if (gone) hold(now.project = gone(now.project)); }} />;
    }
    const mountPoint = document.createElement("div"); document.body.append(mountPoint);
    root = createRoot(mountPoint);
    await act(async () => { root!.render(<Window />); });
    await settle();
    return now;
  }

  it("says below the size fields whether the pads fit, and the red box names the size of its button", async () => {
    const plan = autoPlan(cpu), fault = "Only 1 µm stay free between the pads clk and vssa at the bottom left corner, and NanoMuck keeps 5 µm there.";
    vi.mocked(api.chipPlan).mockImplementation(async (_path, chip) => chip?.dieArea[2] === 1375 ? { valid: false, ...reference, fault, size: [1375, 1375], error: `${fault} 1380 by 1380 µm is large enough for these pads: type it in Chip & pads, or press Fit die to pads there.` } : { valid: true, error: null, ...reference, plan: BUSY_PLAN });
    await page({ ...plan, dieArea: [0, 0, 1375, 1375] }, {}, undefined, cpu);
    const verdict = () => document.querySelector<HTMLElement>(".chip-size-verdict")!, box = () => document.querySelector(".chip-validation")!;
    expect([verdict().textContent, verdict().dataset.fits]).toEqual(["1375 by 1375 µm is too small for these pads.", "false"]);
    expect(field("Die X max").closest("fieldset")).toBe(verdict().closest("fieldset"));
    expect(box().textContent).toContain(`${fault} Press Fit die to pads (1360 µm) or type another size.`);
    expect(box().textContent).not.toMatch(/1380|in Chip & pads|pads there/);
    const fit = [...box().querySelectorAll("button")].find((item) => item.textContent!.startsWith("Fit die"))!;
    await click(fit);
    // The box with the pressed button is gone: the cursor goes to the size, and the verdict beside it is right at once.
    expect(document.activeElement).toBe(field("Die X max"));
    expect([verdict().textContent, verdict().dataset.fits]).toEqual(["1360 by 1360 µm is large enough for these pads.", "true"]);
    expect(box().textContent).not.toContain("Not buildable yet"); // that was about the old size
    await settle();
    expect(box().textContent).toContain("Plan is valid");
    await typeText(field("Die X max"), "abc");
    expect(document.querySelector(".chip-size-verdict")).toBeNull(); // the field says what is wrong with it
  });

  it("says who makes the seal ring and the metal fill, and what is switched off", async () => {
    vi.mocked(api.chipPlan).mockResolvedValue({ valid: true, error: null, ...reference, plan: BUSY_PLAN });
    await page(autoPlan(ports));
    const said = () => document.querySelector(".chip-side > .muted")!.textContent!;
    expect(said()).toContain("NanoMuck makes the seal ring and the metal fill with the generators of the PDK, and the checks run after them.");
    expect(said()).not.toContain("skipped");
    await act(async () => root!.unmount()); document.body.innerHTML = "";
    await page({ ...autoPlan(ports), metalFill: false });
    expect(said()).toContain("NanoMuck makes the seal ring with the generator of the PDK, and the checks run after it. The metal fill is switched off in the project settings.");
    await act(async () => root!.unmount()); document.body.innerHTML = "";
    await page({ ...autoPlan(ports), sealRing: false, metalFill: false });
    expect(said()).toContain("The seal ring and the metal fill are switched off in the project settings.");
  });

  it("looks at the plan again when the timing file for the pads is written, and says which clock the chip has", async () => {
    const made = { from: "constraints/cpu.sdc", path: "constraints/chip_top.sdc", text: "create_clock\n", left: [], outside: false, periodNs: 10 };
    let now = { project }, fileNs = 10;
    const note = `${made.from} names clk. The pins of the chip have other names: clk_pad. So the build does not use this file.`;
    vi.mocked(api.chipPlan).mockImplementation(async () => { const { asic } = now.project.descriptor; return { valid: true, error: null, ...reference, ...(asic!.sdc === made.path
      ? { plan: BUSY_PLAN, timingFile: null, clock: { periodNs: fileNs, source: "sdc" as const, file: made.path, line: 1 } }
      : { plan: { ...BUSY_PLAN, warnings: [note] }, timingFile: made, clock: { periodNs: asic!.clock.periodNs, source: "settings" as const, file: null, line: null } }) }; });
    // "Make the clocks equal" changes the file here: the project stays the same object, and only another look finds the new clock.
    now = await page(autoPlan(ports), { sdc: made.from, clock: { port: "clk", periodNs: 20 } }, (held) => { fileNs = 20; return held; });
    await typeText(field("Die X max"), "1500"); await click(button("Save chip plan")); await settle();
    expect(document.querySelector(".chip-body > p[role=status]")!.textContent).toContain("Chip plan saved.");
    expect(document.querySelector(".chip-validation")!.textContent).toContain(note);
    await click(button(`Write ${made.path} and use it`));
    expect(now.project.descriptor.asic!.sdc).toBe(made.path);
    expect(document.querySelector(".chip-body > p[role=status]")).toBeNull(); // it said that the build does not use the old file
    await settle();
    expect(document.querySelector(".chip-validation")!.textContent).not.toContain(note);
    expect(button("Write ")).toBeUndefined();
    const said = document.querySelector<HTMLElement>(".chip-timing-done")!;
    expect(said.textContent).toContain("constraints/chip_top.sdc is the timing file now. The chip gets the clock of this file: 10 ns.");
    expect(said.contains(document.activeElement)).toBe(true);
    expect(said.textContent).toContain("The settings say 20 ns.");
    await click(button("Make the clocks equal")); await settle();
    expect(said.textContent).toBe("constraints/chip_top.sdc is the timing file now. The chip gets the clock of this file: 20 ns.");
  });

  it("Fit die leaves a refused load where it stands, and the plan is not saved with the old one", async () => {
    await open();
    await typeText(field("Output load"), "1,000");
    expect(button("Save chip plan").disabled).toBe(true);
    await click(button("Fit die to pads"));
    expect(field("Output load").value).toBe("1,000");
    expect(button("Save chip plan").disabled).toBe(true);
  });

  /** A plan that was made while `counter` stood at the top. Now it is `cpu`, whose ports are clk, sys_rst, din and dout. */
  async function another(definitions: object = {}) {
    vi.mocked(api.chipCorePorts).mockResolvedValue({ top: "cpu", ports: cpu, ...reference });
    vi.mocked(api.designHierarchy).mockResolvedValue({ definitions } as never);
    vi.mocked(api.chipPlan).mockImplementation(async (_path, plan) => plan!.pins.some((pin) => pin.signal === "count[0]") ? { valid: false, ...reference, fault: "The pads need more room.", size: [1000, 1000], error: "Pin count0: count[0] is no output of cpu" } : { valid: true, error: null, ...reference, plan: BUSY_PLAN });
    const chip = { ...autoPlan(ports), dieArea: [0, 0, 700, 700], sealRing: false }, saves: ProjectInfo["descriptor"][] = [];
    function Window() {
      const [held, hold] = useState({ ...project, descriptor: { ...project.descriptor, design: { ...project.descriptor.design!, top: "cpu" }, chip } } as unknown as ProjectInfo);
      return <ChipPlanner project={held} beforeSave={async () => undefined} saveProject={async (_, descriptor) => { saves.push(descriptor); return { ...held, descriptor }; }} onSaved={async (next) => hold(next)} onBuild={vi.fn()} onClose={vi.fn()} />;
    }
    const mountPoint = document.createElement("div"); document.body.append(mountPoint);
    root = createRoot(mountPoint);
    await act(async () => { root!.render(<Window />); });
    await settle();
    return { saves, box: () => document.querySelector(".chip-validation")!, plan: (at: number) => (saves[at] as unknown as { chip?: ReturnType<typeof autoPlan> }).chip };
  }

  it("says whose plan it is when another module stands at the top, and offers no size for it", async () => {
    const { box, saves, plan } = await another({ counter: { file: "src/counter.sv", line: 1, ports: ["clk", "rst_n", "count"].map((name) => ({ name, direction: "input", range: "" })) }, cpu: { file: "src/cpu.sv", line: 1, ports: [] } });
    expect(box().textContent).toContain("This plan fits counter (src/counter.sv), not cpu.");
    expect(box().textContent).toContain("cpu has no rst_n, count[0], count[1] and 2 more.");
    expect(document.body.textContent).not.toMatch(/Fit die to pads|too small|need more room/); // no size helps here
    expect(field("Pin 1 name").closest("tr")!.querySelector("select[aria-label='Pin rst_n signal']")!.textContent).toContain("rst_n (not in cpu)");
    const make = [...box().querySelectorAll("button")].find((item) => item.textContent === "Make a new plan for cpu")!;
    await click(make);
    expect(document.activeElement).toBe(field("Die X max")); // the pressed button is gone
    expect(saves).toEqual([]);
    await settle();
    expect(box().textContent).toContain("Plan is valid");
    await click(button("Save chip plan"));
    expect(plan(0)).toEqual(autoPlan(cpu, "chip_top", "clk"));
  });

  it("takes the plan over: what still fits stays, and the new signals get their pads", async () => {
    const { box, plan } = await another();
    expect(box().textContent).toContain("This plan does not fit cpu. It was made for another circuit, or the names or the widths of the ports were changed.");
    await click([...box().querySelectorAll("button")].find((item) => item.textContent === "Take this plan over")!);
    expect(document.body.textContent).toContain("Taken over: 1 pad for a signal and 6 supply pads stay, 5 pads went out, and 33 are new. The chip is 1290 by 1290 µm now, because the pads did not fit.");
    await settle();
    await click(button("Save chip plan"));
    const saved = plan(0)!;
    expect(saved.pins[0]).toMatchObject({ name: "clk", signal: "clk", side: "south" });
    expect(new Set(saved.pins.map((pin) => pin.signal))).toEqual(new Set(portBits(cpu).map((bit) => bit.bit)));
    expect(saved.pins.filter((pin) => pin.signal!.startsWith("dout")).every((pin) => pin.kind === "output" && pin.driveMode === "push_pull")).toBe(true);
    expect(new Set(saved.pins.map((pin) => pin.name)).size).toBe(34);
    expect([saved.supplies, (saved as unknown as { sealRing: boolean }).sealRing, saved.clockPin]).toEqual([autoPlan(ports).supplies, false, "clk"]);
    expect(tooSmall(saved)).toBe(false);
  });

  it("removes a saved plan after one question, and puts it back while the page is open", async () => {
    const chip = autoPlan(ports), now = await page(chip), question = () => document.querySelector<HTMLElement>('[role="group"][aria-label="Remove the chip plan"]');
    const saved = () => (now.project.descriptor as unknown as { chip?: object }).chip;
    await click(button("Remove chip plan"));
    expect(question()!.textContent).toContain("A build then makes your circuit without pads and without a pad ring. The names, the sides and the drive of 6 pins, 6 supply pads and the size of the chip go away.");
    expect(document.activeElement!.textContent).toBe("Keep the plan");
    await click(button("Keep the plan"));
    expect([question(), saved()]).toEqual([null, chip]);
    expect(document.activeElement!.textContent).toBe("Remove chip plan");
    await click(button("Remove chip plan"));
    await click(button("Remove the plan"));
    expect("chip" in now.project.descriptor).toBe(false);
    expect(document.body.textContent).toContain("The chip plan is removed.");
    expect(document.body.textContent).toContain("This project has no chip plan yet.");
    await click(button("Put it back"));
    expect(saved()).toEqual(chip);
    expect(document.body.textContent).toContain("The chip plan is back.");
    expect(button("Saved").disabled).toBe(true);
  });

  it("names the range of the load and of the delay, and saves a comma as a point", async () => {
    const saves = await open();
    expect(field("Output load").value).toBe("5");
    await typeText(field("Output load"), "0");
    expect(document.body.textContent).toContain("Output load: More than 0 and at most 100 pF.");
    await typeText(field("Output load"), "7,5");
    await typeText(field("I/O delay percent"), "95");
    expect(document.body.textContent).toContain("I/O delay percent: Between 0 and 90 %.");
    await typeText(field("I/O delay percent"), "0");
    await click(button("Save chip plan"));
    expect(saves[0]!.ioTiming).toEqual({ outputLoadPf: 7.5, ioDelayPercent: 0 });
  });

  it("waits with a button, and does not ask by itself, for a project nobody has said they trust", async () => {
    const refusal = Object.assign(new Error("Nothing was started: NanoMuck has no record of making this project"), { code: "project-not-trusted" });
    vi.mocked(api.chipCorePorts).mockImplementation(async (_, ask) => { if (!ask || !yes) throw refusal; return { top: "counter", ports, ...reference }; });
    let yes = false;
    vi.mocked(api.chipPlan).mockImplementation(async () => { if (!yes) throw refusal; return { valid: false, error: "add supply pads for: vdda", ...reference }; });
    const mountPoint = document.createElement("div"); document.body.append(mountPoint);
    const host = document.body;
    root = createRoot(mountPoint);
    const withChip = { ...project, descriptor: { ...project.descriptor, chip: { dieArea: [0, 0, 1000, 1000], pins: [{ name: "clk", kind: "input", side: "south", signal: "clk" }], supplies: [] } } } as ProjectInfo;
    await act(async () => { root!.render(<ChipPlanner project={withChip} beforeSave={vi.fn()} saveProject={api.saveSettings} onSaved={vi.fn()} onBuild={vi.fn()} onClose={() => {}} />); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 600)); });
    expect(host.textContent).toContain("Waits until you trust this project.");
    expect(host.textContent).toContain("Not checked yet.");
    expect(host.textContent).not.toContain("Nothing was started");
    expect(api.chipCorePorts).toHaveBeenCalledExactlyOnceWith("demo/c.sbproj");
    const trust = () => [...host.querySelectorAll("button")].find((button) => button.textContent === "Trust this project…");
    await act(async () => { trust()!.click(); }); // the question comes, and the person says no
    expect(api.chipCorePorts).toHaveBeenLastCalledWith("demo/c.sbproj", true);
    expect(host.textContent).toContain("Waits until you trust this project.");
    yes = true;
    await act(async () => { trust()!.click(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 600)); });
    expect(host.textContent).not.toContain("Waits until you trust this project.");
    expect(host.textContent).toContain("add supply pads for: vdda");
  });
});
