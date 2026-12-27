// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { Problem } from "../types";
import { ProblemsDock } from "./ProblemsDock";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root | null = null;
async function mount(problems: Problem[], onAction = vi.fn()) {
  const host = document.createElement("div"); document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<ProblemsDock tab="problems" problems={problems} runs={[]} height={220} onTab={vi.fn()} onAction={onAction}
    onWaive={vi.fn()} onRemoveWaiver={vi.fn()} onOpenRun={vi.fn()} onCancelRun={vi.fn()} onClose={vi.fn()} onResizeStart={vi.fn()} />));
  return host;
}
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = null; document.body.innerHTML = ""; });

const row = (id: string, more: Partial<Problem>): Problem => ({ id, source: "simulation", severity: "warning", message: id, scope: "current", ...more });
const words = (host: HTMLElement) => [...host.querySelectorAll(".problem-status")].map(item => item.textContent);

it("has one word for each kind of finding, and a person decides only where it says so", async () => {
  const host = await mount([
    row("a", { severity: "error", kind: "broken" }), row("b", { severity: "error", kind: "undecided" }), row("c", { severity: "error", kind: "tool" }),
    row("d", { kind: "tool" }), row("e", { kind: "warning" }), row("f", { kind: "judge" }), row("g", { severity: "info", kind: "note" }),
    row("h", { severity: "info", kind: "note", scope: "historical" }),
    row("i", { source: "build", severity: "info", kind: "note", scope: "historical" }), // an earlier build: there is a newer one, so nothing is to be repeated
  ]);
  expect(words(host)).toEqual(["Failed", "Not decided", "Not checked", "Not checked", "Warning", "Needs review", "Info", "Out of date", "Info"]);
  // The colour still says how much it holds up: what was not checked does not look harmless.
  expect([...host.querySelectorAll(".problem-status .ui-chip")].map(item => item.getAttribute("data-status"))).toEqual(
    ["failed", "failed", "failed", "needs-review", "needs-review", "needs-review", "out-of-date"]);
  expect([...host.querySelectorAll(".severity-filters button")].map(item => item.textContent)).toEqual(["Errors 3", "To look at 3", "Info 3"]);
});

it("keeps the old words for a service that names no kind", async () => {
  expect(words(await mount([row("a", { severity: "error" }), row("b", {})]))).toEqual(["Failed", "Needs review"]);
});

it("names the other tools that found the same", async () => {
  const seen = [{ job: "lint-1", label: "RTL lint" }, { job: "sim-1", label: "RTL simulation" }, { job: "formal-1", label: "Formal check" }];
  const host = await mount([row("a", { job: "lint-1", runName: "CPU · RTL lint", file: "src/a.v", line: 3, seen })]);
  expect(host.textContent).toContain("Also found by: RTL simulation, Formal check");
  expect(host.querySelectorAll(".problem")).toHaveLength(1);
});

it("says why an entry about an older file is out of date", async () => {
  const hint = "The file has changed since this run, so this line may be right by now. Run it again to know.";
  const host = await mount([row("a", { severity: "info", scope: "historical", hint, file: "src/a.v", line: 3 }),
    row("b", { source: "build", severity: "info", scope: "historical", hint: "Lengthen the clock period." })]);
  expect(host.textContent).toContain(hint);
  expect(host.textContent).not.toContain("Lengthen");  // no advice for an earlier build
});

it("keeps the tool's own words of an entry in plain words behind Details", async () => {
  const said = ["%Warning-WIDTHTRUNC: src/a.v:3:5: Operator ASSIGN expects 8 bits", "%Warning-WIDTHTRUNC: src/a.v:9:5: Operator ASSIGN expects 8 bits"];
  const host = await mount([{ ...row("a", { message: "sum has 9 bits here, but 8 are expected (2 times)." }), said } as Problem, row("b", {})]);
  const [own, ...more] = host.querySelectorAll<HTMLDetailsElement>(".problem details");
  expect([own!.open, own!.querySelector("summary")!.textContent, [...own!.querySelectorAll("code")].map(line => line.textContent), more]).toEqual(
    [false, "Details: the tool's own words", said, []]);
});

it("leads along the steps of a loop, each to its line", async () => {
  const onAction = vi.fn();
  const loop = [{ file: "src/a.v", line: 2, text: "back" }, { file: "src/a.v", line: 4, text: "Here sum is made from back." }, { file: "src/b.v", line: 7, text: "Here back is made from sum." },
    { file: null, line: null, text: "3 more steps stand in the log of the run." }];
  const problem = row("a", { file: "src/a.v", line: 2, action: "open.file", loop });
  const host = await mount([problem], onAction);
  expect(host.querySelector(".loop-steps summary")!.textContent).toBe("Follow the loop, step by step");
  const steps = [...host.querySelectorAll(".loop-steps li")];
  expect(steps.map(item => item.textContent)).toEqual(["backsrc/a.v:2", "Here sum is made from back.src/a.v:4", "Here back is made from sum.src/b.v:7", "3 more steps stand in the log of the run."]);
  expect(host.querySelector(".loop-steps")!.textContent).toContain("Then it begins again at the first step.");
  await act(async () => steps[2].querySelector("button")!.click());
  expect(onAction).toHaveBeenCalledTimes(1);
  expect(onAction).toHaveBeenCalledWith({ ...problem, action: "open.file", file: "src/b.v", line: 7 });
  expect(steps[3].querySelector("button")).toBeNull();
});
