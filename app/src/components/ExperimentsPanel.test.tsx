// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { artifactSummary, candidateProblem, clockSaid, formatDelta, formatMetric, groupArtifacts, metricDelta, parseCandidateValues, splitColumns } from "../experiments/format";
import type { Experiment, ExperimentCandidate, ExperimentCatalogue, ExperimentPlan, ProjectInfo } from "../types";
import { NotStarted } from "../ide/startQuestion";
import { ExperimentsPanel, sameNumbers } from "./ExperimentsPanel";

vi.mock("../api/client", () => ({ api: {
  experimentCatalogue: vi.fn(), listExperiments: vi.fn(), previewExperiment: vi.fn(), createExperiment: vi.fn(),
  experimentAction: vi.fn(), candidateAction: vi.fn(), exportExperiment: vi.fn(), promotionPreview: vi.fn(),
  promoteCandidate: vi.fn(), getJob: vi.fn(),
} }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const project: ProjectInfo = { root: "demo", descriptorPath: "demo/counter.sbproj", descriptor: {
  schemaVersion: 1, name: "Demo", design: { top: "counter", sources: ["src/counter.sv"], testbenches: [] },
  asic: { flow: "librelane", pdk: "sky130A", scl: "sky130_fd_sc_hd", clock: { port: "clk", periodNs: 10 } },
} };

const catalogue: ExperimentCatalogue = {
  hardMaxRuns: 64, defaultMaxRuns: 8, execution: "sequential",
  workflows: [
    { id: "asic", label: "Digital ASIC · LibreLane Classic", supported: true, reason: "Runs Build ASIC per candidate.", measurementSignals: [], analysisType: null, parameters: [
      { id: "asic.tuning.FP_CORE_UTIL", label: "Core utilization", unit: "%", kind: "number", description: "Floorplan utilization.", consumedBy: "LibreLane config.json FP_CORE_UTIL", exclusiveMinimum: 0, exclusiveMaximum: 100, applicable: false, note: "This project sets a fixed die area.", caution: null, baseline: null },
      { id: "asic.tuning.PL_TARGET_DENSITY_PCT", label: "Placement density", unit: "%", kind: "number", description: "Placement density.", consumedBy: "LibreLane config.json PL_TARGET_DENSITY_PCT", exclusiveMinimum: 0, maximum: 100, applicable: true, note: null, caution: null, baseline: null },
      { id: "asic.tuning.SYNTH_STRATEGY", label: "Synthesis strategy", unit: "", kind: "enum", description: "ABC strategy.", consumedBy: "LibreLane config.json SYNTH_STRATEGY", options: ["AREA 0", "DELAY 2"], applicable: true, note: null, caution: null, baseline: null },
    ] },
    { id: "analog", label: "Analog SPICE · ngspice", supported: false, reason: "This project has no analog (ngspice) section.", parameters: [], measurementSignals: [], analysisType: null },
    { id: "mixed", label: "Mixed-signal", supported: false, reason: "No general executable mixed-signal workflow exists.", parameters: [], measurementSignals: [], analysisType: null },
  ],
};

const plan: ExperimentPlan = { runCount: 3, maxRuns: 8, errors: [], warnings: [], inputs: ["src/counter.sv"], candidates: [
  { id: "baseline", label: "Baseline · Placement density default", isBaseline: true, settings: { "asic.tuning.PL_TARGET_DENSITY_PCT": null }, descriptorSha256: "a".repeat(64), changes: [] },
  { id: "c01", label: "Placement density 40 %", isBaseline: false, settings: { "asic.tuning.PL_TARGET_DENSITY_PCT": 40 }, descriptorSha256: "b".repeat(64), changes: [{ parameter: "asic.tuning.PL_TARGET_DENSITY_PCT", label: "Placement density", unit: "%", baseline: null, value: 40 }] },
  { id: "c02", label: "Placement density 60 %", isBaseline: false, settings: { "asic.tuning.PL_TARGET_DENSITY_PCT": 60 }, descriptorSha256: "c".repeat(64), changes: [{ parameter: "asic.tuning.PL_TARGET_DENSITY_PCT", label: "Placement density", unit: "%", baseline: null, value: 60 }] },
] };

function candidate(id: string, overrides: Partial<ExperimentCandidate>): ExperimentCandidate {
  return {
    id, label: id, isBaseline: false, settings: { "asic.tuning.PL_TARGET_DENSITY_PCT": 40 }, descriptorSha256: "d".repeat(64), status: "succeeded",
    jobId: `asic-${id}`, attempts: [], startedAt: null, completedAt: null, error: null, generatedConfig: null, configSha256: null,
    toolVersions: {}, inputFingerprint: {}, artifacts: [{ name: "counter.gds", path: `.wafersmith/runs/asic-${id}/design/runs/x/final/gds/counter.gds`, mediaType: "application/octet-stream" }],
    measurements: [], evidence: null, ...overrides,
  };
}
const metric = (id: string, value: number | null, unit: string) => ({ id, label: id === "setup_wns" ? "Setup worst slack" : "Total power", unit, value, origin: `LibreLane final/metrics.json · ${id === "setup_wns" ? "timing__setup__ws" : "power__total"}`, note: value === null ? "Key was not reported by this LibreLane run." : null });
const goodEvidence = { processCompleted: "yes" as const, processDetail: "LibreLane exited with code 0.", artifactsGenerated: ["counter.gds"], timing: "met" as const, timingDetail: "Setup WNS 0.3 ns.", verification: "clean_reported" as const, verificationDetail: "Flow-reported counts." };

function experiment(overrides: Partial<Experiment> = {}): Experiment {
  return {
    schemaVersion: 1, kind: "wafersmith.experiment", id: "exp-0123456789", name: "Density sweep", workflow: "asic", workflowLabel: "Digital ASIC · LibreLane Classic",
    projectRoot: "demo", descriptorPath: "counter.sbproj", projectName: "Demo", createdAt: "2026-10-06T10:00:00Z", updatedAt: "2026-10-06T10:10:00Z",
    status: "completed_with_failures", cancelRequested: false, maxRuns: 8, executionPolicy: { mode: "sequential", maxConcurrent: 1 },
    parameters: [{ id: "asic.tuning.PL_TARGET_DENSITY_PCT", label: "Placement density", unit: "%", consumedBy: "LibreLane config.json PL_TARGET_DENSITY_PCT", values: [40, 60], baseline: null }],
    baseline: { descriptorSha256: "e".repeat(64), settings: { "asic.tuning.PL_TARGET_DENSITY_PCT": null }, descriptor: project.descriptor },
    inputs: { mode: "snapshot", directory: ".wafersmith/experiments/exp-0123456789/inputs", files: { "src/counter.sv": "f".repeat(64) }, combinedSha256: "9".repeat(64), referenced: [] },
    environment: { toolVersions: { librelane: "2.4.0" }, pdk: "sky130A", pdkNodeInfo: null }, measurementsConfig: [], notes: [], limitations: ["Not a tapeout certificate."], ownedElsewhere: false,
    candidates: [
      candidate("baseline", { isBaseline: true, settings: { "asic.tuning.PL_TARGET_DENSITY_PCT": null }, measurements: [metric("setup_wns", 0.3, "ns"), metric("power_total", null, "W")], evidence: goodEvidence }),
      candidate("c01", { measurements: [metric("setup_wns", 0.45, "ns"), metric("power_total", null, "W")], evidence: goodEvidence }),
      candidate("c02", { status: "failed", settings: { "asic.tuning.PL_TARGET_DENSITY_PCT": 60 }, error: "LibreLane exited with code 1", artifacts: [], measurements: [metric("setup_wns", null, "ns"), metric("power_total", null, "W")], evidence: { ...goodEvidence, processCompleted: "no", processDetail: "LibreLane exited with code 1", artifactsGenerated: [], timing: "unavailable", verification: "unavailable" } }),
    ],
    ...overrides,
  };
}

let root: Root | null = null;
async function render(props: Partial<Parameters<typeof ExperimentsPanel>[0]> = {}) {
  const mountPoint = document.createElement("div"); document.body.append(mountPoint);
    const host = document.body; /* dialogs render in a portal on the body, so queries start there */
  root = createRoot(mountPoint);
  const handlers = { beforeRun: vi.fn().mockResolvedValue(undefined), beforePromote: vi.fn().mockResolvedValue(undefined), onPromoted: vi.fn().mockResolvedValue(undefined), onOpenOutput: vi.fn(), onOpenNative: vi.fn(), onOpenFile: vi.fn(), onClose: vi.fn() };
  await act(async () => { root!.render(<ExperimentsPanel project={project} {...handlers} {...props} />); });
  return { host, handlers };
}
function input(element: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}
const button = (host: HTMLElement, text: string) => [...host.querySelectorAll("button")].find((item) => item.textContent?.startsWith(text))!;
const waitForDebounce = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 320)); });

