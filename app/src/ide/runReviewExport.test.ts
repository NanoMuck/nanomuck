import { describe, expect, it } from "vitest";
import type { Job, RunFindings } from "../types";
import { csvField, redactReviewText, reviewCsv, reviewExport } from "./runReviewExport";

const job: Job = { id: "custom-run", kind: "asic_flow", projectRoot: "C:\\private\\chip", projectName: "Test", status: "succeeded", stage: "complete", progress: 1, createdAt: "2026-10-11", startedAt: null, completedAt: null, toolVersions: { tool: "1.2" }, commands: [], logs: [], artifacts: [], stages: [], metrics: null, generatedConfig: null, error: null, errorDetails: null };
const findings: RunFindings = { jobId: job.id, status: "succeeded", checks: [], events: [{ severity: "warning", message: "C:\\private\\chip\\foo: token=abcd WARNING", path: "runs/foo.log", step: "07-tool", line: 3, occurrences: 2 }], snapshots: [{ step: "07-tool", path: "runs/state.json", metrics: { arbitrary__metric: 9 } }], markers: [], reports: [], coverage: { logsScanned: 1, limitedFiles: ["big.log truncated"], note: "Not signoff" } };

describe("recorded findings exports", () => {
  it("retains run provenance, arbitrary metrics and coverage without mutation", () => {
    const report = reviewExport(job, findings, { redact: true, generatedAt: "fixed" });
    expect(report.run.id).toBe(job.id);
    expect(report.run.toolVersions).toEqual({ tool: "1.2" });
    expect(report.findings.snapshots[0].metrics.arbitrary__metric).toBe(9);
    expect(report.findings.coverage.limitedFiles).toEqual(["big.log truncated"]);
    expect(report.findings.events[0].message).toContain("<project>");
    expect(report.findings.events[0].message).not.toContain("abcd");
    expect(findings.events[0].message).toContain("abcd");
    expect(JSON.stringify(report)).not.toContain('projectRoot');
  });
  it("includes all indexed rows and scan warnings in CSV", () => {
    const csv = reviewCsv(job, findings, { redact: true, generatedAt: "fixed" });
    expect(csv).toContain('"custom-run"');
    expect(csv).toContain('"arbitrary__metric"');
    expect(csv).toContain('"big.log truncated"');
    expect(csv).toContain('"07-tool"');
    expect(csv).toContain('"Tool versions and timestamps');
  });
  it("quotes commas, quotes and newlines and prevents formula execution", () => {
    expect(csvField('=HYPERLINK("url")')).toBe('"\'=HYPERLINK(""url"")"');
    expect(csvField("\t+cmd")).toBe('"\'\t+cmd"');
    expect(csvField('a,b\nc')).toBe('"a,b\nc"');
    expect(csvField(9)).toBe('"9"');
  });
  it("never exports a different run's evidence", () => {
    expect(() => reviewExport(job, { ...findings, jobId: "other" }, { redact: false })).toThrow("identity mismatch");
  });
  it("redacts home paths and bearer tokens but keeps relative report paths", () => {
    expect(redactReviewText("/home/alice/file token=hello Bearer ab.cd", "")).toBe("<home>/file token=<redacted> Bearer <redacted>");
    expect(redactReviewText("runs/tool/report.rpt", "")).toBe("runs/tool/report.rpt");
    expect(reviewExport(job, findings, { redact: false }).findings.events[0].message).toContain("abcd");
  });
});
