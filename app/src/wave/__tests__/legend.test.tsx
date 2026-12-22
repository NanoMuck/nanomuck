// @vitest-environment jsdom
// W5a-A1 (AXS-01, SIG-13): the legend with toggles, swatches with line styles, units and live values; the default traces.
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { analogActions } from "../state/slices/analog";
import { RC_TRAN, click, cursors, dispatch, labels, mountAnalog, table, type, type Mounted } from "./analog-doc-support";

let m: Mounted | null = null;
afterEach(async () => { await m?.unmount(); m = null; });

const rows = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>(".wave-legend-row")];
const checkbox = (host: HTMLElement, name: string) => host.querySelector<HTMLInputElement>(`input[aria-label="Show ${name}"]`)!;
const valuesOf = (row: HTMLElement) => [...row.querySelectorAll(".wave-legend-values span")].map((span) => span.textContent);

describe("W5a-A1 the legend", () => {
  it("W5a-A1 rc-tran lists v(in) and v(out) with checkbox, swatch with line style, unit and value at A; A, B and delta with two cursors", async () => {
    const probe = vi.fn();
    m = await mountAnalog({ source: RC_TRAN, onProbe: probe });
    const [first, second] = rows(m.host);
    expect(rows(m.host).map((row) => row.dataset.trace)).toEqual(["v(in)", "v(out)"]);
    expect(checkbox(m.host, "v(in)").checked).toBe(true);
    expect(first!.querySelector("svg")!.getAttribute("class")).toContain("wave-swatch-1");
    expect(second!.querySelector("svg")!.getAttribute("class")).toContain("wave-swatch-2");
    // The line style is the non-colour channel: solid, then dashed.
    expect(first!.querySelector("line")!.getAttribute("stroke-dasharray")).toBe("");
    expect(second!.querySelector("line")!.getAttribute("stroke-dasharray")).toBe("6 4");
    expect(second!.querySelector(".wave-legend-unit")!.textContent).toBe("V");
    await cursors(m, 1e-4);
    expect(valuesOf(second!)).toEqual(["A 632.1 mV"]);
    await cursors(m, 1e-4, 2e-4);
    expect(valuesOf(rows(m.host)[1]!)).toEqual(["A 632.1 mV", "B 864.7 mV", "Δ 232.5 mV"]);
    await click(m.host.querySelector('[aria-label="Probe v(out)"]')!);
    expect(probe).toHaveBeenCalledWith("v(out)");
    // The canvas is a named image; the slider is the one focusable control of the pane.
    expect(m.host.querySelector('canvas[role="img"]')!.getAttribute("aria-label")).toBe("Analog waveform, 2 traces over 1 ms");
  });

  it("W5a-A1 unchecking a trace hides it in the same frame and rescales its lane unless the range is locked", async () => {
    m = await mountAnalog({ source: RC_TRAN });
    expect(labels(await m.repaint())).toContain("2 V");
    await act(async () => { checkbox(m!.host, "v(in)").click(); });
    const after = labels(await m.repaint());
    expect(after).not.toContain("2 V");
    expect(after).toContain("1 V");
    expect(m.store.getState().analog.edits.present.hidden).toEqual(["v(in)"]);
    expect(rows(m.host)[0]!.dataset.on).toBe("false");
    await act(async () => { checkbox(m!.host, "v(in)").click(); });
    const lane = m.store.getState().analog.edits.present.lanes[0]!;
    await dispatch(m, analogActions.laneRange(lane.id, [0, 3], true));
    await act(async () => { checkbox(m!.host, "v(in)").click(); });
    expect(labels(await m.repaint())).toContain("3 V");
  });

  it("W5a-A1 more than 12 traces add a filter field", async () => {
    const names = Array.from({ length: 13 }, (_, i) => `v(n${i})`);
    m = await mountAnalog({ source: table(names, 20) });
    const filter = m.host.querySelector<HTMLInputElement>('input[aria-label="Filter traces"]')!;
    await type(filter, "n12");
    expect(rows(m.host).map((row) => row.dataset.trace)).toEqual(["v(n12)"]);
    await type(filter, "zzz");
    expect(m.host.querySelector(".wave-legend-empty")!.textContent).toBe("No trace matches");
    await m.unmount();
    m = await mountAnalog({ source: table(names.slice(0, 12), 20) });
    expect(m.host.querySelector('input[aria-label="Filter traces"]')).toBeNull();
  });

  it("W5a-A1 the 33-column shape turns on the first 8 names without a dot, and the first 8 when every name has a dot", async () => {
    const plain = ["v(CLK)", "v(RST)", "v(PWM)", "v(FILTER)", "v(PADOUT)", "i(VDD)", "v(VOUT)", "v(PADMON)"];
    const inner = Array.from({ length: 25 }, (_, i) => `v(xchip.VDPWR.t${4760 + i})`);
    const names = [inner[0]!, ...plain, ...inner.slice(1), "v(LATE)"];
    m = await mountAnalog({ source: table(names, 10) });
    const on = () => rows(m!.host).filter((row) => row.dataset.on === "true").map((row) => row.dataset.trace);
    expect(on()).toEqual(plain);
    expect(rows(m.host)).toHaveLength(names.length);
    expect(m.host.querySelector(".wave-status")!.textContent).toBe(`8 of ${names.length} traces shown`);
    await m.unmount();
    m = await mountAnalog({ source: table(inner, 10) });
    expect(on()).toEqual(inner.slice(0, 8));
  });

  it("W5a-A1 the states: every trace hidden offers Show all traces, a header without rows says so", async () => {
    m = await mountAnalog({ source: RC_TRAN });
    await dispatch(m, analogActions.toggle("v(in)", false), analogActions.toggle("v(out)", false));
    expect(m.host.textContent).toContain("No traces shown");
    await act(async () => { [...m!.host.querySelectorAll("button")].find((b) => b.textContent === "Show all traces")!.click(); });
    expect(m.store.getState().analog.edits.present.hidden).toEqual([]);
    await m.unmount();
    const raw = vi.fn();
    m = await mountAnalog({ source: "time,v(out)\n", onShowRaw: raw }, { wait: () => document.body.textContent!.includes("No data rows") });
    expect(m.host.textContent).toContain("This file has a header and no numbers.");
    await m.unmount();
    m = await mountAnalog({ source: "", sourceName: "empty.csv" }, { wait: () => document.body.textContent!.includes("empty.csv has") });
    expect(m.host.querySelector(".wave-state-body")!.textContent).toBe("This file is emptyempty.csv has no content. Run the simulation again.");
  });
});
