// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Job } from "../types";
import { FlowPanel } from "./FlowPanel";
import { MemoryWarning, memoryWarning } from "./MemoryWarning";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const SHORT = "[nanomuck] Memory is short: Linux uses 13.2 of 17.6 GB, and only 7.6 GB of that are real memory. The rest lies on the disk, so everything gets slow. The step that began last is OpenROAD.RepairDesignPostGPL.";
const FULL = "[nanomuck] Memory is almost used up: Linux uses 16.9 of 17.6 GB. When nothing is left, Linux ends the step and the build fails.";
const SILENT = "[nanomuck] Memory is not known: Linux has not answered for 35 s. Before that it used 6.0 of 17.6 GB.";
const FREE = "[nanomuck] Memory is free again: Linux uses 5.1 of 17.6 GB.";
const build = (id: string, logs: string[], status = "running") => ({ id, status, logs, projectName: "CORDIC" }) as unknown as Job;
let host: HTMLDivElement, root: Root;
beforeEach(() => { host = document.body.appendChild(document.createElement("div")); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });
const show = (job: Job | null, onStop = vi.fn()) => { act(() => root.render(<MemoryWarning job={job} onStop={onStop} />)); return onStop; };
const button = (name: string) => [...host.querySelectorAll("button")].find(item => item.textContent === name)!;

it("takes the last word about the memory, while the build runs", () => {
  expect(memoryWarning(build("a", ["x", SHORT, "y", "z"]))).toEqual({ state: "short", text: SHORT.slice("[nanomuck] Memory is short: ".length) });
  expect(memoryWarning(build("a", [SHORT, FULL, "y"]))?.state).toBe("almost used up");
  expect(memoryWarning(build("a", [SHORT, SILENT]))?.state).toBe("not known");
  expect(memoryWarning(build("a", [SHORT, FREE, "y"]))).toBeNull();
  expect(memoryWarning(build("a", ["the tool says: [nanomuck] Memory is short: no"]))).toBeNull();
  expect(memoryWarning(build("a", [SHORT], "failed"))).toBeNull();
  expect(memoryWarning(null)).toBeNull();
});

it("says what happens and stops the build only when a person asks for it", () => {
  const stop = show(build("asic-1", [SHORT]));
  expect(host.querySelector("[role=alert]")!.textContent).toContain("The memory for this build is short. Linux uses 13.2 of 17.6 GB");
  expect(host.textContent).toContain("The step that began last is OpenROAD.RepairDesignPostGPL.");
  expect(stop).not.toHaveBeenCalled();
  act(() => button("Stop the build").click());
  expect(stop.mock.calls).toEqual([["asic-1"]]);
});

it("Let it go on closes it for this build until the memory is almost used up", () => {
  show(build("asic-2", [SHORT]));
  act(() => button("Let it go on").click());
  expect(host.textContent).toBe("");
  show(build("asic-2", [SHORT, SHORT]));
  expect(host.textContent).toBe("");
  show(build("asic-2", [SHORT, FULL]));
  expect(host.textContent).toContain("almost used up");
  act(() => button("Let it go on").click());
  expect(host.textContent).toBe("");
  show(build("asic-2", [SHORT, FULL, SHORT])); // better again: no new question
  expect(host.textContent).toBe("");
  show(build("asic-3", [FULL]));
  act(() => button("Let it go on").click());
  show(build("asic-3", [FULL, SHORT]));
  expect(host.textContent).toBe("");
  show(build("asic-4", [SHORT])); // the next build asks again
  expect(host.textContent).toContain("is short");
});

