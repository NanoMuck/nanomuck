// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { answer, openQuestion } from "../ide/ask";
import counterJson from "../ide/fixtures/pipelineCounter.json";
import timingJson from "../ide/fixtures/pipelineTimingFailure.json";
import {
  OUTCOME_LABEL, STATE_LABEL, describeRun,
  type ExternalRecord, type PipelineManifest, type PipelineRecord, type PipelineRunSummary,
} from "../ide/pipeline";
import { PipelinePanel, type PipelinePanelProps } from "./PipelinePanel";
import { textWithInfo } from "../ui/testing";

import { ask } from "../ide/ask";
import { AskDialog } from "./AskDialog";
import { NotStarted } from "../ide/startQuestion";
vi.mock("../api/client", () => ({
  api: { listPipelines: vi.fn(), getPipeline: vi.fn(), startPipeline: vi.fn(), cancelPipeline: vi.fn(), cancelTests: vi.fn(), startJobNow: vi.fn(), cancelJob: vi.fn(), recordExternalOutcome: vi.fn(), earlierRuns: vi.fn() },
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// Real records of a real SKY130A LibreLane run of the Counter example: an accepted build with items
// to review, and a run with a 1 ns clock whose timing stage failed.
const counter = () => structuredClone(counterJson) as unknown as PipelineRecord;
const timing = () => structuredClone(timingJson) as unknown as PipelineRecord;

const project = {
  descriptorPath: "C:/p/m1.sbproj",
  descriptor: {
    schemaVersion: 1, name: "m1",
    design: { top: "counter", sources: ["src/counter.sv"], testbenches: ["tb/counter_tb.sv"] },
    simulation: { engine: "verilator", top: "counter_tb", trace: true },
    asic: { flow: "librelane", pdk: "sky130A", scl: "sky130_fd_sc_hd", clock: { port: "clk", periodNs: 10 } },
  },
} as unknown as PipelinePanelProps["project"];

const PIPELINE_ID = "pl-0123456789ab";
const COUNTER_BUILD = "asic-bcdfa72c3478";
const TIMING_BUILD = "asic-68e85053125e";

const run = (id: string, over: Partial<PipelineRunSummary> = {}): PipelineRunSummary => ({
  id, source: "build", createdAt: new Date(2026, 10, 23, 2, 9).toISOString(), status: "succeeded",
  buildJobId: id.startsWith("asic") ? id : COUNTER_BUILD, simulationJobId: null, partial: false, ...over,
});
const manifest = (status: PipelineManifest["status"] = "running", over: Partial<PipelineManifest> = {}): PipelineManifest => ({
  schemaVersion: 1, id: PIPELINE_ID, projectRoot: "C:/p", descriptorPath: project.descriptorPath,
  createdAt: "2026-11-23T02:20:00Z", completedAt: status === "running" ? null : "2026-11-23T02:21:00Z", status,
  phase: status === "running" ? "build" : "done", options: { simulate: true, toStep: null },
  simulationJobId: "sim-1", asicJobId: COUNTER_BUILD, flow: "librelane", error: null, ...over,
});
/** The counter run as it looks while a pipeline run is going: stages before `upTo` done, `upTo` running, the rest waiting. */
function inFlight(upTo: string): PipelineRecord {
  const record = counter();
  const cut = record.stages.findIndex(stage => stage.id === upTo);
  record.id = PIPELINE_ID; record.source = "pipeline"; record.status = "running";
  record.jobs = { simulation: "sim-1", build: COUNTER_BUILD };
  record.manifest = manifest("running");
  record.stages = record.stages.map((stage, index) => {
    if (stage.id === "simulation") return { ...stage, state: "passed" as const, jobId: "sim-1", detail: "The testbench finished without a failure." };
    if (index < cut || stage.id === "inputs") return stage;
    if (index === cut) return { ...stage, state: "running" as const, detail: "" };
    return { ...stage, state: "pending" as const, detail: "Not started yet.", steps: [], checks: [], metrics: [], artifacts: [] };
  });
  record.outcomes[0] = { ...record.outcomes[0], state: "running", detail: "The build is still running." };
  return record;
}
/** A project that has never been built. */
function emptyRecord(): PipelineRecord {
  const record = counter();
  record.id = null; record.status = "not_run"; record.jobs = { simulation: null, build: null };
  record.manifest = null; record.gds = null; record.tools = {}; record.createdAt = null; record.completedAt = null;
  // the inputs are always known (the daemon derives them from the project's own files)
  record.stages = record.stages.map(stage => stage.id === "inputs" ? stage : ({ ...stage, state: "not_run" as const,
    detail: "No build has run yet.", steps: [], checks: [], metrics: [], artifacts: [], jobId: null }));
  record.outcomes = record.outcomes.map(outcome => ({ ...outcome, state: "not_run" as const, detail: "Not run." }));
  return record;
}
const recorded = (status: ExternalRecord["status"], reference: string, notes = ""): ExternalRecord => ({
  schemaVersion: 1, jobId: TIMING_BUILD, status, reference, notes, recordedAt: new Date(2026, 10, 23, 4, 30).toISOString(),
  recordedBy: "user", gdsSha256: "d7c39f752c8e0136e5b8fa22291a902cf7f993b751a2438938a9fe4523f439d1", verifiedByNanoMuck: false,
});

// --- harness (the repo's own style: react-dom/client and act) ------------------------------------

let root: Root | null = null;
const host = () => document.body.firstElementChild as HTMLElement;
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
const tick = (milliseconds: number) => act(async () => { await vi.advanceTimersByTimeAsync(milliseconds); });
async function mount(props: Partial<PipelinePanelProps> = {}) {
  const all: PipelinePanelProps = { project, onOpenArtifact: vi.fn(), onInspectSteps: vi.fn(), onOpenNative: vi.fn(),
    onOpenSource: vi.fn(), ...props };
  if (!root) { const node = document.createElement("div"); document.body.append(node); root = createRoot(node); }
  await act(async () => { root!.render(<PipelinePanel {...all} />); });
  if (vi.isFakeTimers()) await tick(0); else await settle();
  return all;
}
const stage = (id: string) => host().querySelector<HTMLElement>(`li[data-stage="${id}"]`)!;
const toggle = (id: string) => stage(id).querySelector<HTMLButtonElement>("button.pl-stage-toggle")!;
const outcome = (id: string) => host().querySelector<HTMLElement>(`article[data-outcome="${id}"]`)!;
const button = (name: string | RegExp, scope: ParentNode = host()) => [...scope.querySelectorAll("button")]
  .find(item => typeof name === "string" ? item.textContent?.trim() === name : name.test(item.textContent ?? ""))!;
const field = <T extends HTMLElement = HTMLSelectElement>(label: string) => [...host().querySelectorAll("label")]
  .find(item => item.textContent?.trim().startsWith(label))!.querySelector<T>("select, input, textarea")!;
const click = (element: Element) => act(async () => { (element as HTMLElement).click(); });
const choose = (select: HTMLSelectElement, value: string) => act(async () => {
  select.value = value; select.dispatchEvent(new Event("change", { bubbles: true }));
});
const type = (input: HTMLInputElement | HTMLTextAreaElement, value: string) => act(async () => {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
const text = (element: Element | null | undefined) => (element?.textContent ?? "").trim();
const section = (title: string) => [...host().querySelectorAll("section")].find(item => text(item.querySelector("h3")) === title)!;

beforeEach(() => {
  vi.mocked(api.listPipelines).mockResolvedValue({ runs: [] });
  vi.mocked(api.getPipeline).mockResolvedValue(counter());
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null; vi.useRealTimers(); vi.resetAllMocks(); document.body.innerHTML = "";
});

describe("the recorded run", () => {
  it("lists all eleven stages of a real run, each with its own state word", async () => {
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [run(COUNTER_BUILD)] });
    await mount();
    expect(api.getPipeline).toHaveBeenCalledWith(project.descriptorPath, "latest");
    const items = [...host().querySelectorAll('ol[aria-label="Pipeline stages"] > li')];
    expect(items).toHaveLength(11);
    for (const entry of counter().stages) {
      const item = stage(entry.id);
      expect(text(item)).toContain(entry.label);
      expect(text(item.querySelector(".pl-chip"))).toBe(STATE_LABEL[entry.state]);
      expect(item.dataset.state).toBe(entry.state);
      expect(toggle(entry.id).getAttribute("aria-expanded")).toBe("false");
    }
    expect(text(stage("inputs"))).toContain("Needs review");
    expect(text(stage("simulation"))).toContain("Not run");
    expect(text(stage("rtl_checks"))).toContain("Needs review");
    for (const id of ["synthesis", "floorplan", "placement", "cts", "routing", "timing", "physical", "gds"]) {
      expect(text(stage(id).querySelector(".pl-chip"))).toBe("Passed");
    }
    expect(text(stage("synthesis"))).toContain("0.9 s");
    // a collapsed row shows one line of what happened
    expect(text(stage("simulation"))).toContain("No simulation of these files has been recorded.");
  });

  it("says which project, technology and run it is showing, with the counts of what happened", async () => {
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [run(COUNTER_BUILD)] });
    await mount();
    expect(host().querySelector(".pl-head")).toBeNull(); // the dock tab is the only header
    const header = text(host().querySelector(".pl-subtitle"));
    expect(header).toContain("m1 · top counter · sky130A / sky130_fd_sc_hd · librelane");
    const summary = host().querySelector(".pl-summary")!;
    expect(text(summary.querySelector(".pl-chip-big"))).toBe("Build checks passed, needs review");
    expect(text(summary)).toContain("ASIC build");
    expect(text(summary)).toContain(COUNTER_BUILD);
    expect(text(summary)).toContain("took 56 s");
    expect([...summary.querySelectorAll('[aria-label="Stages by result"] li')].map(item => text(item)))
      .toEqual(["2 need review", "8 passed", "1 not run"]);
    expect(summary.querySelector(".pl-failure")).toBeNull();
    expect(host().querySelector(".pl-banner")).toBeNull();
  });

  it("expands a stage to its meaning, metrics, steps and files, and collapses it again", async () => {
    await mount();
    await click(toggle("synthesis"));
    const body = stage("synthesis").querySelector(".pl-stage-body")!;
    expect(toggle("synthesis").getAttribute("aria-expanded")).toBe("true");
    expect(toggle("synthesis").getAttribute("aria-controls")).toBe(body.id);
    expect(text(body)).toContain("RTL mapped to the technology's standard cells (Yosys).");
    expect([...body.querySelectorAll(".pl-metrics > div")].map(item => text(item)))
      .toEqual(["Cells26", "Cell area380.4 µm²", "Unmapped cells0"]);
    expect([...body.querySelectorAll(".pl-steps .pl-step-name")].map(item => text(item)))
      .toEqual(["yosys jsonheader", "yosys synthesis", "checker yosysunmappedcells", "checker yosyssynthchecks"]);
    expect(text(body.querySelector(".pl-steps li"))).toContain("Completed");
    expect(text(body.querySelector(".pl-steps li"))).toContain("0.3 s");
    expect(body.querySelectorAll(".pl-artifacts li")).toHaveLength(5);
    // the one-line detail moves into the body instead of appearing twice
    expect(stage("synthesis").querySelector(".pl-stage-detail")).toBeNull();
    await click(toggle("synthesis"));
    expect(stage("synthesis").querySelector(".pl-stage-body")).toBeNull();
    expect(text(stage("synthesis").querySelector(".pl-stage-detail"))).toContain("step(s) completed");
  });

  it("shows checks with their status, detail and what to try for the ones that need review", async () => {
    await mount();
    await click(toggle("rtl_checks"));
    const check = stage("rtl_checks").querySelector(".pl-checks li")!;
    expect(text(check.querySelector(".pl-chip"))).toBe("Needs review");
    expect(text(check)).toContain("Clock domains and resets (structural CDC)");
    expect(text(check)).toContain("1 register(s) reset asynchronously straight from input rst_n");
    expect(text(check)).toContain("What to try:");
    expect(text(check)).toContain("Check every crossing has a synchroniser");
    await click(toggle("routing"));
    const advisory = [...stage("routing").querySelectorAll(".pl-checks li")].find(item => text(item).includes("Antenna"))!;
    expect(text(advisory.querySelector(".pl-chip"))).toBe("Passed");
    expect(text(advisory)).toContain("Advisory");
  });
});

describe("three separate outcomes", () => {
  it("shows build checks, target precheck and external acceptance as distinct cards in that order", async () => {
    await mount();
    const cards = [...host().querySelectorAll("article[data-outcome]")];
    expect(cards.map(card => card.getAttribute("data-outcome"))).toEqual(["build", "target", "external"]);
    expect(cards.map(card => text(card.querySelector("h4")))).toEqual(["Build checks", "Target precheck", "External fabrication acceptance"]);
    expect(cards.map(card => text(card.querySelector(".pl-chip")))).toEqual(
      [OUTCOME_LABEL.review, OUTCOME_LABEL.not_applicable, OUTCOME_LABEL.self_reported]);
    expect(new Set(cards.map(card => card.getAttribute("data-state"))).size).toBe(3);
    for (const [index, entry] of counter().outcomes.entries()) {
      expect(await textWithInfo(cards[index].querySelector(".pl-outcome-detail"))).toContain(entry.detail);
      expect(await textWithInfo(cards[index].querySelector(".pl-outcome-meaning"))).toContain(entry.meaning);
    }
    expect(text(outcome("build"))).toContain("Checks recorded: 2 need review · 13 passed");
    expect(text(outcome("target"))).toContain("The project declares no shuttle target");
    expect(text(outcome("external"))).toContain("test-ref");
    expect(await textWithInfo(host().querySelector(".pl-lead"))).toContain("A passing build is not a passing target precheck");
    // a green build never claims the other two
    expect(text(outcome("target"))).not.toContain("Passed");
    expect(text(outcome("external"))).not.toContain("Accepted");
  });

  it("keeps the order and the states when the record lists them differently or the build failed", async () => {
    const record = timing();
    record.outcomes = [record.outcomes[2], record.outcomes[0], record.outcomes[1]];
    vi.mocked(api.getPipeline).mockResolvedValue(record);
    await mount();
    expect([...host().querySelectorAll("article[data-outcome]")].map(card => card.getAttribute("data-outcome")))
      .toEqual(["build", "target", "external"]);
    expect(text(outcome("build").querySelector(".pl-chip"))).toBe("Failed");
    expect(text(outcome("target").querySelector(".pl-chip"))).toBe("Not applicable");
    expect(text(outcome("external").querySelector(".pl-chip"))).toBe("Not established");
  });

  it("names the shuttle and the precheck's own hint when the target precheck failed", async () => {
    const record = counter();
    record.outcomes[1] = { ...record.outcomes[1], state: "failed", target: "Tiny Tapeout ttsky26d",
      detail: "The official precheck reported 2 errors.",
      check: { id: "tt_precheck", label: "Tiny Tapeout precheck", status: "failed", required: true, step: null,
        detail: "The official precheck reported 2 errors.", hint: "Open the precheck report and fix the first error." } };
    vi.mocked(api.getPipeline).mockResolvedValue(record);
    await mount();
    expect(text(outcome("target").querySelector(".pl-chip"))).toBe("Failed");
    expect(text(outcome("target"))).toContain("Shuttle: Tiny Tapeout ttsky26d");
    expect(text(outcome("target"))).toContain("What to try: Open the precheck report and fix the first error.");
    expect(text(outcome("build").querySelector(".pl-chip"))).toBe("Accepted, needs review");
  });
});

describe("a failed run", () => {
  beforeEach(() => { vi.mocked(api.getPipeline).mockResolvedValue(timing()); });

  it("opens the failed timing stage by itself, quotes LibreLane and shows what to try", async () => {
    await mount();
    const failed = stage("timing");
    expect(failed.dataset.state).toBe("failed");
    expect(text(failed.querySelector(".pl-chip"))).toBe("Failed");
    expect(toggle("timing").getAttribute("aria-expanded")).toBe("true");
    const quote = failed.querySelector("blockquote")!;
    expect(text(quote)).toContain("LibreLane says:");
    expect(text(quote)).toContain("Setup violations found in the following corners:");
    expect(text(quote)).toContain("* max_ss_100C_1v60");
    expect(quote.querySelectorAll(".pl-quote-line")).toHaveLength(7);
    // the quoted lines are shown once, line by line; the sentence above them does not repeat them
    expect(text(failed.querySelector(".pl-detail"))).toBe("Step checker setupviolations did not finish.");
    // while the collapsed row of a failed stage still says it in one line
    await click(toggle("timing"));
    expect(text(failed.querySelector(".pl-stage-detail"))).toBe("Step checker setupviolations did not finish.");
    await click(toggle("timing"));
    const hints = [...failed.querySelectorAll(".pl-try")];
    expect(hints).toHaveLength(1); // the step's hint is the stage's hint: said once
    expect(text(hints[0])).toContain("Lengthen the clock period, enable post-route repair");
    expect(text(failed.querySelector(".pl-steps"))).toContain("Failed");
    expect(text(failed.querySelector(".pl-metrics"))).toContain("-1.777 ns");
    // everything else stays collapsed, and the stages that ran after it are shown as they ran
    expect(toggle("synthesis").getAttribute("aria-expanded")).toBe("false");
    expect(stage("physical").dataset.state).toBe("passed");
    expect(stage("gds").dataset.state).toBe("passed");
  });

  it("puts the failure first in the header with a link that jumps to it", async () => {
    await mount();
    expect(text(host().querySelector(".pl-chip-big"))).toBe("Failed");
    expect([...host().querySelectorAll('[aria-label="Stages by result"] li')].map(item => text(item)))
      .toEqual(["1 failed", "1 need review", "8 passed", "1 not run"]);
    const failure = host().querySelector(".pl-failure")!;
    expect(text(failure)).toContain("First failure: Timing & power analysis");
    await click(toggle("timing")); // the user closes it ...
    expect(toggle("timing").getAttribute("aria-expanded")).toBe("false");
    await click(button("Jump to Timing & power analysis", failure)); // ... and the link brings it back
    expect(toggle("timing").getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(toggle("timing"));
  });

  it("shows the first-failure banner only while the failing card is off screen", async () => {
    const watched: { target: Element; report: (visible: boolean) => void }[] = [];
    vi.stubGlobal("IntersectionObserver", class {
      constructor(private readonly callback: (entries: { isIntersecting: boolean }[]) => void) {}
      observe(target: Element) { watched.push({ target, report: visible => this.callback([{ isIntersecting: visible }]) }); }
      disconnect() {}
    });
    try {
      await mount();
      const card = watched.at(-1)!;
      expect(card.target).toBe(toggle("timing"));
      await act(async () => card.report(true));
      expect(host().querySelector(".pl-failure")).toBeNull();
      expect(stage("timing").dataset.state).toBe("failed");        // the card itself still says it
      await act(async () => card.report(false));
      expect(text(host().querySelector(".pl-failure"))).toContain("First failure: Timing & power analysis");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not reopen a stage the user closed when the record refreshes", async () => {
    vi.useFakeTimers();
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [run(TIMING_BUILD)] });
    vi.mocked(api.getPipeline).mockImplementation(async () => timing()); // a new object each time
    const props = await mount();
    await click(toggle("timing"));
    expect(toggle("timing").getAttribute("aria-expanded")).toBe("false");
    await act(async () => { root!.render(<PipelinePanel {...props} revision="2026-11-23T03:00:00Z" />); });
    await tick(2000);
    expect(api.getPipeline).toHaveBeenCalledTimes(2);
    expect(stage("timing").dataset.state).toBe("failed");
    expect(toggle("timing").getAttribute("aria-expanded")).toBe("false");
  });

  it("repeats LibreLane's failure in the build outcome, with the hint, and says the layout is not accepted", async () => {
    await mount();
    const build = outcome("build");
    expect(text(build.querySelector(".pl-chip"))).toBe("Failed");
    expect(await textWithInfo(build)).toContain("The step that did not finish: checker setupviolations");
    expect(await textWithInfo(build.querySelector(".pl-outcome-detail")))
      .toContain("LibreLane exited with code 2 The step that did not finish: checker setupviolations (stage timing).");
    expect(text(build.querySelector(".pl-quote-by"))).toBe("LibreLane says:"); // its lines are quoted, one per row
    expect([...build.querySelectorAll(".pl-quote-line")].map(item => text(item)).slice(0, 2))
      .toEqual(["Setup violations found in the following corners:", "* max_ff_n40C_1v95"]);
    expect(build.querySelectorAll(".pl-quote-line")).toHaveLength(7);
    expect(text(build)).toContain("What to try: Lengthen the clock period");
    const layout = section("Layout");
    expect(text(layout)).toContain("did not pass");
    expect(text(layout)).toContain("this layout is not accepted");
    expect(await textWithInfo(layout)).toContain("not as accepted"); // the long form is behind the (i)
  });
});

describe("running a pipeline", () => {
  it("mentions the earlier runs of a folder that has none of its own", async () => {
    vi.mocked(api.getPipeline).mockResolvedValue(emptyRecord());
    vi.mocked(api.earlierRuns).mockResolvedValue({ runs: [{} as never], notShown: 0 });
    await mount();
    await act(async () => { await Promise.resolve(); });
    expect(api.earlierRuns).toHaveBeenCalledWith(project.descriptorPath);
    const empty = host().querySelector('section[aria-label="No run recorded in this folder yet"]')!;
    expect(text(empty)).toContain("1 earlier run came with this folder and is not counted here. They are listed in Results.");
  });

  it("reads the earlier runs once, however often the service reports an event", async () => {
    vi.mocked(api.getPipeline).mockResolvedValue(emptyRecord());
    vi.mocked(api.earlierRuns).mockResolvedValue({ runs: [], notShown: 0 });
    for (const revision of ["1", "2", "3", "4"]) await mount({ revision });   // a running tool sends an event per log line
    expect(api.earlierRuns).toHaveBeenCalledTimes(1);
  });

  it("explains an empty project and offers the run", async () => {
    vi.mocked(api.getPipeline).mockResolvedValue(emptyRecord());
    await mount();
    const empty = host().querySelector('section[aria-label="No run recorded yet"]')!;
    expect(text(empty)).toContain("No run recorded yet");
    expect(text(empty)).toContain("Nothing runs until you start it: Run RTL to GDS is under Run options.");
    // The sentence names only what this panel has on screen: the top bar's button changes its label with the state.
    expect([...host().querySelectorAll("summary")].map(item => text(item))).toContain("Run options");
    expect(button("Run RTL to GDS").closest("details")?.querySelector("summary")?.textContent).toBe("Run options");
    expect(text(empty)).not.toContain("Build chip");
    expect(text(empty)).toContain("reopen that record here later");
    expect([...empty.querySelectorAll(".pl-preview li strong")].map(item => text(item)).slice(0, 3))
      .toEqual(["Sources & constraints", "RTL simulation", "Lint & clock-domain checks"]);
    expect(empty.querySelectorAll(".pl-preview li")).toHaveLength(11);
    expect(host().querySelector(".pl-summary")).toBeNull();
    expect(host().querySelector('ol[aria-label="Pipeline stages"]')).toBeNull();
    expect(button("Run RTL to GDS").disabled).toBe(false);
    expect([...host().querySelectorAll("label > span")].map(item => text(item))).not.toContain("Run"); // no run to pick yet
  });

  it("starts a run with the simulation on and the whole flow by default, then follows the new run", async () => {
    vi.mocked(api.getPipeline).mockImplementation(async (_path, id) => id === PIPELINE_ID ? inFlight("synthesis") : emptyRecord());
    vi.mocked(api.startPipeline).mockResolvedValue(manifest("running"));
    await mount();
    expect(field<HTMLInputElement>("Simulate").checked).toBe(true);
    expect(field("Stop after").value).toBe("");
    await click(button("Run RTL to GDS"));
    await settle();
    expect(api.startPipeline).toHaveBeenCalledTimes(1);
    expect(api.startPipeline).toHaveBeenCalledWith(project.descriptorPath, { simulate: true, toStep: undefined });
    expect(api.getPipeline).toHaveBeenLastCalledWith(project.descriptorPath, PIPELINE_ID);
    expect(stage("synthesis").dataset.state).toBe("running");
    expect(button("Run RTL to GDS").disabled).toBe(true);
    expect(text(host().querySelector('[role="status"]'))).toBe("Running: Synthesis.");
  });

  it("passes the chosen options: no simulation and an early stop after floorplan", async () => {
    vi.mocked(api.startPipeline).mockResolvedValue(manifest("running"));
    await mount();
    expect([...field("Stop after").options].map(option => [option.value, option.textContent])).toEqual([
      ["", "Whole flow"], ["Yosys.Synthesis", "Synthesis (Yosys.Synthesis)"], ["OpenROAD.STAPrePNR", "Timing before layout (OpenROAD.STAPrePNR)"],
      ["OpenROAD.Floorplan", "Floorplan (OpenROAD.Floorplan)"], ["OpenROAD.GlobalPlacement", "Placement (OpenROAD.GlobalPlacement)"],
      ["OpenROAD.CTS", "Clock tree (OpenROAD.CTS)"], ["OpenROAD.DetailedRouting", "Routing (OpenROAD.DetailedRouting)"]]);
    await click(field<HTMLInputElement>("Simulate"));
    expect(field<HTMLInputElement>("Simulate").checked).toBe(false);
    await choose(field("Stop after"), "OpenROAD.Floorplan");
    await click(button("Run RTL to GDS"));
    await settle();
    expect(api.startPipeline).toHaveBeenCalledWith(project.descriptorPath, { simulate: false, toStep: "OpenROAD.Floorplan" });
  });

  it("only offers what the project can do: no simulation to switch on, no early stop outside LibreLane", async () => {
    const orfs = { ...project, descriptor: { ...project.descriptor, simulation: undefined,
      asic: { ...project.descriptor.asic!, flow: "orfs" } } } as PipelinePanelProps["project"];
    vi.mocked(api.startPipeline).mockResolvedValue(manifest("running"));
    await mount({ project: orfs });
    expect(field<HTMLInputElement>("Simulate").checked).toBe(false);
    expect(field<HTMLInputElement>("Simulate").disabled).toBe(true);
    expect(field("Stop after").disabled).toBe(true);
    expect(text(host().querySelector(".pl-controls"))).toContain("No simulation declared");
    await click(button("Run RTL to GDS"));
    await settle();
    expect(api.startPipeline).toHaveBeenCalledWith(orfs.descriptorPath, { simulate: false, toStep: undefined });
  });

  it("says nothing when the person did not start the run after all", async () => {
    vi.mocked(api.startPipeline).mockRejectedValueOnce(new NotStarted());
    await mount();
    await click(button("Run RTL to GDS"));
    await settle();
    expect(host().querySelector('[role="alert"]')).toBeNull();
    expect(button("Run RTL to GDS").disabled).toBe(false);
  });

  it("gives the start button the keyboard back after Go back", async () => {
    const beforeAction = async () => { if (await ask({ title: "Start it?", message: "", yes: "Start all the same", no: "Go back" }) !== "yes") throw new NotStarted(); };
    await mount({ beforeAction });
    const dialogs = document.createElement("div"); document.body.append(dialogs);
    const page = createRoot(dialogs); await act(async () => page.render(<AskDialog />));
    host().querySelector("details")!.open = true;
    button("Run RTL to GDS").focus();
    await click(button("Run RTL to GDS")); await settle();
    expect(button("Run RTL to GDS").disabled).toBe(true);
    await click(button("Go back", document)); await settle();
    expect(openQuestion()).toBeNull();
    expect(document.activeElement).toBe(button("Run RTL to GDS"));
    expect(api.startPipeline).not.toHaveBeenCalled();
    await act(async () => page.unmount());
  });

  it("shows the daemon's own sentence when the tools are missing, and lets the user try again", async () => {
    const sentence = "LibreLane is not installed in the managed runtime. Open Runtime setup to install it.";
    vi.mocked(api.startPipeline).mockRejectedValueOnce(new Error(sentence));
    await mount();
    await click(button("Run RTL to GDS"));
    await settle();
    const alert = host().querySelector('[role="alert"]')!;
    expect(text(alert)).toContain("Could not start the run.");
    expect(text(alert)).toContain(sentence);
    expect(button("Run RTL to GDS").disabled).toBe(false);
    expect(text(host().querySelector('[role="status"]'))).toBe("");
    await click(button("Dismiss"));
    expect(host().querySelector('[role="alert"]')).toBeNull();
  });

  it("shows the daemon's sentence when a run is already active (409)", async () => {
    vi.mocked(api.startPipeline).mockRejectedValue(new Error("A pipeline run is already active in this project"));
    await mount();
    await click(button("Run RTL to GDS"));
    await settle();
    expect(text(host().querySelector('[role="alert"]'))).toContain("A pipeline run is already active in this project");
    expect(api.getPipeline).toHaveBeenCalledTimes(1); // nothing new to follow
  });

  it("recovers by itself when the daemon reports an event after a failed read, without hammering it", async () => {
    vi.useFakeTimers();
    vi.mocked(api.getPipeline).mockRejectedValueOnce(new Error("The daemon is not reachable.")).mockResolvedValue(counter());
    const props = await mount();
    expect(text(host().querySelector('[role="alert"]'))).toContain("The daemon is not reachable.");
    for (const revision of ["e1", "e2", "e3"]) await act(async () => { root!.render(<PipelinePanel {...props} revision={revision} />); });
    expect(api.getPipeline).toHaveBeenCalledTimes(1);
    await tick(2000);
    expect(api.getPipeline).toHaveBeenCalledTimes(2);
    expect(host().querySelector('[role="alert"]')).toBeNull();
    expect(host().querySelectorAll(".pl-stages > li")).toHaveLength(11);
  });

  it("says when the record cannot be read, and retries", async () => {
    vi.mocked(api.getPipeline).mockRejectedValueOnce(new Error("The daemon is not reachable.")).mockResolvedValue(counter());
    await mount();
    const alert = host().querySelector('[role="alert"]')!;
    expect(text(alert)).toContain("Could not read the run record.");
    expect(text(alert)).toContain("The daemon is not reachable.");
    expect(host().querySelector(".pl-stages")).toBeNull();
    await click(button("Retry"));
    await settle();
    expect(host().querySelector('[role="alert"]')).toBeNull();
    expect(host().querySelectorAll(".pl-stages > li")).toHaveLength(11);
  });
});

describe("a run in progress", () => {
  it("disables Run, shows Stop and re-reads the run every 1.5 seconds", async () => {
    vi.useFakeTimers();
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [run(PIPELINE_ID, { source: "pipeline", status: "running" })] });
    vi.mocked(api.getPipeline).mockResolvedValueOnce(inFlight("synthesis")).mockResolvedValue(inFlight("floorplan"));
    await mount();
    expect(button("Run RTL to GDS").disabled).toBe(true);
    expect(text(host().querySelector(".pl-controls"))).toContain("A run is in progress");
    expect(button("Stop")).toBeTruthy();
    expect(field<HTMLInputElement>("Simulate").disabled).toBe(true);
    expect(text(host().querySelector('[role="status"]'))).toBe("Running: Synthesis.");
    expect(text(host().querySelector(".pl-chip-big"))).toBe("Running");
    expect(stage("synthesis").dataset.state).toBe("running");
    expect(text(stage("synthesis").querySelector(".pl-chip"))).toBe("Running");
    expect(stage("floorplan").dataset.state).toBe("pending");
    expect(text(stage("floorplan").querySelector(".pl-chip"))).toBe("Waiting");
    expect(api.getPipeline).toHaveBeenCalledTimes(1);

    await tick(1400);
    expect(api.getPipeline).toHaveBeenCalledTimes(1);
    await tick(100);
    expect(api.getPipeline).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.getPipeline).mock.calls[1]).toEqual([project.descriptorPath, "latest"]);
    expect(stage("synthesis").dataset.state).toBe("passed");
    expect(stage("floorplan").dataset.state).toBe("running");
    expect(text(host().querySelector('[role="status"]'))).toBe("Running: Floorplan & power grid.");
    await tick(1500);
    expect(api.getPipeline).toHaveBeenCalledTimes(3);
  });

  it("shows stages that have no result yet as waiting, and the simulation as skipped when it was turned off", async () => {
    const record = emptyRecord();
    record.id = PIPELINE_ID; record.source = "pipeline";
    record.manifest = manifest("running", { phase: "simulation", asicJobId: null, simulationJobId: null,
      options: { simulate: false, toStep: null } });
    vi.mocked(api.getPipeline).mockResolvedValue(record);
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [run(PIPELINE_ID, { source: "pipeline", status: "running" })] });
    await mount();
    expect(stage("simulation").dataset.state).toBe("skipped");
    expect(text(stage("simulation"))).toContain("Simulation was turned off for this run.");
    expect(stage("synthesis").dataset.state).toBe("pending");
    expect(text(stage("synthesis"))).toContain("Waiting for the run to reach this stage.");
    expect(text(host().querySelector('[role="status"]'))).toBe("Running: waiting for the first stage to start.");
    expect(button("Run RTL to GDS").disabled).toBe(true);
  });

  it("says in the live line why a run stands still while no stage of it runs", async () => {
    const record = inFlight("lint");
    record.stages = record.stages.map(entry => entry.state === "running" ? { ...entry, state: "pending" as const, detail: "Not started yet." } : entry);
    record.now = { text: "Waiting for Windows to free the files.", since: new Date().toISOString() };
    vi.mocked(api.getPipeline).mockResolvedValue(record);
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [run(PIPELINE_ID, { source: "pipeline", status: "running" })] });
    await mount();
    expect(text(host().querySelector('[role="status"]'))).toBe("Running. Now: Waiting for Windows to free the files.");
  });

  it("stops the pipeline run, and when it ends offers Run again and says why it stopped", async () => {
    vi.useFakeTimers();
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [run(PIPELINE_ID, { source: "pipeline", status: "running" })] });
    vi.mocked(api.getPipeline).mockResolvedValue(inFlight("floorplan"));
    vi.mocked(api.cancelPipeline).mockResolvedValue(manifest("running"));
    await mount();
    await click(button("Stop"));
    expect(openQuestion()?.title).toBe("Stop the chip build?");
    await act(async () => answer("no"));
    expect(api.cancelPipeline).not.toHaveBeenCalled();
    expect(button("Stop").disabled).toBe(false);
    await click(button("Stop"));
    await act(async () => answer("yes")); // a run of more than a minute asks once
    expect(api.cancelPipeline).toHaveBeenCalledTimes(1);
    expect(api.cancelPipeline).toHaveBeenCalledWith(PIPELINE_ID);
    expect(text(host().querySelector('[role="status"]'))).toBe("Stopping the chip build…");
    expect(button(/Stopping/).disabled).toBe(true);

    const ended = inFlight("floorplan");
    ended.status = "cancelled"; ended.buildStatus = "cancelled";
    ended.manifest = manifest("cancelled", { error: "Cancelled." });
    ended.stages = ended.stages.map(item => item.state === "running" ? { ...item, state: "cancelled" as const, detail: "Step openroad floorplan was cancelled." }
      : item.state === "pending" ? { ...item, state: "not_reached" as const, detail: "The run was cancelled before this stage." } : item);
    ended.outcomes[0] = { ...ended.outcomes[0], state: "cancelled", detail: "Cancelled by you after 20 min." };
    vi.mocked(api.getPipeline).mockResolvedValue(ended);
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [run(PIPELINE_ID, { source: "pipeline", status: "cancelled" })] });
    await tick(1500);
    expect(button("Run RTL to GDS").disabled).toBe(false);
    expect(button("Stop")).toBeUndefined();
    expect(text(host().querySelector(".pl-banner"))).toContain("Why the run ended. Cancelled.");
    expect(stage("floorplan").dataset.state).toBe("cancelled");
    expect(text(stage("floorplan").querySelector(".pl-chip"))).toBe("Cancelled");
    expect(stage("floorplan").querySelector(".pl-stage-glyph svg")?.classList.contains("lucide-circle-stop")).toBe(true);
    expect(toggle("floorplan").getAttribute("aria-expanded")).toBe("false"); // only a failure opens by itself
    expect(host().querySelector(".pl-failure")).toBeNull();
    expect(host().querySelector('[data-tone="bad"]')).toBeNull();
    const summary = host().querySelector(".pl-summary")!;
    expect(text(summary.querySelector(".pl-chip-big"))).toBe("Cancelled");
    expect(text(summary)).toContain("You stopped this run. It says nothing about the design.");
    expect(text(outcome("build"))).toContain("Cancelled by you after 20 min.");
    expect(text(host().querySelector('[role="status"]'))).toBe("Run cancelled.");
    await tick(3000);
    expect(api.getPipeline).toHaveBeenCalledTimes(3); // polling stopped once nothing was running
  });

  it("says what a build checks after its last step, and for how long", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-11-23T04:20:00Z") });
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [run(PIPELINE_ID, { source: "pipeline", status: "running" })] });
    vi.mocked(api.getPipeline).mockResolvedValue({ ...inFlight("gds"), createdAt: "2026-11-23T04:00:00Z", completedAt: null, buildStatus: "running",
      now: { text: "checking the metal fill. This can take several minutes.", since: "2026-11-23T04:18:00Z" } });
    await mount();
    expect(text(host().querySelector('[data-testid="run-now"]'))).toMatch(/^Now: checking the metal fill\. This can take several minutes\. 2 min \d+ s so far\.$/);
    expect(text(host().querySelector('[role="status"]'))).toBe("Running: GDSII & report. Now: checking the metal fill. This can take several minutes.");
    vi.mocked(api.getPipeline).mockResolvedValue({ ...counter() });
    await tick(1500);
    expect(host().querySelector('[data-testid="run-now"]')).toBeNull();
  });
  it("says that the build waits in line and for what, starts it now, and counts no waiting time", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-11-23T04:20:00Z") });
    const WAITS = "Waits until the build of CORDIC has ended. Then it starts by itself, with your files as they are at that moment.";
    const waiting: PipelineRecord = { ...inFlight("lint"), createdAt: "2026-11-23T02:20:00Z", completedAt: null, buildStatus: "queued", waits: WAITS, waitedSeconds: 0 };
    waiting.stages = waiting.stages.map(item => item.state === "running" ? { ...item, state: "pending" as const } : item);
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [run(PIPELINE_ID, { source: "pipeline", status: "running" })] });
    vi.mocked(api.getPipeline).mockResolvedValue(waiting);
    vi.mocked(api.cancelPipeline).mockResolvedValue(manifest("running"));
    await mount();
    expect(text(host().querySelector('[role="status"]'))).toBe("The build waits in line.");
    const summary = host().querySelector(".pl-summary")!;
    expect(text(summary.querySelector(".pl-chip-big"))).toBe("Waits in line");
    expect(text(summary)).toContain(WAITS);
    expect(text(summary)).toContain("Two builds at once can need more memory than Linux has.");
    expect(text(summary)).toContain("asked for ");
    expect(text(summary)).not.toMatch(/elapsed|started |A run is in progress/);
    await click(button("Start now"));
    expect(vi.mocked(api.startJobNow).mock.calls).toEqual([[COUNTER_BUILD]]);
    // Nothing is lost with it, so taking it out of the line asks no question.
    await click(button("Stop"));
    expect(openQuestion()).toBeNull();
    expect(api.cancelPipeline).toHaveBeenCalledTimes(1);

    vi.mocked(api.getPipeline).mockResolvedValue({ ...inFlight("lint"), createdAt: "2026-11-23T02:20:00Z", completedAt: null, buildStatus: "running", waits: null, waitedSeconds: 7170 });
    await tick(1500);
    expect(text(host().querySelector('[data-testid="run-progress"]'))).toMatch(/ · 3\d(\.\d)? s elapsed$/);
    expect(button("Start now")).toBeUndefined();
    vi.mocked(api.getPipeline).mockResolvedValue({ ...counter(), createdAt: "2026-11-23T02:20:00Z", completedAt: "2026-11-23T04:25:00Z", waitedSeconds: 7200 });
    await tick(1500);
    expect(text(host().querySelector(".pl-summary .pl-meta"))).toMatch(/asked for .* · waited 2 h.* · took 5 min/);
  });

  it("does not speak of finished steps while the run is still in its simulation", async () => {
    const early: PipelineRecord = { ...inFlight("lint"), jobs: { simulation: "sim-1", build: null }, buildStatus: null, manifest: manifest("running", { phase: "simulation", asicJobId: null }) };
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [run(PIPELINE_ID, { source: "pipeline", status: "running", buildJobId: null })] });
    vi.mocked(api.getPipeline).mockResolvedValue(early);
    await mount();
    await click(button("Stop"));
    expect(openQuestion()).toMatchObject({ title: "Stop the simulation?", message: expect.stringMatching(/Its result is lost and it cannot go on from here\. The chip build after it does not start\.$/) });
    await act(async () => answer("no"));
    expect(api.cancelPipeline).not.toHaveBeenCalled();
  });

  it("lists each test of a project with several of them, and its Stop says the tests", async () => {
    const several = { ...project, descriptor: { ...project.descriptor, simulation: { ...project.descriptor.simulation!, moreTests: [{ name: "Reset", top: "reset_tb" }, { name: "Long", top: "long_tb" }] } } } as PipelinePanelProps["project"];
    const early: PipelineRecord = { ...inFlight("lint"), jobs: { simulation: "sim-2", build: null }, buildStatus: null, manifest: manifest("running", { phase: "simulation", asicJobId: null, simulationJobId: "sim-2" }) };
    early.stages = early.stages.map(stage => stage.id !== "simulation" ? stage : { ...stage, state: "running", detail: "Test 2 of 3 is running: Reset.", jobId: "sim-2",
      tests: [{ name: "Counts up", state: "passed", detail: "The test said: all good.", jobId: "sim-1" }, { name: "Reset", state: "running", detail: "", jobId: "sim-2" }, { name: "Long", state: "not_run", detail: "It waits for its turn.", jobId: null }] });
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [run(PIPELINE_ID, { source: "pipeline", status: "running", buildJobId: null, simulationJobId: "sim-2" })] });
    vi.mocked(api.getPipeline).mockResolvedValue(early);
    vi.mocked(api.cancelPipeline).mockResolvedValue(manifest("running"));
    await mount({ project: several });
    if (!stage("simulation").querySelector(".pl-stage-body")) await click(toggle("simulation"));
    expect([...stage("simulation").querySelectorAll(".pl-checks li")].map(line => [...line.querySelectorAll(".ui-chip, strong, .pl-check-detail")].map(text))).toEqual([
      ["Passed", "Counts up", "The test said: all good."], ["Running", "Reset"], ["Not run", "Long", "It waits for its turn."]]);
    expect(button("Stop").title).toBe("Stop the tests");
    await click(button("Stop"));
    expect(openQuestion()).toMatchObject({ title: "Stop the tests?", message: expect.stringMatching(/^They have run for .*The others can be run later\. The chip build after it does not start\.$/) });
    await act(async () => answer("yes")); await settle();
    expect(api.cancelPipeline).toHaveBeenCalledWith(PIPELINE_ID);
    expect(host().querySelector(".pl-options label")!.textContent).toBe("Run all tests first");
    expect(text(host().querySelector(".pl-controls"))).not.toMatch(/the simulation/);
  });

  it("stops the tests that a person began, also before their first run is there", async () => {
    const several = { ...project, descriptor: { ...project.descriptor, simulation: { ...project.descriptor.simulation!, moreTests: [{ name: "Reset", top: "reset_tb" }] } } } as PipelinePanelProps["project"];
    const begun = new Date(Date.now() - 5 * 60_000).toISOString(), testList = { id: "tl-1", createdAt: begun };
    // The record names the run from before: the first of the new ones is still being made.
    const early: PipelineRecord = { ...inFlight("lint"), id: "sim-old", source: "simulation", createdAt: "2026-11-01T00:00:00Z", jobs: { simulation: "sim-old", build: null }, buildStatus: null, manifest: null, testList };
    early.stages = early.stages.map(stage => stage.id !== "simulation" ? stage : { ...stage, state: "running", detail: "Test 1 of 2 is running: Counts up.", jobId: null,
      tests: [{ name: "Counts up", state: "running", detail: "It is starting.", jobId: null }, { name: "Reset", state: "not_run", detail: "It waits for its turn.", jobId: null }] });
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [] });
    vi.mocked(api.getPipeline).mockResolvedValue(early);
    vi.mocked(api.cancelTests).mockResolvedValue(null);
    await mount({ project: several });
    await click(button("Stop"));
    expect(openQuestion()).toMatchObject({ title: "Stop the tests?", message: "They have run for 5 minutes. The tests that have ended keep their results. The others can be run later." });
    await act(async () => answer("yes")); await settle();
    expect(vi.mocked(api.cancelTests).mock.calls).toEqual([["tl-1"]]);
    expect([vi.mocked(api.cancelJob).mock.calls, vi.mocked(api.cancelPipeline).mock.calls]).toEqual([[], []]);
    expect(text(host().querySelector('[role="status"]'))).toBe("Stopping the tests…");
  });

  it("stops a build of the big button too, as the job that it is, and names a timing check", async () => {
    const going: PipelineRecord = { ...inFlight("synthesis"), id: COUNTER_BUILD, source: "build", manifest: null, buildStatus: "running" };
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [run(COUNTER_BUILD, { status: "running" })] });
    vi.mocked(api.getPipeline).mockResolvedValue(going);
    vi.mocked(api.cancelJob).mockResolvedValue({} as never);
    await mount();
    await click(button("Stop"));
    expect(openQuestion()?.title).toBe("Stop the chip build?");
    await act(async () => answer("no"));
    expect(api.cancelJob).not.toHaveBeenCalled();
    await mount({ runs: [{ id: COUNTER_BUILD, kind: "asic_flow", status: "running", toStep: "OpenROAD.STAPrePNR" }] });
    await click(button("Stop"));
    expect(openQuestion()?.title).toBe("Stop the timing check?");
    await act(async () => answer("yes"));
    await settle();
    expect(vi.mocked(api.cancelJob).mock.calls).toEqual([[COUNTER_BUILD]]);
    expect(api.cancelPipeline).not.toHaveBeenCalled();
    expect(button(/Stopping/).disabled).toBe(true);
    expect(text(host().querySelector('[role="status"]'))).toBe("Stopping the timing check…");
  });

  it("calls a finished timing check a timing check, not a chip build that stayed incomplete", async () => {
    // The button "Check the timing" writes no manifest: the step it stopped after stands in the window's list of runs.
    const record: PipelineRecord = { ...counter(), id: COUNTER_BUILD, source: "build", manifest: null, status: "incomplete", buildStatus: "succeeded", jobs: { simulation: null, build: COUNTER_BUILD } };
    record.outcomes = record.outcomes.map(item => item.id === "build" ? { ...item, state: "not_run" as const, detail: "Stopped early." } : item);
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [run(COUNTER_BUILD, { partial: true })] });
    vi.mocked(api.getPipeline).mockResolvedValue(record);
    const runs = (toStep: string) => [{ id: COUNTER_BUILD, kind: "asic_flow", status: "succeeded", toStep }] as unknown as NonNullable<PipelinePanelProps["runs"]>;
    await mount({ runs: runs("OpenROAD.STAPrePNR") }); await settle();
    const summary = () => host().querySelector(".pl-summary")!;
    expect(text(summary().querySelector(".pl-chip-big"))).toBe("Finished");
    expect(text(summary())).toContain("Timing check"); expect(text(summary())).not.toMatch(/ASIC build|Incomplete/);
    expect(await textWithInfo(summary().querySelector(":scope > p.pl-muted"))).toContain("It is an estimate, not a chip.");
    expect(host().querySelector(".pl-banner")).toBeNull();
    await mount({ runs: runs("OpenROAD.Floorplan") }); // any other step: a part of a chip build
    expect(text(summary())).toContain("ASIC build"); expect(text(summary().querySelector(".pl-chip-big"))).toBe("Incomplete");
    expect(text(host().querySelector(".pl-banner"))).toContain("Partial run.");
  });

  it.each([["goes on", "running", "running"], ["waits in line", "running", "queued"], ["was stopped", "cancelled", "cancelled"], ["failed", "failed", "failed"], ["is out of date", "stale", "succeeded"]] as const)("does not call a timing check that %s a part of a build", async (_state, status, buildStatus) => {
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [run(COUNTER_BUILD, { status: buildStatus, partial: buildStatus === "succeeded" })] });
    vi.mocked(api.getPipeline).mockResolvedValue({ ...counter(), id: COUNTER_BUILD, source: "build", manifest: null, status, buildStatus, stale: status === "stale" ? "files changed since" : null, jobs: { simulation: null, build: COUNTER_BUILD } });
    const runs = (toStep: string) => [{ id: COUNTER_BUILD, kind: "asic_flow", status: buildStatus, toStep }] as unknown as NonNullable<PipelinePanelProps["runs"]>;
    const summary = () => text(host().querySelector(".pl-summary"));
    await mount({ runs: runs("OpenROAD.STAPrePNR") }); await settle();
    expect(summary()).toContain("Timing check"); expect(summary()).not.toMatch(/Partial run|complete build/);
    if (status === "stale") expect(summary()).toContain("Out of date (files changed since).");
    // The later stages read "Waiting" until it ends, and nothing else says that they never come.
    const ends = "It makes the gates and times them, then it ends. The stages of the layout do not run.";
    if (status === "running") { expect(summary()).toContain(ends); expect(summary()).not.toContain("A run is in progress."); } else expect(summary()).not.toContain(ends);
    if (buildStatus === "queued") expect(summary()).toContain(`It starts by itself when the build before it has ended. ${ends}`);
    await mount({ runs: runs("OpenROAD.Floorplan") }); // any other step: a part of a chip build
    expect(summary()).toContain("Partial run"); expect(summary()).not.toContain(ends);
  });

  it("knows a timing check that the window's list of runs has not any more", async () => {
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [run(COUNTER_BUILD, { partial: true, toStep: "OpenROAD.STAPrePNR" })] });
    vi.mocked(api.getPipeline).mockResolvedValue({ ...counter(), id: COUNTER_BUILD, source: "build", manifest: null, status: "incomplete", buildStatus: "succeeded", jobs: { simulation: null, build: COUNTER_BUILD } });
    await mount({ runs: [] });
    expect(text(host().querySelector(".pl-summary"))).toContain("Timing check");
    expect(host().querySelector(".pl-banner")).toBeNull();
  });

  it("says why a timing check of the Run options ended, and nothing about a partial build", async () => {
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [run(PIPELINE_ID, { source: "pipeline", status: "failed" })] });
    vi.mocked(api.getPipeline).mockResolvedValue({ ...counter(), id: PIPELINE_ID, source: "pipeline", status: "failed", manifest: manifest("failed", { error: "LibreLane exited with code 2", options: { simulate: true, toStep: "OpenROAD.STAPrePNR" } }) });
    await mount();
    expect([...host().querySelectorAll(".pl-banner")].map(text)).toEqual(["Why the run ended. LibreLane exited with code 2"]);
    expect(text(host().querySelector(".pl-summary .pl-meta"))).toContain("Timing check");
  });

  it("stops the build that goes on while an older one is on screen, and knows that it was stopped somewhere else", async () => {
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [run("asic-new", { status: "running" }), run(COUNTER_BUILD)] });
    vi.mocked(api.getPipeline).mockImplementation(async (_path, id) => id === "asic-new" ? { ...inFlight("cts"), id: "asic-new", source: "build", manifest: null, buildStatus: "running", jobs: { simulation: null, build: "asic-new" } } : counter());
    vi.mocked(api.cancelJob).mockResolvedValue({} as never);
    await mount(); await settle();
    await choose(field("Run"), COUNTER_BUILD); await settle();
    await click(button("Stop"));
    await act(async () => answer("yes"));
    expect(vi.mocked(api.cancelJob).mock.calls).toEqual([["asic-new"]]);
    await act(async () => root!.unmount()); root = null; document.body.innerHTML = "";
    await mount({ runs: [{ id: "asic-new", kind: "asic_flow", status: "running", stopping: true }] }); await settle();
    expect(button(/Stopping/).disabled).toBe(true);
    expect(button("Stop")).toBeUndefined();
  });

  it("offers no Stop when nothing runs", async () => {
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [run(COUNTER_BUILD)] });
    await mount();
    expect(button("Stop")).toBeUndefined();
  });

  it("shows the cancel error instead of pretending the run stopped", async () => {
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [run(PIPELINE_ID, { source: "pipeline", status: "running" })] });
    vi.mocked(api.getPipeline).mockResolvedValue(inFlight("cts"));
    vi.mocked(api.cancelPipeline).mockRejectedValue(new Error("No active pipeline run with that id"));
    await mount();
    await click(button("Stop"));
    await act(async () => answer("yes")); // a run of more than a minute asks once
    await settle();
    expect(text(host().querySelector('[role="alert"]'))).toContain("Could not stop the chip build. No active pipeline run with that id");
    expect(button("Stop").disabled).toBe(false);
  });

  it("follows a pipeline run that is already going when the panel opens", async () => {
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [run(PIPELINE_ID, { source: "pipeline", status: "running" }), run(COUNTER_BUILD)] });
    vi.mocked(api.getPipeline).mockImplementation(async (_path, id) => id === "latest" ? counter() : inFlight("synthesis"));
    await mount();
    await settle();
    expect(api.getPipeline).toHaveBeenCalledWith(project.descriptorPath, PIPELINE_ID);
    expect(stage("synthesis").dataset.state).toBe("running");
    expect(button("Run RTL to GDS").disabled).toBe(true);
  });

  it("shows the running build of \"Build chip\", although a newer one was cancelled", async () => {
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [run("asic-newer", { source: "build", status: "cancelled" }), run(PIPELINE_ID, { source: "build", status: "running" })] });
    vi.mocked(api.getPipeline).mockImplementation(async (_path, id) => id === PIPELINE_ID ? inFlight("synthesis") : counter());
    await mount();
    await settle();
    expect(stage("synthesis").dataset.state).toBe("running");
  });

  it("goes back to the running build when it is asked for, and leaves an earlier run alone when it is not", async () => {
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [run(PIPELINE_ID, { source: "build", status: "running" }), run(COUNTER_BUILD)] });
    vi.mocked(api.getPipeline).mockImplementation(async (_path, id) => id === PIPELINE_ID ? inFlight("cts") : counter());
    const onFollowed = vi.fn();
    await mount({ onFollowed });
    await settle();
    await choose(field("Run"), COUNTER_BUILD);
    await settle();
    await mount({ onFollowed, revision: "later" });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 2100)); });
    expect(stage("cts").dataset.state).toBe("passed");
    expect(onFollowed).not.toHaveBeenCalled();
    await mount({ onFollowed, revision: "later", followRequest: 1 });
    await settle();
    expect(stage("cts").dataset.state).toBe("running");
    expect(onFollowed).toHaveBeenCalledTimes(1);
  });

  it("offers to show a running run while an older one is on screen, and keeps Run disabled", async () => {
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [run(PIPELINE_ID, { source: "pipeline", status: "running" }), run(COUNTER_BUILD)] });
    vi.mocked(api.getPipeline).mockImplementation(async (_path, id) => id === PIPELINE_ID ? inFlight("cts") : counter());
    await mount();
    await settle();
    await choose(field("Run"), COUNTER_BUILD);
    await settle();
    expect(stage("synthesis").dataset.state).toBe("passed");
    expect(button("Run RTL to GDS").disabled).toBe(true);
    await click(button("Show the running run"));
    await settle();
    expect(stage("cts").dataset.state).toBe("running");
  });

  it("re-reads the record when the daemon reports an event, but not more than every two seconds", async () => {
    vi.useFakeTimers();
    const props = await mount();
    expect(api.getPipeline).toHaveBeenCalledTimes(1);
    for (const revision of ["e1", "e2", "e3", "e4"]) {
      await act(async () => { root!.render(<PipelinePanel {...props} revision={revision} />); });
    }
    expect(api.getPipeline).toHaveBeenCalledTimes(1);
    await tick(2000);
    expect(api.getPipeline).toHaveBeenCalledTimes(2);
    await act(async () => { root!.render(<PipelinePanel {...props} revision="e5" />); });
    await tick(2000);
    expect(api.getPipeline).toHaveBeenCalledTimes(3);
  });
});

