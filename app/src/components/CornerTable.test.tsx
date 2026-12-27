// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CornerTable, cornerHeadline, type Corner, type Corners } from "./CornerTable";
import { TimingPaths, type Timing } from "./TimingPaths";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

/** The nine cases of a customer's CPU on SKY130 at 10 ns: setup and hold slack, pins over the limit for slew and capacitance. */
const CASES: [string, number, number, number, number][] = [
  ["max_ss_100C_1v60", -2.8967, 0.3739, 94, 7], ["nom_ss_100C_1v60", -2.5969, 0.3832, 84, 6], ["min_ss_100C_1v60", -2.2325, 0.3932, 29, 2],
  ["max_tt_025C_1v80", 3.3058, 0.1749, 0, 0], ["nom_tt_025C_1v80", 3.4467, 0.182, 0, 0], ["min_tt_025C_1v80", 3.6146, 0.1885, 0, 0],
  ["max_ff_n40C_1v95", 5.7823, 0.115, 0, 0], ["nom_ff_n40C_1v95", 5.8901, 0.1217, 0, 0], ["min_ff_n40C_1v95", 5.9343, 0.1272, 0, 0]];
const SLEW: Record<string, [number, number]> = { max: [1.812012, -0.312013], nom: [1.754824, -0.254824], min: [1.657526, -0.157526] };
const CAP: Record<string, [number, number]> = { max: [0.236573, -0.041556], nom: [0.228354, -0.033337], min: [0.215731, -0.020714] };
const none = { value: null, limit: null, slack: null, pin: null, enforced: false };
const rows: Corner[] = CASES.map(([corner, setup, hold, slew, cap]) => {
  const wires = corner.slice(0, 3);
  return { corner, unconstrained: 0, setup: { slackNs: setup, noPath: false, enforced: corner.includes("_tt_") }, hold: { slackNs: hold, noPath: false, enforced: true },
    slew: slew ? { count: slew, value: SLEW[wires]![0], limit: 1.5, slack: SLEW[wires]![1], pin: "_5156_/B1", enforced: false } : { ...none, count: 0 },
    cap: cap ? { count: cap, value: CAP[wires]![0], limit: 0.195017, slack: CAP[wires]![1], pin: "_3508_/X", enforced: false } : { ...none, count: 0 },
    fanout: { ...none, count: 0 } };
});
const table: Corners = { rows, fanoutLimit: false, unconstrained: 0, endsKnown: true, pads: [] };
const step = ".wafersmith/runs/asic-1/design/runs/asic-1/55-openroad-stapostpnr";
const path = (line: number, slackNs: number) => ({ startpoint: "pc[2]", endpoint: "acc[7]", line, slackNs });
const timing = (over: Partial<Timing> = {}): Timing => ({
  reports: [
    { path: `${step}/max_ss_100C_1v60/max.rpt`, jobId: "asic-1", current: true, sha256: "0", database: null, paths: [path(7, -2.8967)], corner: "max_ss_100C_1v60", kind: "setup", slackNs: -2.8967 },
    { path: `${step}/nom_ss_100C_1v60/max.rpt`, jobId: "asic-1", current: true, sha256: "1", database: null, paths: [path(7, -1), path(80, -2.5969)], corner: "nom_ss_100C_1v60", kind: "setup", slackNs: -2.5969 }] as Timing["reports"],
  truncated: false, cut: [], corners: table, build: { id: "asic-1", current: true, accepted: true, newest: true, final: true },
  worst: { setup: { ...path(412, -2.8967), report: `${step}/max_ss_100C_1v60/max.rpt`, corner: "max_ss_100C_1v60" }, hold: null }, ...over });

let root: Root;
const text = () => document.body.textContent!.replace(/\s+/g, " ");
const cells = (column: string) => [...document.querySelectorAll<HTMLElement>(`td[data-label="${column}"]`)];
const show = (element: React.ReactElement) => act(async () => { root.render(element); });
/** Opens the explanation behind an (i). */
const about = (name: string) => act(async () => [...document.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === `About ${name}`)!.click());
beforeEach(() => { root = createRoot(document.body.appendChild(document.createElement("div"))); Element.prototype.scrollIntoView = vi.fn(); });
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; });

