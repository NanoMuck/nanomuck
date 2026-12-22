import { expect, it } from "vitest";
import type { JobArtifact, ProjectRun } from "../types";
import { buildDatabase, buildLayout, newestChip } from "./buildOutput";

const artifact = (name: string): JobArtifact => ({ name, path: `.wafersmith/runs/asic-1/${name}`, mediaType: "application/octet-stream" });
const run = (id: string, createdAt: string, change: Partial<ProjectRun> = {}): ProjectRun => ({ id, createdAt, kind: "asic_flow", label: "Chip build", status: "succeeded", ...change });

it("finds the layout and the database that a build recorded", () => {
  const artifacts = [artifact("metrics.json"), artifact("chip_top.gds"), artifact("chip_top.odb")];
  expect(buildLayout({ artifacts })?.name).toBe("chip_top.gds");
  expect(buildDatabase({ artifacts })?.name).toBe("chip_top.odb");
  expect(buildDatabase({ artifacts: [artifact("chip_top.gds")] })).toBeUndefined();
});

it("takes the newest accepted chip, else the newest finished one", () => {
  const accepted = run("asic-2", "2026-12-20T10:00:00Z", { accepted: true }), later = run("asic-3", "2026-12-21T10:00:00Z", { accepted: false });
  expect(newestChip([run("asic-1", "2026-12-19T10:00:00Z", { accepted: true }), accepted, later])?.id).toBe("asic-2");
  expect(newestChip([run("asic-1", "2026-12-19T10:00:00Z"), later])?.id).toBe("asic-3");
});

it("takes no block, no part of a build, no experiment and nothing that failed for the chip", () => {
  const at = "2026-12-21T10:00:00Z";
  expect(newestChip([run("a", at, { block: "adder", accepted: true }), run("b", at, { partial: true }), run("c", at, { experiment: { id: "e" } as unknown as ProjectRun["experiment"] }),
    run("d", at, { status: "failed" }), run("e", at, { kind: "rtl_sim" })])).toBeUndefined();
  expect(newestChip(undefined)).toBeUndefined();
});
