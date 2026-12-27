// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { nextStep, type NextStep } from "../ide/nextStep";
import type { FlowAdapterStatus, Job, ProjectOverview, ProjectResult, SlowCase } from "../types";
import { click, describedBy, mount } from "../ui/testing";
import { Dashboard } from "./Dashboard";
import { FlowPanel } from "./FlowPanel";
import { SlowCorner } from "./SlowCorner";
import { TimingCheck } from "./TimingCheck";

vi.mock("../api/client", () => ({ api: { librelaneCatalogue: vi.fn(async () => ({ flows: {}, variables: [] })), waferSpaceStatus: vi.fn() } }));
afterEach(() => vi.clearAllMocks());
const button = (name: string, within: ParentNode = document) => [...within.querySelectorAll("button")].find(item => item.textContent === name);
const region = (name: string) => document.querySelector<HTMLElement>(`section[aria-label="${name}"]`);

/** The estimate and the finished chip of a real CPU: the chip came out faster than the estimate, and is still too slow when it is hot. */
const detail = "Estimate at 10 ns (100 MHz): 6.9 ns too slow in the worst case (hot and slow, 100 °C, 1.6 V), 1.5 ns to spare in the typical case. A build decides.";
const check = (state: ProjectResult["state"], extra: Partial<ProjectResult> = {}): ProjectResult => ({ kind: "timing_check", label: "Timing before layout", state, detail: state === "not_run" ? "Not run yet." : detail, ...(state === "not_run" ? {} : { job: "asic-2", status: "succeeded", checked: false }), ...extra });
const slow: SlowCase = { corner: "nom_ss_100C_1v60", words: "hot and slow, 100 °C, 1.6 V", slackNs: -2.897, periodNs: 10, needsNs: 12.9, needsMHz: 77, strategy: "DELAY 0", clock: { periodNs: 10, source: "sdc", file: "constraints/cpu.sdc", line: 3 } };

/** What stands behind the (i) of the last line. */
const info = async () => { await click(document.querySelector<HTMLButtonElement>('button[aria-label="About these times"]')!); return document.querySelector(".ui-pop")!.textContent; };

