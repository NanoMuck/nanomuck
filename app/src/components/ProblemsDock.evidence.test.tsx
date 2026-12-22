// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Problem } from "../types";
import { formatWhen } from "../ide/dates";
import { ProblemsDock } from "./ProblemsDock";

// Vitest replaces CSS imports with an empty string, so the file is read from disk. Node built-ins have no types here.
// @ts-ignore
const { readFileSync } = await import("node:fs");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root | null = null;
async function mount(problems: Problem[], onOpenEvidence?: (problem: Problem) => void, onAction = vi.fn()) {
  const host = document.createElement("div"); document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(<ProblemsDock tab="problems" problems={problems} runs={[]} height={220} onTab={vi.fn()} onAction={onAction} onOpenEvidence={onOpenEvidence}
      onWaive={vi.fn()} onRemoveWaiver={vi.fn()} onOpenRun={vi.fn()} onCancelRun={vi.fn()} onClose={vi.fn()} onResizeStart={vi.fn()} />);
  });
  return host;
}
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = null; document.body.innerHTML = ""; });

// What the daemon lists for the recorded Counter build with a 1 ns clock: the run failed with no check recorded.
const failed: Problem = { id: "build-1", source: "build", severity: "error", message: "LibreLane exited with code 2", job: "asic-1", action: "run.steps", scope: "current" };
const check: Problem = { id: "build-asic-2-setup", source: "build", severity: "error", message: "Setup timing: Worst setup slack -2.788 ns", job: "asic-2", check: "setup", step: "55-openroad-stapostpnr", action: "run.steps", scope: "current" };
const design: Problem = { id: "d1", source: "design", severity: "error", message: "Module missing_block is not defined", file: "rtl/top.sv", line: 3, action: "open.file" };
const buildWithoutRun: Problem = { id: "b3", source: "build", severity: "info", message: "Stopped" };
const evidenceButtons = (host: HTMLElement) => [...host.querySelectorAll<HTMLButtonElement>("button.problem-evidence")];

it("gives the filter field and the source list the colours of the theme", async () => {
  const host = await mount([failed]);
  expect(host.querySelector(".problems-dock .dock-tabs input.dock-search")).not.toBeNull();
  expect(host.querySelector(".problems-dock .dock-tabs select")).not.toBeNull();
  const css = readFileSync("src/components/problems.css", "utf8") as string;
  expect(css).toMatch(/\.problems-dock \.dock-tabs :is\(\.dock-search, select\) \{[^}]*background: var\(--bg\); color: var\(--text\);/);
  expect(css).toContain(".problems-dock .dock-search::placeholder { color: var(--muted); opacity: 1; }");
});

describe("Open evidence in the Problems dock", () => {
  it("is offered on every build finding of a run, and on nothing else", async () => {
    const host = await mount([failed, check, design, buildWithoutRun], vi.fn());
    expect(evidenceButtons(host).map(item => item.getAttribute("aria-label"))).toEqual([
      "Open evidence for: LibreLane exited with code 2", "Open evidence for: Setup timing: Worst setup slack -2.788 ns"]);
    expect(evidenceButtons(host).every(item => item.textContent === "Open evidence")).toBe(true);
  });

  it("opens the evidence of that finding and leaves the row's own action alone", async () => {
    const onOpenEvidence = vi.fn(); const onAction = vi.fn();
    const host = await mount([failed, check], onOpenEvidence, onAction);
    await act(async () => { evidenceButtons(host)[1].click(); });
    expect(onOpenEvidence).toHaveBeenCalledTimes(1);
    expect(onOpenEvidence).toHaveBeenCalledWith(check);
    expect(onAction).not.toHaveBeenCalled();
    await act(async () => { host.querySelector<HTMLButtonElement>(".problem-main")!.click(); });
    expect(onAction).toHaveBeenCalledWith(failed);                 // "Go to where this comes from" still works
  });

  it("is a real button the keyboard reaches, with a name that says which finding and what it does", async () => {
    const host = await mount([check], vi.fn());
    const button = evidenceButtons(host)[0];
    expect(button.tagName).toBe("BUTTON");
    expect(button.tabIndex).toBe(0);
    expect(button.title).toContain("Nothing is rerun");
  });

  it("names the run of a finding once: in the place column, or under the message when the place is a step", async () => {
    const run = "Counter · ASIC build (1 ns clock)";
    const host = await mount([{ ...failed, runName: run }, { ...check, runName: "Counter · ASIC build" }], vi.fn());
    const [whole, atStep] = [...host.querySelectorAll("li.problem")];
    expect(whole!.textContent!.split(run).length - 1).toBe(1);
    expect(whole!.querySelector(".problem-where")!.getAttribute("title")).toBe("Internal run ID: asic-1");
    expect(atStep!.querySelector(".problem-where")!.textContent).toBe("55-openroad-stapostpnr");
    expect(atStep!.textContent).toContain("Run: Counter · ASIC build");
  });

  it("is absent when the host cannot open evidence", async () => {
    const host = await mount([failed, check]);
    expect(evidenceButtons(host)).toEqual([]);
  });
});

describe("a run's name in Problems", () => {
  it("dates the run in the one date form, with the exact instant in the tooltip", async () => {
    const named = "Counter · ASIC build · 11 Oct 2026, 07:30:00 UTC";
    const when = formatWhen("2026-10-11T07:30:00Z");
    const host = await mount([{ ...failed, runName: named }, { ...check, runName: named }], vi.fn());
    const rows = [...host.querySelectorAll("li.problem")];
    expect(rows.map(row => row.textContent).join(" ")).not.toContain("UTC");
    const places = rows.map(row => row.querySelector(".problem-where")!);
    const whole = places.find(place => place.textContent === `Counter · ASIC build · ${when}`)!;
    expect(whole.getAttribute("title")).toBe(`${named}. Internal run ID: asic-1`);
    expect(host.textContent).toContain(`Run: Counter · ASIC build · ${when}`);
  });
});
