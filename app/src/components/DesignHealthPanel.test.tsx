// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { ProjectOverview } from "../types";
import { DesignHealthPanel } from "./DesignHealthPanel";
import { shortRunName } from "../ide/runName";
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
it("connects repair evidence to exact run/settings and keeps old failures separate", async () => {
  const overview = { problems: [
    { id: "old", job: "old", source: "build", severity: "info", scope: "historical", message: "SRAM x outside core" },
    { id: "new", job: "new", source: "build", severity: "warning", scope: "current", check: "max_slew", message: "Signal transition too slow" },
  ], runs: [], results: [] } as unknown as ProjectOverview;
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host); const settings = vi.fn(); const inspect = vi.fn();
  const click = async (text: string) => act(async () => { [...host.querySelectorAll("button")].find(button => button.textContent === text)!.click(); });
  try {
    await act(async () => root.render(<DesignHealthPanel overview={overview} connection="connected" health={null} http="http://localhost:8765" events="ws://localhost:8765/ws/v1/events" onSettings={settings} onInspect={inspect} onSource={() => {}} onRuntime={() => {}} onRefresh={() => {}} />));
    expect(host.textContent).toContain("0 current blockers");
    expect(host.querySelectorAll(".repair-card")).toHaveLength(1);
    expect(host.textContent).toContain("Do not loosen limits");
    await click("Inspect this run"); expect(inspect).toHaveBeenCalledWith("new");
    await click("Review relevant settings"); expect(settings).toHaveBeenCalledWith("asic");
    await click("Previous runs");
    expect(host.textContent).toContain("SRAM x outside core");
    expect([...host.querySelectorAll("button")].some(button => button.textContent === "Review relevant settings")).toBe(false);
    await click("Inspect this run"); expect(inspect).toHaveBeenLastCalledWith("old");
    expect(host.textContent).toContain("Browser connectivity and Linux/WSL tool readiness are different");
  } finally { await act(async () => root.unmount()); host.remove(); }
});
it("reports failed evidence loading without claiming zero blockers", async () => {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host); const refresh = vi.fn();
  try {
    await act(async () => root.render(<DesignHealthPanel overview={null} error="Service disconnected" connection="reconnecting" health={null} http="http://localhost:8765" events="ws://localhost:8765/ws/v1/events" onSettings={() => {}} onInspect={() => {}} onSource={() => {}} onRuntime={() => {}} onRefresh={refresh} />));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Service disconnected");
    expect(host.textContent).not.toContain("Loading project evidence");
    expect(host.textContent).not.toContain("0 current blockers");
    await act(async () => { [...host.querySelectorAll("button")].find(button => button.textContent === "Refresh evidence")!.click(); });
    expect(refresh).toHaveBeenCalledOnce();
  } finally { await act(async () => root.unmount()); host.remove(); }
});
it("names a finding's run in the app's one date form", async () => {
  const named = "p · ASIC build · 11 Oct 2026, 07:30:00 UTC";
  const overview = { problems: [{ id: "new", job: "asic-1", runName: named, source: "build", severity: "warning", scope: "current", message: "Signal transition too slow" }], runs: [], results: [] } as unknown as ProjectOverview;
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  try {
    await act(async () => root.render(<DesignHealthPanel overview={overview} connection="connected" health={null} http="http://localhost:8765" events="ws://localhost:8765/ws/v1/events" onSettings={() => {}} onInspect={() => {}} onSource={() => {}} onRuntime={() => {}} onRefresh={() => {}} />));
    const line = host.querySelector(".repair-card small")!;
    expect(line.textContent).toContain(shortRunName(named));
    expect(line.textContent).not.toContain("UTC");
    expect(line.getAttribute("title")).toBe(`${named}. asic-1`);
  } finally { await act(async () => root.unmount()); host.remove(); }
});
