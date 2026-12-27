import { LAYOUT_RUNS } from "./layoutRuns";
import { formatWhen, whenTitle } from "./dates";
import type { Job } from "../types";
/** The exact instant the service's run names end with: "11 Oct 2026, 07:30:00 UTC". `whenTitle` writes "5 Oct". */
const UTC_STAMP = /\b\d{1,2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4}, \d{2}:\d{2}:\d{2} UTC\b/;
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
const KINDS: Record<string, string> = { simulation: "RTL simulation", asic_flow: "ASIC build", analog_simulation: "SPICE simulation", layout_verification: LAYOUT_RUNS.verification.name, rtl_lint: "RTL lint", digital_verification: "Digital verification", characterization: "CACE characterization", monte_carlo: "Monte Carlo", conditions: "Test hot, cold, slow, fast", rc_transient: LAYOUT_RUNS.rc.name, post_layout_simulation: LAYOUT_RUNS.transient.name, tapeout_signoff: "Target checks", microfabrication: "Exploratory mask review export" };
/** The digital checks of one kind, by the start of their run's id: the names of their cards too (`run_names.py` has the same four). */
export const CHECK_NAMES = { formal: "Formal checks", equivalence: "Reference equivalence", cdc: "Clock / reset review", constraints: "Draft constraints" } as const;
const kindName = (kind: string, id?: string) => (kind === "digital_verification" && CHECK_NAMES[(id ?? "").split("-")[0] as keyof typeof CHECK_NAMES]) || (KINDS[kind] ?? kind.replaceAll("_", " "));
const ANALYSES: Record<string, string> = { ac: "AC", dc: "DC", transient: "Transient", op: "Operating point" };
type Tested = { /** The test of a simulation; it has a name in a project that names its tests. */ test?: Job["test"] };
type Recorded = Tested & { id?: string; kind: string; benchId?: string | null; runOptions?: object | null; artifacts?: readonly { name: string }[] };
const recorded = (run: Recorded, name: "analysis" | "circuit" | "corner"): string | null => {
  const value = (run.runOptions as Record<string, unknown> | null | undefined)?.[name];
  return typeof value === "string" && value ? value : null;
};
/** The analysis of a circuit run. A run that did not record it is known as AC by its phase file, else it is null. */
export const runAnalysis = (run: Recorded): string | null => recorded(run, "analysis") ?? (run.artifacts?.some(item => item.name === "phase.csv") ? "ac" : null);
/** What a run was: "AC, circuit.cir, ss" for a circuit, as far as it is recorded, else its kind. */
export function runWhat(run: Recorded): string {
  const analysis = runAnalysis(run);
  if (run.test?.name) return ofTest(run, kindName(run.kind, run.id));
  return [ANALYSES[analysis ?? ""] ?? kindName(run.kind, run.id), recorded(run, "circuit") ?? run.benchId?.split(/[\\/]/).at(-1), recorded(run, "corner")].filter(Boolean).join(", ");
}
/** A run with its test, as the service names it: "RTL simulation / Reset". */
const ofTest = ({ test }: Tested, label: string) => test?.name ? `${label} / ${test.name.slice(0, 40)}` : label;
/** Display metadata never replaces the stable run ID used by APIs or artifact paths. */
export function runName(run: Tested & { id?: string; runName?: string | null; projectName?: string; kind: string; createdAt?: string; label?: string }): string {
  if (run.runName?.trim()) return run.runName;
  const stamp = formatWhen(run.createdAt) || "Undated run";
  return `${run.projectName ?? "Project"} · ${run.label ?? ofTest(run, kindName(run.kind, run.id))} · ${stamp}`;
}
/** What the service writes between the project's name and the date of a run it named itself ("ASIC build / alu"), and that date.
 * Null for a name that a person gave. */
function madeName(run: { runName?: string | null }): { label: string; stamp: string } | null {
  const parts = (run.runName ?? "").trim().split(" · "), stamp = parts.at(-1)!;
  return parts.length > 2 && (UTC_STAMP.test(stamp) || stamp === "Undated run") ? { label: parts.slice(1, -1).join(" · "), stamp } : null;
}
type Named = Recorded & { runName?: string | null; createdAt?: string | null };
/** The headings of a project's runs, in their order: what each was, without the project's name, and when it ran. Runs of one name
 * and one minute show the seconds. A name that a person gave stays. */
export function runHeadings(runs: readonly Named[]): { title: string; when: string }[] {
  const heading = (run: Named) => {
    const made = madeName(run), title = made && made.label !== kindName(run.kind) ? made.label : (!made && run.runName?.trim()) || runWhat(run);
    return `${title}\n${made && UTC_STAMP.test(made.stamp) ? made.stamp : whenTitle(run.createdAt) ?? ""}`;
  };
  return runChoices(runs, heading, () => "").map(text => { const at = text.lastIndexOf("\n"); return { title: text.slice(0, at), when: text.slice(at + 1) }; });
}
const SPEED: Record<string, string> = { ss: "slow", slow: "slow", tt: "typical", typ: "typical", ff: "fast", fast: "fast" };
const WIRES: Record<string, string> = { min: "fast wires", nom: "typical wires", max: "slow wires" };
/** A timing case in words: the folder "max_ss_125C_4v50" is "hot and slow, 125 °C, 4.5 V, slow wires". Null for a folder that is named another way. */
export function cornerWords(folder: string): string | null {
  const text = folder.toLowerCase(), found = /^(min|nom|max)_(ss|tt|ff|slow|typ|fast)_/.exec(text);
  const heat = /_([nm]?)(\d+)c(?=_|$)/.exec(text), volts = /_(\d+)[vp](\d+)v?(?=_|$)/.exec(text);
  if (!found || !heat || !volts) return null;
  const degrees = Number(heat[2]) * (heat[1] ? -1 : 1), warmth = degrees >= 85 ? "hot and " : degrees <= 0 ? "cold and " : "";
  return `${warmth}${SPEED[found[2]!]}, ${degrees} °C, ${Number(`${volts[1]}.${volts[2]}`)} V, ${WIRES[found[1]!]}`;
}
const TIMING: Record<string, string> = { pre: "Timing before layout", mid: "Timing during layout", post: "Timing after layout" };
/** What lies in a folder of a run, when its name says a timing case; else null. */
export function folderWords(folder: string): string | null {
  const parts = folder.split("/"), corner = cornerWords(parts.at(-1)!);
  const step = TIMING[/-sta(pre|mid|post)pnr/.exec(parts.at(-2) ?? "")?.[1] ?? ""];
  return corner && (step ? `${step}: ${corner}` : corner);
}