describe("reopening a past run", () => {
  const newer = new Date(2026, 9, 12, 3, 14).toISOString();
  const older = new Date(2026, 9, 11, 22, 5).toISOString();

  it("lists past runs with their time, kind and result, marks partial ones, and fetches the one chosen", async () => {
    const runs = [run(TIMING_BUILD, { createdAt: newer, status: "failed" }),
      run("pl-bbbbbbbbbbbb", { createdAt: older, source: "pipeline", status: "succeeded", partial: true }),
      run(COUNTER_BUILD, { createdAt: older })];
    const check = run("asic-cccccccccccc", { createdAt: older, status: "succeeded", partial: true });
    vi.mocked(api.listPipelines).mockResolvedValue({ runs });
    vi.mocked(api.getPipeline).mockImplementation(async (_path, id) => id === COUNTER_BUILD ? counter() : timing());
    await mount();
    const picker = field("Run");
    expect([...picker.options].map(option => option.textContent)).toEqual(
      ["Latest run", "12 Oct 03:14 · build · failed", "11 Oct 22:05 · pipeline · succeeded · partial", "11 Oct 22:05 · build · succeeded"]);
    expect([...picker.options].slice(1).map(option => option.textContent)).toEqual(runs.map(describeRun));
    expect(picker.value).toBe("latest");
    expect(stage("timing").dataset.state).toBe("failed");
    await choose(picker, COUNTER_BUILD);
    await settle();
    expect(api.getPipeline).toHaveBeenLastCalledWith(project.descriptorPath, COUNTER_BUILD);
    expect(stage("timing").dataset.state).toBe("passed");
    expect(field("Run").value).toBe(COUNTER_BUILD);
    expect(text(host().querySelector(".pl-summary"))).toContain(COUNTER_BUILD);
    expect(api.startPipeline).not.toHaveBeenCalled(); // reopening runs nothing
    await choose(field("Run"), "latest");
    await settle();
    expect(stage("timing").dataset.state).toBe("failed");
    // A timing check is not a part of a build: the window's list of runs knows the step, also when the service does not say it here.
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [check, ...runs] });
    await mount({ runs: [{ id: check.id, kind: "asic_flow", status: "succeeded", toStep: "OpenROAD.STAPrePNR" }] });
    await click(host().querySelector('[aria-label="Refresh the run record"]')!); await settle();
    expect([...field("Run").options].map(option => option.textContent)[1]).toBe("11 Oct 22:05 · timing check · succeeded");
  });

  it("says a partial run that is still going will stop, not that it has stopped", async () => {
    const record = inFlight("placement");
    record.manifest = manifest("running", { options: { simulate: true, toStep: "OpenROAD.GlobalPlacement" } });
    vi.mocked(api.getPipeline).mockResolvedValue(record);
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [run(PIPELINE_ID, { source: "pipeline", status: "running" })] });
    await mount();
    const banner = text(host().querySelector(".pl-banner"));
    expect(banner).toContain("It will stop after Placement (OpenROAD.GlobalPlacement) by request");
    expect(banner).toContain("it will not be a complete build");
    expect(banner).not.toContain("Stopped after");
  });

  it("marks a partial run, and says which step it stopped after", async () => {
    const record = counter();
    record.id = PIPELINE_ID; record.source = "pipeline";
    record.manifest = manifest("succeeded", { options: { simulate: true, toStep: "OpenROAD.CTS" } });
    vi.mocked(api.getPipeline).mockResolvedValue(record);
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [run(PIPELINE_ID, { source: "pipeline", partial: true })] });
    await mount();
    const banner = text(host().querySelector(".pl-banner"));
    expect(banner).toContain("Partial run.");
    expect(banner).toContain("Stopped after Clock tree (OpenROAD.CTS) by request");
    expect(banner).toContain("not a complete build");
  });

  it("warns that the record is out of date when the files changed since the run", async () => {
    const record = counter();
    record.status = "stale"; record.stale = "design files changed since";
    vi.mocked(api.getPipeline).mockResolvedValue(record);
    await mount();
    expect(text(host().querySelector(".pl-chip-big"))).toBe("Out of date");
    const banner = host().querySelector(".pl-banner")!;
    expect(text(banner)).toContain("Out of date (design files changed since).");
    expect(text(banner)).toContain("describes an earlier state of the project");
    // the recorded decision on the external card is not presented as current either
    expect(text(outcome("external"))).toContain("Your design changed since this run (design files changed since)");
  });

  it("says a simulation matched to the build by its files was run separately", async () => {
    const record = counter();
    record.link = "fingerprint";
    record.stages = record.stages.map(item => item.id === "simulation"
      ? { ...item, state: "passed" as const, jobId: "sim-9", detail: "The testbench finished without a failure." } : item);
    vi.mocked(api.getPipeline).mockResolvedValue(record);
    await mount();
    expect(stage("simulation").dataset.state).toBe("passed");
    expect(text(stage("simulation"))).toContain("Run separately.");
  });
});

