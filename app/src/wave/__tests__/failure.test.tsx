// @vitest-environment jsdom
/**
 * "Open waveform at failure" (docs/WAVEFORM_V2.md INT-02, INT-05, S-FAIL step 1) and what an analog run brings to its
 * document (PER-01, AXS-05, AXS-09): the events route's answer is checked, a time is never guessed, the action shows only
 * for a failed simulation the service can explain, and results that share a file name keep views of their own.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import { ProblemsDock } from "../../components/ProblemsDock";
import type { Job, Problem, ProjectRun } from "../../types";
import { failureFocus, failureOf, failureTrace } from "../integration/failure";
import { FailureAction } from "../integration/FailureAction";
import { analogRunProps, runViewKey } from "../integration/projectStore";

const job = (extra: Partial<Job> = {}): Job => ({
  id: "sim-1", kind: "simulation", status: "failed", projectRoot: "C:/p", projectName: "p",
  artifacts: [{ name: "wave.vcd", path: ".wafersmith/runs/sim-1/wave.vcd", mediaType: "application/vnd.vcd" }], ...extra,
}) as Job;

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(async () => { await act(async () => root?.unmount()); host?.remove(); root = null; host = null; vi.restoreAllMocks(); });
async function render(of: Job, onOpen = vi.fn()) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => { root!.render(<FailureAction job={of} onOpen={onOpen} />); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  return { host, onOpen };
}

describe("failure events", () => {
  it("W6-A7 turns a failure with a time into a focus request, and never guesses a time", () => {
    const failure = failureOf({ failure: { time: { value: "1230", unit: "ns", source: "message" }, message: "count is wrong", signals: ["TOP.tb.count"] } })!;
    expect(failureFocus("sim-1", failure)).toEqual({
      id: "failure:sim-1:1230", time: { value: "1230", unit: "ns" }, flag: "Failure", rows: ["TOP.tb.count"],
      banner: "Failed at 1,230 ns: count is wrong (time from message)",
    });
    const none = failureFocus("sim-1", failureOf({ message: "Aborting..." })!);
    expect(none).toMatchObject({ time: "end", banner: "No failure time in the log: Aborting..." });
    expect(none.rows).toBeUndefined();
    // An aborted run without a time: the document fills in the last time of its trace (adapter.test.tsx).
    expect(failureFocus("sim-1", failureOf({ message: "Aborting...", aborted: true })!)).toMatchObject({ time: "end", banner: "Run stopped at {time}" });
    expect(failureOf({ message: "x", aborted: "yes" })!.aborted).toBeUndefined();
    expect(failureFocus("sim-1", failureOf({ message: "x", aborted: true, time: { value: "5", unit: "ns" } })!).banner).toBe("Failed at 5 ns: x");
    expect(failureOf({ message: "x", time: { value: "12", unit: "parsecs" } })!.time).toBeNull();
    expect(failureOf({ message: "x", time: { value: "1e9" } })!.time).toBeNull();
    for (const body of [null, "text", [], {}, { failure: null }, { message: 4 }]) expect(failureOf(body)).toBeNull();
    expect(failureTrace(job({ artifacts: [...job().artifacts, { name: "counterexample.vcd", path: "c.vcd", mediaType: "" }] }))!.name).toBe("counterexample.vcd");
  });

  it("W6-A7 offers Open waveform at failure only for a failed simulation the service can explain", async () => {
    const events = vi.spyOn(api, "simEvents").mockResolvedValue({ time: { value: "40", unit: "ns" }, message: "assert failed" });
    const shown = await render(job());
    const button = shown.host.querySelector("button")!;
    expect(button.textContent).toBe("Open waveform at failure");
    await act(async () => { button.click(); });
    expect(shown.onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: "sim-1" }), expect.objectContaining({ name: "wave.vcd" }), expect.objectContaining({ time: { value: "40", unit: "ns" } }));
    // Choosing it again is a new request, or the viewer would do nothing after the banner was dismissed.
    await act(async () => shown.host.querySelector("button")!.click());
    const ids = shown.onOpen.mock.calls.map((call) => (call[2] as { id: string }).id);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    await act(async () => root!.unmount());
    root = null;
    host!.remove();
    events.mockClear();
    expect((await render(job({ status: "succeeded" }))).host.textContent).toBe("");
    expect(events).not.toHaveBeenCalled();
    await act(async () => root!.unmount());
    root = null;
    host!.remove();
    events.mockRejectedValue(new Error("404 Not Found"));
    expect((await render(job({ id: "sim-2" }))).host.textContent).toBe("");
  });
});

describe("the failure action in the Problems panel", () => {
  it("W6-A7 offers Open waveform at failure once beside the findings of a failed simulation run, and reads no other run", async () => {
    const read = vi.spyOn(api, "getJob").mockResolvedValue(job());
    vi.spyOn(api, "simEvents").mockResolvedValue({ message: "assert failed", time: { value: "40", unit: "ns" } });
    const problems = [["p1", "sim-1"], ["p2", "sim-1"], ["p3", "asic-1"], ["p4", "sim-0"]].map(([id, of]) => ({ id, job: of, severity: "error", source: "simulation", message: `finding ${id}` }) as unknown as Problem);
    const runs = [["sim-1", "simulation", "failed"], ["asic-1", "asic_flow", "failed"], ["sim-0", "simulation", "succeeded"]].map(([id, kind, status]) => ({ id, kind, status, label: id }) as unknown as ProjectRun);
    const onOpen = vi.fn(), idle = () => undefined;
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => { root!.render(<ProblemsDock tab="problems" problems={problems} runs={runs} height={300} onOpenFailure={onOpen} onTab={idle} onAction={idle} onWaive={async () => undefined} onRemoveWaiver={async () => undefined} onOpenRun={idle} onCancelRun={idle} onClose={idle} onResizeStart={idle} />); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    const buttons = [...host.querySelectorAll("button")].filter((button) => button.textContent === "Open waveform at failure");
    expect(buttons).toHaveLength(1);
    expect(buttons[0]!.closest("li")!.textContent).toContain("finding p1");
    expect(read.mock.calls.map(([id]) => id)).toEqual(["sim-1"]);
    await act(async () => { buttons[0]!.click(); });
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: "sim-1" }), expect.objectContaining({ name: "wave.vcd" }), expect.objectContaining({ banner: "Failed at 40 ns: assert failed" }));
  });
});

describe("what an analog run brings", () => {
  const artifact = (path: string, mediaType = "text/csv") => ({ name: path.split("/").at(-1)!, path: `.wafersmith/runs/a-1/${path}`, mediaType });
  const run = { id: "a-1", kind: "analog_simulation" as const, artifacts: [artifact("waveforms.csv"), artifact("phase.csv"), artifact("pvt/ff-125C-1.6V.csv"), artifact("measurements.csv")] };

  it("W6-A4 keys a run's views inside the run, with the run's analysis kind, and offers the corner files", () => {
    const props = analogRunProps(run, run.artifacts[0]!.path);
    expect(props.viewPath).toBe("waveforms.csv");
    expect(props.analysis).toBe("auto");
    expect(props.companions.map((c) => [c.name, c.src?.key])).toEqual([["phase.csv", "phase.csv"]]);
    expect(props.overlayCandidates.map((c) => c.src)).toEqual([expect.objectContaining({ key: "pvt/ff-125C-1.6V.csv" })]);
    expect(analogRunProps({ ...run, kind: "post_layout_simulation" }, run.artifacts[0]!.path).analysis).toBe("postlayout");
    expect(analogRunProps({ ...run, kind: "monte_carlo" }, run.artifacts[0]!.path).analysis).toBe("mc");
    expect(runViewKey({ id: "a-1", kind: "post_layout_simulation" }, run.artifacts[0]!.path)).toBe("waveforms.csv#postlayout");
  });
});
