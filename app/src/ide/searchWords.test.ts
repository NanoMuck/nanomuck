import { describe, expect, it } from "vitest";
import { filterCommands } from "../components/CommandPalette";
import type { Problem, ProjectResult, ResultState } from "../types";
import { PANELS, paletteEntries, primaryAction, type CommandContext, type CommandState, type PanelId } from "./commands";
import { LAYOUT_RUNS } from "./layoutRuns";
import { nextStep, TIMING_STEP, type NextProject } from "./nextStep";
import { OTHER_NAMES, otherNames } from "./searchWords";

const open = Object.fromEntries(PANELS.map(panel => [panel.id, false])) as Record<PanelId, boolean>;
const state = (patch: Partial<CommandState> = {}): CommandState => ({
  project: true, file: true, workspace: true, dirty: true, busy: false, domain: "digital", hasBench: true, benchTool: true, asic: true, design: true,
  chip: false, sdc: false, blocks: ["core"], flowJob: "asic", editor: true, outputActive: true, nativeVisible: false, trashed: true, selection: "clk",
  expanded: false, crossProbe: false, embedded: true, stage: "write", theme: "dark", palette: "mint", density: "comfortable", zoom: 110, canZoom: true, open, ...patch,
});
const list = (patch: Partial<CommandState> = {}) => paletteEntries({ state: state(patch), context: {} as CommandContext });
const first = (query: string, patch: Partial<CommandState> = {}) => filterCommands(list(patch), query)[0]?.id;

