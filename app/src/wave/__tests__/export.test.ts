/** W6-A5, the unit part (docs/WAVEFORM_V2.md EXP-01, EXP-03, EXP-04): the CSV text, copy values and the PNG size and layout. */
import { describe, expect, it, vi } from "vitest";
import type { DigitalModel, ViewRow } from "../model/types";
import { createVcdParser } from "../parse/vcd";
import { LIMITS } from "../parse/limits";
import { MAX_CSV_LINES, analogCsv, digitalCsv, textCell } from "../export/csv";
import { exportName, valuesText } from "../export/files";
import { PNG_MAX_SIDE, analogPng, digitalPng, pngSize, type CanvasFactory } from "../export/png";
import { PALETTE_VARIABLES, type Palette } from "../render/contract";
import { buildRowViews, createDeclIndex, rowValue } from "../state/selectors";
import { declCount, keyAt, pathAt } from "../model/packed";
import { formatTime } from "../model/time";
import { S } from "../ui/strings";
import { FALLBACK_PALETTE } from "../render/palette";
import { analogActions } from "../state/slices/analog";
import { createWaveStore } from "../state/store";
import { PlotData } from "../ui/analog/plot";
import { axisOf } from "../ui/analog/viewport";

const VCD = `$timescale 10ns $end
$scope module top $end
$var wire 1 ! clk $end
$var wire 4 " count [3:0] $end
$var wire 1 # =cmd $end
$upscope $end
$enddefinitions $end
#0
0!
b1011 "
-#
#5
1!
#10
0!
b0001 "
#15
1!
#20
b0010 "
`;

function model(): DigitalModel {
  const parser = createVcdParser({ maxModelBytes: 1 << 26, limits: LIMITS });
  parser.push(new TextEncoder().encode(VCD));
  const outcome = parser.finish();
  if (!outcome.ok) throw new Error(outcome.error.message);
  return outcome.model;
}
const signal = (path: string, radix?: "sdec" | "udec" | "bin"): ViewRow => ({ type: "signal", path, ...(radix ? { radix } : {}) });
/** Rows are stored by key (path plus range): the test names them by path. */
const keyed = (m: DigitalModel, row: ViewRow): ViewRow => {
  if (row.type === "group") return { ...row, rows: row.rows.map((inner) => keyed(m, inner)) };
  if (row.type !== "signal") return row;
  for (let i = 0; i < declCount(m.header); i++) if (pathAt(m.header, i) === row.path) return { ...row, key: keyAt(m.header, i) };
  return row;
};
const viewsOf = (m: DigitalModel, rows: ViewRow[]) => buildRowViews(m, rows.map((row) => keyed(m, row)), createDeclIndex(m));
const text = (result: ReturnType<typeof digitalCsv>): string => (result.ok ? result.parts.join("") : result.message);