afterEach(async () => { if (root) await act(async () => root!.unmount()); root = null; vi.clearAllMocks(); document.body.innerHTML = ""; });

describe("experiment formatting", () => {
  it("marks a run as the same as the baseline only when every number is the same and there are some", () => {
    const three = [metric("setup_wns", 0.3, "ns"), metric("area", 12, "um^2"), metric("hold_wns", 0.1, "ns"), metric("power_total", null, "W")];
    const baseline = candidate("baseline", { isBaseline: true, measurements: three });
    expect(sameNumbers(candidate("c01", { measurements: three }), baseline)).toBe(true);
    expect(sameNumbers(baseline, baseline)).toBe(false);
    expect(sameNumbers(candidate("c01", { measurements: three }), undefined)).toBe(false);
    expect(sameNumbers(candidate("c01", { measurements: [metric("setup_wns", 0.31, "ns"), ...three.slice(1)] }), baseline)).toBe(false);
    expect(sameNumbers(candidate("c01", { measurements: three.map(item => ({ ...item, value: null })) }), candidate("baseline", { isBaseline: true, measurements: three.map(item => ({ ...item, value: null })) }))).toBe(false);
  });

  it("never renders a missing measurement as zero", () => {
    expect(formatMetric(null, "W")).toBe("unavailable");
    expect(formatMetric(undefined, "ns")).toBe("unavailable");
    expect(formatMetric(0, "count")).toBe("0");
    expect(formatMetric(6761.48, "µm²")).toBe("6761.5 µm²");
    expect(metricDelta(null, 1)).toBeNull();
    expect(metricDelta(0.45, null)).toBeNull();
    expect(formatDelta(metricDelta(0.45, 0.3), "ns")).toBe("+0.15");
    expect(formatDelta(metricDelta(0.2, 0.3), "ns")).toBe("−0.1");
    expect(parseCandidateValues("35, 45\n55;x", "number")).toEqual([35, 45, 55, "x"]);
    expect(parseCandidateValues("5m, 10m", "spice")).toEqual(["5m", "10m"]);
  });

  it("asks about a lone pair, which can be one number with a comma or two numbers", () => {
    expect(candidateProblem("35,5")).toBe('"35,5" can be one number or two. Write 35.5, or 35; 5.');
    expect(candidateProblem("10,5u", "spice")).toBe('"10,5u" can be one number or two. Write 10.5u, or 10; 5u.');
    expect(candidateProblem("35,5; 40")).toContain("Write 35.5, or 35; 5.");
    expect(candidateProblem("1,5, 2,5")).toBe('"1,5, 2,5" can be two numbers or four. Write 1.5; 2.5, or 1; 5; 2; 5.');
    expect(candidateProblem("35, 1,8")).toBe('"35, 1,8" can be two numbers or three. Write 35; 1.8, or 35; 1; 8.');
    expect(candidateProblem("10,5u, 12,5u", "spice")).toBe('"10,5u, 12,5u" can be two numbers or four. Write 10.5u; 12.5u, or 10; 5u; 12; 5u.');
    for (const list of ["", "35", "35, 45", "35, 45, 55", "35,45,55", "35,45,55, 65", "35;5", "35.5", "1.5, 2.5"]) expect(candidateProblem(list), list).toBeNull();
  });

  it("shows beside the list of clocks what a frequency was understood as, and sends the periods", async () => {
    const timed = structuredClone(catalogue), like = timed.workflows[0]!.parameters.find((item) => item.id === "asic.tuning.PL_TARGET_DENSITY_PCT")!;
    timed.workflows[0]!.parameters.push({ ...like, id: "asic.clock.periodNs", label: "Clock period", unit: "ns" });
    vi.mocked(api.experimentCatalogue).mockResolvedValue(timed);
    vi.mocked(api.listExperiments).mockResolvedValue([]);
    vi.mocked(api.previewExperiment).mockResolvedValue(plan);
    const { host } = await render();
    await act(async () => { host.querySelector<HTMLInputElement>("[aria-label='Vary Clock period']")!.click(); });
    await act(async () => { input(host.querySelector<HTMLInputElement>("[aria-label='Clock period candidates']")!, "50 MHz, 25 MHz"); });
    expect(host.querySelector(".experiment-parameter .ui-field-said")!.textContent).toBe("50 MHz = 20 ns; 25 MHz = 40 ns");
    await vi.waitFor(() => expect(JSON.stringify(vi.mocked(api.previewExperiment).mock.calls.at(-1))).toContain('{"id":"asic.clock.periodNs","values":[20,40]}'));
  });
  it("reads a list of clocks as every other clock field does, and says what it understood", () => {
    expect(parseCandidateValues("25 MHz; 0.05 GHz, 30ns, 12.5", "clock")).toEqual([40, 20, 30, 12.5]);
    expect(clockSaid("25 MHz; 0.05 GHz, 30ns, 12.5")).toBe("25 MHz = 40 ns; 0.05 GHz = 20 ns");
    expect(clockSaid("40, 20")).toBe("");
    // "25,5 MHz" would be 25 ns and 5 MHz without a word.
    expect(candidateProblem("25,5 MHz", "clock")).toBe('"25,5 MHz" can be one number or two. Write 25.5 MHz, or 25; 5 MHz.');
    expect(candidateProblem("25 MHz, 50 MHz", "clock")).toBeNull();
    expect(candidateProblem("40, 25 q", "clock")).toBe('"25 q" is not a clock. Write a time such as 40 ns, or a frequency such as 25 MHz.');
  });

  it("summarizes outputs and groups per-corner timing reports", () => {
    const base = ".wafersmith/runs/asic-1/design/runs/asic-1";
    const artifacts = [
      { name: "dot2_mac.gds", path: `${base}/final/gds/dot2_mac.gds`, mediaType: "application/octet-stream" },
      { name: "metrics.json", path: `${base}/final/metrics.json`, mediaType: "application/json" },
      { name: "max.rpt", path: `${base}/54-openroad-stapostpnr/nom_tt_025C_1v80/max.rpt`, mediaType: "text/plain" },
      { name: "max.rpt", path: `${base}/54-openroad-stapostpnr/nom_ss_100C_1v60/max.rpt`, mediaType: "text/plain" },
      { name: "min.rpt", path: `${base}/54-openroad-stapostpnr/nom_ss_100C_1v60/min.rpt`, mediaType: "text/plain" },
    ];
    expect(artifactSummary(artifacts)).toBe("GDS · metrics · 3 reports");
    expect(artifactSummary([])).toBe("none");
    const grouped = groupArtifacts(artifacts);
    expect(grouped.primary.map((a) => a.name)).toEqual(["dot2_mac.gds", "metrics.json"]);
    expect(grouped.reports.map((g) => [g.group, g.items.length])).toEqual([
      ["54-openroad-stapostpnr / nom_tt_025C_1v80", 1], ["54-openroad-stapostpnr / nom_ss_100C_1v60", 2],
    ]);
  });
});

