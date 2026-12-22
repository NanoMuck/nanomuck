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
    expect(words()).toContain("1 recorded outputReview findings");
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
    expect([...host.querySelectorAll(".result-run-navigation article small > span")].map(item => [item.textContent, item.getAttribute("title") !== null])).toEqual([["Needs review", false], ["Finished", false], ["Finished", true]]);
    expect(host.textContent).not.toContain("succeeded");
  } finally { await act(async () => root.unmount()); host.remove(); listing.mockRestore(); }
});