describe("the sentence above the table", () => {
  const late = (names: string[], from = rows) => from.map(row => names.includes(row.corner) ? { ...row, setup: { ...row.setup, slackNs: -0.4 } } : row);
  const good = rows.map(row => ({ ...row, setup: { ...row.setup, slackNs: 1 }, slew: { ...none, count: 0 }, cap: { ...none, count: 0 } }));
  it("says for an accepted build that nothing is missed where it counts, and what is only a finding", () => {
    expect(cornerHeadline(table)).toBe("Checked in 9 cases. Where a miss makes your build fail, nothing is missed: 3 cases for setup and all 9 for hold. Everywhere else a miss is only a finding: setup is missed in 3 cases, slew in 3 and capacitance in 3.");
  });
  it("is short for a build that missed nothing", () => {
    expect(cornerHeadline({ rows: good })).toBe("Checked in 9 cases, and nothing is missed in any of them. A miss makes your build fail in 3 cases for setup and all 9 for hold. Everywhere else it is only a finding.");
  });
  it("says for a build that failed what it missed where it counts", () => {
    const hold = late(["max_tt_025C_1v80", "nom_tt_025C_1v80"]).map((row, index) => index === 0 ? { ...row, hold: { ...row.hold, slackNs: -0.01 } } : row);
    expect(cornerHeadline({ rows: hold })).toBe("Checked in 9 cases. Where a miss makes your build fail, setup is missed in 2 of 3 cases and hold in 1 of 9. Everywhere else a miss is only a finding: setup is missed in 3 cases, slew in 3 and capacitance in 3.");
    expect(cornerHeadline({ rows: late(["max_tt_025C_1v80"], good) })).toBe("Checked in 9 cases. Where a miss makes your build fail, setup is missed in 1 of 3 cases. Everywhere else a miss is only a finding, and nothing is missed there.");
  });
  it("counts what is there, not nine", () => {
    const three = rows.filter(row => row.corner.startsWith("nom"));
    expect(cornerHeadline({ rows: three }, { early: true, before: true })).toBe("Checked in 3 cases before the layout. This run itself fails nothing. A miss makes a whole build fail in 1 case for setup and all 3 for hold. Here setup is missed in 1 case, slew in 1 and capacitance in 1.");
    expect(cornerHeadline({ rows: good.slice(0, 3) }, { before: true })).toBe("Checked in 3 cases before the layout. A build is judged after the layout, not here. A miss makes your build fail in all 3 for hold. Nothing is missed here.");
    expect(cornerHeadline({ rows: [rows[3]!] })).toBe("Checked in 1 case, and nothing is missed in it. A miss makes your build fail for setup and hold. Everywhere else it is only a finding.");
    expect(cornerHeadline({ rows: late(["max_tt_025C_1v80"], [rows[3]!]) })).toContain("Checked in 1 case. Where a miss makes your build fail, setup is missed.");
  });
  it("does not guess when the settings of the build are gone", () => {
    const unknown = rows.map(row => ({ ...row, setup: { ...row.setup, enforced: null }, slew: { ...row.slew, enforced: null } }));
    expect(cornerHeadline({ rows: unknown })).toBe("Checked in 9 cases. Where a miss makes your build fail, nothing is missed: all 9 for hold. Everywhere else a miss is only a finding: capacitance is missed in 3 cases. Whether a miss in setup and slew makes a build fail is not recorded: setup is missed in 3 cases and slew in 3.");
  });
  it("does not call good what was not recorded", () => {
    const gap = good.map((row, index) => index ? row : { ...row, hold: { ...row.hold, slackNs: null } });
    expect(cornerHeadline({ rows: gap })).toContain("Checked in 9 cases, and nothing is missed in any of them, as far as it is recorded.");
    const same = rows.map((row, index) => index ? row : { ...row, hold: { ...row.hold, slackNs: null } });
    expect(cornerHeadline({ rows: same })).toContain("Where a miss makes your build fail, nothing is missed, as far as it is recorded: 3 cases");
    expect(cornerHeadline({ rows: good.map(row => ({ ...row, fanout: { ...none, count: null } })), fanoutLimit: false })).not.toContain("recorded"); // no limit: its own sentence says that nothing is checked
  });
  it("leaves pins of pads out, but not where they make the build fail", () => {
    const pads = (enforced: boolean) => good.map(row => ({ ...row, slew: { count: 68, pads: 68, value: 2.42, limit: 0.75, slack: -1.67, pin: "dout7_pad", enforced } }));
    expect(cornerHeadline({ rows: pads(false) })).toContain("nothing is missed in any of them");
    expect(cornerHeadline({ rows: pads(true) })).toContain("Where a miss makes your build fail, slew is missed in 9 of 9 cases.");
  });
});

