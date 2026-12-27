import { expect, it } from "vitest";
import type { Problem, ProjectResult, ProofEnding, ResultState } from "../types";
import { nextStep, type NextProject } from "./nextStep";

/** The rows as the service gives them for each ending of a proof (tests/daemon/test_proof_words.py). */
const row = (kind: string, state: ResultState, extra: Partial<ProjectResult> = {}): ProjectResult => ({ kind, label: kind, state, detail: "", job: `${kind}-1`, status: "succeeded", ...extra });
const after = (ending: ProofEnding, state: ResultState, severity: Problem["severity"], built = false) => {
  const proof = { ending, status: "failed", job: "formal-1" };
  const project: NextProject = { domain: "digital", hasBench: true, hasAsic: false, hasDesign: true, target: "none", evidence: {},
    ...(built && { hasAsic: true }),
    results: [row("simulation", "passed"), row("rtl_lint", "passed"), row("digital_verification", state, { ...proof, parts: [{ mode: "formal", label: "Formal check", state, detail: "", ...proof }] }), ...(built ? [row("asic_flow", "passed")] : [])],
    problems: [{ id: "p", source: "simulation", severity, message: "Formal check: said so.", job: "formal-1", scope: "current", ...(ending === "not_decided" && { kind: "undecided" }) } as Problem] };
  return nextStep(project, [], { connected: true, simulator: true, builder: true });
};

it("a proof without an answer does not hold the next step back, and a broken rule does", () => {
  expect(after("not_decided", "review", "warning").label).toBe("Set up the chip build");
  expect(after("rule_broken", "failed", "error")).toMatchObject({ label: "Open failing check", command: "view.problems" });
});

it("behind a finished build a proof without an answer is a finding to review, before a factory is chosen", () => {
  expect(after("not_decided", "review", "warning", true)).toMatchObject({ state: "review-findings", label: "Review 1 finding", command: "view.problems" });
});
