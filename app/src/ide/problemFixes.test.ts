import { PARAMETER_GROUPS } from "../components/KeyParameters";
import { describe, expect, it } from "vitest";
import { COMMANDS } from "./commands";
import { CHECK_FIXES, fixesFor, recheckResult, sizeFix } from "./problemFixes";

const pipeline = Object.values(import.meta.glob("../../../daemon/nanomuckd/pipeline.py", { query: "?raw", import: "default", eager: true }))[0] as string;
const constraints = Object.values(import.meta.glob("../../../daemon/nanomuckd/constraints.py", { query: "?raw", import: "default", eager: true }))[0] as string;
const size = Object.values(import.meta.glob("../../../daemon/nanomuckd/chip_size.py", { query: "?raw", import: "default", eager: true }))[0] as string;
const panel = Object.values(import.meta.glob("../components/ProjectSettingsPanel.tsx", { query: "?raw", import: "default", eager: true }))[0] as string;
const problem = (check: string, more = {}) => ({ check, job: "asic-1", severity: "warning" as const, scope: "current" as const, ...more });
const labels = (...args: Parameters<typeof fixesFor>) => fixesFor(...args).map(fix => fix.label);

describe("the fixes of a problem", () => {
  it("offers to check a chip's pad ring again, and to list the places", () => {
    for (const check of ["magic_drc", "illegal_overlap"]) expect(labels(problem(check), true)).toEqual(["Check the pad ring again", "Show locations"]);
    expect(labels(problem("pad_rails"), true)).toEqual(["Check the pad ring again"]);
    expect(labels(problem("magic_drc"), false)).toEqual(["Show locations"]); // no pad ring of its own: nothing to check again
  });
  it("a test that printed FAIL has a button to what it printed", () => {
    const said = { severity: "error" as const, job: "sim-1", action: "run.log", message: "The test says that it failed: FAIL: got 3." };
    expect(fixesFor(said, false)).toEqual([expect.objectContaining({ kind: "command", command: "run.log", label: "Open Run output" })]);
    expect(fixesFor({ ...said, severity: "info" }, false)).toEqual([]);
  });
  it("offers no setting for an earlier build, and nothing for what is only for information", () => {
    expect(labels(problem("setup", { scope: "historical" }), false)).toEqual([]);
    expect(labels(problem("magic_drc", { severity: "info" }), true)).toEqual([]);
    expect(labels({ severity: "error" }, true)).toEqual([]);
  });
  it("a design problem with a file offers to use it", () => {
    const missing = { severity: "error" as const, message: "Module debounce is in src/debounce.sv, which the project does not use yet" };
    expect(fixesFor({ ...missing, useFile: "src/debounce.sv" }, false)).toEqual([{ kind: "use-file", file: "src/debounce.sv", label: "Use src/debounce.sv", title: expect.stringContaining("Nothing runs") }]);
    expect(fixesFor({ ...missing, useFile: "src/debounce.sv", job: "sim-1" }, true)).toHaveLength(1);
    expect(fixesFor(missing, false)).toEqual([]);
  });
  it("the offer says whether the design itself needs the file, also when a simulation asked for it", () => {
    const missing = { severity: "error" as const, message: "The module debounce is missing", useFile: "tb/debounce.sv" };
    expect(fixesFor({ ...missing, useFor: "design", job: "sim-1" }, false)).toMatchObject([{ kind: "use-file", file: "tb/debounce.sv", useFor: "design" }]);
    const test = fixesFor({ ...missing, useFor: "test", job: "sim-1" }, false)[0];
    expect(test).toMatchObject({ kind: "use-file", useFor: "test" });
    expect(test).not.toHaveProperty("design");
  });
  it("offers each module that can stand at the top, the best one first", () => {
    const wrong = { severity: "error" as const, message: "No file of the simulation has the module cpu_tb.", useTop: { at: "simulation.top", names: ["small_cpu_tb", "reset_check"] } };
    expect(fixesFor(wrong, false)).toEqual([
      { kind: "use-top", at: "simulation.top", name: "small_cpu_tb", label: "Use small_cpu_tb as top", title: "Writes small_cpu_tb into the project settings as the top module of the simulation. Nothing runs." },
      expect.objectContaining({ kind: "use-top", name: "reset_check" })]);
    expect(fixesFor({ ...wrong, useTop: { at: "simulation.moreTests.1.top", names: ["reset_tb"] } }, false)[0]!.title).toBe("Writes reset_tb into the project settings as the top module of the test. Nothing runs.");
    expect(fixesFor({ ...wrong, severity: "info" }, false)).toEqual([]); // of an older state of the project
  });
  it("says for a data file and for a folder to which list it goes", () => {
    const title = (useFor: "data" | "headers" | "proof") => fixesFor({ severity: "error", useFile: "x", useFor }, false)[0]!.title;
    expect(title("data")).toBe("Adds the file to the data files of the project. Nothing runs.");
    expect(title("headers")).toBe("Adds the folder to the project's include folders. Nothing runs.");
    expect(title("proof")).toBe("Adds the file to the files of the proof. Nothing runs.");
  });
  it("says in one sentence what a check came to", () => {
    const job = (...checks: [string, string][]) => ({ buildEvidence: { checks: checks.map(([id, status]) => ({ id, status, label: id })) } }) as unknown as Parameters<typeof recheckResult>[0];
    expect(recheckResult(job(["magic_drc", "passed"], ["illegal_overlap", "passed"], ["pad_rails", "passed"], ["startup", "review"]))).toMatch(/no fault\. Still open in this build: startup\./);
    expect(recheckResult(job(["magic_drc", "passed"], ["pad_rails", "passed"]))).toMatch(/no fault\. Every check of this build passed\./);
    expect(recheckResult(job(["magic_drc", "passed"], ["pad_rails", "failed"]))).toMatch(/^Checked again\. Still open: pad_rails\./);
    // Magic's checks belong to every build: without a pad ring nothing is said of one, and what is open is named.
    expect(recheckResult(job(["magic_drc", "passed"], ["illegal_overlap", "passed"], ["constraints", "missing"]))).toMatch(/^Checked again\. Still open: constraints/);
    expect(recheckResult(job(["magic_drc", "passed"]))).toBe("Checked again. Every check of this build passed.");
    // A build that LibreLane ended with an error stays refused, however good its checks are.
    expect(recheckResult({ ...job(["magic_drc", "passed"]), errorDetails: { errorCode: "librelane-exit-2" } as never })).toBe("Checked again. No check that ran is open, but LibreLane ended this build with an error, so it stays not accepted.");
  });
  it("offers the clock for a path that is too slow, never for one that is too fast", () => {
    expect(labels(problem("setup"), false)).toEqual(["Change the clock", "Open timing repair"]);
    expect(labels(problem("hold"), false)).toEqual(["Open hold repair"]);
  });
  it("offers only what can be done in this project", () => {
    expect(labels(problem("constraints"), false)).toEqual(["Create timing constraints"]);
    expect(CHECK_FIXES.constraints[0].title).toContain("The build you have is out of date then.");
    expect(fixesFor(problem("constraints"), false, "asic/top.sdc")).toMatchObject([{ command: "open.file", file: "asic/top.sdc" }]);
    expect(labels(problem("constraints"), true)).toEqual(["Open the clock settings"]);
    expect(labels(problem("constraints"), true, "asic/chip.sdc")).toEqual(["Open the constraints file"]); // the chip was built with it
    expect(labels(problem("constraints"), false, undefined, "wafer-space-gf180-run3")).toEqual(["Open wafer.space settings"]);
    expect(labels(problem("illegal_overlap"), false)).toEqual([]); // no list of places without a pad ring
    expect(labels(problem("density"), false)).toEqual(["Change density"]);
    expect(labels(problem("fill_drc"), true)).toEqual(["Show locations", "Open chip finishing"]);
  });
  it("opens the very setting that a finding is about, and only one that the panel has", () => {
    expect(fixesFor(problem("max_slew"), false)).toMatchObject([{ kind: "parameter", name: "RUN_POST_GRT_DESIGN_REPAIR" }]);
    const known = PARAMETER_GROUPS.flatMap(group => group.names);
    for (const [check, fixes] of Object.entries(CHECK_FIXES)) for (const fix of fixes) if (fix.kind === "parameter") expect(known, check).toContain(fix.name);
  });
  it("leads to the names of the pins when the chip was built without the timing file", () => {
    const words = /^NOT_PINS = "(.+)"$/m.exec(constraints)![1]!;
    const fixes = fixesFor(problem("constraints", { message: `Timing constraints: Complete, but generic: LibreLane's defaults apply. asic/top.sdc ${words}, so this build did not use it.` }), true, "asic/top.sdc");
    expect(fixes).toMatchObject([{ command: "tools.chip", label: "Open Chip & pads" }, { command: "open.file", file: "asic/top.sdc" }]);
    expect(fixes[1]!.title).toBe("Opens asic/top.sdc. Write every line with the names of the pins of the chip, remove the old names, and build again.");
  });
  it("opens Chip & pads for a build that the plan or the size of the chip has stopped", () => {
    const stopped = { severity: "error", scope: "current", job: "asic-1", action: "tools.chip", message: "Chip plan: The pads clk_pad and rst_pad would overlap at the bottom left corner." } as const;
    expect(fixesFor(stopped, true)).toMatchObject([{ kind: "command", command: "tools.chip", label: "Open Chip & pads" }]);
    expect(fixesFor({ ...stopped, severity: "info", scope: "historical" }, true)).toEqual([]);
    expect(fixesFor({ ...stopped, action: "run.steps" }, true)).toEqual([]);
  });
  it("opens Setup and health for a build that the tools of this PC have stopped", () => {
    const stopped = { severity: "error", scope: "current", job: "asic-1", action: "tools.readiness", message: "Yosys is not installed in the runtime. Run setup (Setup and health), then build again." } as const;
    // A tool can also be there and give no answer, so the button does not say that one is missing.
    expect(fixesFor(stopped, true)).toEqual([{ kind: "command", command: "tools.readiness", label: "Open Setup and health", title: "Shows what is ready on this PC and what is not. Set that up there, then build again." }]);
    expect(COMMANDS.some(command => command.id === "tools.readiness")).toBe(true);
    expect(fixesFor({ ...stopped, severity: "info", scope: "historical" }, true)).toEqual([]);
    expect(fixesFor({ severity: "error", action: "tools.readiness", message: "The runtime does not answer." }, true)).toEqual([]); // the setup itself, no build
  });
  it("opens the size of the chip, the tile or the slot for a build whose gates found no place", () => {
    const full = { severity: "error", scope: "current", job: "asic-1", message: "The design is too full for the chip area: not all gates could be placed." } as const;
    const place = /^WHERE = "(.+)"$/m.exec(size)![1]!, fixes = (more: object) => fixesFor({ ...full, ...more }, false);
    expect(fixes({ action: "settings.asic", hint: `Give the chip more area: ${place}, width and height.` })).toMatchObject([{ kind: "settings", section: "asic", field: "asic.dieArea", label: "Open the size of the chip" }]);
    expect(fixes({ action: "tools.tinytapeout", hint: "A tile has a fixed size." })).toMatchObject([{ kind: "command", command: "tools.tinytapeout", label: "Open Tiny Tapeout" }]);
    expect(fixes({ action: "tools.waferspace", hint: "A slot has a fixed size." })).toMatchObject([{ kind: "command", command: "tools.waferspace", label: "Open wafer.space settings" }]);
    expect(COMMANDS.map(command => command.id)).toEqual(expect.arrayContaining(["tools.tinytapeout", "tools.waferspace"]));
    // One press is better than a page of settings, when the service knows the size.
    expect(fixes({ action: "settings.asic", useSize: [140, 140] })).toMatchObject([{ kind: "size", size: [140, 140], label: "Use 140×140 µm" }]);
    for (const action of ["settings.asic", "tools.tinytapeout", "tools.waferspace"]) {
      expect(fixes({ action, severity: "info", scope: "historical" }), action).toEqual([]); // of an earlier build
      expect(fixes({ action, job: undefined }), action).toEqual([]); // a finding about the settings, not about a build
    }
  });
  it("opens the variable that fixes the room, where another width and height would change nothing", () => {
    const names = /^FRAMES = \("(\w+)", "(\w+)"\)/m.exec(size)!.slice(1);
    expect(names).toHaveLength(2);
    for (const name of names) {
      const hint = `The setting ${name} of this build fixes the room, so another width and height change nothing.`;
      expect(sizeFix(hint), name).toMatchObject({ kind: "settings", section: "asic", field: "asic.overrides", label: "Open the build settings" });
      expect(fixesFor({ severity: "error", scope: "current", job: "asic-1", action: "settings.asic", hint }, false)).toEqual([sizeFix(hint)]);
    }
    expect(size).toContain('f"The setting {own} of this build fixes the room, so another width and height "');
  });
  it("names the field of the clock, not only its section", () => {
    const [clock] = fixesFor(problem("setup"), false), [frame] = fixesFor(problem("constraints"), true);
    expect([clock, frame]).toMatchObject([{ kind: "settings", section: "asic", field: "asic.clock.periodNs" }, { kind: "settings", section: "asic", field: "asic.clock.periodNs" }]);
    expect(fixesFor(problem("antenna"), false)[0]).not.toHaveProperty("field");
  });
  it("opens sections that the project settings have", () => {
    const sections = panel.split("const sections:")[1]!.split("\n};")[0]!;
    for (const [check, fixes] of Object.entries(CHECK_FIXES)) for (const fix of fixes) if (fix.kind === "settings") expect(sections, check).toContain(`\n  ${fix.section}: [`);
  });
  it("has an answer for every check of a build", () => {
    const known = pipeline.split("CHECK_STAGE = {")[1]!.split("\n}")[0]!.match(/"([a-z_]+)":/g)!.map(name => name.slice(1, -2));
    expect(known.length).toBeGreaterThan(20);
    expect(known.filter(check => !(check in CHECK_FIXES))).toEqual([]);
    // Those without a button have a report to open, a change of the RTL, or are for the circuit board to answer.
    expect(known.filter(check => !labels(problem(check), true).length).sort()).toEqual(["cdc", "lvs", "start_values", "startup", "xor"]);
  });
  it("knows only checks that the service has, and commands that exist", () => {
    const hints = pipeline.split("CHECK_STAGE = {")[1]!.split("\n}")[0]!;
    for (const [check, fixes] of Object.entries(CHECK_FIXES)) {
      expect(hints, check).toContain(`"${check}"`);
      for (const fix of fixes) if (fix.kind === "command") expect(COMMANDS.some(command => command.id === fix.command), check).toBe(true);
    }
  });
});
