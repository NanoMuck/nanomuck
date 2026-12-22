import { describe, expect, it } from "vitest";
import {
  CELL_PX, FALLBACK_PALETTE, HIT_RADIUS, KEY_PAN, KEY_ZOOM, MAX_EVENTS, MAX_ISSUES, MAX_ROWS, MIN_SPAN, TICK_BUDGET,
  axisTicks, binEvents, binSpecFor, buildModel, cellAt, clampRange, computeStats, describeHit, describeStats, downloadName,
  drawRaster, eventsToCsv, fitRange, formatCount, formatRate, formatSteps, headerOf, hitTest, keyAction, layoutOf, limitsFor,
  lowerBound, niceStep, panPixels, panRange, parseEventCsv, previousStepOf, readPalette, rowAt, statsToCsv, stepToX,
  tableNotes, upperBound, xToStep, zoomRange,
} from "./spikeRaster";
import type { DrawOptions, EventKind, EventTable, HitInfo, RasterContext, RasterPalette, StepRange } from "./spikeRaster";

// The fixtures app/e2e/fixtures/spikes.csv ("step,neuron") and inputs.csv ("step,address") are in the bench's format but
// are NOT output of the Verilator bench: they come from a small stdlib-Python simulation of the update rules in
// docs/NEUROMORPHIC.md section 1 (8 neurons, 8 inputs, 300 steps; V_BITS 12, W_BITS 6, LEAK_SHIFT 3, THRESH 200,
// RESET_V 0, REFRAC 2; weights and stimulus from a seeded LCG, so a rerun gives the same bytes). The numbers asserted
// below (counts, intervals, per-neuron statistics) were computed by that script, independently of the code under test.
// SHA-256 spikes.csv c8a03d667c3e8ddefc96e4c47d4c4560aed1ed96dea4ab817812b11912b77166
// SHA-256 inputs.csv 260c7ff08eec73f5ad73e3d586b4b61e6ec9135852f5c0d013344ff91aab36ec
// Replace the files with a real bench run and the numbers asserted here change with them.
const fixtures = import.meta.glob("../../e2e/fixtures/*.csv", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const fixture = (name: string) => fixtures[`../../e2e/fixtures/${name}`];

function ok(text: string, kind: EventKind = "spikes", limit?: number): EventTable {
  const result = parseEventCsv(text, kind, limit);
  if (!result.ok) throw new Error(`parse failed: ${JSON.stringify(result.issues)}`);
  return result.table;
}
const rows = (table: EventTable) => Array.from({ length: table.count }, (_, i) => [table.steps[i], table.ids[i]]);
const fail = (text: string, kind: EventKind = "spikes") => {
  const result = parseEventCsv(text, kind);
  if (result.ok) throw new Error("expected the parse to fail");
  return result;
};

// A small network by hand: neuron 0 fires at 2, 5, 9, 10; neuron 1 at 3; neuron 2 is declared but silent.
const SPIKES = "step,neuron\n2,0\n3,1\n5,0\n9,0\n10,0\n";
const INPUTS = "step,address\n1,0\n1,1\n4,1\n";
const small = () => buildModel(ok(SPIKES), { neurons: 3, steps: 12, inputs: ok(INPUTS, "inputs") });

describe("parsing", () => {
  it("reads a header and whole-number rows into ascending arrays", () => {
    const table = ok(SPIKES);
    expect(table).toMatchObject({ kind: "spikes", count: 5, idLimit: 2, firstStep: 2, lastStep: 10, hasHeader: true, reordered: false, omitted: 0 });
    expect(rows(table)).toEqual([[2, 0], [3, 1], [5, 0], [9, 0], [10, 0]]);
    const inputs = ok(INPUTS, "inputs");
    expect(inputs).toMatchObject({ kind: "inputs", count: 3, idLimit: 2 });
    expect(rows(inputs)).toEqual([[1, 0], [1, 1], [4, 1]]);
    expect(headerOf("spikes")).toBe("step,neuron");
    expect(headerOf("inputs")).toBe("step,address");
  });

  it("accepts a header with no rows, and a file with no content, and says which it was", () => {
    for (const text of ["step,neuron", "step,neuron\n", "step,neuron\r\n", "\n\nstep,neuron\n\n"]) {
      expect(ok(text)).toMatchObject({ count: 0, hasHeader: true, idLimit: 0, firstStep: null, lastStep: null });
    }
    for (const text of ["", "   \n\r\n  "]) {
      expect(ok(text)).toMatchObject({ count: 0, hasHeader: false, firstStep: null });
    }
  });

  it("is tolerant of CRLF, a byte-order mark, blank lines, a missing final newline and padding", () => {
    const expected = [[1, 0], [2, 1], [3, 2]];
    expect(rows(ok("step,neuron\r\n1,0\r\n2,1\r\n3,2\r\n"))).toEqual(expected);
    expect(rows(ok("﻿step,neuron\n1,0\n2,1\n3,2"))).toEqual(expected);
    expect(rows(ok("step,neuron\r\n\r\n1,0\r\n  \r\n2,1\n3,2\r\n\r\n"))).toEqual(expected);
    expect(rows(ok("step,neuron\n 1 , 0 \n\t2,\t1\n\"3\",\"2\"\n"))).toEqual(expected);
  });

  it("accepts the header in any case and column order, ignores extra columns, and takes the documented aliases", () => {
    expect(rows(ok("Step, Neuron\n4,1\n"))).toEqual([[4, 1]]);
    expect(rows(ok("neuron,step\n3,10\n"))).toEqual([[10, 3]]);
    expect(rows(ok("step,neuron,potential\n1,2,99\n3,4,100\n"))).toEqual([[1, 2], [3, 4]]);
    expect(rows(ok("step,neuron_id\n1,2\n"))).toEqual([[1, 2]]);
    expect(rows(ok("step,addr\n1,2\n", "inputs"))).toEqual([[1, 2]]);
    expect(rows(ok("step,input\n1,2\n", "inputs"))).toEqual([[1, 2]]);
  });

  it("rejects a file whose first line is not the header, naming the line and what is expected", () => {
    const wrongKind = fail("step,address\n1,2\n");
    expect(wrongKind.issues).toHaveLength(1);
    expect(wrongKind.issues[0].line).toBe(1);
    expect(wrongKind.issues[0].message).toContain('"neuron"');
    expect(wrongKind.issues[0].text).toBe("step,address");
    expect(fail("step,neuron\n1,2\n", "inputs").issues[0].message).toContain('"address"');
    expect(fail("0,3\n1,2\n").issues[0].message).toContain("this is data, not a header");
    expect(fail("time,neuron\n1,2\n").issues[0].message).toContain('"step"');
    expect(fail("\n\n# comment\n1,2\n").issues[0]).toMatchObject({ line: 3, text: "# comment" });
  });

  it("rejects malformed rows with their line numbers and never skips one", () => {
    const text = [
      "step,neuron", //  1
      "0,1", //          2
      "x,2", //          3 step is not a number
      "3,-1", //         4 negative neuron
      "4,2.5", //        5 decimal neuron
      "5", //            6 one value
      "6,1,9", //        7 three values
      "", //             8 blank: fine
      "7,70000", //      9 neuron above the limit
      "8,", //           10 empty neuron
      "9,1", //          11 fine
    ].join("\n");
    const result = fail(text);
    expect(result.issues.map((issue) => issue.line)).toEqual([3, 4, 5, 6, 7, 9, 10]);
    const message = (line: number) => result.issues.find((issue) => issue.line === line)!.message;
    expect(message(3)).toContain('step "x" is not a whole number');
    expect(message(4)).toContain('neuron "-1" is not a whole number');
    expect(message(5)).toContain('neuron "2.5"');
    expect(message(6)).toContain("expected 2 comma-separated values like the header, found 1");
    expect(message(7)).toContain("found 3");
    expect(message(9)).toContain(`above the highest index the viewer draws (${MAX_ROWS - 1})`);
    expect(message(10)).toContain('neuron ""');
    expect(result.issues[0].text).toBe("x,2");
    expect(result.more).toBe(false);
  });

  it("numbers lines the same way for CRLF files, blank lines and a byte-order mark", () => {
    const result = fail("﻿step,neuron\r\n\r\n1,0\r\nbad,1\r\n2,1\r\n");
    expect(result.issues.map((issue) => [issue.line, issue.text])).toEqual([[4, "bad,1"]]);
  });

  it("stops listing after MAX_ISSUES problems and says the rest was not checked", () => {
    const text = `step,neuron\n${"oops\n".repeat(MAX_ISSUES + 30)}`;
    const result = fail(text);
    expect(result.issues).toHaveLength(MAX_ISSUES);
    expect(result.issues[MAX_ISSUES - 1].line).toBe(MAX_ISSUES + 1);
    expect(result.more).toBe(true);
    const exact = fail(`step,neuron\n${"oops\n".repeat(MAX_ISSUES)}`);
    expect(exact.issues).toHaveLength(MAX_ISSUES);
    expect(exact.more).toBe(false); // nothing is left unchecked
  });

  it("limits ids and steps to what can be drawn and represented", () => {
    expect(ok(`step,neuron\n0,${MAX_ROWS - 1}\n`).idLimit).toBe(MAX_ROWS);
    expect(fail(`step,neuron\n0,${MAX_ROWS}\n`).issues[0].message).toContain("above the highest index");
    expect(fail("step,neuron\n0,99999999999999999999\n").issues[0].message).toContain("above the highest index");
    expect(ok("step,neuron\n9007199254740991,0\n").lastStep).toBe(9007199254740991);
    expect(fail("step,neuron\n9007199254740993,0\n").issues[0].message).toContain("is too large");
  });

  it("caps the rows it loads, counts the rest, and keeps the first ones", () => {
    const table = ok("step,neuron\n1,0\n2,1\n3,2\n4,3\n5,4\n", "spikes", 3);
    expect(table).toMatchObject({ count: 3, omitted: 2, idLimit: 3, lastStep: 3 });
    expect(rows(table)).toEqual([[1, 0], [2, 1], [3, 2]]);
    expect(ok("step,neuron\n1,0\n", "spikes", 0)).toMatchObject({ count: 0, omitted: 1 });
    // Blank lines after the cap are not rows.
    expect(ok("step,neuron\n1,0\n2,1\n\n\n", "spikes", 1)).toMatchObject({ count: 1, omitted: 1 });
  });

  it("loads at most 2,000,000 rows and counts the rest", () => {
    expect(MAX_EVENTS).toBe(2_000_000);
    const table = ok(`step,neuron\n${"1,0\n".repeat(MAX_EVENTS + 10)}`);
    expect(table.count).toBe(MAX_EVENTS);
    expect(table.omitted).toBe(10);
    expect(table.steps).toHaveLength(MAX_EVENTS);
    expect(tableNotes(table, "spikes.csv")[0]).toContain("only the first 2,000,000 rows were loaded; 10 more rows");
    // A limit above the cap does not raise it.
    expect(ok(`step,neuron\n${"1,0\n".repeat(MAX_EVENTS + 1)}`, "spikes", 5_000_000).count).toBe(MAX_EVENTS);
  }, 30_000);

  it("sorts rows that are not in step order and keeps file order within a step", () => {
    const table = ok("step,neuron\n5,1\n2,0\n5,0\n2,3\n");
    expect(table.reordered).toBe(true);
    expect(rows(table)).toEqual([[2, 0], [2, 3], [5, 1], [5, 0]]);
    expect(table).toMatchObject({ firstStep: 2, lastStep: 5 });
    expect(tableNotes(table, "spikes.csv")[0]).toContain("not in step order");
    expect(tableNotes(ok(SPIKES), "spikes.csv")).toEqual([]);
  });

  it("reads the reference run's files", () => {
    const spikes = ok(fixture("spikes.csv"));
    expect(spikes).toMatchObject({ count: 92, idLimit: 7, firstStep: 16, lastStep: 263, reordered: false }); // neuron 6 fires, neuron 7 never does
    const inputs = ok(fixture("inputs.csv"), "inputs");
    expect(inputs).toMatchObject({ count: 1122, idLimit: 8, firstStep: 4, lastStep: 299, reordered: false });
  });
});

describe("model", () => {
  it("shows a row for a declared neuron that never fires, and groups the events by neuron", () => {
    const model = small();
    expect(model.neurons).toBe(3);
    expect(model.declaredNeurons).toBe(3);
    expect(Array.from(model.byNeuron.offsets)).toEqual([0, 4, 5, 5]);
    expect(Array.from(model.byNeuron.values)).toEqual([2, 5, 9, 10, 3]);
    expect(model.addresses).toBe(2);
    expect(Array.from(model.byAddress!.offsets)).toEqual([0, 1, 3]);
    expect(Array.from(model.byAddress!.values)).toEqual([1, 1, 4]);
    expect(model.warnings).toEqual([]);
  });

  it("takes the window from the run when the bench says how long it was, else from the last event", () => {
    const run = small();
    expect(run).toMatchObject({ windowSteps: 12, windowSource: "run", domain: { start: -0.5, end: 11.5 } });
    const data = buildModel(ok(SPIKES), { inputs: ok(INPUTS, "inputs") });
    // without a declared size the rows are the neurons that fired: the silent neuron 2 has none
    expect(data).toMatchObject({ windowSteps: 11, windowSource: "data", neurons: 2, domain: { start: -0.5, end: 10.5 } });
    const none = buildModel(ok("step,neuron\n"));
    expect(none).toMatchObject({ windowSteps: 0, windowSource: "none", neurons: 0, addresses: 0 });
    expect(none.domain).toEqual({ start: -0.5, end: 0.5 });
    // Inputs after the last spike still belong to the run.
    expect(buildModel(ok(SPIKES), { inputs: ok("step,address\n40,0\n", "inputs") }).windowSteps).toBe(41);
  });

  it("warns, instead of hiding it, when the data disagrees with what was declared", () => {
    const tooFew = buildModel(ok(SPIKES), { neurons: 1 });
    expect(tooFew.neurons).toBe(2);
    expect(tooFew.warnings[0]).toContain("neuron 1 but the network was declared with 1 neuron: 2 rows are shown");
    expect(buildModel(ok("step,neuron\n1,5\n"), { neurons: 4 }).warnings[0]).toContain("declared with 4 neurons: 6 rows are shown");
    const tooShort = buildModel(ok(SPIKES), { steps: 8 });
    expect(tooShort.windowSteps).toBe(11);
    expect(tooShort.warnings[0]).toContain("beyond the declared run length of 8 steps");
    const inputs = buildModel(ok(SPIKES), { inputs: ok(INPUTS, "inputs"), addresses: 1 });
    expect(inputs.addresses).toBe(2);
    expect(inputs.warnings[0]).toContain("address 1 but only 1 input was declared: 2 rows are shown");
    expect(buildModel(ok(SPIKES), { inputs: ok("step,address\n1,7\n", "inputs"), addresses: 4 }).warnings[0]).toContain("but only 4 inputs were declared: 8 rows");
    // nothing declared, nothing to disagree with
    expect(buildModel(ok(SPIKES), { inputs: ok(INPUTS, "inputs") }).warnings).toEqual([]);
  });

  it("ignores declared sizes that are not positive whole numbers and clamps absurd ones", () => {
    for (const bad of [0, -3, Number.NaN, Number.POSITIVE_INFINITY]) {
      const model = buildModel(ok(SPIKES), { neurons: bad, steps: bad });
      expect(model).toMatchObject({ neurons: 2, declaredNeurons: null, windowSource: "data" });
    }
    expect(buildModel(ok("step,neuron\n"), { neurons: 10 ** 9 }).neurons).toBe(MAX_ROWS);
    expect(buildModel(ok("step,neuron\n"), { neurons: 4.9 }).neurons).toBe(4);
  });

  it("has no input band without an input file", () => {
    const model = buildModel(ok(SPIKES));
    expect(model.inputs).toBeNull();
    expect(model.byAddress).toBeNull();
    expect(model.addresses).toBe(0);
  });
});

describe("statistics", () => {
  it("counts, rates and inter-spike intervals match a hand calculation", () => {
    const stats = computeStats(small());
    expect(stats).toMatchObject({ total: 5, neurons: 3, active: 2, silent: 1, windowSteps: 12, windowSource: "run", firstStep: 2, lastStep: 10, duplicates: 0 });
    expect(stats.meanRate).toBeCloseTo(5 / (3 * 12), 12);
    const [n0, n1, n2] = stats.perNeuron;
    expect(n0).toMatchObject({ neuron: 0, count: 4, first: 2, last: 10 });
    expect(n0.rate).toBeCloseTo(4 / 12, 12);
    expect(n0.isi).toEqual({ count: 3, min: 1, mean: 8 / 3, max: 4 }); // gaps 3, 4, 1
    expect(n1).toMatchObject({ count: 1, first: 3, last: 3, isi: null });
    expect(n1.rate).toBeCloseTo(1 / 12, 12);
    expect(n2).toEqual({ neuron: 2, count: 0, rate: 0, first: null, last: null, isi: null });
    expect(stats.busiest).toEqual({ neuron: 0, count: 4 });
    expect(stats.peak).toEqual({ step: 2, count: 1 });
    expect(stats.inputs).toEqual({ events: 3, addresses: 2, firstStep: 1, lastStep: 4 });
  });

  it("rates use the window the model has: the data's, when the run length is not given", () => {
    const stats = computeStats(buildModel(ok(SPIKES), { neurons: 3 }));
    expect(stats.windowSteps).toBe(11);
    expect(stats.windowSource).toBe("data");
    expect(stats.perNeuron[0].rate).toBeCloseTo(4 / 11, 12);
    expect(stats.inputs).toBeNull();
  });

  it("reports the busiest step and repeated rows", () => {
    const stats = computeStats(buildModel(ok("step,neuron\n1,0\n1,0\n4,0\n4,1\n4,2\n")));
    expect(stats.peak).toEqual({ step: 4, count: 3 });
    expect(stats.duplicates).toBe(1); // neuron 0 listed twice at step 1
    expect(stats.perNeuron[0].isi).toEqual({ count: 2, min: 0, mean: 1.5, max: 3 });
  });

  it("describes an empty file instead of inventing anything", () => {
    const empty = computeStats(buildModel(ok("step,neuron\n"), { neurons: 4 }));
    expect(empty).toMatchObject({ total: 0, neurons: 4, active: 0, silent: 4, meanRate: 0, busiest: null, peak: null, firstStep: null });
    expect(empty.perNeuron).toHaveLength(4);
    expect(describeStats(empty)).toBe("No spikes were recorded in this file.");
    const none = computeStats(buildModel(ok("")));
    expect(none).toMatchObject({ total: 0, neurons: 0, windowSteps: 0, meanRate: 0 });
  });

  it("matches the reference simulation of the run's files, number for number", () => {
    const spikes = ok(fixture("spikes.csv"));
    const inputs = ok(fixture("inputs.csv"), "inputs");
    const model = buildModel(spikes, { neurons: 8, addresses: 8, steps: 300, inputs });
    const stats = computeStats(model);
    expect(stats).toMatchObject({ total: 92, neurons: 8, active: 7, silent: 1, windowSteps: 300, firstStep: 16, lastStep: 263 });
    expect(stats.peak!.count).toBe(2);
    expect(stats.busiest).toEqual({ neuron: 5, count: 22 });
    const expected: [number, number | null, number | null, [number, number, number, number] | null][] = [
      // count, first, last, [isi count, min, mean, max]
      [13, 17, 162, [12, 5, 145 / 12, 52]],
      [10, 16, 70, [9, 4, 6, 9]],
      [5, 116, 160, [4, 8, 11, 15]],
      [13, 27, 168, [12, 5, 141 / 12, 42]],
      [19, 112, 261, [18, 4, 149 / 18, 43]],
      [22, 112, 262, [21, 4, 150 / 21, 40]],
      [10, 206, 263, [9, 4, 57 / 9, 8]],
      [0, null, null, null],
    ];
    expected.forEach(([count, first, last, isi], neuron) => {
      const row = stats.perNeuron[neuron];
      expect([row.count, row.first, row.last]).toEqual([count, first, last]);
      expect(row.rate).toBeCloseTo(count / 300, 12);
      if (isi) {
        expect([row.isi!.count, row.isi!.min, row.isi!.max]).toEqual([isi[0], isi[1], isi[3]]);
        expect(row.isi!.mean).toBeCloseTo(isi[2], 9);
      } else expect(row.isi).toBeNull();
    });
    const perAddress = Array.from({ length: 8 }, (_, a) => model.byAddress!.offsets[a + 1] - model.byAddress!.offsets[a]);
    expect(perAddress).toEqual([130, 137, 120, 119, 116, 249, 142, 109]);
    const text = describeStats(stats);
    expect(text).toContain("92 spikes from 7 of 8 neurons, from step 16 to step 263.");
    expect(text).toContain("Mean rate 0.0383 spikes per neuron per step over 300 steps (the run length given by the bench).");
    expect(text).toContain("Busiest neuron: 5 with 22 spikes.");
    expect(text).toContain("1 silent neuron.");
    expect(text).toContain("1,122 input events on 8 addresses.");
  });

  it("says where the window came from when the run length is not known", () => {
    const text = describeStats(computeStats(buildModel(ok(SPIKES))));
    expect(text).toContain("over 11 steps (from step 0 to the last event; the run may have been longer)");
    expect(describeStats(computeStats(buildModel(ok("step,neuron\n3,0\n"))))).toContain("1 spike from 1 of 1 neuron,");
  });
});

describe("number formatting", () => {
  it("groups thousands and rounds rates to three significant digits", () => {
    expect(formatCount(1234567)).toBe("1,234,567");
    expect(formatCount(0)).toBe("0");
    expect(formatRate(0)).toBe("0");
    expect(formatRate(0.0425)).toBe("0.0425");
    expect(formatRate(1 / 3)).toBe("0.333");
    expect(formatRate(12.3456)).toBe("12.3");
    expect(formatSteps(8 / 3)).toBe("2.67");
    expect(formatSteps(1234)).toBe("1,234");
  });
});

describe("search helpers", () => {
  it("finds the first value at or above, and above, a target", () => {
    const values = [1, 3, 3, 3, 7, 9];
    expect([0, 1, 2, 3, 4, 7, 9, 10].map((target) => lowerBound(values, target))).toEqual([0, 0, 1, 1, 4, 4, 5, 6]);
    expect([0, 1, 2, 3, 4, 7, 9, 10].map((target) => upperBound(values, target))).toEqual([0, 1, 1, 4, 4, 5, 6, 6]);
    expect(lowerBound(values, 3, 2, 4)).toBe(2);
    expect(upperBound(values, 3, 0, 2)).toBe(2);
    expect(lowerBound([], 5)).toBe(0);
  });
});

describe("view transform", () => {
  const range: StepRange = { start: -0.5, end: 299.5 };
  const limits = limitsFor({ domain: range });

  it("maps steps to pixels and back, and the ends of the range to the ends of the plot", () => {
    expect(stepToX(range, 50, 800, range.start)).toBe(50);
    expect(stepToX(range, 50, 800, range.end)).toBe(850);
    expect(stepToX(range, 50, 800, 149.5)).toBeCloseTo(450, 9);
    for (const step of [0, 1, 17.25, 150, 299, 1e6]) expect(xToStep(range, 50, 800, stepToX(range, 50, 800, step))).toBeCloseTo(step, 6);
    for (const x of [50, 51.5, 400, 849.9, -20]) expect(stepToX(range, 50, 800, xToStep(range, 50, 800, x))).toBeCloseTo(x, 9);
    const zoomed: StepRange = { start: 100, end: 110 };
    expect(stepToX(zoomed, 50, 800, 105)).toBeCloseTo(450, 9);
  });

  it("has the whole run as its limits, and never asks for fewer steps than there are", () => {
    expect(limits).toEqual({ start: -0.5, end: 299.5, minSpan: MIN_SPAN });
    expect(fitRange(limits)).toEqual(range);
    expect(limitsFor({ domain: { start: -0.5, end: 2.5 } }).minSpan).toBe(3);
  });

  it("zooms about an anchor step that stays under the pointer", () => {
    for (const [anchor, factor] of [[150, 2], [110, 3], [190, 1.5], [150, 0.7]] as const) {
      const start: StepRange = { start: 100, end: 200 };
      const next = zoomRange(start, anchor, factor, limits);
      expect(next.end - next.start).toBeCloseTo(100 / factor, 9);
      expect(stepToX(next, 50, 800, anchor)).toBeCloseTo(stepToX(start, 50, 800, anchor), 6);
    }
  });

  it("stops zooming in at the minimum span and out at the whole run", () => {
    let view = fitRange(limits);
    for (let i = 0; i < 40; i++) view = zoomRange(view, 150, KEY_ZOOM, limits);
    expect(view.end - view.start).toBeCloseTo(MIN_SPAN, 9);
    for (let i = 0; i < 40; i++) view = zoomRange(view, 150, 1 / KEY_ZOOM, limits);
    expect(view).toEqual(range); // exactly the whole run again
    expect(zoomRange(view, 150, 1 / KEY_ZOOM, limits)).toBe(view); // nothing to do: the same object
    expect(zoomRange(view, 150, 0, limits)).toBe(view);
    expect(zoomRange(view, 150, Number.NaN, limits)).toBe(view);
  });

  it("keeps the view inside the run when zooming near an edge", () => {
    const next = zoomRange({ start: -0.5, end: 99.5 }, -0.5, 0.5, limits);
    expect(next.start).toBeGreaterThanOrEqual(-0.5);
    expect(next.end - next.start).toBeCloseTo(200, 9);
    const right = zoomRange({ start: 199.5, end: 299.5 }, 299.5, 0.5, limits);
    expect(right.end).toBeLessThanOrEqual(299.5);
    expect(right.end - right.start).toBeCloseTo(200, 9);
  });

  it("pans by steps and by dragged pixels without changing the span or leaving the run", () => {
    const view: StepRange = { start: 100, end: 150 };
    expect(panRange(view, 10, limits)).toEqual({ start: 110, end: 160 });
    expect(panRange(view, -1000, limits)).toEqual({ start: -0.5, end: 49.5 });
    expect(panRange(view, 1000, limits)).toEqual({ start: 249.5, end: 299.5 });
    expect(panRange(view, 0, limits)).toBe(view);
    expect(panRange(view, Number.NaN, limits)).toBe(view);
    // 800 px show 50 steps: 16 px is one step, and dragging the content right shows earlier steps.
    expect(panPixels(view, 160, 800, limits)).toEqual({ start: 90, end: 140 });
    expect(panPixels(view, -160, 800, limits)).toEqual({ start: 110, end: 160 });
    expect(panPixels(view, 10, 0, limits)).toBe(view);
  });

  it("turns a range as wide as the run, or a broken one, into the whole run", () => {
    expect(clampRange({ start: -50, end: 400 }, limits)).toEqual(range);
    expect(clampRange({ start: 5, end: 5 }, limits)).toEqual(range);
    expect(clampRange({ start: 290, end: 310 }, limits)).toEqual({ start: 279.5, end: 299.5 });
  });

  it("maps the viewer's keys and leaves the rest alone", () => {
    expect(keyAction("+")).toEqual({ kind: "zoom", factor: KEY_ZOOM });
    expect(keyAction("=")).toEqual({ kind: "zoom", factor: KEY_ZOOM });
    expect(keyAction("-")).toEqual({ kind: "zoom", factor: 1 / KEY_ZOOM });
    expect(keyAction("_")).toEqual({ kind: "zoom", factor: 1 / KEY_ZOOM });
    expect(keyAction("ArrowLeft")).toEqual({ kind: "pan", fraction: -KEY_PAN });
    expect(keyAction("ArrowRight")).toEqual({ kind: "pan", fraction: KEY_PAN });
    expect(keyAction("0")).toEqual({ kind: "fit" });
    expect(keyAction("Home")).toEqual({ kind: "fit" });
    for (const key of ["a", "Enter", "ArrowUp", "ArrowDown", " ", "Tab"]) expect(keyAction(key)).toBeNull();
  });

  it("picks round gridline spacings, about 90 pixels apart, at whole steps", () => {
    expect([0, 1, 1.2, 2, 2.1, 5, 5.1, 11, 99, 100, 101, 1234].map(niceStep)).toEqual([1, 1, 2, 2, 5, 5, 10, 20, 100, 100, 200, 2000]);
    expect(axisTicks(range, 800)).toEqual([0, 50, 100, 150, 200, 250]);
    expect(axisTicks({ start: 12.3, end: 18.9 }, 600)).toEqual([13, 14, 15, 16, 17, 18]);
    expect(axisTicks({ start: -0.5, end: 0.5 }, 600)).toEqual([0]);
    expect(axisTicks({ start: 3, end: 3 }, 600)).toEqual([]);
    expect(axisTicks(range, 0)).toEqual([]);
    for (const tick of axisTicks({ start: -0.5, end: 5e6 }, 700)) expect(Number.isInteger(tick)).toBe(true);
  });
});

// A small deterministic generator for the binning checks.
function lcg(seed: number) {
  let state = seed >>> 0;
  return (below: number) => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor((state / 2 ** 32) * below); };
}

