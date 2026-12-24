// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { ProjectOverview } from "../types";
import { DesignHealthPanel } from "./DesignHealthPanel";
import { shortRunName } from "../ide/runName";
import { fixesFor } from "../ide/problemFixes";
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
it("connects repair evidence to exact run/settings and keeps old failures separate", async () => {
  const overview = { problems: [
    { id: "old", job: "old", source: "build", severity: "info", scope: "historical", message: "SRAM x outside core" },
    { id: "new", job: "new", source: "build", severity: "warning", scope: "current", check: "max_slew", message: "88 signals change too slowly. The slowest is u1/A.", hint: "Switch on the repair after routing." },
  ], runs: [], results: [] } as unknown as ProjectOverview;
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host); const fix = vi.fn(), evidence = vi.fn(), build = vi.fn(); const inspect = vi.fn();
  const click = async (text: string) => act(async () => { [...host.querySelectorAll("button")].find(button => button.textContent === text)!.click(); });
  try {
    await act(async () => root.render(<DesignHealthPanel overview={overview} connection="connected" health={null} http="http://localhost:8765" events="ws://localhost:8765/ws/v1/events" fixes={problem => fixesFor(problem, false)} onFix={fix} onOpenEvidence={evidence} onBuild={build} onInspect={inspect} onSource={() => {}} onRuntime={() => {}} onRefresh={() => {}} />));
    expect(host.textContent).toContain("0 findings stop the chip"); expect(host.textContent).toContain("1 to look at");
    expect(host.querySelector(".repair-card h3")!.textContent).toBe("88 signals change too slowly"); // the finding is the heading, not folded away
    expect([...host.querySelectorAll(".repair-steps li")].map(step => [step.querySelector("span")!.textContent!.split(".")[0], step.querySelector("button")?.textContent])).toEqual([
      ["See the place in the report of the tool", "Open evidence"], ["Switch on the repair after routing", "Open repair switch"], ["Build again", "Build again"]]);
    expect(host.querySelectorAll(".repair-card")).toHaveLength(1);
    await click("Inspect this run"); expect(inspect).toHaveBeenCalledWith("new");
    await click("Open evidence"); expect(evidence).toHaveBeenCalledOnce();
    await click("Open repair switch"); expect(fix.mock.calls[0]![1]).toMatchObject({ kind: "parameter", name: "RUN_POST_GRT_DESIGN_REPAIR" });
    await click("Build again"); expect(build).toHaveBeenCalledOnce();
    await click("Previous runs");
    expect(host.textContent).toContain("SRAM x outside core");
    expect(host.querySelector(".repair-steps")).toBeNull();
    await click("Inspect this run"); expect(inspect).toHaveBeenLastCalledWith("old");
    expect(host.textContent).toContain("Browser connectivity and Linux/WSL tool readiness are different");
  } finally { await act(async () => root.unmount()); host.remove(); }
});
it("says what kind a finding is, leads along a loop, and calls an old check a run and no build", async () => {
  const loop = [{ file: "src/a.v", line: 2, text: "back" }];
  const row = (id: string, more: object) => ({ id, source: "simulation", severity: "warning", scope: "current", message: `Finding ${id}`, ...more });
  const overview = { problems: [row("w", { kind: "warning", loop }), row("j", { kind: "judge" }), row("t", { severity: "error", kind: "tool" }), row("b", { severity: "error", kind: "broken" }),
    row("n", { severity: "info", kind: "note" }), row("old", { severity: "info", scope: "historical" }), row("chip", { source: "build", severity: "info", scope: "historical" })], runs: [], results: [] } as unknown as ProjectOverview;
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host), source = vi.fn();
  const kinds = () => [...host.querySelectorAll(".repair-card small")].map(item => item.textContent!.split(" · ")[0]);
  try {
    await act(async () => root.render(<DesignHealthPanel overview={overview} connection="connected" health={null} http="" events="" onFix={() => {}} onOpenEvidence={() => {}} onBuild={() => {}} onInspect={() => {}} onSource={source} onRuntime={() => {}} onRefresh={() => {}} />));
    expect(kinds()).toEqual(["Warning", "Needs review", "Not checked", "Stops the chip", "Note"]);
    expect(host.textContent).toContain("2 from earlier runs");
    await act(async () => host.querySelector<HTMLButtonElement>(".loop-steps li button")!.click());
    expect(source).toHaveBeenCalledWith(expect.objectContaining({ id: "w", action: "open.file", file: "src/a.v", line: 2 }));
    await act(async () => { [...host.querySelectorAll("button")].find(button => button.textContent === "Previous runs")!.click(); });
    expect(kinds()).toEqual(["Earlier run", "Earlier build"]);
  } finally { await act(async () => root.unmount()); host.remove(); }
});
it("reports failed evidence loading without claiming zero blockers", async () => {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host); const refresh = vi.fn();
  try {
    await act(async () => root.render(<DesignHealthPanel overview={null} error="Service disconnected" connection="reconnecting" health={null} http="http://localhost:8765" events="ws://localhost:8765/ws/v1/events" onFix={() => {}} onOpenEvidence={() => {}} onBuild={() => {}} onInspect={() => {}} onSource={() => {}} onRuntime={() => {}} onRefresh={refresh} />));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Service disconnected");
    expect(host.textContent).not.toContain("Loading project evidence");
    expect(host.textContent).not.toContain("0 findings");
    await act(async () => { [...host.querySelectorAll("button")].find(button => button.textContent === "Refresh evidence")!.click(); });
    expect(refresh).toHaveBeenCalledOnce();
  } finally { await act(async () => root.unmount()); host.remove(); }
});
it("names a finding's run in the app's one date form", async () => {
  const named = "p · ASIC build · 11 Oct 2026, 07:30:00 UTC";
  const overview = { problems: [{ id: "new", job: "asic-1", runName: named, source: "build", severity: "warning", scope: "current", message: "Signal transition too slow" }], runs: [], results: [] } as unknown as ProjectOverview;
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  try {
    await act(async () => root.render(<DesignHealthPanel overview={overview} connection="connected" health={null} http="http://localhost:8765" events="ws://localhost:8765/ws/v1/events" onFix={() => {}} onOpenEvidence={() => {}} onBuild={() => {}} onInspect={() => {}} onSource={() => {}} onRuntime={() => {}} onRefresh={() => {}} />));
    const line = host.querySelector(".repair-card small")!;
    expect(line.textContent).toContain(shortRunName(named));
    expect(line.textContent).not.toContain("UTC");
    expect(line.getAttribute("title")).toBe(`${named}. asic-1`);
  } finally { await act(async () => root.unmount()); host.remove(); }
});
