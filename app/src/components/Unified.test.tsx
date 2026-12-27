// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Problem, ProjectOverview } from "../types";
import { Dashboard, resultActionLabel, resultChip } from "./Dashboard";
import { openFindings, type NextStep } from "../ide/nextStep";
import { ProblemsDock, filterProblems } from "./ProblemsDock";
import { ResultsBrowser, artifactCategory } from "./ResultsBrowser";
import { api } from "../api/client";
import type { Job } from "../types";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root | null = null;
async function mount(element: React.ReactElement) {
  const host = document.createElement("div"); document.body.append(host);
  root = createRoot(host);
  await act(async () => { root!.render(element); });
  return host;
}
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = null; document.body.innerHTML = ""; vi.restoreAllMocks(); });
const button = (host: HTMLElement, text: string) => [...host.querySelectorAll("button")].find((item) => item.textContent?.includes(text))!;

const problems: Problem[] = [
  { id: "d1", source: "design", severity: "error", message: "Module missing_block is not defined in any source", file: "rtl/asic/asic_soc.sv", line: 42, action: "open.file" },
  { id: "b1", source: "build", severity: "warning", message: "Max slew: 24621 core pins", job: "asic-1", check: "max_slew", step: "54-openroad-stapostpnr", action: "run.steps", waivable: true, waiver: null },
  { id: "b2", source: "build", severity: "info", message: "Max capacitance: 477 pins", job: "asic-1", check: "max_cap", action: "run.steps", waivable: true,
    waiver: { check: "max_cap", job: "asic-1", reason: "Clock leaf buffers drive their own load", author: "Ada", date: "2026-10-11" } },
];
const overview: ProjectOverview = {
  name: "RV", root: "C:/p/rv",
  target: { kind: "waferspace", title: "wafer.space GF180MCU Run 3", detail: "1x1 slot", deadline: "2026-12-16", action: "tools.waferspace" },
  technology: { pdk: "gf180mcuD", scl: "gf180mcu_fd_sc_mcu7t5v0", clockNs: 150, top: "chip_core" },
  results: [
    { kind: "simulation", label: "RTL simulation", state: "passed", detail: "RTL simulation passed.", job: "sim-1", waveform: "runs/s/counter.vcd" },
    { kind: "asic_flow", label: "ASIC build", state: "review", detail: "Accepted; 1 item(s) to review: Max slew", job: "asic-1" },
  ],
  problems, counts: { error: 1, warning: 1, info: 1 },
  guide: [{ number: 1, title: "Choose a fabrication target", status: "done", detail: "wafer.space", action: null, evidence: null }],
  next: { number: 3, title: "Design and test the blocks", status: "todo", detail: "No simulation has run yet.", action: "run.simulate", evidence: null },
  waivers: [problems[2].waiver!], runs: [],
};

/** No next step to point at: the rows show only their own actions. */
const reading: NextStep = { state: "reading", label: "Reading the project", detail: "Reading the saved results.", command: "run.primary", starts: false, row: null, waits: "The project is still being read." };
const reviewStep: NextStep = { state: "review-findings", label: "Review 1 finding", detail: "Nothing else is next until these are reviewed.", command: "view.problems", args: { source: "build" }, starts: false, row: "asic_flow" };
function dashboard(patch: Partial<React.ComponentProps<typeof Dashboard>> = {}) {
  return <Dashboard overview={overview} next={reading} nextReason={true} onNext={vi.fn()} onAction={vi.fn()} onOpenProblems={vi.fn()} onRefresh={vi.fn()} {...patch} />;
}

