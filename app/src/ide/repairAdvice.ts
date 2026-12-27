import type { Problem, ProjectRun } from "../types";
import { hasEvidence } from "./evidence";
import type { ProblemFix } from "./problemFixes";

/** New daemons provide scope; older installations can infer it only from recorded run dates. */
export function findingScope(problem: Problem, runs: ProjectRun[]): "current" | "historical" {
  if (problem.scope) return problem.scope;
  const run = runs.find(item => item.id === problem.job);
  const full = runs.filter(item => item.kind === "asic_flow" && !item.partial && !item.block)
    .sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
  if (run?.kind === "asic_flow" && !run.partial && !run.block && run.createdAt && full[0]?.createdAt
      && run.createdAt < full[0].createdAt) return "historical";
  return "current";
}
/** One step of a repair: a sentence, and the button that does it. */
export interface RepairStep { text: string; fix?: ProblemFix | "evidence" | "build" }
/** The settings for a finding that no check names. */
const PLACES: ProblemFix = { kind: "settings", section: "target", label: "Open macro placement", title: "Opens the places of the memory blocks in the settings of the target." };
const CLOCKS: ProblemFix = { kind: "settings", section: "digitalVerification", field: "digitalVerification.cdc.inputDomains", label: "Open clock settings", title: "Says which input belongs to which clock. It does not change the design." };
/** What to do about a finding, in order: look at it, change what causes it, build again. The buttons are the ones of the Problems list, and what the
 * service says about the check (`hint`) is the sentence: neither is written a second time here. */
export function repairSteps(problem: Problem, fixes: readonly ProblemFix[]): RepairStep[] {
  const look = fixes.find(fix => fix.kind === "locate" || fix.kind === "recheck");
  const change = [...fixes.filter(fix => fix !== look), ...(fixes.length ? [] : /SRAM.*(outside|overlap)|macro.*(outside|overlap)/i.test(problem.message) ? [PLACES] : problem.check === "cdc" ? [CLOCKS] : [])];
  const again = problem.source === "build" && Boolean(problem.job) && change.some(fix => fix.kind !== "recheck" && fix.kind !== "locate");
  return [
    ...(look ? [{ text: look.title, fix: look }] : hasEvidence(problem) ? [{ text: "See the place in the report of the tool.", fix: "evidence" as const }] : []),
    ...(problem.hint || change.length ? [{ text: problem.hint ?? change[0]!.title, ...(change[0] ? { fix: change[0] } : {}) }] : []),
    ...change.slice(1).map(fix => ({ text: fix.title, fix })),
    ...(again ? [{ text: "Build again. Then compare the two builds: the earlier one stays.", fix: "build" as const }] : []),
  ];
}
/** The finding as a heading: its first sentence, and the rest below it. */
export function headingOf(message: string): { heading: string; rest: string } {
  const end = /[.:;](?=\s)/.exec(message);
  if (!end || end.index < 12 || end.index > 140) return message.length <= 160 ? { heading: message, rest: "" } : { heading: `${message.slice(0, 120).replace(/\s+\S*$/, "")}…`, rest: message };
  return { heading: message.slice(0, end.index), rest: message.slice(end.index + 1).trim() };
}
