// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { Job, ProjectOverview } from "../types";
import { ResultsBrowser } from "./ResultsBrowser";
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
// The runs that came with a folder are read beside the list: none here (EarlierRuns.test.tsx covers them).
vi.spyOn(api, "earlierRuns").mockResolvedValue({ runs: [], notShown: 0 });
const job = (id: string, projectRoot = "A"): Job => ({ id, projectRoot, runName: `Run ${id}`, kind: "simulation", status: "succeeded", artifacts: [{ name: `${id}.vcd`, path: `${id}.vcd`, mediaType: "text/plain" }], logs: [], startedAt: null, completedAt: null } as unknown as Job);
it("uses exact run filters and navigates to findings without starting tools", async () => {
  const listing = vi.spyOn(api, "listJobs").mockResolvedValue([job("run-1"), job("run-10")]);
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host), review = vi.fn();
  try {
    await act(async () => root.render(<ResultsBrowser root="A" descriptorPath="A/a.sbproj" filter={{ text: "", runId: "run-1", nonce: 1 }} onOpen={() => {}} onPin={() => {}} onReview={review} />));
    expect(host.textContent).toContain("run-1.vcd"); expect(host.textContent).not.toContain("run-10.vcd");
    await act(async () => [...host.querySelectorAll("button")].find(button => button.textContent === "Review findings")!.click());
    expect(review).toHaveBeenCalledWith(expect.objectContaining({ id: "run-1" }));
    await act(async () => [...host.querySelectorAll("button")].find(button => button.textContent === "Clear filters")!.click());
    expect(host.textContent).toContain("run-10.vcd");
  } finally { await act(async () => root.unmount()); host.remove(); listing.mockRestore(); }
});
it("does not expose old project artifacts while the next project's history loads", async () => {
  let answer: (value: Job[]) => void = () => {};
  const listing = vi.spyOn(api, "listJobs").mockResolvedValueOnce([job("old")]).mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  const render = (project: string) => <ResultsBrowser root={project} descriptorPath={`${project}/p.sbproj`} onOpen={() => {}} onPin={() => {}} />;
  try {
    await act(async () => root.render(render("A"))); expect(host.textContent).toContain("old.vcd");
    await act(async () => root.render(render("B"))); expect(host.textContent).not.toContain("old.vcd");
    await act(async () => answer([job("new", "B")])); expect(host.textContent).toContain("new.vcd");
  } finally { await act(async () => root.unmount()); host.remove(); listing.mockRestore(); }
});
it("says output for one and outputs for any other number", async () => {
  const two = { ...job("two"), artifacts: [job("a").artifacts[0], job("b").artifacts[0]] } as Job;
  const listing = vi.spyOn(api, "listJobs").mockResolvedValue([job("one"), two]);
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  const words = () => host.textContent ?? "";
  const only = (runId: string) => <ResultsBrowser key={runId} root="A" descriptorPath="A/a.sbproj" filter={{ text: "", runId, nonce: 1 }} onOpen={() => {}} onPin={() => {}} onReview={() => {}} />;
  try {
    await act(async () => root.render(only("one")));
    expect(words()).toMatch(/1 recorded output(?!s)/);
    expect(words()).toContain("1 matching output");
    expect(words()).not.toContain("1 matching outputs");
    await act(async () => root.render(only("two")));
    expect(words()).toContain("2 recorded outputs");
    expect(words()).toContain("2 matching outputs");
  } finally { await act(async () => root.unmount()); host.remove(); listing.mockRestore(); }
});

