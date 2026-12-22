import { describe, expect, it } from "vitest";
import type { Job, ProjectInfo } from "../types";
import { chooseCircuit, chosenCircuit, circuitOfRun, isCircuit, simulatedCircuit } from "./simulatedCircuit";

type Descriptor = ProjectInfo["descriptor"];
const analog = (files: object) => ({ analog: { engine: "ngspice", analysis: {}, ...files } }) as unknown as Descriptor;

describe("which circuit Run SPICE simulates", () => {
  it.each([
    [analog({ netlist: "analog/a.cir" }), "analog/a.cir"],
    [analog({ schematic: "schematic/a.sch" }), "schematic/a.sch"],
    // The rule of the service: a drawing goes before a circuit file.
    [analog({ netlist: "analog/a.cir", schematic: "schematic/a.sch" }), "schematic/a.sch"],
    [{} as Descriptor, null],
    [undefined, null],
  ])("%j", (descriptor, circuit) => { expect(simulatedCircuit(descriptor)).toBe(circuit); });

  it("knows the files that can be simulated", () => {
    expect(["a.sch", "a.cir", "a.sp", "b/A.SPICE", "a.v", "a.sym", "a.csv"].map(isCircuit)).toEqual([true, true, true, true, false, false, false]);
  });

  const run = (benchId: string | null, ...commands: string[][]) => ({ kind: "analog_simulation", benchId, commands }) as unknown as Job;
  it("names the circuit of a run, also of an older one that recorded the other file", () => {
    expect(circuitOfRun(run("analog/a.cir", ["ngspice", "-b", "x.cir"]))).toBe("analog/a.cir");
    const drawn = ["env", "PDK=sky130A", "xschem", "-x", "-s", "--netlist_path", ".wafersmith/runs/1", "schematic/a.sch"];
    expect(circuitOfRun(run("analog/a.cir", drawn, ["ngspice"]))).toBe("schematic/a.sch");
    expect(circuitOfRun(run(null))).toBeNull();
    expect(circuitOfRun({ ...run("tb"), kind: "simulation" } as Job)).toBeNull();
  });
});

describe("choosing the circuit", () => {
  const both = analog({ netlist: "analog/a.cir", schematic: "schematic/a.sch" });
  it("a drawing goes in front of the circuit file, which stays", () => {
    const next = chooseCircuit(analog({ netlist: "analog/a.cir" }), "schematic/b.sch");
    expect(next.analog).toMatchObject({ netlist: "analog/a.cir", schematic: "schematic/b.sch" });
  });
  it("a circuit file takes the place of the drawing, else the drawing would go on being simulated", () => {
    const next = chooseCircuit(both, "analog/b.spice");
    expect(next.analog).toMatchObject({ netlist: "analog/b.spice" });
    expect(next.analog).not.toHaveProperty("schematic");
    expect(both.analog?.schematic).toBe("schematic/a.sch"); // the saved project is not touched
  });
  it("the copy of a run never gets into the settings", () => {
    expect(chooseCircuit(both, ".wafersmith/runs/x/simulation.cir")).toEqual(both);
    expect(chooseCircuit(both, ".siliconbench/runs/x/a.sch")).toEqual(both);
  });
  it("and there is a way back", () => {
    expect(simulatedCircuit(chooseCircuit(chooseCircuit(both, "analog/a.cir"), "schematic/a.sch"))).toBe("schematic/a.sch");
  });

  const saved = (signals: string[], more: object = {}) =>
    ({ analog: { engine: "ngspice", netlist: "analog/a.cir", analysis: { type: "transient", signals } }, ...more }) as unknown as Descriptor;
  const CIRCUIT = "* filter\nVin in 0 1\nR1 in OUT 1k\nX1 out b[0] amp\n";
  it("says what is simulated now", () => {
    expect(chosenCircuit(saved(["v(in)", "v(out)", "i(Vin)", "v(b[0])"]), "tb/b.cir", CIRCUIT)).toEqual({ message: "Run SPICE now simulates b.cir.", signals: false });
  });
  it("says who else uses a circuit file, and for a drawing who goes on using the circuit file", () => {
    const more = { monteCarlo: {}, simulation: {} };
    expect(chosenCircuit(saved([], more), "tb/b.cir", "").message).toBe("Run SPICE now simulates b.cir. Monte Carlo and RTL to SPICE use this file too.");
    expect(chosenCircuit(saved([], { monteCarlo: {} }), "tb/b.cir", "").message).toBe("Run SPICE now simulates b.cir. Monte Carlo uses this file too.");
    expect(chosenCircuit(saved([], more), "analog/a.cir", "").message).toBe("Run SPICE now simulates a.cir."); // it did before
    expect(chosenCircuit(saved([], more), "x.sch", "").message).toBe("Run SPICE now simulates x.sch. Monte Carlo and RTL to SPICE still use a.cir.");
    expect(chosenCircuit(saved([], { monteCarlo: {} }), "x.sch", "").message).toBe("Run SPICE now simulates x.sch. Monte Carlo still uses a.cir.");
    expect(chosenCircuit(saved([]), "x.sch", "").message).toBe("Run SPICE now simulates x.sch.");
    const drawn = { ...analog({ schematic: "a.sch", analysis: { signals: [] } }), monteCarlo: {} } as unknown as Descriptor;
    expect(chosenCircuit(drawn, "x.sch", "").message).toBe("Run SPICE now simulates x.sch."); // no circuit file to name
  });
  it("names the saved signals that the new circuit does not have", () => {
    expect(chosenCircuit(saved(["v(out)", "v(vbias)", "i(Vdd)"]), "tb/b.cir", CIRCUIT)).toEqual({
      message: "Run SPICE now simulates b.cir. Check the signals in Analysis settings: v(vbias) and i(Vdd) are not in this circuit.", signals: true });
    const sheet = "C {lab_pin.sym} 160 -100 1 0 {name=p1 sig_type=std_logic lab=in}\nC {vsource.sym} 1 1 0 0 {name=Vin value=1}\n";
    expect(chosenCircuit(saved(["v(in)", "i(vin)", "v(net1)", "v(x1.y)", "v(out)"]), "b.sch", sheet).message).toContain(": v(out) is not in this circuit.");
  });
});