it("stands in the panel of the build, above its stop button, as long as it is so", () => {
  const panel = (logs: string[]) => act(() => root.render(<FlowPanel tool={null} busy={false} onRun={vi.fn()} onCancel={vi.fn()} onApplyConstraints={vi.fn()} onOpenOutput={vi.fn()} onOpenNative={vi.fn()}
    asic={{ flow: "librelane", pdk: "sky130A", scl: "sky130_fd_sc_hd", clock: { port: "clk", periodNs: 10 } }} job={{ ...build("asic-5", logs), progress: 0, createdAt: new Date().toISOString(), stages: [], artifacts: [] } as unknown as Job} />));
  panel(["x", SILENT]);
  const said = host.querySelector(".flow-error")!;
  expect(said.textContent).toBe("Memory is not knownLinux has not answered for 35 s. Before that it used 6.0 of 17.6 GB.");
  expect(said.nextElementSibling!.textContent).toBe(" Stop flow");
  panel(["x", SILENT, FREE]);
  expect(host.querySelector(".flow-error")).toBeNull();
});

it("a build in line says what it waits for and can be started or taken out", () => {
  const WAITS = "[nanomuck] Waits until the build of CORDIC has ended. Then it starts by itself, with your files as they are at that moment.";
  const start = vi.fn(), cancel = vi.fn();
  const panel = (status: string, logs: string[], onStartNow?: typeof start) => act(() => root.render(<FlowPanel tool={null} busy={false} onRun={vi.fn()} onCancel={cancel} onStartNow={onStartNow} onApplyConstraints={vi.fn()} onOpenOutput={vi.fn()} onOpenNative={vi.fn()}
    asic={{ flow: "librelane", pdk: "sky130A", scl: "sky130_fd_sc_hd", clock: { port: "clk", periodNs: 10 } }} job={{ ...build("asic-6", logs, status), progress: 0, createdAt: new Date().toISOString(), startedAt: null, stages: [], artifacts: [] } as unknown as Job} />));
  panel("queued", ["[nanomuck] Waits until the builds of Dice and CORDIC have ended.", WAITS], start);
  const said = host.querySelector(".flow-now")!;
  expect(said.textContent).toContain("Waits in lineWaits until the build of CORDIC has ended. Then it starts by itself, with your files as they are at that moment.");
  expect(host.textContent).not.toContain("Starting…");
  expect(host.textContent).toContain("Two builds at once can need more memory than Linux has.");
  act(() => button("Start now").click());
  expect(start.mock.calls).toEqual([["asic-6"]]);
  act(() => button(" Take it out of the line").click());
  expect(cancel).toHaveBeenCalledTimes(1);
  panel("queued", [WAITS]); // a window that cannot start it only says what happens
  expect(button("Start now")).toBeUndefined();
  panel("running", [WAITS, "x"], start);
  expect(host.textContent).not.toContain("Waits in line");
  expect(host.textContent).toContain("Starting…");
  expect(button("Start now")).toBeUndefined();
});

it("a build in line shows the memory of the build that runs, and stops nothing", () => {
  const WAITS = "[nanomuck] Waits until the build of Dice has ended. Then it starts by itself.";
  const other = (line: string) => line.replace("[nanomuck] ", "[nanomuck] The build of Dice runs. ");
  expect(memoryWarning(build("b", [WAITS, other(SHORT)], "queued"))).toEqual({ state: "short", build: "Dice", text: SHORT.slice("[nanomuck] Memory is short: ".length) });
  expect(memoryWarning(build("b", [WAITS, other(SHORT), other(FREE)], "queued"))).toBeNull();
  expect(memoryWarning(build("b", [WAITS, other(SHORT), WAITS], "queued"))).toBeNull(); // that build has ended
  expect(memoryWarning(build("b", [WAITS, other(FULL), "x"]))).toBeNull(); // now it runs itself: this was not its own memory
  const stop = show(build("asic-8", [WAITS, other(FULL)], "queued"));
  expect(host.querySelector("[role=alert]")!.textContent).toContain("The memory for the build of Dice is almost used up. Linux uses 16.9 of 17.6 GB.");
  expect(host.textContent).toContain("Your build waits for it. Nothing is stopped by itself. To stop that build: in its project, Problems & run history, History, Cancel in its row.");
  expect(button("Stop the build")).toBeUndefined();
  act(() => button("Let it go on").click());
  expect(host.textContent).toBe("");
  expect(stop).not.toHaveBeenCalled();
  show(build("asic-8", [WAITS, other(FULL), FULL])); // its own memory is asked about anew
  expect(host.textContent).toContain("The memory for this build is almost used up.");
  act(() => root.render(<FlowPanel tool={null} busy={false} onRun={vi.fn()} onCancel={vi.fn()} onStartNow={vi.fn()} onApplyConstraints={vi.fn()} onOpenOutput={vi.fn()} onOpenNative={vi.fn()}
    asic={{ flow: "librelane", pdk: "sky130A", scl: "sky130_fd_sc_hd", clock: { port: "clk", periodNs: 10 } }} job={{ ...build("asic-8", [WAITS, other(SILENT)], "queued"), progress: 0, createdAt: new Date().toISOString(), startedAt: null, stages: [], artifacts: [] } as unknown as Job} />));
  expect(host.querySelector(".flow-error")!.textContent).toBe("Memory is not knownThe build of Dice runs. Linux has not answered for 35 s. Before that it used 6.0 of 17.6 GB.");
  expect(host.querySelector(".flow-now")!.textContent).toContain("Waits in line");
});

