// @vitest-environment jsdom
/**
 * W5b-A1: the measure panels of the analog document (MEA-01 to MEA-05): every number with its levels and thresholds, the
 * level lines on the plot, the "not reached" results, and the DC phase with its Loop sign toggle.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { commandById } from "../state/commands";
import { analogActions } from "../state/slices/analog";
import { measureActions } from "../state/slices/analog-measure";
import { parseLevel } from "../ui/analog/measure/compute";
import { NARROW, RC_AC, RC_PHASE, RC_TRAN, click, csv, cursors, dispatch, mountAnalog, press, type, until, type Mounted } from "./analog-doc-support";

let mounted: Mounted | null = null;
afterEach(async () => { await mounted?.unmount(); mounted = null; });

const reading = (m: Mounted, id: string) => {
  const row = m.host.querySelector(`.wave-measure tr[data-reading="${id}"]`)!;
  return { label: row.querySelector("th")!.textContent!, value: row.querySelector(".wave-measure-value")!.textContent!, note: row.querySelector(".wave-measure-note")!.textContent!, ok: row.getAttribute("data-ok") === "true" };
};
const panelText = (m: Mounted) => m.host.querySelector(".wave-measure")?.textContent ?? "";
const run = async (m: Mounted, ...actions: Parameters<typeof dispatch>[1][]) => { await dispatch(m, ...actions); };

/** An inverting two-pole open loop: A0 = 1000, poles at 1 kHz and 1 MHz, with the principal value of its phase. */
const F = Array.from({ length: 321 }, (_, i) => Math.pow(10, i / 40));
const gain = (f: number) => 1000 / (Math.hypot(1, f / 1e3) * Math.hypot(1, f / 1e6));
const wrap = (degrees: number) => ((((degrees + 180) % 360) + 360) % 360) - 180;
const phase = (f: number) => wrap(180 - ((Math.atan(f / 1e3) + Math.atan(f / 1e6)) * 180) / Math.PI);
const OPEN_LOOP = csv("frequency_hz,mag(v(out))", F.map((f) => [f, gain(f)]));
const OPEN_PHASE = csv("frequency_hz,phase_deg(v(out))", F.map((f) => [f, phase(f)]));

