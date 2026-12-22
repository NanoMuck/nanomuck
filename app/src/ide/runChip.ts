import type { ResultState } from "../types";
import type { ChipStatus } from "../ui/Chip";
import { FINISHED, resultWord } from "./resultWords";

/**
 * How a saved run reads on a kit chip. Honest status: an ASIC flow run that finished but whose checks did not accept
 * it (or that carries no build evidence) never shows as passed, and an exit code alone is no verdict on any other run:
 * without the service's answer (`state`) it only finished.
 */
export function runChip(run: { status: string; kind?: string; accepted?: boolean | null; progress?: number; state?: ResultState; checked?: boolean }): { status: ChipStatus; label: string } {
  const asic = run.kind === "asic_flow";
  switch (run.status) {
    case "running": return { status: "running", label: run.progress ? `Running · ${Math.round(run.progress * 100)}%` : "Running" };
    case "queued": return { status: "not-run", label: "Queued" };
    case "failed": return { status: "failed", label: "Failed" };
    case "cancelled": return { status: "not-run", label: "Cancelled" };
    case "succeeded":
      if (!asic) return run.state ? resultWord({ state: run.state, checked: run.checked }) : FINISHED;
      return run.accepted ? { status: "passed", label: "Accepted" } : { status: "needs-review", label: "Finished, not accepted" };
    default: return { status: "not-run", label: run.status ? run.status.charAt(0).toUpperCase() + run.status.slice(1) : "Unknown" };
  }
}