describe("binning", () => {
  const random = lcg(7);
  const events = Array.from({ length: 5000 }, () => [random(1000), random(40)] as const);
  const text = `step,neuron\n${events.map(([step, neuron]) => `${step},${neuron}`).join("\n")}\n`;
  const model = buildModel(ok(text), { neurons: 40, steps: 1000 });
  const table = model.spikes;
  const sum = (values: ArrayLike<number>) => Array.from(values).reduce((a, b) => a + b, 0);
  const inBins = (spec: { binSteps: number; first: number; count: number }) =>
    events.filter(([step]) => step >= spec.first * spec.binSteps && step < (spec.first + spec.count) * spec.binSteps);

  it("chooses bins of a round number of steps that cover the range", () => {
    expect(binSpecFor({ start: -0.5, end: 299.5 }, 300)).toEqual({ binSteps: 1, first: 0, count: 300 });
    expect(binSpecFor({ start: -0.5, end: 299.5 }, 100)).toEqual({ binSteps: 5, first: 0, count: 60 });
    expect(binSpecFor({ start: 12.3, end: 40.7 }, 10)).toEqual({ binSteps: 5, first: 2, count: 7 });
    for (const [start, end, maxBins] of [[-0.5, 999.5, 195], [250.2, 777.7, 50], [0.5, 3.5, 400]]) {
      const spec = binSpecFor({ start, end }, maxBins);
      expect(spec.count).toBeLessThanOrEqual(maxBins + 2);
      expect(spec.first * spec.binSteps).toBeLessThanOrEqual(Math.ceil(start));
      expect((spec.first + spec.count) * spec.binSteps).toBeGreaterThanOrEqual(Math.floor(end));
    }
  });

  it("counts every event exactly once: the cells, the bins and the total agree", () => {
    for (const [start, end, maxBins] of [[-0.5, 999.5, 195], [-0.5, 999.5, 1000], [250.2, 777.7, 50], [-0.5, 999.5, 7]]) {
      const spec = binSpecFor({ start, end }, maxBins);
      const grid = binEvents(table, model.neurons, spec);
      const expected = inBins(spec);
      expect(grid.total).toBe(expected.length);
      expect(sum(grid.counts)).toBe(expected.length);
      expect(sum(grid.perBin)).toBe(expected.length);
      // per neuron, per bin
      const brute = new Map<string, number>();
      for (const [step, neuron] of expected) {
        const key = `${neuron}:${Math.floor(step / spec.binSteps) - spec.first}`;
        brute.set(key, (brute.get(key) ?? 0) + 1);
      }
      for (let row = 0; row < grid.rows; row++) {
        for (let bin = 0; bin < spec.count; bin++) expect(grid.counts[row * spec.count + bin]).toBe(brute.get(`${row}:${bin}`) ?? 0);
      }
      expect(grid.max).toBe(Math.max(...Array.from(grid.counts)));
    }
  });

  it("covers the whole run when the bins do, and not an event more", () => {
    const whole = binEvents(table, model.neurons, binSpecFor(model.domain, 100));
    expect(whole.total).toBe(5000);
    expect(sum(whole.counts)).toBe(5000);
    const half = binEvents(table, model.neurons, { binSteps: 10, first: 0, count: 50 }); // steps 0..499
    expect(half.total).toBe(events.filter(([step]) => step < 500).length);
    const nothing = binEvents(table, model.neurons, { binSteps: 10, first: 200, count: 5 }); // steps 2000.. : past the run
    expect(nothing).toMatchObject({ total: 0, max: 0 });
  });

  it("groups neighbouring neurons into fewer rows without losing an event", () => {
    const spec = binSpecFor(model.domain, 120);
    const grid = binEvents(table, model.neurons, spec, 7);
    expect(grid.rows).toBe(7);
    expect(sum(grid.counts)).toBe(5000);
    const brute = new Array<number>(7).fill(0);
    for (const [, neuron] of events) brute[Math.floor(neuron * 7 / 40)]++;
    for (let row = 0; row < 7; row++) {
      let rowTotal = 0;
      for (let bin = 0; bin < spec.count; bin++) rowTotal += grid.counts[row * spec.count + bin];
      expect(rowTotal).toBe(brute[row]);
    }
    expect(binEvents(table, model.neurons, spec, 1000).rows).toBe(40); // never more rows than neurons
    expect(binEvents(table, model.neurons, spec, 0).rows).toBe(1);
  });

  it("anchors bins at step 0, so panning does not move events between bins", () => {
    const a = binSpecFor({ start: 100.2, end: 400.2 }, 60);
    const b = binSpecFor({ start: 137.9, end: 437.9 }, 60);
    expect(a.binSteps).toBe(b.binSteps);
    const gridA = binEvents(table, model.neurons, a, 1);
    const gridB = binEvents(table, model.neurons, b, 1);
    for (let k = Math.max(a.first, b.first); k < Math.min(a.first + a.count, b.first + b.count); k++) {
      expect(gridA.perBin[k - a.first]).toBe(gridB.perBin[k - b.first]);
    }
  });

  it("bins the reference run: all 92 spikes in the whole-run bins, and the 37 in steps 100 to 169", () => {
    const run = buildModel(ok(fixture("spikes.csv")), { neurons: 8, steps: 300 });
    const all = binEvents(run.spikes, 8, binSpecFor(run.domain, Math.floor(586 / CELL_PX)));
    expect(all.total).toBe(92);
    expect(sum(all.perBin)).toBe(92);
    const window = binEvents(run.spikes, 8, { binSteps: 10, first: 10, count: 7 }); // steps 100..169
    expect(window.total).toBe(37);
    const perNeuron = Array.from({ length: 8 }, (_, row) => { let n = 0; for (let bin = 0; bin < 7; bin++) n += window.counts[row * 7 + bin]; return n; });
    expect(perNeuron).toEqual([2, 0, 5, 9, 12, 9, 0, 0]);
  });
});

