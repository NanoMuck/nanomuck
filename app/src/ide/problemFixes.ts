import type { Job, Problem } from "../types";
import { knownRepairs } from "./repairFixes";
import type { StartPoint } from "./startQuestion";
import { isFurtherTest } from "./testList";

/** What one press can do about a problem: check it again, list its places, or open the settings that change it. */
export type ProblemFix = { label: string; title: string } & ({ kind: "recheck" } | { kind: "locate" } | { kind: "settings"; section: string; /** The setting to put the cursor in. */ field?: string } | { kind: "parameter"; name: string } | { kind: "command"; command: string; file?: string } | { kind: "use-file"; file: string; useFor?: FileOffer["useFor"] } | { kind: "use-top"; at: string; name: string } | { kind: "clocks" }
  | { kind: "size"; size: [number, number] } | { kind: "clock-port"; name: string } | { kind: "keep-file"; module: string; file: string; /** They leave the project's lists. */ others: string[]; /** What goes with them: a module by its name, others as "package x" and "interface x". */ lost: string[] });

/** True for an entry that this run found, also when a newer run found the same and the entry is in its words. */
export const foundBy = ({ job, seen }: Pick<Problem, "job" | "seen">, run: string | undefined) => job === run || Boolean(seen?.some(item => item.job === run));

type Settings = Extract<ProblemFix, { kind: "settings" }>;

const RECHECK: ProblemFix = { kind: "recheck", label: "Check the pad ring again", title: "Checks the pad ring on the real layout of this build and says for each finding whether it is a fault. A few minutes; nothing is built again." };
const LOCATE: ProblemFix = { kind: "locate", label: "Show locations", title: "Lists each finding with its layer, its cells and its place, and opens it in KLayout." };
const FINISHING: ProblemFix = { kind: "settings", section: "chip", label: "Open chip finishing", title: "Opens the seal ring and metal fill settings of this chip. Build again afterwards." };
const PINS: ProblemFix = { kind: "command", command: "tools.chip", label: "Open Chip & pads", title: "Shows the pins of the chip. The timing file needs their names with _pad at the end, such as clk_pad." };
/** For a build that the plan or the size of the chip has stopped: the service names this command (daemon/nanomuckd/adapters/librelane.py). */
const PLAN: ProblemFix = { kind: "command", command: "tools.chip", label: "Open Chip & pads", title: "Opens the pads and the size of the chip. Change them there, press Save chip plan and build again." };
/** The same for a target that gives the chip a fixed place. */
const TILE: ProblemFix = { kind: "command", command: "tools.tinytapeout", label: "Open Tiny Tapeout", title: "Opens the settings of the tile, such as its size. Change them there and build again." };
const SLOT: ProblemFix = { kind: "command", command: "tools.waferspace", label: "Open wafer.space settings", title: "Opens the settings of the slot, such as its size. Change them there and build again." };
/** For a build that a tool of this PC has stopped: it is missing, gives no answer, was stopped or crashed. */
const SETUP: ProblemFix = { kind: "command", command: "tools.readiness", label: "Open Setup and health", title: "Shows what is ready on this PC and what is not. Set that up there, then build again." };
/** For a test that printed itself that it failed: no tool names a line, so what it printed is the place to look. */
const RUN_OUTPUT: ProblemFix = { kind: "command", command: "run.log", label: "Open Run output", title: "Shows what the test printed. Nothing runs." };
const CLOCKS: ProblemFix = { kind: "clocks", label: "Make the clocks equal", title: "Asks which of the two periods the chip shall have and shows what changes before it is saved." };
/** What the service says that one press can do: a file to add with the list for it (see Problem in types.ts), or the modules that can stand at the top. */
export interface FileOffer extends Partial<Pick<Problem, "useFor" | "useTop" | "useSize" | "choose" | "processes" | "clockPort" | "newTiming">> { useFile?: string | null }
/** For something that a run asks for and that lies in a file of the project which no list names (daemon/nanomuckd/start_checks.py). `useFor`: see withUsedFile (addFiles.ts). */
export const useFileFix = (file: string, useFor?: FileOffer["useFor"]): ProblemFix => ({ kind: "use-file", file, ...(useFor && { useFor }), label: `Use ${file}`,
  title: `${useFor === "headers" ? "Adds the folder to the project's include folders" : useFor === "data" ? "Adds the file to the data files of the project" : useFor === "proof" ? "Adds the file to the files of the proof" : "Adds the file to the project's list of files"}. Nothing runs.` });
