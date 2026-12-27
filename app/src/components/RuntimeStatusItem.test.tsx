// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Health, RuntimeSetupState } from "../types";
import { normalizeReport } from "../ide/readiness";
import { RuntimeStatusItem } from "./RuntimeStatusItem";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const NOTE = "The service can take a minute on first start.";
const health: Health = { status: "ok", daemon: "nanomuckd", version: "0.5.0", apiVersion: 1, uptimeSeconds: 5, runtime: { type: "wsl", status: "available", detail: "Ubuntu answers" } };
let host: HTMLDivElement;
let root: Root;
const show = (connection: string, answer: Health | null = null) =>
  act(() => root.render(<RuntimeStatusItem connection={connection} health={answer} report={null} error={null} onOpen={() => undefined} onRetry={() => undefined} />));

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("the runtime item on the screen while the service does not answer", () => {
  it("names the view that a click opens", () => {
    show("connected", health);
    expect(host.querySelector("button")!.title).toContain("Opens Setup and health.");
    act(() => root.render(<RuntimeStatusItem connection="connected" health={health} report={null} error={null} opens="Runtime setup" onOpen={() => undefined} onRetry={() => undefined} />));
    expect(host.querySelector("button")!.title).toMatch(/Opens Runtime setup\.$/);
  });

  it("says that Linux is busy while a run goes on, and still opens the same view", () => {
    const silent = normalizeReport({ overall: "attention", components: ["app", "daemon", "runtime", "tools", "pdk"].map(id => ({ id, state: id === "tools" ? "unknown" : "ready", summary: "1 tool gave no answer: Magic. Linux may be busy." })) });
    act(() => root.render(<RuntimeStatusItem connection="connected" health={health} report={silent} error={null} busyRuns={1} onOpen={() => undefined} onRetry={() => undefined} />));
    expect(host.textContent).toBe("Linux is busy1 run is going on. NanoMuck asks again by itself.");
    expect(host.querySelector("button")!.dataset.tone).toBe("unknown");
    expect(host.querySelector("button")!.title).toContain("Magic");
  });

  it("names the step of a setup that works", () => {
    const setup = { status: "verifying", detail: "Verifying the managed environment", commands: [], logs: [] } as unknown as RuntimeSetupState;
    act(() => root.render(<RuntimeStatusItem connection="connected" health={health} report={null} error={null} setup={setup} onOpen={() => undefined} onRetry={() => undefined} />));
    expect(host.textContent).toBe("Setting up runtime, step 5 of 5");
    expect(host.querySelector("button")!.dataset.tone).toBe("working");
  });

  it("says next to the item that a first start takes time, until it is given up", () => {
    show("connecting");
    expect(host.textContent).toBe("Checking runtime");
    show("reconnecting");
    expect(host.textContent).toContain("Checking runtime");
    expect(host.textContent).toContain(NOTE);
    show("offline");
    expect(host.textContent).toBe("Runtime offlineRetry");
    // Retry during a first start: it may still be on its way.
    show("connecting");
    show("reconnecting");
    expect(host.textContent).toContain(NOTE);
  });

  it("does not call it a first start when a service that had answered is gone", () => {
    show("connecting");
    show("connected", health);
    show("reconnecting", health);
    show("offline", health);
    // Retry asks for the health again, which fails and clears it (useDaemon.ts).
    show("connecting");
    show("reconnecting");
    expect(host.textContent).toBe("Checking runtime");
  });
});