describe("layout", () => {
  it("stacks the input band, the spike band, the rate sparkline and the axis, top to bottom", () => {
    const layout = layoutOf(small(), 640, 400);
    expect(layout).toMatchObject({ width: 640, height: 400, left: 40, right: 626, plotWidth: 586 });
    expect(layout.inputs).toEqual({ top: 24, rows: 2, rowHeight: 30, height: 60 });
    expect(layout.spikes).toEqual({ top: 112, rows: 3, rowHeight: 30, height: 90 });
    expect(layout.rate).toEqual({ top: 230, rows: 1, rowHeight: 34, height: 34 });
    expect(layout.axisTop).toBe(268);
    expect(layout.bottom).toBeLessThan(400);
  });

  it("omits the input band without an input file and the sparkline on a short canvas", () => {
    const layout = layoutOf({ neurons: 8, addresses: 0, inputs: null }, 640, 150);
    expect(layout.inputs).toBeNull();
    expect(layout.rate).toBeNull();
    expect(layout.spikes.rows).toBe(8);
    expect(layout.spikes.top).toBeGreaterThan(0);
  });

  it("shrinks the rows of a tall network to fit and caps them for a small one", () => {
    const tall = layoutOf({ neurons: 400, addresses: 0, inputs: null }, 800, 500);
    expect(tall.spikes.rowHeight).toBeLessThan(1);
    expect(tall.axisTop).toBeLessThanOrEqual(500);
    const small2 = layoutOf({ neurons: 2, addresses: 0, inputs: null }, 800, 800);
    expect(small2.spikes.rowHeight).toBe(30);
    const widest = layoutOf({ neurons: 5000, addresses: 0, inputs: null }, 800, 500);
    expect(widest.left).toBeGreaterThan(tall.left); // more digits, a wider label gutter
  });

  it("survives a canvas of no size and a network with no rows", () => {
    for (const [w, h] of [[0, 0], [1, 1], [10, 10]]) {
      const layout = layoutOf({ neurons: 0, addresses: 0, inputs: null }, w, h);
      expect(layout.spikes.rows).toBe(1);
      expect(layout.plotWidth).toBeGreaterThan(0);
      for (const value of [layout.left, layout.right, layout.spikes.top, layout.spikes.rowHeight, layout.axisTop, layout.bottom]) expect(Number.isFinite(value)).toBe(true);
    }
  });

  it("finds the row under a pixel", () => {
    const layout = layoutOf(small(), 640, 400);
    expect(rowAt(layout.spikes, 112)).toBe(0);
    expect(rowAt(layout.spikes, 141.9)).toBe(0);
    expect(rowAt(layout.spikes, 142)).toBe(1);
    expect(rowAt(layout.spikes, 201.9)).toBe(2);
    expect(rowAt(layout.spikes, 202)).toBeNull();
    expect(rowAt(layout.spikes, 111)).toBeNull();
    expect(rowAt(layout.inputs, 60)).toBe(1);
    expect(rowAt(null, 60)).toBeNull();
  });
});

