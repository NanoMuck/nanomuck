// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import schema from "../../../schemas/project.schema.json";
import { api } from "../api/client";
import { withProjectProcess } from "../ide/keptProcess";
import type { ProcessNode, ProjectInfo } from "../types";
import { click, mount, typeText } from "../ui/testing";
import { ClockNote } from "./ClockNote";
import { newPart, ProjectSettingsPanel, type SettingSchema } from "./ProjectSettingsPanel";
import { ProjectSetupWizard } from "./ProjectSetupWizard";

vi.mock("../api/client", () => ({ api: { settingsSchema: vi.fn(), openProject: vi.fn(), saveSettings: vi.fn(), readFile: vi.fn(), projectModules: vi.fn(async () => null), processNodes: vi.fn(), portTiming: vi.fn(async () => null) } }));
const rules = schema as unknown as SettingSchema;
/** A project with a person's own file and nothing else, as it is after "Create empty project" and "Add files". */
const own = (asic?: object): ProjectInfo => ({ root: "own", descriptorPath: "own/cpu.nanomuck", descriptor: { schemaVersion: 1, name: "cpu", design: { top: "cpu", sources: ["src/cpu.v"], testbenches: [] }, ...(asic ? { asic } : {}) } as ProjectInfo["descriptor"] });
const input = (label: string) => document.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
const button = (text: string) => [...document.querySelectorAll("button")].find(item => item.textContent === text)!;
const notes = () => [...document.querySelectorAll(".clock-note")].map(item => item.textContent);
const settings = async (project: ProjectInfo) => {
  vi.mocked(api.settingsSchema).mockResolvedValue(rules); vi.mocked(api.openProject).mockResolvedValue(project);
  await mount(<ProjectSettingsPanel project={project} beforeSave={async () => {}} onSaved={async () => {}} onClose={() => {}} />);
};
beforeEach(() => { vi.mocked(api.processNodes).mockRejectedValue(new Error("no answer")); });
afterEach(() => vi.clearAllMocks());

describe("the clock of a part for the chip that is added in the settings", () => {
  it("starts with 10 ns and never with 1 ns, and says the frequency", async () => {
    expect(newPart("asic", rules)).toEqual({ flow: "librelane", pdk: "", scl: "", clock: { port: "", periodNs: 10 } });
    expect(newPart("simulation", rules)).toMatchObject({ engine: "verilator" });
    await settings(own());
    await click(button("Configure Digital ASIC build"));
    expect(input("asic.clock.periodNs").value).toBe("10");
    expect(notes()).toEqual(["= 100 MHz"]);
  });
  it("follows the process, until a person types a period", async () => {
    await settings(own());
    await click(button("Configure Digital ASIC build"));
    await typeText(input("asic.pdk"), "gf180mcuD");
    expect(input("asic.clock.periodNs").value).toBe("25");
    await typeText(input("asic.clock.periodNs"), "30");
    await typeText(input("asic.pdk"), "sky130A");
    expect(input("asic.clock.periodNs").value).toBe("30");
  });
  it("takes the process that the drawing or the layout of the project already uses, with its usual library and period", async () => {
    const drawn = own(); drawn.descriptor.analog = { engine: "ngspice", pdk: "gf180mcuD", corner: "tt", schematic: "schematic/test.sch", analysis: { type: "transient", step: "5n", stop: "80u", signals: ["v(vin)"] } } as ProjectInfo["descriptor"]["analog"];
    await settings(drawn); await click(button("Configure Digital ASIC build"));
    expect([input("asic.pdk").value, input("asic.scl").value, input("asic.clock.periodNs").value]).toEqual(["gf180mcuD", "gf180mcu_fd_sc_mcu7t5v0", "25"]);
    const kits = { "ihp-sg13g2": ["sg13g2_stdcell"] }, empty = { pdk: "", scl: "" };
    expect(withProjectProcess(empty, { layout: { pdk: "ihp-sg13g2" } }, kits)).toMatchObject({ pdk: "ihp-sg13g2", scl: "sg13g2_stdcell" });
    expect(withProjectProcess(empty, { layout: { pdk: "own-kit" } }, kits)).toMatchObject({ pdk: "own-kit", scl: "" });
    expect(withProjectProcess(empty, {}, kits)).toBe(empty);
  });
  it("asks calmly for a field that nobody has touched, and in red for one that a person emptied", async () => {
    await settings(own()); await click(button("Configure Digital ASIC build"));
    const said = (label: string) => document.getElementById(`${label}-problem`)!;
    expect(["asic.pdk", "asic.scl", "asic.clock.port"].map(label => [said(label).textContent, said(label).className, input(label).getAttribute("aria-invalid")])).toEqual(Array(3).fill(["Fill this in.", "setting-waiting", null]));
    expect(button("Validate & apply").getAttribute("aria-disabled")).toBe("true"); // it still has to be filled in
    await typeText(input("asic.clock.port"), "clk"); await typeText(input("asic.clock.port"), "");
    expect([said("asic.clock.port").className, input("asic.clock.port").getAttribute("aria-invalid")]).toEqual(["runtime-error", "true"]);
    await typeText(input("asic.pdk"), "gf180mcuD");
    expect(input("asic.scl").closest("label")!.textContent).toContain("Usual with gf180mcuD: gf180mcu_fd_sc_mcu7t5v0.");
  });
  it("leaves the saved period of a project alone, and warns before 1 ns without refusing it", async () => {
    await settings(own({ flow: "librelane", pdk: "sky130A", scl: "sky130_fd_sc_hd", clock: { port: "clk", periodNs: 10 } }));
    await typeText(input("asic.pdk"), "gf180mcuD");
    expect(input("asic.clock.periodNs").value).toBe("10");
    await typeText(input("asic.pdk"), "sky130A");
    await typeText(input("asic.clock.periodNs"), "1");
    expect(notes()[0]).toContain("= 1 GHz 1 GHz is very fast for sky130A.");
    expect(button("Validate & apply").disabled).toBe(false);
  });
});

