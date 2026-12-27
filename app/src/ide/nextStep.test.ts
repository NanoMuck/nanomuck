import { describe, expect, it } from "vitest";
import type { Problem, ProjectResult, ResultState } from "../types";
import holdJson from "./fixtures/runEvidenceHold.json";
import { evidenceKey, loadEvidence, nextStep, noteEvidence, type NextProject, type NextSetup, type NextState } from "./nextStep";

const result = (kind: string, state: ResultState, extra: Partial<ProjectResult> = {}): ProjectResult =>
  ({ kind, label: kind, state, detail: "recorded", ...(state === "not_run" ? {} : { job: `${kind}-1`, status: state === "running" ? "running" : "succeeded" }), ...extra });
const sim = (state: ResultState, extra: Partial<ProjectResult> = {}) => result("simulation", state, extra);
const build = (state: ResultState, extra: Partial<ProjectResult> = {}) => result("asic_flow", state, extra);
const problem = (extra: Partial<Problem>): Problem => ({ id: "p", source: "build", severity: "warning", message: "finding", job: "asic_flow-1", scope: "current", ...extra });
const project = (extra: Partial<NextProject> = {}): NextProject =>
  ({ domain: "digital", hasBench: true, hasAsic: true, target: "none", results: [sim("passed"), build("passed")], problems: [], evidence: {}, ...extra });
/** What the service says about the hold fault of a real run. */
const hold = JSON.parse(JSON.stringify(holdJson)) as { check: string };
const READY: NextSetup = { connected: true, simulator: true, builder: true };

const timing = { relevant: true, check: "setup", constraint: { kind: "clock" as const, source: "sdc" as const, file: ".wafersmith/runs/asic_flow-1/design/constraints/counter.sdc", line: 2, text: "create_clock -period 1.0", periodNs: 1 } };
const waiver = { check: "max_slew", job: "asic_flow-1", reason: "pads", author: "A", date: "2026-11-29" };

interface Row { name: string; project: NextProject; setup?: NextSetup; runs?: { id: string; kind: string; status: "running" | "queued" | "succeeded"; experiment?: { experimentId: string; candidateId: string } }[]; state: NextState; label: string; command: string; args?: Record<string, unknown>; starts: boolean; row: string | null }