describe("external fabrication acceptance", () => {
  beforeEach(() => { vi.mocked(api.getPipeline).mockResolvedValue(timing()); });

  it("is not established until it is recorded, and always says it is self-reported", async () => {
    await mount();
    const card = outcome("external");
    expect(text(card.querySelector(".pl-chip"))).toBe("Not established");
    expect(text(card)).toContain("A passing build and precheck are not an acceptance.");
    expect(text(card.querySelector(".pl-warning"))).toBe("Self-reported: NanoMuck cannot verify this.");
    expect(card.querySelector("form")).toBeNull();
    expect(button("Record an outcome from the operator", card).getAttribute("aria-expanded")).toBe("false");
  });

  it("posts the status, reference and notes, then shows the recorded decision as self-reported", async () => {
    const saved = timing();
    saved.outcomes[2] = { ...saved.outcomes[2], state: "self_reported", stale: false,
      record: recorded("accepted", "SHUTTLE-42", "Accepted by e-mail"),
      detail: "You recorded “accepted” (SHUTTLE-42). NanoMuck cannot verify it." };
    vi.mocked(api.getPipeline).mockResolvedValueOnce(timing()).mockResolvedValue(saved);
    vi.mocked(api.recordExternalOutcome).mockResolvedValue(recorded("accepted", "SHUTTLE-42", "Accepted by e-mail"));
    await mount();
    await click(button("Record an outcome from the operator", outcome("external")));
    const form = outcome("external").querySelector("form")!;
    expect(button("Record an outcome from the operator", outcome("external")).getAttribute("aria-expanded")).toBe("true");
    expect([...field("Status").options].map(option => option.value)).toEqual(["submitted", "accepted", "rejected"]);
    expect(field("Status").value).toBe("submitted");
    await choose(field("Status"), "accepted");
    await type(field<HTMLInputElement>("Reference"), "SHUTTLE-42");
    await type(field<HTMLTextAreaElement>("Notes"), "Accepted by e-mail");
    await click(button("Save self-reported outcome", form));
    await settle();
    expect(api.recordExternalOutcome).toHaveBeenCalledTimes(1);
    expect(api.recordExternalOutcome).toHaveBeenCalledWith(project.descriptorPath, TIMING_BUILD, "accepted", "SHUTTLE-42", "Accepted by e-mail");
    const card = outcome("external");
    expect(card.querySelector("form")).toBeNull();
    expect(text(card.querySelector(".pl-chip"))).toBe("Self-reported");
    expect(text(card)).toContain("SHUTTLE-42");
    expect(text(card)).toContain("Accepted by the operator");
    expect(text(card)).toContain("Accepted by e-mail");
    expect(text(card)).toContain("not verified by NanoMuck");
    expect(text(card)).toContain("d7c39f752c8e");
    expect(text(card.querySelector(".pl-warning"))).toBe("Self-reported: NanoMuck cannot verify this.");
    expect(text(card)).toContain("Recorded as self-reported.");
    // the other two outcomes did not change because of it
    expect(text(outcome("build").querySelector(".pl-chip"))).toBe("Failed");
    expect(text(outcome("target").querySelector(".pl-chip"))).toBe("Not applicable");
    expect(button("Update the recorded outcome", card)).toBeTruthy();
  });

  it("shows the daemon's refusal in the form and keeps what was typed", async () => {
    vi.mocked(api.recordExternalOutcome).mockRejectedValue(new Error("Only a finished ASIC build can carry an external outcome"));
    await mount();
    await click(button("Record an outcome from the operator", outcome("external")));
    await type(field<HTMLInputElement>("Reference"), "REF-1");
    await click(button("Save self-reported outcome", outcome("external")));
    await settle();
    expect(text(outcome("external").querySelector('[role="alert"]'))).toContain("Only a finished ASIC build can carry an external outcome");
    expect(field<HTMLInputElement>("Reference").value).toBe("REF-1");
  });

  it("notes when the layout changed after the decision was recorded", async () => {
    const record = counter();
    record.outcomes[2] = { ...record.outcomes[2], stale: true,
      detail: "You recorded “submitted” (test-ref). NanoMuck cannot verify it. The GDS has changed since; this record is about an older layout." };
    vi.mocked(api.getPipeline).mockResolvedValue(record);
    await mount();
    const card = outcome("external");
    expect(text(card)).toContain("The layout changed after this was recorded");
    expect(text(card.querySelector(".pl-chip"))).toBe("Self-reported");
    expect(text(card)).toContain("test-ref");
    expect(text(card)).toContain("Submitted, no decision yet");
  });

  it("cannot record an outcome for a run that has no build or is still running", async () => {
    const running = inFlight("cts");
    vi.mocked(api.getPipeline).mockResolvedValue(running);
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [run(PIPELINE_ID, { source: "pipeline", status: "running" })] });
    await mount();
    await click(button(/Record an outcome|Update the recorded outcome/, outcome("external")));
    expect(text(outcome("external"))).toContain("The build is still running.");
    expect(button("Save self-reported outcome", outcome("external")).disabled).toBe(true);
  });

  it.each([
    ["cancelled", "was cancelled"],
    ["interrupted", "was interrupted when the daemon stopped"],
  ] as const)("says up front that a build that %s cannot carry an operator's outcome, instead of failing on Save", async (buildStatus, why) => {
    // The daemon answers 400 "Only a finished ASIC build can carry an external outcome" for these: the form
    // used to offer a Save that could only fail, with no hint of why.
    const stopped = timing();
    stopped.buildStatus = buildStatus;
    vi.mocked(api.getPipeline).mockResolvedValue(stopped);
    await mount();
    await click(button("Record an outcome from the operator", outcome("external")));
    expect(text(outcome("external"))).toContain(`The build ${why}, so it never finished`);
    expect(button("Save self-reported outcome", outcome("external")).disabled).toBe(true);
    expect(api.recordExternalOutcome).not.toHaveBeenCalled();
  });

  it("still allows an outcome for a build that finished, whether it passed or failed", async () => {
    for (const buildStatus of ["succeeded", "failed"] as const) {
      const done = timing();
      done.buildStatus = buildStatus;
      vi.mocked(api.getPipeline).mockResolvedValue(done);
      await mount();
      await click(button(/Record an outcome|Update the recorded outcome/, outcome("external")));
      expect(button("Save self-reported outcome", outcome("external")).disabled).toBe(false);
      expect(text(outcome("external"))).not.toContain("never finished");
      await act(async () => root!.unmount());
      root = null; document.body.innerHTML = "";
    }
  });
});