describe("the choices of the setup window", () => {
  const field = (label: string) => document.querySelector<HTMLInputElement & HTMLSelectElement>(`[aria-label="${label}"]`)!;
  const box = (text: string) => [...document.querySelectorAll("label")].find(label => label.textContent!.startsWith(text))?.querySelector("input");
  const kit = (id: string, defaultScl: string) => ({ id, defaultScl, installation: { installed: true } }) as unknown as ProcessNode;
  const setUp = async (create = vi.fn()) => {
    vi.mocked(api.processNodes).mockResolvedValue([kit("sky130A", "sky130_fd_sc_hd"), kit("gf180mcuD", "gf180mcu_fd_sc_mcu7t5v0")]);
    const { rerender } = await mount(<ProjectSetupWizard name=" cpu" busy={false} onCreate={create} onClose={() => {}} />);
    const process = field("Chip process");
    process.value = "gf180mcuD"; await act(async () => { process.dispatchEvent(new Event("change", { bubbles: true })); });
    return { create, unmount: () => rerender(<></>) };
  };
  const chip = async () => {
    await settings(own()); await click(button("Configure Digital ASIC build"));
    return [input("asic.pdk").value, input("asic.scl").value, input("asic.clock.periodNs").value];
  };
  beforeEach(() => localStorage.clear());
  it("stay in the form without a design file, and the chip part of the settings starts with them", async () => {
    const { create, unmount } = await setUp();
    await typeText(field("Digital clock period (ns)"), "40");
    for (const name of ["SystemVerilog testbench", "SystemVerilog design", "ASIC timing constraints (SDC)", "Design notes"]) await click(box(name)!);
    expect([field("Chip process").value, field("Digital clock period (ns)").value]).toEqual(["gf180mcuD", "40"]);
    expect(box("Configure GF180MCU")!.disabled).toBe(true);
    expect(document.body.textContent).toContain("A chip build needs a design file. Add yours later: Project settings, Digital ASIC build, then starts with this process and this clock.");
    await click(button("Create empty project"));
    expect(create.mock.calls[0]![0].settings).toEqual({});
    await unmount();
    expect(await chip()).toEqual(["gf180mcuD", "gf180mcu_fd_sc_mcu7t5v0", "40"]);
  });
  it("are kept as well when only the box for the chip build stays empty", async () => {
    const { unmount } = await setUp();
    await click(button("Create project and files"));
    await unmount();
    expect(await chip()).toEqual(["gf180mcuD", "gf180mcu_fd_sc_mcu7t5v0", "25"]);
  });
  it("are left out when they are damaged or belong to another project", async () => {
    localStorage.setItem("nanomuck.process.v1:cpu", JSON.stringify({ pdk: 5, scl: "x" }));
    localStorage.setItem("nanomuck.process.v1:cpu2", JSON.stringify({ pdk: "gf180mcuD", scl: "x", periodNs: 25 }));
    expect(await chip()).toEqual(["", "", "10"]);
  });
});

