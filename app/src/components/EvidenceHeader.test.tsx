// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import setupJson from "../ide/fixtures/runEvidenceSetup.json";
import holdJson from "../ide/fixtures/runEvidenceHold.json";
import type { RunEvidence } from "../types";
import { EvidenceHeader } from "./EvidenceHeader";
import { shortRunName } from "../ide/runName";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const setup = () => structuredClone(setupJson) as unknown as RunEvidence;
const hold = () => structuredClone(holdJson) as unknown as RunEvidence;

let root: Root | null = null;
async function mount(element: React.ReactElement) {
  const host = document.createElement("div"); document.body.append(host);
  root = createRoot(host);
  await act(async () => { root!.render(element); });
  return host;
}
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = null; document.body.innerHTML = ""; });
const text = (element: Element | null) => (element?.textContent ?? "").replace(/\s+/g, " ").trim();

describe("the evidence header", () => {
  it("names the saved run in the app's one date form, with the exact name in the tooltip", async () => {
    const named = "Counter · ASIC build · 11 Oct 2026, 07:30:00 UTC";
    const host = await mount(<EvidenceHeader evidence={{ ...setup(), runName: named }} />);
    const saved = host.querySelector(".ev-saved")!;
    expect(text(saved)).toContain(`Saved run ${shortRunName(named)} (`);
    expect(text(saved)).not.toContain("UTC");
    expect(saved.querySelector("span[title]")!.getAttribute("title")).toBe(named);
  });

  it("says it is a saved run, names the stage, quotes the tool, shows the clock and the line", async () => {
    const host = await mount(<EvidenceHeader evidence={setup()} />);
    const header = host.querySelector<HTMLElement>("section.ev")!;
    expect(text(header.querySelector(".ev-saved"))).toBe("Saved run Counter · ASIC build (1 ns clock) (asic-c1ns00000001): read from the files the build wrote. No tool is running and nothing was started.");
    expect(text(header)).toContain("Failing stage: Timing & power analysis · Setup timing (step Checker.SetupViolations)");
    expect(text(header)).toContain("LibreLane says:");
    const quote = header.querySelector(".ev-message")!.textContent!.split("\n");
    expect(quote[0]).toBe("Setup violations found in the following corners:");
    expect(quote).toContain("* max_ss_100C_1v60");
    expect(text(header)).toContain("Clock constraint: create_clock -name clk -period 1 [get_ports clk] (1 ns clock, from the constraints file counter.sdc, line 7, as this run was built)");
    expect(text(header)).toContain("What to try: Lengthen the clock period");
    const status = header.querySelector('[role="status"]')!;
    expect(status.textContent).toBe("Highlighted line 43 of max.rpt.");
    expect(status.getAttribute("data-confidence")).toBe("exact");
    expect(text(header)).toContain("equals the worst setup slack the STA step recorded for corner max_ss_100C_1v60");
    expect(text(header)).toContain("Report: 55-openroad-stapostpnr/max_ss_100C_1v60/max.rpt (OpenROAD)");
    expect(header.getAttribute("data-line")).toBe("43");
  });

  it("shows a short message as it is, and folds a long line and several lines", async () => {
    const said = (message: string) => <EvidenceHeader key={message} evidence={{ ...setup(), message }} />, one = "[ERROR GPL-0302] Use a higher -density or re-floorplan with a larger core area.";
    const host = await mount(said(one));
    const answer = () => [...host.querySelectorAll(".ev-row")].find(row => text(row).startsWith("LibreLane says:"))!;
    expect(text(answer())).toBe(`LibreLane says: ${one}`);
    expect(answer().querySelector("details, summary")).toBeNull();
    expect(answer().querySelector(".ev-message")!.getAttribute("aria-label")).toBe("LibreLane's message");
    const long = `[ERROR GRT-0116] ${"Global routing finished with congestion. ".repeat(4)}`.trim();
    await act(async () => root!.render(said(long)));
    expect(answer().querySelector("summary .ev-preview")!.textContent).toBe(long);
    expect(answer().querySelector("details > .ev-message")!.textContent).toBe(long);
    await act(async () => root!.render(said(`${one}\n* placement`)));
    expect(answer().querySelector("summary .ev-shown")!.textContent).toBe("Full message");
    expect(answer().querySelector("details > .ev-message")!.textContent).toBe(`${one}\n* placement`);
  });

  it("shows the advice of a failed finding without a click, and folds that of a finding to review", async () => {
    let host = await mount(<EvidenceHeader evidence={setup()} />);
    const advice = () => [...host.querySelectorAll(".ev-row")].find(row => text(row).startsWith("What to try: Lengthen the clock period"))!;
    expect(advice().closest("details")).toBeNull();
    expect(text(host.querySelector(".ev-more > summary"))).toBe("The report");
    await act(async () => root!.unmount());
    host = await mount(<EvidenceHeader evidence={{ ...setup(), finding: { ...setup().finding, status: "review" } }} />);
    expect(advice().closest("details")).not.toBeNull();
  });

  it("offers the line of the source that the tool names", async () => {
    const onOpenSource = vi.fn();
    const evidence = { ...setup(), source: { file: "rtl/bright.v", line: 4 } };
    let host = await mount(<EvidenceHeader evidence={evidence} onOpenSource={onOpenSource} />);
    const button = [...host.querySelectorAll("button")].find(item => text(item) === "Open rtl/bright.v, line 4")!;
    await act(async () => button.click());
    expect(onOpenSource).toHaveBeenCalledWith("rtl/bright.v", 4);
    await act(async () => root!.unmount());
    host = await mount(<EvidenceHeader evidence={{ ...evidence, source: { file: "level.mem", line: null } }} onOpenSource={onOpenSource} />);
    expect(text(host)).toContain("Open level.mem");
    await act(async () => root!.unmount());
    host = await mount(<EvidenceHeader evidence={setup()} onOpenSource={onOpenSource} />);
    expect([...host.querySelectorAll("button")].some(item => text(item).startsWith("Open "))).toBe(false);
  });

  it("says what to try when a tool was stopped from outside, or only counted the errors of the design", async () => {
    const step = (directory: string, message: string, hint: string | null = null): RunEvidence => ({ ...setup(), hint, message,
      finding: { kind: "step", id: directory, label: directory, status: "failed" }, step: { directory, id: null, name: directory, state: "failed" } });
    const host = await mount(<EvidenceHeader evidence={step("14-openroad-detailedrouting", "OpenROAD.DetailedRouting: Interrupted (SIGKILL)", "Lower the placement density.")} />);
    const more = () => host.querySelector(".ev-facts");
    expect(text(more())).toContain("What to try: The system stopped this tool. The usual reason is too little free memory");
    expect(text(more())).not.toContain("Lower the placement density");
    await act(async () => { root!.render(<EvidenceHeader key="lint" evidence={step("02-checker-linterrors", "1 Lint errors found.")} />); });
    expect(text(more())).toContain("What to try: The design has an error. Run a simulation or RTL lint: they name the file and the line.");
    expect(host.querySelector(".ev-more")!.contains(more())).toBe(false);
    await act(async () => { root!.render(<EvidenceHeader key="other" evidence={step("17-magic-streamout", "Design has violations")} />); });
    expect(text(more())).not.toContain("What to try:");
  });

  it("says the exact line could not be identified, and marks no line, when the tool's output names none", async () => {
    const none = { ...setup(), line: { number: null, text: null, confidence: "none" as const, how: null, reason: "No 'slack (VIOLATED)' line of this report equals the worst setup slack recorded." } };
    const host = await mount(<EvidenceHeader evidence={none} />);
    const header = host.querySelector<HTMLElement>("section.ev")!;
    expect(header.querySelector('[role="status"]')!.textContent).toBe("Opened the report; the exact line could not be identified reliably.");
    expect(header.querySelector('[role="status"]')!.getAttribute("data-confidence")).toBe("none");
    expect(header.hasAttribute("data-line")).toBe(false);
    expect(text(header)).toContain("No 'slack (VIOLATED)' line of this report equals the worst setup slack recorded.");
  });

  it("says the clock constraint was not recorded, and has no clock row for a finding that is not about timing", async () => {
    let host = await mount(<EvidenceHeader evidence={{ ...setup(), constraint: null }} />);
    expect(text(host)).toContain("Clock constraint: not recorded");
    await act(async () => root!.unmount()); document.body.innerHTML = "";
    host = await mount(<EvidenceHeader evidence={{ ...setup(), constraintRelevant: false }} />);
    expect(text(host)).not.toContain("Clock constraint");
  });

  it("says so when the tool wrote no message, and when the run kept no report", async () => {
    const quiet = { ...hold(), report: null, line: { number: null, text: null, confidence: "none" as const, how: null, reason: "No report of this finding was saved with the run." } };
    const host = await mount(<EvidenceHeader evidence={quiet} />);
    expect(host.querySelector(".ev-message")).toBeNull();
    expect(text(host)).toContain("LibreLane wrote no message for this step in flow.log.");
    expect(host.querySelector('[role="status"]')!.textContent).toBe("No saved report belongs to this finding.");
  });

  it("is a named region the keyboard lands on, and its name carries the sentence about the line", async () => {
    const host = await mount(<EvidenceHeader evidence={setup()} />);
    const header = host.querySelector<HTMLElement>("section.ev")!;
    expect(header.getAttribute("aria-label")).toBe("Evidence for Setup timing. Highlighted line 43 of max.rpt.");
    expect(header.tabIndex).toBe(-1);
    expect(document.activeElement).toBe(header);
  });

  it("links the finding to its clock constraint and back to the highlighted line", async () => {
    const open = vi.fn(); const goTo = vi.fn();
    const host = await mount(<EvidenceHeader evidence={setup()} constraintLink={{ label: "Open constraint", open }} onGoToLine={goTo} />);
    const buttons = () => [...host.querySelectorAll("button")].map(item => item.textContent);
    expect(buttons()).toEqual(["Open constraint", "Go to line 43"]);
    for (const button of host.querySelectorAll("button")) await act(async () => { button.click(); });
    expect([open.mock.calls.length, goTo.mock.calls.length]).toEqual([1, 1]);
    expect([...host.querySelectorAll(".ev-facts dt")].map(item => item.textContent)).toEqual(["Failing stage:", "LibreLane says:", "Clock constraint:", "What to try:", "Report:"]);
    expect(host.querySelector('.ev-facts [data-status="failed"]')).not.toBeNull();
  });

  it("is compact: the message and the report open on demand; without a report there is nothing to fold", async () => {
    const host = await mount(<EvidenceHeader evidence={setup()} />);
    const quote = host.querySelector<HTMLDetailsElement>("details.ev-quote")!;
    const more = host.querySelector<HTMLDetailsElement>("details.ev-more")!;
    expect([quote.open, more.open]).toEqual([false, false]);
    expect(quote.querySelector("summary")!.textContent).toContain("Setup violations found in the following corners:");
    expect(more.textContent).toContain("Report:");
    expect(more.querySelector(".ev-why")).not.toBeNull();
    expect(host.querySelector('.ev-line-row [role="status"]')).not.toBeNull();
    await act(async () => root!.unmount()); document.body.innerHTML = "";
    const alone = await mount(<EvidenceHeader evidence={{ ...setup(), report: null }} />);
    expect(alone.querySelector("details.ev-more")).toBeNull();
    expect(alone.textContent).toContain("What to try:");
  });

  it("opens the evidence of another failed finding of the same run, and only when it can", async () => {
    const onOpen = vi.fn();
    const host = await mount(<EvidenceHeader evidence={setup()} onOpenEvidence={onOpen} />);
    const other = [...host.querySelectorAll("button")].find(item => item.textContent === "Open evidence for Hold timing")!;
    await act(async () => { other.click(); });
    expect(onOpen).toHaveBeenCalledWith("asic-c1ns00000001", { step: "73-checker-holdviolations" });
    await act(async () => root!.unmount()); document.body.innerHTML = "";
    const quiet = await mount(<EvidenceHeader evidence={setup()} />);
    expect(quiet.querySelector("button")).toBeNull();
  });
});