/** One row per state of docs/UI_DESIGN_V2.md section 2, in the order of the flow. */
const TABLE: Row[] = [
  { name: "not simulated", project: project({ results: [sim("not_run"), build("not_run")] }), state: "not-simulated", label: "Run simulation", command: "run.primary", starts: true, row: "simulation" },
  { name: "cancelled simulation counts as not run", project: project({ results: [sim("failed", { status: "cancelled" }), build("not_run")] }), state: "not-simulated", label: "Run simulation", command: "run.primary", starts: true, row: "simulation" },
  { name: "simulation out of date, no build", project: project({ results: [sim("stale", { underlying: "passed" }), build("not_run")] }), state: "not-simulated", label: "Run simulation", command: "run.primary", starts: true, row: "simulation" },
  { name: "a passed build never replaces a missing simulation", project: project({ results: [sim("not_run"), build("passed")] }), state: "not-simulated", label: "Run simulation", command: "run.primary", starts: true, row: "simulation" },
  { name: "simulation failed: the failing line", project: project({ results: [sim("failed"), build("not_run")], problems: [problem({ source: "simulation", severity: "error", job: "simulation-1", file: "rtl/c.sv", line: 7 })] }),
    state: "simulation-failed", label: "Open failing check", command: "run.failure", args: { job: "simulation-1", file: "rtl/c.sv", line: 7 }, starts: false, row: "simulation" },
  { name: "simulation failed: the waveform", project: project({ results: [sim("failed"), build("passed")] }), state: "simulation-failed", label: "Open failing check", command: "run.failure", args: { job: "simulation-1" }, starts: false, row: "simulation" },
  // As the service sends it: a cause in the settings has no file.
  { name: "simulation failed: a listed file is missing", project: project({ results: [sim("failed"), build("not_run")], problems: [problem({ source: "simulation", severity: "error", job: "simulation-1", action: "settings.design", message: "src/gone.sv is not there." })] }),
    state: "simulation-failed", label: "Open the list of files", command: "run.failure", args: { job: "simulation-1" }, starts: false, row: "simulation" },
  { name: "simulation failed at a line where a newer lint failed too: one entry, and it still leads there", project: project({ results: [sim("failed"), build("not_run")], problems: [problem({ source: "simulation", severity: "error", job: "rtl_lint-2", seen: [{ job: "rtl_lint-2", label: "RTL lint" }, { job: "simulation-1", label: "RTL simulation" }], file: "src/a.v", line: 3, action: "open.file" })] }),
    state: "simulation-failed", label: "Open failing check", command: "run.failure", args: { job: "simulation-1", file: "src/a.v", line: 3 }, starts: false, row: "simulation" },
  { name: "simulation failed: a memory file is missing, and the test stopped because of it", project: project({ results: [sim("failed"), build("not_run")], problems: [problem({ source: "simulation", severity: "error", job: "simulation-1", file: "src/tile.v", line: 19, action: "open.file", cause: true, message: "The data file programm.hex was not found." }), problem({ source: "simulation", severity: "error", job: "simulation-1", file: "tb/t.v", line: 24, message: "$fatal called" })] }),
    state: "simulation-failed", label: "Open failing check", command: "run.failure", args: { job: "simulation-1", file: "src/tile.v", line: 19 }, starts: false, row: "simulation" },
  { name: "simulation failed: the top module is set wrong", project: project({ results: [sim("failed"), build("not_run")], problems: [problem({ source: "simulation", severity: "error", job: "simulation-1", action: "settings.simulation" })] }),
    state: "simulation-failed", label: "Open these settings", command: "run.failure", args: { job: "simulation-1" }, starts: false, row: "simulation" },
  { name: "a failed circuit run is opened itself, also when a setting is its cause", project: project({ domain: "analog", hasAsic: false, results: [result("analog_simulation", "failed")], problems: [problem({ source: "simulation", severity: "error", job: "analog_simulation-1", action: "settings.analog", message: "SPICE simulation: There is no signal v(x)." })] }),
    state: "simulation-failed", label: "Open failing check", command: "run.failure", args: { job: "analog_simulation-1" }, starts: false, row: "analog_simulation" },
  { name: "simulated, no build", project: project({ results: [sim("passed"), build("not_run")] }), state: "simulated-no-build", label: "Build chip", command: "run.asic", starts: true, row: "asic_flow" },
  { name: "build failed: open evidence", project: project({ results: [sim("passed"), build("failed")], problems: [problem({ severity: "error", check: "setup" })] }),
    state: "build-failed", label: "Open evidence", command: "run.evidence", args: { job: "asic_flow-1", check: "setup" }, starts: false, row: "asic_flow" },
  { name: "build failed without a simulation", project: project({ results: [sim("not_run"), build("failed")] }), state: "build-failed", label: "Open evidence", command: "run.evidence", starts: false, row: "asic_flow" },
  { name: "timing evidence opened: edit the project's own constraint, not the run's copy", project: project({ sdc: "constraints/counter.sdc", results: [sim("passed"), build("failed")], evidence: { "asic_flow-1": timing } }),
    state: "edit-constraint", label: "Edit clock constraint", command: "open.file", args: { file: "constraints/counter.sdc", line: 2 }, starts: false, row: "asic_flow" },
  { name: "another constraint file now: open it at the top", project: project({ sdc: "constraints/new.sdc", results: [sim("passed"), build("failed")], evidence: { "asic_flow-1": timing } }),
    state: "edit-constraint", label: "Edit clock constraint", command: "open.file", args: { file: "constraints/new.sdc", line: 1 }, starts: false, row: "asic_flow" },
  { name: "no constraint file: the ASIC settings hold the clock", project: project({ results: [sim("passed"), build("failed")], evidence: { "asic_flow-1": timing } }),
    state: "edit-constraint", label: "Edit clock constraint", command: "panel.go.flow", starts: false, row: "asic_flow" },
  { name: "timing evidence, clock in the settings", project: project({ results: [sim("passed"), build("failed")], evidence: { "asic_flow-1": { relevant: true, check: "constraints", constraint: null } } }),
    state: "edit-constraint", label: "Edit clock constraint", command: "panel.go.flow", starts: false, row: "asic_flow" },
  { name: "evidence that is not about timing stays on the evidence", project: project({ results: [sim("passed"), build("failed")], evidence: { "asic_flow-1": { relevant: false, constraint: null } } }),
    state: "build-failed", label: "Open evidence", command: "run.evidence", starts: false, row: "asic_flow" },
  { name: "a hold fault never offers the clock", project: project({ sdc: "constraints/counter.sdc", results: [sim("passed"), build("failed", { failedCheck: "Hold timing" })], problems: [problem({ severity: "error", check: "hold" })], evidence: { "asic_flow-1": { ...timing, check: hold.check } } }),
    state: "build-failed", label: "Show the early pins", command: "run.evidence", args: { job: "asic_flow-1", check: "hold" }, starts: false, row: "asic_flow" },
  { name: "slow edges do not offer the clock", project: project({ results: [sim("passed"), build("failed")], evidence: { "asic_flow-1": { ...timing, check: "max_slew" } } }), state: "build-failed", label: "Open evidence", command: "run.evidence", starts: false, row: "asic_flow" },
  { name: "an old note without a check opens the evidence", project: project({ results: [sim("passed"), build("failed")], evidence: { "asic_flow-1": { relevant: true, constraint: null } } }), state: "build-failed", label: "Open evidence", command: "run.evidence", starts: false, row: "asic_flow" },
  { name: "the note of another run does not count", project: project({ results: [sim("passed"), build("failed")], evidence: { "asic-older": timing } }), state: "build-failed", label: "Open evidence", command: "run.evidence", starts: false, row: "asic_flow" },
  { name: "everything is out of date: the simulation of ten seconds before the build of an hour", project: project({ results: [sim("stale"), build("stale", { underlying: "passed" })] }), state: "not-simulated", label: "Run simulation", command: "run.primary", starts: true, row: "simulation" },
  { name: "in a mixed project the RTL is simulated before the build is repeated", project: project({ domain: "analog", results: [sim("stale"), result("analog_simulation", "passed"), build("stale")] }), state: "not-simulated", label: "Simulate RTL", command: "run.simulate", starts: true, row: "simulation" },
  { name: "inputs changed since a passed build", project: project({ results: [sim("passed"), build("stale", { underlying: "passed" })] }), state: "inputs-changed", label: "Re-run build", command: "run.asic", starts: true, row: "asic_flow" },
  { name: "inputs changed since a failed build", project: project({ results: [sim("passed"), build("stale", { underlying: "failed" })], evidence: { "asic_flow-1": timing } }), state: "inputs-changed", label: "Re-run build", command: "run.asic", starts: true, row: "asic_flow" },
  { name: "passed with one finding", project: project({ results: [sim("passed"), build("review")], problems: [problem({ check: "max_slew" })] }),
    state: "review-findings", label: "Review 1 finding", command: "view.problems", args: { open: true, job: "asic_flow-1" }, starts: false, row: "asic_flow" },
  { name: "passed with two findings", project: project({ results: [sim("passed"), build("review")], problems: [problem({}), problem({ id: "q" })] }),
    state: "review-findings", label: "Review 2 findings", command: "view.problems", starts: false, row: "asic_flow" },
  { name: "review without a listed finding", project: project({ results: [sim("passed"), build("review")] }), state: "review-findings", label: "Review findings", command: "view.problems", starts: false, row: "asic_flow" },
  { name: "passed build beside a target error", project: project({ problems: [problem({ source: "target", severity: "error", job: undefined })] }),
    state: "review-findings", label: "Review 1 finding", command: "view.problems", args: { open: true, job: "asic_flow-1" }, starts: false, row: "simulation" },
  { name: "passed and reviewed", project: project({ problems: [problem({ severity: "info", waiver }), problem({ id: "old", severity: "error", scope: "historical", job: "asic-0" }), problem({ id: "r", source: "runtime", severity: "error", job: undefined })] }),
    state: "choose-target", label: "Choose a fabrication target", command: "tools.tinytapeout", starts: false, row: "target" },
  { name: "a proof that failed before the last change and was not run again", project: project({ results: [sim("passed"), build("passed"), result("digital_verification", "stale", { underlying: "failed", label: "Formal check" })] }),
    state: "review-findings", label: "Repeat failed check", command: "tools.characterization", starts: false, row: "digital_verification" },
  { name: "the same behind another check of the row", project: project({ results: [sim("passed"), build("passed"), result("digital_verification", "stale", { underlying: "passed", parts: [
    { mode: "cdc", label: "Clock and reset review", state: "stale", underlying: "passed", detail: "" }, { mode: "formal", label: "Formal check", state: "stale", underlying: "failed", detail: "" }] })] }),
    state: "review-findings", label: "Repeat failed check", command: "tools.characterization", starts: false, row: "digital_verification" },
  { name: "a proof that passed before the last change stops nobody", project: project({ results: [sim("passed"), build("passed"), result("digital_verification", "stale", { underlying: "passed" })] }),
    state: "choose-target", label: "Choose a fabrication target", command: "tools.tinytapeout", starts: false, row: "target" },
  { name: "passed, target chosen", project: project({ target: "waferspace" }), state: "prepare-target", label: "Open wafer.space", command: "tools.waferspace", starts: false, row: "target" },
  { name: "no ASIC flow: everything passed, nothing is started again", project: project({ hasAsic: false, results: [sim("passed"), result("rtl_lint", "passed")] }), state: "all-passed", label: "Share project", command: "file.share", starts: false, row: null },
  { name: "no ASIC flow: the code was never checked", project: project({ hasAsic: false, results: [sim("passed"), result("rtl_lint", "not_run")] }), state: "check-open", label: "Check the code", command: "tools.lint", args: { start: true }, starts: true, row: "rtl_lint" },
  { name: "a circuit whose drawing was never checked", project: project({ domain: "analog", hasAsic: false, results: [result("analog_simulation", "passed"), result("layout_verification", "not_run"), result("rc_transient", "not_run")] }), state: "check-open", label: "Check the layout", command: "tools.layout", args: { layoutRun: "verification" }, starts: false, row: "layout_verification" },
  { name: "another check waits: nobody says that every check passed", project: project({ hasAsic: false, results: [sim("passed"), result("digital_verification", "not_run")] }), state: "up-to-date", label: "Run simulation", command: "run.primary", starts: true, row: null },
  { name: "analog project", project: project({ domain: "analog", hasAsic: false, results: [result("analog_simulation", "not_run")] }), state: "not-simulated", label: "Run SPICE", command: "run.primary", starts: true, row: "analog_simulation" },
  { name: "mixed project, circuit passed, RTL never simulated", project: project({ domain: "analog", results: [sim("not_run"), result("analog_simulation", "passed"), build("not_run")] }), state: "not-simulated", label: "Simulate RTL", command: "run.simulate", starts: true, row: "simulation" },
  { name: "mixed project, circuit passed, RTL out of date", project: project({ domain: "analog", results: [sim("stale"), result("analog_simulation", "passed"), build("not_run")] }), state: "not-simulated", label: "Simulate RTL", command: "run.simulate", starts: true, row: "simulation" },
  { name: "mixed project, both passed", project: project({ domain: "analog", results: [sim("passed"), result("analog_simulation", "passed"), build("not_run")] }), state: "simulated-no-build", label: "Build chip", command: "run.asic", starts: true, row: "asic_flow" },
  { name: "an empty drawing is drawn first", project: project({ domain: "layout", hasAsic: false, results: [result("layout_verification", "not_run", { empty: "layout/cell.mag" })] }), state: "not-simulated", label: "Draw in Magic", command: "tools.magic", args: { file: "layout/cell.mag" }, starts: false, row: "layout_verification" },
  { name: "layout project", project: project({ domain: "layout", hasAsic: false, results: [result("layout_verification", "not_run")] }), state: "not-simulated", label: "Verify layout", command: "run.primary", starts: true, row: "layout_verification" },
  { name: "overview not read yet", project: project({ results: null }), state: "reading", label: "Reading the project", command: "run.primary", starts: false, row: null },
  { name: "overview could not be read", project: project({ results: null, unread: "Not found" }), state: "unread", label: "Read again", command: "view.design-health", starts: false, row: null },
  { name: "connection dropped, retrying", project: project(), runs: [{ id: "b", kind: "asic_flow", status: "running" }], setup: { ...READY, connected: false }, state: "reconnecting", label: "Reconnecting", command: "service.retry", starts: false, row: null },
  { name: "connection given up", project: project(), setup: { ...READY, connected: false, offline: true }, state: "offline", label: "Retry connection", command: "service.retry", starts: false, row: null },
  { name: "simulator missing", project: project({ results: [sim("not_run")] }), setup: { ...READY, simulator: false }, state: "set-up-tools", label: "Set up tools", command: "tools.runtime", starts: false, row: "simulation" },
  { name: "build tools missing", project: project({ results: [sim("passed"), build("not_run")] }), setup: { ...READY, builder: false }, state: "set-up-tools", label: "Set up tools", command: "tools.runtime", starts: false, row: "asic_flow" },
  { name: "missing tools do not hide the evidence", project: project({ results: [sim("passed"), build("failed")] }), setup: { connected: true, simulator: false, builder: false }, state: "build-failed", label: "Open evidence", command: "run.evidence", starts: false, row: "asic_flow" },
  { name: "tools not known yet", project: project({ results: [sim("not_run")] }), setup: { connected: true, simulator: null, builder: null }, state: "not-simulated", label: "Run simulation", command: "run.primary", starts: true, row: "simulation" },
  { name: "build running", project: project(), runs: [{ id: "b", kind: "asic_flow", status: "running" }, { id: "s", kind: "simulation", status: "running" }], state: "watching", label: "Watch build", command: "panel.go.pipeline", starts: false, row: "asic_flow" },
  { name: "simulation queued", project: project(), runs: [{ id: "s", kind: "simulation", status: "queued" }], state: "watching", label: "Watch simulation", command: "panel.go.simulation", starts: false, row: "simulation" },
  { name: "a run the Run output panel does not show", project: project(), runs: [{ id: "v", kind: "digital_verification", status: "running" }], state: "watching", label: "Watch run", command: "view.runs", starts: false, row: "digital_verification" },
  { name: "another run", project: project(), runs: [{ id: "c", kind: "characterization", status: "running" }], state: "watching", label: "Watch run", command: "view.runs", starts: false, row: "characterization" },
  { name: "an experiment's candidate simulation, which Run output does not show", project: project(), runs: [{ id: "e", kind: "simulation", status: "running", experiment: { experimentId: "x", candidateId: "c1" } }], state: "watching", label: "Watch run", command: "view.runs", starts: false, row: "simulation" },
  { name: "an experiment's candidate build, which the pipeline does not show", project: project(), runs: [{ id: "e", kind: "asic_flow", status: "running", experiment: { experimentId: "x", candidateId: "c1" } }], state: "watching", label: "Watch run", command: "view.runs", starts: false, row: "asic_flow" },
  { name: "the user's own simulation next to an experiment's build", project: project(), runs: [{ id: "e", kind: "asic_flow", status: "running", experiment: { experimentId: "x", candidateId: "c1" } }, { id: "s", kind: "simulation", status: "queued" }], state: "watching", label: "Watch simulation", command: "panel.go.simulation", starts: false, row: "simulation" },
  { name: "a simulation that has ended while its result still reads running: nothing has passed", project: project({ results: [sim("running"), build("not_run")] }), runs: [{ id: "simulation-1", kind: "simulation", status: "succeeded" }], state: "watching", label: "Watch simulation", command: "panel.go.simulation", starts: false, row: "simulation" },
  { name: "the same for a build", project: project({ results: [sim("passed"), build("running")] }), state: "watching", label: "Watch build", command: "panel.go.pipeline", starts: false, row: "asic_flow" },
  { name: "finished runs are not watched", project: project(), runs: [{ id: "b", kind: "asic_flow", status: "succeeded" }], state: "choose-target", label: "Choose a fabrication target", command: "tools.tinytapeout", starts: false, row: "target" },
];

