import { describe, expect, it } from "vitest";
import type { FileUse, ProjectInfo } from "../types";
import service from "../../../daemon/nanomuckd/declared_files.py?raw";
import { USED_FOR, putBack, useLines } from "./fileUses";

const use = (place: string, path: string, required = false): FileUse => ({ place, path, required, why: "why" });
type Descriptor = ProjectInfo["descriptor"];

describe("what uses a file", () => {
  it("has words for every place that the service looks at", () => {
    const start = service.indexOf("FIELDS = {"), table = service.slice(start, service.indexOf("\n}", start));
    const places = [...table.matchAll(/^ {4}"([^"]+)":/gm)].map(match => match[1]!);
    expect(places.length).toBeGreaterThan(20);
    expect(Object.keys(USED_FOR).sort()).toEqual([...places, "design.includeDirs[]"].sort());
  });
  it("says what the file is for, names the files of a folder, and stops after four lines", () => {
    expect(useLines([use("design.sources[]", "rtl/Counter.v")], "rtl/counter.v")).toEqual(["It is a part of the design."]);
    expect(useLines([use("layout.source", "layout/a.mag", true)], "layout")).toEqual(["layout/a.mag is the drawing of the layout check."]);
    expect(useLines([use("something.new", "a.v")], "a.v")).toEqual(["It is why."]);
    const many = Array.from({ length: 7 }, (_, i) => use("design.sources[]", `rtl/${i}.v`));
    expect(useLines(many, "rtl")).toHaveLength(5);
    expect(useLines(many, "rtl").at(-1)).toBe("And 3 more places.");
    expect(useLines(many.slice(0, 5), "rtl").at(-1)).toBe("And 1 more place.");
    expect(useLines([], "rtl")).toEqual([]);
  });
  it("puts back what was taken out, in the old order, and keeps what was changed since", () => {
    const before = { schemaVersion: 1, name: "a", design: { top: "a", sources: ["p.sv", "a.v", "b.v"], testbenches: [] }, asic: { flow: "librelane", sdc: "a.sdc" }, microfabrication: { profile: "p.json", device: "d.json" } } as unknown as Descriptor;
    const after = { ...before, design: { ...before.design!, sources: ["p.sv", "b.v"] }, asic: { flow: "librelane" }, microfabrication: { profile: "p.json" } } as unknown as Descriptor;
    expect(putBack(after, before, after)).toEqual(before);
    const now = { ...after, name: "b", design: { ...after.design!, sources: ["b.v", "new.v"] }, asic: { flow: "librelane", sdc: "other.sdc" } } as unknown as Descriptor;
    const next = putBack(now, before, after) as unknown as Record<string, Record<string, unknown>>;
    expect(next.name).toBe("b");
    expect(next.design!.sources).toEqual(["a.v", "b.v", "new.v"]); // p.sv was taken out by the person since then
    expect(next.asic!.sdc).toBe("other.sdc");
    expect(next.microfabrication!.device).toBe("d.json");
    const test = (name: string, ...files: string[]) => ({ name, top: `${name}_tb`, files });
    const tests = (...moreTests: object[]) => ({ ...before, simulation: { engine: "verilator", top: "a_tb", trace: true, files: ["a_tb.sv"], moreTests } }) as unknown as Descriptor;
    const had = tests(test("reset", "common.sv", "reset_tb.sv"), test("long", "long_tb.sv")), left = tests(test("reset", "reset_tb.sv"), test("long", "long_tb.sv"));
    expect(putBack(left, had, left)).toEqual(had);
    expect((putBack(tests(test("new", "new_tb.sv"), test("reset", "reset_tb.sv", "more.sv")), had, left)).simulation!.moreTests).toEqual([test("new", "new_tb.sv"), test("reset", "common.sv", "reset_tb.sv", "more.sv")]);
    const { microfabrication: _gone, ...without } = after as unknown as Record<string, unknown>;
    expect(putBack(without as unknown as Descriptor, before, after)).not.toHaveProperty("microfabrication"); // the part itself is gone: nothing to put it into
  });
});