describe("Check the timing", () => {
  it("is one button that says what it does, what is not in it, and that it is no build", async () => {
    const onRun = vi.fn();
    const { rerender } = await mount(<TimingCheck check={check("not_run")} onRun={onRun} onShow={() => {}} />);
    const text = region("Timing before layout")!.textContent!;
    expect(text).toContain("A small design needs seconds, a large one minutes.");
    expect(text).not.toContain("in seconds");
    expect(text).toContain("An estimate without the wires. It does not replace the build.");
    expect(await info()).toContain("The wires are not in it yet: they make the chip slower.");
    expect(button("Show the paths")).toBeUndefined();
    await click(button("Check the timing")!);
    expect(onRun).toHaveBeenCalledOnce();
    await rerender(<TimingCheck check={check("not_run")} blocked="A build is running." onRun={onRun} />);
    await click(button("Check the timing")!);
    expect(onRun).toHaveBeenCalledOnce();
    expect(describedBy(button("Check the timing")!)).toEqual(["A build is running."]);
    await rerender(<TimingCheck check={null} onRun={onRun} />); // a flow without that step
    expect(region("Timing before layout")).toBeNull();
  });
  it("tells the times and leads to the paths; it is finished, never passed", async () => {
    const onShow = vi.fn(), { rerender } = await mount(<TimingCheck check={check("review")} onRun={() => {}} onShow={onShow} />);
    expect(region("Timing before layout")!.textContent).toContain(detail);
    expect(document.querySelector(".ui-chip")!.textContent).toBe("Needs review");
    await click(button("Show the paths")!);
    expect(onShow).toHaveBeenCalledOnce();
    await rerender(<TimingCheck check={check("passed")} onRun={() => {}} onShow={onShow} />);
    expect(document.querySelector(".ui-chip")!.textContent).toBe("Finished");
  });
  it("has the repair of its finding beside it: registers without a clock", async () => {
    const onPress = vi.fn(), fix = { label: "Create timing constraints", title: "Writes a commented file.", onPress };
    const { rerender } = await mount(<TimingCheck check={check("review")} fix={fix} onRun={() => {}} />);
    await click(button("Create timing constraints")!);
    expect(onPress).toHaveBeenCalledOnce();
    expect(button("Create timing constraints")!.title).toBe(fix.title);
    await rerender(<TimingCheck check={check("stale")} fix={fix} onRun={() => {}} />); // about an older state of the project
    expect(button("Create timing constraints")).toBeUndefined();
  });
  it("says how long the last check took, what the slowest path is made of, the next step, and whether the gates fit", async () => {
    const said = { took: "7 min", path: { text: "The slowest path goes from the register count[3] to the output sum[7], through 21 gates in a row.", next: "It would fit a clock of about 12.9 ns (77.5 MHz). Next step: build the chip.", build: true },
      size: { text: "The gates need about 110,000 µm², and a chip of 100 x 100 µm has room for 6,960 µm² inside its edge. Make it larger.", small: true } };
    const { rerender } = await mount(<TimingCheck check={check("review", said as Partial<ProjectResult>)} onRun={() => {}} />);
    const text = () => region("Timing before layout")!.textContent!;
    for (const part of ["The last check took 7 min.", detail, said.path.text, said.path.next, said.size.text]) expect(text()).toContain(part);
    expect(text()).not.toContain("needs seconds");
    expect(document.querySelector(".timing-check-size")!.textContent).toBe(said.size.text);
    await rerender(<TimingCheck check={check("stale", said as Partial<ProjectResult>)} onRun={() => {}} />); // about an older state of the design
    expect(text()).toContain("The last check took 7 min.");
    expect(text()).not.toContain("The slowest path goes"); expect(text()).not.toContain("The gates need");
  });
  it("does not say that the wires are missing when the run got as far as the wires", async () => {
    await mount(<TimingCheck check={check("review", { routed: true })} onRun={() => {}} />);
    const text = region("Timing before layout")!.textContent!;
    expect(text).toContain("Stopped before the last checks. It does not replace the build.");
    expect(text).not.toContain("without the wires");
    expect(await info()).toContain("The wires are in these times. But the run stopped before the last checks of the chip.");
  });
});

