// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { StateView, issueChips } from "../ui/StateViews";
import { ACTION_LABELS, type StateActionId, type StateId } from "../ui/strings";
import headerOnly from "../__fixtures__/vcd/27-header-only.vcd?raw";
import notAVcd from "../__fixtures__/vcd/28-not-a-vcd.vcd?raw";
import truncated from "../__fixtures__/vcd/17-truncated-scalar.vcd?raw";
import { VCD_2, click, mountDocument, texts, type Mounted, WIDE } from "./doc-support";

/** The table of the specification (docs/WAVEFORM_V2.md 3.3 States), written out by hand: the strings must match it verbatim. */
const TABLE: [StateId, Record<string, string | number>, string, string, string[]][] = [
  ["E1", {}, "No waveform yet", "Run a simulation to record signals.", ["Run simulation"]],
  ["E2", {}, "No signals in this file", "The run ended before anything was dumped.", ["Show raw output"]],
  ["E3", {}, "No signals shown", "Add signals from the signal list.", ["Add signals"]],
  ["E4", {}, "No data rows", "This file has a header and no numbers.", ["Show raw output"]],
  ["E5", {}, "No traces shown", "All traces are hidden.", ["Show all traces"]],
  ["E6", { q: "cnt" }, "No signals match \"cnt\"", "", ["Clear filter"]],
  ["L1", { name: "run.vcd", read: "1.5 MB", total: "6 MB" }, "Reading run.vcd", "1.5 MB of 6 MB", ["Cancel"]],
  ["L2", { name: "run.vcd", read: "1.5 MB" }, "Reading run.vcd", "1.5 MB read", ["Cancel"]],
  ["L3", { pct: 40 }, "", "Reading values: 40 %", ["Cancel"]],
  ["L4", { name: "run.csv", n: "12,000" }, "Reading run.csv", "12,000 rows", ["Cancel"]],
  ["L5", { name: "run.vcd" }, "Loading cancelled", "run.vcd was not loaded.", ["Load again", "Choose signals"]],
  ["L6", {}, "", "Reloading", []],
  ["L7", { name: "run.vcd", n: 12, pct: 30 }, "Reading run.vcd", "Adding 12 signals · 30 %", ["Cancel"]],
  ["R1", { name: "run.vcd" }, "Not a VCD file", "run.vcd has no VCD header.", ["Show raw output"]],
  ["R2", { name: "run.csv" }, "Not an analog result", "run.csv has no numeric columns.", ["Show raw output"]],
  ["R3", { name: "run.vcd" }, "Could not read run.vcd", "The service stopped sending the file.", ["Retry", "Show raw output"]],
  ["R4", { name: "run.vcd", status: 404 }, "Could not read run.vcd", "The service answered 404.", ["Retry", "Show raw output"]],
  ["R5", {}, "The waveform reader stopped", "Your project was not changed.", ["Retry", "Show raw output"]],
  ["R6", { name: "run.vcd" }, "Not enough memory for run.vcd", "Choose fewer signals to load.", ["Choose signals"]],
  ["R7", { name: "run.vcd" }, "This file is empty", "run.vcd has no content. Run the simulation again. If it stays empty, check $dumpfile in the testbench.", []],
  ["R7", { name: "run.csv", reason: "analog" }, "This file is empty", "run.csv has no content. Run the simulation again.", []],
  ["M1", { name: "run.vcd", size: "1.2 GB", n: 90000, proj: "2 GB" }, "run.vcd is large (1.2 GB)", "All 90000 signals need about 2 GB. Choose which to load.", ["Choose signals", "Open in GTKWave"]],
  ["M2", { time: "12 us", end: "about 40 us" }, "Memory limit reached", "Loaded up to 12 us of about 40 us. Choose fewer signals to see the rest.", ["Choose signals", "Keep partial view"]],
  ["M3", { name: "run.vcd" }, "run.vcd is too large for this viewer", "Files over 8 GB open in GTKWave.", ["Open in GTKWave"]],
  ["M3", { name: "run.vcd", reason: "signals" }, "run.vcd is too large for this viewer", "More than 500,000 signals.", ["Open in GTKWave"]],
  ["M4", { name: "run.fst" }, "run.fst is an FST file", "This viewer reads VCD and CSV. GTKWave opens FST.", ["Open in GTKWave"]],
  ["M5", { name: "run.csv", n: "30,000,000" }, "run.csv has 30,000,000 rows", "The limit is 20 million rows.", ["Show raw output"]],
  ["M6", { name: "run.csv", n: 600 }, "run.csv has 600 columns", "The limit is 512 traces.", ["Show raw output"]],
  ["M7", {}, "GTKWave is not installed", "Set up the tools to open this file there.", ["Set up tools"]],
  ["N1", {}, "Make this panel larger", "The waveform needs 360 by 240 pixels.", ["Expand"]],
];