/** A list whose answers come when the test says so. */
function held() {
  const answers: ((value: Job[]) => void)[] = [];
  const listing = vi.spyOn(api, "listJobs").mockImplementation(() => new Promise(resolve => { answers.push(resolve); }));
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  const show = (revision: string) => act(async () => root.render(<ResultsBrowser root="A" descriptorPath="A/a.sbproj" revision={revision} onOpen={() => {}} onPin={() => {}} />));
  const answer = (jobs: Job[]) => act(async () => answers.shift()!(jobs));
  return { listing, host, show, answer, done: async () => { await act(async () => root.unmount()); host.remove(); listing.mockRestore(); } };
}
it("says that it is loading, and no count, until the first answer is there", async () => {
  const ui = held();
  try {
    await ui.show("1");
    expect(ui.host.textContent).toContain("Loading the outputs…");
    expect(ui.host.textContent).not.toContain("0 outputs");
    await ui.answer([job("one")]);
    expect(ui.host.textContent).toContain("1 matching output");
    expect(ui.listing).toHaveBeenCalledWith("A", expect.objectContaining({ logs: 100 }));
  } finally { await ui.done(); }
});
it("keeps the old list while it asks again, one question at a time", async () => {
  const ui = held();
  try {
    await ui.show("1"); await ui.answer([job("one")]);
    for (const revision of ["2", "3", "4", "5"]) await ui.show(revision);
    expect(ui.listing).toHaveBeenCalledTimes(2);
    expect(ui.host.textContent).toContain("one.vcd");
    expect(ui.host.textContent).not.toContain("0 ");
    await ui.answer([job("one")]); // what changed meanwhile is asked for once more, not three times
    expect(ui.listing).toHaveBeenCalledTimes(3);
    await ui.answer([job("one"), job("two")]);
    expect(ui.listing).toHaveBeenCalledTimes(3);
    expect(ui.host.textContent).toContain("two.vcd");
  } finally { await ui.done(); }
});
it("keeps the old list when it cannot be read again, and says so", async () => {
  const listing = vi.spyOn(api, "listJobs").mockResolvedValueOnce([job("one")]).mockRejectedValueOnce(new Error("No answer")).mockResolvedValue([job("two")]);
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  const show = (revision: string) => act(async () => root.render(<ResultsBrowser root="A" descriptorPath="A/a.sbproj" revision={revision} onOpen={() => {}} onPin={() => {}} />));
  try {
    await show("1"); await show("2");
    expect(host.textContent).toContain("one.vcd");
    expect(host.textContent).toContain("Run history could not be read.");
    await show("3");
    expect(host.textContent).toContain("two.vcd");
    expect(host.textContent).not.toContain("could not be read");
  } finally { await act(async () => root.unmount()); host.remove(); listing.mockRestore(); }
});
it("a run says the same word as on the overview, and only Finished without a verdict", async () => {
  const listing = vi.spyOn(api, "listJobs").mockResolvedValue([job("lint"), job("free"), job("older")]);
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  const run = (id: string, more: object) => ({ id, kind: "simulation", status: "succeeded", createdAt: "", ...more });
  const overview = { runs: [run("lint", { state: "review", checked: true }), run("free", { state: "passed", checked: false })], results: [] } as unknown as ProjectOverview;
  try {
    await act(async () => root.render(<ResultsBrowser root="A" descriptorPath="A/a.nanomuck" overview={overview} onOpen={() => {}} onPin={() => {}} onReview={() => {}} />));
    expect([...host.querySelectorAll(".result-run > summary small > span")].map(item => [item.textContent, item.getAttribute("title") !== null])).toEqual([["Needs review", false], ["Finished", false], ["Finished", true]]);
    expect(host.textContent).not.toContain("succeeded");
  } finally { await act(async () => root.unmount()); host.remove(); listing.mockRestore(); }
});

const files = (...paths: string[]) => paths.map(path => ({ name: path.split("/").at(-1)!, path, mediaType: "text/plain" }));
/** Thirteen AC runs of one circuit, newest first, as the service lists them. */
const spice = (minute: number, corner: string): Job => ({ ...job(`spice-${minute}`), kind: "analog_simulation", runName: `Check Filter · SPICE simulation · 11 Oct 2026, 07:${minute}:00 UTC`,
  runOptions: { analysis: "ac", circuit: "circuit.cir", corner }, artifacts: files(`.wafersmith/runs/spice-${minute}/simulation.cir`, `.wafersmith/runs/spice-${minute}/waveforms.csv`) } as unknown as Job);
