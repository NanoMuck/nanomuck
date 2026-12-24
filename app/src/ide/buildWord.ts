import type { Job } from "../types";
import { slackSize } from "./clockPeriod";
import { plural } from "./diagnostics";

/** What an accepted build missed in the cases that it only analyses. A number that is null was not missed. */
export interface Missed { setupNs: number | null; holdNs: number | null; slewPins: number | null; capPins: number | null }

const WORST = /violate, worst (-[\d.]+) ns at /, PADS = /(\d+) pad-ring pin\(s\)/;

/**
 * Null for a build that missed nothing, and for one that was not accepted: those keep their word. The service has the same rule for the
 * Overview and the list of runs (corner_table.py). Pins of pads do not count: the limit is made for the cells inside the chip.
 */
export function missedBy(job: Partial<Pick<Job, "status" | "buildEvidence">> | null | undefined): Missed | null {
  const evidence = job?.buildEvidence;
  if (job?.status !== "succeeded" || !evidence?.accepted) return null;
  const open = (id: string) => evidence.checks.find(check => check.id === id && check.status === "review");
  const slack = (id: string) => { const found = WORST.exec(open(id)?.detail ?? ""); return found ? Number(found[1]) : null; };
  // The value counts all pins. The words name those of pads, also in the record of an older build.
  const pins = (id: string) => { const check = open(id), core = Math.trunc(check?.value ?? 0) - Number(PADS.exec(check?.detail ?? "")?.[1] ?? 0); return core > 0 ? core : null; };
  const missed = { setupNs: slack("setup"), holdNs: slack("hold"), slewPins: pins("max_slew"), capPins: pins("max_cap") };
  return Object.values(missed).some(value => value !== null) ? missed : null;
}

/** "setup 2.9 ns too late, slew over the limit at 94 pins". */
export function missedWords({ setupNs, holdNs, slewPins, capPins }: Missed): string {
  return [setupNs !== null && `setup ${slackSize(setupNs)} too late`, holdNs !== null && `hold ${slackSize(holdNs)} too early`,
    slewPins !== null && `slew over the limit at ${plural(slewPins, "pin", "pins")}`, capPins !== null && `capacitance over the limit at ${plural(capPins, "pin", "pins")}`].filter(Boolean).join(", ");
}

/** What the word of a saved build is made of (runChip). */
export const built = (job: Pick<Job, "status" | "buildEvidence">) => ({ accepted: job.buildEvidence?.accepted, missed: missedBy(job) !== null });
