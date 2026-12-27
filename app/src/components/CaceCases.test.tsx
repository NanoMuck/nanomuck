// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Job, JobArtifact } from "../types";
import { CaceCases, outputsBeside, useCaseTable } from "./CaceCases";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let host: HTMLDivElement, root: Root;
beforeEach(() => { host = document.body.appendChild(document.createElement("div")); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

const BASE = ".wafersmith/runs/cace-1/cace/", RUN = "RUN_2026-12-24_18-25-45", folder = (at: number) => `${RUN}/parameters/decision/run_${String(at).padStart(2, "0")}`;
const files = (at: number) => ["conditions.yaml", "decision.spice", `decision_${at}.data`];
const cases = (count: number) => Array.from({ length: count }, (_, at) => ({ at: at === 44 ? "slow n / fast p transistors (fs), 125 °C, supply 1.98 V" : `case ${at}`, given: at === 44 ? "corner fs, temperature 125, vdd 1.98" : `vdd ${at}`, folder: folder(at), files: files(at) }));
const measured = (count: number, size: (at: number) => [string | null, string | null, boolean?]) => Array.from({ length: count }, (_, at) => count - 1 - at).map(at => { const [value, room, outside = false] = size(at); return { case: at, value, room, outside }; });
const value = (name: string, more: object = {}) => ({ name, limit: "at most 10 ns", lowest: "0.129 ns", typical: "0.224 ns", highest: "0.563 ns", verdict: "inside", cases: measured(45, at => [`0.${at + 100} ns`, `9.${900 - at} ns to spare`]), ...more });
const current = (more: object = {}) => value("Supply current", { limit: "0.1 to 1 uA", lowest: "0.325 uA", typical: "0.392 uA", highest: "1.043 uA", verdict: "outside",
  cases: measured(45, at => at === 44 ? ["1.043 uA", "0.0426 uA over the limit", true] : ["0.500 uA", "0.500 uA to spare"]), ...more });
const table = (more: object = {}) => ({ cases: cases(45), values: [value("Delay"), current()], ...more });
const file = (path: string, mediaType = "text/plain"): JobArtifact => ({ name: path.split("/").at(-1)!, path: `${BASE}${path}`, mediaType });
/** The list of the run takes 200 files, so the last cases are not in it. */
const listed = [file(`${RUN}/summary.md`), file("cases.json", "application/json"), file(`${RUN}/parameters/decision/simulation_summary.csv`, "text/csv"), ...Array.from({ length: 40 }, (_, at) => files(at).map(name => file(`${folder(at)}/${name}`))).flat()];
const run = (more: Partial<Job> = {}) => ({ id: "cace-1", kind: "characterization", status: "failed", artifacts: listed, ...more }) as unknown as Job;

let beside: string[] = [];
const onOpen = vi.fn();
function Shown({ job }: { job: Job }) { const read = useCaseTable(job); beside = outputsBeside(job, read).map(item => item.name); return <CaceCases job={job} table={read} onOpen={onOpen} />; }
async function show(answer: unknown, job = run(), ok = true) {
  onOpen.mockClear();
  const ask = vi.fn(async (_url: string) => ({ ok, json: async () => answer }));
  vi.stubGlobal("fetch", ask);
  await act(async () => root.render(<Shown job={job} />));
  return ask;
}
const cells = (row: Element) => [...row.children].map(cell => cell.textContent);
const rows = () => [...host.querySelectorAll("tbody > tr:not(.cace-shown)")];
const press = (text: string) => act(async () => [...host.querySelectorAll("button")].find(item => item.textContent === text)!.click());

it("says of each value its limit, its ends, the worst case and by how much, what is outside first", async () => {
  const ask = await show(table());
  expect(ask.mock.calls[0]![0]).toMatch(/cace-1\/artifacts\/.*cases\.json$/);
  expect(cells(host.querySelector("thead tr")!)).toEqual(["Value", "Limit", "Lowest", "Typical", "Highest", "Worst case", "Result"]);
  expect(rows().map(cells)).toEqual([
    ["Supply current", "0.1 to 1 uA", "0.325 uA", "0.392 uA", "1.043 uA", "slow n / fast p transistors (fs), 125 °C, supply 1.98 V0.0426 uA over the limit", "Outside"],
    ["Delay", "at most 10 ns", "0.129 ns", "0.224 ns", "0.563 ns", "slow n / fast p transistors (fs), 125 °C, supply 1.98 V9.856 ns to spare", "Inside"]]);
  expect(host.querySelector("p")!.textContent).toBe("1 of 2 values is outside its limits. The run has 45 cases. Press a value to see its cases, the worst first.");
  expect(host.querySelectorAll("li")).toHaveLength(0);
});

it("a press on a value shows its cases with their files, and only the others stand in the outputs", async () => {
  await show(table());
  expect(beside).toEqual(["summary.md", "cases.json", "simulation_summary.csv"]);
  await press("Supply current");
  const button = rows()[0]!.querySelector("button")!;
  expect(button.getAttribute("aria-expanded")).toBe("true");
  const list = () => [...host.querySelectorAll('ol[aria-label="Cases of Supply current, the worst first"] > li')];
  expect(list()).toHaveLength(8);
  expect(list()[0]!.textContent).toBe("1.043 uA, 0.0426 uA over the limit: slow n / fast p transistors (fs), 125 °C, supply 1.98 Vconditions.yamldecision.spicedecision_44.data");
  expect(list()[0]!.querySelector("[title]")!.getAttribute("title")).toBe("corner fs, temperature 125, vdd 1.98");
  // No two buttons are called the same.
  expect(new Set([...host.querySelectorAll("li button")].map(item => item.getAttribute("aria-label"))).size).toBe(24);
  await press("decision_44.data"); // not in the list of the run
  expect(onOpen).toHaveBeenLastCalledWith({ name: "decision_44.data", path: `${BASE}${folder(44)}/decision_44.data`, mediaType: "text/plain" });
  await press("Show all 45 cases");
  expect(list()).toHaveLength(45);
  expect(document.activeElement).toBe(list()[8]);
  await press("decision_3.data");
  expect(onOpen).toHaveBeenLastCalledWith(listed.find(item => item.name === "decision_3.data"));
  await act(async () => (rows()[0]!.children[2] as HTMLElement).click()); // anywhere in the row
  expect([list().length, button.getAttribute("aria-expanded")]).toEqual([0, "false"]);
});

it("counts in words, and calls nothing inside that has no limit or no result", async () => {
  const said = () => host.querySelector("p")!.textContent!.split(" The run")[0];
  await show(table({ values: [value("Delay"), value("Reset")] }));
  expect(said()).toBe("All 2 values are inside their limits.");
  const free = value("Gain", { limit: null, verdict: "unlimited", cases: measured(2, () => ["4.000 dB", null]) });
  await show(table({ values: [value("Delay"), free] }), run({ id: "cace-2" }));
  expect(said()).toBe("No value is outside its limits.");
  expect(cells(rows()[1]!).slice(1)).toEqual(["none", "0.129 ns", "0.224 ns", "0.563 ns", "–no limit", "No limit"]);
  const stopped = value("Offset", { lowest: null, typical: null, highest: null, verdict: "none", gone: 1, cases: [{ case: 1, value: null, room: null, outside: false }, { case: 0, value: "1.000 ns", room: "9.000 ns to spare", outside: false }] });
  await show(table({ values: [free, stopped, current(), current()] }), run({ id: "cace-3" }));
  expect(said()).toBe("2 of 4 values are outside their limits. 1 of 4 values has no result.");
  expect(rows().map(row => cells(row)[0])).toEqual(["Supply current", "Supply current", "Offset", "Gain"]);
  expect(cells(rows()[2]!).slice(2)).toEqual(["–not known", "–not known", "–not known", "1 of 2 cases gave no value", "No result"]);
  await press("Offset");
  expect(host.querySelector("li")!.textContent).toContain("no value: case 1");
});

it("a value that nobody compared is not counted as inside, and its row says why", async () => {
  const over = value("Delay", { verdict: "unchecked", why: "the data sheet sets fail: false", cases: measured(2, at => at ? ["12.000 ns", "2.000 ns over the limit", true] : ["5.000 ns", "5.000 ns to spare"]) });
  await show(table({ values: [over] }));
  expect(host.querySelector("p")!.textContent).toBe("1 of 1 value is not checked. The run has 45 cases. Press a value to see its cases, the worst first.");
  expect(cells(rows()[0]!).slice(5)).toEqual(["case 12.000 ns over the limit", "Not checkedthe data sheet sets fail: false"]);
  const unclear = { ...over, name: "Swing", verdict: "unclear", why: "CACE says Pass, but a case is outside" }, target = value("Gain", { limit: "typical 3 dB", verdict: "unchecked", why: "CACE did not compare the typical target. Give the value a minimum and a maximum in the data sheet" });
  await show(table({ values: [value("Reset"), unclear, over, target, current()] }), run({ id: "cace-2" }));
  expect(host.querySelector("p")!.textContent).toContain("1 of 5 values is outside its limits. 2 of 5 values are not checked. 1 of 5 values is unclear. The run");
  expect(rows().map(row => [cells(row)[0], cells(row)[6]])).toEqual([["Supply current", "Outside"], ["Swing", "UnclearCACE says Pass, but a case is outside"], ["Delay", "Not checkedthe data sheet sets fail: false"],
    ["Gain", "Not checkedCACE did not compare the typical target. Give the value a minimum and a maximum in the data sheet"], ["Reset", "Inside"]]);
});

it("the number for a typical target says whether CACE compared it", async () => {
  const said = ["CACE compared 0.594 uA with the typical target", "CACE's number for the typical target: 0.594 uA, not compared"];
  await show(table({ values: [...said.map(aim => current({ limit: "typical 0.4 uA", aim })), value("Delay", { aim: null })] }));
  expect(rows().map(row => cells(row)[1])).toEqual([`typical 0.4 uA${said[0]}`, `typical 0.4 uA${said[1]}`, "at most 10 ns"]);
  expect(cells(rows()[0]!).slice(2, 4)).toEqual(["0.325 uA", "0.392 uA"]);
  expect([...host.querySelectorAll(".cace-cases > p")].at(-1)!.textContent).toBe("Typical is the case with the typical conditions of the data sheet, if the run has it.");
});

it("a script that stopped is not told as cases without a value", async () => {
  const rise = value("Rise time", { lowest: null, typical: null, highest: null, verdict: "none", gone: 0, cases: measured(3, () => [null, null]) });
  await show(table({ values: [value("Delay"), rise] }));
  expect(cells(rows()[0]!).slice(5)).toEqual(["–not known", "No result"]);
  await press("Rise time");
  expect(host.querySelector(".cace-shown p")!.textContent).toBe("CACE has no result for this value. Each case has its own files here.");
});

it("says the worst first only where a limit tells what is worst", async () => {
  const gain = value("Gain", { limit: null, verdict: "unlimited", cases: measured(3, at => [`${at + 1}.000 dB`, null]) }), script = value("Rise time", { cases: measured(3, () => [null, null]) });
  const how = () => host.querySelector("p")!.textContent!.split(" Press")[1];
  await show(table({ values: [gain] }));
  expect(how()).toBe(" a value to see its cases, the highest first.");
  await press("Gain");
  expect(host.querySelector("ol")!.getAttribute("aria-label")).toBe("Cases of Gain, the highest first");
  await show(table({ values: [gain, value("Delay"), script] }), run({ id: "cace-2" }));
  expect(how()).toBe(" a value to see its cases, the worst first, or without a limit the highest first.");
  await show(table({ values: [script] }), run({ id: "cace-3" }));
  expect(how()).toBe(" a value to see its cases.");
});

it("names no case when the files do not say it, and a value without cases opens nothing", async () => {
  const mean = value("Delay", { lowest: null, typical: null, cases: measured(2, () => [null, null]) }), area = value("Area", { limit: "at most 90 um²", cases: [] });
  await show(table({ values: [mean, area] }));
  expect(cells(rows()[0]!)[5]).toBe("–not known");
  expect(rows()[1]!.querySelector("button")).toBeNull();
  await act(async () => (rows()[1] as HTMLElement).click());
  expect(host.querySelector(".cace-shown")).toBeNull();
  await press("Delay");
  expect(host.querySelector(".cace-shown")!.textContent).toContain("The files do not say in which case CACE measured this value.");
  expect(host.querySelector("ol")!.getAttribute("aria-label")).toBe("Cases of Delay");
  expect(host.querySelector("li")!.textContent).toBe("case 1conditions.yamldecision.spicedecision_1.data");
});

it("a run with one case says so", async () => {
  await show({ cases: [{ ...cases(1)[0]!, at: "", given: "" }], values: [value("Delay", { cases: measured(1, () => ["0.224 ns", "9.776 ns to spare"]) })] });
  expect(host.querySelector("p")!.textContent).toBe("The value is inside its limits. The run has 1 case. Press a value to see its cases, the worst first.");
  expect(cells(rows()[0]!)[5]).toBe("The only case9.776 ns to spare");
});

it("says what is known of a run without a table, and keeps every file then", async () => {
  const early = run({ artifacts: listed.filter(item => item.name !== "cases.json") });
  const ask = await show(null, early);
  expect(ask).not.toHaveBeenCalled();
  expect(host.textContent).toBe("This run has no table of its cases. The file summary.md in the outputs has the values. If the run is from before version 0.6.0, run CACE again.");
  expect(beside).toHaveLength(122);
  await show({ detail: "not there" }, run({ id: "cace-2" }), false);
  expect(host.textContent).toBe("The table of this run cannot be read. The file summary.md in the outputs has the values.");
  expect(beside).toHaveLength(123);
  // Every case stopped: the red box says why, and a table of empty rows says nothing.
  await show(table({ values: [value("Delay", { verdict: "none", cases: measured(2, () => [null, null]) })] }), run({ id: "cace-3" }));
  expect([host.textContent, beside.length]).toEqual(["", 123]);
});

it("shows nothing for another run or one that goes on, and hides the files of the cases while it reads", async () => {
  for (const more of [{ kind: "monte_carlo" }, { status: "running", artifacts: [] }, { status: "cancelled" }, { artifacts: [] }] as Partial<Job>[]) {
    expect(await show(table(), run(more))).not.toHaveBeenCalled();
    expect(host.textContent).toBe("");
  }
  vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
  await act(async () => root.render(<Shown job={run({ id: "cace-9" })} />));
  expect([host.textContent, beside]).toEqual(["", ["summary.md", "cases.json", "simulation_summary.csv"]]);
});
