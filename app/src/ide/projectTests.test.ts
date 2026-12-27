import { describe, expect, it } from "vitest";
import type { ProjectInfo } from "../types";
import { freeName, testsInFile, withoutTest, withTest } from "./projectTests";
import { filesAt } from "./topModules";

type Descriptor = ProjectInfo["descriptor"];
const one: Descriptor = { schemaVersion: 1, name: "count", design: { top: "counter", sources: ["rtl/counter.sv"], testbenches: ["tb/counter_tb.sv"] }, simulation: { engine: "verilator", top: "counter_tb", trace: true, traceDepth: 2 } };
const reset = { name: "Reset", top: "reset_tb", files: ["tb/reset_tb.sv"] }, long = { name: "Long run", top: "long_tb", files: ["tb/long_tb.sv"], engine: "icarus" as const };
const two = withTest(one, reset), three = withTest(two, long);

describe("the tests in the project file", () => {
  it("a second test gets its own file, and the first one reads what it read before", () => {
    expect(two.design!.testbenches).toEqual(["tb/counter_tb.sv", "tb/reset_tb.sv"]);
    expect(two.simulation).toEqual({ ...one.simulation, files: ["tb/counter_tb.sv"], moreTests: [reset] });
    expect(filesAt(two, "simulation.top")).toEqual(filesAt(one, "simulation.top"));
    expect(filesAt(two, "simulation.moreTests.0.top")).toEqual(["rtl/counter.sv", "tb/reset_tb.sv"]);
    expect(three.simulation!.moreTests).toEqual([reset, long]);
    expect(one).not.toHaveProperty("simulation.moreTests"); // the given settings stay as they are
  });
  it("a file that nobody claimed stays with every test", () => {
    const shared: Descriptor = { ...one, design: { ...one.design!, testbenches: ["tb/counter_tb.sv", "tb/bus.sv"] } }, next = withTest(shared, reset);
    expect(next.simulation!.files).toBeUndefined();
    expect(filesAt(next, "simulation.top")).toEqual(filesAt(shared, "simulation.top"));
    expect(filesAt(next, "simulation.moreTests.0.top")).toEqual(["rtl/counter.sv", "tb/counter_tb.sv", "tb/bus.sv", "tb/reset_tb.sv"]);
    expect(withTest(one, { name: "Same files", top: "other_tb" }).simulation).toEqual({ ...one.simulation, moreTests: [{ name: "Same files", top: "other_tb" }] });
  });
  it("lists them with the name of the first one, and changes the one that is meant", () => {
    expect(testsInFile(three).map(test => [test.name, test.top, test.engine])).toEqual([["counter_tb", "counter_tb", "verilator"], ["Reset", "reset_tb", undefined], ["Long run", "long_tb", "icarus"]]);
    expect(testsInFile({})).toEqual([]);
    const changed = withTest(three, { name: "Reset twice", top: "reset2_tb", files: ["tb/reset_tb.sv", "tb/bus.sv"], engine: "verilator" }, 1);
    expect(changed.simulation!.moreTests).toEqual([{ name: "Reset twice", top: "reset2_tb", files: ["tb/reset_tb.sv", "tb/bus.sv"] }, long]);
    expect(changed.design!.testbenches).toEqual([...three.design!.testbenches, "tb/bus.sv"]);
    const first = withTest(three, { name: "Counts up", top: "count_tb", files: ["tb/counter_tb.sv"] }, 0);
    expect(first.simulation).toEqual({ ...three.simulation, name: "Counts up", top: "count_tb" });
    expect(withTest(first, { name: "count_tb", top: "count_tb", files: ["tb/counter_tb.sv"] }, 0).simulation).not.toHaveProperty("name"); // called by its top module, as before
    expect(withTest(one, { name: "counter_tb", top: "other_tb" }, 0).simulation).toEqual({ ...one.simulation, name: "counter_tb", top: "other_tb" });
  });
  it("without its last further test the file is the one of before", () => {
    expect(withoutTest(two, "Reset")).toEqual(one);
    expect(withoutTest(withTest(two, { name: "Counts up", top: "counter_tb", files: ["tb/counter_tb.sv"] }, 0), "Reset")).toEqual(one);
    expect(withoutTest(withoutTest(three, "Reset"), "Long run")).toEqual(one);
    expect(withoutTest(one, "counter_tb")).toEqual(one); // the only one stays
    expect(withoutTest(two, "Gone")).toEqual(two);
  });
  it("the second one takes the place of a first one that goes, and the others keep their simulator", () => {
    const next = withoutTest(three, "counter_tb");
    expect(next.simulation).toEqual({ engine: "verilator", trace: true, traceDepth: 2, name: "Reset", top: "reset_tb", files: ["tb/reset_tb.sv"], moreTests: [long] });
    expect(next.design!.testbenches).toEqual(["tb/reset_tb.sv", "tb/long_tb.sv"]);
    expect(withoutTest(two, "counter_tb").simulation).toEqual({ ...one.simulation, top: "reset_tb" });
    const icarusFirst = withoutTest(withTest(withTest(one, long), reset), "counter_tb").simulation!;
    expect([icarusFirst.engine, icarusFirst.moreTests]).toEqual(["icarus", [{ ...reset, engine: "verilator" }]]);
  });
  it("options and a random number stay with their test, and go with it", () => {
    const given = { plusargs: ["+LEN=20"], seed: 5 }, numbered = withTest(withTest(three, { ...reset, ...given }, 1), { name: "counter_tb", top: "counter_tb", files: ["tb/counter_tb.sv"], seed: "new" }, 0);
    expect(testsInFile(numbered).map(test => [test.plusargs, test.seed])).toEqual([[undefined, "new"], [["+LEN=20"], 5], [undefined, undefined]]);
    expect(numbered.simulation).toEqual({ ...three.simulation, seed: "new", moreTests: [{ ...reset, ...given }, long] });
    // The second one takes the place of the first one with what it is given, and without what that one was given.
    expect(withoutTest(numbered, "counter_tb").simulation).toEqual({ ...withoutTest(three, "counter_tb").simulation, ...given });
    expect(withoutTest(withoutTest(numbered, "Reset"), "counter_tb").simulation).not.toHaveProperty("seed");
    // The only one that is left keeps them.
    expect(withoutTest(withoutTest(numbered, "Reset"), "Long run")).toEqual({ ...one, simulation: { ...one.simulation, seed: "new" } });
    expect(withTest(numbered, { ...reset, plusargs: [] }, 1).simulation!.moreTests![0]).toEqual(reset);
    expect(withTest(numbered, { name: "counter_tb", top: "counter_tb", files: ["tb/counter_tb.sv"] }, 0).simulation).not.toHaveProperty("seed");
  });
  it("a file that another test has too stays in the project", () => {
    const shared = withTest(three, { ...reset, files: ["tb/reset_tb.sv", "./tb/long_tb.sv"] }, 1);
    expect(withoutTest(shared, "Long run").design!.testbenches).toEqual(["tb/counter_tb.sv", "tb/reset_tb.sv", "tb/long_tb.sv"]);
  });
  it("finds a name that is free and short enough", () => {
    expect([freeName(testsInFile(three), "bus_tb"), freeName(testsInFile(three), "RESET"), freeName(testsInFile(withTest(three, { name: "Reset 2", top: "a" })), "Reset")]).toEqual(["bus_tb", "RESET 2", "Reset 3"]);
    const longest = "n".repeat(80), first = freeName(testsInFile(one), longest);
    expect([first.length, freeName(testsInFile(withTest(one, { name: first, top: "a" })), longest)]).toEqual([60, `${"n".repeat(58)} 2`]);
  });
});