describe("a person who writes the clock as a frequency", () => {
  const said = () => [...document.querySelectorAll(".ui-field-said")].map(item => item.textContent);
  it("gets the period in the settings, sees it first, and it is saved", async () => {
    await settings(own({ flow: "librelane", pdk: "sky130A", scl: "sky130_fd_sc_hd", clock: { port: "clk", periodNs: 10 } }));
    await typeText(input("asic.clock.periodNs"), "25 MHz");
    expect([said(), notes()]).toEqual([["25 MHz = 40 ns"], ["= 25 MHz"]]);
    expect(button("Validate & apply").disabled).toBe(false);
    await typeText(input("asic.clock.periodNs"), "25 M");
    expect(document.body.textContent).toContain('"25 M" is not a clock. Write a time such as 40 ns, or a frequency such as 25 MHz.');
    await click(button("Validate & apply"));
    expect(api.saveSettings).not.toHaveBeenCalled();
    await typeText(input("asic.clock.periodNs"), "0.025 GHz");
    vi.mocked(api.saveSettings).mockRejectedValue(new Error("stop here"));
    await click(button("Validate & apply"));
    expect(vi.mocked(api.saveSettings).mock.calls[0]!.find(part => (part as { asic?: unknown })?.asic)).toMatchObject({ asic: { clock: { port: "clk", periodNs: 40 } } });
  });
  it("gets it for the demo board too", async () => {
    const project = own();
    project.descriptor.target = { profile: "tinytapeout-ihp-ttihp27a", info: { clockHz: 10_000_000 } } as never;
    await settings(project);
    await typeText(input("target.info.clockHz"), "25 MHz");
    expect(said()).toEqual(["25 MHz = 25000000 Hz"]);
  });
  it("gets it in a new project", async () => {
    const created = vi.fn(async () => {});
    await mount(<ProjectSetupWizard name="cpu" busy={false} onCreate={created} onClose={() => {}} />);
    await typeText(input("Digital clock period (ns)"), "25 MHz");
    expect([said(), notes()]).toEqual([["25 MHz = 40 ns"], ["= 25 MHz"]]);
  });
});

it("keeps its sentences apart, also in a window whose own rule for small text is stronger", async () => {
  const { host } = await mount(<ClockNote kit="sky130A" ns={10} sdc="constraints/cpu.sdc" />);
  expect(host.textContent).toContain("= 100 MHz The timing file constraints/cpu.sdc can set the clock, too.");
  // jsdom lays nothing out. ".project-settings small { display: block }" had set both sentences into one line.
  // @ts-ignore Node built-ins have no types here.
  const { readFileSync } = await import("node:fs");
  expect(readFileSync("src/components/clock-note.css", "utf8") as string).toMatch(/^\.clock-note\.clock-note \{ display: flex; flex-direction: column;/m);
});

it("says when the timing file has more than one clock", async () => {
  await mount(<ClockNote kit="sky130A" ns={10} clock={{ periodNs: 8, source: "sdc", file: "constraints/a.sdc", line: 2, clocks: 2 }} />);
  expect(notes()[0]).toContain("The timing file counts: 8 ns (125 MHz), constraints/a.sdc, line 2, one of 2 clocks.");
});

it("a new project starts with the clock of its process", async () => {
  vi.mocked(api.processNodes).mockResolvedValue([["sky130A", "sky130_fd_sc_hd"], ["gf180mcuD", "gf180mcu_fd_sc_mcu7t5v0"]].map(([id, defaultScl]) => ({ id, defaultScl, installation: { installed: true } })) as unknown as ProcessNode[]);
  const create = vi.fn();
  await mount(<ProjectSetupWizard name="cpu" busy={false} onCreate={create} onClose={() => {}} />);
  const clock = () => input("Digital clock period (ns)").value, process = document.querySelector<HTMLSelectElement>('[aria-label="Chip process"]')!;
  const choose = async (id: string) => { process.value = id; process.dispatchEvent(new Event("change", { bubbles: true })); await Promise.resolve(); };
  expect([clock(), notes()]).toEqual(["10", ["= 100 MHz"]]);
  await vi.waitFor(async () => { await choose("gf180mcuD"); expect(clock()).toBe("25"); });
  await typeText(input("Digital clock period (ns)"), "8");
  expect(notes()[0]).toContain("125 MHz is very fast for gf180mcuD.");
  await choose("sky130A");
  await click(button("Create project and files"));
  expect(create.mock.calls[0]![0].files.find((file: { path: string }) => file.path.endsWith(".sdc")).content).toContain("-period 8 ");
});

it("says when the field is not what the build takes its clock from", async () => {
  const { host, rerender } = await mount(<ClockNote kit="sky130A" ns={12} clock={{ periodNs: 10, source: "sdc", file: "constraints/cpu.sdc", line: 2 }} />);
  expect(host.textContent).toBe("= 83.3 MHz The timing file counts: 10 ns (100 MHz), constraints/cpu.sdc, line 2.");
  await rerender(<ClockNote kit="sky130A" ns={12} clock={{ periodNs: null, source: "sdc", file: "constraints/cpu.sdc", line: null }} />);
  expect(host.textContent).toContain("No clock was found in the timing file constraints/cpu.sdc.");
  await rerender(<ClockNote kit="sky130A" ns={12} clock={{ periodNs: 12, source: "settings", file: null, line: null }} />);
  expect(host.textContent).toBe("= 83.3 MHz");
});