const TOPS: Record<string, string> = { "design.top": "the design", "simulation.top": "the simulation", "digitalVerification.formal.top": "the proof" };
/** For a top module that is in no file: one button for each module that fits there, the best one first. */
export const useTopFixes = ({ at, names }: NonNullable<FileOffer["useTop"]>): ProblemFix[] => names.map(name => ({ kind: "use-top", at, name, label: `Use ${name} as top`,
  title: `Writes ${name} into the project settings as the top module of ${TOPS[at] ?? (isFurtherTest(at) ? "the test" : "the comparison")}. Nothing runs.` }));
const NEW_TIMING: ProblemFix = { kind: "command", command: "tools.sdc", label: "Create timing constraints", title: "Writes a new file with a line for each port of your design. Nothing runs." };
const settings = (section: string, label = "Open settings", field?: string): Settings => ({ kind: "settings", section, ...(field && { field }), label, title: "Opens the project settings at this place. Nothing runs." });
/** How many inputs have a button of their own; the field in the settings lists every one. */
const CLOCKS_SHOWN = 3;
/** The buttons of what the service offers with a finding (daemon/nanomuckd/start_checks.py), in Problems and in the question before a start. Each changes the settings and runs nothing. */
export function offerFixes({ useFile, useFor, useTop, useSize, choose, processes, clockPort, newTiming }: FileOffer): ProblemFix[] {
  if (useFile) return [useFileFix(useFile, useFor)];
  if (useTop) return useTopFixes(useTop);
  if (useSize) return [{ kind: "size", size: useSize, label: `Use ${useSize.join("×")} µm`, title: `Makes the chip ${useSize.join(" x ")} µm in the project settings. Nothing runs.` }];
  if (choose) return choose.files.map(file => {
    const others = choose.files.filter(item => item !== file), lost = [...new Set(others.flatMap(item => choose.also[item] ?? []))].filter(name => !choose.also[file]?.includes(name));
    return { kind: "keep-file", module: choose.module, file, others, lost, label: `Use ${file}`, title: `Takes ${others.join(" and ")} out of the project's list of files. The file itself stays. Nothing runs.` };
  });
  if (processes) return [settings("analog", "Analog settings", "analog.pdk"), settings("asic", "Chip settings", "asic.pdk")];
  if (newTiming) return [NEW_TIMING];
  if (!clockPort) return [];
  const { inputs } = clockPort;
  return [...inputs.slice(0, CLOCKS_SHOWN).map((name): ProblemFix => ({ kind: "clock-port", name, label: `Use ${name}`, title: `Writes ${name} into the project settings as the clock input. Nothing runs.` })),
    ...(inputs.length && inputs.length <= CLOCKS_SHOWN ? [] : [settings("asic", undefined, "asic.clock.port")])];
}
/** The ways out of one point of the question before a start: its offers, or the place that it names. */
export function fixesOfPoint(point: StartPoint): ProblemFix[] {
  const offers = offerFixes(point), { action, file } = point;
  const go = (command: string, label: string, title: string): ProblemFix => ({ kind: "command", command, label, title });
  if (offers.length && !point.newTiming) return offers;
  return [...offers, ...(action === "run.open" ? [go(action, "Open the run", "Shows what that run said. Nothing runs.")]
    : action === "tools.timing" ? [go(action, "Show timing paths", "Shows what the timing check found. Nothing runs.")]
    : action === "open.file" && file ? [{ ...go(action, "Open the file", `Opens ${file}.`), file } as ProblemFix]
    : action?.startsWith("settings.") ? [settings(action.slice("settings.".length))] : [])];
}
/** The words with which the service says that a chip was built without the timing file (daemon/nanomuckd/constraints.py). */
const NOT_PINS = "does not name the pins of the chip";
const build = (label: string, field?: string): Settings => ({ kind: "settings", section: "asic", ...(field && { field }), label, title: "Opens the build settings that change this result. Build again afterwards." });