describe("tools, technology and layout", () => {
  it("lists the exact tool versions recorded with the run and the technology, pinned against recorded", async () => {
    vi.mocked(api.getPipeline).mockResolvedValue(timing());
    await mount();
    const area = section("Tools and technology");
    const tools = [...area.querySelectorAll(".pl-tools > div")].map(item => [text(item.querySelector("dt")), text(item.querySelector("dd"))]);
    expect(tools.map(([name]) => name)).toEqual(["LibreLane", "Yosys", "OpenROAD", "KLayout", "Magic", "Netgen", "PDK"]);
    expect(tools[0][1]).toBe("LibreLane v3.0.14");
    expect(tools[1][1]).toContain("Yosys 0.62");
    expect(tools[3][1]).toBe("KLayout 0.30.7");
    expect(tools[6][1]).toBe("sky130A open_pdks 8afc8346a57f (matches the LibreLane pin)");
    const technology = text(area);
    expect(technology).toContain("sky130A / sky130_fd_sc_hd");
    expect(technology).toContain("SkyWater SKY130 (130 nm CMOS)");
    expect(technology).toContain("Pinned PDK revision8afc8346a57f");
    expect(technology).toContain("PDK recorded with this runsky130A open_pdks 8afc8346a57f (matches the LibreLane pin)");
    expect(technology).toContain("Digital flowverified: LibreLane Classic, fail-closed build acceptance");
    const command = area.querySelector("details:last-of-type")!;
    expect(text(command.querySelector("summary"))).toBe("Command line used");
    expect(text(command)).toContain("librelane --flow Classic --manual-pdk --pdk-root /opt/siliconbench/pdks");
    expect(command.hasAttribute("open")).toBe(false);
  });

  it("says what it does not know instead of inventing it", async () => {
    const record = counter();
    record.tools = {};
    record.technology = { pdk: "weird9", scl: "weird_hd", flow: "librelane", recordedPdk: null, known: false };
    record.command = null;
    vi.mocked(api.getPipeline).mockResolvedValue(record);
    await mount();
    const body = text(host());
    expect(body).toContain("No tool versions were recorded with this run.");
    expect(body).toContain("weird9 / weird_hd");
    expect(body).toContain("PDK recorded with this runNot recorded");
    expect(body).toContain("This PDK is not in NanoMuck's table of process nodes");
    expect(body).toContain("Not pinned");
    expect(body).not.toContain("Command line used");
  });

  it("shows the scope of a learning flow", async () => {
    const record = counter();
    record.technology = { ...record.technology, status: "learning", fabricable: false,
      scope: "Learning flow: routing DRC and timing only. Results are estimates and are never accepted for fabrication.",
      notes: ["Open PDK, no shuttle."] };
    vi.mocked(api.getPipeline).mockResolvedValue(record);
    await mount();
    expect(text(host())).toContain("Learning flow: routing DRC and timing only.");
    expect(text(host())).toContain("learning, not for fabrication");
    expect(text(host())).toContain("Open PDK, no shuttle.");
  });

  it("offers the layout of exactly this run in the IDE viewer and in native KLayout", async () => {
    const props = await mount();
    const gds = counter().gds!;
    const layout = section("Layout");
    expect(text(layout)).toContain("counter.gds");
    expect(text(layout)).toContain("332 KB");
    expect(text(layout)).toContain("d8005e390d9e");
    expect(text(layout)).toContain("The in-IDE viewer draws the shapes of exactly this file.");
    expect(layout.querySelector(".pl-note")).toBeNull(); // the build checks passed: no caution
    await click(button("View layout", layout));
    expect(props.onOpenArtifact).toHaveBeenCalledWith(COUNTER_BUILD, { name: "counter.gds", path: gds.path, mediaType: "application/octet-stream" });
    await click(button("Open in native KLayout", layout));
    expect(props.onOpenNative).toHaveBeenCalledWith(gds.path);
  });

  it("has no layout section when the run produced none, and no native button without a handler", async () => {
    const record = counter();
    record.gds = null;
    vi.mocked(api.getPipeline).mockResolvedValueOnce(record);
    await mount();
    expect([...host().querySelectorAll("h3")].map(item => text(item))).not.toContain("Layout");
    vi.mocked(api.getPipeline).mockResolvedValue(counter());
    await act(async () => { root!.unmount(); });
    root = null; document.body.innerHTML = "";
    await mount({ onOpenNative: undefined });
    expect(button("Open in native KLayout")).toBeUndefined();
    expect(button("View layout")).toBeTruthy();
  });
});

