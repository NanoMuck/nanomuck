// @vitest-environment jsdom
/** W5b-A4: the expression field (MTH-01, MTH-02): computed traces with the f mark, the error position, and no probe. */
import { afterEach, describe, expect, it } from "vitest";
import { withComputed } from "../ui/analog/expr/computed";
import { click, csv, mountAnalog, press, type, until, type Mounted } from "./analog-doc-support";

let mounted: Mounted | null = null;
afterEach(async () => { await mounted?.unmount(); mounted = null; });

const N = 101;
const SOURCE = csv("time,v(outp),v(outn),v(out),v(in),i(vdd)", Array.from({ length: N }, (_, i) => {
  const s = Math.sin((2 * Math.PI * i) / 50);
  return [i * 1e-6, 0.9 + 0.5 * s, 0.9 - 0.5 * s, 0.5, 2, -1e-3 * (1 + i / 100)];
}));

async function add(m: Mounted, text: string): Promise<void> {
  const input = m.host.querySelector<HTMLInputElement>(".wave-expr-input")!;
  await type(input, text);
  await click([...m.host.querySelectorAll<HTMLButtonElement>(".wave-expr-form button")].find((b) => b.textContent === "Add")!);
  await m.frame();
}
const legendRow = (m: Mounted, name: string) => [...m.host.querySelectorAll<HTMLElement>(".wave-legend-row")].find((row) => row.getAttribute("data-trace") === name);

describe("W5b-A4 computed traces", () => {
  it("W5b-A4: X opens the field; typed expressions add computed traces with the f mark and no probe", async () => {
    const probed: string[] = [];
    const m = (mounted = await mountAnalog({ source: SOURCE, sourceName: "diff.csv", onProbe: (name) => probed.push(name) }));
    await press(m.plot(), "x");
    const input = m.host.querySelector<HTMLInputElement>(".wave-expr-input")!;
    expect(document.activeElement).toBe(input);
    expect(input.getAttribute("aria-label")).toBe("Expression");
    const typed = ["v(outp)-v(outn)", "v(out)/v(in)", "-i(vdd)", "db(v(out)/v(in))"];
    for (const text of typed) await add(m, text);
    await until(() => m.store.getState().analog.traces.length === 9);
    for (const name of typed) {
      const row = legendRow(m, name)!;
      expect(row, name).toBeDefined();
      const mark = row.querySelector(".wave-computed-mark")!;
      expect(mark.textContent).toBe("ƒ");
      expect(mark.getAttribute("aria-label")).toContain("No source for a computed trace");
      expect(row.querySelector(".wave-legend-probe")).toBeNull();
      expect(row.querySelector('input[type="checkbox"]')).toHaveProperty("checked", true);
    }
    // File traces keep their probe and have no mark.
    expect(legendRow(m, "v(out)")!.querySelector(".wave-legend-probe")).not.toBeNull();
    expect(legendRow(m, "v(out)")!.querySelector(".wave-computed-mark")).toBeNull();
    // The units follow the arithmetic and each lands in the lane of its unit.
    const units = new Map(m.store.getState().analog.traces.map((t) => [t.name, t.unit]));
    expect(units.get("v(outp)-v(outn)")).toBe("V");
    expect(units.get("-i(vdd)")).toBe("A");
    expect(units.get("db(v(out)/v(in))")).toContain("dB");
    const lanes = m.store.getState().analog.edits.present.lanes;
    expect(lanes.find((lane) => lane.traces.includes("v(outp)-v(outn)"))!.traces).toContain("v(outp)");
    expect(lanes.find((lane) => lane.traces.includes("-i(vdd)"))!.traces).toContain("i(vdd)");
    expect(m.store.getState().measure.exprs).toEqual(typed.map((text) => ({ name: text, expr: text })));
    // Remove takes the trace and its legend row away.
    await click(m.host.querySelector<HTMLButtonElement>('button[aria-label="Remove -i(vdd)"]')!);
    await until(() => m.store.getState().analog.traces.length === 8);
    expect(legendRow(m, "-i(vdd)")).toBeUndefined();
    expect(probed).toEqual([]);
    await press(m.host.querySelector(".wave-expr-input")!, "Escape");
    expect(m.host.querySelector(".wave-expr")).toBeNull();
  });

  it("W5b-A4: an invalid expression shows the character position and adds nothing", async () => {
    const m = (mounted = await mountAnalog({ source: SOURCE, sourceName: "diff.csv" }));
    await press(m.plot(), "x");
    await add(m, "v(out) + ) 2");
    const alert = m.host.querySelector('.wave-expr [role="alert"]')!;
    expect(alert.querySelector("p")!.textContent).toBe("Position 10: unexpected symbol");
    expect(alert.querySelector("pre")!.textContent).toBe(`v(out) + ) 2\n${" ".repeat(9)}^`);
    const input = m.host.querySelector<HTMLInputElement>(".wave-expr-input")!;
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-describedby")).toBe(alert.id);
    expect(input.selectionStart).toBe(9);
    await add(m, "v(nowhere)*2");
    expect(m.host.querySelector('.wave-expr [role="alert"] p')!.textContent).toMatch(/^Position 1: /);
    await add(m, "v(out) +");
    expect(m.host.querySelector('.wave-expr [role="alert"] p')!.textContent).toBe("Position 9: the expression ends too early");
    await add(m, "alert(1)");
    expect(m.host.querySelector('.wave-expr [role="alert"] p')!.textContent).toMatch(/^Position 1: /);
    expect(m.store.getState().measure.exprs).toEqual([]);
    expect(m.store.getState().analog.traces).toHaveLength(5);
  });

  it("W5b-A4: computed values equal the arithmetic; a name that repeats a trace is numbered and a missing operand is told", async () => {
    const x = Float64Array.from({ length: 4 }, (_, i) => i);
    const model = {
      kind: "analog" as const, x, xAxis: { name: "time", unit: "s" }, issues: [], issuesCounted: 0,
      traces: [{ name: "v(a)", unit: "V", role: "v" as const, y: Float64Array.of(1, 2, 3, 4) }, { name: "i(b)", unit: "A", role: "i" as const, y: Float64Array.of(2, 2, 0, 1) }],
      stats: { bytes: 0, changes: 4, signals: 2, loadMs: 0, modelBytes: 96 },
    } as unknown as Parameters<typeof withComputed>[0];
    const out = withComputed(model, [{ name: "p", expr: "v(a)*i(b)" }, { name: "q", expr: "v(a)/i(b)" }, { name: "r", expr: "p - 1" }, { name: "s", expr: "v(gone)+1" }]);
    expect([...out.model.traces[2]!.y]).toEqual([2, 4, 0, 4]);
    expect(out.model.traces[2]!.unit).toBe("W");
    // A division by zero is a gap, not an infinity.
    expect(out.model.traces[3]!.y[2]).toBeNaN();
    expect(out.model.traces[3]!.gaps).toBe(1);
    expect([...out.model.traces[4]!.y]).toEqual([1, 3, -1, 3]);
    expect(out.model.traces.map((t) => t.role)).toEqual(["v", "i", "derived", "derived", "derived"]);
    expect(out.problems.map((p) => p.name)).toEqual(["s"]);
    expect(model.traces).toHaveLength(2);
    const m = (mounted = await mountAnalog({ source: SOURCE, sourceName: "diff.csv" }));
    await press(m.plot(), "x");
    await add(m, "v(out)");
    await until(() => m.store.getState().analog.traces.length === 6);
    expect(legendRow(m, "v(out) (2)")!.querySelector(".wave-computed-mark")).not.toBeNull();
  });
});
