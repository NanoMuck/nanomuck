import type { ProjectResult } from "../types";

/** The three runs of a layout project. Their names, what they do and what starts them stand here once. */
export type LayoutRun = "verification" | "transient" | "rc";
export interface LayoutRunText {
  kind: "layout_verification" | "post_layout_simulation" | "rc_transient";
  /** In results, menus and messages. */
  name: string;
  /** The short words of its tab and of its button. */
  tab: string; button: string;
  hint: string;
  /** The command that starts it. */
  command: string;
}
export const LAYOUT_RUNS: Record<LayoutRun, LayoutRunText> = {
  verification: { kind: "layout_verification", name: "Layout check (DRC, LVS)", tab: "DRC + LVS", button: "DRC + Extract + LVS", hint: "Checks the saved drawing against the rules of the process and against its circuit.", command: "run.primary" },
  transient: { kind: "post_layout_simulation", name: "Simulation with wire capacitance", tab: "C transient", button: "C transient", hint: "Simulates the circuit from the drawing, with the capacitance of its wires.", command: "run.layout-c" },
  rc: { kind: "rc_transient", name: "Simulation with wire resistance and capacitance", tab: "RC transient", button: "RC transient", hint: "Simulates the circuit from the drawing, with the capacitance and the resistance of its wires.", command: "run.layout-rc" },
};
export const LAYOUT_RUN_ORDER: readonly LayoutRun[] = ["verification", "transient", "rc"];

export const layoutRunOf = (kind: string): LayoutRun | undefined => LAYOUT_RUNS_BY_KIND[kind];
const LAYOUT_RUNS_BY_KIND: Record<string, LayoutRun | undefined> = Object.fromEntries(LAYOUT_RUN_ORDER.map(run => [LAYOUT_RUNS[run].kind, run]));

/**
 * The two simulations take the circuit from a drawing that has passed its check. The service accepts every saved check of the same
 * drawing, so what counts is the recorded result; the check of this session is known a moment earlier.
 */
export function layoutChecked(session: { status: string } | null, results: readonly ProjectResult[] | undefined): boolean {
  if (session) return session.status === "succeeded";
  return results?.find(result => result.kind === "layout_verification")?.state === "passed";
}