describe("dashboard", () => {
  it("says the clock in the words of the other pages, and no number for an impossible one", async () => {
    const host = await mount(dashboard()), clock = () => [...host.querySelectorAll("dt")].find(item => item.textContent === "Clock")!.nextElementSibling!.textContent;
    expect(clock()).toBe("150 ns (6.67 MHz)");
    for (const [clockNs, said] of [[0.025, "0.025 ns (far too fast for any chip here)"], [0.5, "0.5 ns (2 GHz)"], [undefined, "—"]] as const) {
      await act(async () => { root!.render(dashboard({ overview: { ...overview, technology: { ...overview.technology, clockNs } } })); });
      expect(clock()).toBe(said);
    }
  });
  it("offers the layout of a build that recorded one, and of no other", async () => {
    const onOpenLayout = vi.fn();
    const built = (layout: string | null): ProjectOverview => ({ ...overview, results: [overview.results[0], { ...overview.results[1], layout }] });
    const host = await mount(dashboard({ overview: built("runs/a/final/gds/counter.gds"), onOpenLayout }));
    const layouts = () => [...host.querySelectorAll("button")].filter(item => item.textContent === "Layout");
    expect(layouts()).toHaveLength(1);
    await act(async () => layouts()[0].click());
    expect(onOpenLayout).toHaveBeenCalledWith("asic-1");
    await act(async () => { root!.render(dashboard({ overview: built(null), onOpenLayout })); });
    expect(layouts()).toHaveLength(0);
  });
  it("offers the log instead of a waveform for a simulation that recorded none", async () => {
    const onAction = vi.fn();
    const failed: ProjectOverview = { ...overview, results: [{ ...overview.results[0], state: "failed", status: "failed", waveform: null }] };
    const host = await mount(dashboard({ overview: failed, onAction }));
    expect([...host.querySelectorAll("button")].some(item => item.textContent === "Waveform")).toBe(false);
    await act(async () => button(host, "Open log").click());
    expect(onAction).toHaveBeenCalledWith("run.log");
  });
  it("says of several tests once which of them failed, also when that is the next step", async () => {
    const parts = [{ mode: "Reset", label: "Reset", state: "failed" as const, detail: "It says no." }], row = { ...overview.results[0]!, state: "failed" as const, detail: "1 of 2 tests failed: Reset.", parts };
    const next: NextStep = { state: "simulation-failed", label: "Open failing check", detail: row.detail, command: "run.failure", starts: false, row: row.kind };
    const host = await mount(dashboard({ overview: { ...overview, results: [row] }, next })), said = () => host.querySelector(".dash-next-row .dash-detail")!.textContent;
    expect(said()).toBe("1 of 2 tests failed: Reset.");
    await act(async () => { root!.render(dashboard({ overview: { ...overview, results: [row] }, next: { ...next, detail: "A file is missing." } })); });
    expect(said()).toBe("1 of 2 tests failed: Reset.A file is missing."); // the second one is a line of its own
  });
  it("says of several tests which of them failed, shows them and runs them all", async () => {
    const onAction = vi.fn(), part = (label: string, more: object = {}) => ({ mode: label, label, state: "passed" as const, detail: "Passed.", ...more });
    const row = { ...overview.results[0]!, state: "failed" as const, detail: "1 of 2 tests failed: Reset.", parts: [part("Counts up", { job: "sim-1" }), part("Reset", { job: "sim-2", state: "failed" })] };
    const host = await mount(dashboard({ overview: { ...overview, results: [row] }, onAction })), line = () => host.querySelector(".dash-results tbody tr")!;
    const buttons = () => [...line().querySelectorAll("button")].map(item => item.textContent);
    expect(line().textContent).toContain("1 of 2 tests failed: Reset.");
    expect(buttons()).toEqual(["Show the tests", "Outputs", "Run all tests"]);
    await act(async () => button(host, "Show the tests").click());
    await act(async () => button(host, "Run all tests").click());
    expect(onAction.mock.calls).toEqual([["run.log"], ["run.simulate", { job: "sim-1" }]]);
    // One test has not run: the row names no run of its own.
    const open = { ...row, state: "not_run" as const, detail: "1 of 2 tests has not run yet: Reset.", job: undefined, waveform: undefined, parts: [part("Counts up", { job: "sim-1" }), part("Reset", { state: "not_run" })] };
    await act(async () => { root!.render(dashboard({ overview: { ...overview, results: [open] } })); });
    expect([line().textContent!.includes(open.detail), buttons()]).toEqual([true, ["Show the tests", "Run all tests"]]);
    await act(async () => { root!.render(dashboard({ overview: { ...overview, results: [{ ...open, parts: [part("Counts up", { state: "not_run" })] }] } })); });
    expect(buttons()).toEqual(["Run all tests"]);
    // The digital checks have parts, too, and stay as they were.
    await act(async () => { root!.render(dashboard({ overview: { ...overview, technology: {}, results: [{ ...row, kind: "digital_verification", label: "Digital checks" }] } })); });
    expect([line().textContent!.includes(row.detail), buttons()]).toEqual([false, ["Outputs", "Open"]]);
  });
  it("opens the view that starts the run, for each run of a drawing and for SPICE", async () => {
    const onAction = vi.fn(), row = (kind: string) => ({ kind, label: kind, state: "not_run", detail: "Not run yet." }) as ProjectOverview["results"][number];
    const host = await mount(dashboard({ overview: { ...overview, results: ["layout_verification", "post_layout_simulation", "rc_transient", "analog_simulation"].map(row) }, onAction }));
    for (const open of [...host.querySelectorAll<HTMLButtonElement>(".dash-result-actions button")].filter(item => item.textContent === "Open")) await act(async () => open.click());
    expect(onAction.mock.calls).toEqual([["tools.layout", { layoutRun: "verification" }], ["tools.layout", { layoutRun: "transient" }], ["tools.layout", { layoutRun: "rc" }], ["tools.analog", { job: undefined }]]);
  });
  it("blocks a row's own run only when the shell gives a reason, shows it, and offers to ask again", async () => {
    const runs: ProjectOverview = { ...overview, results: [overview.results[0], { kind: "asic_flow", label: "ASIC build", state: "not_run", detail: "Not run yet." }] };
    const onAction = vi.fn(); const onCheckTools = vi.fn();
    const own = (host: HTMLElement, text: string) => [...host.querySelectorAll("button")].find((item) => item.textContent === text)!;
    const draw = (notReady?: Record<string, string>) => act(async () => { root!.render(dashboard({ overview: runs, onAction, onCheckTools, notReady })); });
    const host = await mount(dashboard({ overview: runs, onAction, onCheckTools }));
    // Nothing said (ready, still asked, or unknown): both are as usable as before.
    for (const name of ["Run again", "Run"]) { expect(own(host, name).disabled).toBe(false); await act(async () => own(host, name).click()); }
    expect(onAction.mock.calls.map(([action]) => action)).toEqual(["run.simulate", "run.build"]);
    onAction.mockClear();
    await draw({ "run.simulate": "The simulator is not ready.", "run.build": "The build tools are not ready." });
    for (const [name, why] of [["Run again", "The simulator is not ready."], ["Run", "The build tools are not ready."]]) {
      const run = own(host, name);
      expect(run.disabled).toBe(true);
      expect(run.title).toBe(why);
      expect(host.querySelector(`#${run.getAttribute("aria-describedby")}`)?.textContent).toBe(why);
      await act(async () => run.click());
    }
    expect(onAction).not.toHaveBeenCalled();
    // Looking at what the last run recorded is never blocked.
    expect(own(host, "Waveform").disabled).toBe(false);
    expect(own(host, "Outputs").disabled).toBe(false);
    await act(async () => own(host, "Check again").click());
    expect(onCheckTools).toHaveBeenCalledTimes(1);
  });

  it("shows distinct result states and highlights the one next step in the Journey", async () => {
    const onAction = vi.fn(); const onNext = vi.fn();
    const host = await mount(dashboard({ next: reviewStep, onNext, onAction }));
    expect([...host.querySelectorAll(".dash-results .ui-chip")].map((chip) => chip.textContent)).toEqual(["Passed", "Needs review"]);
    expect(host.textContent).toContain("150 ns (6.67 MHz)");
    const marked = [...host.querySelectorAll('[aria-current="step"]')];
    expect(marked).toHaveLength(1);
    expect(marked[0].textContent).toContain("ASIC build Next");
    expect(marked[0].textContent).toContain("Nothing else is next until these are reviewed.");
    expect([...marked[0].querySelectorAll("button")].map((item) => item.textContent)).toEqual(["Outputs", "Review 1 finding"]);
    // The one filled-accent button of the view is the top bar's primary: the Overview has none.
    expect(host.querySelector('[data-variant="primary"], button.primary')).toBeNull();
    // The status bar owns the problem counts.
    expect(host.textContent).not.toMatch(/blockers|checks passed|active runs|1 error/);
    expect(onNext).not.toHaveBeenCalled();
    await act(async () => { button(host, "Review 1 finding").click(); });
    expect(onNext).toHaveBeenCalledTimes(1);
    await act(async () => { button(host, "Verify & characterize").click(); });
    expect(onAction).toHaveBeenCalledWith("tools.characterization");
    expect(host.textContent).not.toContain("Fabrication target");
    expect(host.textContent).toContain("Clock leaf buffers drive their own load");
  });

  it("says why the next step cannot run and does not run it", async () => {
    const onNext = vi.fn();
    const next: NextStep = { ...reviewStep, state: "inputs-changed", label: "Re-run build", command: "run.asic", starts: true };
    const host = await mount(dashboard({ next, onNext, nextReason: "Another action is still running." }));
    const control = button(host, "Re-run build");
    expect(control.getAttribute("aria-disabled")).toBe("true");
    expect(host.textContent).toContain("Another action is still running.");
    await act(async () => { control.click(); });
    expect(onNext).not.toHaveBeenCalled();
  });

  it("adds the fabrication-target row only for the last state, with the other targets beside it", async () => {
    const onAction = vi.fn();
    const next: NextStep = { state: "choose-target", label: "Choose a fabrication target", detail: "The build passed and nothing waits for review.", command: "tools.tinytapeout", starts: false, row: "target" };
    const host = await mount(dashboard({ next, onAction }));
    const rows = [...host.querySelectorAll(".dash-journey tbody tr")];
    expect(rows).toHaveLength(3);
    expect(rows[2].getAttribute("aria-current")).toBe("step");
    expect(rows[2].textContent).toContain("Fabrication target Next");
    expect(rows[2].querySelector(".ui-chip")).toBeNull();
    await act(async () => { button(host, "wafer.space").click(); });
    await act(async () => { button(host, "Chip & pads").click(); });
    expect(onAction.mock.calls).toEqual([["tools.waferspace"], ["tools.chip"]]);
  });

  it("puts setting up or watching in a row of its own when no result is the next one", async () => {
    const next: NextStep = { state: "set-up-tools", label: "Set up tools", detail: "The NanoMuck service is not connected.", command: "tools.runtime", starts: false, row: null };
    const host = await mount(dashboard({ next }));
    const first = host.querySelector(".dash-journey tbody tr")!;
    expect(first.getAttribute("aria-current")).toBe("step");
    expect(first.textContent).toContain("Tools Next");
    expect(host.querySelectorAll('[aria-current="step"]')).toHaveLength(1);
  });

  it("is Passed only with a saved run record, and Out of date when its inputs changed", () => {
    const base = { kind: "simulation", label: "RTL simulation", detail: "recorded" };
    expect(resultChip({ ...base, state: "passed" }).status).toBe("not-run");
    expect(resultChip({ ...base, state: "passed", job: "sim-1" }).status).toBe("passed");
    expect(resultChip({ ...base, state: "stale", job: "sim-1", underlying: "passed" }).status).toBe("out-of-date");
    expect(resultChip({ ...base, state: "failed", job: "sim-1", status: "cancelled" }).status).toBe("not-run");
  });

  it("reopens the latest run's outputs without running again", async () => {
    const onAction = vi.fn();
    const host = await mount(dashboard({ onAction }));
    const rows = [...host.querySelectorAll(".dash-results tbody tr")];
    const buttons = (row: Element) => [...row.querySelectorAll("button")].map((item) => item.textContent);
    expect(buttons(rows[0])).toEqual(["Waveform", "Outputs", "Run again"]);
    expect(buttons(rows[1])).toEqual(["Outputs", "Inspect"]);
    await act(async () => { rows[0].querySelector("button")!.click(); });
    expect(onAction).toHaveBeenCalledWith("run.open", { job: "sim-1" });
    await act(async () => { [...rows[1].querySelectorAll("button")][0].click(); });
    expect(onAction).toHaveBeenCalledWith("run.outputs", { job: "asic-1" });
  });

  it("only says Run for actions that start a run", async () => {
    expect(resultActionLabel("run.simulate", "not_run")).toBe("Run");
    expect(resultActionLabel("run.simulate", "passed")).toBe("Run again");
    expect(resultActionLabel("run.build", "failed")).toBe("Run again");
    expect(resultActionLabel("run.steps", "review")).toBe("Inspect");
    expect(resultActionLabel("run.open", "passed")).toBe("Open");
    expect(resultActionLabel("tools.characterization", "not_run")).toBe("Open");
    const onAction = vi.fn();
    const recorded = { ...overview, technology: {}, results: [ // no circuit in Verilog: no line for a part that is not set up
      { kind: "characterization", label: "Characterization", state: "passed" as const, detail: "Recorded.", job: "char-1" },
      { kind: "signoff", label: "Signoff", state: "not_run" as const, detail: "Not recorded." },
    ] };
    const host = await mount(dashboard({ overview: recorded, onAction }));
    const rows = [...host.querySelectorAll(".dash-results tbody tr")];
    expect([...rows[0].querySelectorAll("button")].map((item) => item.textContent)).toEqual(["Outputs", "Open"]);
    expect([...rows[1].querySelectorAll("button")].map((item) => item.textContent)).toEqual(["Open"]);
    expect(host.textContent).not.toContain("Run again");
    await act(async () => { button(rows[0] as HTMLElement, "Open").click(); });
    expect(onAction).toHaveBeenCalledWith("run.open", { job: "char-1" });
    await act(async () => { button(rows[1] as HTMLElement, "Open").click(); });
    expect(onAction).toHaveBeenCalledWith("tools.characterization", { job: undefined });
  });

  it("keeps table and heading semantics and names the Problems shortcut truthfully", async () => {
    const onOpenProblems = vi.fn();
    const host = await mount(dashboard({ onOpenProblems }));
    expect(host.querySelector('.dashboard[aria-label="Project overview"]')).not.toBeNull();
    const tables = [...host.querySelectorAll("table.dash-results")];
    expect(tables).toHaveLength(2);
    for (const table of tables) {
      expect(table.parentElement?.classList.contains("dash-table-scroll")).toBe(true);
      expect(table.querySelectorAll("thead th[scope=col]").length).toBe(table.querySelector("tbody tr")!.children.length);
    }
    expect([...tables[0].querySelectorAll("thead th")].map((item) => item.textContent)).toEqual(["Check", "State", "Detail", "Run ID", "Actions"]);
    expect([...host.querySelectorAll("h2")].map((item) => item.textContent)).toEqual(["Journey", "Accepted findings"]);
    expect(host.querySelectorAll("h2 button")).toHaveLength(0);
    expect(host.textContent).not.toContain("Review evidence");
    await act(async () => { button(host, "Open Problems").click(); });
    expect(onOpenProblems).toHaveBeenCalledWith();
  });
});

