// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import mvAccel from "../../../e2e/fixtures/wave/real/mv_accel.vcd?raw";
import counter from "../../../e2e/fixtures/wave/real/counter.vcd?raw";
import { mountDocument, texts, type Mounted } from "./doc-support";

/** The identifier codes of a VCD: printable ASCII, base 94 (the shared support module reads files, which jsdom cannot). */
const idCode = (index: number): string => {
  let out = "";
  let n = index;
  do { out = String.fromCharCode(33 + (n % 94)) + out; n = Math.floor(n / 94); } while (n > 0);
  return out;
};

/** 145 signals in one scope like the full mv_accel trace: clk, rst_n, 22 that change and 121 constants (the pinned file is a slice of it). */
function bigScope(): string {
  const lines = ["$timescale 1ps $end", "$scope module TOP $end", "$scope module mv_accel_tb $end"];
  const ids: string[] = [];
  const names: string[] = ["clk", "rst_n"];
  for (let i = 0; i < 22; i++) names.push(`data${i}`);
  for (let i = 0; i < 121; i++) names.push(`const${i}`);
  names.forEach((name, i) => { ids.push(idCode(i)); lines.push(`$var wire ${i >= 2 && i < 24 ? 8 : 1} ${idCode(i)} ${name} $end`); });
  lines.push("$upscope $end", "$upscope $end", "$enddefinitions $end", "#0");
  ids.forEach((id, i) => lines.push(i >= 2 && i < 24 ? `b00000000 ${id}` : `0${id}`));
  for (let step = 1; step <= 4; step++) {
    lines.push(`#${step * 5000}`);
    lines.push(`${step & 1}${ids[0]}`);
    if (step === 2) lines.push(`1${ids[1]}`);
    for (let i = 2; i < 24; i++) lines.push(`b${(step * (i + 1)).toString(2).padStart(8, "0")} ${ids[i]}`);
  }
  return `${lines.join("\n")}\n`;
}

let mounted: Mounted | null = null;
afterEach(async () => { await mounted?.unmount(); mounted = null; });

describe("W3b1-A4 the smart default view in the document (SIG-13)", () => {
  it("W3b1-A4 the status reads 24 of 145 signals shown (121 that never change are hidden) on a scope like mv_accel", async () => {
    mounted = await mountDocument({ source: bigScope() });
    expect(mounted.host.querySelector(".wave-status")!.textContent).toBe("24 of 145 signals shown (121 that never change are hidden)");
    expect(mounted.store.getState().edits.present.rows.length).toBe(24);
    expect(texts(mounted.host, '[role="option"] .wave-row-name').slice(0, 3)).toEqual(["clk", "rst_n", "data0"]);
    expect(mounted.host.querySelector(".wave-scope-badge")!.textContent).toBe("in TOP.mv_accel_tb");
    expect(mounted.host.querySelector('canvas[role="img"]')!.getAttribute("aria-label")).toBe("Simulation waveform, 24 signals over 20 ns");
  });

  it("W3b1-A4 the pinned real slice of mv_accel says 15 of 145 (130 hidden): the manifest's hand-written count", async () => {
    mounted = await mountDocument({ source: mvAccel });
    expect(mounted.host.querySelector(".wave-status")!.textContent).toBe("15 of 145 signals shown (130 that never change are hidden)");
    expect(texts(mounted.host, '[role="option"] .wave-row-name').slice(0, 2)).toEqual(["clk", "rst_n"]);
  });

  it("W3b1-A4 the cursor starts at the first change after the initial dump, over the rows shown", async () => {
    mounted = await mountDocument({ source: counter });
    const slider = mounted.host.querySelector('[role="slider"]')!;
    const state = mounted.store.getState();
    expect(state.cursors.a).not.toBeNull();
    expect(state.cursors.a).toBeGreaterThan(0);
    expect(slider.getAttribute("aria-valuenow")).toBe(String(state.cursors.a));
    expect(mounted.host.querySelector(".wave-status")!.textContent).toMatch(/signals shown/);
    // The whole trace is fitted.
    expect(state.view.from).toBeLessThanOrEqual(0);
    expect(state.view.to).toBeGreaterThanOrEqual(state.bounds.end);
  });
});