describe("the table", () => {
  it("has the words of each case, the measured value beside its limit, and what counts", async () => {
    await show(<CornerTable corners={table} />);
    const [first] = document.querySelectorAll<HTMLElement>("tbody tr");
    expect(first!.querySelector("th")!.textContent).toBe("hot and slow, 100 °C, 1.6 V, slow wires");
    expect(cells("Setup")[0]!.textContent).toBe("2.90 ns too late worst (only analysed)");
    expect(cells("Setup")[3]!.textContent).toBe("3.31 ns spare (a miss makes the build fail)");
    expect(cells("Slew")[0]!.textContent).toBe("94 pins over the limit worst (only analysed)_5156_/B1: 1.812 ns, limit 1.5 ns, 0.312 ns too much");
    expect(cells("Capacitance")[0]!.textContent).toContain("7 pins over the limit worst (only analysed)_3508_/X: 0.2366 pF, limit 0.195 pF");
    expect(cells("Slew")[3]!.textContent).toBe("none over the limit (only analysed)");
    expect(text()).not.toContain("Where no pin is over the limit"); // how the table is made stands behind the (i)
    await about("the numbers in the table");
    expect(text()).toContain("Where no pin is over the limit, the largest value is not recorded");
  });
  it("marks the worst value of a column with a word, once", async () => {
    await show(<CornerTable corners={table} />);
    const worst = (column: string) => cells(column).flatMap((cell, index) => cell.querySelector(".corner-worst") ? [rows[index]!.corner] : []);
    expect(worst("Setup")).toEqual(["max_ss_100C_1v60"]);
    expect(worst("Hold")).toEqual(["max_ff_n40C_1v95"]); // another case than for setup
    expect(worst("Slew")).toEqual(["max_ss_100C_1v60"]);
  });
  it("does not call a fanout of zero good when no limit was set", async () => {
    await show(<CornerTable corners={table} />);
    expect(cells("Fanout")).toHaveLength(0);
    expect(text()).toContain("The fanout is not checked: the timing file of this build sets no limit for it");
    const over = rows.map(row => ({ ...row, fanout: { count: 11, value: 12, limit: 10, slack: -2, pin: "clkbuf_leaf_0_clk/X", enforced: false } }));
    await show(<CornerTable corners={{ ...table, rows: over, fanoutLimit: true }} onWires={vi.fn()} />);
    expect(document.querySelectorAll('td[data-label="Fanout"] button')).toHaveLength(0); // the list of wires has no fanout
    expect(cells("Fanout")[0]!.textContent).toContain("11 pins over the limit (only analysed)clkbuf_leaf_0_clk/X: 12, limit 10, 2 too much");
    expect(document.querySelectorAll('td[data-label="Fanout"] .corner-worst')).toHaveLength(0); // the same everywhere
  });
  it("says what is not recorded, and never shows it as nothing found", async () => {
    const gone: Corner = { corner: "max_ff_n40C_1v95", unconstrained: null, setup: { slackNs: null, noPath: false, enforced: null }, hold: { slackNs: null, noPath: true, enforced: true },
      slew: { ...none, count: null, enforced: null }, cap: { ...none, count: 3 }, fanout: { ...none, count: null } };
    await show(<CornerTable corners={{ rows: [rows[0]!, gone], fanoutLimit: null, unconstrained: null, endsKnown: false, pads: [] }} />);
    expect(cells("Setup")[1]!.textContent).toBe("not recorded (whether it counts is not recorded)");
    expect(cells("Hold")[1]!.textContent).toContain("no path to time");
    expect(cells("Slew")[1]!.textContent).toContain("not recorded");
    expect(cells("Capacitance")[1]!.textContent).toContain("3 pins over the limit");
    expect(cells("Capacitance")[1]!.textContent).toContain("value not recorded");
    expect(text()).toContain("Whether a limit for the fanout was set is not recorded.");
    expect(text()).toContain("Whether every end of a path has a time to keep is not recorded.");
  });
  it("names the ends that nothing is checked at, and pads that the limit is not made for", async () => {
    await show(<CornerTable corners={{ ...table, unconstrained: 2, endsKnown: false, pads: ["slew"] }} />);
    expect(text()).toContain("2 ends of paths have no time to keep, so this table says nothing about them. Give them a time in your timing file.");
    expect(text()).toContain("Slew: only pins of the pads are over the limit.");
    await show(<CornerTable corners={{ ...table, unconstrained: 1 }} />);
    expect(text()).toContain("1 end of a path has no time to keep, so this table says nothing about it. The check of the constraints knows them");
  });
  it("counts pins of pads apart, and names the worst pin of the core", async () => {
    // A finished chip with pads at 20 ns: 1602 pins of the core and 68 of pads, and in a typical case only the pads.
    const chip = rows.map((row, index) => ({ ...row, cap: index ? { count: 132, pads: 132, value: 6.117215, limit: 0.2, slack: -5.917215, pin: "pad_dout0/PAD", enforced: false } : { count: 141, pads: 132, value: 0.123588, limit: 0.079661, slack: -0.043927, pin: "_4212_/Y", enforced: false } }));
    const onWires = vi.fn();
    await show(<CornerTable corners={{ ...table, rows: chip }} onWires={onWires} />);
    expect(cells("Capacitance")[0]!.textContent).toBe("9 pins over the limit worst (only analysed)_4212_/Y: 0.1236 pF, limit 0.07966 pF, 0.04393 pF too much. 132 pins of pads are not counted");
    expect(cells("Capacitance")[1]!.textContent).toBe("only pins of pads over the limit (only analysed)132 pins, pad_dout0/PAD: 6.117 pF, limit 0.2 pF, 5.917 pF too much");
    expect(cells("Capacitance").map(cell => [cell.dataset.missed, cell.querySelectorAll(".corner-worst, button").length])).toEqual([["true", 2], ...Array(8).fill([undefined, 0])]);
    await about("the numbers in the table");
    expect(text()).toContain("Pins of pads are counted apart: the limits are made for the cells inside the chip.");
    await show(<CornerTable corners={table} />);
    expect(text()).not.toContain("Pins of pads");
  });
  it("says when a setting names a case that the build does not have", async () => {
    const off = rows.map(row => ({ ...row, setup: { ...row.setup, enforced: false } }));
    const noCase = [{ check: "setup" as const, setting: "SETUP_VIOLATION_CORNERS", names: ["*zz*"], unchecked: true }, { check: "slew" as const, setting: "MAX_SLEW_VIOLATION_CORNERS", names: ["*yy*"], unchecked: false }];
    await show(<CornerTable corners={{ ...table, rows: off, noCase }} />);
    expect(text()).toContain("The setting SETUP_VIOLATION_CORNERS names no case of this build (*zz*), so setup is not checked and the build is not accepted. Correct it in the build settings, or take it out.");
    expect(text()).toContain("The setting MAX_SLEW_VIOLATION_CORNERS names a case that this build does not have (*yy*). LibreLane ends the build with an error for that. Correct it in the build settings, or take it out.");
    expect(text()).toContain("Checked in 9 cases. Where a miss makes your build fail, nothing is missed: all 9 for hold. Everywhere else, except for setup and slew, a miss is only a finding: capacitance is missed in 3 cases.");
    expect(cells("Setup")[0]!.textContent).toBe("2.90 ns too late worst (its setting names no case of this build)");
    expect(cells("Setup")[0]!.querySelector(".corner-dot")!.getAttribute("data-enforced")).toBe("unknown");
    expect(cells("Capacitance")[0]!.textContent).toContain("(only analysed)");
    await show(<CornerTable early before corners={{ ...table, rows: off, noCase: [{ ...noCase[0]!, names: [] }] }} />);
    expect(text()).toContain("The setting SETUP_VIOLATION_CORNERS names no case, so setup is not checked and a build is not accepted.");
    const words = async (names: string[]) => { await show(<CornerTable corners={{ ...table, noCase: [{ ...noCase[1]!, names }] }} />); return text(); };
    expect(await words(["!*ss*"])).toContain("The setting MAX_SLEW_VIOLATION_CORNERS takes cases out (!*ss*). LibreLane ends the build with an error for that.");
    expect(await words(["!*ss*", "*yy*"])).toContain("The setting MAX_SLEW_VIOLATION_CORNERS names a case that this build does not have (*yy*) and takes cases out (!*ss*). LibreLane ends");
    const one = rows.map(row => ({ ...row, setup: { ...row.setup, slackNs: 1 } }));  // one name fits, the other does not
    await show(<CornerTable corners={{ ...table, rows: one, noCase: [{ ...noCase[0]!, unchecked: false }] }} />);
    expect(text()).toContain("nothing is missed: 3 cases for setup and all 9 for hold. Everywhere else a miss is only a finding");
    expect(cells("Setup")[3]!.textContent).toContain("(a miss makes the build fail)");
  });
  it("opens the wires behind a miss only when somebody can show them", async () => {
    await show(<CornerTable corners={table} />);
    expect(document.querySelectorAll("td button")).toHaveLength(0);
    const onWires = vi.fn();
    await show(<CornerTable corners={table} onWires={onWires} />);
    expect(document.querySelectorAll('td[data-label="Slew"] button')).toHaveLength(3);
    await act(async () => cells("Capacitance")[1]!.querySelector("button")!.click());
    expect(onWires).toHaveBeenCalledWith("nom_ss_100C_1v60", "cap");
  });
});

