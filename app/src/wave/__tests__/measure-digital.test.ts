import { describe, expect, it } from "vitest";
import { realBytes } from "../__fixtures__/load";
import { formatFrequency, formatSeconds, secondsPerTick } from "../model/time";
import { measurePulse } from "../query/measure-digital";
import { nextEdge, storeOf } from "../query/digital";
import { findSignal, mustModel, parseChunked, parseText } from "./support";

function clockText(periods: number[], unit = "1ns", duty = 0.5): { text: string; rises: number[] } {
  const lines = [`$timescale ${unit} $end`, "$scope module t $end", "$var wire 1 ! clk $end", "$upscope $end", "$enddefinitions $end", "#0", "0!"];
  const rises: number[] = [];
  let t = 4;
  for (const period of periods) {
    rises.push(t);
    lines.push(`#${t}`, "1!", `#${t + Math.round(period * duty)}`, "0!");
    t += period;
  }
  rises.push(t);
  lines.push(`#${t}`, "1!", `#${t + 3}`, "0!");
  return { text: lines.join("\n"), rises };
}

describe("W1a-A9: digital pulse metrics (MEA-01)", () => {
  it("W1a-A9 counter.vcd clk between two rising edges gives 10 ns, 100 MHz and 50 %", () => {
    const model = mustModel(parseChunked(realBytes("counter.vcd"), 1 << 20));
    const clk = storeOf(model, findSignal(model, "TOP.counter_tb.clk"))!;
    const first = nextEdge(model.times, clk, -1, "rise", "verilog")!;
    const second = nextEdge(model.times, clk, first.time, "rise", "verilog")!;
    const metrics = measurePulse(model, clk, { a: first.time, b: second.time, from: 0, to: model.endTime });
    expect(metrics.mode).toBe("pair");
    expect(metrics.cycles).toBe(1);
    expect(metrics.period).toBe(10000);
    expect(formatSeconds(metrics.period! * secondsPerTick(model.timescale))).toBe("10 ns");
    expect(formatFrequency(metrics.frequency!)).toBe("100 MHz");
    expect(metrics.duty).toBeCloseTo(0.5, 12);
    expect(formatSeconds(metrics.high! * secondsPerTick(model.timescale))).toBe("5 ns");
    expect(formatSeconds(metrics.low! * secondsPerTick(model.timescale))).toBe("5 ns");
    expect(metrics.unknownTransitions).toBe(0);
    // Swapped cursors give the same result; a span of three cycles gives the mean period.
    expect(measurePulse(model, clk, { a: second.time, b: first.time, from: 0, to: 1 }).period).toBe(10000);
    const third = nextEdge(model.times, clk, second.time, "rise", "verilog")!;
    const fourth = nextEdge(model.times, clk, third.time, "rise", "verilog")!;
    const three = measurePulse(model, clk, { a: first.time, b: fourth.time, from: 0, to: 1 });
    expect(three.cycles).toBe(3);
    expect(three.period).toBe(10000);
    expect(three.duty).toBeCloseTo(0.5, 12);
  });

  it("W1a-A9 counter.vcd over the whole window: mean, minimum and maximum period and the cycle count", () => {
    const model = mustModel(parseChunked(realBytes("counter.vcd"), 1 << 20));
    const clk = storeOf(model, findSignal(model, "TOP.counter_tb.clk"))!;
    const window = measurePulse(model, clk, { a: null, b: null, from: 0, to: model.endTime });
    expect(window.mode).toBe("window");
    expect(window.periodMin).toBe(10000);
    expect(window.periodMax).toBe(10000);
    expect(window.periodMean).toBe(10000);
    expect(window.cycles).toBe(window.edges - 1);
    expect(window.edges).toBeGreaterThan(100);
  });

  it("W1a-A9 a single cursor shows the pulse that contains it, with its level and an open end", () => {
    const { text } = clockText([10, 10, 10]);
    const model = mustModel(parseText(text));
    const clk = model.stores[0]!;
    // 0 until 4, high 4 to 9, low 9 to 14 ...
    const high = measurePulse(model, clk, { a: 6, b: null, from: 0, to: 100 });
    expect(high).toMatchObject({ mode: "single", pulse: { level: 1, start: 4, end: 9, width: 5, open: false } });
    const low = measurePulse(model, clk, { a: 11, b: null, from: 0, to: 100 });
    expect(low.pulse).toMatchObject({ level: 0, start: 9, width: 5 });
    const last = measurePulse(model, clk, { a: 1000, b: null, from: 0, to: 100 });
    expect(last.pulse!.open).toBe(true);
    expect(measurePulse(model, clk, { a: null, b: 7, from: 0, to: 1 }).mode, "the second cursor alone also names a pulse").toBe("single");
  });

  it("W1a-A9 a generated clock with a known period sequence gives the analytic mean within one tick", () => {
    const periods = [10, 12, 8, 10, 14, 6, 10, 16, 12, 8, 20, 10];
    const { text, rises } = clockText(periods);
    const model = mustModel(parseText(text));
    const clk = model.stores[0]!;
    const analytic = (rises[rises.length - 1]! - rises[0]!) / periods.length;
    const window = measurePulse(model, clk, { a: null, b: null, from: 0, to: model.endTime });
    expect(window.edges).toBe(periods.length + 1);
    expect(window.periods).toBe(periods.length);
    expect(Math.abs(window.periodMean! - analytic)).toBeLessThanOrEqual(1);
    expect(window.periodMin).toBe(6);
    expect(window.periodMax).toBe(20);
    // Cursors on the first and the last rising edge: the same mean, as a number of cycles.
    const pair = measurePulse(model, clk, { a: rises[0]!, b: rises[rises.length - 1]!, from: 0, to: 1 });
    expect(pair.cycles).toBe(periods.length);
    expect(Math.abs(pair.period! - analytic)).toBeLessThanOrEqual(1);
    expect(pair.duty!).toBeGreaterThan(0.4);
    expect(pair.duty!).toBeLessThan(0.6);
    // A window that holds a part of the clock.
    const part = measurePulse(model, clk, { a: null, b: null, from: rises[2]!, to: rises[6]! });
    expect(part.edges).toBe(5);
    expect(Math.abs(part.periodMean! - (rises[6]! - rises[2]!) / 4)).toBeLessThanOrEqual(1);
    const hz = 1 / (analytic * secondsPerTick(model.timescale));
    expect(Math.abs(window.frequency! - hz) / hz).toBeLessThan(0.02);
  });

  it("W1a-A9 x and z transitions are counted and reported, and are not counted as edges", () => {
    const lines = ["$timescale 1ns $end", "$scope module t $end", "$var wire 1 ! s $end", "$upscope $end", "$enddefinitions $end"];
    const sequence = ["0", "1", "0", "x", "1", "z", "0", "1", "0", "1"];
    sequence.forEach((value, i) => lines.push(`#${i * 10}`, `${value}!`));
    const model = mustModel(parseText(lines.join("\n")));
    const s = model.stores[0]!;
    const all = measurePulse(model, s, { a: null, b: null, from: 0, to: 100 });
    // known rises: 0->1 at 10, 0->1 at 70, 0->1 at 90 (x->1 at 40 is unknown, z->0 is a fall); unknown transitions: 0->x, x->1, 1->z, z->0
    expect(all.unknownTransitions).toBe(4);
    expect(all.edges).toBe(3);
    const pair = measurePulse(model, s, { a: 10, b: 90, from: 0, to: 1 });
    expect(pair.unknownTransitions).toBe(4);
    expect(pair.cycles).toBe(2);
    const vhdl = measurePulse(model, s, { a: null, b: null, from: 0, to: 100 }, "vhdl");
    expect(vhdl.unknownTransitions).toBe(4);
  });

  it("W1a-A9 rows that are not single-bit, empty rows and a file without a timescale give no metrics or no frequency", () => {
    const model = mustModel(parseText("$timescale 1ns $end\n$scope module t $end\n$var wire 4 ! b [3:0] $end\n$upscope $end\n$enddefinitions $end\n#0\nb0 !\n#5\nb1 !\n"));
    expect(measurePulse(model, model.stores[0]!, { a: 0, b: 5, from: 0, to: 5 }).mode).toBe("none");
    const ticks = mustModel(parseText("$scope module t $end\n$var wire 1 ! c $end\n$upscope $end\n$enddefinitions $end\n#0\n0!\n#5\n1!\n#10\n0!\n#15\n1!\n"));
    const metrics = measurePulse(ticks, ticks.stores[0]!, { a: 5, b: 15, from: 0, to: 15 });
    expect(metrics.period).toBe(10);
    expect(metrics.frequency).toBeUndefined();
  });
});