it("a build that was told to stop says what still happens, and offers no second stop", () => {
  const TOLD = [SHORT, "runs/asic-7/70-magic-drc/x", "[nanomuck] Cancellation requested", "[nanomuck] Stopping. The finished steps are being copied to the project."];
  show(build("asic-7", TOLD));
  expect(host.textContent).toBe("");
  const cancel = vi.fn();
  act(() => root.render(<FlowPanel tool={null} busy={false} onRun={vi.fn()} onCancel={cancel} onApplyConstraints={vi.fn()} onOpenOutput={vi.fn()} onOpenNative={vi.fn()}
    asic={{ flow: "librelane", pdk: "sky130A", scl: "sky130_fd_sc_hd", clock: { port: "clk", periodNs: 10 } }} job={{ ...build("asic-7", TOLD), progress: 0, createdAt: new Date().toISOString(), stages: [], artifacts: [] } as unknown as Job} />));
  expect(host.querySelector(".flow-now")!.textContent).toBe("StoppingThe finished steps are being copied into the project. This can take some minutes.");
  expect(host.textContent).not.toContain("Step 70");
  expect(host.querySelector(".flow-error")).toBeNull();
  expect(button(" Stopping…").disabled).toBe(true);
  expect(button(" Stop flow")).toBeUndefined();
});

it("a build whose last step has ended says what it checks now and for how long", () => {
  const since = new Date(Date.now() - 4 * 60_000).toISOString().replace(/\.\d+Z$/, "Z");
  const LOGS = ["'runs/asic-7/80-misc-reportmanufacturability/x'", `[nanomuck] Now: checking 2 Magic finding(s) at pad cells again on the real layout. This can take several minutes. Since ${since}.`];
  act(() => root.render(<FlowPanel tool={null} busy={false} onRun={vi.fn()} onCancel={vi.fn()} onApplyConstraints={vi.fn()} onOpenOutput={vi.fn()} onOpenNative={vi.fn()}
    asic={{ flow: "librelane", pdk: "sky130A", scl: "sky130_fd_sc_hd", clock: { port: "clk", periodNs: 10 } }} job={{ ...build("asic-7", LOGS), progress: 0, createdAt: new Date().toISOString(), startedAt: new Date(Date.now() - 65 * 60_000).toISOString(), stages: [], artifacts: [] } as unknown as Job} />));
  expect([...host.querySelectorAll(".flow-now")].map(item => item.textContent)).toEqual([
    "Now: checking 2 Magic finding(s) at pad cells again on the real layout. This can take several minutes.for 4 min", "Last checksrunning for 1 h 05 min"]);
});

it("does not come to the front for a Linux that only does not answer", () => {
  show(build("asic-4", [SILENT]));
  expect(host.textContent).toBe("");
});