// --- drawing against a recording fake context ---------------------------------------------------

const P: RasterPalette = {
  background: "bg", stripe: "stripe", grid: "grid", ink: "ink", muted: "muted", spike: "spike", input: "input",
  rate: "rate", hit: "hit", select: "select",
};
interface Call { fn: string; args: unknown[]; fill: unknown; stroke: unknown; alpha: number; align: string; width: number }
function recorder() {
  const calls: Call[] = [];
  const state = { fillStyle: "?", strokeStyle: "?", globalAlpha: 1, lineWidth: 1, font: "", textAlign: "start", textBaseline: "alphabetic" };
  const record = (fn: string) => (...args: unknown[]) => { calls.push({ fn, args, fill: state.fillStyle, stroke: state.strokeStyle, alpha: state.globalAlpha, align: state.textAlign, width: state.lineWidth }); };
  const ctx = Object.assign(state, {
    save: record("save"), restore: record("restore"), clearRect: record("clearRect"), fillRect: record("fillRect"),
    strokeRect: record("strokeRect"), beginPath: record("beginPath"), moveTo: record("moveTo"), lineTo: record("lineTo"),
    closePath: record("closePath"), fill: record("fill"), stroke: record("stroke"), setLineDash: record("setLineDash"),
    fillText: record("fillText"),
  });
  /** Calls of one method, optionally only those made while `fill` was the fill colour. */
  const named = (fn: string, fill?: string) => calls.filter((call) => call.fn === fn && (fill === undefined || call.fill === fill));
  /** Calls of one method made while `stroke` was the stroke colour. */
  const stroked = (fn: string, stroke: string) => calls.filter((call) => call.fn === fn && call.stroke === stroke);
  const texts = () => named("fillText").map((call) => String(call.args[0]));
  return { ctx: ctx as unknown as RasterContext, calls, named, stroked, texts };
}
const whole = (model: ReturnType<typeof small>): StepRange => ({ ...model.domain });
const options = (over: Partial<DrawOptions> = {}): DrawOptions => ({ width: 640, height: 400, palette: P, ...over });

