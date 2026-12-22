import { describe, expect, it } from "vitest";
import { currentStep, duration } from "./FlowPanel";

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

  it("formats durations", () => {
    const start = "2026-10-11T00:00:00Z";
    expect(duration(start, "2026-10-11T00:00:42Z")).toBe("42 s");
    expect(duration(start, "2026-10-11T00:25:00Z")).toBe("25 min");
    expect(duration(start, "2026-10-11T02:05:00Z")).toBe("2 h 05 min");
    expect(duration(start, null, Date.parse("2026-10-11T01:00:00Z"))).toBe("1 h 00 min");
    expect(duration(null, null)).toBe("");
  });
});