async function shown(jobs: Job[], more: object = {}) {
  const listing = vi.spyOn(api, "listJobs").mockResolvedValue(jobs);
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  await act(async () => root.render(<ResultsBrowser root="A" descriptorPath="A/a.nanomuck" onOpen={() => {}} onPin={() => {}} onReview={() => {}} {...more} />));
  const cards = () => [...host.querySelectorAll<HTMLDetailsElement>(".result-run")];
  const search = (text: string) => act(async () => {
    const field = host.querySelector<HTMLInputElement>('input[aria-label="Search results"]')!;
    expect(field.labels?.[0]?.textContent).toBe("Search results"); // the lesson calls the field so
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, text); field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return { host, cards, search, fold: (at: number, open: boolean) => act(async () => { cards()[at]!.open = open; cards()[at]!.dispatchEvent(new Event("toggle")); }),
    again: () => act(async () => [...host.querySelectorAll("button")].find(item => item.textContent === "Refresh")!.click()),
    files: (at: number) => [...cards()[at]!.querySelectorAll(".result-library-list article > button:first-child strong")].map(item => item.textContent),
    done: async () => { await act(async () => root.unmount()); host.remove(); listing.mockRestore(); } };
}
it("puts the files into the card of their run, the newest run open and the older ones folded", async () => {
  const ui = await shown(Array.from({ length: 13 }, (_, at) => spice(40 - at, at % 2 ? "ss" : "tt")));
  try {
    expect(ui.cards()).toHaveLength(13);
    expect(ui.cards().map(card => card.open)).toEqual([true, ...Array(12).fill(false)]);
    // The curve before the circuit, and both before the other buttons of the run.
    expect(ui.files(0)).toEqual(["waveforms.csv", "simulation.cir"]);
    expect([...ui.cards()[0]!.querySelectorAll("button")].map(item => item.textContent).findIndex(text => text === "Review findings")).toBe(4);
    expect(ui.cards().slice(0, 2).map(card => card.querySelector("summary strong")!.textContent)).toEqual(["AC, circuit.cir, tt", "AC, circuit.cir, ss"]);
    // A card that the person opened or closed stays so when the list is read again.
    await ui.fold(0, false); await ui.fold(2, true); await ui.again();
    expect(ui.cards().map(card => card.open).slice(0, 4)).toEqual([false, false, true, false]);
  } finally { await ui.done(); }
});
it("a search shows the found files under their run, and only those runs", async () => {
  const wave = { ...job("late"), artifacts: files("late.log", "late.vcd") } as Job;
  const ui = await shown([spice(40, "tt"), { ...job("dead"), status: "failed", error: "It did not compile.", artifacts: [] } as Job, wave]);
  try {
    await ui.search("vcd");
    expect(ui.cards().map(card => [card.open, card.querySelector("summary strong")!.textContent])).toEqual([[true, "Run late"]]);
    expect(ui.files(0)).toEqual(["late.vcd"]);
    expect(ui.cards()[0]!.textContent).toContain("1 of 2 recorded outputs");
    await ui.search("compile");
    expect(ui.cards().map(card => card.querySelector("summary strong")!.textContent)).toEqual(["Run dead"]);
    await ui.search("circuit.cir, tt");
    expect(ui.files(0)).toHaveLength(2);
  } finally { await ui.done(); }
});
it("the newest run says why it failed, and the newest files stay in sight below it", async () => {
  const ui = await shown([{ ...job("dead"), status: "failed", error: "It did not compile.", logs: ["%Error: a.sv:1"], artifacts: [] } as Job, job("one"), job("two")]);
  try {
    expect(ui.cards().map(card => card.open)).toEqual([true, true, false]);
    expect(ui.cards()[0]!.querySelector("p")!.textContent).toBe("It did not compile.");
    expect(ui.cards()[0]!.querySelector("pre")!.textContent).toContain("%Error: a.sv:1");
  } finally { await ui.done(); }
});
it("the files of a chip build: the results first, the timing reports folded by case", async () => {
  const at = ".wafersmith/runs/asic-9/design/runs/asic-9", reports = ["checks.rpt", "clock.rpt", "max.rpt", "min.rpt", "power.rpt"];
  const build = { ...job("asic-9"), kind: "asic_flow", artifacts: files(`${at}/06-yosys-synthesis/chip_top.nl.v`, `${at}/final/metrics.json`, `${at}/final/gds/chip_top.gds`, `${at}/final/nl/chip_top.nl.v`,
    ...["12-openroad-staprepnr/nom_ss_125C_4v50", "54-openroad-stapostpnr/max_ss_125C_4v50", "54-openroad-stapostpnr/min_ff_n40C_5v50"].flatMap(step => reports.map(name => `${at}/${step}/${name}`))) } as Job;
  const ui = await shown([build]);
  try {
    const cases = () => [...ui.cards()[0]!.querySelectorAll<HTMLDetailsElement>(".run-case")];
    expect(ui.files(0).slice(0, 4)).toEqual(["chip_top.gds", "chip_top.nl.v", "metrics.json", "chip_top.nl.v"]);
    expect(cases().map(item => [item.open, item.querySelector("summary strong")!.textContent])).toEqual([
      [false, "Timing after layout: hot and slow, 125 °C, 4.5 V, slow wires"], [false, "Timing after layout: cold and fast, -40 °C, 5.5 V, fast wires"],
      [false, "Timing before layout: hot and slow, 125 °C, 4.5 V, typical wires"]]);
    const names = [...ui.host.querySelectorAll(".result-library-list article > button:first-child")].map(item => item.textContent);
    expect(new Set(names).size).toBe(19);
    await ui.search("asic");
    expect(cases().every(item => item.open)).toBe(true);
  } finally { await ui.done(); }
});