it("stands in the timing page, and a slack opens the path of its case", async () => {
  const onSource = vi.fn();
  await show(<TimingPaths timing={timing()} onSource={onSource} onTimingNative={vi.fn()} />);
  expect(text()).toContain("Checked in 9 cases. Where a miss makes your build fail, nothing is missed: 3 cases for setup and all 9 for hold.");
  const setup = cells("Setup").map(cell => cell.querySelector("button"));
  expect(setup.filter(Boolean)).toHaveLength(2); // only these two reports exist
  await act(async () => setup[0]!.click());
  expect(onSource).toHaveBeenLastCalledWith(`${step}/max_ss_100C_1v60/max.rpt`, 412); // the worst path of the whole report
  await act(async () => setup[1]!.click());
  expect(onSource).toHaveBeenLastCalledWith(`${step}/nom_ss_100C_1v60/max.rpt`, 80);
  expect(setup[1]!.getAttribute("aria-label")).toBe("Setup, hot and slow, 100 °C, 1.6 V, typical wires: 2.60 ns too late. Opens the slowest path in this case");
});

it("an older service sends no table, and the page stays as it was", async () => {
  await show(<TimingPaths timing={timing({ corners: undefined })} onSource={vi.fn()} onTimingNative={vi.fn()} />);
  expect(document.querySelector(".corner-table")).toBeNull();
  await show(<TimingPaths timing={timing({ corners: null })} onSource={vi.fn()} onTimingNative={vi.fn()} />);
  expect(document.querySelector(".corner-table")).toBeNull();
});
