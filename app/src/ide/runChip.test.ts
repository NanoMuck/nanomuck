import { describe, expect, it } from "vitest";
import { runChip } from "./runChip";

describe("runChip", () => {
  it("reads every saved run state in the kit's words", () => {
    expect(runChip({ status: "running", progress: 0.4 })).toEqual({ status: "running", label: "Running · 40%" });
    expect(runChip({ status: "queued" })).toEqual({ status: "not-run", label: "Queued" });
    expect(runChip({ status: "failed" })).toEqual({ status: "failed", label: "Failed" });
    expect(runChip({ status: "failed", kind: "digital_verification", ending: "not_checked" })).toEqual({ status: "needs-review", label: "Not checked" });
    expect(runChip({ status: "cancelled" })).toEqual({ status: "not-run", label: "Cancelled" });
    // An exit code says that the tool ended, not that anything was right.
    expect(runChip({ status: "succeeded", kind: "analog_simulation" })).toEqual({ status: "not-run", label: "Finished" });
    expect(runChip({ status: "succeeded", kind: "analog_simulation", state: "passed", checked: false })).toEqual({ status: "not-run", label: "Finished" });
    expect(runChip({ status: "succeeded", kind: "simulation", state: "passed", checked: true })).toEqual({ status: "passed", label: "Passed" });
    expect(runChip({ status: "succeeded", kind: "rtl_lint", state: "review" })).toEqual({ status: "needs-review", label: "Warnings" });
    expect(runChip({ status: "succeeded", kind: "analog_simulation", state: "failed" })).toEqual({ status: "failed", label: "Failed" });
  });

  it("never shows a finished ASIC run as passed unless its checks accepted it", () => {
    expect(runChip({ status: "succeeded", kind: "asic_flow", accepted: true })).toEqual({ status: "passed", label: "Accepted" });
    for (const accepted of [false, null, undefined]) {
      expect(runChip({ status: "succeeded", kind: "asic_flow", accepted })).toEqual({ status: "needs-review", label: "Finished, not accepted" });
    }
  });
});
