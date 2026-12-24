import { describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { ProjectInfo, ProjectModule, ProjectModules } from "../types";
import { filesAt, projectModules, topChoice, withTop } from "./topModules";

vi.mock("../api/client", () => ({ api: { projectModules: vi.fn() } }));
const module = (name: string, file: string, more: Partial<ProjectModule> = {}): ProjectModule => ({ name, file, line: 1, test: false, ports: 2, used: false, ...more });
const found = (modules: ProjectModule[], more: Partial<ProjectModules> = {}): ProjectModules => ({ complete: true, included: [], modules, ...more });
const descriptor: ProjectInfo["descriptor"] = { schemaVersion: 1, name: "Small", design: { top: "small_cpu", sources: [".\\src\\cpu.v"], testbenches: ["tb/cpu_test.sv"] },
  simulation: { engine: "verilator", top: "small_cpu_tb", trace: true }, digitalVerification: { formal: { sources: ["src/cpu.v", "formal/rules.sv"], top: "rules", depth: 8 } } };
const all = found([module("rom", "src/cpu.v", { used: true }), module("small_cpu", "src/cpu.v"), module("small_cpu_tb", "tb/cpu_test.sv", { test: true, ports: 0 }), module("rules", "formal/rules.sv"), module("adder", "spare/adder.sv")]);
const names = (modules: ProjectModule[]) => modules.map(one => one.name);

describe("the modules for the top of a run", () => {
  it("reads the files of each run", () => {
    expect(filesAt(descriptor, "design.top")).toEqual(["src/cpu.v"]);
    expect(filesAt(descriptor, "simulation.top")).toEqual(["src/cpu.v", "tb/cpu_test.sv"]);
    expect(filesAt(descriptor, "digitalVerification.formal.top")).toEqual(["src/cpu.v", "formal/rules.sv"]);
    expect(filesAt({}, "simulation.top")).toEqual([]);
  });
  it("puts the tests first for a simulation, and the outermost circuit first for the design", () => {
    const simulation = topChoice(all, descriptor, "simulation.top", "small_cpu_tb"), design = topChoice(all, descriptor, "design.top", "small_cpu"), proof = topChoice(all, descriptor, "digitalVerification.formal.top", "rules");
    expect([names(simulation.fits), names(simulation.others), simulation.missing]).toEqual([["small_cpu_tb"], ["rom", "small_cpu"], false]);
    expect([names(design.fits), names(design.others)]).toEqual([["small_cpu", "rom"], []]);
    expect(names(proof.fits)).toEqual(["rules", "small_cpu", "rom"]); // the module around the circuit
  });
  it("says that a name is in no listed file only when that is certain", () => {
    expect(topChoice(all, descriptor, "design.top", "top")).toMatchObject({ missing: true, elsewhere: undefined });
    expect(topChoice(all, descriptor, "design.top", "adder")).toMatchObject({ missing: true, elsewhere: "spare/adder.sv" });
    expect(topChoice(all, descriptor, "design.top", "").missing).toBe(false); // the field says itself that it is empty
    expect(topChoice({ ...all, complete: false }, descriptor, "design.top", "top").missing).toBe(false); // a macro may write it
    expect(topChoice({ ...all, included: ["spare/adder.sv"] }, descriptor, "design.top", "adder").missing).toBe(false); // it comes in with `include
  });
  it("writes the chosen name, and nothing where there is no such setting", () => {
    expect(withTop(descriptor, "simulation.top", "reset_check")!.simulation!.top).toBe("reset_check");
    expect(withTop(descriptor, "digitalVerification.formal.top", "small_cpu")!.digitalVerification!.formal!.top).toBe("small_cpu");
    expect(descriptor.simulation!.top).toBe("small_cpu_tb");
    // The size that the example of a new project has is not the size of another circuit.
    const sized = { ...descriptor, asic: { flow: "librelane", pdk: "sky130A", scl: "x", clock: { port: "clk", periodNs: 10 }, dieArea: [0, 0, 100, 100] } } as never as typeof descriptor;
    expect(withTop(sized, "design.top", "other")!.asic).toEqual({ flow: "librelane", pdk: "sky130A", scl: "x", clock: { port: "clk", periodNs: 10 } });
    expect(withTop(sized, "simulation.top", "reset_check")!.asic!.dieArea).toEqual([0, 0, 100, 100]);
    expect(withTop(descriptor, "simulation.top", "small_cpu_tb")).toBeNull();
    expect(withTop(descriptor, "digitalVerification.equivalence.referenceTop", "small_cpu")).toBeNull();
    for (const other of ["name", "design.sources", "__proto__.top"]) expect(withTop(descriptor, other, "x")).toBeNull();
  });
  it("asks the service once for fields that ask together, and claims nothing when it does not answer", async () => {
    vi.mocked(api.projectModules).mockResolvedValue(all);
    expect(await Promise.all([projectModules("a.nanomuck"), projectModules("a.nanomuck")])).toEqual([all, all]);
    expect(api.projectModules).toHaveBeenCalledTimes(1);
    vi.mocked(api.projectModules).mockRejectedValue(new Error("no service"));
    expect(await projectModules("a.nanomuck")).toBeNull();
    expect(api.projectModules).toHaveBeenCalledTimes(2);
  });
});
