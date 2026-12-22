// Pure helpers of "Open evidence" (daemon/nanomuckd/run_evidence.py, docs/user-guide/OPEN_EVIDENCE.md): which
// finding to ask for, and the words the evidence header says. The daemon decides what is evidence and which line
// is named; nothing here guesses either.

import type { EvidenceSelector, JobArtifact, Problem, RunEvidence, RunFinding } from "../types";
import type { PipelineStage } from "./pipeline";
import type { ChipStatus } from "../ui/Chip";

/** The sentence shown when a report opened but no line of it is tied to the finding. Fixed wording. */
export const LINE_NOT_IDENTIFIED = "Opened the report; the exact line could not be identified reliably.";
/** The header's clock row when the run recorded no clock constraint. Fixed wording. */
export const CLOCK_NOT_RECORDED = "Clock constraint: not recorded";
/** The placeholder tab for a finding whose report is not in the saved run: it shows the header alone. */
export const EVIDENCE_ONLY = "application/x-nanomuck-evidence";

/** The record's words for a check or finding, drawn as the kit's chip: icon, colour and word. */
export function checkChip(status: string): { status: ChipStatus; label?: string } {
  if (status === "passed") return { status: "passed" };
  if (status === "failed") return { status: "failed" };
  if (status === "review") return { status: "needs-review" };
  if (status === "missing") return { status: "needs-review", label: "Missing" };
  if (status === "not_performed") return { status: "not-run", label: "Not performed" };
  return { status: "not-run", label: status.replaceAll("_", " ") };
}

/** The build check of a Problems row, else the first finding of its run (the daemon picks it). */
export function problemSelector(problem: Pick<Problem, "check">): EvidenceSelector {
  return problem.check ? { check: problem.check } : {};
}

export function findingSelector(finding: Pick<RunFinding, "kind" | "id">): EvidenceSelector {
  return finding.kind === "check" ? { check: finding.id } : finding.kind === "step" ? { step: finding.id } : {};
}

/** The finding a failed pipeline stage stands for: the check that blocked it, else the step that did not finish. */
export function stageSelector(stage: Pick<PipelineStage, "checks" | "steps">): EvidenceSelector {
  const check = stage.checks.find(item => item.id && item.required && (item.status === "failed" || item.status === "missing"));
  if (check?.id) return { check: check.id };
  const step = stage.steps.find(item => item.state === "failed")?.directory.split("/").at(-1);
  return step ? { step } : {};
}

/** A problem that evidence can be asked for: a build finding of a run that has ended ("early-…" is one of a running build). */
export function hasEvidence(problem: Pick<Problem, "source" | "job"> & { id?: string }): boolean {
  return problem.source === "build" && Boolean(problem.job) && !problem.id?.startsWith("early-");
}

/** The tab artifact of an evidence answer: its report, or the placeholder when no report was saved. */
export function evidenceArtifact(evidence: RunEvidence): JobArtifact {
  const report = evidence.report;
  if (report?.exists) return { name: report.name, path: report.path, mediaType: report.mediaType };
  return { name: `Evidence · ${evidence.finding.label}`, path: `evidence:${evidence.finding.kind}:${evidence.finding.id}`, mediaType: EVIDENCE_ONLY };
}

/** "Timing & power analysis · Setup timing (step Checker.SetupViolations)". */
export function failingLine(evidence: RunEvidence): string {
  const step = evidence.step ? ` (step ${evidence.step.id ?? evidence.step.name})` : "";
  return `${evidence.stageLabel ?? "Stage not recorded"} · ${evidence.finding.label}${step}`;
}

/** What the header says about the line, in one sentence. */
export function lineNotice(evidence: RunEvidence): string {
  const { report, line } = evidence;
  if (!report?.exists) return "No saved report belongs to this finding.";
  if (line.confidence === "exact" && line.number !== null) return `Highlighted line ${line.number} of ${report.name}.`;
  return LINE_NOT_IDENTIFIED;
}

/** Why that line (the rule that matched) or why none: the daemon's own words, shown under the sentence. */
export function lineWhy(evidence: RunEvidence): string | null {
  const { line } = evidence;
  return (line.confidence === "exact" ? line.how : line.reason) ?? null;
}

/** The clock row: the constraint as the run used it, or the fixed "not recorded" sentence. Null when the finding is not about timing. */
export function clockRow(evidence: RunEvidence): { recorded: boolean; text: string; where: string | null } | null {
  if (!evidence.constraintRelevant) return null;
  const clock = evidence.constraint;
  if (!clock) return { recorded: false, text: CLOCK_NOT_RECORDED, where: null };
  const file = clock.file.split("/").at(-1) ?? clock.file;
  const where = clock.source === "sdc"
    ? `from the constraints file ${file}${clock.line ? `, line ${clock.line}` : ""}, as this run was built`
    : "from the clock setting this run was built with (no constraints file was recorded)";
  const period = clock.periodNs !== null ? `${clock.periodNs} ns clock` : "clock period not a plain number";
  return { recorded: true, text: clock.text, where: `${period}, ${where}` };
}
