import type { ProofEnding, ResultState } from "../types";
import type { ChipStatus } from "../ui/Chip";
import { FINISHED, resultWord } from "./resultWords";

/**
 * How a saved run reads on a kit chip. Honest status: an ASIC flow run that finished but whose checks did not accept
 * it (or that carries no build evidence) never shows as passed, and an exit code alone is no verdict on any other run:
 * without the service's answer (`state`) it only finished. An accepted build that `missed` a limit in a case that is only analysed is completed: "Accepted" would read as if nothing was found.
 */
export function runChip(run: { status: string; kind?: string; accepted?: boolean | null; missed?: boolean; progress?: number; state?: ResultState; checked?: boolean; ending?: ProofEnding }): { status: ChipStatus; label: string } {
  const asic = run.kind === "asic_flow";
  switch (run.status) {
    case "running": return { status: "running", label: run.progress ? `Running · ${Math.round(run.progress * 100)}%` : "Running" };
    case "queued": return { status: "not-run", label: "Queued" };
    case "failed": return resultWord({ state: "failed", ending: run.ending });
    case "cancelled": return { status: "not-run", label: "Cancelled" };
    case "succeeded":
      if (!asic) return run.state ? resultWord({ state: run.state, checked: run.checked, kind: run.kind }) : FINISHED;
      if (run.accepted && run.missed) return { status: "needs-review", label: "Completed" };
      return run.accepted ? { status: "passed", label: "Accepted" } : { status: "needs-review", label: "Finished, not accepted" };
    default: return { status: "not-run", label: run.status ? run.status.charAt(0).toUpperCase() + run.status.slice(1) : "Unknown" };
  }
}
