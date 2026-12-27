import { describe, expect, it } from "vitest";
import { PARAMETER_GROUPS } from "../components/KeyParameters";
import { fixesFor } from "./problemFixes";

const problem = (check: string, more = {}) => ({ check, job: "asic-1", severity: "warning" as const, scope: "current" as const, ...more });
const labels = (check: string, more = {}) => fixesFor(problem(check, more), false).map(fix => fix.label);
const DESIGN = { tried: ["RUN_POST_GRT_DESIGN_REPAIR"], wires: 10 };

describe("the fixes of a build whose repairs are known", () => {
  it("offers a repair that was off first, and the wires beside it", () => {
    expect(labels("max_slew", { wires: 7 })).toEqual(["Open repair switch", "Show the wires"]);
    expect(labels("max_slew")).toEqual(["Open repair switch"]);
  });
  it("never offers a repair again that was on and did not solve it", () => {
    expect(labels("max_slew", { ...DESIGN, margin: 20 })).toEqual(["Show the wires", "Try a repair margin of 20"]);
    expect(labels("max_cap", { ...DESIGN, wires: undefined, margin: 30 })).toEqual(["Try a repair margin of 30"]);
    expect(labels("setup", { tried: ["RUN_POST_GRT_RESIZER_TIMING"] })).toEqual(["Change the clock"]);
  });
  it("offers no margin when the service names none: every number was tried, or more inputs come first", () => {
    expect(labels("max_slew", DESIGN)).toEqual(["Show the wires"]);
    expect(labels("max_cap", { ...DESIGN, wires: undefined })).toEqual([]);
  });
  it("says that the margin can help or harm, and opens the one of its own check", () => {
    const margins = (["max_slew", "max_cap"] as const).map(check => fixesFor(problem(check, { ...DESIGN, margin: 20 }), false).at(-1)!);
    expect(margins).toMatchObject([{ kind: "parameter", name: "GRT_DESIGN_REPAIR_MAX_SLEW_PCT" }, { kind: "parameter", name: "GRT_DESIGN_REPAIR_MAX_CAP_PCT" }]);
    const known = PARAMETER_GROUPS.flatMap(group => group.names);
    for (const fix of margins) { expect(fix.title).toContain("Write 20 there and build again. It can help or harm"); expect(known).toContain((fix as { name: string }).name); }
  });
  it("sends to the page with the wires only when that page shows them, like the finding", () => {
    const last = (more: object) => fixesFor(problem("max_slew", { ...DESIGN, margin: 20, ...more }), false).at(-1)!.title;
    expect(last({})).toMatch(/It can help or harm: Show the wires compares the new build with this one\.$/);
    // A block has no page with its wires, and one without a netlist has none to show.
    expect(labels("max_slew", { ...DESIGN, margin: 20, wires: undefined })).toEqual(["Try a repair margin of 20"]);
    expect(last({ wires: undefined })).toBe("Opens GRT_DESIGN_REPAIR_MAX_SLEW_PCT under Key parameters. Write 20 there and build again. It can help or harm: compare the finding of the new build with this one.");
  });
  it("opens the limit behind the amplifiers of the slowest path, in the settings or in the timing file", () => {
    const [setting] = fixesFor(problem("setup", { inputs: "setting" }), false).slice(-1);
    expect(setting).toMatchObject({ kind: "parameter", name: "MAX_FANOUT_CONSTRAINT", label: "Allow more inputs" });
    expect(PARAMETER_GROUPS.flatMap(group => group.names)).toContain("MAX_FANOUT_CONSTRAINT");
    const own = fixesFor(problem("setup", { inputs: "file" }), false, "constraints/top.sdc").at(-1);
    expect(own).toMatchObject({ kind: "command", command: "open.file", file: "constraints/top.sdc", label: "Open the timing file" });
    expect(labels("setup", { inputs: "file" })).toEqual(labels("setup"));
  });
  it("offers the same first step for slow wires as for the slowest path, when the service names it for both", () => {
    expect(labels("max_slew", { ...DESIGN, inputs: "setting" })).toEqual(["Allow more inputs", "Show the wires"]);
    expect(labels("max_cap", { wires: 3, inputs: "setting" })).toEqual(["Allow more inputs", "Show the wires", "Open repair switch"]);
    expect(fixesFor(problem("max_slew", { ...DESIGN, inputs: "file" }), false, "constraints/top.sdc")[0]).toMatchObject({ kind: "command", file: "constraints/top.sdc", label: "Open the timing file" });
    expect(labels("setup", { inputs: "setting" }).at(-1)).toBe("Allow more inputs"); // the times come first there
  });
  it("says at the switch that it is the repair for slow wires", () => {
    for (const check of ["max_slew", "max_cap"]) expect(fixesFor(problem(check), false)[0]!.title).toBe("Opens RUN_POST_GRT_DESIGN_REPAIR under Key parameters: the repair for slow wires after routing. Switch it on and build again.");
  });
  it("leaves every other finding as it is", () => {
    expect(labels("hold", DESIGN)).toEqual(["Open hold repair"]);
    expect(labels("max_slew", { ...DESIGN, scope: "historical" })).toEqual([]);
  });
});