describe("nextStep", () => {
  it.each(TABLE)("$name", row => {
    const answer = nextStep(row.project, row.runs ?? [], row.setup ?? READY);
    expect({ state: answer.state, label: answer.label, command: answer.command, starts: answer.starts, row: answer.row })
      .toEqual({ state: row.state, label: row.label, command: row.command, starts: row.starts, row: row.row });
    if (row.args) expect(answer.args).toMatchObject(row.args);
    expect(answer.detail.split(/\s+/).length).toBeLessThanOrEqual(12);
    if (/passed/.test(answer.detail)) for (const kind of ["simulation", "build"]) {
      if (answer.detail.toLowerCase().includes(`the ${kind} passed`)) expect(row.project.results!.find(item => item.kind === (kind === "build" ? "asic_flow" : "simulation"))!.state).toBe("passed");
    }
  });

  it("says that the last build was cancelled, and does not call a run without limits passed", () => {
    expect(nextStep(project({ results: [sim("passed"), build("not_run", { status: "cancelled" })] }), [], READY)).toMatchObject({ label: "Build chip", detail: "The last build was cancelled." });
    const free = nextStep(project({ domain: "analog", hasAsic: false, results: [result("analog_simulation", "passed", { checked: false })] }), [], READY);
    expect(free).toMatchObject({ label: "Run SPICE", detail: "The last run finished. Nothing was checked." }); // the row says why: no limits, or limits of another analysis
    expect(nextStep(project({ hasAsic: false, results: [sim("review", { detail: "Two crossings to look at." })] }), [], READY)).toMatchObject({ label: "Review findings", detail: "Two crossings to look at." });
  });
  it("does not call a simulation passed that waits for a look", () => {
    expect(nextStep(project({ results: [sim("review"), build("not_run")] }), [], READY).detail).toBe("The simulation finished. No build is recorded.");
  });
  it("opens the list with the warnings that the sentence is about, not only those of the build", () => {
    const ignored = problem({ id: "i", source: "simulation", job: "simulation-1", message: "Constraint ignored (unsupported)" });
    const accepted = problem({ waiver }), rules = sim("review", { checked: false, detail: "The simulator ignored 1 rule for random numbers." });
    // What Problems shows for the button: one source, or all of them (App, openDock).
    const opened = (extra: Partial<NextProject>) => { const answer = nextStep(project({ problems: [ignored, accepted], ...extra }), [], READY); return { ...answer, listed: [ignored, accepted].filter(item => !answer.args?.source || item.source === answer.args.source) }; };
    for (const extra of [{ hasAsic: false, results: [rules] }, { results: [rules, build("passed")] }]) {
      const answer = opened(extra);
      expect(answer).toMatchObject({ label: "Review findings", detail: "The simulator ignored 1 rule for random numbers.", command: "view.problems", row: "simulation" });
      expect(answer.listed).toContain(ignored);
    }
    expect(opened({ results: [rules, build("review")] }).listed).toContain(ignored); // both wait: the list has both
    expect(opened({ results: [sim("passed"), build("review")] }).args).toEqual({ source: "build" });
    expect(opened({ hasAsic: false, results: [sim("review", { detail: "" })] }).detail).toBe("The simulation has items to review.");
  });
  it("asks for the layout check of a circuit that was tested, and names a layout only when it is known which one", () => {
    const tested = (extra: Partial<NextProject> = {}) => nextStep(project({ domain: "analog", hasAsic: false, uncheckedLayout: "layout/amp.mag", results: [result("analog_simulation", "passed")], ...extra }), [], READY);
    expect(tested()).toMatchObject({ state: "set-up-part", label: "Open project settings", detail: "Set up the layout check: nothing compares layout/amp.mag with the circuit yet.", command: "project.settings", args: { section: "layout" }, starts: false, row: null });
    expect(tested({ uncheckedLayout: "" }).detail).toBe("Set up the layout check: nothing compares the layout with the circuit yet.");
    expect(tested({ uncheckedLayout: undefined }).label).toBe("Share project");
    expect(tested({ results: [result("analog_simulation", "not_run")] }).label).toBe("Run SPICE"); // the test comes first
    expect(tested({ domain: "digital", hasBench: true, results: [sim("passed")] }).detail).not.toContain("layout check");
  });
  it("says why a simulation failed when the run knows it, and not only that it failed", () => {
    const failed = (row: Parameters<typeof problem>[0]) => nextStep(project({ results: [sim("failed"), build("not_run")], problems: [problem({ source: "simulation", severity: "error", job: "simulation-1", ...row })] }), [], READY).detail;
    const said = "The data file programm.hex was not found.";
    expect(failed({ file: "src/tile.v", line: 19, action: "open.file", cause: true, message: said })).toBe(said);
    expect(failed({ file: "src/tile.v", line: 19, action: "settings.design", cause: true, message: said })).toBe(said);
    expect(failed({ action: "settings.design", message: "src/gone.sv is not there." })).toBe("src/gone.sv is not there.");
    // A value of a parameter is no matter of the list of files.
    const value = nextStep(project({ results: [sim("failed"), build("not_run")], problems: [problem({ source: "simulation", severity: "error", job: "simulation-1", action: "settings.design.parameters", message: "The tile does not know STEP 2." })] }), [], READY);
    expect([value.label, value.detail]).toEqual(["Open these settings", "The tile does not know STEP 2."]);
    expect(failed({ file: "tb/t.v", line: 24, message: "got 4" })).toBe("The simulation failed: got 4.");
    // The first sentence, without how the tool ended, and never more than twelve words.
    expect(failed({ message: "The run needs src/a.v. It is not there. (Verilator compilation failed with exit code 1)" })).toBe("The simulation failed: The run needs src/a.v.");
    expect(failed({ message: "one two three four five six seven eight, nine ten" })).toBe("The simulation failed: one two three four five six seven eight, nine\u2026");
    expect(failed({ scope: "historical", severity: "info", message: "got 4" })).toBe("The last simulation failed.");
    expect(nextStep(project({ domain: "analog", hasAsic: false, results: [result("analog_simulation", "failed")], problems: [problem({ source: "simulation", severity: "error", job: "analog_simulation-1", message: "SPICE simulation: There is no signal v(x)." })] }), [], READY).detail).toBe("The SPICE simulation failed: There is no signal v(x).");
  });
  it("calls a layout check a layout check: while it goes on, when it has failed and before a build", () => {
    const layout = (state: ResultState) => project({ domain: "layout", results: [result("layout_verification", state), sim("passed"), build("not_run")] });
    const going = (kind: string) => nextStep(layout("not_run"), [{ id: "r", kind, status: "running" }], READY);
    expect(going("layout_verification")).toMatchObject({ label: "Watch layout check", detail: "A layout check is running.", command: "panel.go.simulation" });
    for (const kind of ["post_layout_simulation", "rc_transient", "analog_simulation"]) expect(going(kind)).toMatchObject({ label: "Watch simulation", detail: "A simulation is running." });
    expect(nextStep(layout("running"), [], READY)).toMatchObject({ label: "Watch layout check", detail: "The last layout check has not reported its result yet." });
    expect(nextStep(layout("failed"), [], READY).detail).toBe("The last layout check failed.");
    expect(nextStep(layout("passed"), [], READY)).toMatchObject({ label: "Build chip", detail: "The layout check passed. No build is recorded." });
    expect(nextStep(project({ results: [sim("running"), build("not_run")] }), [], READY).detail).toBe("The last simulation has not reported its result yet.");
  });
  it("leads another version to the project's tools, not to the installation", () => {
    const ask = (state: string, detail: string) => nextStep(project({ results: [sim("not_run")] }), [], { ...READY, simulator: false, simulatorIssue: { state, detail } });
    const other = "Verilator 5.020 is installed. This project asks for 5.038.";
    expect(ask("other_version", other)).toMatchObject({ state: "set-up-tools", label: "Choose the tools", detail: other, command: "tools.suite", starts: false, row: "simulation" });
    expect(ask("off", "Verilator is switched off in this project's tools.")).toMatchObject({ label: "Choose the tools", command: "tools.suite" });
    expect(ask("no_answer", "Verilator gave no answer. Linux may be busy.")).toMatchObject({ label: "Ask again", command: "tools.recheck", starts: false });
    expect(ask("missing", "Verilator was not found.")).toMatchObject({ label: "Set up tools", command: "tools.runtime" });
  });
  it("asks build tools that gave no answer again, and leads to the installation only when something is missing", () => {
    const silent = "LibreLane gave no answer. Linux may be busy. Try again.";
    const ask = (more: Partial<NextSetup>) => nextStep(project({ results: [sim("passed"), build("not_run")] }), [], { ...READY, builder: false, ...more });
    expect(ask({ builderIssue: { state: "no_answer", detail: silent } })).toMatchObject({ state: "set-up-tools", label: "Ask again", detail: silent, command: "tools.recheck", starts: false, row: "asic_flow" });
    for (const issue of [undefined, null, { state: "missing", detail: "LibreLane was not found." }]) expect(ask({ builderIssue: issue })).toMatchObject({ label: "Set up tools", detail: "The build tools are not ready.", command: "tools.runtime" });
    const timing = nextStep(project({ results: [sim("passed"), build("not_run")], timing: result("timing_check", "not_run") }), [], { ...READY, builder: false, builderIssue: { state: "no_answer", detail: silent } });
    expect(timing).toMatchObject({ label: "Ask again", command: "tools.recheck", starts: false, row: "timing_check" });
  });

  it("offers a fabrication target only when nothing failed, is out of date or waits for review", () => {
    const states: ResultState[] = ["passed", "review", "failed", "stale", "not_run"];
    for (const simulated of states) for (const built of states) {
      const answer = nextStep(project({ results: [sim(simulated), build(built)] }), [], READY);
      expect(answer.row === "target", `${simulated} / ${built}`).toBe(simulated === "passed" && built === "passed");
    }
  });

  it("only the run commands are marked as starting a run", () => { // the timing check too: nextStep.way.test.ts
    for (const row of TABLE) if (row.state !== "reading") expect(row.starts, row.name).toBe(["run.primary", "run.asic", "run.simulate", "tools.lint"].includes(row.command));
  });
  it("Check the code starts the check, and only leads to it while the simulator is known to be missing", () => {
    for (const one of [project({ hasAsic: false, results: [sim("passed"), result("rtl_lint", "stale")] }), project({ results: [sim("passed"), result("rtl_lint", "not_run"), build("not_run")] })]) {
      expect(nextStep(one, [], READY)).toMatchObject({ label: "Check the code", command: "tools.lint", args: { start: true }, starts: true });
      expect(nextStep(one, [], { ...READY, simulator: null })).toMatchObject({ args: { start: true }, starts: true });
      const held = nextStep(one, [], { ...READY, simulator: false });
      expect(held).toMatchObject({ label: "Check the code", command: "tools.lint", starts: false }); expect(held.args).toBeUndefined();
    }
  });

  it("says that the last build was cancelled after one that failed", () => {
    const run = (id: string, status: "cancelled" | "failed", extra = {}) => ({ id, kind: "asic_flow", status, ...extra });
    const failed = (runs: NextProject["runs"]) => nextStep(project({ results: [sim("passed"), build("failed", { failedCheck: "Hold timing" })], runs }), [], READY);
    expect(failed([run("asic-2", "cancelled"), run("asic_flow-1", "failed")])).toMatchObject({ state: "build-failed", detail: "The last build was cancelled. The one before failed: hold timing." });
    expect(nextStep(project({ results: [sim("passed"), build("failed", { failedCheck: "LVS" })], runs: [run("asic-2", "cancelled")] }), [], READY).detail).toBe("The last build was cancelled. The one before failed: LVS.");
    for (const runs of [undefined, [run("asic_flow-1", "failed"), run("asic-0", "cancelled")], [run("asic-2", "cancelled", { block: "alu" }), run("asic_flow-1", "failed")]])
      expect(failed(runs).detail).toBe("Hold timing failed in the last build.");
  });

  it("without a project it asks for one", () => {
    expect(nextStep(null, [], READY)).toMatchObject({ state: "no-project", command: "run.primary", detail: "Open a project first." });
  });

  it("keeps what Open evidence showed per project and run", () => {
    const store = new Map<string, string>();
    const storage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); } };
    expect(loadEvidence("p", storage)).toEqual({});
    let seen = noteEvidence("p", {}, "a", timing, storage);
    expect(loadEvidence("p", storage)).toEqual({ a: timing });
    for (let index = 0; index < 25; index += 1) seen = noteEvidence("p", seen, `run-${index}`, timing, storage);
    expect(Object.keys(loadEvidence("p", storage))).toHaveLength(20);
    store.set(evidenceKey("q"), "not json");
    expect(loadEvidence("q", storage)).toEqual({});
  });
});