describe("W6-A5 CSV export", () => {
  const m = model();

  it("W6-A5 writes time in the timescale unit, one line per change, the first line with every value at the range start", () => {
    const views = viewsOf(m, [signal("top.clk"), { type: "group", name: "g", collapsed: false, rows: [signal("top.count", "sdec")] }, { type: "divider", label: "d" }, signal("top.gone")]);
    expect(text(digitalCsv({ model: m, rows: views, from: 0, to: 20 }))).toBe(
      "time_ns,top.clk,top.count [3:0]\n0,0,-5\n50,1,-5\n100,0,1\n150,1,1\n200,1,2\n",
    );
    // A sub-range is self-contained: it starts with the values held at its start, even between two changes.
    const part = digitalCsv({ model: m, rows: views, from: 7.2, to: 16 });
    expect(text(part)).toBe("time_ns,top.clk,top.count [3:0]\n80,1,-5\n100,0,1\n150,1,1\n");
    expect(part).toMatchObject({ ok: true, lines: 3 });
    expect(text(digitalCsv({ model: m, rows: views, from: 0, to: 5, raw: true }))).toBe("time_ns,top.clk,top.count [3:0]\n0,0,1011\n50,1,1011\n");
    // Only changes of displayed rows make lines.
    expect(text(digitalCsv({ model: m, rows: viewsOf(m, [signal("top.count", "udec")]), from: 0, to: 20 }))).toBe("time_ns,top.count [3:0]\n0,11\n100,1\n200,2\n");
  });

  it("W6-A5 guards a lone '-' and a formula name with an apostrophe, never the number -5", () => {
    const views = viewsOf(m, [signal("top.=cmd"), signal("top.count", "sdec")]);
    const csv = text(digitalCsv({ model: m, rows: views, from: 0, to: 0 }));
    expect(csv.split("\n")[1]).toBe("0,'-,-5");
    expect(textCell("-")).toBe("'-");
    expect(textCell("=1+1")).toBe("'=1+1");
    expect(textCell("@x")).toBe("'@x");
    expect(textCell("\tx")).toBe("'\tx");
    expect(textCell('a,"b"')).toBe('"a,""b"""');
    expect(textCell("plain")).toBe("plain");
  });

  it("W6-A5 refuses more than 1,000,000 lines", () => {
    expect(MAX_CSV_LINES).toBe(1000000);
    const views = viewsOf(m, [signal("top.clk")]);
    expect(digitalCsv({ model: m, rows: views, from: 0, to: 20, maxLines: 4 })).toMatchObject({ ok: true, lines: 4 });
    expect(digitalCsv({ model: m, rows: views, from: 0, to: 20, maxLines: 3 })).toEqual({ ok: false, message: "Too many rows to export (limit 1,000,000)" });
    const x = Float64Array.from({ length: 1000001 }, (_, i) => i);
    const analog = { x, xAxis: { name: "time", unit: "s" }, traces: [{ name: "v(out)", unit: "V", role: "v" as const, y: x }] };
    expect(analogCsv({ model: analog, traces: ["v(out)"], from: 0, to: 1e9 })).toEqual({ ok: false, message: S.export.tooMany });
    expect(digitalCsv({ model: m, rows: [], from: 0, to: 1 })).toMatchObject({ ok: false });
  });

  it("W6-A5 writes analog samples at full precision, only in the range", () => {
    const analog = {
      x: Float64Array.of(0, 1e-9, 2e-9, 3e-9), xAxis: { name: "time", unit: "s" },
      traces: [{ name: "v(out)", unit: "V", role: "v" as const, y: Float64Array.of(0, 0.1 + 0.2, -5, NaN) }, { name: "-i", unit: "A", role: "i" as const, y: new Float64Array(4) }],
    };
    const result = analogCsv({ model: analog, traces: ["v(out)", "-i"], from: 3e-9, to: 1e-9 });
    expect(result.ok && result.parts.join("")).toBe("time,v(out),'-i\n1e-9,0.30000000000000004,0\n2e-9,-5,0\n3e-9,,0\n");
  });
});

describe("W6-A5 copy values", () => {
  it("W6-A5 writes Time and one line per row, with A, B and the difference for two cursors", () => {
    const m = model(), views = viewsOf(m, [signal("top.count", "udec"), signal("top.=cmd")]);
    const rows = views.map((view) => ({ name: view.path, at: (t: number) => ({ text: rowValue(m, view, t).text, numeric: view.radix === "udec" }) }));
    const time = (t: number) => formatTime(t, m.timescale);
    expect(valuesText(rows, 0, null, time)).toBe("Time\t0 ns\ntop.count\t11\ntop.=cmd\t'-\n");
    expect(valuesText(rows, 0, 10, time)).toBe("\tA\tB\tΔ\nTime\t0 ns\t100 ns\t100 ns\ntop.count\t11\t1\t-10\ntop.=cmd\t'-\t'-\t\n");
    expect(exportName("build/counter.vcd", "png")).toBe("counter.png");
  });
});

