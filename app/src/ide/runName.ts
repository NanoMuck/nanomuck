import { LAYOUT_RUNS } from "./layoutRuns";
import { formatWhen } from "./dates";
/** The exact instant the service's run names end with: "11 Oct 2026, 07:30:00 UTC". */
const UTC_STAMP = /\b\d{2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4}, \d{2}:\d{2}:\d{2} UTC\b/;
/** A run's name for a list: that instant in the one date form ("11 Oct 13:00"). Keep the full name for the tooltip.
 * `seconds` keeps the instant's seconds ("11 Oct 13:00:07"), for two runs of one minute. */
export function shortRunName(name: string, seconds = false): string {
  return name.replace(UTC_STAMP, stamp => {
    const when = formatWhen(stamp.replace(",", ""));
    return when ? `${when}${seconds ? stamp.slice(-7, -4) : ""}` : stamp;
  });
}
/** The texts of one list of run choices: the short name and what follows it. Choices that would read alike show the seconds. */
export function runChoices<T>(runs: readonly T[], name: (run: T) => string, rest: (run: T) => string): string[] {
  const short = runs.map(run => `${shortRunName(name(run))}${rest(run)}`);
  const count = new Map<string, number>();
  for (const text of short) count.set(text, (count.get(text) ?? 0) + 1);
  return runs.map((run, i) => (count.get(short[i]!)! > 1 ? `${shortRunName(name(run), true)}${rest(run)}` : short[i]!));
}
/** The folder inside its run that an output came from ("55-openroad-stapostpnr/max_ss_100C_1v60"), to tell files of one name
 * apart: step and corner. The run's own folders are left out, so it is empty for a file at the top of a run. */
export function outputFolder(path: string): string {
  return path.replace(/\\/g, "/").replace(/^(\.wafersmith\/runs\/[^/]+|live)\//, "").replace(/^design\/runs\/[^/]+\//, "")
    .split("/").slice(0, -1).join("/");
}
/** Display metadata never replaces the stable run ID used by APIs or artifact paths. */
export function runName(run: { runName?: string | null; projectName?: string; kind: string; createdAt?: string; label?: string }): string {
  if (run.runName?.trim()) return run.runName;
  const labels: Record<string, string> = { simulation: "RTL simulation", asic_flow: "ASIC build", analog_simulation: "SPICE simulation", layout_verification: LAYOUT_RUNS.verification.name, rtl_lint: "RTL lint", digital_verification: "Digital verification", characterization: "CACE characterization", monte_carlo: "Monte Carlo", rc_transient: LAYOUT_RUNS.rc.name, post_layout_simulation: LAYOUT_RUNS.transient.name, tapeout_signoff: "Target checks", microfabrication: "Exploratory mask review export" };
  const stamp = formatWhen(run.createdAt) || "Undated run";
  return `${run.projectName ?? "Project"} · ${run.label ?? labels[run.kind] ?? run.kind.replaceAll("_", " ")} · ${stamp}`;
}