describe("Experiments panel setup", () => {
  it("names the value that the project uses now, when it is known", async () => {
    const [asic, ...others] = catalogue.workflows;
    const known = { ...catalogue, workflows: [{ ...asic, parameters: asic.parameters.map((item) => ({ ...item, baseline: null, inUse: item.id.endsWith("DENSITY_PCT") ? 60 : null })) }, ...others] } as ExperimentCatalogue;
    vi.mocked(api.experimentCatalogue).mockResolvedValue(known);
    vi.mocked(api.listExperiments).mockResolvedValue([]);
    const { host } = await render();
    const rows = [...host.querySelectorAll(".experiment-parameter")].map((row) => row.textContent!);
    const density = rows.find((row) => row.startsWith("Placement density"))!;
    expect(density).toContain("Placement density (%) · 60 % is what the project uses now");
    expect(rows.find((row) => row.startsWith("Core utilization"))).toContain("Core utilization (%) · current default");
  });

  it("names the new value when the project changed, with a new plan, and keeps what was typed", async () => {
    const [asic, ...others] = catalogue.workflows;
    const uses = (value: number) => ({ ...catalogue, workflows: [{ ...asic, parameters: asic.parameters.map((item) => ({ ...item, baseline: item.id.endsWith("DENSITY_PCT") ? value : null })) }, ...others] }) as ExperimentCatalogue;
    vi.mocked(api.experimentCatalogue).mockResolvedValue(uses(60));
    vi.mocked(api.listExperiments).mockResolvedValue([]);
    vi.mocked(api.previewExperiment).mockResolvedValue(plan);
    const { host, handlers } = await render();
    expect(api.experimentCatalogue).toHaveBeenCalledTimes(1);
    await act(async () => { host.querySelector<HTMLInputElement>("[aria-label='Vary Placement density']")!.click(); });
    await act(async () => { input(host.querySelector<HTMLInputElement>("[aria-label='Placement density candidates']")!, "40, 50"); });
    await waitForDebounce();
    expect(api.previewExperiment).toHaveBeenCalledTimes(1);
    vi.mocked(api.experimentCatalogue).mockResolvedValue(uses(70));
    await act(async () => { root!.render(<ExperimentsPanel project={{ ...project }} {...handlers} />); });
    expect(host.textContent).toContain("Placement density (%) · 70 % is what the project uses now");
    expect(host.querySelector<HTMLInputElement>("[aria-label='Placement density candidates']")!.value).toBe("40, 50");
    await waitForDebounce();
    expect(api.previewExperiment).toHaveBeenCalledTimes(2);
  });

  it("shows what is missing and the way there in place of a form that cannot start", async () => {
    const none: ExperimentCatalogue = { ...catalogue, workflows: catalogue.workflows.map((item) => ({ ...item, supported: false, parameters: [], reason: item.id === "asic" ? "This project has no digital design with an asic section." : item.reason })) };
    vi.mocked(api.experimentCatalogue).mockResolvedValue(none);
    vi.mocked(api.listExperiments).mockResolvedValue([]);
    const onSettings = vi.fn(), bare = { ...project, descriptor: { ...project.descriptor, asic: undefined } } as ProjectInfo;
    const { host, handlers } = await render({ project: bare, onSettings });
    expect(host.textContent).toContain("Build experiments need a chip build or an analog circuit in this project.");
    expect([...host.querySelectorAll(".experiment-reasons li")].map((item) => item.textContent)).toEqual([
      "Digital ASIC · LibreLane Classic: This project has no digital design with an asic section.",
      "Analog SPICE · ngspice: This project has no analog (ngspice) section.", "Mixed-signal: No general executable mixed-signal workflow exists."]);
    expect(host.querySelector(".experiment-setup, input")).toBeNull();
    expect(button(host, "Start experiment")).toBeUndefined();
    await act(async () => { button(host, "Open Project settings").click(); });
    expect(onSettings).toHaveBeenCalledTimes(1);
    // Back from the settings with a chip build: the window looks again, also when it was only hidden.
    await act(async () => { root!.render(<ExperimentsPanel project={bare} {...handlers} onSettings={onSettings} hidden />); });
    vi.mocked(api.experimentCatalogue).mockResolvedValue(catalogue);
    await act(async () => { root!.render(<ExperimentsPanel project={project} {...handlers} onSettings={onSettings} />); });
    expect(host.querySelector(".experiment-setup")).not.toBeNull();
    expect(host.querySelector(".experiment-reasons")).toBeNull();
  });

  it("sends nobody to the settings for a chip with a pad ring, and shows no button without a way", async () => {
    const none: ExperimentCatalogue = { ...catalogue, workflows: catalogue.workflows.map((item) => ({ ...item, supported: false, parameters: [] })) };
    vi.mocked(api.experimentCatalogue).mockResolvedValue(none);
    vi.mocked(api.listExperiments).mockResolvedValue([]);
    const { host } = await render({ project: { ...project, descriptor: { ...project.descriptor, chip: {} } } as unknown as ProjectInfo, onSettings: vi.fn() });
    expect(host.textContent).toContain("Experiments cannot run on a chip with a pad ring yet. Use a copy of the project without the pad ring.");
    expect(button(host, "Open Project settings")).toBeUndefined();
    await act(async () => root!.unmount()); document.body.innerHTML = "";
    const { host: bare } = await render({ project: { ...project, descriptor: { ...project.descriptor, asic: undefined } } as ProjectInfo });
    expect(bare.textContent).toContain("Build experiments need a chip build");
    expect(button(bare, "Open Project settings")).toBeUndefined();
  });

  it("says for which run a queued experiment waits, and for how long, under its name", async () => {
    const since = new Date(Date.now() - 21 * 60_000 - 5_000).toISOString();
    const waits = experiment({ status: "queued", candidates: [candidate("baseline", { isBaseline: true, status: "pending" })], notes: [{ at: since, message: "Waits for Stopwatch (ASIC build). One run of this tool goes at a time.", waitsFor: "Stopwatch (ASIC build)", since }] });
    vi.mocked(api.experimentCatalogue).mockResolvedValue(catalogue);
    vi.mocked(api.listExperiments).mockResolvedValue([waits]);
    const { host } = await render();
    expect(host.querySelector(".experiment-heading")!.textContent).toContain("Queued: waits for Stopwatch (ASIC build, 21 min so far)");
    vi.mocked(api.listExperiments).mockResolvedValue([{ ...waits, status: "running", candidates: [candidate("baseline", { isBaseline: true, status: "running" })] }]);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 1600)); });
    expect(host.querySelector(".experiment-heading")!.textContent).not.toContain("waits for");
    // The same word as at every other run.
    vi.mocked(api.candidateAction).mockResolvedValue({ ...waits, status: "running" });
    await act(async () => { host.querySelector<HTMLElement>(".candidate-status.running")!.closest("tr")!.click(); });
    await act(async () => { button(host.querySelector<HTMLElement>(".candidate-detail")!, "Stop").click(); });
    expect(vi.mocked(api.candidateAction).mock.calls.map(call => call.slice(1))).toEqual([[waits.id, "baseline", "cancel"]]);
    // The whole experiment has the same word and says what it stops: both buttons can stand there together.
    expect(host.textContent).not.toContain("Cancel");
    vi.mocked(api.experimentAction).mockResolvedValue({ ...waits, status: "cancelled" });
    await act(async () => { button(host.querySelector<HTMLElement>(".experiment-heading")!, "Stop the experiment").click(); });
    expect(vi.mocked(api.experimentAction).mock.calls.map(call => call.slice(1))).toEqual([[waits.id, "cancel"]]);
  });

  it("previews every candidate configuration and the run count before starting", async () => {
    vi.mocked(api.experimentCatalogue).mockResolvedValue(catalogue);
    vi.mocked(api.listExperiments).mockResolvedValue([]);
    vi.mocked(api.previewExperiment).mockResolvedValue(plan);
    const { host } = await render();
    expect(host.textContent).toContain("This project sets a fixed die area.");
    expect(host.querySelector<HTMLInputElement>('[aria-label="Vary Core utilization"]')!.disabled).toBe(true);
    const radios = [...host.querySelectorAll<HTMLInputElement>('input[name="experiment-workflow"]')];
    expect(radios.map((radio) => radio.disabled)).toEqual([false, true, true]);
    expect(host.textContent).toContain("No general executable mixed-signal workflow exists.");
    expect(button(host, "Start experiment").disabled).toBe(true);

    await act(async () => { host.querySelector<HTMLInputElement>('[aria-label="Vary Placement density"]')!.click(); });
    await act(async () => { input(host.querySelector<HTMLInputElement>('[aria-label="Placement density candidates"]')!, "40, 60"); });
    await waitForDebounce();
    expect(api.previewExperiment).toHaveBeenLastCalledWith(expect.objectContaining({
      workflow: "asic", includeBaseline: true, maxRuns: 8,
      parameters: [{ id: "asic.tuning.PL_TARGET_DENSITY_PCT", values: [40, 60] }],
    }), expect.anything());
    expect(host.querySelector(".run-count span")!.textContent).toBe("3");
    expect(host.textContent).toContain("No duration estimate is shown");
    expect(host.textContent).toContain("Placement density: default → 40 %");
    expect(button(host, "Start 3 runs").disabled).toBe(false);
  });

  it("sends nothing while a number can mean two things, and keeps an emptied run limit empty", async () => {
    vi.mocked(api.experimentCatalogue).mockResolvedValue(catalogue);
    vi.mocked(api.listExperiments).mockResolvedValue([]);
    vi.mocked(api.previewExperiment).mockResolvedValue(plan);
    const { host } = await render();
    const values = () => host.querySelector<HTMLInputElement>('[aria-label="Placement density candidates"]')!, limit = host.querySelector<HTMLInputElement>('[aria-label="Run limit"]')!;
    await act(async () => { host.querySelector<HTMLInputElement>('[aria-label="Vary Placement density"]')!.click(); });
    await act(async () => { input(values(), "35,5"); });
    await waitForDebounce();
    expect(api.previewExperiment).not.toHaveBeenCalled();
    expect(host.querySelector(".experiment-preview")!.textContent).toContain('Placement density: "35,5" can be one number or two. Write 35.5, or 35; 5.');
    expect(button(host, "Start experiment").disabled).toBe(true);
    await act(async () => { input(values(), "35.5"); });
    await act(async () => { input(limit, ""); });
    await waitForDebounce();
    expect(limit.value).toBe("");
    expect(host.querySelector(".experiment-preview")!.textContent).toContain("Run limit: Enter a number.");
    expect(api.previewExperiment).not.toHaveBeenCalled();
    await act(async () => { input(limit, "100"); });
    expect(limit.value).toBe("100");
    expect(host.querySelector(".experiment-preview")!.textContent).toContain("Run limit: Between 1 and 64.");
    await act(async () => { input(limit, "12"); });
    await waitForDebounce();
    expect(api.previewExperiment).toHaveBeenLastCalledWith(expect.objectContaining({ maxRuns: 12, parameters: [{ id: "asic.tuning.PL_TARGET_DENSITY_PCT", values: [35.5] }] }), expect.anything());
    expect(button(host, "Start 3 runs").disabled).toBe(false);
  });

  it("blocks invalid previews and reports a failed start", async () => {
    vi.mocked(api.experimentCatalogue).mockResolvedValue(catalogue);
    vi.mocked(api.listExperiments).mockResolvedValue([]);
    vi.mocked(api.previewExperiment).mockResolvedValueOnce({ ...plan, errors: ["3 runs exceed the run limit of 2."] });
    const { host, handlers } = await render();
    await act(async () => { host.querySelector<HTMLInputElement>('[aria-label="Vary Placement density"]')!.click(); });
    await act(async () => { input(host.querySelector<HTMLInputElement>('[aria-label="Placement density candidates"]')!, "40, 60"); });
    await waitForDebounce();
    expect(host.querySelector('[role="alert"]')!.textContent).toContain("exceed the run limit");
    expect(button(host, "Start 3 runs").disabled).toBe(true);

    vi.mocked(api.previewExperiment).mockResolvedValue(plan);
    vi.mocked(api.createExperiment).mockRejectedValue(new Error("LibreLane is not available in the daemon runtime."));
    await act(async () => { input(host.querySelector<HTMLInputElement>('[aria-label="Run limit"]')!, "9"); });
    await waitForDebounce();
    await act(async () => { button(host, "Start 3 runs").click(); });
    expect(handlers.beforeRun).toHaveBeenCalledOnce();
    expect([...host.querySelectorAll('[role="alert"]')].map((item) => item.textContent).join(" ")).toContain("LibreLane is not available");
  });

  /** A plan of three runs is on the screen. */
  const planned = async () => {
    vi.mocked(api.experimentCatalogue).mockResolvedValue(catalogue);
    vi.mocked(api.listExperiments).mockResolvedValue([]);
    vi.mocked(api.previewExperiment).mockResolvedValue(plan);
    vi.mocked(api.createExperiment).mockResolvedValue(experiment());
    const { host, handlers } = await render();
    await act(async () => { host.querySelector<HTMLInputElement>('[aria-label="Vary Placement density"]')!.click(); });
    await act(async () => { input(host.querySelector<HTMLInputElement>('[aria-label="Placement density candidates"]')!, "40, 60"); });
    await waitForDebounce();
    return { host, handlers, alerts: () => [...host.querySelectorAll('[role="alert"]')].map((item) => item.textContent).join(" "), start: () => act(async () => { button(host, "Start 3 runs").click(); }) };
  };

  it("says nothing when the person does not start the runs after all, and tells the window which runs they are", async () => {
    const { host, handlers, alerts, start } = await planned();
    handlers.beforeRun.mockImplementationOnce(async () => { (document.activeElement as HTMLElement | null)?.blur(); throw new NotStarted(); });
    await start();
    expect(document.activeElement).toBe(button(host, "Start 3 runs")); // the keyboard goes on where it was
    expect([alerts(), vi.mocked(api.createExperiment).mock.calls.length]).toEqual(["", 0]);
    expect(handlers.beforeRun).toHaveBeenLastCalledWith("asic");
  });

  it("starts only the plan that is on the screen: it is made again after the window has saved, and another one is shown first", async () => {
    const { host, alerts, start } = await planned();
    vi.mocked(api.previewExperiment).mockResolvedValue({ ...plan, warnings: ["The density of c01 is lower than the utilization."] });
    await start();
    expect(api.createExperiment).not.toHaveBeenCalled();
    expect(alerts()).toContain("The project has changed, and the plan of the runs with it. Nothing was started.");
    expect(host.textContent).toContain("The density of c01 is lower than the utilization.");

    const baseline = { ...plan.candidates[0]!, label: "Baseline · Placement density 55 %", settings: { "asic.tuning.PL_TARGET_DENSITY_PCT": 55 } }; // the runs are compared with another value now
    vi.mocked(api.previewExperiment).mockResolvedValue({ ...plan, candidates: [baseline, ...plan.candidates.slice(1)] });
    await start();
    expect(api.createExperiment).not.toHaveBeenCalled();
    expect(host.querySelector(".experiment-preview")!.textContent).toContain("Baseline · Placement density 55 %");

    vi.mocked(api.previewExperiment).mockResolvedValue({ ...plan, errors: ["The project has a fixed die area."] });
    await start();
    expect(api.createExperiment).not.toHaveBeenCalled();
    expect(alerts()).toContain("The project has a fixed die area.");
    expect(button(host, "Start 3 runs").disabled).toBe(true);

    vi.mocked(api.previewExperiment).mockResolvedValue(plan);
    await act(async () => { input(host.querySelector<HTMLInputElement>('[aria-label="Run limit"]')!, "9"); });
    await waitForDebounce();
    vi.mocked(api.previewExperiment).mockResolvedValue({ ...plan, candidates: plan.candidates.map((item) => ({ ...item, descriptorSha256: "9".repeat(64) })) }); // the same runs with a setting that was applied
    await start();
    expect(api.createExperiment).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ maxRuns: 9 }));
  });
});

