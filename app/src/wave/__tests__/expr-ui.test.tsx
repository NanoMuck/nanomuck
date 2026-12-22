// @vitest-environment jsdom
/** W5b-A4: the expression field (MTH-01, MTH-02): computed traces with the f mark, the error position, and no probe. */
import { afterEach, describe, expect, it } from "vitest";
import { needsPhase, withComputed, withSizes } from "../ui/analog/expr/computed";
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

  it("an AC result names its curves: a click writes one, and v(out) leads to the size of v(out)", async () => {
    const m = (mounted = await mountAnalog({ source: csv("frequency_hz,mag(v(in)),mag(v(out))", Array.from({ length: 21 }, (_, i) => [Math.pow(10, i / 5), 1, 1 / (1 + i)])) }));
    await press(m.plot(), "x");
    const input = m.host.querySelector<HTMLInputElement>(".wave-expr-input")!;
    const names = () => [...m.host.querySelectorAll<HTMLButtonElement>(".wave-expr-names button")];
    expect(names().map((b) => b.textContent)).toEqual(["mag(v(in))", "mag(v(out))"]);
    await type(input, "db()");
    input.setSelectionRange(3, 3);
    await click(names()[1]!);
    expect(input.value).toBe("db(mag(v(out)))");
    expect(document.activeElement).toBe(input);
    await add(m, "db(v(out)/v(in))");
    const alert = () => m.host.querySelector('.wave-expr [role="alert"]')!;
    expect(alert().textContent).toContain("Position 4: no trace of this name");
    expect(alert().textContent).toContain("Here a signal is two curves: its size and its phase. Did you mean db(mag(v(out))/mag(v(in)))?");
    expect(m.store.getState().measure.exprs).toEqual([]);
    await click(alert().querySelector("button")!);
    await m.frame();
    expect(m.store.getState().measure.exprs).toEqual([{ name: "db(mag(v(out))/mag(v(in)))", expr: "db(mag(v(out))/mag(v(in)))" }]);
    // A name that stands for nothing here has no such answer.
    await add(m, "v(nowhere)");
    expect(alert().textContent).not.toContain("Did you mean");
  });

  it("an AC result offers no formula for the difference of two outputs: the size of it needs the phase", async () => {
    // Two outputs of the same size and opposite phase: the true difference is twice one output, that of the sizes is 0.
    const F = Array.from({ length: 21 }, (_, i) => Math.pow(10, i / 5));
    const m = (mounted = await mountAnalog({ source: csv("frequency_hz,mag(v(outp)),mag(v(outn))", F.map((f) => [f, 0.5 / Math.hypot(1, f / 1000), 0.5 / Math.hypot(1, f / 1000)])) }));
    await press(m.plot(), "x");
    const alert = () => m.host.querySelector('.wave-expr [role="alert"]')!;
    await add(m, "v(outp) - v(outn)");
    expect(alert().textContent).toContain("Here a signal is two curves: its size and its phase. The size of a sum or a difference needs the phase too");
    expect(alert().textContent).toContain("Ediff diff 0 outp outn 1");
    expect(alert().textContent).not.toContain("Did you mean");
    expect(alert().querySelector("button")).toBeNull();
    expect(m.store.getState().measure.exprs).toEqual([]);
    // The grey example is one that works here.
    const input = m.host.querySelector<HTMLInputElement>(".wave-expr-input")!;
    expect(input.placeholder).toBe("db(mag(v(outn))/mag(v(outp)))");
    await add(m, input.placeholder);
    expect(m.store.getState().measure.exprs).toHaveLength(1);
  });

  it("puts sizes only where the size of the result is made from them", () => {
    const names = ["mag(v(outp))", "phase_deg(v(outp))", "mag(v(outn))", "mag(v(in))", "mag(v(a+))"];
    for (const text of ["v(outp) - v(outn)", "db(v(outp)-v(outn))", "(v(outp)-v(outn))/v(in)", "1 + v(outp)/v(in)", "-v(outp) + v(outn)", "mag(v(outp)) - v(in)"]) {
      expect([withSizes(text, names), needsPhase(text, names)], text).toEqual([null, true]);
    }
    for (const [text, sizes] of [
      ["v(outp)/v(in)", "mag(v(outp))/mag(v(in))"], ["db(v(outp)/v(in)) - 3", "db(mag(v(outp))/mag(v(in))) - 3"], ["db(v(outp)) - db(v(in))", "db(mag(v(outp))) - db(mag(v(in)))"],
      ["v(outp)*1e-3", "mag(v(outp))*1e-3"], ["v(a+)*2", "mag(v(a+))*2"], ["v(outp)/(1+2)", "mag(v(outp))/(1+2)"],
    ]) expect([withSizes(text!, names), needsPhase(text!, names)], text).toEqual([sizes, false]);
    expect([withSizes("v(outp) -", names), needsPhase("v(outp) -", names)]).toEqual([null, false]);
  });

  it("a curve over time keeps the difference of two outputs as its example", async () => {
    const m = (mounted = await mountAnalog({ source: SOURCE, sourceName: "diff.csv" }));
    await press(m.plot(), "x");
    expect(m.host.querySelector<HTMLInputElement>(".wave-expr-input")!.placeholder).toBe("v(outp) - v(outn)");
  });
});
