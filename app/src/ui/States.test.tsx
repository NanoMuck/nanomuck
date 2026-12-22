// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EmptyState, ErrorState, Loading, SKELETON_DELAY_MS } from "./States";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("empty, loading and error states", () => {
  let host: HTMLDivElement; let root: Root;
  beforeEach(() => { vi.useFakeTimers(); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); });
  const words = () => host.textContent!.replace(/\s+/g, " ").trim();

  it("announces loading at once and draws skeleton rows only after 300 ms", () => {
    act(() => root.render(<Loading label="Reading run history…" rows={2} />));
    const status = host.querySelector('[role="status"]')!;
    expect(status.getAttribute("aria-busy")).toBe("true");
    expect(status.textContent).toBe("Reading run history…");
    act(() => { vi.advanceTimersByTime(SKELETON_DELAY_MS - 1); });
    expect(host.querySelector(".ui-skeleton")).toBeNull();
    act(() => { vi.advanceTimersByTime(1); });
    expect(host.querySelectorAll(".ui-skeleton > span")).toHaveLength(2);
  });

  it("says what happened, what it affects and what to do, with Retry and the raw text", () => {
    const retry = vi.fn();
    act(() => root.render(<ErrorState what="Run history could not be read." impact="Saved outputs are not listed." next="Retry; nothing on disk changed." onRetry={retry} raw="500 Internal Server Error" />));
    for (const part of ["Failed", "Run history could not be read.", "Saved outputs are not listed.", "Retry; nothing on disk changed.", "Show raw output", "500 Internal Server Error"]) expect(host.querySelector('[role="alert"]')!.textContent).toContain(part);
    act(() => { host.querySelector("button")!.click(); });
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("shows an empty state as one title, one line and one action", () => {
    act(() => root.render(<EmptyState title="No runs yet." line="Start one from the top bar." action={<button type="button">Open</button>} />));
    expect(words()).toBe("No runs yet. Start one from the top bar.Open");
    expect(host.querySelector("svg")!.getAttribute("aria-hidden")).toBe("true");
  });
});
