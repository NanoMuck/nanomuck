import { describe, expect, it } from "vitest";
import type { Health, RuntimeSetupState } from "../types";
import type { ReadinessComponent, ReadinessReport } from "./readiness";
import { runtimeItem } from "./runtimeStatus";

const component = (state: ReadinessComponent["state"]): ReadinessComponent => ({
  id: "runtime", label: "Runtime", state, summary: `The runtime is ${state}.`, detail: "", evidence: [], actions: [],
});
const report = (state: ReadinessComponent["state"], overall: ReadinessReport["overall"], ready = state === "ready"): ReadinessReport => ({
  overall, ready, components: [component(state)], checkedAt: "2026-11-24T10:00:00Z", preflight: null,
});
const health = (status: Health["runtime"]["status"] = "available"): Health => ({
  status: "ok", daemon: "nanomuckd", version: "0.5.0", apiVersion: 1, uptimeSeconds: 5, runtime: { type: "wsl", status, detail: "Ubuntu answers" },
});

describe("the runtime item of the status bar", () => {
  it("says offline whenever the service does not answer, whatever the last health said", () => {
    expect(runtimeItem({ connection: "offline", health: health(), report: report("ready", "ready") })).toMatchObject({ label: "Runtime offline", tone: "blocked" });
  });

  it("says it is checking until the service has answered", () => {
    expect(runtimeItem({ connection: "connecting", health: null, report: null })).toMatchObject({ label: "Checking runtime", tone: "unknown" });
    expect(runtimeItem({ connection: "connected", health: null, report: null }).label).toBe("Checking runtime");
  });

  it("says that the first start takes time only while the service has not answered yet", () => {
    const note = "The service can take a minute on first start.";
    expect(runtimeItem({ connection: "reconnecting", health: null, report: null })).toMatchObject({ label: "Checking runtime", tone: "unknown", note });
    // Not for the blink of a normal start, not after a connection that was there, not once it was given up.
    expect(runtimeItem({ connection: "connecting", health: null, report: null }).note).toBeUndefined();
    expect(runtimeItem({ connection: "reconnecting", health: health(), report: null }).note).toBeUndefined();
    expect(runtimeItem({ connection: "reconnecting", health: null, report: null, answered: true }).note).toBeUndefined();
    expect(runtimeItem({ connection: "offline", health: null, report: null }).note).toBeUndefined();
  });

  it("names a runtime that is missing or unsupported before it reads the report", () => {
    expect(runtimeItem({ connection: "connected", health: health("not_configured"), report: report("ready", "ready") })).toMatchObject({ label: "Runtime needs setup", tone: "attention" });
    expect(runtimeItem({ connection: "connected", health: health("unsupported"), report: null })).toMatchObject({ label: "Runtime unsupported", tone: "blocked" });
  });

  it("never calls a slow answer from Windows a missing runtime", () => {
    const slow = runtimeItem({ connection: "connected", health: health("unknown"), report: report("ready", "ready") });
    expect(slow).toMatchObject({ label: "Checking runtime", tone: "unknown" });
    expect(slow.note).toContain("slow to answer");
  });

  it("does not claim ready without the readiness report", () => {
    expect(runtimeItem({ connection: "connected", health: health(), report: null })).toMatchObject({ label: "Checking runtime", tone: "unknown" });
    const unread = runtimeItem({ connection: "connected", health: health(), report: null, error: "The status endpoint timed out." });
    expect(unread).toMatchObject({ label: "Setup status unavailable", tone: "attention", title: "The status endpoint timed out." });
  });

  it("says ready only when the report itself says ready", () => {
    expect(runtimeItem({ connection: "connected", health: health(), report: report("ready", "ready") })).toMatchObject({ label: "Runtime ready", tone: "ready" });
    // A report that calls itself ready while it is not ready in every part is not believed.
    expect(runtimeItem({ connection: "connected", health: health(), report: report("ready", "ready", false) }).label).not.toBe("Runtime ready");
  });

  it("says that Linux was slow, not that something is wrong", () => {
    const slow = { ...report("unknown", "attention"), components: [{ ...component("ready"), id: "app" as const }, { ...component("unknown"), id: "runtime" as const }] };
    expect(runtimeItem({ connection: "connected", health: health(), report: slow })).toMatchObject({ label: "Runtime not checked yet", tone: "unknown", note: expect.stringContaining("asks again") });
    const wrong = { ...slow, components: slow.components.map(part => part.id === "app" ? { ...part, state: "attention" as const } : part) };
    expect(runtimeItem({ connection: "connected", health: health(), report: wrong }).label).toBe("Runtime needs attention");
  });

  it("says busy, not blocked, while a run goes on", () => {
    const silent = { ...report("unknown", "attention"), components: [component("ready"), { ...component("unknown"), id: "tools" as const, summary: "1 tool gave no answer: Magic. Linux may be busy." }] };
    const seen = (busyRuns?: number) => runtimeItem({ connection: "connected", health: health(), report: silent, busyRuns });
    expect(seen(1)).toEqual({ label: "Linux is busy", tone: "unknown", title: "1 tool gave no answer: Magic. Linux may be busy.", note: "1 run is going on. NanoMuck asks again by itself." });
    expect(seen(2).note).toBe("2 runs are going on. NanoMuck asks again by itself.");
    for (const none of [0, undefined]) expect(seen(none)).toMatchObject({ label: "Runtime not checked yet", tone: "unknown" });
  });

  it("keeps a missing tool red while a run goes on, and says ready when every tool answered", () => {
    expect(runtimeItem({ connection: "connected", health: health(), report: report("blocked", "blocked"), busyRuns: 2 })).toMatchObject({ label: "Runtime blocked", tone: "blocked" });
    expect(runtimeItem({ connection: "connected", health: health(), report: report("ready", "ready"), busyRuns: 2 })).toMatchObject({ label: "Runtime ready", tone: "ready" });
  });

  it("carries the report's own state when it is not ready", () => {
    expect(runtimeItem({ connection: "connected", health: health(), report: report("attention", "attention") })).toMatchObject({ label: "Runtime needs attention", tone: "attention" });
    expect(runtimeItem({ connection: "connected", health: health(), report: report("blocked", "blocked") })).toMatchObject({ label: "Runtime blocked", tone: "blocked" });
    expect(runtimeItem({ connection: "connected", health: health(), report: report("working", "working") })).toMatchObject({ label: "Setting up runtime", tone: "working" });
  });

  it("names the step of a setup from its own record, whatever the last health and report said", () => {
    const setup = { status: "installing_distribution", detail: "Downloading Ubuntu into the selected location", commands: [], logs: [] } as unknown as RuntimeSetupState;
    // On a new PC there is no Linux yet, so the health says that it is not set up while setup works on it.
    const now = runtimeItem({ connection: "connected", health: health("not_configured"), report: report("blocked", "blocked"), setup });
    expect(now).toMatchObject({ label: "Setting up runtime, step 3 of 5", tone: "working" });
    expect(now.title).toContain("Step 3 of 5: Download Ubuntu, the Linux system.");
    expect(runtimeItem({ connection: "connected", health: null, report: null, setup }).label).toBe("Setting up runtime, step 3 of 5");
    expect(runtimeItem({ connection: "offline", health: null, report: null, setup }).label).toBe("Runtime offline");
    // Once it has ended, the report counts again.
    const ended = { ...setup, status: "ready" } as RuntimeSetupState;
    expect(runtimeItem({ connection: "connected", health: health(), report: report("ready", "ready"), setup: ended }).label).toBe("Runtime ready");
  });
});