describe("W6-A5 PNG export", () => {
  const palette = Object.fromEntries(Object.keys(PALETTE_VARIABLES).map((k) => [k, `var-${k}`])) as unknown as Palette;

  it("W6-A5 doubles the size and cuts it to 8192 px a side", () => {
    expect(pngSize(960, 540)).toEqual({ width: 1920, height: 1080, cut: false });
    expect(pngSize(4096, 4096)).toEqual({ width: PNG_MAX_SIDE, height: PNG_MAX_SIDE, cut: false });
    expect(pngSize(5000, 100)).toEqual({ width: PNG_MAX_SIDE, height: 200, cut: true });
  });

  it("W6-A5 lays out the caption, the names, the values and the waves in the export canvas", async () => {
    const m = model(), views = viewsOf(m, [signal("top.clk"), signal("top.count", "udec")]);
    const made: { width: number; height: number; written: string[]; fills: string[]; images: number[][] }[] = [];
    const factory: CanvasFactory = (width, height) => {
      const log = { width, height, written: [] as string[], fills: [] as string[], images: [] as number[][] };
      made.push(log);
      const ctx = new Proxy({} as Record<string | symbol, unknown>, {
        get(target, key) {
          if (key in target) return target[key];
          if (key === "fillText") return (t: string) => log.written.push(t);
          if (key === "measureText") return (t: string) => ({ width: t.length * 7 });
          if (key === "drawImage") return (_: unknown, x: number, y: number) => log.images.push([x, y]);
          if (key === "fillRect") return () => log.fills.push(String(target.fillStyle));
          if (key === "createPattern") return () => null;
          return vi.fn();
        },
        set(target, key, value) { target[key] = value; return true; },
      });
      return { width, height, getContext: () => ctx, toBlob: (done) => done(new Blob(["png"], { type: "image/png" })) };
    };
    const input = {
      model: m, views, labels: ["clk", "count [3:0]"], view: { from: 0, to: 20 }, cursors: { a: 10, b: null, active: "a" as const, snap: true }, markers: [{ name: "m", time: 5 }],
      flag: { name: "Failure", time: 15 }, nameWidth: 160, valueWidth: 96, waveWidth: 400, palette, font: { size: 12, mono: "monospace", ui: "sans-serif" }, forcedColors: false,
      caption: "counter.vcd 0 s to 200 ns", createCanvas: factory,
    };
    const result = await digitalPng(input);
    expect(result).toMatchObject({ width: (160 + 96 + 400) * 2, height: (22 + 28 + 2 * 32) * 2, cut: false });
    expect(result.blob.type).toBe("image/png");
    const [sheet, wave, over] = made;
    expect(sheet!.written).toEqual(expect.arrayContaining(["counter.vcd 0 s to 200 ns", "clk", "count [3:0]", "0", "1"]));
    expect(sheet!.fills[0]).toBe("var-bg");
    expect(sheet!.images).toEqual([[512, 44], [512, 44]]);
    expect([wave!.width, wave!.height, over!.width]).toEqual([800, 184, 800]);
    expect(over!.written.join(" ")).toContain("Failure");
    // A bus drawn as a curve has its height and its range in the picture as well.
    made.length = 0;
    const curve = await digitalPng({ ...input, views: viewsOf(m, [signal("top.clk"), { type: "signal", path: "top.count", curve: "steps", height: 96 }]), cursors: { ...input.cursors, a: null } });
    expect(curve.height).toBe((22 + 28 + 32 + 96) * 2);
    expect(made[0]!.written).toEqual(["counter.vcd 0 s to 200 ns", "clk", "count [3:0]", "11", "1"]);
    const bare = await digitalPng({ ...input, caption: null, waveWidth: 9000 });
    expect(bare).toMatchObject({ width: PNG_MAX_SIDE, height: (28 + 2 * 32) * 2, cut: true });
  });
});
describe("the picture of an analog plot", () => {
  /** The words that were drawn, with the width of the finished picture. */
  const drawn = async (name: string, plot: number) => {
    const words: string[] = [], widths: number[] = [];
    const factory: CanvasFactory = (width, height) => {
      widths.push(width);
      const context: Record<string | symbol, unknown> = { measureText: (said: string) => ({ width: said.length * 7 }), fillText: (said: string) => { words.push(said); } };
      return { width, height, getContext: () => new Proxy(context, { get: (target, key) => (key in target ? target[key] : () => undefined), set: () => true }), toBlob: (done) => done(new Blob()) };
    };
    const x = Float64Array.from([1, 10, 100]);
    const data = new PlotData({ kind: "analog", analysis: "ac", xAxis: { name: "frequency_hz", unit: "Hz" }, x, traces: [{ name, unit: "deg", role: "phase", y: Float64Array.from([-1, -39.9561, -90]) }], issues: [], issuesCounted: 0 } as never);
    const store = createWaveStore("analog");
    store.dispatch(analogActions.ready({ traces: [{ name, unit: "deg", role: "phase" }], axis: axisOf(x), xName: "frequency_hz", xUnit: "Hz" }));
    store.dispatch(analogActions.cursor("a", 10));
    await analogPng({ data, state: store.getState().analog, plotWidth: plot, plotHeight: 300, legendWidth: 120, palette: FALLBACK_PALETTE, font: { size: 12, mono: "monospace", ui: "sans-serif" }, forcedColors: false, caption: null, createCanvas: factory });
    return { said: words.filter((said) => said.includes("deg") && said.includes("  ")), width: Math.max(...widths) / 2 };
  };

  it("makes the list as wide as its longest name and value", async () => {
    const { said, width } = await drawn("phase_deg(v(out))", 600);
    expect(said).toEqual(["phase_deg(v(out))  -39.9561 deg"]);
    expect(width).toBe(600 + 36 + 31 * 7);
  });

  it("gives the list at most half the picture: a longer name is cut in its middle, the value stays whole", async () => {
    const { said, width } = await drawn(`phase_deg(v(x1.${"stage.".repeat(20)}out))`, 300);
    expect(width).toBe(600);
    expect(said[0]).toMatch(/^phase_deg\(.*….*out\)\)  -39\.9561 deg$/);
    expect(said[0]!.length * 7).toBeLessThanOrEqual(300 - 36);
  });
});