describe("drawRaster", () => {
  it("draws one tick per spike and per input event, in the right place, in the palette's colours", () => {
    const model = small();
    const { ctx, named } = recorder();
    const summary = drawRaster(ctx, model, whole(model), options());
    expect(summary).toMatchObject({ spikesInView: 5, inputsInView: 3, spikeMode: "ticks", inputMode: "ticks", ticksDrawn: 5, inputTicksDrawn: 3, cellsDrawn: 0, spikeCellSteps: 1 });
    const spikes = named("fillRect", "spike");
    const inputs = named("fillRect", "input");
    expect(spikes).toHaveLength(5);
    expect(inputs).toHaveLength(3);
    const { layout } = summary;
    const range = whole(model);
    // step 2 of neuron 0: 3 px wide, 20 px tall, centred on its row
    const [x, y, w, h] = spikes[0].args as number[];
    expect(w).toBe(3);
    expect(h).toBe(20);
    expect(x + w / 2).toBeCloseTo(stepToX(range, layout.left, layout.plotWidth, 2), 9);
    expect(y + h / 2).toBeCloseTo(layout.spikes.top + 15, 9);
    // the second spike (step 3, neuron 1) is one row lower
    expect((spikes[1].args as number[])[1] + 10).toBeCloseTo(layout.spikes.top + 45, 9);
    // the first input event (step 1, address 0) sits in the input band
    const first = inputs[0].args as number[];
    expect(first[0] + first[2] / 2).toBeCloseTo(stepToX(range, layout.left, layout.plotWidth, 1), 9);
    expect(first[1] + first[3] / 2).toBeCloseTo(layout.inputs!.top + 15, 9);
  });

  it("draws only the events inside the visible steps", () => {
    const model = small();
    const { ctx, named } = recorder();
    const summary = drawRaster(ctx, model, { start: 4.5, end: 10.5 }, options());
    expect(summary).toMatchObject({ spikesInView: 3, inputsInView: 0, ticksDrawn: 3, inputTicksDrawn: 0 });
    expect(named("fillRect", "spike")).toHaveLength(3); // steps 5, 9, 10
    expect(named("fillRect", "input")).toHaveLength(0);
  });

  it("shades every second row, labels the rows and the steps, and names each band", () => {
    const model = small();
    const { ctx, named, texts } = recorder();
    const summary = drawRaster(ctx, model, whole(model), options());
    const stripes = named("fillRect", "stripe");
    expect(stripes.map((call) => call.args)).toEqual([
      [40, 24 + 30, 586, 30], // the input band's odd row
      [40, 112 + 30, 586, 30], // the spike band's odd row
    ]);
    const labels = texts();
    expect(labels).toEqual(expect.arrayContaining(["Input events (address)", "Spikes (neuron)", "Spikes per step, all neurons", "simulation step", "most in one bin: 1"]));
    expect(labels.filter((text) => text === "0")).toHaveLength(2 + 1); // row 0 of each band, and the step 0 label
    expect(labels).toEqual(expect.arrayContaining(["1", "2"]));
    // the gridline labels are the axis ticks, whole steps
    const ticks = axisTicks(whole(model), summary.layout.plotWidth);
    expect(ticks).toEqual([0, 2, 4, 6, 8, 10]);
    const axisLabels = named("fillText").filter((call) => call.args[2] === summary.layout.axisTop + 7).map((call) => call.args[0]);
    expect(axisLabels).toEqual(["0", "2", "4", "6", "8", "10"]);
    // row labels are right-aligned against the plot
    const rowLabel = named("fillText").find((call) => call.args[0] === "2" && call.args[1] === 32)!;
    expect(rowLabel.align).toBe("right");
  });

  it("draws the firing-rate sparkline as one bar per busy bin, behind a translucent fill", () => {
    const model = small();
    const { ctx, named, stroked } = recorder();
    drawRaster(ctx, model, whole(model), options());
    const bars = named("fillRect", "rate");
    expect(bars).toHaveLength(5); // steps 2, 3, 5, 9, 10
    expect(new Set(bars.map((call) => call.alpha))).toEqual(new Set([0.35]));
    for (const bar of bars) expect((bar.args as number[])[3]).toBeCloseTo(32, 9); // every bin holds one spike: the full height
    expect(stroked("stroke", "rate")).toHaveLength(1); // the outline over the bars
    expect(stroked("stroke", "rate")[0].alpha).toBe(1);
  });

  it("scales the sparkline to its busiest bin", () => {
    const model = buildModel(ok("step,neuron\n1,0\n1,1\n1,2\n2,0\n"), { steps: 4 });
    const { ctx, named } = recorder();
    const summary = drawRaster(ctx, model, whole(model), options());
    const bars = named("fillRect", "rate").map((call) => call.args as number[]);
    expect(bars).toHaveLength(2);
    expect(Math.max(...bars.map((bar) => bar[3]))).toBeCloseTo(32, 9); // 3 spikes: full height
    expect(Math.min(...bars.map((bar) => bar[3]))).toBeCloseTo(32 / 3, 9); // 1 spike: a third
    expect(summary.spikesInView).toBe(4);
    expect(named("fillText").map((call) => call.args[0])).toContain("most in one bin: 3");
  });

  it("switches a band to shaded cells counting events per cell when it holds more than the tick budget", () => {
    const text = `step,neuron\n${[...Array.from({ length: 8 }, (_, i) => `${100 + i},0`), "100,1", "500,1", "999,2"].join("\n")}\n`;
    const model = buildModel(ok(text), { neurons: 3, steps: 1000 });
    const range = whole(model);
    const { ctx, named } = recorder();
    const summary = drawRaster(ctx, model, range, options({ tickBudget: 5 }));
    expect(summary.spikesInView).toBe(11);
    expect(summary.spikeMode).toBe("density");
    // 586 px / 3 = 195 bins at most: 1000 steps / 195 = 5.1 steps per bin, rounded up to 10
    expect(summary.spikeCellSteps).toBe(10);
    expect(summary).toMatchObject({ ticksDrawn: 0, cellsDrawn: 4 }); // (0, steps 100-109), (1, 100-109), (1, 500-509), (2, 990-999)
    const cells = named("fillRect", "spike");
    expect(cells).toHaveLength(4);
    // opacity is proportional to the count: the fullest cell (8 spikes) is opaque, the three cells holding 1 spike are
    // at the faintest level (1 of 8 rounds up to the first of six steps), equal to each other
    const alphas = cells.map((call) => call.alpha);
    expect(alphas).toEqual([0.25, 0.25, 0.25, 1]);
    // every cell is as wide as ten steps (less the gap) and as tall as its row
    const layout = summary.layout;
    const width = (cell: Call) => (cell.args as number[])[2];
    expect(width(cells[0])).toBeCloseTo(10 * layout.plotWidth / (range.end - range.start) - 1, 6);
    expect((cells[0].args as number[])[3]).toBeCloseTo(layout.spikes.rowHeight - 1, 6);
    expect((cells.at(-1)!.args as number[])[1]).toBeCloseTo(layout.spikes.top, 6); // the opaque cell is in neuron 0's row
    expect(named("fillText").every((call) => call.alpha === 1)).toBe(true); // the translucent fills did not leak into the labels
  });

  it("forces ticks or shaded cells on request, and the default budget is generous", () => {
    expect(TICK_BUDGET).toBe(40_000);
    const model = small();
    const forced = recorder();
    expect(drawRaster(forced.ctx, model, whole(model), options({ mode: "density" }))).toMatchObject({ spikeMode: "density", inputMode: "density", ticksDrawn: 0, inputTicksDrawn: 0, cellsDrawn: 5, inputCellsDrawn: 3 });
    const ticks = recorder();
    expect(drawRaster(ticks.ctx, model, whole(model), options({ mode: "ticks", tickBudget: 1 }))).toMatchObject({ spikeMode: "ticks", ticksDrawn: 5 });
    const edge = recorder();
    expect(drawRaster(edge.ctx, model, whole(model), options({ tickBudget: 5 }))).toMatchObject({ spikeMode: "ticks" }); // at the budget: still ticks
    const over = recorder();
    expect(drawRaster(over.ctx, model, whole(model), options({ tickBudget: 4 }))).toMatchObject({ spikeMode: "density" });
  });

  it("decides the mode per band", () => {
    const model = small();
    const { ctx } = recorder();
    // 5 spikes and 3 inputs: a budget of 4 shades the spikes and keeps the inputs as ticks
    expect(drawRaster(ctx, model, whole(model), options({ tickBudget: 4 }))).toMatchObject({ spikeMode: "density", inputMode: "ticks", inputTicksDrawn: 3 });
  });

  it("highlights the selected neuron's row and the event under the pointer", () => {
    const model = small();
    const range = whole(model);
    const layout = layoutOf(model, 640, 400);
    const hit = hitTest(model, range, layout, stepToX(range, layout.left, layout.plotWidth, 5), layout.spikes.top + 15)!;
    expect(hit).toMatchObject({ kind: "spike", id: 0, step: 5 });
    const { ctx, named, stroked } = recorder();
    drawRaster(ctx, model, range, options({ neuron: 1, hit }));
    expect(named("fillRect", "select").map((call) => call.args)).toEqual([[40, 142, 586, 30]]);
    expect(stroked("stroke", "ink")).toHaveLength(1); // the selected row's two border lines are one path
    expect(stroked("stroke", "hit")).toHaveLength(1); // the dashed guide through the ringed step
    expect(stroked("strokeRect", "hit")).toHaveLength(1);
    const ring = stroked("strokeRect", "hit");
    const [x, y, w, h] = ring[0].args as number[];
    expect(x + w / 2).toBeCloseTo(hit.x, 9);
    expect(y + h / 2).toBeCloseTo(hit.y, 9);
    expect(named("setLineDash").some((call) => JSON.stringify(call.args[0]) === "[3,3]")).toBe(true);
    // the selected neuron's label is in the ink colour, the others muted
    const labelOf = (text: string, y: number) => named("fillText").find((call) => call.args[0] === text && call.args[2] === y)!;
    expect(labelOf("1", 142 + 15).fill).toBe("ink");
    expect(labelOf("0", 112 + 15).fill).toBe("muted");
    // without them neither is drawn
    const plain = recorder();
    drawRaster(plain.ctx, model, range, options());
    expect(plain.named("fillRect", "select")).toHaveLength(0);
    expect(plain.named("strokeRect")).toHaveLength(0);
  });

  it("does not ring an event that is scrolled out of view", () => {
    const model = small();
    const range = whole(model);
    const layout = layoutOf(model, 640, 400);
    const hit = hitTest(model, range, layout, stepToX(range, layout.left, layout.plotWidth, 2), layout.spikes.top + 15)!;
    const { ctx, named } = recorder();
    drawRaster(ctx, model, { start: 6.5, end: 11.5 }, options({ hit }));
    expect(named("strokeRect")).toHaveLength(0);
  });

  it("draws an empty file as an empty plot: rows and axis, no ticks, no bars", () => {
    const model = buildModel(ok("step,neuron\n"), { neurons: 4, steps: 50 });
    const { ctx, calls, named } = recorder();
    const summary = drawRaster(ctx, model, whole(model), options());
    expect(summary).toMatchObject({ spikesInView: 0, ticksDrawn: 0, cellsDrawn: 0 });
    expect(named("fillRect", "spike")).toHaveLength(0);
    expect(named("fillRect", "rate")).toHaveLength(0);
    expect(named("fillText").map((call) => call.args[0])).toEqual(expect.arrayContaining(["0", "3", "simulation step", "most in one bin: 0"]));
    for (const call of calls) for (const arg of call.args) if (typeof arg === "number") expect(Number.isFinite(arg)).toBe(true);
  });

  it("draws a model with no rows at all, and a range that is empty or upside down, without throwing", () => {
    const none = buildModel(ok(""));
    for (const range of [{ start: -0.5, end: 0.5 }, { start: 5, end: 5 }, { start: 9, end: 3 }, { start: Number.NaN, end: 1 }]) {
      const { ctx, calls } = recorder();
      expect(() => drawRaster(ctx, none, range, options())).not.toThrow();
      expect(calls.filter((call) => call.fn === "save")).toHaveLength(1);
      expect(calls.filter((call) => call.fn === "restore")).toHaveLength(1);
    }
    const tiny = recorder();
    expect(() => drawRaster(tiny.ctx, small(), whole(small()), options({ width: 0, height: 0 }))).not.toThrow();
  });

  it("labels only some rows of a tall network and skips the stripes, but still draws every spike", () => {
    const random = lcg(11);
    const text = `step,neuron\n${Array.from({ length: 3000 }, () => `${random(200)},${random(1000)}`).join("\n")}\n`;
    const model = buildModel(ok(text), { neurons: 1000, steps: 200 });
    const { ctx, named, texts } = recorder();
    const summary = drawRaster(ctx, model, whole(model), options({ height: 300 }));
    expect(summary.layout.spikes.rowHeight).toBeLessThan(1);
    expect(summary.ticksDrawn).toBe(3000);
    expect(named("fillRect", "stripe")).toHaveLength(0);
    const rowLabels = texts().filter((label) => /^\d+$/.test(label) && Number(label) % 100 === 0);
    expect(rowLabels.length).toBeGreaterThan(0);
    expect(texts().length).toBeLessThan(80); // not one label per neuron
    expect(texts()).not.toContain("501");
  });

  it("saves and restores the context once, and clears the whole canvas first", () => {
    const model = small();
    const { ctx, calls } = recorder();
    drawRaster(ctx, model, whole(model), options());
    expect(calls[0].fn).toBe("save");
    expect(calls.at(-1)!.fn).toBe("restore");
    expect(calls.filter((call) => call.fn === "save")).toHaveLength(1);
    expect(calls[1]).toMatchObject({ fn: "clearRect", args: [0, 0, 640, 400] });
    expect(calls[2]).toMatchObject({ fn: "fillRect", fill: "bg", args: [0, 0, 640, 400] });
  });

  it("uses a layout the caller computed", () => {
    const model = small();
    const layout = layoutOf(model, 640, 400);
    const { ctx } = recorder();
    expect(drawRaster(ctx, model, whole(model), options({ layout })).layout).toBe(layout);
  });
});

