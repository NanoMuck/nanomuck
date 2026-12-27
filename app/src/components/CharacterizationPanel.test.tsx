// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { checkCardShown, showCheckCard } from "../ide/checkWish";
import type { Job, ProjectInfo, ProjectResult, ProjectRun } from "../types";
import { CharacterizationPanel, runOf, sampledCircuit } from "./CharacterizationPanel";

import { NotStarted } from "../ide/startQuestion";
vi.mock("../api/client", () => ({ api: { listJobs: vi.fn(), getJob: vi.fn(), startRtlLint: vi.fn(), startDigitalCheck: vi.fn(),
  startCace: vi.fn(), startMonteCarlo: vi.fn(), startSignoff: vi.fn(), signoff: vi.fn(), timingPaths: vi.fn(), cancelJob: vi.fn(), prepareSubmission: vi.fn(), artifactUrl: (id: string, path: string) => `/${id}/${path}`,
  verilatorStatus: vi.fn(), yosysStatus: vi.fn(), ngspiceStatus: vi.fn(), caceStatus: vi.fn(), health: vi.fn() } }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const digital = { root: "/p", descriptorPath: "/p/p.sbproj",
  descriptor: { name: "P", design: { top: "counter", sources: ["src/counter.sv"] } } } as unknown as ProjectInfo;
const job = (id: string, kind: Job["kind"], status: Job["status"], createdAt = "2026-10-12T00:00:00Z") =>
  ({ id, kind, status, stage: "done", projectRoot: "/p", createdAt, artifacts: [], logs: [] }) as unknown as Job;

let root: Root | null = null;
const host = () => document.body; // the dialog form renders in a portal on the body, the tile form in the mount node
async function render(element: React.ReactElement) {
  const node = document.createElement("div"); document.body.append(node); root = createRoot(node);
  await act(async () => { root!.render(element); });
  await act(async () => { await Promise.resolve(); });
}
/** The tools answer as the daemon does when the runtime is installed, or (false) when it needs setup. */
function tools(available: boolean) {
  const status = { name: "tool", available, version: null, detail: "" };
  for (const probe of [api.verilatorStatus, api.yosysStatus, api.ngspiceStatus, api.caceStatus]) vi.mocked(probe).mockResolvedValue(status);
  vi.mocked(api.health).mockResolvedValue({ runtime: { type: "wsl", status: available ? "available" : "not_configured", detail: "" } } as unknown as Awaited<ReturnType<typeof api.health>>);
}
beforeEach(() => tools(true));
afterEach(async () => { checkCardShown(); if (root) await act(async () => root!.unmount()); root = null; vi.clearAllMocks(); vi.useRealTimers(); document.body.innerHTML = ""; });
const card = (title: string) => host().querySelector(`article[aria-label="${title}"]`) as HTMLElement;
const button = (scope: Element, text: string) => [...scope.querySelectorAll("button")].find(item => item.textContent === text)!;
const base = { beforeRun: vi.fn().mockResolvedValue(undefined), onOutput: vi.fn(), onSource: vi.fn(), onNative: vi.fn(), onTimingNative: vi.fn() };

describe("characterization workbench", () => {
  it("says which checks need setup, why a run is unavailable, and links to the settings", async () => {
    vi.mocked(api.listJobs).mockResolvedValue([]);
    const onSettings = vi.fn();
    await render(<CharacterizationPanel {...base} project={digital} onClose={vi.fn()} onSettings={onSettings} />);
    expect(host().querySelector('[role="tab"][aria-selected="true"]')!.textContent).toContain("Digital checks");
    expect(card("RTL lint").textContent).toContain("Ready");
    const formal = card("Formal checks");
    expect(formal.textContent).toContain("Needs setup");
    expect(button(formal, "Run formal checks").disabled).toBe(true);
    expect(formal.textContent).toContain("Needs rules to prove.");
    await act(async () => { button(formal, "Set up in Project settings").click(); });
    expect(onSettings).toHaveBeenCalledWith("digitalVerification");
    expect(host().querySelector('#eng-tab-digital .ui-chip')!.textContent).toBe("2");   // formal and equivalence
  });

  it("says what is missing without the names of the project file", async () => {
    vi.mocked(api.listJobs).mockResolvedValue([]);
    await render(<CharacterizationPanel {...base} embedded project={{ ...digital, descriptor: { ...digital.descriptor, design: undefined } } as unknown as ProjectInfo} />);
    const needs: string[] = [];
    for (const tab of ["digital", "analog", "signoff"]) {
      await act(async () => { host().querySelector<HTMLButtonElement>(`#eng-tab-${tab}`)!.click(); });
      needs.push(...[...host().querySelectorAll(".eng-card .eng-needs")].map(item => item.textContent!));
    }
    expect([...new Set(needs)]).toEqual(["Needs a design in Verilog.", "Needs rules to prove.", "Needs a reference design to compare with.", "Needs a CACE datasheet.",
      "Needs the number of samples, what varies and what is measured.", "Needs a limit on a curve of this analysis.", "Needs a signoff target."]);
  });

  it("goes to the card it is sent to: its tab, then its button, and starts nothing", async () => {
    vi.mocked(api.listJobs).mockResolvedValue([]);
    const chosen = () => host().querySelector('[role="tab"][aria-selected="true"]')!.id;
    const later = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 90)); });
    await render(<CharacterizationPanel {...base} embedded project={digital} initialTab="runs" />);
    expect(chosen()).toBe("eng-tab-runs");
    await act(async () => { showCheckCard("cdc"); });
    await later();
    expect(chosen()).toBe("eng-tab-digital");
    expect(document.activeElement).toBe(button(card("Clock / reset review"), "Run review"));
    // Asked again after a run took the panel to its tab.
    await act(async () => { host().querySelector<HTMLButtonElement>("#eng-tab-runs")!.click(); });
    expect(chosen()).toBe("eng-tab-runs");
    // A button that is off takes no focus: the card does, and it says why.
    await act(async () => { showCheckCard("formal"); });
    await later();
    expect(chosen()).toBe("eng-tab-digital");
    expect(document.activeElement).toBe(card("Formal checks"));
    expect(api.startDigitalCheck).not.toHaveBeenCalled();
  });

  it("starts the check of the code when it is sent there to start it, and says at the card why it cannot", async () => {
    vi.mocked(api.listJobs).mockResolvedValue([]); vi.mocked(api.startRtlLint).mockResolvedValue(job("lint-1", "rtl_lint" as Job["kind"], "succeeded"));
    const later = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 90)); });
    showCheckCard("lint", true); // the wish of a panel that is not open yet
    await render(<CharacterizationPanel {...base} embedded project={digital} initialTab="runs" />);
    await later();
    expect(api.startRtlLint).toHaveBeenCalledTimes(1);
    expect(host().querySelector('[role="tab"][aria-selected="true"]')!.id).toBe("eng-tab-runs"); // the run
    await act(async () => { showCheckCard("lint"); }); await later(); // "Show me" of a lesson
    expect(document.activeElement).toBe(button(card("RTL lint"), "Run lint"));
    // Only the check of the code starts by itself.
    await act(async () => { showCheckCard("cdc", true); }); await later();
    expect(api.startDigitalCheck).not.toHaveBeenCalled();
    await act(async () => root!.unmount()); root = null; document.body.innerHTML = "";
    tools(false);
    await render(<CharacterizationPanel {...base} embedded project={digital} />); await later();
    await act(async () => { showCheckCard("lint", true); }); await later();
    expect(api.startRtlLint).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(card("RTL lint"));
  });

  it("moves between sections with the arrow keys", async () => {
    vi.mocked(api.listJobs).mockResolvedValue([]);
    await render(<CharacterizationPanel {...base} project={digital} onClose={vi.fn()} />);
    const first = host().querySelector<HTMLButtonElement>("#eng-tab-digital")!;
    await act(async () => { first.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })); });
    expect(host().querySelector('[role="tab"][aria-selected="true"]')!.id).toBe("eng-tab-analog");
    expect(document.activeElement?.id).toBe("eng-tab-analog");
    expect(card("CACE characterization").textContent).toContain("Needs a CACE datasheet");
    await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true })); });
    expect(host().querySelector('[role="tab"][aria-selected="true"]')!.id).toBe("eng-tab-runs");
  });

  it("links each check to its last saved run and its results", async () => {
    vi.mocked(api.listJobs).mockResolvedValue([job("cdc-1", "digital_verification", "succeeded", "2026-10-11T00:00:00Z"),
      job("cdc-2", "digital_verification", "failed", "2026-10-12T00:00:00Z"), job("formal-1", "digital_verification", "succeeded")]);
    const onResults = vi.fn();
    await render(<CharacterizationPanel {...base} project={digital} onClose={vi.fn()} onResults={onResults} />);
    const review = card("Clock / reset review");
    expect(review.querySelector(".eng-last")!.textContent).toMatch(/^Last run: Failed/);          // the newest cdc run
    expect(card("RTL lint").querySelector(".eng-last")).toBeNull();
    await act(async () => { button(review, "Show in Results").click(); });
    expect(onResults).toHaveBeenCalledWith("cdc-2");
    await act(async () => { button(review, "Open run").click(); });
    expect(host().querySelector('[role="tab"][aria-selected="true"]')!.id).toBe("eng-tab-runs");
    expect(host().querySelector('[aria-label="Selected run"] .ui-chip')!.textContent).toBe("Failed");
    expect(runOf("formal", job("formal-9", "digital_verification", "queued"))).toBe(true);
    expect(runOf("cdc", job("formal-9", "digital_verification", "queued"))).toBe(false);
  });

  it("the failed formal card stays failed after a good clock review, with the sentence of the overview", async () => {
    vi.mocked(api.listJobs).mockResolvedValue([job("formal-2", "digital_verification", "cancelled", "2026-10-13T00:00:00Z"), job("cdc-1", "digital_verification", "succeeded", "2026-10-12T00:00:00Z"), job("formal-1", "digital_verification", "failed", "2026-10-11T00:00:00Z")]);
    const parts = [{ mode: "formal", label: "Formal", state: "failed", checked: true, detail: "The rule full_empty is broken.", job: "formal-1" }, { mode: "cdc", label: "Clock review", state: "review", checked: true, detail: "2 crossings to review.", job: "cdc-1" }];
    const results = [{ kind: "digital_verification", label: "Digital checks", state: "failed", detail: "", job: "formal-1", parts }] as unknown as ProjectResult[];
    await render(<CharacterizationPanel {...base} project={digital} onClose={vi.fn()} results={results} />);
    const formal = [...host().querySelectorAll<HTMLElement>(".eng-last")].find(line => line.textContent!.includes("full_empty"))!;
    expect(formal.textContent).toMatch(/^Last run: Failed The rule full_empty is broken\./);
    expect(card("Clock / reset review").querySelector(".eng-last")!.textContent).toMatch(/^Last run: Needs review 2 crossings to review\./);
  });
  it("begins a chosen run with what its report says, and explains a finished run only without that", async () => {
    vi.mocked(api.listJobs).mockResolvedValue([job("lint-2", "rtl_lint", "succeeded", "2026-10-13T00:00:00Z"), job("lint-1", "rtl_lint", "succeeded", "2026-10-12T00:00:00Z")]);
    const results = [{ kind: "rtl_lint", label: "RTL lint", state: "passed", checked: true, detail: "RTL lint passed: no warnings.", job: "lint-2" }] as unknown as ProjectResult[];
    await render(<CharacterizationPanel {...base} project={digital} onClose={vi.fn()} results={results} />);
    await act(async () => { button(card("RTL lint"), "Open run").click(); });
    const first = () => host().querySelector('[aria-label="Selected run"] p')!.textContent;
    expect(first()).toBe("RTL lint passed: no warnings.");
    expect(host().querySelector('[aria-label="Selected run"]')!.textContent).not.toContain("A finished run means");
    const select = host().querySelector<HTMLSelectElement>('select[aria-label="Saved runs"]')!;
    await act(async () => { select.value = "lint-1"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(first()).toMatch(/^A finished run means/);   // nobody has read the report of an older run
  });

  const chooseRun = async (id: string) => {
    const select = host().querySelector<HTMLSelectElement>('select[aria-label="Saved runs"]')!;
    await act(async () => { select.value = id; select.dispatchEvent(new Event("change", { bubbles: true })); });
    return host().querySelector<HTMLElement>('[aria-label="Selected run"]')!;
  };
  it("an earlier run in the list has its result, not only Finished", async () => {
    vi.mocked(api.listJobs).mockResolvedValue([job("formal-4", "digital_verification", "succeeded", "2026-10-14T00:00:00Z"), job("formal-3", "digital_verification", "succeeded", "2026-10-13T00:00:00Z"),
      { ...job("formal-2", "digital_verification", "failed", "2026-10-12T00:00:00Z"), errorDetails: { category: "not_decided" } } as Job, job("lint-1", "rtl_lint", "succeeded", "2026-10-11T00:00:00Z"), job("lint-0", "rtl_lint", "succeeded", "2026-10-10T00:00:00Z")]);
    const said = (id: string, more: object) => ({ id, kind: "digital_verification", label: "", status: "succeeded", ...more }) as ProjectRun;
    await render(<CharacterizationPanel {...base} embedded project={digital} initialTab="runs" runs={[said("formal-4", { state: "passed", checked: true, short: "Proven for 20 steps" }),
      said("formal-3", { state: "passed", checked: true, short: "Proven for 12 steps" }), said("formal-2", { status: "failed", ending: "not_decided" }), said("lint-1", { kind: "rtl_lint", state: "review", checked: true, short: "3 warnings" })]} />);
    const words = [...host().querySelectorAll<HTMLOptionElement>('select[aria-label="Saved runs"] option')].slice(1).map(item => item.textContent!.split(" · ").at(-1));
    expect(words).toEqual(["Passed", "Passed", "Not decided", "Warnings", "Finished"]); // of the last one the service says nothing
    const run = await chooseRun("formal-3");
    expect(run.querySelector(".ui-chip")!.textContent).toBe("Passed");
    expect(run.querySelector("p")!.textContent).toBe("Proven for 12 steps.");
  });

  const undecided = "Not decided for 22 steps: the time was over. No mistake found in the first 17 steps. Not proven for more.", advice = "With 17 as the number of clock steps the proof comes to its end.";
  const open17 = { ...job("formal-1", "digital_verification", "failed"), error: undecided, errorDetails: { category: "not_decided", hint: advice, action: "settings.digitalVerification" }, logs: ["one"] } as unknown as Job;
  const proofRow = (state: string, detail = undecided) => [{ kind: "digital_verification", label: "", state, status: "failed", ending: "not_decided", detail, job: "formal-1",
    parts: [{ mode: "formal", label: "Formal check", state, ending: "not_decided", status: "failed", detail, job: "formal-1" }] }] as unknown as ProjectResult[];
  it("a proof without an answer is no failure: it says how far it came and what to try next", async () => {
    vi.mocked(api.listJobs).mockResolvedValue([open17]);
    const onSettings = vi.fn();
    await render(<CharacterizationPanel {...base} embedded project={digital} onSettings={onSettings} results={proofRow("review")} />);
    const last = card("Formal checks");
    expect(last.querySelector(".eng-last")!.textContent).toMatch(/^Last run: Not decided Not decided for 22 steps: .* No mistake found in the first 17 steps\. Not proven for more\./);
    expect(last.textContent).toContain(advice);
    await act(async () => { button(last, "Open the number of clock steps").click(); });
    expect(onSettings).toHaveBeenLastCalledWith("digitalVerification", "digitalVerification.formal.depth");
    await act(async () => { button(last, "Open run").click(); });
    const run = host().querySelector<HTMLElement>('[aria-label="Selected run"]')!;
    expect(run.querySelector(".ui-chip")!.textContent).toBe("Not decided");
    expect([run.querySelector('[role="alert"], .eng-alert'), run.querySelector("details")!.open]).toEqual([null, false]);
    expect(run.textContent).toContain(undecided);
    expect(run.textContent!.split(advice)).toHaveLength(2);
  });
  it("a proof that misses a file leads to the list of its files, and a repaired project is not told again", async () => {
    const said = "Not checked, because the module counter is in src/counter.sv, which is not on the list of the proof.", hint = "Add it to the files of the proof and run again.";
    const failed = { ...open17, error: said, errorDetails: { category: "not_checked", hint, action: "settings.digitalVerification" } } as unknown as Job;
    vi.mocked(api.listJobs).mockResolvedValue([failed]);
    const onSettings = vi.fn(), row = proofRow("failed", said).map(item => ({ ...item, ending: "not_checked", parts: item.parts!.map(part => ({ ...part, ending: "not_checked" })) })) as ProjectResult[];
    await render(<CharacterizationPanel {...base} embedded project={digital} onSettings={onSettings} results={row} />);
    expect(card("Formal checks").textContent).toContain(hint);
    await act(async () => { button(card("Formal checks"), "Open the files of the proof").click(); });
    expect(onSettings).toHaveBeenLastCalledWith("digitalVerification", "digitalVerification.formal.sources");
    await act(async () => { button(card("Formal checks"), "Open run").click(); });
    expect(host().querySelector('[aria-label="Selected run"] [role="alert"]')!.textContent).toBe(said);
    await act(async () => root!.unmount());
    document.body.innerHTML = "";
    const stale = row.map(item => ({ ...item, state: "stale", underlying: "failed", parts: item.parts!.map(part => ({ ...part, state: "stale", underlying: "failed" })) })) as ProjectResult[];
    await render(<CharacterizationPanel {...base} embedded project={digital} onSettings={onSettings} results={stale} />);
    expect(card("Formal checks").textContent).not.toContain(hint);
  });

  it("a running proof shows its time and its step, and its log opens at the end", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-10-12T00:01:20Z") });
    const height = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(900);
    const at = (...logs: string[]) => ({ ...job("formal-1", "digital_verification", "running"), startedAt: "2026-10-12T00:00:00Z", logs: ["$ yosys", ...logs] }) as unknown as Job;
    vi.mocked(api.listJobs).mockResolvedValue([]);
    vi.mocked(api.startDigitalCheck).mockResolvedValue(at("[nanomuck] Now: reading the design"));
    vi.mocked(api.getJob).mockResolvedValue(at("[nanomuck] Now: checking steps 1 to 4 of 22", "[nanomuck] The rules hold for 4 steps.", "[nanomuck] Now: checking steps 1 to 8 of 22", "$ yosys steps-9.ys"));
    await render(<CharacterizationPanel {...base} embedded project={{ ...digital, descriptor: { ...digital.descriptor, digitalVerification: { formal: { sources: ["a.sv"], top: "a", depth: 22 } } } } as unknown as ProjectInfo} />);
    await act(async () => { button(card("Formal checks"), "Run formal checks").click(); await Promise.resolve(); await Promise.resolve(); });
    const run = () => host().querySelector<HTMLElement>('[aria-label="Selected run"]')!, log = () => run().querySelector<HTMLElement>("pre")!;
    expect(run().querySelector("p")!.textContent).toBe("Running for 1 min 20 s. Reading the design.");
    const details = run().querySelector("details")!;
    await act(async () => { details.open = true; details.dispatchEvent(new Event("toggle")); });
    expect(log().scrollTop).toBe(900);
    height.mockReturnValue(1500);
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(run().querySelector("p")!.textContent).toBe("Running for 1 min 25 s. Checking steps 1 to 8 of 22.");
    expect(log().scrollTop).toBe(1500);
    // Somebody reads further up: new lines do not take the place away.
    await act(async () => { log().scrollTop = 200; log().dispatchEvent(new Event("scroll")); });
    vi.mocked(api.getJob).mockResolvedValue(at("[nanomuck] Now: checking steps 1 to 16 of 22"));
    await act(async () => { await vi.advanceTimersByTimeAsync(1300); });
    expect([run().textContent!.includes("Checking steps 1 to 16 of 22."), log().scrollTop]).toEqual([true, 200]);
    height.mockRestore();
  });

  it("says nothing when the person did not start the run after all", async () => {
    vi.mocked(api.listJobs).mockResolvedValue([]);
    vi.mocked(api.startRtlLint).mockRejectedValue(new NotStarted());
    await render(<CharacterizationPanel {...base} project={digital} onClose={vi.fn()} />);
    await act(async () => { button(card("RTL lint"), "Run lint").click(); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(api.startRtlLint).toHaveBeenCalled();
    expect(host().querySelector('[role="alert"]')).toBeNull();
    expect(host().textContent).not.toContain("Nothing was started");
  });

  it("drops a polling answer for a run that is no longer selected", async () => {
    vi.useFakeTimers();
    const saved = job("lint-old", "rtl_lint", "succeeded");
    vi.mocked(api.listJobs).mockResolvedValue([saved]);
    vi.mocked(api.startRtlLint).mockResolvedValue(job("lint-new", "rtl_lint", "running"));
    let answer!: (value: Job) => void;
    vi.mocked(api.getJob).mockReturnValue(new Promise(resolve => { answer = resolve; }));
    await render(<CharacterizationPanel {...base} project={digital} onClose={vi.fn()} />);
    await act(async () => { button(card("RTL lint"), "Run lint").click(); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(host().querySelector('[aria-label="Selected run"]')!.textContent).toContain("Running");
    await act(async () => { vi.advanceTimersByTime(1300); });                 // a poll for lint-new is in flight
    expect(api.getJob).toHaveBeenCalledWith("lint-new");
    // The learner switches to the saved run; the late poll answer must not replace it.
    vi.mocked(api.cancelJob).mockResolvedValue(job("lint-new", "rtl_lint", "cancelled"));
    await act(async () => { button(host(), "Stop").click(); await Promise.resolve(); });
    const select = host().querySelector<HTMLSelectElement>('select[aria-label="Saved runs"]')!;
    await act(async () => { select.value = "lint-old"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    await act(async () => { answer(job("lint-new", "rtl_lint", "failed")); await Promise.resolve(); });
    expect(select.value).toBe("lint-old");
    // a run is called like the card that starts it, never by the service's own word for its kind
    expect(select.selectedOptions[0]!.textContent).toMatch(/^RTL lint · 12 Oct \d\d:\d\d · Finished$/);
    expect(host().querySelector('[aria-label="Selected run"] .ui-chip')!.textContent).toBe("Finished");   // still the saved run
  });

  it("ignores a polling error that arrives after the selected run changed or the panel closed", async () => {
    vi.useFakeTimers();
    vi.mocked(api.listJobs).mockResolvedValue([job("lint-old", "rtl_lint", "succeeded")]);
    vi.mocked(api.startRtlLint).mockResolvedValue(job("lint-new", "rtl_lint", "running"));
    let fail!: (reason: unknown) => void;
    vi.mocked(api.getJob).mockImplementation(() => new Promise((_, reject) => { fail = reject; }));
    await render(<CharacterizationPanel {...base} project={digital} onClose={vi.fn()} />);
    await act(async () => { button(card("RTL lint"), "Run lint").click(); await Promise.resolve(); await Promise.resolve(); });
    await act(async () => { vi.advanceTimersByTime(1300); });                 // a poll for lint-new is in flight
    expect(api.getJob).toHaveBeenCalledWith("lint-new");
    // Switch to the saved run while the active one is still polling ("Open run" on the card).
    await act(async () => { host().querySelector<HTMLButtonElement>("#eng-tab-digital")!.click(); });
    await act(async () => { button(card("RTL lint"), "Open run").click(); });
    await act(async () => { fail(new Error("late polling failure")); await Promise.resolve(); });
    expect(host().textContent).not.toContain("late polling failure");
    expect(host().querySelector('[aria-label="Selected run"] .ui-chip')!.textContent).toBe("Finished");
    // After closing, a late error must not update the unmounted panel.
    vi.mocked(api.listJobs).mockResolvedValue([]);
    await act(async () => { root!.unmount(); }); root = null;
    expect(() => fail(new Error("after close"))).not.toThrow();
  });

  it("offers the timing check on the card of the paths, and shows the times when it is sent there", async () => {
    vi.mocked(api.listJobs).mockResolvedValue([]);
    vi.mocked(api.timingPaths).mockResolvedValue({ reports: [], truncated: false } as unknown as Awaited<ReturnType<typeof api.timingPaths>>);
    const onCheckTiming = vi.fn(), timingCheck: ProjectResult = { kind: "timing_check", label: "Timing before layout", state: "not_run", detail: "Not run yet." };
    await render(<CharacterizationPanel {...base} project={digital} embedded timingCheck={timingCheck} onCheckTiming={onCheckTiming} />);
    expect(card("Timing paths").textContent).toContain("No times are recorded yet. Check the timing, or build the chip.");
    await act(async () => { button(card("Timing paths"), "Check the timing").click(); });
    expect(onCheckTiming).toHaveBeenCalledOnce();
    expect(api.timingPaths).not.toHaveBeenCalled();
    await act(async () => { showCheckCard("timing", true); await new Promise(resolve => setTimeout(resolve, 90)); });
    expect(api.timingPaths).toHaveBeenCalledOnce();
    expect(onCheckTiming).toHaveBeenCalledOnce(); // it only reads
    expect(host().querySelector('section[aria-label="Timing paths of the last build"]')).not.toBeNull();
  });

  it("stays open when embedded and closes after navigating as a dialog", async () => {
    vi.mocked(api.listJobs).mockResolvedValue([]);
    vi.mocked(api.timingPaths).mockResolvedValue({ reports: [{ path: "reports/sta.rpt", current: true, database: null,
      paths: [{ line: 12, startpoint: "a_reg", endpoint: "b_reg", slackNs: -0.4, nets: [] }] }], truncated: false } as unknown as Awaited<ReturnType<typeof api.timingPaths>>);
    const onClose = vi.fn(); const onSource = vi.fn();
    await render(<CharacterizationPanel {...base} project={digital} embedded onClose={onClose} onSource={onSource} />);
    expect(host().querySelector('[role="dialog"]')).toBeNull();
    await act(async () => { button(card("Timing paths"), "Explore timing paths").click(); });
    await act(async () => { await Promise.resolve(); });
    await act(async () => { button(host(), "a_reg → b_reg · slack -0.4 ns").click(); });
    expect(onSource).toHaveBeenCalledWith("reports/sta.rpt", 12);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("does not call a configured check ready while its tools need setup", async () => {
    tools(false);
    vi.mocked(api.listJobs).mockResolvedValue([]);
    await render(<CharacterizationPanel {...base} project={digital} onClose={vi.fn()} />);
    const lint = card("RTL lint");
    expect(lint.querySelector(".ui-chip")!.textContent).toBe("Needs tools");
    expect(button(lint, "Run lint").disabled).toBe(true);
    expect(lint.textContent).toContain("The digital tools are not ready.");
    expect(api.verilatorStatus).toHaveBeenCalledWith("/p/p.sbproj");           // the project's own toolchain, as the Overview asks
    expect(card("Formal checks").querySelector(".ui-chip")!.textContent).toBe("Needs setup");   // settings come first
    // After setting the tools up, the same card is asked again.
    tools(true);
    await act(async () => { button(card("RTL lint"), "Check again").click(); await Promise.resolve(); });
    expect(card("RTL lint").querySelector(".ui-chip")!.textContent).toBe("Ready");
    expect(button(card("RTL lint"), "Run lint").disabled).toBe(false);
  });

  it("asks for each analog and signoff check's own tool", async () => {
    tools(false);
    vi.mocked(api.listJobs).mockResolvedValue([]);
    const analog = { root: "/p", descriptorPath: "/p/p.sbproj", descriptor: { name: "P", characterization: {},
      monteCarlo: { samples: 10, seed: 1 }, signoff: { target: "t" } } } as unknown as ProjectInfo;
    await render(<CharacterizationPanel {...base} project={analog} onClose={vi.fn()} />);
    expect(card("CACE characterization").textContent).toContain("CACE is not ready.");
    expect(button(card("CACE characterization"), "Run CACE").disabled).toBe(true);
    expect(card("Monte Carlo").textContent).toContain("ngspice is not ready.");
    expect(button(card("Monte Carlo"), "Run Monte Carlo").disabled).toBe(true);
    await act(async () => { host().querySelector<HTMLButtonElement>("#eng-tab-signoff")!.click(); await Promise.resolve(); });
    expect(card("Target checks").textContent).toContain("The runtime is not ready.");
    expect(button(card("Target checks"), "Run target checks").disabled).toBe(true);
    expect(card("Review signoff evidence").querySelector(".ui-chip")!.textContent).toBe("Ready");   // reads records only
  });

  it.each([[1, "1 recorded artifact with SHA-256 fingerprints"], [2, "2 recorded artifacts with SHA-256 fingerprints"]])("counts %i piece(s) of signoff evidence in the singular or plural", async (count, words) => {
    vi.mocked(api.listJobs).mockResolvedValue([]);
    vi.mocked(api.signoff).mockResolvedValue({ readyForTapeout: false, checks: [], evidence: Array.from({ length: count }, (_, index) => ({ path: `runs/${index}.json`, sha256: "a".repeat(64) })) } as unknown as Awaited<ReturnType<typeof api.signoff>>);
    const analog = { root: "/p", descriptorPath: "/p/p.sbproj", descriptor: { name: "P", signoff: { target: "t" } } } as unknown as ProjectInfo;
    await render(<CharacterizationPanel {...base} project={analog} onClose={vi.fn()} />);
    await act(async () => { host().querySelector<HTMLButtonElement>("#eng-tab-signoff")!.click(); await Promise.resolve(); });
    await act(async () => { button(card("Review signoff evidence"), "Review evidence").click(); await Promise.resolve(); });
    expect(host().querySelector('section[aria-label="Signoff evidence"] summary')!.textContent).toBe(words);
  });

  it("claims neither ready nor missing while the tools are unknown", async () => {
    vi.mocked(api.listJobs).mockResolvedValue([]);
    let fail!: (reason: unknown) => void;
    vi.mocked(api.verilatorStatus).mockImplementation(() => new Promise((_, reject) => { fail = reject; }));
    await render(<CharacterizationPanel {...base} project={digital} onClose={vi.fn()} />);
    expect(card("RTL lint").querySelector(".ui-chip")!.textContent).toBe("Checking tools");
    await act(async () => { fail(new Error("no answer")); await Promise.resolve(); });
    expect(card("RTL lint").querySelector(".ui-chip")!.textContent).toBe("Tools not checked");
    expect(button(card("RTL lint"), "Run lint").disabled).toBe(false);          // pressing it reports the real error
  });

  it("asks Yosys, not the simulator, for the checks that Yosys runs", async () => {
    vi.mocked(api.listJobs).mockResolvedValue([]);
    vi.mocked(api.yosysStatus).mockResolvedValue({ name: "yosys", available: false, version: null, detail: "" });   // Verilator is there, Yosys is not
    await render(<CharacterizationPanel {...base} project={digital} onClose={vi.fn()} />);
    expect(card("RTL lint").querySelector(".ui-chip")!.textContent).toBe("Ready");
    for (const [title, action] of [["Clock / reset review", "Run review"], ["Draft constraints", "Draft constraints"]]) {
      expect(card(title).querySelector(".ui-chip")!.textContent, title).toBe("Needs tools");
      expect(button(card(title), action).disabled, title).toBe(true);
      expect(card(title).textContent).toContain("Yosys is not ready.");
    }
    expect(api.yosysStatus).toHaveBeenCalledWith("/p/p.sbproj");
  });

  it("says Timing paths needs a build until one has finished", async () => {
    vi.mocked(api.listJobs).mockResolvedValue([]);
    await render(<CharacterizationPanel {...base} project={digital} onClose={vi.fn()} />);
    expect(card("Timing paths").querySelector(".ui-chip")!.textContent).toBe("Needs a build");
    await act(async () => root!.unmount()); root = null; document.body.innerHTML = "";
    vi.mocked(api.listJobs).mockResolvedValue([job("asic-1", "asic_flow", "failed")]);   // a failed build can still have STA reports
    await render(<CharacterizationPanel {...base} project={digital} onClose={vi.fn()} />);
    expect(card("Timing paths").querySelector(".ui-chip")!.textContent).toBe("Ready");
  });

  it("notices a build that finished while the panel was open", async () => {
    vi.mocked(api.listJobs).mockResolvedValue([]);
    vi.mocked(api.timingPaths).mockResolvedValue({ reports: [], truncated: false });
    await render(<CharacterizationPanel {...base} project={digital} />);
    const chip = () => card("Timing paths").querySelector(".ui-chip")!.textContent;
    expect(chip()).toBe("Needs a build");
    vi.mocked(api.listJobs).mockResolvedValue([job("asic-1", "asic_flow", "succeeded")]);   // built from the top bar
    await act(async () => { button(card("Timing paths"), "Check again").click(); await Promise.resolve(); });
    expect(chip()).toBe("Ready");
    // Reading the reports asks again too, so the card never contradicts the list under it.
    vi.mocked(api.listJobs).mockResolvedValue([]);
    await act(async () => { host().querySelector<HTMLButtonElement>("#eng-tab-analog")!.click(); await Promise.resolve(); });
    await act(async () => { host().querySelector<HTMLButtonElement>("#eng-tab-digital")!.click(); await Promise.resolve(); });
    expect(chip()).toBe("Needs a build");
    vi.mocked(api.listJobs).mockResolvedValue([job("asic-1", "asic_flow", "succeeded")]);
    await act(async () => { button(card("Timing paths"), "Explore timing paths").click(); await Promise.resolve(); });
    await act(async () => { await Promise.resolve(); });
    expect(chip()).toBe("Ready");
  });

  it("a finished build: the verdict and its numbers first, then the files, no two of one name", async () => {
    const at = ".wafersmith/runs/asic-1/design/runs/asic-1", reports = ["checks.rpt", "clock.rpt", "max.rpt", "min.rpt", "power.rpt"];
    const steps = ["nom", "nom", "nom", "max", "max", "max", "min", "min", "min"].map((wires, i) => `${i < 3 ? "12-openroad-staprepnr" : "54-openroad-stapostpnr"}/${wires}_${["ff_n40C_5v50", "ss_125C_4v50", "tt_025C_5v00"][i % 3]}`);
    const artifacts = ["06-yosys-synthesis/chip_top.nl.v", "final/metrics.json", "final/gds/chip_top.gds", "final/nl/chip_top.nl.v", ...steps.flatMap(step => reports.map(name => `${step}/${name}`))]
      .map(path => ({ name: path.split("/").at(-1)!, path: `${at}/${path}`, mediaType: "text/plain" }));
    const build = { ...job("asic-1", "asic_flow", "succeeded"), artifacts, metrics: { wns: 3.7669, tns: 0, areaUm2: 4409130, cellCount: 40246, utilizationPercent: 0.43, wirelengthUm: 1, drcCount: 0 },
      buildEvidence: { accepted: false, policy: "", checks: [{ id: "drc", label: "Routing DRC", status: "passed", required: true }, { id: "slew", label: "Slew", status: "failed", required: true, detail: "3 pins are too slow." }] } } as unknown as Job;
    vi.mocked(api.listJobs).mockResolvedValue([build]);
    const onOutput = vi.fn();
    await render(<CharacterizationPanel embedded project={digital} beforeRun={async () => {}} onOutput={onOutput} onSource={() => {}} onNative={() => {}} onTimingNative={() => {}} initialTab="runs" />);
    const select = host().querySelector<HTMLSelectElement>('select[aria-label="Saved runs"]')!;
    await act(async () => { select.value = "asic-1"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    const run = host().querySelector<HTMLElement>('[aria-label="Selected run"]')!, text = run.textContent!;
    expect(run.querySelector("header")!.textContent).toContain("Finished, not accepted");
    expect(text).toContain("Not passed yet: Slew.");
    expect(text).toContain("WNS 3.767 ns");
    expect(text.indexOf("Not passed yet")).toBeLessThan(text.indexOf("chip_top.gds"));
    const files = [...run.querySelectorAll<HTMLButtonElement>(".result-library-list button")];
    expect(files).toHaveLength(49);
    expect(new Set(files.map(item => item.textContent)).size).toBe(49);
    expect(files[0]!.textContent).toContain("chip_top.gds");
    expect([...run.querySelectorAll<HTMLDetailsElement>(".run-case")].map(item => item.open)).toEqual(Array(9).fill(false));
    await act(async () => { files.at(-1)!.click(); });
    expect(onOutput).toHaveBeenCalledWith(expect.objectContaining({ id: "asic-1" }), expect.objectContaining({ name: "power.rpt" }));
  });
});

it("Monte Carlo names the circuit that its samples are made from", () => {
  expect(sampledCircuit({ schematic: "schematic/top.sch" })).toBe(" From the drawing schematic/top.sch.");
  expect(sampledCircuit({ netlist: "tb/mc.cir", schematic: "schematic/top.sch" })).toBe(" From tb/mc.cir, not from the drawing schematic/top.sch.");
  expect(sampledCircuit({ netlist: "tb/mc.cir" })).toBe(" From tb/mc.cir.");
  expect(sampledCircuit(undefined)).toBe("");
});

describe("a check that did not succeed", () => {
  const measured = { ...digital, descriptor: { ...digital.descriptor, characterization: { datasheet: "cace/amp.yaml" } } } as unknown as ProjectInfo;
  const shown = () => host().querySelector('[aria-label="Selected run"]')!;
  const again = () => button(shown(), "Run again");
  const choose = (id: string) => act(async () => { const list = host().querySelector<HTMLSelectElement>('[aria-label="Saved runs"]')!; list.value = id; list.dispatchEvent(new Event("change", { bubbles: true })); });
  it("starts again where its result stands", async () => {
    vi.mocked(api.listJobs).mockResolvedValue([job("characterization-2", "characterization", "succeeded", "2026-10-13T00:00:00Z"), job("characterization-1", "characterization", "failed")]);
    vi.mocked(api.startCace).mockResolvedValue(job("characterization-3", "characterization", "queued", "2026-10-14T00:00:00Z"));
    await render(<CharacterizationPanel {...base} embedded project={measured} initialTab="runs" />);
    await choose("characterization-2");
    expect(again()).toBeUndefined();
    await choose("characterization-1");
    await act(async () => { again().click(); });
    expect(vi.mocked(api.startCace).mock.calls).toEqual([[measured.descriptorPath]]);
    expect(base.beforeRun).toHaveBeenCalled();
    expect(again()).toBeUndefined(); // the new run is shown, and it goes on
  });
  it.each([
    ["the tool is not ready", measured, false, "CACE is not ready."],
    ["its settings are gone", digital, true, "Needs a CACE datasheet."],
  ])("does not start when %s, and says so as on its card", async (_when, opened, ready, why) => {
    tools(ready);
    vi.mocked(api.listJobs).mockResolvedValue([job("characterization-1", "characterization", "failed")]);
    await render(<CharacterizationPanel {...base} embedded project={opened} initialTab="runs" />);
    await choose("characterization-1");
    expect([again().disabled, again().title]).toEqual([true, why]);
    expect(shown().querySelector(`#${again().getAttribute("aria-describedby")}`)!.textContent).toBe(why);
  });
});

it("Monte Carlo says that it runs the analysis of Run SPICE", async () => {
  vi.mocked(api.listJobs).mockResolvedValue([]);
  await render(<CharacterizationPanel {...base} embedded project={digital} initialTab="analog" />);
  expect(card("Monte Carlo").textContent).toContain("Every sample runs the Analysis settings of Run SPICE: the same stop time, temperature and signals.");
});

it("a CACE run shows its values with their worst case, and the files of a case open from there", async () => {
  const at = ".wafersmith/runs/cace-1/cace/", folder = (one: number) => `RUN_1/parameters/decision/run_0${one}`, names = ["conditions.yaml", "decision.data", "decision.spice"];
  const file = (path: string) => ({ name: path.split("/").at(-1)!, path: `${at}${path}`, mediaType: "text/plain" });
  const measured = { ...job("cace-1", "characterization", "succeeded"), artifacts: [file("RUN_1/summary.md"), file("cases.json"), ...[0, 1].flatMap(one => names.map(name => file(`${folder(one)}/${name}`)))] } as unknown as Job;
  const answer = { cases: [0, 1].map(one => ({ at: `supply 1.${one} V`, given: `vdd 1.${one}`, folder: folder(one), files: names })),
    values: [{ name: "Delay", limit: "at most 10 ns", lowest: "1.000 ns", typical: null, highest: "2.000 ns", verdict: "inside", cases: [1, 0].map(one => ({ case: one, value: `${one + 1}.000 ns`, room: `${9 - one}.000 ns to spare`, outside: false })) }] };
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => answer })));
  try {
    vi.mocked(api.listJobs).mockResolvedValue([measured]);
    const onOutput = vi.fn();
    await render(<CharacterizationPanel {...base} embedded project={digital} initialTab="runs" onOutput={onOutput} />);
    const list = host().querySelector<HTMLSelectElement>('[aria-label="Saved runs"]')!;
    await act(async () => { list.value = "cace-1"; list.dispatchEvent(new Event("change", { bubbles: true })); });
    const run = host().querySelector<HTMLElement>('[aria-label="Selected run"]')!;
    expect(run.querySelector(".cace-cases tbody")!.textContent).toContain("supply 1.1 V8.000 ns to spare");
    expect([...run.querySelectorAll('[aria-label="Outputs"] button strong')].map(item => item.textContent)).toEqual(["summary.md", "cases.json"]);
    await act(async () => { button(run, "Delay").click(); });
    await act(async () => { button(run, "decision.data").click(); });
    expect(onOutput).toHaveBeenCalledWith(measured, measured.artifacts.find(item => item.path.endsWith("run_01/decision.data")));
  } finally { vi.unstubAllGlobals(); }
});
