// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { TestListRecord } from "../ide/testList";
import type { Job, ProjectResult, ToolStatus } from "../types";
import { RunOutputPanel, errorLines, orderOutputs } from "./RunOutputPanel";

vi.mock("../api/client", () => ({ HTTP_BASE: "http://service", api: { getJob: vi.fn() } }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ready: ToolStatus = { name: "verilator", available: true, version: "Verilator 5.020", detail: "Verilator is ready." };
const missing: ToolStatus = { name: "verilator", available: false, version: null, detail: "Verilator is not installed in the runtime." };
const job = (id: string, status: Job["status"], extra: Partial<Job> = {}) => ({ id, kind: "simulation", status, stage: "complete",
  projectRoot: "/p", createdAt: "2026-10-16T00:00:00Z", startedAt: "2026-10-16T00:00:00Z", completedAt: "2026-10-16T00:00:04Z",
  commands: [["verilator", "--binary"]], toolVersions: { verilator: "Verilator 5.020" }, logs: ["compiling"],
  artifacts: [{ name: "sim.log", path: "runs/x/sim.log", mediaType: "text/plain" }, { name: "counter.vcd", path: "runs/x/counter.vcd", mediaType: "application/vnd.vcd" }],
  ...extra }) as unknown as Job;
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }

let root: Root | null = null;
const host = () => document.body.firstElementChild as HTMLElement;
async function render(props: Partial<Parameters<typeof RunOutputPanel>[0]> = {}) {
  if (!root) { const node = document.createElement("div"); document.body.append(node); root = createRoot(node); }
  const all = { domain: "digital" as const, toolName: "Verilator", tool: ready, job: null, runLabel: "Simulate", runHint: "Compiles the saved RTL.",
    busy: false, onRun: vi.fn(), onStop: vi.fn(), onOpen: vi.fn(), onRuntimeSetup: vi.fn(), onResults: vi.fn(), ...props };
  await act(async () => { root!.render(<RunOutputPanel {...all} />); });
  await act(async () => { await Promise.resolve(); });
  return all;
}
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = null; vi.clearAllMocks(); document.body.innerHTML = ""; });
const button = (text: string | RegExp) => [...host().querySelectorAll("button")].find(item => typeof text === "string" ? item.textContent?.trim() === text : text.test(item.textContent ?? ""))!;