describe("the files that belong to a run", () => {
  it("opens a file of a run through the output viewer with its job, name, path and type", async () => {
    const props = await mount();
    await click(toggle("physical"));
    const open = stage("physical").querySelector<HTMLButtonElement>('button[aria-label="Open magic-streamout / magic-streamout.log"]')!;
    expect(open).toBeTruthy();
    await click(open);
    expect(props.onOpenArtifact).toHaveBeenCalledWith(COUNTER_BUILD, {
      name: "magic-streamout.log",
      path: ".wafersmith/runs/asic-bcdfa72c3478/design/runs/asic-bcdfa72c3478/57-magic-streamout/magic-streamout.log",
      mediaType: "text/plain" });
    const entry = [...stage("physical").querySelectorAll(".pl-artifacts li")].find(item => text(item).includes("magic-streamout.log"))!;
    expect(text(entry)).toContain("Log · magic-streamout · 23 KB");
  });

  it("lists the final layout files of the last stage with their role and size", async () => {
    await mount();
    await click(toggle("gds"));
    const entry = [...stage("gds").querySelectorAll(".pl-artifacts li")].find(item => text(item).includes("counter.gds"))!;
    expect(text(entry)).toContain("Layout (GDSII) · 332 KB");
    expect(text(stage("gds"))).toContain("Files from this run");
  });

  it("says how many more files there are than listed", async () => {
    const record = counter();
    record.stages = record.stages.map(item => item.id === "routing" ? { ...item, artifactsTruncated: 12 } : item);
    vi.mocked(api.getPipeline).mockResolvedValue(record);
    await mount();
    await click(toggle("routing"));
    expect(text(stage("routing").querySelector(".pl-more"))).toContain("+12 more");
    await click(toggle("cts"));
    expect(stage("cts").querySelector(".pl-more")).toBeNull();
  });

  it("opens the project's own source files in the editor, not through a run", async () => {
    const props = await mount();
    await click(toggle("inputs"));
    const body = stage("inputs").querySelector(".pl-stage-body")!;
    expect(text(body)).toContain("Files this run was built from");
    expect(text(body.querySelector(".pl-metrics"))).toContain("Clock clk10 ns");
    const source = [...body.querySelectorAll(".pl-artifacts li")].find(item => text(item).includes("src/counter.sv"))!;
    expect(text(source)).toMatch(/Source · sha256 [0-9a-f]{12}/);
    await click(source.querySelector("button")!);
    expect(props.onOpenSource).toHaveBeenCalledWith("src/counter.sv");
    expect(props.onOpenArtifact).not.toHaveBeenCalled();
  });

  it("offers no Open button for a project file when the editor cannot be reached", async () => {
    await mount({ onOpenSource: undefined });
    await click(toggle("inputs"));
    expect(stage("inputs").querySelector(".pl-artifacts button")).toBeNull();
    expect(text(stage("inputs").querySelector(".pl-artifacts"))).toContain("src/counter.sv");
  });

  it("opens the step inspector for the stage's build, but not for the simulation", async () => {
    const props = await mount();
    await click(toggle("placement"));
    await click(button("Inspect steps", stage("placement")));
    expect(props.onInspectSteps).toHaveBeenCalledWith(COUNTER_BUILD);
    await click(toggle("simulation"));
    expect(button("Inspect steps", stage("simulation"))).toBeUndefined();
  });
});