describe("Experiments panel comparison", () => {
  it("shows deltas, unavailable metrics, failures and separate evidence columns", async () => {
    vi.mocked(api.experimentCatalogue).mockResolvedValue(catalogue);
    vi.mocked(api.listExperiments).mockResolvedValue([experiment()]);
    const { host } = await render();
    const table = host.querySelector('[aria-label="Comparison"]')!;
    const headers = [...table.querySelectorAll("th")].map((th) => th.textContent);
    expect(headers.slice(0, 3)).toEqual(["Run", "Status", "Setup worst slackns"]); // the numbers first
    expect(headers.slice(-4)).toEqual(["Timing", "Verification evidence", "Process", "Artifacts"]);
    expect(table.querySelector("th[title*='timing__setup__ws']")).not.toBeNull();
    const rows = [...table.querySelectorAll("tbody tr")];
    expect(rows).toHaveLength(3);
    expect(rows[1].textContent).toContain("0.45 ns+0.15");
    expect(rows[1].querySelectorAll("td.unavailable")).toHaveLength(1);
    expect(rows[1].textContent).not.toContain("0 W");
    expect(rows[2].textContent).toContain("Failed");
    expect(rows[2].textContent).toContain("LibreLane exited with code 1");
    expect(rows[2].textContent).toContain("Did not complete");
    expect(rows[2].querySelectorAll("td.metric.unavailable")).toHaveLength(2);
    expect(host.textContent).toContain("No winner is inferred");
  });

  it("shows the numbers that differ, and those that are equal in all runs on request", async () => {
    vi.mocked(api.experimentCatalogue).mockResolvedValue(catalogue);
    const whole = experiment(), equal = (value: number | null) => [metric("drc", value, ""), metric("lvs", 0, "")].map(item => ({ ...item, label: item.id }));
    whole.candidates = whole.candidates.map((item, index) => ({ ...item, measurements: [...item.measurements, ...(index < 2 ? equal(7) : equal(null))] }));
    vi.mocked(api.listExperiments).mockResolvedValue([whole]);
    const { host } = await render();
    const headers = () => [...host.querySelectorAll('[aria-label="Comparison"] th')].map(th => th.textContent).join("|");
    const box = [...host.querySelectorAll("label")].find(label => label.textContent === "Also the 2 values that are equal in all runs")!.querySelector("input")!;
    expect(headers()).not.toContain("drc"); // the third run failed and has no number: it says so itself
    await act(async () => box.click());
    expect(headers()).toContain("drc");
    expect(headers().indexOf("Setup worst slack")).toBeLessThan(headers().indexOf("drc"));
  });

  it("keeps a number in sight that a finished run does not have, that differs in a failed run, or that has nothing to be compared with", () => {
    const [first, second, failed] = experiment().candidates, ids = (...values: [typeof first, number | null][]) => splitColumns(experiment({ candidates: values.map(([item, value]) => ({ ...item, measurements: [metric("drc", value, "")] })) })).same.map(column => column.id);
    expect(ids([first, 0], [second, 0], [failed, null])).toEqual(["drc"]);
    expect(ids([first, 0], [second, null])).toEqual([]);
    expect(ids([first, 0], [second, 0], [failed, 12])).toEqual([]);
    expect(ids([first, 0])).toEqual([]);
  });

  it.each([[1, "1 run"], [3, "3 runs"]])("counts the runs of an experiment in the list: %i", async (count, words) => {
    vi.mocked(api.experimentCatalogue).mockResolvedValue(catalogue);
    const whole = experiment();
    vi.mocked(api.listExperiments).mockResolvedValue([experiment({ candidates: whole.candidates.slice(0, count) })]);
    const { host } = await render();
    expect(host.querySelector('[aria-label="Experiments"] small')!.textContent).toContain(` · ${words} · `);
  });

  it("explains interrupted runs and offers explicit resume", async () => {
    vi.mocked(api.experimentCatalogue).mockResolvedValue(catalogue);
    const interrupted = experiment({ status: "interrupted" });
    interrupted.candidates[2] = { ...interrupted.candidates[2], status: "pending", error: null };
    vi.mocked(api.listExperiments).mockResolvedValue([interrupted]);
    vi.mocked(api.experimentAction).mockResolvedValue({ ...interrupted, status: "queued" });
    const { host } = await render();
    expect(host.textContent).toContain("never successful");
    await act(async () => { button(host, "Resume 1 pending").click(); });
    expect(api.experimentAction).toHaveBeenCalledWith("demo/counter.sbproj", "exp-0123456789", "resume");
  });

  it("requires review and confirmation before promoting a candidate", async () => {
    vi.mocked(api.experimentCatalogue).mockResolvedValue(catalogue);
    vi.mocked(api.listExperiments).mockResolvedValue([experiment()]);
    vi.mocked(api.promotionPreview).mockResolvedValue({
      experimentId: "exp-0123456789", candidateId: "c01", candidateLabel: "c01", currentDescriptor: project.descriptor, proposedDescriptor: project.descriptor,
      changes: [{ parameter: "asic.tuning.PL_TARGET_DENSITY_PCT", label: "Placement density", unit: "%", current: null, proposed: 40 }],
      baselineDrift: [], changedSections: [], inputDrift: ["src/counter.sv"], blockers: [],
      warnings: ["Design inputs changed since the experiment snapshot (src/counter.sv)."],
    });
    const promoted = { ...project, descriptor: { ...project.descriptor, asic: { ...project.descriptor.asic!, tuning: { PL_TARGET_DENSITY_PCT: 40 } } } };
    vi.mocked(api.promoteCandidate).mockResolvedValue({ project: promoted, changes: [] });
    const { host, handlers } = await render();
    await act(async () => { button(host, "c01").click(); });
    expect(host.textContent).toContain("Evidence (kept separate on purpose)");
    await act(async () => { button(host, "Use in project").click(); });
    const review = host.querySelector('[aria-label="Promotion review"]')!;
    expect(review.textContent).toContain("default");
    expect(review.textContent).toContain("40 %");
    expect(review.textContent).toContain("Design inputs changed");
    const apply = button(host, "Apply to working project");
    expect(apply.disabled).toBe(true);
    await act(async () => { host.querySelector<HTMLInputElement>('[aria-label="Confirm promotion"]')!.click(); });
    expect(apply.disabled).toBe(false);
    await act(async () => { apply.click(); });
    expect(handlers.beforePromote).toHaveBeenCalledOnce();
    expect(api.promoteCandidate).toHaveBeenCalledWith("demo/counter.sbproj", "exp-0123456789", "c01", project.descriptor);
    expect(handlers.onPromoted).toHaveBeenCalledWith(promoted);
  });

  it("disables promotion when the daemon reports a blocker", async () => {
    vi.mocked(api.experimentCatalogue).mockResolvedValue(catalogue);
    vi.mocked(api.listExperiments).mockResolvedValue([experiment()]);
    vi.mocked(api.promotionPreview).mockResolvedValue({
      experimentId: "exp-0123456789", candidateId: "c01", candidateLabel: "c01", currentDescriptor: project.descriptor, proposedDescriptor: project.descriptor,
      changes: [], baselineDrift: [], changedSections: [], inputDrift: [], warnings: [],
      blockers: ["Wait for this project's active runs before changing settings."],
    });
    const { host } = await render();
    await act(async () => { button(host, "c01").click(); });
    await act(async () => { button(host, "Use in project").click(); });
    expect(host.querySelector<HTMLInputElement>('[aria-label="Confirm promotion"]')!.disabled).toBe(true);
    expect(button(host, "Apply to working project").disabled).toBe(true);
    expect(host.textContent).toContain("active runs");
  });
});