describe("W5b-A1 measure panels", () => {
  it("a click into the curves gives them the keyboard, so that K works right after it", async () => {
    const m = (mounted = await mountAnalog({ source: RC_TRAN, sourceName: "rc.csv" }));
    // A browser gives the focus to the nearest element around the click that can take it.
    expect(m.host.querySelector(".wave-plot canvas")!.closest("[tabindex]")).toBe(m.host.querySelector(".wave-analog"));
  });

  it("W5b-A1: K opens the panel; every number prints its levels and thresholds and the base, top and 10/90 lines are drawn", async () => {
    const m = (mounted = await mountAnalog({ source: RC_TRAN, sourceName: "rc.csv" }));
    await press(m.plot(), "k");
    expect(m.host.querySelector('.wave-measure[data-kind="window"]')).not.toBeNull();
    expect(panelText(m)).toContain("Mean over the span, trapezoidal");
    expect(panelText(m)).toContain("RMS");
    await run(m, analogActions.select("v(out)"), measureActions.open("edge", "rise"));
    await cursors(m, 0, 1e-3);
    expect(panelText(m)).toContain("Span: cursor A 0 s to cursor B 1 ms");
    const rise = reading(m, "rise");
    expect(rise.ok).toBe(true);
    expect(parseFloat(rise.value)).toBeGreaterThan(215);
    expect(parseFloat(rise.value)).toBeLessThan(224);
    expect(rise.value).toContain("µs");
    expect(rise.note).toMatch(/10 % \(.*V\) to 90 % \(.*V\); base 0 V, top /);
    // Every number says the levels or thresholds it was taken at.
    const rows = [...m.host.querySelectorAll('.wave-measure tr[data-ok="true"]')];
    expect(rows.length).toBeGreaterThanOrEqual(7);
    for (const row of rows) expect(row.querySelector(".wave-measure-note")!.textContent!.length, row.getAttribute("data-reading")!).toBeGreaterThan(0);
    expect(reading(m, "settling").note).toContain("± 2 %");
    expect(reading(m, "overshoot").note).toContain("amplitude");
    expect(reading(m, "overshoot").value).toBe("0.0 %");
    expect(m.host.querySelector('tr[data-reading="rise"]')!.getAttribute("aria-current")).toBe("true");
    const drawn = (await m.repaint()).filter((c) => c.op === "fillText").map((c) => String(c.args[0]));
    for (const label of ["base", "top", "10 %", "90 %"]) expect(drawn).toContain(label);
    // 20/80 changes the thresholds that are printed and drawn.
    await run(m, measureActions.params({ thresholds: "20-80" }));
    expect(reading(m, "rise").note).toContain("20 % (");
    const again = (await m.repaint()).filter((c) => c.op === "fillText").map((c) => String(c.args[0]));
    expect(again).toContain("80 %");
    expect(again).not.toContain("90 %");
    // Closing the panel takes the lines away.
    await click(m.host.querySelector(".wave-measure-close")!);
    await m.frame();
    expect((await m.repaint()).filter((c) => c.op === "fillText").map((c) => String(c.args[0]))).not.toContain("base");
  });

  it("W5b-A1: 'No settled level in the span' and 'Level not reached in this span' appear instead of numbers", async () => {
    const m = (mounted = await mountAnalog({ source: RC_TRAN, sourceName: "rc.csv" }));
    await run(m, analogActions.select("v(out)"), measureActions.open("edge"));
    await cursors(m, 0, 1e-4);
    expect(reading(m, "rise")).toMatchObject({ ok: false, value: "No settled level in the span" });
    expect(reading(m, "top").value).toBe("No settled level in the span");
    expect(reading(m, "rise").note).toContain("thresholds 10 % and 90 %");
    await cursors(m, 0, 1e-3);
    await run(m, measureActions.open("crossings"));
    expect(reading(m, "level").note).toContain("50 % between base and top");
    expect(reading(m, "count").value).toBe("1");
    const field = m.host.querySelector<HTMLInputElement>(".wave-measure input")!;
    await type(field, "5");
    await press(field, "Enter");
    expect(reading(m, "count")).toMatchObject({ ok: false, value: "Level not reached in this span" });
    expect(reading(m, "count").note).toContain("(typed)");
    await type(field, "five");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(parseLevel("1.5m")).toBeCloseTo(1.5e-3, 12);
    expect(parseLevel("2 meg")).toBe(2e6);
    expect(parseLevel("1,5")).toBeNull();
  });

  it("W5b-A1: N and Shift+N move cursor A to the next and previous crossing", async () => {
    const sine = csv("time,v(a)", Array.from({ length: 401 }, (_, i) => [i * 1e-5, Math.sin(2 * Math.PI * 1000 * i * 1e-5 + 0.3)]));
    const m = (mounted = await mountAnalog({ source: sine, sourceName: "sine.csv" }));
    await run(m, measureActions.params({ level: 0 }));
    await cursors(m, 0);
    await press(m.plot(), "n");
    const first = m.store.getState().analog.cursors.a!;
    expect(first).toBeCloseTo((Math.PI - 0.3) / (2 * Math.PI * 1000), 6);
    await press(m.plot(), "n");
    expect(m.store.getState().analog.cursors.a! - first).toBeCloseTo(0.5e-3, 6);
    await press(m.plot(), "N", { shiftKey: true });
    expect(m.store.getState().analog.cursors.a!).toBeCloseTo(first, 9);
    await press(m.plot(), "N", { shiftKey: true });
    expect(m.host.querySelector(".wave-message")!.textContent).toBe("No earlier crossing");
    expect(m.host.querySelectorAll(".wave-measure-crossings button").length).toBeGreaterThan(6);
    // Period and frequency of the same sine, with the threshold printed.
    await run(m, measureActions.open("pulse"));
    expect(reading(m, "period").value).toBe("1 ms");
    expect(reading(m, "frequency").value).toBe("1 kHz");
    expect(reading(m, "period").note).toContain("Level 0 V (typed)");
  });

  it("W5b-A1: 'Not reached in this sweep' appears for a one-pole response, with the bandwidth it does hold", async () => {
    const m = (mounted = await mountAnalog({ source: RC_AC, sourceName: "ac.csv", companions: [{ name: "phase.csv", source: RC_PHASE }] }, { wait: false }));
    await until(() => m.store.getState().analog.traces.length === 2);
    await run(m, analogActions.select("mag(v(out))"), measureActions.open("response", "bandwidth"));
    const bandwidth = reading(m, "bandwidth");
    expect(parseFloat(bandwidth.value)).toBeCloseTo(1, 2);
    expect(bandwidth.value).toContain("kHz");
    expect(bandwidth.note).toContain("3.01 dB under");
    expect(reading(m, "unity").value).toBe("Not reached in this sweep");
    expect(reading(m, "margins").value).toBe("Not reached in this sweep");
    expect(reading(m, "dc").note).toContain("lowest frequency");
    expect(reading(m, "peak").label).toMatch(/Peak|Sampled peak/);
  });

  it("W5b-A1: phi0 is printed and the Loop sign toggle flips the phase margin by 180 deg", async () => {
    const m = (mounted = await mountAnalog({ source: OPEN_LOOP, sourceName: "ac.csv", companions: [{ name: "phase.csv", source: OPEN_PHASE }] }, { wait: false }));
    await until(() => m.store.getState().analog.traces.length === 2);
    await run(m, analogActions.select("mag(v(out))"), measureActions.open("response", "margins"));
    expect(reading(m, "phi0").value).toBe("180.0°");
    const margin = parseFloat(reading(m, "margins").value);
    expect(Math.abs(margin - 52)).toBeLessThan(1);
    expect(reading(m, "margins").note).toContain("φ0 = 180.0°");
    expect(reading(m, "margins").note).toContain("f_u = ");
    const toggle = m.host.querySelector<HTMLButtonElement>('[data-action="loop-sign"]')!;
    expect(toggle.textContent).toContain("inverting (φ0 = ±180°)");
    await click(toggle);
    await m.frame();
    expect(reading(m, "phi0").value).toBe("0.0°");
    const flipped = parseFloat(reading(m, "margins").value);
    expect(Math.abs(Math.abs(flipped - margin) - 180)).toBeLessThan(0.11);
    expect(m.host.querySelector('[data-action="loop-sign"]')!.textContent).toContain("non-inverting");
    await click(m.host.querySelector('[data-action="loop-sign"]')!);
    await m.frame();
    expect(parseFloat(reading(m, "margins").value)).toBe(margin);
  });

  it("W5b-A1: the delay to a second trace prints both 50 % levels; Esc closes the panel", async () => {
    const two = csv("time,v(a),v(b)", Array.from({ length: 201 }, (_, i) => [i * 1e-5, i < 20 ? 0 : 1, i < 70 ? 0 : 2]));
    const m = (mounted = await mountAnalog({ source: two, sourceName: "two.csv" }));
    await cursors(m, 0, 2e-3);
    await run(m, analogActions.select("v(a)"), measureActions.open("delay", "delay"));
    expect(reading(m, "delay").label).toBe("Delay to v(b)");
    expect(reading(m, "delay").value).toBe("500 µs");
    expect(reading(m, "delay").note).toContain("500 mV");
    expect(reading(m, "delay").note).toContain("1 V");
    await press(m.host.querySelector(".wave-measure select")!, "Escape");
    expect(m.host.querySelector(".wave-measure")).toBeNull();
  });
});