describe("a chip that was accepted and is too slow in one case", () => {
  it("counts the cases that are too slow, and never writes a miss as 0 ns", async () => {
    const { rerender } = await mount(<SlowCorner slow={{ ...slow, late: 3, cases: 9 }} />);
    const text = () => document.querySelector(".slow-corner")!.textContent!;
    expect(text()).toContain("The chip is too slow in 3 of 9 cases. The worst: hot and slow");
    expect(region("Too slow in 3 of 9 cases")).not.toBeNull();
    expect(text()).toContain("its rules do not ask for these cases");
    await rerender(<SlowCorner slow={{ ...slow, late: 1, cases: 9, slackNs: -0.004 }} />);
    expect(text()).toContain("The chip is too slow in one of 9 cases: hot and slow");
    expect(text()).toContain("takes 0.004 ns too long");
  });
  it("proposes no period when the timing file has several clocks", async () => {
    await mount(<SlowCorner slow={{ ...slow, periodNs: null, needsNs: null, needsMHz: null, clock: { periodNs: 5, source: "sdc", file: "constraints/cpu.sdc", line: 1, clocks: 2 } }} onClock={vi.fn()} onSource={vi.fn()} />);
    const text = document.querySelector(".slow-corner")!.textContent!;
    expect(text).toContain("A longer period gives the path more time. constraints/cpu.sdc has 2 clocks. Change the one that this path belongs to.");
    expect(text).not.toMatch(/would be enough|at least about|Use \d/);
  });
  it("says so in words, and names the three ways out with the numbers of this chip", async () => {
    const onSource = vi.fn(), onSettings = vi.fn(), onShowPath = vi.fn();
    const { rerender } = await mount(<SlowCorner slow={slow} onSource={onSource} onSettings={onSettings} onShowPath={onShowPath} />);
    const text = () => region("Too slow in one case")!.textContent!;
    expect(text()).toContain("The chip is too slow in one case: hot and slow");
    expect(text()).toContain("At 100 °C and 1.6 V its slowest path takes 2.9 ns too long for a clock of 10 ns (100 MHz).");
    // Not "would be enough": the real chip needed 2 ns more when it was built with 13 ns.
    expect(text()).toContain("It needs at least about 12.9 ns (77.5 MHz). The new build can need more: with more time the tools work less hard. The clock stands in constraints/cpu.sdc, line 3.");
    expect(text()).toContain("The synthesis works for speed already (DELAY 0).");
    expect(text()).toContain("Put a register into the middle of the slowest path");
    await click(button("Open the clock")!); expect(onSource).toHaveBeenCalledWith("constraints/cpu.sdc", 3);
    await click(button("Open build settings")!); expect(onSettings).toHaveBeenCalledOnce();
    await click(button("Show slowest path")!); expect(onShowPath).toHaveBeenCalledOnce();
    await rerender(<SlowCorner slow={{ ...slow, strategy: null, clock: { periodNs: 10, source: "settings", file: null, line: null } }} onSource={onSource} onSettings={onSettings} />);
    expect(text()).toContain("Set SYNTH_STRATEGY to DELAY 0. The chip can get larger.");
    await click(button("Open the clock")!); expect(onSettings).toHaveBeenCalledTimes(2);
    expect(onSettings.mock.calls).toEqual([["asic", "asic.tuning.SYNTH_STRATEGY"], ["asic", "asic.clock.periodNs"]]);
    await rerender(<SlowCorner slow={{ ...slow, strategy: "AREA 0" }} />);
    expect(text()).toContain("Set SYNTH_STRATEGY to DELAY 0. This build had AREA 0. The chip can get larger.");
  });
  it("offers no other gates where the build takes no such setting", async () => {
    await mount(<SlowCorner slow={{ ...slow, fasterGates: false }} onSettings={vi.fn()} onSource={vi.fn()} onShowPath={vi.fn()} />);
    expect([...document.querySelectorAll(".slow-corner b")].map(item => item.textContent)).toEqual(["A slower clock.", "A shorter path."]);
    expect(document.body.textContent).not.toContain("SYNTH_STRATEGY");
    expect(button("Open build settings")).toBeUndefined();
  });
});

describe("the page ASIC flow", () => {
  const tool = { id: "librelane", name: "LibreLane", available: true, detail: "" } as unknown as FlowAdapterStatus;
  const job = (extra: Partial<Job> = {}) => ({ id: "asic-1", kind: "asic_flow", status: "succeeded", stage: "done", progress: 1, projectRoot: "/p", createdAt: "2026-12-23T00:00:00Z", startedAt: null, completedAt: null, artifacts: [], logs: [], stages: [], ...extra }) as unknown as Job;
  const page = (extra: Partial<Parameters<typeof FlowPanel>[0]> = {}) => <FlowPanel tool={tool} job={job()} asic={{ flow: "librelane", pdk: "sky130A", scl: "sky130_fd_sc_hd", clock: { port: "clk", periodNs: 10 } }} busy={false}
    onRun={() => {}} onCancel={() => {}} onApplyConstraints={async () => {}} onOpenOutput={() => {}} onOpenNative={() => {}} timingCheck={check("review")} onCheckTiming={() => {}} onShowTimes={() => {}} {...extra} />;
  it("has the timing check, the advice for the slow case, and says which file sets the clock", async () => {
    const { rerender } = await mount(page({ slow, clock: slow.clock }));
    expect(button("Check the timing")).toBeDefined();
    expect(region("Too slow in one case")).not.toBeNull();
    expect(document.querySelector(".clock-note")!.textContent).toContain("The timing file counts: 10 ns (100 MHz), constraints/cpu.sdc, line 3.");
    await rerender(page({ slow, job: job({ status: "running" }) }));
    expect(region("Too slow in one case")).toBeNull(); // the next build may change it
    await click(button("Check the timing")!);
    expect(describedBy(button("Check the timing")!)).toEqual(["A build is running."]);
  });
  it("does not call a part of a build a chip", async () => {
    await mount(page({ job: job({ stage: "partial", runOptions: { toStep: "OpenROAD.CTS" } as never }) }));
    expect(document.body.textContent).toContain("Only a part was built");
    expect(document.body.textContent).toContain("It stopped after Clock tree (OpenROAD.CTS), as you asked. There is no layout and no signoff");
  });
});