describe("accessibility basics", () => {
  const name = (element: Element) => (element.getAttribute("aria-label") ?? "").trim() || text(element).trim() || (element.getAttribute("title") ?? "").trim();
  function check(scope: HTMLElement) {
    for (const item of scope.querySelectorAll("button")) expect(name(item), item.outerHTML.slice(0, 140)).not.toBe("");
    for (const item of scope.querySelectorAll("select, input, textarea")) {
      const labelled = item.getAttribute("aria-label") || item.closest("label") || (item.id && scope.querySelector(`label[for="${item.id}"]`));
      expect(Boolean(labelled), item.outerHTML.slice(0, 140)).toBe(true);
    }
    for (const item of scope.querySelectorAll("[aria-controls]")) expect(scope.querySelector(`[id="${item.getAttribute("aria-controls")}"]`)).not.toBeNull();
    for (const item of scope.querySelectorAll("[aria-expanded]")) expect(["true", "false"]).toContain(item.getAttribute("aria-expanded"));
    for (const item of scope.querySelectorAll("ol[aria-label], ul[aria-label]")) {
      for (const child of item.children) expect(child.tagName).toBe("LI");
    }
    const ids = [...scope.querySelectorAll("[id]")].map(item => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(scope.querySelectorAll("h1")).toHaveLength(0);
  }

  it("gives every button, field and disclosure a name, in every state of the panel", async () => {
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [run(TIMING_BUILD, { status: "failed" }), run(COUNTER_BUILD)] });
    vi.mocked(api.getPipeline).mockResolvedValue(timing());
    await mount();
    check(host());
    for (const item of host().querySelectorAll<HTMLButtonElement>("button.pl-stage-toggle")) {
      if (item.getAttribute("aria-expanded") === "false") await click(item);
    }
    await click(button("Record an outcome from the operator", outcome("external")));
    check(host());
    expect(host().querySelectorAll("button.pl-stage-toggle")).toHaveLength(11);
    expect(host().querySelectorAll('button[aria-expanded="true"]').length).toBeGreaterThan(10);
  });

  it("has no close button of its own (the dock tab closes it) and names the empty and running states", async () => {
    vi.useFakeTimers();
    vi.mocked(api.getPipeline).mockResolvedValue(emptyRecord());
    const props = await mount();
    check(host());
    expect(host().querySelector('button[aria-label="Close RTL to GDS pipeline"]')).toBeNull();
    vi.mocked(api.getPipeline).mockResolvedValue(inFlight("cts"));
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [run(PIPELINE_ID, { source: "pipeline", status: "running" })] });
    await act(async () => { root!.render(<PipelinePanel {...props} revision="later" />); });
    await tick(2000);
    expect(stage("cts").dataset.state).toBe("running");
    check(host());
    expect(host().querySelector('section[aria-label="RTL to GDS pipeline"]')).not.toBeNull();
  });

  it("never shows a state by colour alone: every stage has its word and its own icon shape", async () => {
    vi.mocked(api.getPipeline).mockResolvedValue(inFlight("synthesis"));
    await mount();
    const seen = new Map<string, string>();
    for (const item of host().querySelectorAll<HTMLElement>("li[data-stage]")) {
      const glyph = item.querySelector(".pl-stage-glyph svg")!;
      expect(glyph.getAttribute("aria-hidden")).toBe("true");
      expect(text(item.querySelector(".pl-chip")).length).toBeGreaterThan(0);
      seen.set(item.dataset.state!, glyph.getAttribute("class") ?? "");
    }
    expect([...seen.keys()].sort()).toEqual(["passed", "pending", "review", "running"]);
    expect(new Set(seen.values()).size).toBe(seen.size); // four states, four different icons
  });
});

