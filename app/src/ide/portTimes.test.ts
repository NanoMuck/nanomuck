import { describe, expect, it } from "vitest";
import { type DesignPort, readPortName, timesHint, timesProblem, underPortNames, usualTimes } from "./portTimes";

const ports: DesignPort[] = [{ name: "clk", direction: "input", range: "", width: 1 }, { name: "din", direction: "input", range: "[15:0]", width: 16 }, { name: "data", direction: "input", range: "[W-1:0]", width: null }];
describe("the name of a port in the tables of times and clocks", () => {
  it("takes a bus with a star or with its whole range as the port", () => {
    for (const typed of ["din", " din ", "din[*]", "din [ * ]", "din[]", "din[15:0]", "din[15 : 0]"]) expect(readPortName(typed, ports), typed).toEqual({ name: "din" });
    expect(readPortName("data[W-1:0]", ports)).toEqual({ name: "data" });
    expect(readPortName("other[*]", [])).toEqual({ name: "other" });
  });
  it("says what to type for some of the bits, and for a text that is no name", () => {
    for (const typed of ["din[3]", "din[7:0]", "other[3]"]) expect(readPortName(typed, ports), typed).toEqual({ name: typed.split("[")[0], problem: `Write ${typed.split("[")[0]} in place of ${typed}. An entry counts for the whole port, not for some of its bits.` });
    expect(readPortName("two words", ports).problem).toBe('"two words" is no port name. Write only the name as it stands in the module, for example din.');
    expect(readPortName(" ", ports).problem).toBe("Write the name of a port, for example din.");
  });
  it("renames whole ports only, and never over an entry that is there", () => {
    expect(underPortNames({ "din[*]": 1, "din[3]": 2, clk: 3 }, ports)).toEqual({ din: 1, "din[3]": 2, clk: 3 });
    expect(underPortNames({ din: 1, "din[*]": 2 }, ports)).toEqual({ din: 1, "din[*]": 2 });
    expect(underPortNames({ "din[*]": 1, "din[15:0]": 2 }, ports)).toEqual({ din: 1, "din[15:0]": 2 });
  });
});
describe("the two times of a port", () => {
  it("need each other and the right order", () => {
    expect(timesProblem({})).toBeNull();
    expect(timesProblem({ maxNs: 2 })).toBe("Fill in Min too. 0 is the careful value.");
    expect(timesProblem({ minNs: 0 })).toBe("Fill in Max too.");
    expect(timesProblem({ minNs: 3, maxNs: 2 })).toBe("Min is larger than Max. Exchange them or correct one.");
    expect(timesProblem({ minNs: -0.2, maxNs: 2 })).toBeNull();
    expect(timesProblem({ minNs: 2, maxNs: 2 })).toBeNull();
  });
  it("begin at 0 and a fifth of the clock period, and must fit into it", () => {
    expect(usualTimes(10)).toEqual({ minNs: 0, maxNs: 2 });
    expect(usualTimes(0.7)).toEqual({ minNs: 0, maxNs: 0.14 });
    expect(usualTimes(undefined)).toEqual({ minNs: 0, maxNs: undefined });
    expect(timesHint({ minNs: 0, maxNs: 9.9 }, 10)).toBeNull();
    expect(timesHint({ minNs: 0, maxNs: 10 }, 10)).toBe("The clock period is 10 ns. A Max of 10 ns leaves no time inside the chip.");
  });
});
