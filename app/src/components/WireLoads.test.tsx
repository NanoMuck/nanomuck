// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { COMMANDS, type CommandArgs, type CommandContext } from "../ide/commands";
import { takeWiresWish, wishWires } from "../ide/wiresWish";
import { TimingPaths, type Timing } from "./TimingPaths";
import { WireLoads, type OverloadedWire, type WireReport } from "./WireLoads";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// _3104_ and state[2] have the numbers of a build of a customer's CPU; the build before is made up.
const place = { corner: "max_ss_100C_1v60", words: "hot and slow, 100 °C, 1.6 V" };
const wire = (net: string, cell: string, loads: number, slew: number | null, cap: number | null, over: Partial<OverloadedWire> = {}): OverloadedWire => ({
  net, cell, loads, max_slew: slew === null ? null : { value: slew, limit: 1.5, ...place }, max_cap: cap === null ? null : { value: cap, limit: 0.195017, ...place },
  said: "", madeFrom: ["IR[31:27]"], driver: "_3508_", input: false, root: null, place: { name: "IR", file: "src/cpu.v", line: 84 }, ...over });
const repairs = [
  { setting: "RUN_POST_CTS_RESIZER_TIMING", label: "Timing repair after the clock tree", state: "ran", said: "It ran: 320 buffers put in, 610 gates made another size." },
  { setting: "RUN_POST_GRT_DESIGN_REPAIR", label: "Repair of the wires after routing", state: "off", said: "It was off." }];
const report = (over: Partial<WireReport> = {}): WireReport => ({ build: "asic-1", state: "read", total: 2, unknown: 0, advice: null, repairs, before: null,
  wires: [wire("_3104_", "or4_2", 19, 1.812012, 0.236573), wire("state[2]", "dfxtp_2", 38, 1.564, null, { madeFrom: ["state[2]"], place: null })], ...over });
const before = (over: Partial<NonNullable<WireReport["before"]>> = {}): NonNullable<WireReport["before"]> => ({
  build: "asic-0", createdAt: "2026-12-23T08:00:00Z", said: "The repair changed little: 6 of 7 wires are still too slow.", gone: 1, goneWires: [{ net: "_3261_", said: "" }],
  worst: { max_slew: { before: { value: 1.812012, limit: 1.5, ...place }, after: { value: 1.79, limit: 1.5, ...place } }, max_cap: { before: null, after: null } },
  slack: { before: { value: -2.897, ...place }, after: null }, settings: [{ name: "RUN_POST_GRT_DESIGN_REPAIR", before: "False", after: "True" }], files: null, more: 0, ...over });

let root: Root;
const onSource = vi.fn(), onTimingNative = vi.fn(), scrolled = vi.fn();
const text = () => document.body.textContent!.replace(/\s+/g, " ");
const button = (name: string) => [...document.querySelectorAll("button")].find(one => (one.getAttribute("aria-label") ?? one.textContent) === name);
const rows = () => [...document.querySelectorAll("tbody tr")].map(row => row.textContent!.replace(/\s+/g, " "));
const show = (value: WireReport, over: { current?: boolean; database?: string | null } = {}) => act(async () => { root.render(<WireLoads report={value} database="final/odb/cpu.odb" current stale="The sources changed." onSource={onSource} onTimingNative={onTimingNative} {...over} />); });
beforeEach(() => { root = createRoot(document.body.appendChild(document.createElement("div"))); Element.prototype.scrollIntoView = scrolled; });
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.clearAllMocks(); });

it("says for each wire what drives it, how many inputs it has, and both values beside their limits", async () => {
  await show(report());
  expect(text()).toContain("2 wires have too slow an edge or too much load.");
  expect(rows()[0]).toContain("_3104_made from IR[31:27]or4_219 inputs1.81 nslimit 1.5 ns0.237 pFlimit 0.195 pF");
  expect(text()).toContain("Every value in this list is from one case, the worst one: hot and slow, 100 °C, 1.6 V.");
  // The report has no value for what is within its limit, so none is shown, and none is called good.
  expect(rows()[1]).toContain("state[2]dfxtp_238 inputs1.56 ns");
  expect(rows()[1]).toContain("not over its limit");
  expect(rows()[1]).not.toContain("made from");
  expect(text()).not.toContain("Build before");
  await show(report({ wires: [report().wires[0]!, wire("_1_", "nor2_2", 8, null, null, { max_cap: { value: 0.1, limit: 0.08, corner: "nom_tt_025C_1v80", words: "typical, 25 °C, 1.8 V" } })] }));
  expect(rows()[1]).toContain("0.1 pFlimit 0.08 pF, typical, 25 °C, 1.8 V");
  expect(text()).not.toContain("from one case");
});