describe("the Journey", () => {
  const rows = () => [...document.querySelectorAll("table[aria-label='Journey'] tbody tr")].map(row => row.querySelector("td")!.textContent!.trim());
  const result = (kind: string, label: string, state: ProjectResult["state"]): ProjectResult => ({ kind, label, state, detail: "", ...(state === "not_run" ? {} : { job: `${kind}-1`, status: "succeeded" }) });
  const overview = (extra: Partial<ProjectOverview>): ProjectOverview => ({ name: "cpu", root: "/p", target: { kind: "none", title: "None" }, technology: {}, results: [], problems: [], counts: { error: 0, warning: 0, info: 0 }, guide: [], next: null, waivers: [], runs: [], ...extra });
  const show = async (given: ProjectOverview, setUp: { hasBench: boolean; hasAsic: boolean }, onAction = vi.fn()) => {
    const next: NextStep = nextStep({ domain: "digital", hasDesign: true, ...setUp, target: "none", results: given.results, timing: given.timingCheck, problems: [], evidence: {} }, [], { connected: true, simulator: true, builder: true });
    await mount(<Dashboard overview={given} next={next} nextReason={true} onNext={() => {}} onAction={onAction} onOpenProblems={() => {}} onRefresh={() => {}} />);
    return onAction;
  };
  const passed = [result("simulation", "RTL simulation", "passed"), result("rtl_lint", "RTL lint", "passed"), result("asic_flow", "ASIC build", "not_run")];
  it("shows the times as a step of their own, before the build that they can save", async () => {
    await show(overview({ results: passed, timingCheck: check("not_run") }), { hasBench: true, hasAsic: true });
    expect(rows()).toEqual(["RTL simulation", "RTL lint", "Timing before layout Next", "ASIC build"]);
    expect(button("Check the timing", document.querySelector("[data-testid='journey-next-row']")!)).toBeDefined();
  });
  it("then leads to the paths, and the build is next although one case is late", async () => {
    const onAction = await show(overview({ results: passed, timingCheck: check("review", { worstNs: -6.948, judgedNs: 1.51, periodNs: 10 }) }), { hasBench: true, hasAsic: true });
    expect(rows()).toContain("ASIC build Next");
    await click(button("Show the paths")!);
    expect(onAction).toHaveBeenCalledWith("tools.timing", { job: "asic-2" });
  });
  it("names the parts that are not set up yet, where the next step is", async () => {
    const onAction = await show(overview({ technology: { top: "cpu" }, results: [result("rtl_lint", "RTL lint", "passed")] }), { hasBench: false, hasAsic: false });
    expect(rows()).toEqual(["RTL simulation Next", "RTL lint", "ASIC build"]); // the whole way, in its order
    expect(button("Set up a test")).toBeDefined();
    expect([...document.querySelectorAll(".ui-chip")].map(chip => chip.textContent)).toEqual(["Not set up", "Passed", "Not set up"]);
    await click(button("Set up")!); // the chip build can be set up now too
    expect(onAction).toHaveBeenCalledWith("project.settings", { section: "asic" });
  });
  it("and the chip build after the simulation", async () => {
    await show(overview({ technology: { top: "cpu" }, results: passed.slice(0, 2) }), { hasBench: true, hasAsic: false });
    expect(rows()).toEqual(["RTL simulation", "RTL lint", "ASIC build Next"]);
    expect(button("Set up the chip build")).toBeDefined();
  });
  it("asks nothing of a circuit in SPICE or a drawing that has no Verilog", async () => {
    await show(overview({ technology: { top: "adc" }, results: [result("analog_simulation", "SPICE simulation", "passed")] }), { hasBench: true, hasAsic: false });
    expect(rows().join()).not.toMatch(/ASIC build,|RTL simulation/);
  });
});
