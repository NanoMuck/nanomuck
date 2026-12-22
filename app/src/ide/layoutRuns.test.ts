import { expect, it } from "vitest";
import overview from "../../../daemon/nanomuckd/overview.py?raw";
import names from "../../../daemon/nanomuckd/run_names.py?raw";
import type { ProjectInfo, ProjectResult } from "../types";
import { domainOfFile } from "./domainOfFile";
import { LAYOUT_RUNS, LAYOUT_RUN_ORDER, layoutChecked, layoutRunOf } from "./layoutRuns";

it("each of the three runs has the same name in the results, in the run names and on the screen", () => {
  for (const run of LAYOUT_RUN_ORDER) {
    const { kind, name } = LAYOUT_RUNS[run];
    expect(layoutRunOf(kind)).toBe(run);
    for (const source of [overview, names]) expect(source.replace(/\s+/g, " ")).toContain(`"${kind}": "${name}"`);
  }
  expect(layoutRunOf("simulation")).toBeUndefined();
});

it("a saved check that passed is enough for the simulations; a check of this session counts first", () => {
  const saved = (state: string) => [{ kind: "layout_verification", state } as ProjectResult];
  expect(layoutChecked(null, saved("passed"))).toBe(true);
  expect(layoutChecked(null, saved("stale"))).toBe(false);
  expect(layoutChecked(null, undefined)).toBe(false);
  expect(layoutChecked({ status: "failed" }, saved("passed"))).toBe(false);
  expect(layoutChecked({ status: "succeeded" }, [])).toBe(true);
});

it.each([
  ["layout/ring.mag", "layout"], ["schematic/a.sch", "analog"], ["analog/a.CIR", "analog"], ["src/a.sv", "digital"], ["README.md", null], ["layout/ring.gds", null],
])("%s belongs to the view %s", (path, domain) => {
  const all = { simulation: {}, analog: {}, layout: {} } as unknown as ProjectInfo["descriptor"];
  expect(domainOfFile(path, all)).toBe(domain);
  expect(domainOfFile(path, {} as ProjectInfo["descriptor"])).toBeNull();
});