/** Opens one setting of the chip build in the ASIC flow panel, with the cursor in its field. `name`: one of PARAMETER_GROUPS (components/KeyParameters.tsx). */
const parameter = (label: string, name: string): ProblemFix => ({ kind: "parameter", name, label, title: `Opens ${name} under Key parameters. Build again afterwards.` });
/** The switch of the repair for slow wires and for wires with too much load. */
const SLOW_WIRES: ProblemFix = { kind: "parameter", name: "RUN_POST_GRT_DESIGN_REPAIR", label: "Open repair switch", title: "Opens RUN_POST_GRT_DESIGN_REPAIR under Key parameters: the repair for slow wires after routing. Switch it on and build again." };

/** For a build that needs more room, by its advice (daemon/nanomuckd/chip_size.py): where a variable fixes the room, another width and height change nothing. */
export const sizeFix = (hint?: string | null): Settings => hint?.includes("of this build fixes the room") ? build("Open the build settings", "asic.overrides") : build("Open the size of the chip", "asic.dieArea");

const PERIOD = "asic.clock.periodNs";
/** The fixes of a build check, best first. A check without one keeps its hint and its evidence. */
export const CHECK_FIXES: Record<string, ProblemFix[]> = {
  magic_drc: [LOCATE], klayout_drc: [LOCATE], fill_drc: [LOCATE, FINISHING], illegal_overlap: [LOCATE], pad_rails: [],
  // A slower clock helps a path that is too slow, never one that is too fast.
  setup: [build("Change the clock", PERIOD), parameter("Open timing repair", "RUN_POST_GRT_RESIZER_TIMING")], hold: [parameter("Open hold repair", "GRT_RESIZER_HOLD_SLACK_MARGIN")],
  max_slew: [SLOW_WIRES], max_cap: [SLOW_WIRES],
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
export function fixesFor(problem: Pick<Problem, "check" | "job" | "scope" | "severity"> & Partial<Pick<Problem, "action" | "message" | "hint" | "clocks" | "tried" | "wires" | "inputs" | "margin">> & FileOffer, chip: boolean, sdc?: string, target?: string): ProblemFix[] {
  const offers = problem.severity === "info" ? [] : offerFixes(problem);
  if (offers.length) return offers;
  if (problem.clocks) return [CLOCKS];
  if (!problem.check && problem.action === "run.log" && problem.severity !== "info") return [RUN_OUTPUT];
  const stopped = !problem.check && problem.job && problem.severity !== "info" ? problem.action : undefined;
  if (stopped === "tools.chip") return [PLAN];
  if (stopped === "tools.readiness") return [SETUP];
  if (stopped === "tools.tinytapeout") return [TILE];
  if (stopped === "tools.waferspace") return [SLOT];
  if (stopped === "settings.asic") return [sizeFix(problem.hint)];
  if (!problem.check || !problem.job || problem.severity === "info") return [];
  const fixes = problem.check === "constraints" && chip && sdc && problem.message?.includes(NOT_PINS) ? [PINS, { kind: "command", command: "open.file", file: sdc, label: "Open the constraints file", title: `Opens ${sdc}. Write every line with the names of the pins of the chip, remove the old names, and build again.` } satisfies ProblemFix]
    : problem.check === "constraints" && sdc ? [{ kind: "command", command: "open.file", file: sdc, label: "Open the constraints file", title: `Opens ${sdc}. Add a line for each port that the finding names, and build again.` } satisfies ProblemFix]
    : problem.check === "constraints" && target?.startsWith("wafer-space") ? [{ kind: "command", command: "tools.waferspace", label: "Open wafer.space settings", title: "The frame of wafer.space brings the timing rules of the whole chip. Its clock and its asynchronous inputs are set here." } satisfies ProblemFix]
    : problem.check === "constraints" && chip ? [build("Open the clock settings", PERIOD)] // NanoMuck writes the constraints of a chip from these
      : problem.check === "illegal_overlap" && !chip ? [] // only a chip build keeps the places of these
        : knownRepairs(problem, (CHECK_FIXES[problem.check] ?? []).filter(fix => chip || fix !== FINISHING), sdc);
  return chip && RING.has(problem.check) ? [RECHECK, ...fixes] : problem.scope === "historical" ? fixes.filter(fix => fix.kind === "locate") : fixes;
}
