// @vitest-environment jsdom
// The list that the button "Review 2 findings" opens: it speaks about the build that the button speaks about.
import { act } from "react";
import { expect, it, vi } from "vitest";
import { openFindings } from "../ide/nextStep";
import type { Problem, ProjectRun } from "../types";
import { mount } from "../ui/testing";
import { ProblemsDock } from "./ProblemsDock";

const finding = (id: string, job: string, more: Partial<Problem> = {}): Problem => ({ id, source: "build", severity: "warning", message: `${id} is late`, job, scope: "current", ...more });
const note: Problem = { id: "note", source: "design", severity: "info", message: "A note", scope: "current" };
const earlier = finding("earlier", "asic-1", { scope: "historical", severity: "info" });
const dock = (problems: Problem[], more: object = {}) => <ProblemsDock tab="problems" problems={problems} runs={[]} height={220} onTab={vi.fn()} onAction={vi.fn()} onWaive={vi.fn()}
  onRemoveWaiver={vi.fn()} onOpenRun={vi.fn()} onCancelRun={vi.fn()} onClose={vi.fn()} onResizeStart={vi.fn()} initialOpen={{ job: "asic-1" }} {...more} />;
const rows = (host: Element) => [...host.querySelectorAll(".problem-message")].map(item => item.textContent);
const line = (host: Element) => host.querySelector(".dock-shown")?.textContent ?? null;
const press = (host: Element, name: string) => act(async () => { [...host.querySelectorAll("button")].find(item => item.textContent === name)!.click(); });
const all = "Show all";

it("follows the findings of the next build when that one has ended", async () => {
  const before = [finding("hold", "asic-1"), note], after = [finding("setup", "asic-2"), finding("slew", "asic-2"), note, earlier];
  const { host, rerender } = await mount(dock(before, { build: "asic-1" }));
  expect(line(host)).toContain("Shown: the 1 open finding");
  // The next build runs: the service calls the finding a note about an earlier build. Nobody has repaired it.
  await rerender(dock([finding("hold", "asic-1", { scope: "historical", severity: "info", message: "Earlier build asic-1: hold is late" }), note], { build: undefined, building: true }));
  expect(host.querySelector(".ui-empty")!.textContent).toMatch(/^\s*The next build has not ended yet\. Its findings appear here when it has ended\.\s*Show all$/);
  expect(host.textContent).not.toMatch(/No open finding is left|the 0 open findings|No problems match/);
  await rerender(dock(after, { build: "asic-2" }));
  expect(openFindings(after, "asic-2")).toHaveLength(2); // what the button counts
  expect(line(host)).toContain("Shown: the 2 open findings");
  expect(rows(host)).toEqual(["setup is late", "slew is late"]);
  await press(host, all);
  expect(rows(host)).toHaveLength(4);
  expect(line(host)).toBeNull();
});

it("goes when the next build has no open finding, and does not come back with a later one", async () => {
  const { host, rerender } = await mount(dock([finding("hold", "asic-1"), note], { build: "asic-1" }));
  await rerender(dock([note, earlier], { build: "asic-2" }));
  expect(rows(host)).toEqual(["A note", "earlier is late"]);
  expect(line(host)).toBeNull();
  await rerender(dock([finding("setup", "asic-3"), note], { build: "asic-3" }));
  expect(rows(host)).toHaveLength(2);
});

it("says that no open finding is left when the last one was accepted, and shows the others with one press", async () => {
  const { host, rerender } = await mount(dock([finding("hold", "asic-1"), note], { build: "asic-1" }));
  await rerender(dock([finding("hold", "asic-1", { waiver: { reason: "Fine", author: "A" } } as never), note], { build: "asic-1" }));
  expect(host.textContent).toContain("No open finding is left.");
  expect(host.textContent).not.toContain("the 0 open findings");
  await press(host, all);
  expect(rows(host)).toHaveLength(2);
});

