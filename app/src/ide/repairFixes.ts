import type { Problem } from "../types";
import type { ProblemFix } from "./problemFixes";

/** How far below the limit the repair after routing aims, for each check. */
const MARGINS: Record<string, string> = { max_slew: "GRT_DESIGN_REPAIR_MAX_SLEW_PCT", max_cap: "GRT_DESIGN_REPAIR_MAX_CAP_PCT" };
const SHOW: ProblemFix = { kind: "command", command: "tools.timing", label: "Show the wires", title: "Lists the wires over the limit in Characterization & signoff: what drives each one, how many inputs it has, and what changed since the build before." };
const INPUTS: ProblemFix = { kind: "parameter", name: "MAX_FANOUT_CONSTRAINT", label: "Allow more inputs", title: "Opens MAX_FANOUT_CONSTRAINT under Key parameters: how many inputs one signal may drive. Build again afterwards." };

/**
 * The fixes of a finding about slow wires or a late path, for a build whose repairs are known (daemon/nanomuckd/repair_advice.py). A
 * repair that was on in this build is not offered again. Every other finding keeps its fixes.
 */
export function knownRepairs(problem: Partial<Pick<Problem, "check" | "tried" | "wires" | "inputs" | "margin">>, fixes: ProblemFix[], sdc?: string): ProblemFix[] {
  const tried = problem.tried ?? [], margin = MARGINS[problem.check ?? ""], left = fixes.filter(fix => fix.kind !== "parameter" || !tried.includes(fix.name));
  const wires = margin && problem.wires ? [SHOW] : [];
  const inputs: ProblemFix[] = problem.inputs === "setting" ? [INPUTS] : problem.inputs === "file" && sdc
    ? [{ kind: "command", command: "open.file", file: sdc, label: "Open the timing file", title: `Opens ${sdc}. Change the number behind set_max_fanout and build again.` }] : [];
  // The service names more inputs where they come first (repair_advice.py): for a late path, and for wires behind gates that only share a signal. The rest is for what stays.
  if (margin && inputs.length) return [...inputs, ...wires, ...left];
  if (!margin || left.length === fixes.length) return [...left, ...wires, ...inputs];
  if (!problem.margin) return [...wires, ...left]; // every number was tried
  return [...wires, ...left, { kind: "parameter", name: margin, label: `Try a repair margin of ${problem.margin}`, title: `Opens ${margin} under Key parameters. Write ${problem.margin} there and build again. It can help or harm: ${wires.length ? "Show the wires compares the new build with this one." : "compare the finding of the new build with this one."}` }];
}