describe("a project with several tests", () => {
  const parts = [{ label: "Main", state: "passed", detail: "" }, { label: "Reset", state: "failed", detail: "" }] as ProjectResult["parts"];
  const next = (state: ResultState, detail: string, extra: Partial<ProjectResult> = {}, rest: ProjectResult[] = [build("not_run")], runs: Parameters<typeof nextStep>[1] = []) =>
    nextStep(project({ results: [sim(state, { detail, parts, ...extra }), ...rest] }), runs, READY);
  it("says the sentence of the overview in every state, and starts all of them", () => {
    expect(next("not_run", "1 of 2 tests was not run: Reset.")).toMatchObject({ state: "not-simulated", label: "Run all tests", detail: "1 of 2 tests was not run: Reset.", command: "run.primary", starts: true });
    expect(next("stale", "1 of 2 tests is out of date: Reset.", { underlying: "passed" })).toMatchObject({ label: "Run all tests", detail: "1 of 2 tests is out of date: Reset." });
    expect(next("failed", "1 of 2 tests failed: Reset.")).toMatchObject({ state: "simulation-failed", detail: "1 of 2 tests failed: Reset.", command: "run.failure", starts: false });
    expect(next("passed", "All 2 tests passed.")).toMatchObject({ state: "simulated-no-build", label: "Build chip", detail: "All 2 tests passed. No build is recorded." });
    expect(nextStep(project({ hasAsic: false, results: [sim("passed", { detail: "All 2 tests passed.", parts }), result("digital_verification", "not_run")] }), [], READY)).toMatchObject({ state: "up-to-date", label: "Run all tests", detail: "All 2 tests passed." });
    expect(nextStep(project({ hasAsic: false, results: [sim("passed", { detail: "2 tests ran. Nothing was checked in Reset.", checked: false, parts })] }), [], READY)).toMatchObject({ label: "Run all tests", detail: "2 tests ran. Nothing was checked in Reset." });
  });
  it("says which one runs, also between two of them", () => {
    const at = "Test 2 of 2 is running: Reset.";
    expect(next("running", at, {}, undefined, [{ id: "simulation-1", kind: "simulation", status: "running" }])).toMatchObject({ detail: at, command: "panel.go.simulation" });
    expect(next("running", at)).toMatchObject({ detail: at, command: "panel.go.simulation" });
  });
  it("asks for the tests of the RTL beside a circuit", () => {
    const answer = nextStep(project({ domain: "analog", results: [result("analog_simulation", "passed"), sim("not_run", { detail: "None of the 2 tests was run.", parts }), build("not_run")] }), [], READY);
    expect(answer).toMatchObject({ label: "Run all tests", detail: "None of the 2 tests was run.", command: "run.simulate" });
  });
  it("leaves a project with one test as it was", () => {
    expect(nextStep(project({ results: [sim("not_run"), build("not_run")] }), [], READY)).toMatchObject({ label: "Run simulation", detail: "No simulation is recorded yet." });
  });
});