it("shows a wire in the layout and its register in the source, with two buttons at most", async () => {
  await show(report());
  await act(async () => button("Show _3104_ in the layout")!.click());
  expect(onTimingNative).toHaveBeenCalledWith("final/odb/cpu.odb", "", ["_3104_"]);
  await act(async () => button("Find IR of _3104_ in the source")!.click());
  expect(onSource).toHaveBeenCalledWith("src/cpu.v", 84);
  for (const row of document.querySelectorAll("tbody tr")) expect(row.querySelectorAll("button").length).toBeLessThanOrEqual(2);
  expect(button("Find state of state[2] in the source")).toBeUndefined(); // no one place in the source of today
  await show(report(), { current: false });
  expect(button("Show _3104_ in the layout")).toMatchObject({ disabled: true, title: "The sources changed." });
  await show(report(), { database: null });
  expect(button("Show _3104_ in the layout")).toBeUndefined();
});

it("puts the comparison first, and says when a match is not certain or a value is not recorded", async () => {
  const old = { net: "_2990_", cell: "or4_2", loads: 20, max_slew: { value: 1.9, limit: 1.5, ...place }, max_cap: null };
  await show(report({ before: before(), wires: [wire("_3104_", "or4_2", 19, 1.79, null, { state: "before", sure: false, before: old }), wire("net76", "buf_1", 10, 1.6, null, { state: "new", sure: true, before: null, root: "_1751_" })] }));
  expect(document.querySelector(".wire-loads p")!.textContent).toBe("The repair changed little: 6 of 7 wires are still too slow.");
  expect(text()).toContain("Slowest edge: 1.81 ns before, 1.79 ns now. Slowest path: 2.90 ns too late (hot and slow, 100 °C, 1.6 V) before, not recorded now.");
  expect(rows()[0]).toContain("probably there before1.9 ns, 20 inputs (as _2990_)");
  expect(rows()[1]).toContain("a part of _1751_, behind a buffer");
  expect(rows()[1]).toMatch(/new.*Show in the layout/);
  expect(text()).toContain("RUN_POST_GRT_DESIGN_REPAIR: False before, True now");
  expect(text()).toContain("The source files of one of the builds are not recorded.");
  expect(text()).toContain("No longer over a limit: _3261_.");
});

it("never says that nothing is over the limit while pins on wires without a name are", async () => {
  const said = "The netlist names no wire that is over a limit, but 2 pins on wires without a name are over it. The build before had 2 such pins.";
  const gone = before({ said, unknown: 2, worst: { max_slew: { before: { value: 2.1, limit: 1.5, ...place }, after: null }, max_cap: { before: null, after: null } } });
  await show(report({ total: 0, unknown: 2, wires: [], before: gone }));
  expect(document.querySelector(".wire-first")!.textContent).toBe(said);
  expect(text()).not.toContain("2 more pins"); // the first sentence has them already
  expect(text()).toContain("Slowest edge on a wire with a name: 2.1 ns before, none over the limit now.");
  await show(report({ unknown: 1, before: before() }));
  expect(text()).toContain("Not in the list: 1 pin over a limit on a wire without a name.");
  // The sentence of the service can have these pins already: "3 more pins" read as three others.
  await show(report({ unknown: 3, before: before({ said: "The repair made it worse: all 7 wires are still too slow. Before, no load inside the chip was too big. Now 3 pins on wires without a name are over the limit." }) }));
  expect(text()).toContain("Not in the list: 3 pins over a limit on wires without a name.");
  expect(text()).not.toMatch(/more pin/);
});

