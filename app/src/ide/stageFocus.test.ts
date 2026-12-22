import { describe, expect, it } from "vitest";
import type { Job, ProjectResult } from "../types";
import { isEarlierRun, mainOutput, stageRun } from "./stageFocus";

const result = (kind: string, job: string, patch: Partial<ProjectResult> = {}): ProjectResult => ({ kind, label: kind, state: "passed", status: "succeeded", detail: "", job, createdAt: "2026-12-22T10:00:00Z", completedAt: "2026-12-22T10:01:00Z", ...patch });
const files = (...names: string[]) => names.map(name => ({ name, path: `runs/x/${name}`, mediaType: "text/plain" }));

describe("a stage is about the run that counts", () => {
  it("Simulate takes the simulation of the open kind of project, Build and Review the chip build", () => {
    const results = [result("simulation", "sim-3"), result("analog_simulation", "ana-1"), result("asic_flow", "asic-2")];
    expect(stageRun("simulate", results, "digital")?.job).toBe("sim-3");
    expect(stageRun("simulate", results, "analog")?.job).toBe("ana-1");
    expect(stageRun("build", results, "digital")?.job).toBe("asic-2");
    expect(stageRun("review", results, "digital")?.job).toBe("asic-2");
    expect(stageRun("write", results, "digital")).toBeNull();
  });
  it("of a layout project it is the one that ended last", () => {
    const results = [result("layout_verification", "lay-1"), result("rc_transient", "rc-1", { completedAt: "2026-12-22T11:00:00Z" })];
    expect(stageRun("simulate", results, "layout")?.job).toBe("rc-1");
  });
  it("nothing to show gives nothing: no run, one at work, only a cancelled one", () => {
    expect(stageRun("simulate", [], "digital")).toBeNull();
    expect(stageRun("build", [result("asic_flow", "asic-1", { status: "running", state: "running" })], "digital")).toBeNull();
    expect(stageRun("build", [result("asic_flow", "asic-1", { status: "cancelled", state: "not_run" })], "digital")).toBeNull();
  });
});

describe("what a run shows first", () => {
  const shown = (kind: string, status: string, ...names: string[]) => mainOutput({ kind, status, artifacts: files(...names) } as unknown as Job)?.name;
  it("is its waveform, its layout or its drawing", () => {
    expect(shown("simulation", "failed", "run.log", "top.view.vcd", "top.vcd")).toBe("top.vcd");
    expect(shown("analog_simulation", "succeeded", "out.txt", "waveforms.csv")).toBe("waveforms.csv");
    expect(shown("layout_verification", "succeeded", "drc.txt", "cell.gds")).toBe("cell.gds");
    expect(shown("asic_flow", "succeeded", "metrics.json", "chip.gds")).toBe("chip.gds");
    expect(shown("asic_flow", "failed", "metrics.json")).toBeUndefined();
  });
});

describe("an output of a run before the one that counts", () => {
  const job = (id: string, patch: Partial<Job> = {}) => ({ id, kind: "simulation", createdAt: "2026-12-22T09:00:00Z", ...patch }) as Job;
  it("is named so; the current one, a newer one and one of an experiment are not", () => {
    const results = [result("simulation", "sim-3")];
    expect(isEarlierRun(job("sim-1"), results)).toBe(true);
    expect(isEarlierRun(job("sim-3"), results)).toBe(false);
    expect(isEarlierRun(job("sim-4", { createdAt: "2026-12-22T10:05:00Z" }), results)).toBe(false);
    expect(isEarlierRun(job("sim-0", { experiment: { id: "e", candidate: "c" } as never }), results)).toBe(false);
    expect(isEarlierRun(job("sim-1"), [])).toBe(false);
  });
  it("a digital check is compared with the newest run of the same check, not with another check of the row", () => {
    const row = { ...result("digital_verification", "formal-3"), parts: [{ mode: "cdc", label: "Clocks", state: "passed", detail: "", job: "cdc-1" }, { mode: "formal", label: "Formal", state: "passed", detail: "", job: "formal-3" }] } as never;
    const check = (id: string) => job(id, { kind: "digital_verification" });
    expect(isEarlierRun(check("cdc-1"), [row])).toBe(false);
    expect(isEarlierRun(check("formal-2"), [row])).toBe(true);
  });
});
