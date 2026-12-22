// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TimingPaths, slackWords, type Timing } from "./TimingPaths";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const step = ".nanomuck/runs/asic-9/design/runs/asic-9/55-openroad-stapostpnr";
const slow = { startpoint: "rst_n (input port clocked by clk)", endpoint: "_1536_ (rising edge-triggered flip-flop clocked by clk)", line: 7, slackNs: 11.987968, nets: ["rst_n", "net3"] };
const fast = { startpoint: "_1455_ (rising edge)", endpoint: "_1456_ (rising edge)", line: 9, slackNs: 0.114317, nets: ["a"] };
const answer = (over: Partial<Timing> = {}): Timing => ({
  reports: [
    { path: `${step}/nom_slow_1p08V_125C/max.rpt`, jobId: "asic-9", current: true, sha256: "0", database: "final/odb/chip.odb", paths: [slow], corner: "nom_slow_1p08V_125C", kind: "setup", slackNs: 11.987968 },
    { path: `${step}/nom_fast_1p32V_m40C/min.rpt`, jobId: "asic-9", current: true, sha256: "1", database: "final/odb/chip.odb", paths: [fast], corner: "nom_fast_1p32V_m40C", kind: "hold", slackNs: 0.114317 },
  ],
  truncated: false, cut: [], build: { id: "asic-9", createdAt: "2026-12-22T05:49:49Z", current: true, accepted: true, newest: true, final: true },
  worst: { setup: { ...slow, report: `${step}/nom_slow_1p08V_125C/max.rpt`, corner: "nom_slow_1p08V_125C" }, hold: { ...fast, report: `${step}/nom_fast_1p32V_m40C/min.rpt`, corner: "nom_fast_1p32V_m40C" } },
  ...over,
});

let root: Root;
const onSource = vi.fn(), onTimingNative = vi.fn(), scrolled = vi.fn();
const text = () => document.body.textContent!.replace(/\s+/g, " ");
const buttons = (name: string) => [...document.querySelectorAll("button")].filter(one => one.textContent === name);
const show = (timing: Timing) => act(async () => { root.render(<TimingPaths timing={timing} onSource={onSource} onTimingNative={onTimingNative} />); });
beforeEach(() => { root = createRoot(document.body.appendChild(document.createElement("div"))); Element.prototype.scrollIntoView = scrolled; });
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.clearAllMocks(); });

it("names the slowest path in one sentence before any file, and brings it into sight", async () => {
  await show(answer());
  expect(text()).toContain("Slowest path of the last build: rst_n to _1536_. 11.99 ns spare (hot and slow, 125 °C, 1.08 V, typical wires).");
  expect(text()).toContain("Fastest path: _1455_ to _1456_. 0.11 ns spare");
  expect(text().indexOf("Slowest path of the last build")).toBeLessThan(text().indexOf("More reports (2)"));
  expect(text()).not.toContain(".rpt");
  expect(scrolled).toHaveBeenCalledTimes(1);
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Timing paths of the last build");
  await act(async () => buttons("Show in the layout")[0]!.click());
  expect(onTimingNative).toHaveBeenCalledWith("final/odb/chip.odb", "", ["rst_n", "net3"]);
  await act(async () => buttons("Open the report")[1]!.click());
  expect(onSource).toHaveBeenCalledWith(`${step}/nom_fast_1p32V_m40C/min.rpt`, 9);
});

it("says how much a signal misses, and that a path of changed sources cannot be shown", async () => {
  const worst = answer().worst!;
  await show(answer({ build: { ...answer().build!, current: false }, worst: { setup: { ...worst.setup!, slackNs: -2.4 }, hold: { ...worst.hold!, slackNs: -0.004 } } }));
  expect(text()).toContain("2.40 ns too late");
  expect(text()).toContain("under 0.01 ns too early");
  expect(text()).toContain("its rules do not judge every case that was timed");
  expect(text()).toContain("The sources changed since this build. Build again");
  expect(buttons("Show in the layout").every(one => one.disabled)).toBe(true);
  expect(slackWords(0, "setup")).toBe("0.00 ns spare");
});

it("says that a build was stopped or failed, and whether its timing was finished", async () => {
  const build = answer().build!;
  await show(answer({ build: { ...build, status: "cancelled", accepted: null } }));
  expect(text()).toContain("This build was stopped. The timing of its wires was finished before that, so these times are complete.");
  await show(answer({ build: { ...build, status: "failed", accepted: false } }));
  expect(text()).toContain("This build failed. The timing of its wires was finished before that");
  await show(answer({ build: { ...build, status: "cancelled", accepted: null, final: false } }));
  expect(text()).toContain("This build was stopped. These times are an estimate from before the layout");
  expect(text()).not.toContain("so these times are complete");
  await show(answer({ build: { ...build, status: "succeeded" } }));
  expect(text()).not.toMatch(/This build (was stopped|failed)/);
});

it("says what changed since the build, not always the sources", async () => {
  const build = { ...answer().build!, current: false };
  await show(answer({ build: { ...build, changed: "settings" }, reports: answer().reports.map(report => ({ ...report, current: false })) }));
  expect(text()).toContain("The settings changed since this build. Build again to see the new times.");
  expect(buttons("Show in the layout")[0]!.title).toBe("The settings changed since this build. Build again to see the path in the layout.");
  expect(text()).not.toContain("sources changed");
  await show(answer({ build: { ...build, changed: "unknown" } }));
  expect(text()).toContain("This build does not say which settings it was made with. Build again");
  await show(answer({ build: { ...build, changed: "files" } }));
  expect(text()).toContain("The sources changed since this build. Build again");
});

it("does not call an older or an early time the last word", async () => {
  await show(answer({ build: { ...answer().build!, newest: false } }));
  expect(text()).toContain("Slowest path of the last build with timing after layout: rst_n");
  await show(answer({ build: { ...answer().build!, final: false } }));
  expect(text()).toContain("These times are an estimate from before the layout");
  await show(answer({ build: { ...answer().build!, newest: false, final: false } }));
  expect(text()).toContain("Slowest path of the last build with times: rst_n");
});

it("names a report that was too large to read, and works with a service that sends the list alone", async () => {
  await show(answer({ cut: [`${step}/nom_slow_1p08V_125C/max.rpt`, `${step}/max_ss/max.rpt`] }));
  expect(text()).toContain(`1 report is too large to read here, so a worse path may stand there: ${step}/max_ss/max.rpt`);
  const { reports, truncated } = answer();
  await show({ reports: reports.map(({ path, jobId, current, sha256, paths }) => ({ path, jobId, current, sha256, paths })), truncated });
  expect(text()).toContain("max.rpt");
  expect(text()).not.toContain("Slowest path");
  await show({ reports: [], truncated: false });
  expect(text()).toContain("No timing paths found. Run Build ASIC first");
});