/** Every answer of `nextStep` that has a text of its own, with the view it is given in: all states of the results, targets, tools and runs. */
const waiting = new Set<string>();
function buttons(): Map<string, { label: string; command: string; domain: NextProject["domain"] }> {
  const all = new Map<string, { label: string; command: string; domain: NextProject["domain"] }>();
  const result = (kind: string, value: ResultState): ProjectResult => ({ kind, label: kind, state: value, detail: "", job: `${kind}-1`, status: value === "running" ? "running" : "succeeded" });
  const finding = (n: number): Problem => ({ id: `p${n}`, source: "build", severity: "warning", message: "finding", job: "asic_flow-1", scope: "current" });
  const states: ResultState[] = ["not_run", "stale", "running", "failed", "review", "passed"];
  const kinds = { digital: "simulation", analog: "analog_simulation", layout: "layout_verification" } as const;
  const ready = { connected: true, simulator: true, builder: true };
  const add = (project: NextProject | null, runs: Parameters<typeof nextStep>[1] = [], setup: Parameters<typeof nextStep>[2] = ready) => {
    const { label, command, waits } = nextStep(project, runs, setup), domain = project?.domain ?? "digital";
    if (waits) return waiting.add(label); // it cannot be pressed
    all.set(`${label}|${command}|${domain}`, { label, command, domain });
  };
  for (const domain of ["digital", "analog", "layout"] as const) for (const hasBench of [true, false]) for (const hasAsic of [true, false]) {
    const base: NextProject = { domain, hasBench, hasAsic, target: "none", results: null, problems: [], evidence: {} };
    add(base);
    add({ ...base, unread: "no such file" });
    for (const setup of [{ ...ready, connected: false }, { ...ready, connected: false, offline: true }]) add(base, [], setup);
    for (const state of ["other_version", "off", "no_answer"]) add({ ...base, results: [result(kinds[domain], "not_run")] }, [], { ...ready, simulator: false, simulatorIssue: { state, detail: "" } });
    add({ ...base, results: [result(kinds[domain], "passed"), result("asic_flow", "passed"), { ...result("digital_verification", "stale"), underlying: "failed" }] });
    for (const kind of ["asic_flow", "simulation", "setup"]) add(base, [{ id: "r", kind, status: "running" }]);
    for (const open of domain === "digital" ? ["rtl_lint", ""] : ["layout_verification", "post_layout_simulation", "rc_transient", ""]) // one check left, or none
      if (hasBench && !hasAsic && open !== kinds[domain]) add({ ...base, results: [result(kinds[domain], "passed"), ...(open ? [result(open, "not_run")] : [])] });
    add({ ...base, results: [{ ...result(kinds[domain], "not_run"), empty: "layout/cell.mag" }] });
    // The way to a first chip with an own circuit (nextStep.way.test.ts): the code, a test, the proofs, the times, the chip.
    const timed = (extra: Partial<ProjectResult>): NextProject => ({ ...base, hasDesign: true, hasAsic: true, hasBench: true, results: [result(kinds[domain], "passed"), result("asic_flow", "not_run")], timing: { ...result("timing_check", "review"), ...extra } });
    for (const extra of [{ state: "not_run" as const }, { state: "failed" as const }, { judgedNs: -1 }]) add(timed(extra));
    for (const more of [[], [result("rtl_lint", "not_run")], [result("rtl_lint", "failed")], [result("digital_verification", "not_run")],
      [{ ...result("digital_verification", "not_run"), parts: [{ mode: "cdc", label: "Clock and reset review", state: "not_run" as const, detail: "" }] }],
      [{ ...result("digital_verification", "failed"), parts: [{ mode: "formal", label: "Formal check", state: "failed" as const, ending: "not_checked" as const, detail: "", status: "failed" }] }]]) add({ ...base, hasDesign: true, results: [...(hasBench ? [result(kinds[domain], "passed")] : []), ...more] });
    add({ ...base, hasDesign: false, results: [] });
    add(base, [{ id: "r", kind: "asic_flow", status: "running", toStep: TIMING_STEP }]);
    add({ ...base, hasAsic: true, hasBench: false, results: [result("asic_flow", "failed")], problems: [{ ...finding(5), source: "build" as const, severity: "error" as const, job: "asic_flow-1", action: "settings.asic" }] });
    for (const simulated of states) for (const built of states) for (const rtl of ["not_run", "passed"] as const) for (const target of ["none", "tinytapeout", "waferspace", "chip", "microfabrication"])
      for (const problems of [[], [finding(1)], [finding(1), finding(2), finding(3)], [{ ...finding(4), source: "simulation" as const, severity: "error" as const, job: `${kinds[domain]}-1`, file: "gone.sv", action: "settings.design" }]]) for (const check of ["setup", "hold", null]) for (const sdc of [null, "chip.sdc"]) for (const tools of [true, false])
        add({ ...base, target, problems, sdc, evidence: { "asic_flow-1": { relevant: !!check, check, constraint: null } }, results: [result(kinds[domain], simulated), ...(domain === "digital" ? [] : [result("simulation", rtl)]), result("asic_flow", built)] }, [],
          { ...ready, simulator: tools, builder: tools });
  }
  add(null);
  return all;
}

