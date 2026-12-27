import { describe, expect, it } from "vitest";
import type { ChipPort } from "../types";
import { fitsModule, listed, strangers, takeOver } from "./otherCircuit";
import { autoPlan, tooSmall } from "./plan";

const port = (direction: ChipPort["direction"], width = 1) => ({ direction, width });
const old = { clk: port("input"), rst_n: port("input"), data: port("input", 4), ready: port("input"), q: port("output", 2) };

describe("a pad plan and another circuit", () => {
  it("knows the signals that the circuit lacks, also a bit that a narrower port no longer has", () => {
    const plan = autoPlan(old);
    expect(strangers(plan, old)).toEqual([]);
    expect(strangers({ ...plan, tieInputs: { test: 0 } }, { ...old, data: port("input", 2), q: port("output") })).toEqual(["data[2]", "data[3]", "q[1]", "test"]); // q[0] is the one bit of q
    expect([listed(["a"]), listed(["a", "b"]), listed(["a", "b", "c", "d", "e"])]).toEqual(["a", "a and b", "a, b, c and 2 more"]);
  });
  it("names the module that the plan fits only when there is exactly one", () => {
    const module = (...ports: string[]) => ({ file: `src/${ports[0]}.v`, line: 1, ports: ports.map((name) => ({ name, direction: "input", range: "" })) }), all = ["clk", "rst_n", "data", "ready", "q"];
    expect(fitsModule(autoPlan(old), { before: module(...all), cpu: module(...all), other: module("clk") } as never, "cpu")).toEqual({ name: "before", file: "src/clk.v" });
    expect(fitsModule(autoPlan(old), { one: module(...all), two: module(...all) } as never, "cpu")).toBeNull();
  });
  it("keeps the pads that still fit with their side and drive, and gives a port that turned round a new pad", () => {
    const plan = { ...autoPlan(old), dieArea: [0, 0, 3000, 3000] as [number, number, number, number], coreArea: [300, 300, 2700, 2700] as [number, number, number, number], edgeSpacing: 5, tieInputs: { gone: 1 as const } };
    plan.pins = plan.pins.map((pin) => pin.signal === "data[0]" ? { ...pin, name: "led", side: "north" as const } : pin);
    const taken = takeOver(plan, { clk: port("input"), data: port("input", 4), ready: port("output"), led: port("output") }, "clk"), { chip } = taken;
    expect([taken.kept, taken.gone, taken.added, taken.resized]).toEqual([5, 4, 2, false]);
    expect(chip.pins.find((pin) => pin.signal === "data[0]")).toMatchObject({ name: "led", side: "north" });
    expect(chip.pins.find((pin) => pin.signal === "ready")).toMatchObject({ kind: "output" });
    expect(chip.pins.find((pin) => pin.signal === "led")!.name).toBe("led_2"); // led is taken
    expect([chip.supplies, chip.dieArea, chip.coreArea, chip.clockPin, "tieInputs" in chip]).toEqual([plan.supplies, plan.dieArea, plan.coreArea, plan.clockPin, false]);
    expect(tooSmall(chip)).toBe(false);
    const tied = takeOver({ ...plan, tieInputs: { rst_n: 1 } }, { ...old, q: port("output"), rst_n: port("input") }).chip; // q[0] is q now, rst_n is tied and has a pad
    expect(tied.pins.filter((pin) => pin.signal!.startsWith("q")).map((pin) => pin.signal)).toEqual(["q[0]"]);
  });
});