it("does not say that nothing is open while any other run goes on or waits, because the service hides what that run found before", async () => {
  const proof: Problem = { id: "proof", source: "simulation", severity: "warning", kind: "undecided", message: "Not decided for 22 steps", job: "formal-1", scope: "current" };
  const run = (status: string, more: Partial<ProjectRun> = {}) => ({ id: "formal-2", kind: "digital_verification", label: "Proof", status, ...more }) as ProjectRun;
  const { host, rerender } = await mount(dock([proof, note], { build: "asic-1" }));
  expect(line(host)).toContain("Shown: the 1 open finding");
  const said = () => host.querySelector(".ui-empty")!.textContent!.replace(/\s+/g, " ").trim();
  for (const again of [run("running"), run("queued"), run("running", { id: "asic-2", kind: "asic_flow", partial: true, toStep: "OpenROAD.STAPrePNR" }), run("queued", { id: "sim-2", kind: "simulation" })]) {
    await rerender(dock([note], { build: "asic-1", runs: [again] }));
    expect(said()).toBe("A run has not ended yet. If it leaves an open finding, it appears here.Show all");
    await rerender(dock([], { build: "asic-1", runs: [again] })); // and no other row is left
    expect(said()).toBe("A run has not ended yet. If it leaves an open finding, it appears here.");
    expect(host.textContent).not.toMatch(/No open finding is left|0 open findings|No known problems/);
  }
  // A candidate of an experiment and a tool installation hide no finding.
  for (const other of [run("succeeded"), run("running", { experiment: { id: "e" } as never }), run("running", { support: true })]) {
    await rerender(dock([note], { build: "asic-1", runs: [other] }));
    expect(said()).toBe("No open finding is left. Show all");
    await rerender(dock([], { build: "asic-1", runs: [other] }));
    expect(said()).toBe("No open finding is left.");
  }
  await rerender(dock([{ ...proof, job: "formal-2" }, note], { build: "asic-1", runs: [run("succeeded")] }));
  expect(rows(host)).toEqual(["Not decided for 22 steps"]);
});

it("shows the earlier findings with one press while the next build runs, and claims nothing while the results are not read", async () => {
  const old = finding("hold", "asic-1", { scope: "historical", severity: "info" });
  const { host, rerender } = await mount(dock([old, note], { building: true }));
  await press(host, all);
  expect(rows(host)).toEqual(["hold is late", "A note"]);
  await rerender(<div />);
  await rerender(dock([note], { reading: true, initialOpen: {} }));
  expect(host.textContent).not.toMatch(/No open finding is left|the 0 open findings/);
});

it("does not call a finding repaired because the project has changed", async () => {
  const proof: Problem = { id: "proof", source: "simulation", severity: "warning", kind: "undecided", message: "Not decided for 22 steps", job: "formal-1", scope: "current" };
  const past = (hint: string): Problem => ({ ...proof, kind: undefined, severity: "info", scope: "historical", hint });
  const { host, rerender } = await mount(dock([proof, note], { build: "asic-1" }));
  const said = () => host.querySelector(".ui-empty")!.textContent!.replace(/\s+/g, " ").trim();
  await rerender(dock([past("This belongs to an older state of the project. Run it again."), note], { build: "asic-1" }));
  expect(said()).toBe("The project has changed since. What was found before belongs to an older state of it. Run that check again to see what is still open.Show all");
  // A check that the settings do not ask for any more is not to be run again.
  await rerender(dock([past("The project no longer asks for this check."), note], { build: "asic-1" }));
  expect(said()).toBe("No open finding is left. Show all");
});

it("does not say that the project has changed because of an old note that has nothing to do with this list", async () => {
  const said = (host: Element) => host.querySelector(".ui-empty")!.textContent!.replace(/\s+/g, " ").trim();
  const old = (job: string, message: string): Problem => ({ id: job, source: "simulation", severity: "info", message, job, scope: "historical", hint: "This belongs to an older state of the project. Run it again." });
  const lint = old("lint-1", "RTL lint: cancelled"), proof: Problem = { id: "formal-1", source: "simulation", severity: "error", message: "Formal check: failed", job: "formal-1", scope: "current" };
  const accepted = finding("hold", "asic-1", { waiver: { reason: "Fine", author: "A" } } as never);
  // The last finding of a current build is accepted, and nothing was changed.
  const { host, rerender } = await mount(dock([finding("hold", "asic-1"), lint], { build: "asic-1" }));
  await rerender(dock([accepted, lint], { build: "asic-1" }));
  expect(said(host)).toBe("No open finding is left. Show all");
  // The failed proof passes now, and an old note without a run is of no list.
  await rerender(<div />);
  await rerender(dock([proof, lint, { ...lint, id: "none", job: undefined }], { build: "asic-1" }));
  await rerender(dock([lint, { ...lint, id: "none", job: undefined }], { build: "asic-1" }));
  expect(said(host)).toBe("No open finding is left. Show all");
  // A proof that was open here gets old, and only then the last finding of the build is accepted.
  await rerender(<div />);
  await rerender(dock([finding("hold", "asic-1"), proof], { build: "asic-1" }));
  await rerender(dock([finding("hold", "asic-1"), old("formal-1", "Formal check: failed")], { build: "asic-1" }));
  await rerender(dock([accepted, old("formal-1", "Formal check: failed")], { build: "asic-1" }));
  expect(said(host)).toContain("The project has changed since.");
  // Opened again after the change: the finding of the build itself was never in this list, and it is still about it.
  await rerender(<div />);
  await rerender(dock([old("asic-1", "hold is late"), lint], { build: "asic-1" }));
  expect(said(host)).toContain("The project has changed since.");
  // The problems were closed while the proof got old, and the same list comes back.
  const same = { build: "asic-1", initialOpen: { job: "asic-1" } };
  await rerender(<div />);
  await rerender(dock([proof, lint], same));
  await rerender(<div />);
  await rerender(dock([old("formal-1", "Formal check: failed"), lint], same));
  expect(said(host)).toContain("The project has changed since.");
});