// --- the review of the milestone 1 interface: UI-01 to UI-11 and the read that was never allowed to finish -----

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
const liveText = () => text(host().querySelector('[role="status"]'));

describe("watching a run that logs many lines a second (UI-01, R7)", () => {
  it("does not restart the first read of a run on every event, so the record does appear", async () => {
    const gate = deferred<PipelineRecord>();
    vi.mocked(api.getPipeline).mockReturnValue(gate.promise);
    const props = await mount();
    expect(liveText()).toBe("Reading the recorded run…");
    for (let index = 0; index < 25; index += 1) {
      await act(async () => { root!.render(<PipelinePanel {...props} revision={`event-${index}`} />); });
    }
    expect(api.getPipeline).toHaveBeenCalledTimes(1); // the read in flight was not thrown away 25 times
    await act(async () => { gate.resolve(counter()); });
    await settle();
    expect(host().querySelectorAll(".pl-stages > li")).toHaveLength(11);
    expect(liveText()).toBe("");
    expect(api.getPipeline).toHaveBeenCalledTimes(1);
  });

  it("keeps Run off and Stop on between the start's answer and the first read of the new run", async () => {
    const gate = deferred<PipelineRecord>();
    vi.mocked(api.startPipeline).mockResolvedValue(manifest("running"));
    vi.mocked(api.getPipeline).mockImplementation(async (_path, id) => id === PIPELINE_ID ? gate.promise : emptyRecord());
    await mount();
    await click(button("Run RTL to GDS"));
    await settle();
    expect(api.getPipeline).toHaveBeenLastCalledWith(project.descriptorPath, PIPELINE_ID); // that read has not answered
    expect(button("Run RTL to GDS").disabled).toBe(true); // a second press would only earn a 409
    expect(button("Stop")).toBeTruthy();
    await act(async () => { gate.resolve(inFlight("synthesis")); });
    await settle();
    expect(stage("synthesis").dataset.state).toBe("running");
    expect(button("Run RTL to GDS").disabled).toBe(true);
    expect(button("Stop")).toBeTruthy();
  });

  it("never reads twice at once: a slow read is applied, not superseded by every tick after it", async () => {
    vi.useFakeTimers();
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [run(PIPELINE_ID, { source: "pipeline", status: "running" })] });
    const slow = deferred<PipelineRecord>();
    const catchUp = deferred<PipelineRecord>();
    vi.mocked(api.getPipeline).mockResolvedValueOnce(inFlight("synthesis")).mockReturnValueOnce(slow.promise)
      .mockReturnValueOnce(catchUp.promise).mockResolvedValue(inFlight("cts"));
    await mount();
    await tick(1500); // the poll starts a read and it hangs
    expect(api.getPipeline).toHaveBeenCalledTimes(2);
    await tick(7000); // ticks and an event while it hangs start nothing on top of it
    expect(api.getPipeline).toHaveBeenCalledTimes(2);
    await act(async () => { slow.resolve(inFlight("floorplan")); });
    await tick(0);
    expect(stage("floorplan").dataset.state).toBe("running"); // the slow answer was applied, not dropped
    expect(api.getPipeline).toHaveBeenCalledTimes(3); // and the ticks it made the panel skip are made up for, once
    await act(async () => { catchUp.resolve(inFlight("cts")); });
    await tick(0);
    expect(stage("cts").dataset.state).toBe("running");
    await tick(1500);
    expect(api.getPipeline).toHaveBeenCalledTimes(4);
  });
});

describe("starting from the editor (UI-02)", () => {
  it("saves first, like every other run action, and only then starts the run", async () => {
    const order: string[] = [];
    vi.mocked(api.startPipeline).mockImplementation(async () => { order.push("start"); return manifest("running"); });
    const beforeAction = vi.fn(async () => { order.push("save"); });
    await mount({ beforeAction });
    await click(button("Run RTL to GDS"));
    await settle();
    expect(beforeAction).toHaveBeenCalledTimes(1);
    expect(order).toEqual(["save", "start"]);
  });

  it("does not start a run when the save failed, and says why like any run that could not start", async () => {
    await mount({ beforeAction: async () => { throw new Error("Could not write src/counter.sv: disk full"); } });
    await click(button("Run RTL to GDS"));
    await settle();
    expect(api.startPipeline).not.toHaveBeenCalled();
    expect(text(host().querySelector('[role="alert"]'))).toContain("Could not start the run. Could not write src/counter.sv: disk full");
    expect(button("Run RTL to GDS").disabled).toBe(false);
  });
});

