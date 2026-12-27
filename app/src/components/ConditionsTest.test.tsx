// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { Job, ProjectInfo } from "../types";
import { CharacterizationPanel } from "./CharacterizationPanel";
// @ts-ignore Node built-ins have no types here.
const { readFileSync } = await import("node:fs");

vi.mock("../api/client", () => ({ api: { listJobs: vi.fn(), getJob: vi.fn(), conditions: vi.fn(), startConditions: vi.fn(), cancelJob: vi.fn(),
  artifactUrl: (id: string, path: string) => `/${id}/${path}`, ngspiceStatus: vi.fn(), caceStatus: vi.fn(), health: vi.fn() } }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const NAME = "Test hot, cold, slow, fast";
const CORNERS = [["tt", "typical transistors (tt)"], ["ss", "slow transistors (ss)"], ["ff", "fast transistors (ff)"], ["sf", "fast n / slow p transistors (sf)"], ["fs", "slow n / fast p transistors (fs)"]].map(([id, words]) => ({ id: id!, words: words! }));
const OFFER = { corners: CORNERS, temperatures: [-40, 27, 125], factors: [0.9, 1, 1.1], most: 200, supply: "source:vdd" as string | null,
  supplies: [{ id: "source:vdd", name: "Vdd", value: 1.8 }, { id: "param:vio", name: ".param VIO", value: 3.3 }] };
const ALL = { corners: ["tt", "ss", "ff", "sf", "fs"], temperatures: [-40, 27, 125], supply: "source:vdd", factors: [0.9, 1, 1.1] };
const LIMIT = { name: "gain", signal: "v(out)", at: "1u", minimum: 1 };
const project = (analog: object = {}) => ({ root: "/p", descriptorPath: "/p/p.sbproj", descriptor: { name: "P", analog: { engine: "ngspice", netlist: "a.cir", pdk: "sky130A",
  analysis: { type: "transient", step: "1n", stop: "1u", signals: ["v(out)"] }, checks: [LIMIT], ...analog } } }) as unknown as ProjectInfo;
const run = (more: Partial<Job> = {}) => ({ id: "cond-1", kind: "conditions", status: "succeeded", stage: "completed", projectRoot: "/p", createdAt: "2026-12-27T00:00:00Z", artifacts: [], logs: [], commands: [], ...more }) as unknown as Job;

let root: Root | null = null;
const onOutput = vi.fn(), onSettings = vi.fn(), beforeRun = vi.fn().mockResolvedValue(undefined);
const settle = () => act(async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); });
async function draw(info = project(), tab: "analog" | "runs" = "analog", saved = "") {
  await act(async () => { root!.render(<CharacterizationPanel embedded saved={saved} project={info} initialTab={tab} beforeRun={beforeRun} onOutput={onOutput} onSource={vi.fn()} onNative={vi.fn()} onTimingNative={vi.fn()} onSettings={onSettings} />); });
  await settle();
}
async function show(info = project(), jobs: Job[] = [], tab: "analog" | "runs" = "analog") {
  vi.mocked(api.listJobs).mockResolvedValue(jobs);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await draw(info, tab);
}
beforeEach(() => {
  for (const probe of [api.ngspiceStatus, api.caceStatus]) vi.mocked(probe).mockResolvedValue({ name: "tool", available: true, version: null, detail: "" });
  vi.mocked(api.conditions).mockResolvedValue(OFFER);
  vi.mocked(api.startConditions).mockResolvedValue(run({ status: "running", stage: "case 7/45", startedAt: new Date().toISOString() }));
});
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = null; vi.clearAllMocks(); vi.unstubAllGlobals(); document.body.innerHTML = ""; });