describe("palette", () => {
  it("reads the --sr-* custom properties from computed style, falling back one by one", () => {
    const style = { getPropertyValue: (name: string) => ({ "--sr-spike": " rgb(1, 2, 3) ", "--sr-grid": "#123456", "--sr-input": "" })[name] ?? "" };
    const palette = readPalette(style);
    expect(palette.spike).toBe("rgb(1, 2, 3)");
    expect(palette.grid).toBe("#123456");
    expect(palette.input).toBe(FALLBACK_PALETTE.input);
    expect(palette.background).toBe(FALLBACK_PALETTE.background);
    expect(readPalette(null)).toEqual(FALLBACK_PALETTE);
    expect(readPalette(undefined, { spike: "red" }).spike).toBe("red");
    expect(readPalette(style, { spike: "red" }).spike).toBe("red"); // an explicit colour wins over the theme
  });
});

describe("hit testing", () => {
  const model = small();
  const range = whole(model);
  const layout = layoutOf(model, 640, 400);
  const px = (step: number) => stepToX(range, layout.left, layout.plotWidth, step);
  const spikeY = (neuron: number) => layout.spikes.top + (neuron + 0.5) * layout.spikes.rowHeight;
  const inputY = (address: number) => layout.inputs!.top + (address + 0.5) * layout.inputs!.rowHeight;

  it("finds the spike under the pointer with the interval to the neuron's previous spike", () => {
    const hit = hitTest(model, range, layout, px(5), spikeY(0))!;
    expect(hit).toMatchObject({ kind: "spike", index: 2, step: 5, id: 0, previousStep: 2, isi: 3 });
    expect(hit.distance).toBeCloseTo(0, 9);
    expect(hit.x).toBeCloseTo(px(5), 9);
    expect(hit.y).toBeCloseTo(spikeY(0), 9);
    expect(hitTest(model, range, layout, px(10), spikeY(0))).toMatchObject({ step: 10, previousStep: 9, isi: 1 });
  });

  it("says nothing about an interval for a neuron's first spike", () => {
    expect(hitTest(model, range, layout, px(2), spikeY(0))).toMatchObject({ step: 2, previousStep: null, isi: null });
    expect(hitTest(model, range, layout, px(3), spikeY(1))).toMatchObject({ kind: "spike", id: 1, step: 3, previousStep: null, isi: null });
  });

  it("selects within the radius only, and the nearest event wins", () => {
    expect(HIT_RADIUS).toBe(7);
    expect(hitTest(model, range, layout, px(5) + 5, spikeY(0))).toMatchObject({ step: 5 });
    expect(hitTest(model, range, layout, px(5) + 8, spikeY(0))).toBeNull();
    expect(hitTest(model, range, layout, px(5) + 2, spikeY(0) + 8)).toMatchObject({ step: 5 }); // the tick is tall: 8 px off-centre is on it
    expect(hitTest(model, range, layout, px(5), spikeY(0) + 25)).toBeNull();
    // between steps 9 and 10 (48.8 px apart) the closer one wins
    expect(hitTest(model, range, layout, px(9) + 30, spikeY(0), 40)).toMatchObject({ step: 10 });
    expect(hitTest(model, range, layout, px(9) + 15, spikeY(0), 40)).toMatchObject({ step: 9 });
  });

  it("does not select a neuron's spike from another neuron's row", () => {
    // neuron 1 fires at step 3; at step 5 its row holds nothing
    expect(hitTest(model, range, layout, px(5), spikeY(1))).toBeNull();
    expect(hitTest(model, range, layout, px(3), spikeY(2))).toBeNull(); // the silent neuron's row
  });

  it("finds input events in their own band, with the interval to the previous event at that address", () => {
    const hit = hitTest(model, range, layout, px(4), inputY(1))!;
    expect(hit).toMatchObject({ kind: "input", step: 4, id: 1, previousStep: 1, isi: 3 });
    expect(hitTest(model, range, layout, px(1), inputY(0))).toMatchObject({ kind: "input", id: 0, previousStep: null, isi: null });
    expect(hitTest(model, range, layout, px(1), inputY(1))).toMatchObject({ kind: "input", id: 1, step: 1, previousStep: null });
  });

  it("works at any zoom: a pointer between two spikes at a coarse zoom still names a real one", () => {
    const run = buildModel(ok(fixture("spikes.csv")), { neurons: 8, steps: 300 });
    const lay = layoutOf(run, 640, 400);
    const whole300 = fitRange(limitsFor(run));
    const x = stepToX(whole300, lay.left, lay.plotWidth, 70);
    const y = lay.spikes.top + 1.5 * lay.spikes.rowHeight; // neuron 1 fired at step 70 (its last spike)
    expect(hitTest(run, whole300, lay, x, y)).toMatchObject({ kind: "spike", id: 1, step: 70, previousStep: 65, isi: 5 });
  });

  it("returns null off the plot, with no events, or with a zero-width plot", () => {
    expect(hitTest(model, range, layout, 3, spikeY(0))).toBeNull();
    expect(hitTest(model, range, layout, 900, spikeY(0))).toBeNull();
    expect(hitTest(model, range, layout, px(5), 5)).toBeNull(); // above every band
    const empty = buildModel(ok("step,neuron\n"), { neurons: 2, steps: 10 });
    expect(hitTest(empty, whole(empty), layoutOf(empty, 640, 400), 200, 150)).toBeNull();
    expect(hitTest(model, { start: 3, end: 3 }, layout, 100, 100)).toBeNull();
  });

  it("names the previous event of the same id, counting repeated rows", () => {
    const repeated = buildModel(ok("step,neuron\n1,0\n1,1\n1,0\n4,0\n"));
    expect(previousStepOf(repeated.byNeuron, repeated.spikes, 0)).toBeNull();
    expect(previousStepOf(repeated.byNeuron, repeated.spikes, 1)).toBeNull(); // neuron 1's only spike
    expect(previousStepOf(repeated.byNeuron, repeated.spikes, 2)).toBe(1); // the second row of (1, 0): interval 0
    expect(previousStepOf(repeated.byNeuron, repeated.spikes, 3)).toBe(1); // the later of the two at step 1
  });

  it("describes a hit in plain words", () => {
    const base: HitInfo = { kind: "spike", index: 0, step: 1204, id: 3, x: 0, y: 0, distance: 0, previousStep: 1181, isi: 23 };
    expect(describeHit(base)).toEqual({ heading: "Neuron 3 · step 1,204", lines: ["Inter-spike interval: 23 steps (previous spike at step 1,181)"] });
    expect(describeHit({ ...base, previousStep: 1203, isi: 1 }).lines[0]).toBe("Inter-spike interval: 1 step (previous spike at step 1,203)");
    expect(describeHit({ ...base, previousStep: null, isi: null }).lines).toEqual(["First spike of this neuron in the file"]);
    expect(describeHit({ ...base, previousStep: 1204, isi: 0 }).lines[0]).toContain("Same step as the previous spike of this neuron (interval 0)");
    const input: HitInfo = { ...base, kind: "input", id: 2, step: 12, previousStep: 7, isi: 5 };
    expect(describeHit(input)).toEqual({ heading: "Input address 2 · step 12", lines: ["5 steps since the previous input at this address (step 7)"] });
    expect(describeHit({ ...input, previousStep: null, isi: null }).lines).toEqual(["First input event at this address"]);
    expect(describeHit(base, { from: 1200, to: 1249, count: 14 }).lines[1]).toBe("14 spikes of this neuron in steps 1,200 to 1,249 (one shaded cell)");
    expect(describeHit(base, { from: 1200, to: 1249, count: 1 }).lines).toHaveLength(1); // a cell holding only this spike adds nothing
    expect(describeHit(input, { from: 10, to: 19, count: 3 }).lines[1]).toBe("3 events at this address in steps 10 to 19 (one shaded cell)");
  });

  it("counts what one shaded cell holds", () => {
    expect(cellAt(model.byNeuron, 0, 9, 5)).toEqual({ from: 5, to: 9, count: 2 }); // steps 5 and 9
    expect(cellAt(model.byNeuron, 0, 10, 5)).toEqual({ from: 10, to: 14, count: 1 });
    expect(cellAt(model.byNeuron, 0, 2, 10)).toEqual({ from: 0, to: 9, count: 3 }); // 2, 5, 9
    expect(cellAt(model.byNeuron, 1, 3, 1)).toEqual({ from: 3, to: 3, count: 1 });
    expect(cellAt(model.byNeuron, 2, 3, 4)).toEqual({ from: 0, to: 3, count: 0 });
  });
});

