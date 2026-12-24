// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { BuildEvidenceList } from "../components/FlowPanel";
import type { BuildCheck, Job } from "../types";
import { built, missedBy, missedWords } from "./buildWord";
import { runChip } from "./runChip";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const check = (id: string, over: Partial<BuildCheck> = {}): BuildCheck => ({ id, label: id, status: "passed", required: true, value: 0, detail: "0 findings.", step: null, ...over });
/** The same findings as in tests/daemon/test_corner_table.py: a customer's CPU, accepted at its typical cases. */
const SETUP = check("setup", { status: "review", value: 3.306, detail: "Met at the checked corners, *tt* (worst 3.306 ns); 3 unchecked corner(s) violate, worst -2.897 ns at max_ss_100C_1v60." });
const SLEW = check("max_slew", { status: "review", required: false, value: 94, detail: "94 core pin(s) exceed the limit at 3 corner(s)." });
const CAP = check("max_cap", { status: "review", required: false, value: 7, detail: "7 core pin(s) exceed the limit at 3 corner(s)." });
const job = (checks: BuildCheck[], over: Partial<Job> = {}) => ({ id: "asic-1", kind: "asic_flow", status: "succeeded", stage: "gds", progress: 1, projectRoot: "", createdAt: "", logs: [], artifacts: [], metrics: null, error: null,
  buildEvidence: { accepted: true, policy: "", checks: [check("lvs"), ...checks] }, ...over }) as unknown as Job;
const chip = (one: Job) => runChip({ status: one.status, kind: one.kind, ...built(one) });
const page = async (one: Job, onShowTimes?: () => void) => {
  const host = document.body.appendChild(document.createElement("div"));
  await act(async () => createRoot(host).render(<BuildEvidenceList job={one} onShowTimes={onShowTimes} />));
  return host;
};

describe("the word for a finished build", () => {
  it("is completed when a case that is only analysed misses the clock or a limit", async () => {
    const one = job([SLEW, CAP, SETUP]);
    expect(missedBy(one)).toEqual({ setupNs: -2.897, holdNs: null, slewPins: 94, capPins: 7 });
    expect(chip(one)).toEqual({ status: "needs-review", label: "Completed" });
    const times = vi.fn(), host = await page(one, times);
    expect(host.querySelector("strong")!.textContent).toBe("Build completed");
    expect(host.textContent).toContain("Enforced checks passed. Missed in cases that are only analysed: setup 2.9 ns too late, slew over the limit at 94 pins, capacitance over the limit at 7 pins.");
    expect(host.textContent).not.toContain("Build accepted");
    await act(async () => [...host.querySelectorAll("button")].find(button => button.textContent === "All cases in one table")!.click());
    expect(times).toHaveBeenCalledOnce();
  });
  it("stays accepted for a build that missed nothing", async () => {
    const one = job([check("setup"), check("max_slew", { required: false })]);
    expect(missedBy(one)).toBeNull();
    expect(chip(one)).toEqual({ status: "passed", label: "Accepted" });
    expect((await page(one)).querySelector("strong")!.textContent).toBe("Build accepted");
  });
  it("does not count pins of pads, nor a design without a path to time", () => {
    // Both forms of the finding of a finished chip with pads: 1670 pins, 1602 of them in the core (tests/daemon/test_corner_table.py).
    for (const core of ["1602 core pin(s) exceed the limit at 9 corner(s); worst _6659_/C1 2.25 ns", "1600 pins on 192 wires are over the limit. The worst: _3104_: the cell or4_2 drives 19 inputs. 2 more pins are over it, and the netlist does not name their wires"])
      expect(missedBy(job([check("max_slew", { status: "review", value: 1670, detail: `${core}; 68 pad-ring pin(s) (bond pads with the off-chip load, ring AMUXBUS) exceed core standard-cell limits, which do not apply there; worst pad_dout7/PAD 2.42 ns.` })]))?.slewPins).toBe(1602);
    expect(missedBy(job([check("max_slew", { status: "review", value: 3, detail: "core nets: 0 violations; 3 pad-ring pin(s) exceed core standard-cell limits, which do not apply there." })]))).toBeNull();
    expect(missedBy(job([check("setup", { status: "review", detail: "This design has no registers, so there is no path to time." })]))).toBeNull();
  });
  it("never makes a build that was not accepted look better", async () => {
    const one = job([SETUP]); one.buildEvidence!.accepted = false;
    expect(missedBy(one)).toBeNull();
    expect(chip(one)).toEqual({ status: "needs-review", label: "Finished, not accepted" });
    expect((await page(one)).querySelector("strong")!.textContent).toBe("Build not accepted");
    expect(missedBy(job([SETUP], { status: "failed" }))).toBeNull();
  });
  it("names one pin as one, and a very small miss as more than nothing", () => {
    expect(missedWords({ setupNs: null, holdNs: -0.0042, slewPins: 1, capPins: null })).toBe("hold 0.0042 ns too early, slew over the limit at 1 pin");
  });
});