/** Buttons whose command needs a run or a file, so the search does not list it, and the row that leads to the same place. */
const LEADS_THERE: Record<string, string> = {
  "Open failing check": "view.problems", "Open the list of files": "project.settings", "Open these settings": "project.settings", "Open evidence": "tools.run-review", "Show the early pins": "tools.run-review", "Edit clock constraint": "panel.go.flow",
  "Retry connection": "tools.readiness", "Reconnecting": "tools.readiness",
};
// @ts-ignore no types of Node in the window's program
const { readFileSync } = await import("node:fs");
/** The texts in quotes of one property, as they are written in the source. */
const written = (file: string, property: RegExp) => [...(readFileSync(file, "utf8") as string).matchAll(property)].flatMap(match => [...match[1]!.matchAll(/"([A-Z][^"]+)"/g)].map(text => text[1]!));

describe("the words on the big button", () => {
  const texts = buttons();
  it("are all met here: no text of nextStep.ts is left out", () => {
    const labels = written("src/ide/nextStep.ts", /\blabel: (.*?)(?:, (?:detail|command|noun)\b| \}|$)/gm);
    expect(labels.length).toBeGreaterThan(20);
    const met = new Set([...texts.values()].map(text => text.label).concat(...waiting));
    expect(labels.filter(label => !met.has(label))).toEqual([]);
    for (const label of ["Review 1 finding", "Review 3 findings"]) expect(met).toContain(label);
  });
  // In the Analog and Layout view "Simulate RTL" starts a command of its own, which commands.ts has to list there.
  it.each([...texts.values()].filter(text => text.command !== "run.simulate").map(text => [text.label, text.domain, text.command] as const))("%s (%s) finds its command first", (label, domain, command) => {
    const visible = list({ domain }).some(entry => entry.id === command) ? command : LEADS_THERE[label];
    expect(visible, `the search does not list ${command}: say in LEADS_THERE which row leads there`).toBeDefined();
    expect(first(label, { domain })).toBe(visible);
    expect(first(label.toUpperCase(), { domain, busy: true })).toBe(visible); // also while the row is grey
  });
  it("and those on the button of Run output, and before the results are read", () => {
    const labels = written("src/App.tsx", /\brunLabel=\{([^}]*)\}/g);
    expect(labels).toEqual(expect.arrayContaining(["Run SPICE", "Simulate", "Run all tests"]));
    for (const label of labels) expect(first(label, { domain: label.includes("SPICE") ? "analog" : "digital", tests: label === "Run all tests" }), label).toBe("run.primary");
    for (const run of Object.values(LAYOUT_RUNS)) expect(first(run.button, { domain: "layout" }), run.button).toBe(run.command);
    for (const domain of ["digital", "analog", "layout"] as const) expect(first(primaryAction(state({ domain })).label, { domain })).toBe("run.primary");
  });
  it("and those of a project with several tests, also beside a circuit", () => {
    const tests = { tests: true, failedTests: true };
    expect(first(primaryAction(state(tests)).label, tests)).toBe("run.primary");
    expect(first("Run all tests", { ...tests, domain: "analog" })).toBe("run.simulate");
    expect(first("Run failed tests again", tests)).toBe("run.failedTests");
  });
});

describe("the search over the real list", () => {
  it("a name of one view does not start a run of another kind in the next one", () => {
    expect(first("Run simulation", { domain: "layout" })).not.toBe("run.primary");
    expect(first("DRC + Extract + LVS", { domain: "layout" })).toBe("run.primary");
    for (const domain of ["digital", "analog"] as const) expect(first("DRC + Extract + LVS", { domain })).not.toBe("run.primary");
  });
  it("finds every command first by its own title, typed in full", () => {
    // "Simulate" is a stage and the button of Run output: the run stands first.
    for (const entry of list()) if (entry.id !== "stage.simulate") expect(first(entry.label), entry.label).toBe(entry.id);
    expect(filterCommands(list(), "Simulate").slice(0, 2).map(entry => entry.id)).toEqual(["run.primary", "stage.simulate"]);
  });
  it("shows no row without the word", () => {
    const labels = (query: string) => filterCommands(list(), query).map(entry => entry.label);
    expect(labels("NAND")).toEqual(["Go to Learn: first gates from NAND", "Learn: first gates from NAND (6 labs)…"]);
    for (const query of ["build a computer", "nand2tetris"]) expect(["panel.go.learning", "tools.learning"]).toContain(first(query));
    expect(first("delete")).toBe("file.trash");
    expect(first("delete file")).toBe("file.trash");
    for (const query of ["step", "gate", "close project", "export"]) for (const entry of filterCommands(list(), query)) {
      const text = [entry.label, entry.group, ...(entry.keywords ?? []), ...otherNames(entry)].join(" ").toLowerCase();
      for (const word of query.split(" ")) expect(text, `${query}: ${entry.label}`).toContain(word);
    }
  });
  it("gives other names only to commands that are listed", () => {
    const listed = new Set(list().map(entry => entry.id));
    expect(Object.keys(OTHER_NAMES).filter(id => !listed.has(id))).toEqual([]);
  });
});