describe("the Measure button and what stands there", () => {
  const button = (m: Mounted) => [...m.host.querySelectorAll<HTMLButtonElement>(".wave-toolbar button")].find((b) => b.textContent === "Measure");
  const rows = (menu: ParentNode | null) => [...(menu?.querySelectorAll('[role="menuitem"]') ?? [])].map((e) => e.querySelector(".ui-menu-label")?.textContent ?? e.textContent!);
  const menuOf = async (m: Mounted, opener: Element) => {
    await click(opener);
    const list = rows(document.querySelector('[role="menu"]'));
    await press(document.querySelector('[role="menu"]')!, "Escape");
    await m.frame();
    return list;
  };
  /** The filter with its input recorded too: the run drives it with 1 V at every frequency. */
  const BOTH = csv("frequency_hz,mag(v(in)),mag(v(out))", Array.from({ length: 121 }, (_, i) => Math.pow(10, i / 20)).map((f) => [f, 1, 1 / Math.hypot(1, f / 1000)]));

  it("holds the measurements of this x axis, the ones for a filter first, and takes them out of the long menu", async () => {
    let m = (mounted = await mountAnalog({ source: RC_AC }));
    expect(await menuOf(m, button(m)!)).toEqual(["Gain at a frequency", "-3 dB bandwidth", "Unity-gain frequency", "Gain and phase margin", "Window statistics", "Level crossings"]);
    const more = (await menuOf(m, m.host.querySelector('[data-tool="more"]')!)).join("|");
    expect(more).toContain("Overlay run");
    for (const gone of ["-3 dB bandwidth", "Window statistics", "Settling time"]) expect(more).not.toContain(gone);
    await m.unmount();
    m = mounted = await mountAnalog({ source: RC_TRAN });
    expect(await menuOf(m, button(m)!)).toEqual(["Rise and fall time", "Overshoot", "Settling time", "Delay between traces", "Period, frequency and duty", "Window statistics", "Level crossings"]);
  });

  it("a narrow document has no room for the button: the same measurements stand in the long menu", async () => {
    const m = (mounted = await mountAnalog({ source: RC_AC }, { sizes: NARROW }));
    expect(button(m)).toBeUndefined();
    const more = (await menuOf(m, m.host.querySelector('[data-tool="more"]')!)).join("|");
    expect(more).toContain("-3 dB bandwidth");
    expect(more).not.toContain("Settling time");
  });

  it("offers nothing over time for a frequency response, neither as a command nor in the panel", async () => {
    const m = (mounted = await mountAnalog({ source: RC_AC }));
    const host = { state: m.store.getState(), analog: { model: {} }, measure: {} } as never;
    for (const id of ["rise", "overshoot", "settling", "delay", "period"]) expect(commandById(`analog.measure.${id}`)!.enabled(host), id).toEqual({ ok: false, reason: "Needs a curve over time" });
    await press(m.plot(), "k");
    expect([...m.host.querySelector<HTMLSelectElement>(".wave-measure select")!.options].map((o) => o.textContent)).toEqual(["Window statistics", "Level crossings", "Frequency response"]);
  });

  it("-3 dB bandwidth takes the output and not the constant input, brings its line into view and says the value", async () => {
    const seen: string[] = [];
    Element.prototype.scrollIntoView = vi.fn(function (this: Element) { seen.push(this.getAttribute("data-reading") ?? this.tagName); });
    try {
      const m = (mounted = await mountAnalog({ source: BOTH }));
      expect(m.store.getState().analog.selected).toBe("mag(v(out))");
      await click(button(m)!);
      await click([...document.querySelectorAll('[role="menuitem"]')].find((e) => e.textContent === "-3 dB bandwidth")!);
      await m.frame();
      expect(reading(m, "bandwidth").value).toMatch(/^(1 kHz|99\d(\.\d+)? Hz)$/);
      expect(seen).toEqual(["bandwidth"]);
      expect(m.host.querySelector('.wave-measure [role="status"]')!.textContent).toBe(`mag(v(out)), -3 dB bandwidth: ${reading(m, "bandwidth").value}`);
      // Moving a cursor is no new question; the same choice again is one.
      await cursors(m, 100);
      expect(seen).toHaveLength(1);
      const region = m.host.querySelector('.wave-measure [role="status"]')!, said = region.textContent;
      let changes = 0;
      const heard = new MutationObserver((records) => { changes += records.length; });
      heard.observe(region, { childList: true, characterData: true, subtree: true });
      await run(m, measureActions.open("response", "bandwidth"));
      expect(seen).toHaveLength(2);
      // A screen reader speaks what changes: the same sentence is put there anew in the same region.
      expect(changes).toBeGreaterThan(0);
      expect(m.host.querySelector('.wave-measure [role="status"]')).toBe(region);
      expect(region.textContent).toBe(said);
      // A cursor that moves is still silent.
      changes = 0;
      await cursors(m, 200);
      expect(changes).toBe(0);
      heard.disconnect();
    } finally { delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView; }
  });
});