describe("stopping (UI-05)", () => {
  it("says 'Stopping' only for the run Stop was pressed for, never for the next one", async () => {
    vi.useFakeTimers();
    const second = "pl-ba9876543210";
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [run(PIPELINE_ID, { source: "pipeline", status: "running" }), run(COUNTER_BUILD)] });
    vi.mocked(api.getPipeline).mockImplementation(async (_path, id) => id === PIPELINE_ID ? inFlight("cts") : counter());
    vi.mocked(api.cancelPipeline).mockResolvedValue(manifest("running"));
    await mount();
    await choose(field("Run"), COUNTER_BUILD); // an older run is on screen while the pipeline run goes on
    await tick(0);
    expect(stage("synthesis").dataset.state).toBe("passed");
    await click(button("Stop"));
    await act(async () => answer("yes")); // a run of more than a minute asks once
    expect(api.cancelPipeline).toHaveBeenCalledWith(PIPELINE_ID);
    expect(liveText()).toBe("Stopping the chip build…");
    // the run ends; the record on screen was never the live one
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [run(PIPELINE_ID, { source: "pipeline", status: "cancelled" }), run(COUNTER_BUILD)] });
    await tick(1500);
    expect(liveText()).not.toContain("Stopping");
    expect(button("Stop")).toBeUndefined();
    // the next run starts: its Stop is a working button, not a stuck "Stopping…"
    const next = inFlight("floorplan");
    next.id = second; next.manifest = manifest("running", { id: second });
    vi.mocked(api.startPipeline).mockResolvedValue(manifest("running", { id: second }));
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [run(second, { source: "pipeline", status: "running" }), run(PIPELINE_ID, { source: "pipeline", status: "cancelled" })] });
    vi.mocked(api.getPipeline).mockImplementation(async (_path, id) => id === second ? next : counter());
    await click(button("Run RTL to GDS"));
    await tick(0);
    const stop = button("Stop");
    expect(stop).toBeTruthy();
    expect(stop.disabled).toBe(false);
    expect(liveText()).toBe("Running: Floorplan & power grid.");
  });
});

describe("a run set to stop early that did not (UI-06)", () => {
  it("says it was set to stop there, not that it stopped by request, when it failed on the way", async () => {
    const record = counter();
    record.id = PIPELINE_ID; record.source = "pipeline"; record.status = "failed";
    record.manifest = manifest("failed", { error: "LibreLane exited with code 2", options: { simulate: true, toStep: "OpenROAD.DetailedRouting" } });
    vi.mocked(api.getPipeline).mockResolvedValue(record);
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [run(PIPELINE_ID, { source: "pipeline", status: "failed" })] });
    await mount();
    const banners = [...host().querySelectorAll(".pl-banner")].map(item => text(item)).join(" | ");
    expect(banners).toContain("Partial run requested.");
    expect(banners).toContain("set to stop after Routing (OpenROAD.DetailedRouting)");
    expect(banners).not.toContain("Stopped after");
    expect(banners).toContain("Why the run ended. LibreLane exited with code 2");
  });
});

describe("the age of what a run shows", () => {
  it("does not say to run again while the run is going", async () => {
    const record = counter();
    record.stale = "project settings changed since";
    vi.mocked(api.getPipeline).mockResolvedValue(record);
    await mount();
    expect(host().textContent).toContain("Run again to refresh it.");
    await act(async () => root!.unmount()); root = null; document.body.innerHTML = "";
    vi.mocked(api.getPipeline).mockResolvedValue({ ...record, status: "running" });
    await mount();
    expect(host().textContent).toContain("You changed the settings after this build began.");
    expect(host().textContent).not.toContain("Run again to refresh it.");
  });
  it("says when the simulation ran that passed with the files of this build", async () => {
    const record = counter(), stage = record.stages.find(item => item.id === "simulation")!;
    Object.assign(stage, { state: "passed", stale: null, completedAt: "2026-12-23T12:00:00Z", detail: "Passed with the files of this build. 3 checks." });
    vi.mocked(api.getPipeline).mockResolvedValue(record);
    await mount();
    expect(text(host().querySelector('[data-stage="simulation"]'))).toMatch(/Passed with the files of this build, 23 Dec( 2026,)? \d\d:\d\d\. 3 checks\./);
  });
});

describe("what the header says it judged (UI-03)", () => {
  it("heads every kind of record with its own words and note, and a pass only for a judged build", async () => {
    const wording: Record<string, { label: string; note: RegExp }> = {
      failed: { label: "Failed", note: /failed/ },
      stale: { label: "Out of date", note: /changed since/ },
      review: { label: "Build checks passed, needs review", note: /judged and every required check passed/ },
      passed: { label: "Build checks passed", note: /^Every required build check passed/ },
      incomplete: { label: "Incomplete", note: /no overall verdict.*not judged/i },
    };
    for (const [status, expected] of Object.entries(wording)) {
      const record = counter();
      record.status = status as PipelineRecord["status"];
      if (status === "stale") record.stale = "design files changed since";
      vi.mocked(api.getPipeline).mockResolvedValue(record);
      await mount();
      const summary = host().querySelector(".pl-summary")!;
      expect(text(summary.querySelector(".pl-chip-big")), status).toBe(expected.label);
      expect(await textWithInfo(summary.querySelector(":scope > p.pl-muted")), status).toMatch(expected.note);
      const claimsPass = /passed/i.test(text(summary.querySelector(".pl-chip-big")));
      expect(claimsPass, status).toBe(status === "review" || status === "passed");
      await act(async () => root!.unmount());
      root = null; document.body.innerHTML = "";
    }
  });

  it.each(["review", "passed"] as const)("does not head a record %s over a Build checks card that says not run (the old daemon's partial run)", async status => {
    // Exactly what the daemon used to send for a run stopped after Floorplan and for a simulation with no build.
    const record = counter();
    record.status = status;
    record.outcomes[0] = { ...record.outcomes[0], state: "not_run",
      detail: "Stopped after OpenROAD.Floorplan as requested. A partial run is never judged for acceptance." };
    vi.mocked(api.getPipeline).mockResolvedValue(record);
    await mount();
    const summary = host().querySelector(".pl-summary")!;
    expect(text(summary.querySelector(".pl-chip-big"))).toBe("Incomplete");
    expect(text(summary)).not.toMatch(/Build checks passed|required (build )?check passed/); // stage counts may say "passed"
    expect(text(outcome("build").querySelector(".pl-chip"))).toBe("Not run"); // header and card agree
    expect(summary.getAttribute("data-tone")).toBe("idle");
  });
});

describe("a stage whose result cannot be confirmed (R2)", () => {
  it("is shown as not confirmed: not passed, not waiting", async () => {
    const record = inFlight("floorplan");
    record.stages = record.stages.map(item => item.id === "synthesis"
      ? { ...item, state: "unknown" as const, steps: [], metrics: [], artifacts: [], checks: [],
        detail: "The build is running in the runtime's scratch space and its step output cannot be read right now, so what this stage did is not confirmed yet." }
      : item);
    vi.mocked(api.getPipeline).mockResolvedValue(record);
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [run(PIPELINE_ID, { source: "pipeline", status: "running" })] });
    await mount();
    expect(stage("synthesis").dataset.state).toBe("unknown");
    expect(text(stage("synthesis").querySelector(".pl-chip"))).toBe("Not confirmed");
    await click(toggle("synthesis")); // the full explanation sits behind the (i) of the opened stage
    expect(await textWithInfo(stage("synthesis"))).toContain("is not confirmed yet");
    expect(text(host().querySelector('[aria-label="Stages by result"]'))).toContain("1 not confirmed");
    expect(text(host().querySelector(".pl-legend-list"))).toContain("Not confirmed");
  });
});

describe("telling a screen reader how the run ended (UI-11)", () => {
  it("replaces the progress line with the outcome when the run ends, and keeps it until the next run", async () => {
    vi.useFakeTimers();
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [run(PIPELINE_ID, { source: "pipeline", status: "running" })] });
    vi.mocked(api.getPipeline).mockResolvedValue(inFlight("routing"));
    await mount();
    expect(liveText()).toBe("Running: Routing.");
    const ended = timing();
    ended.id = PIPELINE_ID; ended.source = "pipeline";
    ended.manifest = manifest("failed", { error: "LibreLane exited with code 2" });
    vi.mocked(api.getPipeline).mockResolvedValue(ended);
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [run(PIPELINE_ID, { source: "pipeline", status: "failed" })] });
    await tick(1500);
    expect(liveText()).toBe("Run failed at Timing & power analysis.");
    await tick(6000);
    expect(liveText()).toBe("Run failed at Timing & power analysis."); // still said, not cleared a moment later
    // a new run clears it: the old verdict is not about this run
    vi.mocked(api.startPipeline).mockResolvedValue(manifest("running", { id: "pl-ba9876543210" }));
    const next = inFlight("synthesis");
    next.id = "pl-ba9876543210"; next.manifest = manifest("running", { id: "pl-ba9876543210" });
    vi.mocked(api.getPipeline).mockImplementation(async (_path, id) => id === "pl-ba9876543210" ? next : ended);
    await click(button("Run RTL to GDS"));
    await tick(0);
    expect(liveText()).toBe("Running: Synthesis.");
  });

  it("says a passing run finished with the words of what was judged", async () => {
    vi.useFakeTimers();
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [run(PIPELINE_ID, { source: "pipeline", status: "running" })] });
    vi.mocked(api.getPipeline).mockResolvedValue(inFlight("gds"));
    await mount();
    const done = counter();
    done.id = PIPELINE_ID; done.source = "pipeline"; done.status = "passed";
    done.manifest = manifest("succeeded");
    vi.mocked(api.getPipeline).mockResolvedValue(done);
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [run(PIPELINE_ID, { source: "pipeline", status: "succeeded" })] });
    await tick(1500);
    expect(liveText()).toBe("Run finished: Build checks passed.");
  });

  it("says nothing about a run it never saw running", async () => {
    await mount();
    expect(liveText()).toBe("");
  });
});

describe("open evidence from a failed stage", () => {
  const evidenceButton = (id: string) => stage(id).querySelector<HTMLButtonElement>("button[aria-label^='Open evidence']");

  it("is offered on the stage that failed, and asks for the step that did not finish", async () => {
    vi.mocked(api.getPipeline).mockResolvedValue(timing());
    const props = await mount({ onOpenEvidence: vi.fn() });
    const failed = evidenceButton("timing")!;
    expect(failed.getAttribute("aria-label")).toBe("Open evidence for Timing & power analysis");
    expect(failed.title).toContain("Nothing is rerun");
    await click(failed);
    expect(props.onOpenEvidence).toHaveBeenCalledWith(TIMING_BUILD, { step: "72-checker-setupviolations" });
    // the other stages of the run did not fail: no action there
    for (const id of ["synthesis", "routing", "physical"]) {
      await click(toggle(id));
      expect(evidenceButton(id)).toBeNull();
    }
  });

  it("waits for the end of a build whose timing has failed already", async () => {
    vi.mocked(api.getPipeline).mockResolvedValue({ ...timing(), buildStatus: "running" });
    await mount({ onOpenEvidence: vi.fn() });
    if (!button("Inspect steps")) await click(toggle("timing"));
    expect(button("Inspect steps")).toBeDefined();
    expect(evidenceButton("timing")).toBeNull();             // the service answers only for a build that has ended
  });

  it("is not offered on a build that passed or is waiting for review, nor without a host that can open it", async () => {
    vi.mocked(api.getPipeline).mockResolvedValue(counter());
    await mount({ onOpenEvidence: vi.fn() });
    await click(toggle("rtl_checks"));                      // a stage that needs review is not a failure
    for (const item of host().querySelectorAll("li[data-stage]")) expect(item.querySelector("button[aria-label^='Open evidence']")).toBeNull();
    await act(async () => root!.unmount()); root = null; document.body.innerHTML = "";
    vi.mocked(api.getPipeline).mockResolvedValue(timing());
    await mount({ onOpenEvidence: undefined });
    expect(evidenceButton("timing")).toBeNull();
    expect(button("Inspect steps")).toBeDefined();           // the neighbouring action is unchanged
  });
});
