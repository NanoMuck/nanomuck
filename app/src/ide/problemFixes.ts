import type { Job, Problem } from "../types";

/** What one press can do about a problem: check it again, list its places, or open the settings that change it. */
export type ProblemFix = { label: string; title: string } & ({ kind: "recheck" } | { kind: "locate" } | { kind: "settings"; section: string } | { kind: "parameter"; name: string } | { kind: "command"; command: string; file?: string } | { kind: "use-file"; file: string; useFor?: FileOffer["useFor"] });

type Settings = Extract<ProblemFix, { kind: "settings" }>;

const RECHECK: ProblemFix = { kind: "recheck", label: "Check the pad ring again", title: "Checks the pad ring on the real layout of this build and says for each finding whether it is a fault. A few minutes; nothing is built again." };
const LOCATE: ProblemFix = { kind: "locate", label: "Show locations", title: "Lists each finding with its layer, its cells and its place, and opens it in KLayout." };
const FINISHING: ProblemFix = { kind: "settings", section: "chip", label: "Open chip finishing", title: "Opens the seal ring and metal fill settings of this chip. Build again afterwards." };
const PINS: ProblemFix = { kind: "command", command: "tools.chip", label: "Open Chip & pads", title: "Shows the pins of the chip. The timing file needs their names with _pad at the end, such as clk_pad." };
/** What the service says about a file that holds a missing module: `design` when the chip needs it, `test` when only a test does. */
export interface FileOffer { useFile?: string | null; useFor?: "design" | "test" }
/** For a module that lies in a file of the project which no list names (daemon/nanomuckd/design_hierarchy.py). `useFor`: see withUsedFile (addFiles.ts). */
export const useFileFix = (file: string, useFor?: FileOffer["useFor"]): ProblemFix => ({ kind: "use-file", file, ...(useFor && { useFor }), label: `Use ${file}`, title: "Adds the file to the project's list of files. Nothing runs." });
/** The words with which the service says that a chip was built without the timing file (daemon/nanomuckd/constraints.py). */
const NOT_PINS = "does not name the pins of the chip";
const build = (label: string): Settings => ({ kind: "settings", section: "asic", label, title: "Opens the build settings that change this result. Build again afterwards." });

/** Opens one setting of the chip build in the ASIC flow panel, with the cursor in its field. `name`: one of PARAMETER_GROUPS (components/KeyParameters.tsx). */
const parameter = (label: string, name: string): ProblemFix => ({ kind: "parameter", name, label, title: `Opens ${name} under Key parameters. Build again afterwards.` });

/** The fixes of a build check, best first. A check without one keeps its hint and its evidence. */
export const CHECK_FIXES: Record<string, ProblemFix[]> = {
  magic_drc: [LOCATE], klayout_drc: [LOCATE], fill_drc: [LOCATE, FINISHING], illegal_overlap: [LOCATE], pad_rails: [],
  // A slower clock helps a path that is too slow, never one that is too fast.
  setup: [build("Change the clock"), parameter("Open timing repair", "RUN_POST_GRT_RESIZER_TIMING")], hold: [parameter("Open hold repair", "GRT_RESIZER_HOLD_SLACK_MARGIN")],
  max_slew: [parameter("Open repair switch", "RUN_POST_GRT_DESIGN_REPAIR")], max_cap: [parameter("Open repair switch", "RUN_POST_GRT_DESIGN_REPAIR")],
  route_drc: [parameter("Change density", "PL_TARGET_DENSITY_PCT")], antenna: [build("Change antenna repair")], ir_drop: [build("Change power straps")], power_grid: [build("Change power settings")],
  constraints: [{ kind: "command", command: "tools.sdc", label: "Create timing constraints", title: "Writes a commented file with a line for each port of your design, and uses it for the next build. The build you have is out of date then." }],
  density: [FINISHING, parameter("Change density", "PL_TARGET_DENSITY_PCT")], metal_fill: [FINISHING], seal_ring: [FINISHING],
  pad_orientation: [{ kind: "command", command: "tools.chip", label: "Open Chip & pads", title: "Opens the list of pads with their sides and order." }],
  // The report says where: these have Open evidence, and their hint says what to look for.
  lvs: [], xor: [], cdc: [], start_values: [], startup: [],
};
const RING = new Set(["magic_drc", "illegal_overlap", "pad_rails"]);
/** What the button says while the check runs. */
export const CHECKING = "Checking the pad ring… (about 5 minutes)";

/** What a check of a finished build came to, in one sentence. */
export function recheckResult(job: Pick<Job, "buildEvidence"> & Partial<Pick<Job, "errorDetails">>): string {
  const checks = job.buildEvidence?.checks ?? [], open = checks.filter(check => check.status !== "passed" && check.status !== "not_performed");
  // Every build has Magic's checks; only a chip has a pad ring, and with it the check of its rails.
  const ring = checks.some(check => check.id === "pad_rails") && !open.some(check => RING.has(check.id));
  const rest = open.length ? `Still open${ring ? " in this build" : ""}: ${open.map(check => check.label).join(", ")}. Problems says why, and what you can do.`
    : job.errorDetails?.errorCode?.startsWith("librelane-exit-") ? "No check that ran is open, but LibreLane ended this build with an error, so it stays not accepted." : "Every check of this build passed.";
  return ring ? `The pad ring is checked on the real layout: no fault. ${rest}` : `Checked again. ${rest}`;
}

/** `chip`: the project has its own pad ring, whose findings can be checked again without a build. `sdc`: its file with the timing constraints. `target`: the profile it is built for. */
export function fixesFor(problem: Pick<Problem, "check" | "job" | "scope" | "severity"> & Partial<Pick<Problem, "message">> & FileOffer, chip: boolean, sdc?: string, target?: string): ProblemFix[] {
  if (problem.useFile && problem.severity !== "info") return [useFileFix(problem.useFile, problem.useFor)];
  if (!problem.check || !problem.job || problem.severity === "info") return [];
  const fixes = problem.check === "constraints" && chip && sdc && problem.message?.includes(NOT_PINS) ? [PINS, { kind: "command", command: "open.file", file: sdc, label: "Open the constraints file", title: `Opens ${sdc}. Write every line with the names of the pins of the chip, remove the old names, and build again.` } satisfies ProblemFix]
    : problem.check === "constraints" && sdc ? [{ kind: "command", command: "open.file", file: sdc, label: "Open the constraints file", title: `Opens ${sdc}. Add a line for each port that the finding names, and build again.` } satisfies ProblemFix]
    : problem.check === "constraints" && target?.startsWith("wafer-space") ? [{ kind: "command", command: "tools.waferspace", label: "Open wafer.space settings", title: "The frame of wafer.space brings the timing rules of the whole chip. Its clock and its asynchronous inputs are set here." } satisfies ProblemFix]
    : problem.check === "constraints" && chip ? [build("Open the clock settings")] // NanoMuck writes the constraints of a chip from these
      : problem.check === "illegal_overlap" && !chip ? [] // only a chip build keeps the places of these
        : (CHECK_FIXES[problem.check] ?? []).filter(fix => chip || fix !== FINISHING);
  return chip && RING.has(problem.check) ? [RECHECK, ...fixes] : problem.scope === "historical" ? fixes.filter(fix => fix.kind === "locate") : fixes;
}