const card = () => document.querySelector<HTMLElement>(`article[aria-label="${NAME}"]`)!;
const start = () => [...card().querySelectorAll("button")].find(item => item.textContent === NAME)!;
const count = () => card().querySelector('[role="status"]')!.textContent;
const box = (label: string) => [...card().querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find(item => item.closest("label")!.textContent === label)!;
const tick = (label: string) => act(async () => box(label).click());
const type = (field: HTMLInputElement | HTMLSelectElement, value: string) => act(async () => {
  const kind = field instanceof HTMLSelectElement ? HTMLSelectElement : HTMLInputElement;
  Object.getOwnPropertyDescriptor(kind.prototype, "value")!.set!.call(field, value);
  field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
});
const temperature = (at: number) => card().querySelector<HTMLInputElement>(`input[aria-label="Temperature ${at}"]`)!;
const supply = () => card().querySelector<HTMLSelectElement>("select")!;
const press = () => act(async () => { start().click(); });

describe("the choices of the test in every condition", () => {
  it("begins with everything, says how many runs that is and starts them", async () => {
    await show();
    expect(CORNERS.map(({ words }) => box(words).checked)).toEqual([true, true, true, true, true]);
    expect([1, 2, 3].map(at => temperature(at).value)).toEqual(["-40", "27", "125"]);
    expect([...supply().options].map(option => option.text)).toEqual(["Leave the supply as it is", "Vdd, 1.8 V", ".param VIO, 3.3 V"]);
    expect([supply().value, count()]).toEqual(["source:vdd", "5 x 3 x 3 = 45 runs"]);
    expect([box("1.62 V").checked, box("1.8 V").checked, box("1.98 V").checked]).toEqual([true, true, true]);
    await press();
    expect(beforeRun).toHaveBeenCalled();
    expect(api.startConditions).toHaveBeenCalledWith("/p/p.sbproj", ALL);
    expect(document.querySelector('[role="tab"][aria-selected="true"]')!.textContent).toContain("Runs");
    expect(document.querySelector('[aria-label="Selected run"]')!.textContent).toMatch(/Running for .*s\. Now case 7\/45\./);
  });

  it("counts what is left of the corners, temperatures and supply voltages", async () => {
    await show();
    await tick(CORNERS[3]!.words); await tick("1.62 V");
    await type(temperature(1), "");
    expect(count()).toBe("4 x 2 x 2 = 16 runs");
    await type(supply(), "param:vio");
    expect(box("2.97 V").checked).toBe(false);
    await type(supply(), "");
    expect(count()).toBe("4 x 2 = 8 runs");
    await type(temperature(2), "125"); // the same as the third one: one case
    expect(count()).toBe("4 x 1 = 4 runs");
    await press();
    expect(api.startConditions).toHaveBeenCalledWith("/p/p.sbproj", { corners: ["tt", "ss", "ff", "fs"], temperatures: [125], supply: null, factors: [1] });
  });

  it("says beside the button what is missing", async () => {
    await show();
    const why = () => [start().disabled, start().title];
    for (const { words } of CORNERS) await tick(words);
    expect(why()).toEqual([true, "Choose at least one corner."]);
    await tick(CORNERS[0]!.words);
    for (const words of ["1.62 V", "1.8 V", "1.98 V"]) await tick(words);
    expect(why()).toEqual([true, "Choose at least one supply voltage."]);
    await tick("1.8 V");
    for (const at of [1, 2, 3]) await type(temperature(at), "");
    expect(why()).toEqual([true, "Give at least one temperature."]);
    await type(temperature(2), "400");
    expect(start().disabled).toBe(true);
    expect(start().title).toMatch(/^Temperature 2: /);
    await type(temperature(2), "85");
    expect([start().disabled, count()]).toEqual([false, "1 x 1 x 1 = 1 run"]);
  });

  it("has no corners without a process kit, and leaves the supply when there is none to choose", async () => {
    vi.mocked(api.conditions).mockResolvedValue({ ...OFFER, corners: [], supplies: [], supply: null });
    await show(project({ pdk: undefined }));
    expect(card().textContent).not.toContain("transistors (tt)");
    expect([...supply().options].map(option => option.text)).toEqual(["Leave the supply as it is"]);
    expect(count()).toBe("3 runs");
    await press();
    expect(api.startConditions).toHaveBeenCalledWith("/p/p.sbproj", { corners: [], temperatures: [-40, 27, 125], supply: null, factors: [1] });
  });

  it("does not guess between two sources", async () => {
    vi.mocked(api.conditions).mockResolvedValue({ ...OFFER, supply: null });
    await show();
    expect([supply().value, count()]).toEqual(["", "5 x 3 = 15 runs"]);
  });

  it("begins with the choice of the last such run, as far as the circuit still has it", async () => {
    const conditions = { corners: ["ss"], temperatures: [0, 85], supply: "param:vio", factors: [0.9] };
    await show(project(), [run({ id: "cond-1", createdAt: "2026-12-26T00:00:00Z", runOptions: { conditions: ALL } }), run({ id: "cond-2", runOptions: { conditions } })]);
    expect([count(), supply().value, temperature(3).value]).toEqual(["1 x 2 x 1 = 2 runs", "param:vio", ""]);
    await act(async () => root!.unmount()); document.body.innerHTML = "";
    await show(project(), [run({ runOptions: { conditions: { ...conditions, supply: "source:gone", corners: ["xx"] } } })]);
    expect([supply().value, count()]).toEqual(["source:vdd", "5 x 2 x 1 = 10 runs"]);
  });

  it("without a limit the button stays and the sentence leads to the limits", async () => {
    await show(project({ checks: undefined }));
    expect([start().disabled, start().title]).toEqual([true, "Needs a limit on a curve of this analysis."]);
    expect(api.conditions).not.toHaveBeenCalled();
    await act(async () => { [...card().querySelectorAll("button")].find(item => item.textContent === "Set up in Project settings")!.click(); });
    expect(onSettings).toHaveBeenCalledWith("analog", "analog.checks");
    await act(async () => root!.unmount()); document.body.innerHTML = "";
    await show(project({ checks: [{ ...LIMIT, analysis: "ac" }] }));
    expect(start().title).toBe("Needs a limit on a curve of this analysis.");
  });

  it("says why the circuit could not be read", async () => {
    vi.mocked(api.conditions).mockRejectedValue(new Error("The project file is damaged."));
    await show();
    expect(start().title).toBe("The project file is damaged.");
  });

  const VDD = (value: number) => ({ ...OFFER, supplies: [{ ...OFFER.supplies[0]!, value }, OFFER.supplies[1]!] });
  const volts = () => [...card().querySelectorAll("fieldset")].at(-1)!.textContent!.match(/[\d.]+ V/g)!.slice(-3);
  const alert = () => card().querySelector('[role="alert"]')?.textContent;
  it("reads the circuit again when a file was saved, and keeps what the person has chosen", async () => {
    const info = project(); // saving a circuit file makes no new project
    await show(info);
    await tick("1.62 V"); await type(temperature(1), "0");
    vi.mocked(api.conditions).mockResolvedValue(VDD(3.3));
    await draw(info); // drawn again without a saved file
    expect([vi.mocked(api.conditions).mock.calls.length, volts()]).toEqual([1, ["1.62 V", "1.8 V", "1.98 V"]]);
    await draw(info, "analog", "Vdd vdd 0 3.3");
    expect(api.conditions).toHaveBeenCalledTimes(2);
    expect([volts(), supply().selectedOptions[0]!.text, alert()]).toEqual([["2.97 V", "3.3 V", "3.63 V"], "Vdd, 3.3 V", undefined]);
    expect([box("2.97 V").checked, box("3.3 V").checked, temperature(1).value]).toEqual([false, true, "0"]);
  });

  it("does not start with another voltage than the card has: it shows the new ones, and the next press starts", async () => {
    await show();
    beforeRun.mockImplementationOnce(async () => { vi.mocked(api.conditions).mockResolvedValue(VDD(3.3)); }); // saves the text of the editor
    await press(); await settle();
    expect(api.startConditions).not.toHaveBeenCalled();
    expect([volts(), alert()]).toEqual([["2.97 V", "3.3 V", "3.63 V"], "The circuit has changed: look at the supply and its voltages, then press the button again."]);
    expect([start().disabled, document.activeElement!.getAttribute("role")]).toEqual([false, "alert"]); // the button stands behind it
    await tick("2.97 V");
    expect(alert()).toBeUndefined(); // the person has looked
    await press(); await settle();
    expect(api.startConditions).toHaveBeenCalledExactlyOnceWith("/p/p.sbproj", { ...ALL, factors: [1, 1.1] });
  });

  it("does not start when the chosen source is gone either", async () => {
    await show();
    vi.mocked(api.conditions).mockResolvedValue({ ...OFFER, supplies: [OFFER.supplies[1]!], supply: "param:vio" });
    await press(); await settle();
    expect(api.startConditions).not.toHaveBeenCalled();
    expect([supply().value, volts(), alert() !== undefined]).toEqual(["param:vio", ["2.97 V", "3.3 V", "3.63 V"], true]);
    await press(); await settle();
    expect(api.startConditions).toHaveBeenCalledExactlyOnceWith("/p/p.sbproj", { ...ALL, supply: "param:vio" });
  });

  it("can be used with the keyboard and by a screen reader", async () => {
    await show();
    const fields = [...card().querySelectorAll<HTMLElement>("input, select")];
    expect(fields).toHaveLength(12);
    expect(fields.every(field => field.tabIndex === 0)).toBe(true);
    expect([...card().querySelectorAll("fieldset")].map(set => set.querySelector("legend")!.textContent)).toEqual(["Corners", "Temperatures", "Supply"]);
    expect(supply().closest("label")!.textContent).toContain("Source");
    start().focus();
    expect(document.activeElement).toBe(start());
  });
});

describe("the result", () => {
  const where = "slow transistors (ss), 125 °C, supply 1.62 V";
  const table = { cases: [{ at: "typical transistors (tt), 27 °C, supply 1.8 V", given: "", folder: "case-001", files: ["simulation.cir", "waveforms.csv"] },
    { at: where, given: "", folder: "case-002", files: ["simulation.cir", "waveforms.csv"] },
    { at: "fast transistors (ff), 27 °C, supply 1.8 V", given: "", folder: "case-003", files: ["simulation.cir"], problem: "The simulator found no solution: Timestep too small" }],
    values: [{ name: "gain", limit: "at least 40", lowest: "38.1", typical: "41", highest: "41", verdict: "outside", why: "1 of 3 cases is not solved", aim: "v(out), at 1 us", gone: 1,
      cases: [{ case: 2, value: null, room: null, outside: false }, { case: 1, value: "38.1", room: "1.9 under the limit", outside: true }, { case: 0, value: "41", room: "1 to spare", outside: false }] }] };
  const base = ".wafersmith/runs/cond-1/", finished = (more: Partial<Job> = {}) => run({ status: "failed", error: "1 of 3 cases is outside the limits.",
    artifacts: [{ name: "cases.json", path: `${base}cases.json`, mediaType: "application/json" }, { name: "waveforms.csv", path: `${base}case-001/waveforms.csv`, mediaType: "text/csv; profile=waveform" }], ...more });
  const open = async (job: Job, answer: object = table) => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => answer })));
    await show(project(), [job], "runs");
    await type(document.querySelector<HTMLSelectElement>('select[aria-label="Saved runs"]')!, job.id); await settle();
  };
  const shown = () => document.querySelector<HTMLElement>(".cace-cases")!;

  it("is the table of a CACE run with the words of this test", async () => {
    await open(finished());
    expect(shown().textContent).not.toMatch(/data sheet|CACE/);
    expect([...shown().querySelectorAll("thead th")].map(cell => cell.textContent)).toEqual(["Value", "Limit", "Lowest", "Typical", "Highest", "Worst case", "Result"]);
    expect([...shown().querySelector("tbody tr")!.children].map(cell => cell.textContent)).toEqual(["gain", "at least 40v(out), at 1 us", "38.1", "41", "41", `${where}1.9 under the limit`, "Outside1 of 3 cases is not solved"]);
    expect(shown().textContent).toContain("Typical is the case with typical transistors, 27 °C and the supply as it is");
  });

  it("shows behind a value its cases, a case without a solution first and with its reason", async () => {
    await open(finished());
    await act(async () => { [...shown().querySelectorAll("button")].find(item => item.textContent === "gain")!.click(); });
    const rows = [...shown().querySelectorAll("li")].map(item => item.textContent);
    expect(rows[0]).toBe("Not solved: fast transistors (ff), 27 °C, supply 1.8 VThe simulator found no solution: Timestep too smallsimulation.cir");
    expect(rows[1]).toBe(`38.1, 1.9 under the limit: ${where}simulation.cirwaveforms.csv`);
    await act(async () => { shown().querySelector<HTMLButtonElement>(`button[aria-label="Open waveforms.csv, ${where}"]`)!.click(); });
    expect(onOutput.mock.calls[0]![1]).toMatchObject({ path: `${base}case-002/waveforms.csv` });
  });

  it("is there too when no case has a solution", async () => {
    const lost = { cases: [table.cases[2]!], values: [{ ...table.values[0]!, lowest: null, typical: null, highest: null, verdict: "none", cases: [{ case: 0, value: null, room: null, outside: false }] }] };
    await open(finished(), lost);
    expect(shown().textContent).toContain("1 of 1 case gave no value");
    await act(async () => { shown().querySelector<HTMLButtonElement>("tbody button")!.click(); });
    expect(shown().querySelector("li")!.textContent).toContain("Timestep too small");
    expect(shown().textContent).not.toContain("CACE");
  });

  const again = () => [...document.querySelectorAll("button")].find(item => item.textContent === "Run again")!;
  it("runs again with the choice of the run that is shown", async () => {
    const conditions = { corners: ["ff"], temperatures: [0], supply: null, factors: [1] };
    await open(finished({ runOptions: { conditions } }));
    await act(async () => { again().click(); });
    expect(api.startConditions).toHaveBeenCalledWith("/p/p.sbproj", conditions);
  });

  it("runs again too when the run was stopped before it began, and says so when it has no choice", async () => {
    const stopped: Partial<Job> = { status: "cancelled", artifacts: [], error: "Cancelled by user" };
    await open(finished({ ...stopped, runOptions: { circuit: "a.cir", conditions: ALL } }));
    await act(async () => { again().click(); });
    expect(api.startConditions).toHaveBeenCalledExactlyOnceWith("/p/p.sbproj", ALL);
    await act(async () => root!.unmount()); document.body.innerHTML = "";
    await open(finished({ ...stopped, runOptions: null }));
    expect([again().disabled, again().title]).toEqual([true, "This run did not keep its choices. Choose them again under Analog characterization."]);
    expect(api.conditions).not.toHaveBeenCalled(); // so nothing may say that the circuit is being read
    expect(document.body.textContent).not.toContain("being read");
  });

  it("says why a high output can be outside only when other supplies were tried", async () => {
    const hint = () => shown().querySelector("table")!.previousElementSibling!.textContent!.includes("Its limit needs room for the lowest and the highest supply."); // before the table: there the red result is read
    for (const [conditions, said] of [[ALL, true], [{ ...ALL, factors: [1] }, false], [{ ...ALL, supply: null }, false]] as const) {
      await open(finished({ runOptions: { conditions: { ...conditions, factors: [...conditions.factors] } } }));
      expect(hint()).toBe(said);
      await act(async () => root!.unmount()); document.body.innerHTML = "";
    }
    await open(finished({ runOptions: { conditions: ALL } }), { ...table, values: [{ ...table.values[0]!, verdict: "inside" }] });
    expect(hint()).toBe(false);
  });
});

it("breaks into lines in a window of 320 px instead of growing past it", () => {
  const css = readFileSync("src/components/conditions-test.css", "utf8");
  expect(css).toMatch(/fieldset \{[^}]*flex-wrap: wrap;[^}]*min-width: 0;/);
  expect(css).toMatch(/select \{[^}]*max-width: 100%;/);
  expect([...css.matchAll(/[^-]width: (\S+);/g)].map(match => match[1])).toEqual(["5rem"]); // one field for a temperature
});