it("does not say that nothing is known to be wrong while a run goes on", async () => {
  const run = (status: string, more: Partial<ProjectRun> = {}) => ({ id: "formal-2", kind: "digital_verification", label: "Proof", status, ...more }) as ProjectRun;
  const { host, rerender } = await mount(<div />);
  const said = () => host.querySelector(".ui-empty")!.textContent!.replace(/\s+/g, " ").trim();
  for (const again of [run("running"), run("queued"), run("running", { id: "asic-2", kind: "asic_flow" })]) {
    await rerender(dock([], { initialOpen: null, runs: [again] }));
    expect(said()).toBe("A run has not ended yet. If it finds something, it appears here when it has ended.");
  }
  for (const other of [run("succeeded"), run("running", { support: true })]) {
    await rerender(dock([], { initialOpen: null, runs: [other] }));
    expect(said()).toBe("No known problems. Findings of runs and checks appear here.");
  }
  await rerender(dock([], { initialOpen: null, runs: [run("running")], reading: true }));
  expect(said()).toContain("Reading the project");
});

it("says how many open findings a filter hides, and shows them with one press", async () => {
  const problems = [finding("hold", "asic-1"), finding("setup", "asic-1", { severity: "error" }), note];
  const { host } = await mount(dock(problems, { build: "asic-1", initialOpen: null }));
  expect(line(host)).toBeNull();
  await act(async () => host.querySelector<HTMLButtonElement>('[data-severity="error"]')!.click());
  expect(line(host)).toBe("1 open finding is hidden by the filters. Show all");
  await act(async () => host.querySelector<HTMLButtonElement>('[data-severity="warning"]')!.click());
  expect(line(host)).toBe("2 open findings are hidden by the filters. Show all");
  await act(async () => host.querySelector<HTMLButtonElement>('[data-severity="info"]')!.click());
  expect(host.textContent).toContain("No problems match the filters.");
  await press(host, all);
  expect(rows(host)).toHaveLength(3);
});

it("calls a timing check of the history by its name, and not a part of a build", async () => {
  const run = (id: string, more: Partial<ProjectRun>): ProjectRun => ({ id, kind: "asic_flow", label: "ASIC build", status: "succeeded", partial: true, ...more });
  const { host } = await mount(dock([], { tab: "runs", initialOpen: null, runs: [run("asic-3", { toStep: "OpenROAD.STAPrePNR" }), run("asic-2", { toStep: "OpenROAD.CTS" }), run("asic-1", { partial: false })] }));
  expect([...host.querySelectorAll("tbody tr")].map(item => item.children[1]!.textContent)).toEqual(["Timing check", "ASIC build (partial)", "ASIC build"]);
});

it("stops a run of the history with the word Stop, once", async () => {
  const onCancelRun = vi.fn();
  const run = (id: string, more: Partial<ProjectRun>): ProjectRun => ({ id, kind: "asic_flow", label: "ASIC build", status: "running", ...more });
  const { host } = await mount(dock([], { tab: "runs", initialOpen: null, onCancelRun, runs: [run("asic-3", {}), run("asic-2", { stopping: true }), run("asic-1", { status: "succeeded" })] }));
  const buttons = [...host.querySelectorAll("tbody tr")].map(item => [...item.querySelectorAll("button")].map(each => each.textContent));
  expect(buttons[0]).toContain("Stop"); expect(buttons.flat()).not.toContain("Cancel");
  expect(buttons[1]).not.toContain("Stop"); expect(buttons[2]).not.toContain("Stop");
  await press(host, "Stop");
  expect(onCancelRun.mock.calls.map(([target]) => target.id)).toEqual(["asic-3"]);
});