describe("export", () => {
  it("writes the events in the bench's own format and reads them back unchanged", () => {
    const table = ok(SPIKES);
    expect(eventsToCsv(table)).toBe(SPIKES);
    expect(eventsToCsv(ok(INPUTS, "inputs"))).toBe(INPUTS);
    expect(eventsToCsv(ok("step,neuron\n"))).toBe("step,neuron\n");
    const again = ok(eventsToCsv(table));
    expect(rows(again)).toEqual(rows(table));
    const run = ok(fixture("spikes.csv"));
    expect(eventsToCsv(run)).toBe(fixture("spikes.csv").replace(/\r\n/g, "\n"));
  });

  it("writes only the events inside a range", () => {
    expect(eventsToCsv(ok(SPIKES), { start: 2.5, end: 9.5 })).toBe("step,neuron\n3,1\n5,0\n9,0\n");
    expect(eventsToCsv(ok(SPIKES), { start: 4.5, end: 5.5 })).toBe("step,neuron\n5,0\n");
    expect(eventsToCsv(ok(SPIKES), { start: 50, end: 60 })).toBe("step,neuron\n");
    expect(eventsToCsv(ok(SPIKES), null)).toBe(SPIKES);
    const run = ok(fixture("spikes.csv"));
    expect(ok(eventsToCsv(run, { start: 99.5, end: 169.5 })).count).toBe(37);
  });

  it("writes the statistics table with an empty cell wherever a value is not defined", () => {
    const csv = statsToCsv(computeStats(small()));
    const lines = csv.trimEnd().split("\n");
    expect(lines[0]).toBe("neuron,spikes,rate_per_step,first_step,last_step,isi_count,isi_min,isi_mean,isi_max");
    expect(lines).toHaveLength(4);
    expect(csv.endsWith("\n")).toBe(true);
    const cells = lines.map((line) => line.split(","));
    expect(cells.every((row) => row.length === 9)).toBe(true);
    expect(cells[1].slice(0, 2)).toEqual(["0", "4"]);
    expect(Number(cells[1][2])).toBeCloseTo(4 / 12, 12);
    expect(cells[1].slice(3)).toEqual(["2", "10", "3", "1", String(8 / 3), "4"]);
    expect(cells[2].slice(3)).toEqual(["3", "3", "", "", "", ""]); // one spike: no interval
    expect(cells[3]).toEqual(["2", "0", "0", "", "", "", "", "", ""]); // no spikes at all
  });

  it("names the download after the title and the steps it holds", () => {
    expect(downloadName("spikes.csv", null, true)).toBe("spikes.csv");
    expect(downloadName("My run #3", { start: 12.3, end: 40.7 }, false)).toBe("My_run_3-steps-13-40.csv");
    expect(downloadName("spikes.csv", { start: -0.5, end: 299.5 }, false)).toBe("spikes-steps-0-299.csv");
    expect(downloadName("../../etc", null, true)).toBe("etc.csv");
    expect(downloadName("", null, true)).toBe("events.csv");
    expect(downloadName("???", { start: 0, end: 10 }, true)).toBe("events.csv");
  });
});