const ACTION_OF: Record<string, StateActionId> = Object.fromEntries((Object.keys(ACTION_LABELS) as StateActionId[]).map((id) => [ACTION_LABELS[id], id]));

let mounted: Mounted | null = null;
afterEach(async () => { await mounted?.unmount(); mounted = null; document.body.innerHTML = ""; });

describe("W3b1-A3 every state shows exactly its strings and actions", () => {
  it.each(TABLE)("W3b1-A3 %s %j", async (id, params, title, line, actions) => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const handlers = Object.fromEntries(actions.map((label) => [ACTION_OF[label]!, vi.fn()])) as Partial<Record<StateActionId, () => void>>;
    await act(async () => { root.render(<StateView id={id} params={params} actions={handlers} />); });
    expect(host.querySelector(".wave-state-title")?.textContent ?? "").toBe(title);
    expect(host.querySelector(".wave-state-line")?.textContent ?? "").toBe(line);
    expect(texts(host, "button")).toEqual(actions);
    expect(host.querySelector("[data-state]")?.getAttribute("data-state")).toBe(id);
    // Each action calls its handler.
    for (const label of actions) {
      const button = [...host.querySelectorAll("button")].find((b) => b.textContent === label)!;
      await click(button);
      expect(handlers[ACTION_OF[label]!], label).toHaveBeenCalledTimes(1);
    }
    await act(async () => root.unmount());
    host.remove();
  });

  it("W3b1-A3 an action without a handler stays visible and says it is not available", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => { root.render(<StateView id="E3" />); });
    const button = host.querySelector("button")!;
    expect(button.textContent).toBe("Add signals");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.getAttribute("title")).toBe("Not available in this version");
    await act(async () => root.unmount());
  });

  it("W3b1-A3 Show raw output is there only when the host can show it", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => { root.render(<StateView id="R1" params={{ name: "run.vcd" }} />); });
    expect(texts(host, "button")).toEqual([]);
    expect(host.querySelector(".wave-state-actions")).toBeNull();
    await act(async () => { root.render(<StateView id="R3" params={{ name: "run.vcd" }} actions={{ retry: vi.fn() }} />); });
    expect(texts(host, "button")).toEqual(["Retry"]);
    await act(async () => root.unmount());
  });

  it("W3b1-A3 loading is aria-busy, progress is a progressbar, skeleton rows appear after 300 ms", async () => {
    vi.useFakeTimers();
    try {
      const host = document.createElement("div");
      document.body.append(host);
      const root = createRoot(host);
      await act(async () => { root.render(<StateView id="L1" params={{ name: "run.vcd", read: "1 MB", total: "4 MB" }} progress={25} />); });
      expect(host.querySelector("[data-state]")!.getAttribute("aria-busy")).toBe("true");
      const bar = host.querySelector('[role="progressbar"]')!;
      expect(bar.getAttribute("aria-valuenow")).toBe("25");
      expect(host.querySelector(".wave-skeleton")).toBeNull();
      await act(async () => { vi.advanceTimersByTime(301); });
      expect(host.querySelectorAll(".wave-skeleton-row").length).toBe(4);
      await act(async () => root.render(<StateView id="L2" params={{ name: "run.vcd", read: "1 MB" }} progress={null} />));
      expect(host.querySelector('[role="progressbar"]')!.hasAttribute("aria-valuenow")).toBe(false);
      await act(async () => root.unmount());
    } finally { vi.useRealTimers(); }
  });
});