describe("run output panel", () => {
  it("says which circuit a run simulated", async () => {
    await render({ domain: "analog", job: job("spice-1", "succeeded", { kind: "analog_simulation", benchId: "analog/filter.cir" }) });
    expect(host().querySelector(".ro-run-head")!.textContent).toContain("analog/filter.cir");
    await render({ job: job("sim-1", "succeeded", { benchId: "counter_tb" }) });
    expect(host().querySelector(".ro-run-head")!.textContent).not.toContain("counter_tb");
  });

  it("names the simulator of the run that is shown, not the one that the button starts", async () => {
    const small = () => host().querySelector(".ro-run-head small")!.textContent;
    await render({ job: job("sim-1", "succeeded", { toolVersions: { iverilog: "Icarus Verilog version 12.0 (stable)" } }) });
    expect(small()).toMatch(/ with Icarus Verilog version 12\.0 \(stable\)$/);
    await render({ job: job("sim-2", "succeeded", { toolVersions: { iverilog: "unknown" } }) });
    expect(small()).toMatch(/ with Icarus Verilog$/);
    await render({ job: job("sim-3", "succeeded", { toolVersions: { iverilog: "12.0" } }) });
    expect(small()).toMatch(/ with Icarus Verilog 12\.0$/);
    await render({ job: job("sim-4", "succeeded") });
    expect(small()).toMatch(/ with Verilator 5\.020$/);
    await render({ job: job("sim-5", "succeeded", { toolVersions: {} }) });
    expect(small()).toMatch(/4\.0 s$/);
  });

  it("a run that compared nothing is Finished, without a green tick, and says so first", async () => {
    const done = job("spice-1", "succeeded", { kind: "analog_simulation" });
    const recorded = { kind: "analog_simulation", label: "SPICE", state: "passed", checked: false, job: "spice-1", detail: "Finished. The project has no limits, so nothing was checked." } as ProjectResult;
    const card = () => host().querySelector(".simulation-result")!, word = () => host().querySelector(".job-status")!.textContent;
    await render({ domain: "analog", job: done }); // the overview has not read it yet
    expect([word(), card().className]).toEqual(["Finished", "simulation-result finished"]);
    await render({ domain: "analog", job: done, recorded });
    expect([word(), card().className]).toEqual(["Finished", "simulation-result finished"]);
    expect(card().querySelector("p")!.textContent).toBe("Finished. The project has no limits, so nothing was checked.");
    await render({ domain: "analog", job: done, recorded: { ...recorded, checked: true, detail: "1 of 1 limits passed." } });
    expect([word(), card().className]).toEqual(["Passed", "simulation-result succeeded"]);
    await render({ domain: "analog", job: done, recorded: { ...recorded, state: "stale", underlying: "failed", checked: true, detail: "1 of 2 limits failed. Out of date: a file changed." } });
    expect([word(), card().className]).toEqual(["Failed", "simulation-result failed"]);
    expect(card().querySelector("p")!.textContent).toBe("1 of 2 limits failed.");
  });

  it("a test that printed FAIL is red, although the simulator ended well", async () => {
    const done = job("sim-1", "succeeded", { logs: ["compiling", "FAIL: got 3", "- finish"] });
    const recorded = { kind: "simulation", label: "RTL simulation", state: "failed", status: "succeeded", checked: true, job: "sim-1", detail: "The test says that it failed: FAIL: got 3." } as ProjectResult;
    const card = () => host().querySelector(".simulation-result")!, word = () => host().querySelector(".job-status")!.textContent;
    await render({ job: done }); // the report is not read yet: nobody says that it passed or failed
    expect([word(), card().className, card().querySelector("strong")!.textContent]).toEqual(["Finished", "simulation-result finished", "Simulation finished"]);
    await render({ job: done, recorded });
    expect([word(), card().className, card().querySelector("strong")!.textContent]).toEqual(["Failed", "simulation-result failed", "The test failed"]);
    expect(card().querySelector("p")!.textContent).toBe("The test says that it failed: FAIL: got 3.");
    expect(card().textContent).not.toContain("a finished run is not");
    expect(host().querySelector<HTMLDetailsElement>(".simulation-technical")!.open, "what the test printed is on the screen").toBe(true);
    await render({ job: done, recorded: { ...recorded, state: "passed", checked: false, detail: "Finished. The test did not say whether it passed." } });
    expect([word(), card().className]).toEqual(["Finished", "simulation-result finished"]);
    expect(card().querySelector("p")!.textContent).toBe("Finished. The test did not say whether it passed.");
  });

  it("what was open when the run began stands with it, and only once", async () => {
    const text = "The module alu stands in rtl/alu.v and rtl/alu_new.v with different text. This run used rtl/alu.v.", count = () => host().textContent!.split(text).length - 1;
    const remarks = [{ id: "double", text }];
    await render({ job: job("sim-1", "running", { remarks }) });
    expect(count()).toBe(1);
    await render({ job: job("sim-1", "succeeded", { remarks }), recorded: { kind: "simulation", label: "", state: "review", job: "sim-1", detail: `RTL simulation passed. ${text}` } as ProjectResult });
    expect(count()).toBe(1);
    await render({ job: job("sim-1", "succeeded") });
    expect(count()).toBe(0);
  });

  it("says how much a run has written, and from 1 GB on offers to stop it", async () => {
    const onStop = vi.fn(), notice = () => host().querySelector<HTMLElement>('[role="alert"]');
    await render({ onStop, job: job("sim-1", "running", { writtenBytes: 12 * 2 ** 20 }) });
    expect(host().querySelector(".ro-run-head small")!.textContent).toContain("12.0 MB written");
    expect(notice()).toBeNull();
    await render({ onStop, job: job("sim-1", "running", { writtenBytes: 2.1 * 2 ** 30 }) });
    expect(notice()!.textContent).toContain("This run is large: 2.1 GB. Look if the test reaches $finish.");
    expect(host().querySelector(".ro-body")!.firstElementChild, "in sight in a low panel, too").toBe(notice());
    await act(async () => notice()!.querySelector("button")!.click());
    expect(onStop).toHaveBeenCalledTimes(1);
    await render({ onStop, job: job("sim-1", "succeeded", { writtenBytes: 2.1 * 2 ** 30 }) });
    expect(notice()).toBeNull();
  });

  it("the files of a stopped run can be opened, with their size and their folder", async () => {
    await render({ job: job("sim-1", "cancelled", { artifacts: [{ name: "counter.vcd", path: ".wafersmith/runs/sim-1/counter.vcd", mediaType: "application/vnd.vcd", bytes: 116 * 2 ** 20 }] }) });
    expect(button("Open waveform (counter.vcd, 116.0 MB)")).toBeTruthy();
    expect(host().querySelector(".simulation-result")!.textContent).toContain("What it wrote until then is kept in .wafersmith/runs/sim-1.");
    await render({ job: job("sim-2", "cancelled", { artifacts: [] }) });
    expect(host().querySelector(".simulation-result")!.textContent).not.toContain("is kept in");
  });

  it("says it is checking the tool instead of calling it unavailable, and does not block the run on a question nothing has answered", async () => {
    await render({ tool: null });
    expect(host().querySelector('[role="status"]')!.textContent).toContain("Checking Verilator…");
    expect(host().textContent).not.toContain("unavailable");
    expect(button(/Simulate/).disabled).toBe(false);
  });

  it("blocks the run, with the reason, only when the service says the tool is not available", async () => {
    await render({ tool: missing });
    expect(button(/Simulate/).disabled).toBe(true);
    expect(button(/Simulate/).title).toBe("Verilator is not available: Verilator is not installed in the runtime.");
    await render({ tool: { name: "verilator" } as never }); // an answer without the field
    expect(host().querySelector('[role="status"]')!.textContent).toContain("Checking Verilator…");
    expect(button(/Simulate/).disabled).toBe(false);
  });

  it("leads to the project's tools when only another version is there", async () => {
    const onProjectTools = vi.fn(), detail = "Verilator 5.020 is installed. This project asks for 5.038.";
    await render({ tool: { ...missing, state: "other_version", detail }, onProjectTools });
    expect(document.body.textContent).toContain(detail);
    expect(document.body.textContent).not.toContain("Open Runtime setup");
    await act(async () => { button("Open the project's tools").click(); });
    expect(onProjectTools).toHaveBeenCalledOnce();
  });

  it("does not call a tool missing that gave no answer, and asks again", async () => {
    const onAskAgain = vi.fn(), quiet = { ...missing, state: "no_answer" as const, detail: "Netgen gave no answer. Linux may be busy. Try again." };
    const show = (tool: ToolStatus) => render({ toolName: "Magic / Netgen", tool, onAskAgain }), head = () => host().querySelector(".ro-tool")!.textContent;
    await show(quiet);
    expect(head()).toBe("Netgen gave no answerLinux may be busy. Try again.Ask again");
    expect(host().querySelector(".ro-actions")!.textContent).toContain(quiet.detail);
    expect(host().textContent).not.toMatch(/unavailable|not available|Runtime setup/);
    const ask = button("Ask again");
    ask.focus();
    for (const _ of [1, 2]) await act(async () => { ask.click(); }); // one question at a time
    expect(onAskAgain).toHaveBeenCalledOnce();
    expect(head()).toBe("Netgen gave no answerAsking again…Ask again");
    await show({ ...quiet }); // silent once more
    expect(head()).toBe("Netgen gave no answerLinux may be busy. Try again.Ask again");
    expect(document.activeElement).toBe(ask);
    await act(async () => { ask.click(); });
    expect(onAskAgain).toHaveBeenCalledTimes(2);
  });

  it("offers Runtime setup when the tool is missing", async () => {
    const props = await render({ tool: missing });
    expect(host().textContent).toContain("Verilator unavailable");
    expect(host().textContent).toContain("Verilator is not available: Verilator is not installed in the runtime.");
    await act(async () => { button("Open Runtime setup").click(); });
    expect(props.onRuntimeSetup).toHaveBeenCalled();
  });

  it("shows the last recorded run, marked out of date, with the waveform first", async () => {
    vi.mocked(api.getJob).mockResolvedValue(job("sim-1", "succeeded"));
    const recorded: ProjectResult = { kind: "simulation", label: "RTL simulation", state: "stale", detail: "", job: "sim-1", staleReason: "design files changed since" };
    const props = await render({ recorded });
    expect(api.getJob).toHaveBeenCalledWith("sim-1");
    const run = host().querySelector('[aria-label="Last recorded run"]')!;
    expect(run.textContent).toContain("Out of date: design files changed since");
    expect(run.textContent).toContain("4.0 s");
    const outputs = [...run.querySelectorAll('[aria-label="Outputs"] button')].map(item => item.textContent);
    expect(outputs[0]).toBe("Open waveform (counter.vcd)");
    await act(async () => { button("Open waveform (counter.vcd)").click(); });
    expect(props.onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: "sim-1" }), expect.objectContaining({ name: "counter.vcd" }));
    await act(async () => { button("Show in Results").click(); });
    expect(props.onResults).toHaveBeenCalledWith("sim-1");
  });

  it("a run without a waveform does not ask to open one, and says why there is none", async () => {
    const card = () => host().querySelector(".simulation-result")!.textContent, log = [{ name: "sim.log", path: "runs/x/sim.log", mediaType: "text/plain" }];
    const onSettings = vi.fn(), checks = "A finished run is not a passing testbench unless the testbench checks it.";
    await render({ onSettings, job: job("sim-1", "succeeded", { artifacts: log }) });
    expect(card()).toContain(`It recorded no waveform: trace was off in the simulation settings. ${checks}`);
    expect(card()).not.toContain("Open the waveform");
    await act(async () => { button("Open the simulation settings").click(); });
    expect(onSettings).toHaveBeenCalledWith("simulation");
    await render({ onSettings, job: job("sim-2", "succeeded", { artifacts: log, commands: [["/opt/tools/verilator", "--binary", "--trace"], ["./counter_tb"]] }) });
    expect(card()).toContain(`The testbench wrote no waveform file: $dumpfile and $dumpvars write one. ${checks}`);
    expect(button("Open the simulation settings")).toBeUndefined();
    await render({ onSettings, job: job("sim-3", "succeeded", { artifacts: log, commands: [["iverilog", "-g2012"], ["vvp", "simulation.vvp"]] }) });
    expect(card()).toContain("The testbench wrote no waveform file");
    await render({ onSettings, job: job("sim-4", "succeeded") });
    expect(card()).toContain("Open the waveform to check the behaviour");
    await render({ domain: "analog", job: job("spice-1", "succeeded", { kind: "analog_simulation", artifacts: log }) });
    expect(card()).not.toContain("Open the waveform");
  });

  it("the grey button says what the window waits for, and speaks of a run only while one goes on", async () => {
    const reason = () => [button(/Simulate/).disabled, button(/Simulate/).title, host().querySelector(".ro-actions .ro-muted")!.textContent];
    await render({ busy: true });
    expect(reason()).toEqual([true, "One moment…", "One moment…"]);
    const text = "Starting the simulation. Waiting for Linux.";
    await render({ busy: true, waitsFor: text });
    expect(reason()).toEqual([true, text, text]);
    await render({ busy: true, waitsFor: text, job: job("sim-3", "running", { completedAt: null }) });
    expect(reason()).toEqual([true, "A run is in progress.", "A run is in progress."]);
  });

  it("has no title row or close button of its own, and puts Stop with the panel's tools", async () => {
    const idle = await render({ job: null });
    expect(host().querySelector("header")).toBeNull();
    expect(host().querySelector('[aria-label^="Close"]')).toBeNull();
    expect(button("Stop")).toBeUndefined();
    const props = await render({ ...idle, job: job("sim-3", "running", { artifacts: [], completedAt: null }) });
    const stop = button("Stop");
    expect(stop.closest(".panel-tools")).not.toBeNull();      // in the dock this toolbar is the tab strip
    await act(async () => { stop.click(); });
    expect(props.onStop).toHaveBeenCalled();
  });

  it("shows the first error lines of a failed run without opening the log", async () => {
    await render({ job: job("sim-2", "failed", { error: "Verilator compile failed", artifacts: [],
      logs: ["%Warning-WIDTH: a.sv:3: width", "%Error: src/counter.sv:12:5: syntax error, unexpected endmodule", "make: *** Error 1"] }) });
    expect(host().querySelector('[aria-label="Current run"]')!.textContent).toContain("Run needs attention");
    // The card itself says it, before the exit code: the list below can be out of sight.
    expect([...host().querySelectorAll(".simulation-result p")].map(item => item.textContent)).toEqual(["%Error: src/counter.sv:12:5: syntax error, unexpected endmodule", "Verilator compile failed"]);
    const errors = host().querySelector('[aria-label="First errors"]')!.textContent!;
    expect(errors).toContain("src/counter.sv:12:5: syntax error");
    expect(errors).not.toContain("%Warning-WIDTH");
  });

  const compile = "src/stopwatch.sv, line 31: syntax error, unexpected end. (Verilator compilation failed with exit code 1)";
  const failed = (errorDetails: Partial<Job["errorDetails"]>, logs: string[] = []) => job("sim-4", "failed", { artifacts: [], logs,
    error: errorDetails!.message, errorDetails: { stage: "compile", tool: "verilator", category: "runtime", ...errorDetails } as Job["errorDetails"] });
  const box = () => [...host().querySelectorAll(".simulation-result p")].map(item => item.textContent);

  it("the failure box has a button to the line, says the reason once and then what to do", async () => {
    const onPlace = vi.fn();
    await render({ onPlace, job: failed({ message: compile, file: "src/stopwatch.sv", line: 31, hint: "Often a ; is missing at the end of the line before." },
      ["%Error: src/stopwatch.sv:31:7: syntax error, unexpected end", "%Error: Exiting due to 1 error(s)"]) });
    expect(box()).toEqual([compile, "Often a ; is missing at the end of the line before."]);
    await act(async () => { button("Open src/stopwatch.sv, line 31").click(); });
    expect(onPlace).toHaveBeenCalledWith("src/stopwatch.sv", 31);
    // Without a line the file opens at its start; without the way there is no button that does nothing.
    await render({ onPlace, job: failed({ message: "The circuit has no parts.", file: "analog/amp.cir" }) });
    await act(async () => { button("Open analog/amp.cir").click(); });
    expect(onPlace).toHaveBeenLastCalledWith("analog/amp.cir", 1);
    await render({ job: failed({ message: compile, file: "src/stopwatch.sv", line: 31 }) });
    expect(button(/^Open src/)).toBeUndefined();
  });

  it("keeps the tool's own words behind Details when it can say them in plain ones", async () => {
    const plain = { message: "src/tb.v, line 6: No file on the list has the module counted. (Verilator compilation failed with exit code 1)", file: "src/tb.v", line: 6 };
    const logs = ["%Error: src/tb.v:6:3: Cannot find file containing module: 'counted'", "%Error: src/tb.v:9:3: Cannot find file containing module: 'other'"];
    const run = failed(plain, logs), first = "Did you mean counter? Repair this one first: the others can follow from it.";
    await render({ onPlace: vi.fn(), job: run, findings: [
      { job: run.id, severity: "warning", file: "src/tb.v", line: 6, hint: "Another thing." }, { job: "sim-0", severity: "error", file: "src/tb.v", line: 6, hint: "An older run." },
      { job: run.id, severity: "error", file: "src/tb.v", line: 6, hint: first }] });
    expect(box()).toEqual([plain.message, first]);
    const own = host().querySelector<HTMLDetailsElement>("details.ro-own-words")!;
    expect([own.open, own.querySelector("summary")!.textContent, own.querySelector("pre")!.textContent]).toEqual([false, "Details: the tool's own words", logs.join("\n")]);
  });

  it("shows a run of the other simulator that began later, in full, and never offers to stop the wrong one", async () => {
    const mine = job("sim-1", "succeeded"), at = "2026-10-16T01:00:00Z";
    const row = (status: string, state: string) => ({ kind: "simulation", label: "RTL simulation", job: "sim-2", createdAt: at, status, state, detail: "RTL simulation passed." }) as ProjectResult;
    const other = (status: Job["status"]) => job("sim-2", status, { createdAt: at, toolVersions: { iverilog: "12.0" } });
    const small = () => host().querySelector(".ro-run-head small")!.textContent;
    vi.mocked(api.getJob).mockResolvedValue(other("running"));
    await render({ job: mine, recorded: { ...row("succeeded", "passed"), job: "sim-1", createdAt: mine.createdAt } });
    expect(small()).toContain("with Verilator");
    await render({ job: mine, recorded: row("running", "running") });
    expect(small()).toContain("with Icarus Verilog 12.0");
    expect(button("Stop")).toBeUndefined();
    vi.mocked(api.getJob).mockResolvedValue(other("succeeded"));
    await render({ job: mine, recorded: row("succeeded", "passed") });
    expect([host().querySelector(".job-status")!.textContent, button(/^Open waveform/) !== undefined]).toEqual(["Passed", true]);
    // The next run of this session is the newest one again, and an older record never replaces it.
    await render({ job: job("sim-3", "running", { createdAt: "2026-10-16T02:00:00Z" }), recorded: row("succeeded", "passed") });
    expect(small()).toContain("with Verilator");
    await render({ job: job("sim-3", "succeeded", { createdAt: "2026-10-16T02:00:00Z" }), recorded: row("succeeded", "passed") });
    expect(small()).toContain("with Verilator");
  });

  it("keeps an older run that the person opened, until a new run begins", async () => {
    const old = () => job("sim-old", "failed", { logs: ["FAIL: y is 0"], artifacts: [] }), at = "2026-10-16T01:00:00Z";
    const row = (id: string, createdAt = at) => ({ kind: "simulation", label: "RTL simulation", job: id, createdAt, status: "succeeded", state: "review", detail: "RTL simulation passed." }) as ProjectResult;
    const newer = (id: string) => job(id, "succeeded", { createdAt: at, logs: ["PASS: 3 checks"], toolVersions: { iverilog: "12.0" } });
    const log = () => host().querySelector(".job-log")!.textContent, close = async () => { await act(async () => root!.unmount()); root = null; document.body.innerHTML = ""; };
    vi.mocked(api.getJob).mockImplementation(async id => newer(id));
    const opened = old();
    await render({ job: opened, recorded: row("sim-new") });
    expect([log(), host().querySelector(".ro-run")!.getAttribute("aria-label")]).toEqual(["FAIL: y is 0", "Current run"]);
    expect(api.getJob).not.toHaveBeenCalled();
    await render({ job: opened, recorded: { ...row("sim-new"), state: "stale" } }); // the results are read again
    expect(log()).toBe("FAIL: y is 0");
    // Closed and opened again, the panel still knows which run was the newest one then.
    await close();
    await render({ job: opened, recorded: row("sim-new") });
    expect(log()).toBe("FAIL: y is 0");
    await close();
    await render({ job: opened, recorded: row("sim-next", "2026-10-16T02:00:00Z") });
    expect(log()).toBe("PASS: 3 checks");
    // The same run, asked for once more.
    await render({ job: old(), recorded: row("sim-next", "2026-10-16T02:00:00Z") });
    expect(log()).toBe("FAIL: y is 0");
    // The results can come after the run.
    const early = old();
    await render({ job: early, recorded: null });
    await render({ job: early, recorded: row("sim-next") });
    expect(log()).toBe("FAIL: y is 0");
  });

  it("a run that ends while another one goes on makes room for it", async () => {
    const row = { kind: "simulation", label: "RTL simulation", job: "sim-6", createdAt: "2026-10-16T01:00:00Z", status: "running", state: "running", detail: "" } as ProjectResult;
    vi.mocked(api.getJob).mockResolvedValue(job("sim-6", "running", { createdAt: "2026-10-16T01:00:00Z", toolVersions: { iverilog: "12.0" } }));
    await render({ job: job("sim-4", "running"), recorded: row });
    expect(host().querySelector(".ro-run-head small")!.textContent).toContain("with Verilator");
    const shown = () => host().querySelector(".ro-run-head small")!.textContent, end = () => job("sim-4", "succeeded");
    await render({ job: end(), recorded: row });
    expect(shown()).toContain("with Icarus Verilog");
    // The service tells the end twice, and each time it is a new object.
    await render({ job: end(), recorded: row });
    expect(shown()).toContain("with Icarus Verilog");
    // Later it is the person who opens this run again.
    const now = Date.now(), clock = vi.spyOn(Date, "now").mockReturnValue(now + 60_000);
    await render({ job: end(), recorded: row });
    clock.mockRestore();
    expect(shown()).toContain("with Verilator");
  });

  it("a run that is stopped brings no older one in the place of the opened run", async () => {
    const row = (id: string, hour: number, status: string) => ({ kind: "simulation", label: "RTL simulation", job: id, createdAt: `2026-10-16T0${hour}:00:00Z`, status, state: status === "running" ? status : "passed", detail: "" }) as ProjectResult;
    const log = () => host().querySelector(".job-log")!.textContent, old = job("sim-old", "succeeded", { logs: ["log of old"] });
    vi.mocked(api.getJob).mockImplementation(async id => job(id, "succeeded", { logs: [`log of ${id}`] }));
    await render({ job: old, recorded: row("sim-new", 3, "running") });
    expect(log()).toBe("log of old");
    await render({ job: old, recorded: row("sim-middle", 2, "succeeded") });
    expect(log()).toBe("log of old");
    await render({ job: old, recorded: row("sim-next", 4, "running") }); // and this one is new
    expect(log()).toBe("log of sim-next");
  });

  it("the window can say whether the person opened the run", async () => {
    const row = { kind: "simulation", label: "RTL simulation", job: "sim-6", createdAt: "2026-10-16T01:00:00Z", status: "succeeded", state: "passed", detail: "" } as ProjectResult;
    const log = () => host().querySelector(".job-log")!.textContent, mine = () => job("sim-4", "succeeded", { logs: ["log of mine"] });
    vi.mocked(api.getJob).mockResolvedValue(job("sim-6", "succeeded", { createdAt: "2026-10-16T01:00:00Z", logs: ["log of other"] }));
    // This panel was closed when the run ended, and then the other simulator ran.
    const ended = mine();
    await render({ job: ended, recorded: row, opened: false });
    expect(log()).toBe("log of other");
    for (const asked of [ended, mine()]) {
      await render({ job: asked, recorded: row, opened: true });
      expect(log()).toBe("log of mine");
    }
  });

  it("leads to the settings when they hold the cause: a missing file cannot be opened", async () => {
    const onPlace = vi.fn(), onSettings = vi.fn();
    const gone = { message: "The file src/gone.sv is on the project's list of files, but it is not in the folder.", file: "src/gone.sv" };
    await render({ onPlace, onSettings, job: failed({ ...gone, action: "settings.design" }) });
    expect(button(/src\/gone/)).toBeUndefined();
    await act(async () => { button("Open the list of files").click(); });
    expect(onSettings).toHaveBeenCalledWith("design");
    await render({ onPlace, onSettings, job: failed({ ...gone, action: "settings.analog" }) });
    await act(async () => { button("Open these settings").click(); });
    expect(onSettings).toHaveBeenLastCalledWith("analog");
    await render({ onPlace, onSettings, job: failed({ ...gone, action: "tools.waferspace" }) }); // another part of the window has this button
    expect(host().querySelector(".simulation-result button")).toBeNull();
  });

  it("offers the file that holds the missing module, for this run and only while the project does not use it", async () => {
    const onPlace = vi.fn(), onUseFile = vi.fn();
    const run = failed({ message: "src/dice.sv, line 12: Cannot find file containing module: 'debounce'.", file: "src/dice.sv", line: 12 });
    const hint = "The module debounce is in src/debounce.sv, which the project does not use yet. Add it and run again.";
    const found = { job: run.id, hint, useFile: "src/debounce.sv" };
    await render({ onPlace, onUseFile, findings: [{ ...found, job: "sim-0", useFile: "src/other.sv" }, { ...found, job: "lint-9", seen: [{ job: "lint-9", label: "RTL lint" }, { job: run.id, label: "RTL simulation" }] }], job: run });
    expect(box().at(-1)).toBe(hint);
    expect([...host().querySelectorAll(".simulation-result button")].map(item => item.textContent)).toEqual(["Use src/debounce.sv", "Open src/dice.sv, line 12"]);
    await act(async () => { button("Use src/debounce.sv").click(); });
    expect(onUseFile).toHaveBeenLastCalledWith("src/debounce.sv", undefined);
    await render({ onPlace, onUseFile, findings: [{ ...found, useFor: "design" }], job: run }); // the design needs it, not only the test
    await act(async () => { button("Use src/debounce.sv").click(); });
    expect(onUseFile).toHaveBeenLastCalledWith("src/debounce.sv", "design");
    await render({ onPlace, onUseFile, findings: [{ job: run.id, hint: null }], job: run });
    expect(button(/^Use /)).toBeUndefined();
  });

  it("offers the module that can stand at the top of the run", async () => {
    const onUseTop = vi.fn(), message = "No file of the simulation has the module cpu_tb. tb/cpu_test.sv has small_cpu_tb.";
    const run = failed({ message, action: "settings.simulation" }), offer = { job: run.id, hint: "Take small_cpu_tb as the top module, or change the name in the file.", useTop: { at: "simulation.top", names: ["small_cpu_tb"] } };
    await render({ onUseTop, onSettings: vi.fn(), findings: [offer], job: run });
    expect([...host().querySelectorAll(".simulation-result button")].map(item => item.textContent)).toEqual(["Use small_cpu_tb as top", "Open these settings"]);
    await act(async () => { button("Use small_cpu_tb as top").click(); });
    expect(onUseTop).toHaveBeenCalledWith("simulation.top", "small_cpu_tb");
    await render({ onUseTop, findings: [{ job: run.id, hint: null }], job: run }); // the settings are right again
    expect(button(/as top$/)).toBeUndefined();
  });

  it("keeps the tool's first error in the box when the reason is not known", async () => {
    await render({ job: failed({ message: "ngspice failed with exit code 1" }, ["Error: no such vector v(out)"]) });
    expect(box()).toEqual(["Error: no such vector v(out)", "ngspice failed with exit code 1"]);
    // A reason without a place stands in the message already.
    await render({ job: failed({ message: "Specified --top-module 'chip' was not found in design. (Verilator compilation failed with exit code 1)" },
      ["%Error: Specified --top-module 'chip' was not found in design."]) });
    expect(box()).toEqual(["Specified --top-module 'chip' was not found in design. (Verilator compilation failed with exit code 1)"]);
  });

  it("a record from before says the warning that stopped it", async () => {
    const warning = "%Warning-UNOPTFLAT: src/stopwatch.v:10:14: Signal unoptimizable: Circular combinational logic";
    await render({ job: job("sim-5", "failed", { artifacts: [], error: "Verilator compilation failed with exit code 1", logs: ["compiling", warning, "%Error: Exiting due to 1 warning(s)"] }) });
    expect(box()).toEqual([warning, "Verilator compilation failed with exit code 1"]);
  });

  it("keeps only the latest recorded run when the selection changes quickly", async () => {
    const first = deferred<Job>(); const second = deferred<Job>();
    vi.mocked(api.getJob).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const result = (id: string): ProjectResult => ({ kind: "simulation", label: "", state: "passed", detail: "", job: id });
    await render({ recorded: result("sim-a") });
    await render({ recorded: result("sim-b") });
    await act(async () => { second.resolve(job("sim-b", "succeeded")); });
    await act(async () => { first.resolve(job("sim-a", "failed")); });
    expect(host().querySelector('[aria-label="Last recorded run"] .job-status')!.textContent).toBe("Passed");
  });

  describe("with several tests", () => {
    const part = (label: string, id: string | undefined, more: object = {}) => ({ mode: label, label, state: "passed" as const, detail: "The test said: all good.", ...(id && { job: id, status: "succeeded", createdAt: "2026-10-16T00:00:00Z" }), ...more });
    const row = (more: object = {}) => ({ kind: "simulation", label: "RTL simulation", state: "failed", job: "sim-2", detail: "1 of 3 tests failed: Reset.", createdAt: "2026-10-16T00:00:00Z",
      parts: [part("Counts up", "sim-1", { waveform: "runs/x/counter.vcd" }), part("Reset", "sim-2", { state: "failed", failed: true, detail: "The test said: count is 3." }), part("Old", "sim-3", { state: "stale", underlying: "passed", staleReason: "design files changed since" })], ...more }) as unknown as ProjectResult;
    const card = () => host().querySelector(".ro-run")!, run = (id: string) => job(id, "succeeded", { logs: [`log of ${id}`] });
    const list = (more: Partial<TestListRecord> = {}): TestListRecord => ({ id: "tl-1", projectRoot: "/p", createdAt: "2026-10-16T01:00:00Z", completedAt: null, status: "running", pipeline: null,
      tests: ["Counts up", "Reset", "Old"].map((name, at) => ({ name, state: at ? "waiting" as const : "ended" as const, jobId: at ? null : "sim-1", error: null })), ...more });

    it("says the result of the shown test, not of all", async () => {
      vi.mocked(api.getJob).mockImplementation(async id => run(id));
      await render({ recorded: row(), job: run("sim-1") });
      expect(card().querySelector(".job-status")!.textContent).toBe("Passed");
      expect([card().textContent!.includes("Counts up: "), card().textContent!.includes("The test said: all good."), card().textContent!.includes("1 of 3 tests failed")]).toEqual([true, true, false]);
      await act(async () => button("Reset").click());
      expect(card().querySelector(".job-status")!.textContent).toBe("Failed");
      expect([card().textContent!.includes("The test said: count is 3."), card().textContent!.includes("log of sim-2")]).toEqual([true, true]);
      expect(card().querySelector(".ro-stale")).toBeNull();
      await act(async () => button("Old").click());
      expect([card().querySelector(".ro-stale")!.textContent, card().querySelector(".job-status")!.textContent]).toEqual(["Out of date: design files changed since", "Passed"]);
    });
    it("shows a test that has run, although the row names no run", async () => {
      vi.mocked(api.getJob).mockImplementation(async id => run(id));
      await render({ recorded: row({ state: "not_run", job: undefined, detail: "1 of 3 tests has not run yet: Counts up.", parts: [part("Counts up", undefined, { state: "not_run", detail: "Not run yet." }), part("Reset", "sim-2"), part("Old", "sim-3")] }) });
      expect(card().textContent).toContain("Reset: last recorded run");
      expect(host().textContent).not.toContain("No simulation run yet");
    });
    it("the run that begins next takes the place of a chosen one", async () => {
      vi.mocked(api.getJob).mockImplementation(async id => run(id));
      const running = (id: string) => job(id, "running", { completedAt: null, artifacts: [], logs: [`log of ${id}`] });
      await render({ recorded: row(), testList: list(), job: running("sim-4") });
      await act(async () => button("Reset").click());
      expect(card().textContent).toContain("log of sim-2");
      expect(button("Stop")).toBeDefined(); // the one that goes on is not on the screen
      await render({ recorded: row(), testList: list(), job: running("sim-5") });
      expect(card().textContent).toContain("log of sim-5");
    });
    it("a run that is opened from another place takes the place of a chosen one, each time", async () => {
      vi.mocked(api.getJob).mockImplementation(async id => run(id));
      await render({ recorded: row(), job: run("sim-1"), opened: false });
      for (const _time of [1, 2]) {
        await act(async () => button("Counts up").click());
        expect(card().textContent).toContain("log of sim-1");
        await render({ recorded: row(), job: run("sim-2"), opened: true });
        expect([card().textContent!.includes("log of sim-2"), card().textContent!.includes("log of sim-1")]).toEqual([true, false]);
      }
      await act(async () => button("Old").click()); // and the list still chooses
      expect(card().textContent).toContain("log of sim-3");
    });
    it("a test of the list that has ended before the window heard of it is shown all the same", async () => {
      vi.mocked(api.getJob).mockImplementation(async id => run(id));
      await render({ recorded: row(), testList: list(), job: run("sim-1") });
      await act(async () => button("Old").click());
      const tests = list().tests.map((test, at) => at === 1 ? { ...test, state: "ended" as const, jobId: "sim-4" } : test);
      await render({ recorded: row(), testList: list({ tests }), job: run("sim-4") });
      expect(card().textContent).toContain("log of sim-4");
    });
    it("shows a run that began later in another place, but not in the place of one that a person opened", async () => {
      vi.mocked(api.getJob).mockImplementation(async id => run(id));
      const later = row({ parts: [part("Counts up", "sim-1"), part("Reset", "sim-9", { createdAt: "2027-10-16T00:00:00Z" }), part("Old", "sim-3")] });
      const first = run("sim-1");
      await render({ recorded: row(), job: first });
      await render({ recorded: later, job: first });
      expect(card().textContent).toContain("log of sim-9");
      expect(card().querySelector("strong")!.textContent).toBe("Reset: last recorded run");
      await render({ recorded: later, job: run("sim-3"), opened: true });
      expect(card().textContent).toContain("log of sim-3");
    });
    it("says beside its button how the tests run", async () => {
      await render({ recorded: row(), job: run("sim-1"), runHint: "Runs the tests, one after the other." });
      expect(host().querySelector(".tl .ro-actions")!.textContent).toContain("Runs the tests, one after the other.");
    });
    it("stops the tests also between two of them, and starts one, all or the failed ones", async () => {
      vi.mocked(api.getJob).mockImplementation(async id => run(id));
      const props = { recorded: row(), onRunFailed: vi.fn(), onRunTest: vi.fn(), runLabel: "Run all tests" };
      const { onStop } = await render({ ...props, testList: list(), job: run("sim-1") });
      expect(host().querySelector('.tl [role="status"]')!.textContent).toBe("Test 2 of 3 is running: Reset.");
      const stops = [...host().querySelectorAll("button")].filter(item => item.textContent!.trim() === "Stop");
      for (const stop of stops) await act(async () => stop.click());
      expect(onStop).toHaveBeenCalledTimes(2); // the strip of the panel and the list
      const { onRun } = await render({ ...props, testList: list({ status: "done" }), job: run("sim-1") });
      for (const name of ["Run all tests", "Run failed tests again"]) await act(async () => button(name).click());
      for (const name of ["Counts up", "Reset"]) await act(async () => host().querySelector<HTMLButtonElement>(`[aria-label="Run ${name}"]`)!.click());
      for (const once of [onRun, props.onRunFailed]) expect(once).toHaveBeenCalledTimes(1);
      expect(props.onRunTest.mock.calls).toEqual([[undefined], ["Reset"]]); // the first one needs no name: it can be a long module
    });
    it("opens the waveform of a test, and says when it is gone", async () => {
      vi.mocked(api.getJob).mockImplementation(async id => run(id));
      const { onOpen } = await render({ recorded: row() }), open = () => host().querySelector<HTMLButtonElement>('[aria-label="Open waveform of Counts up"]')!;
      await act(async () => open().click());
      expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: "sim-1" }), expect.objectContaining({ path: "runs/x/counter.vcd" }));
      vi.mocked(api.getJob).mockImplementation(async id => job(id, "succeeded", { artifacts: [] }));
      await act(async () => open().click());
      expect(host().querySelector('[role="alert"]')!.textContent).toBe("The run of Counts up has no waveform any more.");
    });
    it("starts a test again with its number and its simulator, from the list and from a run that is not in it", async () => {
      vi.mocked(api.getJob).mockImplementation(async id => run(id));
      const onRunTest = vi.fn(), testsNow = [{ name: "Counts up", top: "counter_tb", seed: "new" as const }, { name: "Reset", top: "reset_tb", seed: "new" as const }, { name: "Old", top: "old_tb" }];
      const numbered = row({ parts: [part("Counts up", "sim-1", { state: "failed", failed: true, seed: 48213, engine: "verilator" }), part("Reset", "sim-2", { state: "failed", failed: true, seed: 5, engine: "iverilog" }), part("Old", "sim-3")] });
      const again = () => [...host().querySelectorAll("button")].filter(item => item.textContent === "Run again with this number");
      await render({ recorded: numbered, onRunTest, testsNow, job: run("sim-1") });
      expect([again().length, card().querySelector(".run-number")]).toEqual([2, null]); // it stands in the list already
      for (const one of again()) await act(async () => one.click());
      const older = job("sim-0", "failed", { test: { name: "Reset", seed: 9 }, toolVersions: { iverilog: "Icarus Verilog 12.0" } });
      await render({ recorded: numbered, onRunTest, testsNow, job: older, opened: true });
      expect(card().querySelector(".run-number")!.textContent).toBe("Random number 9Run again with this number");
      await act(async () => card().querySelector<HTMLButtonElement>(".run-number button")!.click());
      expect(onRunTest.mock.calls).toEqual([[undefined, { seed: 48213, engine: "verilator" }], ["Reset", { seed: 5, engine: "iverilog" }], ["Reset", { seed: 9, engine: "iverilog" }]]);
      await render({ recorded: numbered, onRunTest, testsNow, job: job("sim-8", "failed", { test: { name: "Gone", seed: 9 } }), opened: true });
      expect(card().querySelector(".run-number")!.textContent).toBe("Random number 9"); // its test is not in the project any more
    });
    it("one test without a number shows nothing new, and with one the number of its run", async () => {
      const alone = { ...row(), parts: undefined } as unknown as ProjectResult, onRunTest = vi.fn(), top = { name: "counter_tb", top: "counter_tb" };
      await render({ job: job("sim-1", "failed"), recorded: alone, onRunTest, testsNow: [top] });
      expect([host().querySelector(".run-number"), host().textContent!.includes("andom number")]).toEqual([null, false]);
      await render({ job: job("sim-2", "failed", { test: { seed: 48213 } }), recorded: alone, onRunTest, testsNow: [{ ...top, seed: "new" }] });
      expect(card().querySelector(".run-number")!.textContent).toBe("Random number 48213Run again with this number");
      await act(async () => card().querySelector<HTMLButtonElement>(".run-number button")!.click());
      expect(onRunTest.mock.calls).toEqual([[undefined, { seed: 48213, engine: "verilator" }]]);
      await render({ job: job("sim-2", "failed", { test: { seed: 48213 } }), recorded: alone, onRunTest, testsNow: [{ ...top, seed: 5 }] });
      expect(card().querySelector(".run-number")!.textContent).toBe("Random number 48213The test uses the number 5 now. To try 48213 again, write it under Change the test…, More, The number.");
      await render({ job: job("sim-3", "succeeded", { test: { seed: 6 } }), recorded: alone, onRunTest, testsNow: [{ ...top, seed: "new" }] });
      expect(card().querySelector(".run-number")!.textContent).toBe("Random number 6");
    });
    it("the keyboard stays with the run when the button that repeats it goes away", async () => {
      const alone = { ...row(), parts: undefined } as unknown as ProjectResult, testsNow = [{ name: "counter_tb", top: "counter_tb", seed: "new" as const }], failed = job("sim-2", "failed", { test: { seed: 48213 } });
      const show = (more: Parameters<typeof render>[0]) => render({ recorded: alone, onRunTest: vi.fn(), testsNow, ...more });
      await show({ job: failed });
      const press = card().querySelector<HTMLButtonElement>(".run-number button")!;
      press.focus();
      await show({ job: failed, busy: true });
      expect(press.disabled).toBe(true);
      expect(document.activeElement).toBe(card().querySelector(".ro-run-head"));
      await show({ job: job("sim-3", "running", { test: { seed: 48213 } }) });
      expect(document.activeElement).toBe(card().querySelector(".ro-run-head"));
      (document.activeElement as HTMLElement).blur();
      await show({ job: failed }); // nobody is there, so nobody is brought back
      expect(document.activeElement).toBe(document.body);
    });
    it("has no list for a project with one test, and none for the digital checks", async () => {
      await render({ job: run("sim-1"), recorded: { ...row(), parts: undefined }, testList: list() });
      expect([host().querySelector(".tl"), button("Stop"), card().textContent!.includes("This session")]).toEqual([null, undefined, true]);
      expect(button("Simulate").disabled).toBe(false);
      await render({ job: run("sim-1"), recorded: { ...row(), kind: "digital_verification" } });
      expect(host().querySelector(".tl")).toBeNull();
    });
  });

  describe("which lines the test reaches", () => {
    const box = () => host().querySelector<HTMLInputElement>(".ro-actions .rl-box input"), project = "/p/p.nanomuck";
    const answer = { measured: true, changed: [], report: { schemaVersion: 1, tests: ["counter_tb"], why: null, nothingToCount: [], partly: [], files: [{ file: "src/counter.sv", lines: 5, reached: 4, never: [{ module: "counter", line: 15, last: 15 }], partly: [] }] } };
    const urls: string[] = [];
    beforeEach(() => { urls.length = 0; vi.stubGlobal("fetch", async (url: string) => { urls.push(url.replace(/^.*\/api\/v1/, "")); return new Response(JSON.stringify(answer)); }); });
    afterEach(() => vi.unstubAllGlobals());
    it("the box stands beside the start of digital tests only", async () => {
      const set = vi.fn(), measure = { on: true, set };
      await render({ measure });
      expect(box()!.checked).toBe(true);
      await act(async () => box()!.click());
      expect(set).toHaveBeenCalledExactlyOnceWith(false);
      await render({ measure: "Icarus cannot measure lines." });
      expect([box(), host().querySelector(".ro-actions")!.textContent!.includes("Icarus cannot measure lines.")]).toEqual([null, true]);
      for (const domain of ["analog", "layout"] as const) { await render({ domain, measure }); expect(box()).toBeNull(); }
      await render({}); expect(box()).toBeNull();
    });
    it("a run that measured says so while it runs, and names the lines when it has ended", async () => {
      const onPlace = vi.fn(), reachedIn = { project, stamp: {} };
      await render({ job: job("sim-1", "running", { runOptions: { measure: true } }), reachedIn, onPlace });
      expect(host().textContent).toContain("counting the lines that it reaches…");
      expect(urls).toEqual([]);
      await render({ job: job("sim-1", "succeeded", { runOptions: { measure: true } }), reachedIn, onPlace });
      await act(async () => new Promise(done => setTimeout(done, 5)));
      expect([urls, host().querySelector(".rl p")!.textContent]).toEqual([["/jobs/sim-1/reached"], "src/counter.sv: 4 of 5 lines reached"]);
      await act(async () => button("counter, line 15").click());
      expect(onPlace).toHaveBeenCalledExactlyOnceWith("src/counter.sv", 15);
      await render({ job: job("sim-2", "running"), reachedIn, onPlace });
      expect([host().querySelector(".rl"), host().textContent!.includes("counting the lines")]).toEqual([null, false]);
      await render({ job: job("sim-2", "succeeded"), reachedIn, onPlace });
      expect([urls.length, host().querySelector(".rl")]).toEqual([1, null]);
    });
    it("several tests have one list for all, asked for when one of them measured", async () => {
      const parts = (measured?: true) => ({ parts: [{ mode: "Main", label: "Main", detail: "", state: "passed", job: "sim-1", measured }, { mode: "Reset", label: "Reset", detail: "count is 3", state: "failed", job: "sim-2" }] });
      const recorded = (measured?: true) => ({ kind: "simulation", label: "RTL simulation", domain: "digital", state: "failed", detail: "1 of 2 tests failed: Reset.", current: true, ...parts(measured) }) as unknown as ProjectResult;
      const measure = { on: false, set: vi.fn() };
      await render({ recorded: recorded(), measure, reachedIn: { project, stamp: {} } });
      expect([urls, host().querySelectorAll(".tl .rl-box").length, host().querySelectorAll(".rl-box").length]).toEqual([[], 1, 1]);
      await render({ recorded: recorded(true), measure, reachedIn: { project, stamp: {} } });
      await act(async () => new Promise(done => setTimeout(done, 5)));
      expect(urls).toEqual(["/projects/reached?descriptorPath=%2Fp%2Fp.nanomuck"]);
      expect(host().querySelector(".rl strong")!.textContent).toBe("Lines the test counter_tb never reached");
    });
    it("a button that cannot be used looks like it, whichever way it is switched off", async () => {
      // @ts-expect-error Vitest supplies Node; the app itself has no Node types.
      const { readFileSync } = await import("node:fs");
      const css = readFileSync("src/components/workbench.css", "utf8") as string;
      expect(css).toMatch(/\.ro-panel \.ro-body button:is\(:disabled, \[aria-disabled="true"\]\) \{[^}]*opacity/);
    });
  });

  it("a layout check that passed offers the files for a chip, no other run does", async () => {
    const onBlockFiles = vi.fn(async () => ({ state: "made" as const, files: ["layout/ring.gds"], message: "3 files are made." }));
    const offer = () => [...host().querySelectorAll("button")].find(item => item.textContent === "Make block files (GDS, LEF, Verilog)");
    const check = job("layout-1", "succeeded", { kind: "layout_verification" });
    await render({ domain: "layout", job: check, onBlockFiles });
    await act(async () => { offer()!.click(); });
    expect(onBlockFiles).toHaveBeenCalledExactlyOnceWith(check, false);
    expect(host().textContent).toContain("3 files are made.");
    await render({ domain: "layout", job: job("layout-2", "failed"), onBlockFiles });
    expect(offer()).toBeUndefined();
    await render({ domain: "layout", layoutRun: "rc", job: check, onBlockFiles });
    expect(offer()).toBeUndefined();
    await render({ domain: "digital", job: check, onBlockFiles });
    expect(offer()).toBeUndefined();
  });

  it("says that a tool is asked for only while it is asked for", async () => {
    const head = () => host().querySelector(".ro-tool")!.textContent;
    await render({ tool: null });
    expect(head()).toBe("Checking Verilator…Asking the runtime which tool version is installed.");
    await render({ tool: null, unchecked: true });
    expect(head()).toBe("Verilator not checkedThe question had no answer.");
    await render({ unchecked: true }); // what is known counts
    expect(head()).toContain("Verilator ready");
  });

  it("says when the last recorded run cannot be loaded instead of waiting forever", async () => {
    vi.mocked(api.getJob).mockRejectedValue(new Error("Job not found"));
    const props = await render({ recorded: { kind: "simulation", label: "", state: "failed", detail: "", job: "sim-gone" } });
    expect(host().textContent).toContain("The last recorded run (sim-gone) could not be loaded.");
    expect(host().textContent).not.toContain("Loading the last recorded run");
    await act(async () => { button("Look for it in Results").click(); });
    expect(props.onResults).toHaveBeenCalledWith("sim-gone");
  });

  it("errorLines keeps the warning and drops 'Exiting due to'", () => {
    const warning = "%Warning-UNOPTFLAT: src/a.v:10:14: Circular", ends = "%Error: Exiting due to 1 warning(s)";
    expect(errorLines([warning, "      : ... note", ends])).toEqual([warning]);
    expect(errorLines([warning, "%Error: src/a.v:3:1: syntax error", "%Error: Exiting due to 1 error(s)"])).toEqual(["%Error: src/a.v:3:1: syntax error"]);
    expect(errorLines(["fine", "warning: only words"])).toEqual([]);
    // ngspice prints some lines twice.
    expect(errorLines(["Error: no such vector", "Error: no such vector", "Error: aborted", "Error: no such vector"])).toEqual(["Error: no such vector", "Error: aborted", "Error: no such vector"]);
  });

  it("finds error lines and orders outputs", () => {
    expect(errorLines(["ok", "%Error: x", "ERROR: y", "fine"])).toEqual(["%Error: x", "ERROR: y"]);
    // $fatal of a testbench: its message is in the first of the two lines, the second only says where the run stopped.
    const fatal = "[55000] %Fatal: counter_tb.sv:22: Assertion failed in counter_tb: count mismatch at cycle 5: got 4";
    expect(errorLines([fatal, "%Error: tb/counter_tb.sv:22: Verilog $stop"])).toEqual([fatal, "%Error: tb/counter_tb.sv:22: Verilog $stop"]);
    expect(orderOutputs([{ name: "a.log", path: "a", mediaType: "" }, { name: "w.vcd", path: "w", mediaType: "" }]).map(item => item.name)).toEqual(["w.vcd", "a.log"]);
  });
});
