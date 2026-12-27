// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { slackWords } from "./CornerTable";
import { TimingPaths, type Timing } from "./TimingPaths";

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

it("says the ends of the path in the names of the source, where they are known", async () => {
  const known = answer();
  known.worst!.setup = { ...known.worst!.setup!, from: "the register one.w_im[12]", to: "the register one.ii[30]" };
  await show(known);
  expect(text()).toContain("Slowest path of the last build: the register one.w_im[12] to the register one.ii[30]. 11.99 ns spare");
  expect(text()).toContain("Fastest path: _1455_ to _1456_.");
});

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

const early = (over: Partial<NonNullable<Timing["build"]>> = {}): NonNullable<Timing["check"]> => {
  const { reports, worst, truncated } = answer();
  return { reports, truncated, cut: [], worst: { setup: { ...worst!.setup!, slackNs: -6.948 }, hold: { ...worst!.hold!, slackNs: -0.12 } }, build: { id: "asic-10", createdAt: "2026-12-23T10:00:00Z", status: "succeeded", current: true, accepted: null, newest: true, final: false, phase: "pre", ...over } };
};
const slowCase = { corner: "nom_ss_100C_1v60", words: "hot and slow, 100 °C, 1.6 V", slackNs: -2.897, periodNs: 10, needsNs: 12.9, needsMHz: 77, strategy: null, clock: { periodNs: 10, source: "settings" as const, file: null, line: null } };

it("shows the paths of a check before the layout, and what is not in them", async () => {
  await show({ reports: [], truncated: false, cut: [], build: null, worst: { setup: null, hold: null }, check: early() });
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Timing paths before layout");
  expect(text()).toContain("Slowest path before layout: rst_n to _1536_. 6.95 ns too late");
  expect(text()).toContain("These times are an estimate and do not replace a build. The wires are not in them yet");
  expect(text()).toContain("A fastest path that is too early is usual here");
  expect(text()).not.toContain("No timing paths found");
  await show({ reports: [], truncated: false, cut: [], build: null, worst: { setup: null, hold: null }, check: early({ current: false, changed: "files" }) });
  expect(text()).toContain("The sources changed since this timing check. Check the timing again to see the new times.");
  await show({ reports: [], truncated: false, check: early({ phase: "post" }) });
  expect(text()).toContain("Timing of a part of a build");
  expect(text()).not.toContain("The wires are not in them yet");
});

it("says first that the newest check has no times, and folds the older ones with their date", async () => {
  const none = { reports: [], truncated: false, cut: [], build: null, worst: { setup: null, hold: null } };
  await show({ ...none, check: early({ newest: false, current: false, changed: "settings" }) });
  expect(text()).toContain("The newest timing check has no times. It timed no path, or it did not finish.");
  expect(text()).toContain("Is the clock in the settings, or in the timing file, an input of your design?");
  const old = [...document.querySelectorAll("details")].find(one => one.querySelector("summary")!.textContent!.startsWith("Times of an older check"))!;
  expect(old.open).toBe(false);
  expect(old.querySelector("summary time")).not.toBeNull();
  expect(old.textContent).toContain("Slowest path before layout: rst_n to _1536_");
  expect(old.textContent).toContain("The settings changed since this timing check.");
  expect(text()).not.toContain("Check the timing again");
  expect(text().indexOf("The newest timing check has no times")).toBeLessThan(text().indexOf("Slowest path before layout"));
  // The times of the newest check stand open, as before.
  await show({ ...none, check: early() });
  expect(text()).not.toContain("has no times");
  expect([...document.querySelectorAll("summary")].some(one => one.textContent!.startsWith("Times of an older check"))).toBe(false);
});

it("never puts an estimate in the place of a build of the same state", async () => {
  const order = () => ["Slowest path of the last build:", "Slowest path before layout:"].map(words => text().indexOf(words));
  await show(answer({ check: early() }));
  let [build, check] = order();
  expect(build).toBeGreaterThan(-1); expect(check).toBeGreaterThan(build!);
  await show(answer({ build: { ...answer().build!, current: false, changed: "files" }, check: early() }));
  [build, check] = order();
  expect(check).toBeGreaterThan(-1); expect(build).toBeGreaterThan(check!); // the build is about an older design, and still there
});

it("names the ways out when the accepted chip is too slow in one case", async () => {
  const worst = answer().worst!;
  await show(answer({ slow: slowCase, worst: { ...worst, setup: { ...worst.setup!, slackNs: -2.897 } } }));
  expect(text()).toContain("The chip is too slow in one case: hot and slow");
  expect(text()).not.toContain("its rules do not judge every case that was timed"); // said once
  await act(async () => buttons("Show slowest path")[0]!.click());
  expect(onSource).toHaveBeenCalledWith(`${step}/nom_slow_1p08V_125C/max.rpt`, 7);
});

it("the ways out stand directly below the slowest path, before the table of the cases and the list of wires", async () => {
  const worst = answer().worst!, none = { count: 0, value: null, limit: null, slack: null, pin: null, enforced: null };
  const corners: Timing["corners"] = { rows: [{ corner: "nom_ss_100C_1v60", unconstrained: null, setup: { slackNs: -2.897, noPath: false, enforced: false }, hold: { slackNs: 0.1, noPath: false, enforced: true }, slew: none, cap: none, fanout: none }], fanoutLimit: null, unconstrained: null, endsKnown: false, pads: [] };
  const wires: Timing["wires"] = { build: "asic-9", state: "read", total: 0, unknown: 0, wires: [], advice: null, repairs: [], before: null };
  await show(answer({ slow: slowCase, corners, wires, worst: { ...worst, setup: { ...worst.setup!, slackNs: -2.897 } } }));
  const at = [".slow-corner", ".corner-table", ".wire-loads"].map(name => document.querySelector(name)!);
  expect(at.every(Boolean)).toBe(true);
  for (const later of at.slice(1)) expect(at[0]!.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(text().indexOf("Slowest path of the last build")).toBeLessThan(text().indexOf("The chip is too slow in one case"));
});

it("hidden names of columns stay inside the scrolling box, so that the page is not longer than its text", async () => {
  // jsdom lays nothing out: a hidden name (position: absolute) without a positioned box around it made the panel outside scroll into nothing.
  // @ts-ignore Node built-ins have no types here.
  const { readFileSync } = await import("node:fs");
  const css = readFileSync("src/components/engineering-panels.css", "utf8") as string;
  expect(css).toMatch(/^\.eng-body \{ position: relative;[^}]*overflow: auto; \}/m);
});
