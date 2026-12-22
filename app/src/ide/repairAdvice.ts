import type { Problem, ProjectRun } from "../types";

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
export interface RepairAdvice { title: string; investigate: string; parameters: string; verify: string; section: string }
const ADVICE: Record<string, RepairAdvice> = {
  max_slew: { title: "Reduce overloaded signal paths", investigate: "Inspect the exact pin, corner, driver and fanout in the saved timing report. Separate core pins from off-chip pad loads.", parameters: "ASIC → Advanced LibreLane variables: inspect supported post-route repair, placement density and transition budgets. Do not loosen limits simply to make a badge green.", verify: "After an intentional repair, compare a new run's worst transition and violation counts at the required corners. Passing setup timing alone does not resolve slew.", section: "asic" },
  max_cap: { title: "Reduce capacitive loading", investigate: "Inspect the worst nets and clock-tree leaf loads. Check routing length, sink count and library capacitance limits.", parameters: "ASIC → Advanced LibreLane variables: review supported clock-tree fanout, buffering and design-repair controls. Inspect macro placement before changing budgets.", verify: "Compare capacitance, slew, setup and hold together after repair. A stronger driver or extra buffer can trade area and power for better loading.", section: "asic" },
  cdc: { title: "Review reset release and crossings", investigate: "Follow each reported crossing or asynchronous reset to its source. A reset synchronizer's first stage may be intentional; confirm the full release chain and protocol.", parameters: "Digital verification: record actual input clock domains. RTL synchronizer/protocol changes require design review; settings alone cannot prove metastability safety.", verify: "Run structural review plus relevant simulation/formal checks after changes. Review physical timing constraints separately; this is not qualified CDC signoff.", section: "digitalVerification" },
  setup: { title: "Repair late data paths", investigate: "Inspect startpoint, endpoint and the worst corner. Confirm clocks and I/O budgets describe the real interface.", parameters: "ASIC clock/SDC and supported timing-repair controls. Improve the data path or placement; changing clock period changes requirements, not the existing silicon result.", verify: "Recheck setup and hold across required corners; retain the previous report for comparison.", section: "asic" },
  hold: { title: "Repair early data paths", investigate: "Inspect the short path and clock skew in the reported corner.", parameters: "Supported hold-repair controls and clock-tree settings. Do not invent false paths to suppress a real failure.", verify: "Review hold and setup after the new implementation; inserted delay can affect both.", section: "asic" },
};
export function repairAdvice(problem: Problem): RepairAdvice {
  const known = problem.check ? ADVICE[problem.check] : undefined;
  if (known) return known;
  if (/SRAM.*(outside|overlap)|macro.*(outside|overlap)/i.test(problem.message)) return {
    title: "Validate macro placement against the selected slot", investigate: "Compare instance names, orientation and full macro bounds with the current target's core area. Check whether this finding came from an older slot configuration.",
    parameters: "Fabrication target → SRAM macro placements. Use the target planner's geometry checks; confirm spacing, routing channels and power-grid requirements too.",
    verify: "Validate current target settings before another physical build. A passed geometry check is only a placement preflight, not routed DRC/LVS signoff.", section: "target",
  };
  return { title: "Inspect the reported evidence", investigate: problem.hint ?? "Open the source report and identify the tool, run, stage and failing requirement.", parameters: "Inspect the relevant project configuration; keep assumptions and overrides explicit.", verify: "Only rerun the affected checks after an intentional change. Keep historical failures available for comparison.", section: problem.source === "design" ? "design" : "asic" };
}