describe("a project with nothing to run (ux-2)", () => {
  const empty = (extra: Partial<NextProject> = {}) => project({ hasBench: false, hasAsic: false, results: [], ...extra });
  it("never says a run passed: it says nothing is set up and opens the project settings", () => {
    for (const given of [empty(), empty({ results: [result("rtl_lint", "not_run")] })]) {
      const next = nextStep(given, [], READY);
      expect(next).toMatchObject({ state: "nothing-to-run", label: "Open project settings", command: "project.settings", starts: false, row: null });
      expect(next.detail).toBe("No simulation or chip build is set up yet.");
    }
  });
  it("needs no tool for that answer, and keeps the other last answers", () => {
    expect(nextStep(empty(), [], { connected: true, simulator: false, builder: false }).state).toBe("nothing-to-run");
    expect(nextStep(empty({ target: "microfabrication" }), [], READY).command).toBe("tools.microfabrication");
    expect(nextStep(project({ hasAsic: false, results: [sim("passed")] }), [], READY).detail).toBe("Every check passed.");
    expect(nextStep(project({ hasAsic: false, results: [sim("passed", { checked: false })] }), [], READY).detail).toBe("The last run finished. Nothing was checked.");
  });
});

describe("a failed build names what stopped it", () => {
  it("in the reason beside the Journey's Next button, as Problems does", () => {
    const next = nextStep(project({ results: [sim("passed"), build("failed", { failedCheck: "Setup timing" })] }), [], READY);
    expect(next).toMatchObject({ state: "build-failed", detail: "Setup timing failed in the last build." });
    expect(nextStep(project({ results: [sim("passed"), build("failed")] }), [], READY).detail).toBe("The last build failed.");
  });
  it("and leads to the settings when they hold the cause", () => {
    const failed = build("failed", { failedCheck: "Step openroad generatepdn" });
    const problems = [{ id: "p", source: "build", severity: "error", job: failed.job, action: "settings.asic", message: "Step openroad generatepdn failed: The chip area is too small for the power lines. (LibreLane exited with code 2)" }] as never;
    expect(nextStep(project({ results: [sim("passed"), failed], problems }), [], READY)).toMatchObject({ label: "Open these settings", detail: "The chip area is too small for the power lines.", command: "run.failure", args: { job: failed.job } });
  });
});
