import { describe, expect, it } from "vitest";
import { currentStep, doingNow, duration } from "./FlowPanel";

describe("flow progress", () => {
  it("finds the newest LibreLane step in the job log", () => {
    const logs = [
      "[stage:sta] Logging subprocess to 'runs/asic-1/54-openroad-stapostpnr/max_tt/sta.log'…",
      "noise",
      "[stage:drc] 'runs/asic-1/68-klayout-drc/klayout-drc.log'",
      "[stage:x] 'runs/asic-2/99-other/log'",
    ];
    expect(currentStep(logs, "asic-1")).toEqual({ number: 68, name: "klayout-drc" });
    expect(currentStep(["'runs/asic-1/35-openroad-stamidpnr-1/x'"], "asic-1")).toEqual({ number: 35, name: "openroad-stamidpnr" });
    expect(currentStep(["nothing"], "asic-1")).toBeNull();
  });

  // Lines of a real log: the names are cut at the edge, and a step names the folders of the steps before it.
  it("names the step that runs, not an older one whose files it reads", () => {
    const logs = [
      "[06:32:18] VERBOSE  Running 'OpenROAD.GlobalPlacement' at           step.py:1138",
      "                    'runs/asic-1/27-openroad-globalplace",
      "[06:33:22] VERBOSE  Running 'OpenROAD.RepairDesignPostGPL' at       step.py:1138",
      "[stage:placement] [06:33:22] VERBOSE  Running 'OpenROAD.RepairDesignPostGPL' at       step.py:1138",
      "                    'runs/asic-1/31-openroad-repairdesig",
      "'/tmp/nanomuck-flow-asic-1/runs/asic-1/27-openroad-globalp",
      "    0 |     +0.0% |       0 |",
    ];
    expect(currentStep(logs, "asic-1")).toEqual({ number: 31, name: "openroad-repairdesignpostgpl" });
    expect(currentStep(logs.slice(4), "asic-1")).toEqual({ number: 31, name: "openroad-repairdesig" });
  });

  it("finds what a running build does after its last step", () => {
    const now = (text: string) => `[nanomuck] Now: ${text} Since 2026-10-11T00:00:00Z.`;
    const logs = ["runs/asic-1/80-misc-reportmanufacturability/x", now("drawing the picture of the finished layout."), now("checking the metal fill. This can take several minutes."), "Running 'KLayout.DRC'"];
    expect(doingNow({ status: "running", logs })).toEqual({ text: "checking the metal fill. This can take several minutes.", since: "2026-10-11T00:00:00Z" });
    expect(doingNow({ status: "failed", logs })).toBeNull();
    expect(doingNow({ status: "running", logs: ["[nanomuck] Now: x"] })).toBeNull();
    expect(doingNow(null)).toBeNull();
  });

  it("formats durations", () => {
    const start = "2026-10-11T00:00:00Z";
    expect(duration(start, "2026-10-11T00:00:42Z")).toBe("42 s");
    expect(duration(start, "2026-10-11T00:25:00Z")).toBe("25 min");
    expect(duration(start, "2026-10-11T02:05:00Z")).toBe("2 h 05 min");
    expect(duration(start, null, Date.parse("2026-10-11T01:00:00Z"))).toBe("1 h 00 min");
    expect(duration(null, null)).toBe("");
  });
});
