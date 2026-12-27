// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { reachedLines, type ReachedAnswer, type ReachedFile, type ReachedReport } from "../api/reachedClient";
import { measurable, measureRun, measures, setMeasures, spansOf, useReached, useSpans, type Asked, type Reached } from "../ide/reachedLines";
import type { ProjectInfo } from "../types";
import { MeasureBox, ReachedLines } from "./ReachedLines";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root, host: HTMLElement;
beforeEach(() => { localStorage.clear(); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); document.body.replaceChildren(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const counter: ReachedFile = { file: "src/counter.sv", lines: 5, reached: 4, never: [{ module: "counter", line: 15, last: 15 }], partly: [{ module: "counter", line: 14, last: 14, missing: "if" }] };
const answer = (report: Partial<ReachedReport> | null = {}, more: Partial<ReachedAnswer> = {}): ReachedAnswer => ({ measured: true, changed: [],
  report: report && { schemaVersion: 1, tests: ["counter_tb"], why: null, files: [counter], nothingToCount: [], ...report }, ...more });
const show = async (one: ReachedAnswer | null, more: Partial<Parameters<typeof ReachedLines>[0]> = {}) => { await act(async () => root.render(<ReachedLines answer={one} {...more} />)); return lines(); };
const lines = () => [...host.querySelectorAll("strong, p, li")].map(item => item.textContent);
const ONLY = "Reached means only that the line was used. Whether its result is right, the test has to compare.";

describe("the list of the lines that no test reached", () => {
  it("names the line that was never reached, and the condition that was never true", async () => {
    const onPlace = vi.fn();
    expect(await show(answer(), { onPlace })).toEqual(["Lines the test never reached", "src/counter.sv: 4 of 5 lines reached", "counter, line 14: the condition was never true", "counter, line 15", ONLY]);
    const places = [...host.querySelectorAll("button")];
    for (const place of places) { place.focus(); expect(document.activeElement).toBe(place); await act(async () => place.click()); } // a button, so Tab and Enter reach it
    expect(onPlace.mock.calls).toEqual([["src/counter.sv", 14], ["src/counter.sv", 15]]);
  });
  it("says every way in which a line was reached in part", async () => {
    const part = (line: number, missing: "if" | "else" | "case" | "end" | "left" | "part") => ({ module: null, line, last: line + (line === 9 ? 2 : 0), missing });
    expect((await show(answer({ files: [{ ...counter, never: [], partly: [part(1, "if"), part(3, "else"), part(5, "case"), part(9, "end"), part(13, "part"), part(14, "left")] }] }))).slice(2, -1)).toEqual([
      "line 1: the condition was never true", "line 3: the condition was never false", "line 5: this case never came", "lines 9 to 11: this block never came to its end", "line 13: a part of this line was never reached",
      "line 14: not known, because the code can leave this block before its end, where Verilator counts"]);
  });
  it("says that every counted line was reached only when no line is missing in part, and never that all is tested", async () => {
    const every = "The test reached every line that was counted. That does not mean that everything is tested.";
    expect(await show(answer({ files: [{ ...counter, reached: 5, never: [], partly: [] }] }))).toContain(every);
    expect(await show(answer({ files: [{ ...counter, reached: 5, never: [] }] }))).not.toContain(every);
    expect(await show(answer({ files: [], nothingToCount: [{ file: "src/wires.sv", modules: [] }] }))).toEqual(["Lines the test never reached",
      "src/wires.sv: nothing was counted here. There are only assign lines or declarations, or the test does not use it."]);
    expect(host.innerHTML).not.toMatch(/passed|success|✓/);
  });
  it("says why there are no counts, which modules have none and which file has changed", async () => {
    expect(await show(answer({ files: [], why: "The run was stopped." }))).toEqual(["Lines the test never reached", "The run was stopped."]);
    const said = await show(answer({ nothingToCount: [{ file: "src/counter.sv", modules: ["a", "b"] }] }, { changed: ["src/counter.sv"] }));
    expect(said).toContain("src/counter.sv, modules a and b: nothing was counted here. There are only assign lines or declarations, or the test does not use it.");
    expect(said).toContain("src/counter.sv has changed since this run, so its lines are not marked in the editor. Simulate again.");
  });
  it("of all tests together it says how many there are, and which one is not in it", async () => {
    const several = true, without = [{ test: "Reset", why: "it runs in Icarus, which cannot measure lines." }];
    expect((await show(answer({ tests: ["Main", "Long"] }), { several }))[0]).toBe("Lines that none of the 2 tests reached");
    const one = await show(answer({ tests: ["Main"] }, { without }), { several });
    expect([one[0], one.includes("Without Reset: it runs in Icarus, which cannot measure lines.")]).toEqual(["Lines the test Main never reached", true]);
    expect(await show(answer(null, { without }), { several })).toEqual(["Lines that no test reached", "There is no list now.", "Without Reset: it runs in Icarus, which cannot measure lines."]);
  });
  it("shows nothing for a run that measured nothing, and the reason when the list could not be read", async () => {
    expect(await show(null)).toEqual([]);
    expect(await show({ measured: false, report: null, changed: [] })).toEqual([]);
    expect(await show(answer(null))).toEqual([]); // the run still goes on
    expect(await show(null, { error: "No answer." })).toEqual(["The list of the reached lines could not be read. No answer."]);
  });
  it("a long list ends after 200 lines with a button for the rest", async () => {
    const never = Array.from({ length: 150 }, (_, at) => ({ module: null, line: 2 * at + 1, last: 2 * at + 1 }));
    await show(answer({ files: [{ ...counter, never, partly: [] }, { ...counter, file: "src/b.sv", never, partly: [] }] }));
    expect(host.querySelectorAll("li")).toHaveLength(200);
    expect(lines()).toContain("and 100 more Show all");
    await act(async () => [...host.querySelectorAll("button")].at(-1)!.click());
    expect([host.querySelectorAll("li").length, host.textContent!.includes("more")]).toEqual([300, false]);
    expect(document.activeElement).toBe(host.querySelector("section")); // the button is gone, and Tab goes on from the list
  });
  it("with the keyboard the rest begins at its first line", async () => {
    const never = Array.from({ length: 230 }, (_, at) => ({ module: null, line: 2 * at + 1, last: 2 * at + 1 }));
    await show(answer({ files: [{ ...counter, never: never.slice(0, 200), partly: [] }, { ...counter, file: "src/b.sv", never: never.slice(200), partly: [] }] }), { onPlace: vi.fn() });
    const more = [...host.querySelectorAll("button")].at(-1)!;
    more.focus();
    await act(async () => more.click());
    expect([document.activeElement!.textContent, document.activeElement!.getAttribute("title")]).toEqual(["line 401", "Opens src/b.sv at line 401"]);
  });
});

describe("the box", () => {
  it("is off at first, and is kept for this project alone", async () => {
    expect(measures("C:/one/a.nanomuck")).toBe(false);
    setMeasures("C:/one/a.nanomuck", true);
    expect([measures("C:\\one\\a.nanomuck"), measures("C:/two/a.nanomuck")]).toEqual([true, false]);
    for (let at = 0; at < 60; at++) setMeasures(`C:/p${at}/a.nanomuck`, true);
    expect((JSON.parse(localStorage.getItem("nanomuck.measureLines")!) as string[]).length).toBe(50);
    setMeasures("C:/p59/a.nanomuck", false);
    expect([measures("C:/p59/a.nanomuck"), measures("C:/p58/a.nanomuck")]).toEqual([false, true]);
    localStorage.setItem("nanomuck.measureLines", "{broken");
    expect(measures("C:/p58/a.nanomuck")).toBe(false);
  });
  it("goes with a start only when it is ticked: without it the request is as before", async () => {
    const bodies: string[] = [], path = "C:/one/a.nanomuck";
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => { bodies.push(String(init.body)); return new Response("{}"); });
    await api.startSimulation(path); await api.startSimulation(path, "iverilog", "Reset", 7); await api.startTests(path, "all");
    expect(bodies).toEqual([JSON.stringify({ descriptorPath: path }), JSON.stringify({ descriptorPath: path, engine: "iverilog", test: "Reset", seed: 7 }), JSON.stringify({ descriptorPath: path, which: "all" })]);
    await api.startSimulation(path, undefined, undefined, undefined, true); await api.startTests(path, "failed", true);
    expect(bodies.slice(3).map(body => JSON.parse(body))).toEqual([{ descriptorPath: path, measure: true }, { descriptorPath: path, which: "failed", measure: true }]);
  });
  it("can be ticked, and Icarus has a sentence in its place", async () => {
    const set = vi.fn();
    await act(async () => root.render(<MeasureBox measure={{ on: false, set }} />));
    expect(host.querySelector("label")!.textContent!.trim()).toBe("Measure which lines the test reaches");
    await act(async () => host.querySelector("input")!.click());
    expect(set).toHaveBeenCalledExactlyOnceWith(true);
    await act(async () => root.render(<MeasureBox measure="Icarus cannot measure lines." />));
    expect([host.textContent, host.querySelector("input")]).toEqual(["Icarus cannot measure lines.", null]);
  });
  it("counts only for a run in Verilator", () => {
    const project = (simulation: object) => ({ descriptorPath: "C:/one/a.nanomuck", descriptor: { schemaVersion: 1, name: "a", simulation } }) as unknown as ProjectInfo;
    const mixed = project({ top: "a_tb", engine: "icarus", moreTests: [{ name: "Long", top: "b_tb", engine: "verilator" }] }), icarus = project({ top: "a_tb", engine: "icarus" }), plain = project({ top: "a_tb" });
    expect([mixed, icarus, plain].map(one => measurable(one.descriptor))).toEqual([true, false, true]);
    expect(measureRun(plain)).toBeUndefined(); // the box is off
    setMeasures("C:/one/a.nanomuck", true);
    expect([measureRun(plain), measureRun(plain, undefined, "iverilog"), measureRun(icarus), measureRun(icarus, undefined, "verilator"), measureRun(mixed), measureRun(mixed, "Long")]).toEqual([true, undefined, undefined, true, undefined, true]);
  });
});

describe("the answer of the service", () => {
  const seen: Reached[] = [];
  function Two({ of, stamp }: { of: Asked | null; stamp: unknown }) { seen.push(useReached(of, stamp)); useReached(of, stamp); return null; }
  const last = () => seen.at(-1)!;
  it("is asked for once for both places, again after a change, and stays until the new one is there", async () => {
    const urls: string[] = [];
    let next = answer(), wait: Promise<unknown> = Promise.resolve();
    vi.stubGlobal("fetch", async (url: string) => { urls.push(url.replace(/^.*\/api\/v1/, "")); const body = next; await wait; return new Response(JSON.stringify(body)); });
    const first = {}, second = {}, ask = (of: Asked | null, stamp: unknown) => act(async () => { root.render(<Two of={of} stamp={stamp} />); });
    await ask({ job: "sim-1" }, first); await act(async () => new Promise(done => setTimeout(done, 5)));
    expect([urls, last().answer]).toEqual([["/jobs/sim-1/reached"], next]);
    const old = next; let free = () => {}; wait = new Promise<void>(done => { free = done; }); next = answer({ files: [] });
    await ask({ job: "sim-1" }, second);
    expect([urls.length, last().answer]).toEqual([2, old]);
    await act(async () => { free(); await new Promise(done => setTimeout(done, 5)); });
    expect(last().answer).toEqual(next);
    await ask({ project: "C:/my lab/a.nanomuck" }, second);
    expect(last().answer).not.toEqual(old); // never the lines of another run
    await act(async () => new Promise(done => setTimeout(done, 5)));
    expect(urls.at(-1)).toBe("/projects/reached?descriptorPath=C%3A%2Fmy%20lab%2Fa.nanomuck");
    await ask(null, second);
    expect([last(), urls.length]).toEqual([{ answer: null, error: null }, 3]);
  });
  it("an answer without lines and a refusal are said", async () => {
    vi.stubGlobal("fetch", async () => new Response("{}"));
    await expect(reachedLines({ job: "sim-1" })).rejects.toThrow("The answer of NanoMuck's service has no lines.");
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ detail: "Unknown job" }), { status: 404 }));
    await expect(reachedLines({ job: "sim-1" })).rejects.toThrow("Unknown job");
  });
  it("the signs go while the text is changed, and after it is saved until the next answer", async () => {
    let lines: number[] = [];
    function Bars({ one, file = "src/counter.sv", saved, dirty = false }: { one: ReachedAnswer; file?: string; saved: string; dirty?: boolean }) { lines = useSpans(one, file, saved, dirty).map(({ line }) => line); return null; }
    const first = answer(), again = answer(), seen = async (bars: React.ReactNode) => { await act(async () => root.render(bars)); return lines; };
    expect(await seen(<Bars one={first} saved="a" />)).toEqual([14, 15]);
    expect(await seen(<Bars one={first} saved="a" dirty />)).toEqual([]);
    expect(await seen(<Bars one={first} saved="a" />)).toEqual([14, 15]); // taken back
    expect(await seen(<Bars one={first} saved="b" />)).toEqual([]);
    expect(await seen(<Bars one={again} saved="b" />)).toEqual([14, 15]); // the service says that it is the same
    expect(await seen(<Bars one={again} saved="c" file="src/other.sv" />)).toEqual([]);
    expect(await seen(<Bars one={again} saved="b" />)).toEqual([14, 15]);
    expect(await seen(<Bars one={again} saved="d" />)).toEqual([]);
    expect(await seen(<Bars one={again} saved="c" file="src/other.sv" />)).toEqual([]);
    expect(await seen(<Bars one={again} saved="d" />)).toEqual([]); // saved before the other file was shown, and nobody has answered yet
    expect(await seen(<Bars one={first} saved="d" />)).toEqual([14, 15]);
  });
  it("gives the signs for the file in the editor, none for a file that has changed", () => {
    expect(spansOf(answer(), "src/counter.sv")).toEqual([{ line: 14, last: 14, text: "The condition was never true.", part: true }, { line: 15, last: 15, text: "The test never reached this line.", part: false }]);
    expect(spansOf(answer({ tests: ["Main", "Long"] }), "src/counter.sv")[1]!.text).toBe("None of the tests reached this line.");
    const left = [{ ...counter, never: [], partly: [{ module: "counter", line: 20, last: 22, missing: "left" as const }] }], why = "reached this line: the code can leave the block early, and then Verilator does not count it. Look at the waveform.";
    expect(spansOf(answer({ files: left }), "src/counter.sv")).toEqual([{ line: 20, last: 22, text: `Nobody knows whether the test ${why}`, part: true }]); // it stands alone there
    expect(spansOf(answer({ tests: ["Main", "Long"], files: left }), "src/counter.sv")[0]!.text).toBe(`Nobody knows whether a test ${why}`);
    expect([spansOf(answer({}, { changed: ["src/counter.sv"] }), "src/counter.sv"), spansOf(answer(), "src/other.sv"), spansOf(answer(null), "src/counter.sv"), spansOf(null, null)]).toEqual([[], [], [], []]);
  });
});