it("does not call a wire better or worse when only the limit is another one", async () => {
  await show(report({ before: before({ limit: { before: 0.75, after: 1.5 } }), wires: [wire("_9_", "nor2_2", 8, 1.6, null, { state: "new", sure: true, before: null })] }));
  expect(rows()[0]).toContain("not over the limit of that time");
  expect(text()).toContain("Over the limit of that time and not over the one of now: _3261_.");
  expect(text()).not.toContain("No longer over a limit");
});

it("names the repairs that ran and the advice, and never calls an unread netlist good", async () => {
  await show(report({ advice: "The repair after routing was on in this build and did not solve it." }));
  expect(text()).toContain("Timing repair after the clock tree. It ran: 320 buffers put in, 610 gates made another size.");
  expect(text()).toContain("Repair of the wires after routing. It was off.");
  expect(text()).toContain("was on in this build and did not solve it");
  await show(report({ state: "no_netlist", total: 0, wires: [] }));
  expect(text()).toContain("only the pins are known, not their wires");
  expect(text()).not.toContain("No wire inside");
  await show(report({ total: 0, wires: [], unknown: 3 }));
  expect(text()).toContain("The netlist names no wire that is over a limit.3 pins are over a limit, and the netlist does not name their wires.");
  await show(report({ total: 0, wires: [] }));
  expect(text()).toContain("No wire inside the chip has too slow an edge or too much load.");
});

it("lists the worst wires first and the rest on demand", async () => {
  await show(report({ total: 87, wires: Array.from({ length: 60 }, (_, index) => wire(`_${index}_`, "nor2_2", 8, 1.6, null)) }));
  expect(rows()).toHaveLength(8);
  await act(async () => button("Show the 60 worst wires")!.click());
  expect(rows()).toHaveLength(60);
  expect(text()).toContain("These are the 60 worst of 87 wires.");
  await show(report({ total: 9, wires: Array.from({ length: 9 }, (_, index) => wire(`_${index}_`, "nor2_2", 8, 1.6, null)) }));
  expect(text()).not.toContain("worst of");
});

it("goes to the first new row when the rest of the list is shown: the pressed button is gone", async () => {
  await show(report({ total: 12, wires: Array.from({ length: 12 }, (_, at) => wire(`net${at}`, "or4_2", 19, 1.8, null)) }));
  const more = button("Show all 12 wires")!;
  await act(async () => { more.focus(); more.click(); });
  expect(rows()).toHaveLength(12);
  expect(document.activeElement).toBe(document.querySelectorAll("tbody tr")[8]);
  expect(document.activeElement!.textContent).toContain("net8");
});

it("stands on the timing page, and a finding about wires leads straight to it", async () => {
  const timing: Timing = { reports: [{ path: "max.rpt", jobId: "asic-1", current: true, sha256: "0", database: "cpu.odb", paths: [] }], truncated: false,
    build: { id: "asic-1", current: true, accepted: true, newest: true, final: true }, wires: report() };
  const page = (value: Timing) => act(async () => { root.render(<TimingPaths timing={value} onSource={onSource} onTimingNative={onTimingNative} />); });
  await page(timing);
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Timing paths of the last build");
  wishWires();
  await page({ ...timing });
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Wires over a limit");
  await act(async () => button("Show _3104_ in the layout")!.click());
  expect(onTimingNative).toHaveBeenCalledWith("cpu.odb", "", ["_3104_"]);
  await page({ ...timing, wires: null });
  expect(document.querySelector(".wire-loads")).toBeNull();
});

it("the command goes to the wires only for a finding about them", () => {
  const panels = { isOpen: () => true, mount: vi.fn(), unmount: vi.fn(), activate: vi.fn() }, command = COMMANDS.find(one => one.id === "tools.timing")!;
  const run = (args?: CommandArgs) => { command.run({ showCheck: vi.fn(), panels } as unknown as CommandContext, args); return takeWiresWish(); };
  expect([run({ check: "max_slew" }), run({ check: "max_cap" }), run({ check: "setup" }), run()]).toEqual([true, true, false, false]);
});
