// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Job, Problem } from "../types";
import { EarlyFinding } from "./EarlyFinding";
import { FlowPanel } from "./FlowPanel";

const row = (job: string, check = "hold"): Problem => ({
  id: `early-${job}-${check}`, source: "build", severity: "error", job, check, action: "run.steps",
  message: "Hold timing has failed already: 9 pins change too early for the clock, worst bidir_PAD[2] by 2.447 ns (Worst hold slack -2.447 ns at nom_ff_n40C_1v95, checked corners: *). The build goes on with the other checks.",
});
let host: HTMLDivElement, root: Root;
beforeEach(() => { host = document.body.appendChild(document.createElement("div")); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });
const show = (problems: Problem[], id = "asic-1", onStop = vi.fn(), status = "running") => {
  act(() => root.render(<EarlyFinding problems={problems} runs={[{ id: "sim-1", status: "running" }, { id, status }]} onStop={onStop} />));
  return onStop;
};
const button = (name: string) => [...host.querySelectorAll("button")].find(item => item.textContent === name)!;

it("says once in short words that the running build cannot pass", () => {
  show([row("asic-1")]);
  expect(host.querySelector("[role=alert]")!.textContent).toContain("This build cannot pass any more. Hold timing has failed already: 9 pins change too early for the clock, worst bidir_PAD[2] by 2.447 ns.");
  expect(host.textContent).not.toContain("Worst hold slack");
  expect(host.textContent).toContain("Stop now: the finished steps are kept, but this build gives no verdict.");
});

it("Stop now stops the build", () => {
  const stop = show([row("asic-2")], "asic-2");
  act(() => button("Stop now").click());
  expect(stop.mock.calls).toEqual([["asic-2"]]);
});

it("Go on closes it for this build, also when the message is drawn anew", () => {
  const stop = show([row("asic-3"), row("asic-3", "setup")], "asic-3");
  act(() => button("Go on").click());
  expect(host.textContent).toBe("");
  act(() => root.unmount());
  root = createRoot(host);
  show([row("asic-3")], "asic-3");
  expect(host.textContent).toBe("");
  expect(stop).not.toHaveBeenCalled();
  show([row("asic-4")], "asic-4"); // the next build asks again
  expect(host.textContent).toContain("cannot pass");
});

it("asks for one build at a time when two run", () => {
  const stop = vi.fn();
  act(() => root.render(<EarlyFinding problems={[row("asic-8"), row("asic-7")]} runs={[{ id: "asic-7", status: "running" }, { id: "asic-8", status: "running" }]} onStop={stop} />));
  expect(host.querySelectorAll("[role=alert]")).toHaveLength(1);
  act(() => button("Go on").click());
  act(() => button("Stop now").click());
  expect(stop.mock.calls).toEqual([["asic-8"]]);
});

it("stays in the panel of the build after Go on, and its stage is not called a success", () => {
  const stages = [["placement", "success"], ["sta", "success"], ["drc_lvs", "running"]].map(([id, status]) => ({ id, label: id, status, startedAt: "2026-12-22T05:00:00Z", completedAt: null }));
  const panel = (problems: Problem[], status = "running") => act(() => root.render(<FlowPanel tool={null} busy={false} onRun={vi.fn()} onCancel={vi.fn()} onApplyConstraints={vi.fn()} onOpenOutput={vi.fn()} onOpenNative={vi.fn()} problems={problems}
    asic={{ flow: "librelane", pdk: "sky130A", scl: "sky130_fd_sc_hd", clock: { port: "clk", periodNs: 10 } }} job={{ id: "asic-9", status, logs: [], progress: 0, createdAt: "2026-12-22T05:00:00Z", startedAt: null, stages, artifacts: [] } as unknown as Job} />));
  const shown = () => [...host.querySelectorAll(".flow-stage")].map(item => item.className.split(" ")[1]);
  panel([row("asic-9")]);
  expect(host.querySelector(".flow-error")!.textContent).toBe("This build cannot pass any moreHold timing has failed already: 9 pins change too early for the clock, worst bidir_PAD[2] by 2.447 ns.");
  expect(shown()).toEqual(["success", "failed", "running"]);
  panel([row("asic-8")]); // the fault of another build
  expect(host.querySelector(".flow-error")).toBeNull();
  expect(shown()).toEqual(["success", "success", "running"]);
  panel([{ ...row("asic-9"), message: "Hold timing had failed when this build was stopped: 9 pins change too early for the clock (Worst hold slack -2.447 ns, checked corners: *)." }], "cancelled");
  expect(host.querySelector(".flow-error")!.textContent).toBe("This build could not have passedHold timing had failed when this build was stopped: 9 pins change too early for the clock.");
  expect(shown()).toEqual(["success", "failed", "running"]);
  panel([row("asic-9")], "succeeded"); // an old row: the end has its own list of checks
  expect(host.querySelector(".flow-error")).toBeNull();
});

it("asks nothing more once the build was told to stop, and nothing about a stopped one", () => {
  const draw = (run: { id: string; status: string; stopping?: boolean }) => act(() => root.render(<EarlyFinding problems={[row("asic-10")]} runs={[run]} onStop={vi.fn()} />));
  draw({ id: "asic-10", status: "running" });
  expect(host.textContent).toContain("cannot pass");
  draw({ id: "asic-10", status: "running", stopping: true });
  expect(host.textContent).toBe("");
  draw({ id: "asic-10", status: "cancelled" });
  expect(host.textContent).toBe("");
});

it("is silent without a fault, for another build and when the build has ended", () => {
  show([{ ...row("asic-5"), id: "build-asic-5-hold" }], "asic-5");
  expect(host.textContent).toBe("");
  show([row("asic-6")], "asic-5");
  expect(host.textContent).toBe("");
  show([row("asic-5")], "asic-5", vi.fn(), "failed");
  expect(host.textContent).toBe("");
});