describe("Problems dock", () => {
  it("filters, opens each problem where it lives and accepts a finding with a reason", async () => {
    const onAction = vi.fn(); const onWaive = vi.fn().mockResolvedValue(undefined);
    const host = await mount(<ProblemsDock tab="problems" problems={problems} runs={[]} height={220} onTab={vi.fn()} onAction={onAction} onWaive={onWaive}
      onRemoveWaiver={vi.fn()} onOpenRun={vi.fn()} onCancelRun={vi.fn()} onClose={vi.fn()} onResizeStart={vi.fn()} />);
    expect(host.querySelectorAll(".problem")).toHaveLength(3);
    expect(host.textContent).toContain("rtl/asic/asic_soc.sv:42");
    await act(async () => { (host.querySelector(".problem-main") as HTMLButtonElement).click(); });
    expect(onAction).toHaveBeenCalledWith(problems[0]);
    expect(host.textContent).toContain("accepted by Ada");
    await act(async () => { button(host, "Accept with reason…").click(); });
    const reason = host.querySelector("textarea[aria-label='Reason']") as HTMLTextAreaElement;
    const author = host.querySelector("input[aria-label='Your name']") as HTMLInputElement;
    const setValue = (element: HTMLInputElement | HTMLTextAreaElement, value: string) => {
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!;
      setter.call(element, value); element.dispatchEvent(new Event("input", { bubbles: true }));
    };
    // The form has the keyboard, says its rule, and a press with a part missing says which one.
    expect(document.activeElement).toBe(reason);
    expect(host.textContent).toContain("Write at least one sentence (10 letters or more).");
    await act(async () => { setValue(reason, "ok"); button(host, "Accept this finding").click(); });
    expect(host.querySelector(".waiver-form [role=alert]")!.textContent).toContain("The reason is too short");
    await act(async () => { setValue(reason, "Timing passes with these slews"); setValue(author, ""); });
    await act(async () => { button(host, "Accept this finding").click(); });
    expect(host.querySelector(".waiver-form [role=alert]")!.textContent).toContain("Write your name");
    expect(document.activeElement).toBe(author);
    expect(onWaive).not.toHaveBeenCalled();
    await act(async () => { setValue(author, "Ada"); });
    await act(async () => { button(host, "Accept this finding").click(); });
    expect(onWaive).toHaveBeenCalledWith(problems[1], "Timing passes with these slews", "Ada");
  });

  it("lists exactly the findings that the review button counted, and all of them again", async () => {
    const old = { ...problems[0], id: "old", scope: "historical" } as Problem;
    const all = [...problems, old], open = openFindings(all, "asic-1");
    const dock = (extra: object) => <ProblemsDock tab="problems" problems={all} runs={[]} height={220} onTab={vi.fn()} onAction={vi.fn()} onWaive={vi.fn()}
      onRemoveWaiver={vi.fn()} onOpenRun={vi.fn()} onCancelRun={vi.fn()} onClose={vi.fn()} onResizeStart={vi.fn()} {...extra} />;
    const host = await mount(dock({ initialOpen: { job: "asic-1" } }));
    expect(open.length).toBeGreaterThan(0); expect(open.length).toBeLessThan(all.length);
    expect(host.querySelectorAll(".problem")).toHaveLength(open.length);
    expect(host.querySelector(".dock-shown")!.textContent).toContain(`Shown: the ${open.length} open finding`);
    await act(async () => { button(host, "Show all").click(); });
    expect(host.querySelectorAll(".problem")).toHaveLength(all.length);
    expect(host.querySelector(".dock-shown")).toBeNull();
    await act(async () => root!.unmount());
    const chip = await mount(dock({ initialSource: "build" }));
    expect(chip.querySelector(".dock-shown")!.textContent).toContain("Shown: only chip build");
    await act(async () => { button(chip, "Show all").click(); });
    expect(chip.querySelectorAll(".problem")).toHaveLength(all.length);
  });

  it("filters by severity, source and text", () => {
    expect(filterProblems(problems, new Set(["error"]), "all", "")).toEqual([problems[0]]);
    expect(filterProblems(problems, new Set(["error", "warning", "info"]), "build", "")).toHaveLength(2);
    expect(filterProblems(problems, new Set(["error", "warning", "info"]), "all", "slew")).toEqual([problems[1]]);
  });
});