describe("W3b1-A3 the states in a document, the host's callbacks, and a project that stays unchanged", () => {
  it("W3b1-A3 E1 shows Run simulation only when the host passes onRun", async () => {
    const onRun = vi.fn();
    mounted = await mountDocument({ onRun }, { wait: () => document.querySelector("[data-state]") !== null });
    expect(texts(mounted.host, ".wave-state button")).toEqual(["Run simulation"]);
    await click(mounted.host.querySelector(".wave-state button")!);
    expect(onRun).toHaveBeenCalledTimes(1);
  });

  it("W3b1-A3 E2 for the header-only file and R1 for a file that is not a VCD: Show raw output calls onShowRaw", async () => {
    const written = vi.spyOn(Storage.prototype, "setItem");
    const onShowRaw = vi.fn();
    mounted = await mountDocument({ source: headerOnly, onShowRaw }, { wait: () => mounted === null && document.querySelector("[data-state]") !== null });
    expect(mounted.host.querySelector("[data-state]")!.getAttribute("data-state")).toBe("E2");
    expect(mounted.host.querySelector(".wave-state-title")!.textContent).toBe("No signals in this file");
    await click([...mounted.host.querySelectorAll("button")].find((b) => b.textContent === "Show raw output")!);
    expect(onShowRaw).toHaveBeenCalledTimes(1);
    await mounted.unmount();
    mounted = await mountDocument({ source: notAVcd, sourceName: "run.vcd", onShowRaw }, { wait: () => document.querySelector("[data-state]") !== null });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(mounted.host.querySelector("[data-state]")!.getAttribute("data-state")).toBe("R1");
    expect(mounted.host.querySelector(".wave-state-line")!.textContent).toBe("run.vcd has no VCD header.");
    await click([...mounted.host.querySelectorAll("button")].find((b) => b.textContent === "Show raw output")!);
    expect(onShowRaw).toHaveBeenCalledTimes(2);
    expect(written).not.toHaveBeenCalled();
    written.mockRestore();
  });

  it("W3b1-A3 R7 for a file without a byte, as a text and from the service, without a button", async () => {
    const settled = () => document.querySelector("[data-state]") !== null && !document.querySelector('[aria-busy="true"]');
    for (const props of [{ source: "", sourceName: "empty.vcd" }, { src: { url: "/api/empty.vcd", name: "empty.vcd", key: "1" } }]) {
      vi.stubGlobal("fetch", async () => new Response("", { status: 200 }));
      mounted = await mountDocument({ ...props, onShowRaw: vi.fn() }, { wait: settled });
      expect(mounted.host.querySelector("[data-state]")!.getAttribute("data-state")).toBe("R7");
      expect(mounted.host.querySelector(".wave-state-line")!.textContent).toContain("empty.vcd has no content.");
      expect(texts(mounted.host, ".wave-state button")).toEqual([]);
      await mounted.unmount(); mounted = null;
    }
    vi.unstubAllGlobals();
  });

  it("W3b1-A3 N1 under 300 by 160 pixels shows Make this panel larger and calls onRequestExpand", async () => {
    const onRequestExpand = vi.fn();
    mounted = await mountDocument({ source: VCD_2, onRequestExpand }, { sizes: { doc: { w: 280, h: 120 }, pane: WIDE.pane }, wait: () => document.querySelector('[data-state="N1"]') !== null });
    expect(mounted.host.querySelector(".wave-state-title")!.textContent).toBe("Make this panel larger");
    await click([...mounted.host.querySelectorAll("button")].find((b) => b.textContent === "Expand")!);
    expect(onRequestExpand).toHaveBeenCalledTimes(1);
    expect(mounted.host.querySelector('[role="slider"]')).toBeNull();
  });

  it("W3b1-A3 a warning chip that opens a popover is a button", async () => {
    mounted = await mountDocument({ source: truncated });
    const chip = mounted.host.querySelector(".wave-chip")!;
    expect(chip.textContent).toBe("Incomplete file");
    expect(chip.closest("button")).not.toBeNull();
    const chips = issueChips([{ kind: "skipped-line", line: 9, message: "x" }, { kind: "skipped-line", line: 4, message: "y" }, { kind: "time-order", line: 7, message: "z" }], 3, { name: "run.vcd", end: "10 ns" });
    expect(chips.map((c) => c.label)).toEqual(["2 lines skipped", "Time order fixed"]);
    expect(chips[0]!.text).toBe("2 lines were not valid VCD. First: line 4.");
    expect(chips[1]!.text).toBe("1 timestamps went backwards and were clamped.");
  });
});