describe("Results library", () => {
  it("classifies recorded formats", () => {
    expect(artifactCategory({ name: "chip.vcd", path: "chip.vcd", mediaType: "text/plain" })).toBe("Waveforms");
    expect(artifactCategory({ name: "chip.gds", path: "chip.gds", mediaType: "application/octet-stream" })).toBe("Layouts");
  });
  it("isolates project history and supports opening and pinning", async () => {
    const artifact = { name: "wave.vcd", path: "wave.vcd", mediaType: "application/vnd.vcd" };
    const job = { id: "sim-one", projectRoot: "C:/p", kind: "simulation", status: "succeeded", artifacts: [artifact] } as Job;
    vi.spyOn(api, "listJobs").mockResolvedValue([job, { ...job, id: "other", projectRoot: "C:/other" }]);
    vi.spyOn(api, "earlierRuns").mockResolvedValue({ runs: [], notShown: 0 });
    const onOpen = vi.fn(), onPin = vi.fn();
    const host = await mount(<ResultsBrowser root="C:/p" descriptorPath="C:/p/p.sbproj" onOpen={onOpen} onPin={onPin} />);
    expect(host.querySelectorAll("article")).toHaveLength(1);
    await act(async () => button(host, "wave.vcd").click());
    expect(onOpen).toHaveBeenCalledWith(job, artifact);
    await act(async () => button(host, "Split →").click());
    expect(onPin).toHaveBeenCalledWith(job, artifact);
  });
});
