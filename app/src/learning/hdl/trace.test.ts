import { describe, expect, it } from "vitest";
import { makeLibrary } from "./library";
import { Machine } from "./simulate";
import { TEST_CHIPS } from "./testChips";
import { findTraceNode, formatTrace, type TraceNode } from "./trace";
import { HdlError } from "./types";
import { toVcd, vcdId } from "./vcd";

// Expected values are hand-derived from the circuits (for example the borrows of 6 - 3 - 1) or written
// out from the Value Change Dump format; the VCD round trip uses a parser written in this file.

const library = makeLibrary({ learner: TEST_CHIPS });
function chip(name: string): Machine {
  const built = Machine.build(TEST_CHIPS[name], library);
  expect(built.diagnostics.filter(d => d.severity === "error")).toEqual([]);
  return built.machine!;
}
function inline(source: string): Machine {
  const built = Machine.build(source, library);
  expect(built.diagnostics.filter(d => d.severity === "error")).toEqual([]);
  return built.machine!;
}
const pinsOf = (pins: { name: string; value: number }[]): Record<string, number> => Object.fromEntries(pins.map(p => [p.name, p.value]));

function sub4(a: number, b: number, bin: number): Machine {
  const m = chip("Sub4");
  m.set("a", a); m.set("b", b); m.set("bin", bin); m.eval();
  return m;
}

describe("trace(): hierarchy with pin values", () => {
  it("lists a gate and its Nands as text", () => {
    const m = chip("Imply");
    m.set("a", 1); m.eval();
    expect(formatTrace(m.trace())).toBe([
      "Imply  in: a=1 b=0  out: out=0  nets: n=1",
      "  Imply/0:Nand  [primitive] in: a=1 b=0  out: out=1",
      "  Imply/1:Nand  [primitive] in: a=1 b=1  out: out=0",
    ].join("\n"));
  });

  it("shows every part of Sub4 for 6 - 3 - 1, with hand-derived borrows", () => {
    const root = sub4(6, 3, 1).trace();
    expect(root).toMatchObject({ path: "Sub4", name: "Sub4", index: -1, kind: "chip", clocked: false });
    expect(pinsOf(root.inputs)).toEqual({ a: 6, b: 3, bin: 1 });
    expect(pinsOf(root.outputs)).toEqual({ out: 2, bout: 0 });             // 6 - 3 - 1 = 2 = 0b0010
    expect(pinsOf(root.internal)).toEqual({ k0: 1, k1: 1, k2: 0 });        // 0 - 1 - 1 and 1 - 1 - 1 are negative, 1 - 0 - 1 is not
    expect(root.children.map(c => c.path)).toEqual(["Sub4/0:TakeBit", "Sub4/1:TakeBit", "Sub4/2:TakeBit", "Sub4/3:TakeBit"]);
    expect(root.children.map(c => c.index)).toEqual([0, 1, 2, 3]);
    // bit by bit: (a, b, c) -> (diff, borrow)
    const expected = [[0, 1, 1, 0, 1], [1, 1, 1, 1, 1], [1, 0, 1, 0, 0], [0, 0, 0, 0, 0]];
    root.children.forEach((child, i) => {
      expect([child.inputs[0].value, child.inputs[1].value, child.inputs[2].value, child.outputs[0].value, child.outputs[1].value], child.path).toEqual(expected[i]);
    });
    expect(pinsOf(root.children[0].internal)).toEqual({ x: 1, p: 0, q: 1 }); // 0 and 1 differ; 1 implies 0 is false; 1 implies x is true
  });

  it("goes down to the Nand gates, and marks the kinds", () => {
    const root = chip("Down4").trace();                                     // at power-up it works out 0 - 0 - 1
    const column = root.children[0].children[0];
    expect(column.path).toBe("Down4/0:Sub4/0:TakeBit");
    expect(column.kind).toBe("chip");
    expect(column.children[0]).toMatchObject({ path: "Down4/0:Sub4/0:TakeBit/0:Xor", kind: "builtin", clocked: false, children: [] });
    const imply = column.children[3];
    expect(imply.path).toBe("Down4/0:Sub4/0:TakeBit/3:Imply");
    const nand = imply.children[0];
    expect(nand).toMatchObject({ path: "Down4/0:Sub4/0:TakeBit/3:Imply/0:Nand", name: "Nand", kind: "primitive", clocked: false, children: [] });
    expect(pinsOf(nand.inputs)).toEqual({ a: 1, b: 0 });                    // c = 1 (the borrow in), x = 0 xor 0 = 0
    expect(pinsOf(nand.outputs)).toEqual({ out: 1 });
  });

  it("stops at maxDepth and says that parts were left out", () => {
    const m = sub4(6, 3, 1);
    const shallow = m.trace({ maxDepth: 1 });
    expect(shallow.collapsed).toBeUndefined();
    expect(shallow.children).toHaveLength(4);
    for (const child of shallow.children) { expect(child.collapsed).toBe(true); expect(child.children).toEqual([]); }
    const rootOnly = m.trace({ maxDepth: 0 });
    expect(rootOnly.collapsed).toBe(true);
    expect(rootOnly.children).toEqual([]);
    expect(pinsOf(rootOnly.outputs)).toEqual({ out: 2, bout: 0 });
    const gate = chip("Imply").trace({ maxDepth: 0 });
    expect(gate.collapsed).toBe(true);
  });

  it("shows a reference chip as a built-in part with its pins", () => {
    const m = inline("CHIP W { IN a[3], in[16], load; OUT out[16]; PARTS: RAM8(in=in, load=load, address=a, out=out); }");
    m.set("a", 2); m.set("in", 777); m.set("load", 1); m.step();
    const ram = m.trace().children[0];
    expect(ram).toMatchObject({ path: "W/0:RAM8", name: "RAM8", kind: "builtin", clocked: true, children: [] });
    expect(pinsOf(ram.inputs)).toEqual({ in: 777, load: 1, address: 2 });
    expect(pinsOf(ram.outputs)).toEqual({ out: 777 });
  });

  it("shows a flip-flop: the old value between tick and tock, the new one after", () => {
    const m = chip("Toggle");
    const dff = (): TraceNode => findTraceNode(m.trace(), "Toggle/0:DFF")!;
    expect(dff()).toMatchObject({ kind: "primitive", clocked: true });
    expect([pinsOf(dff().inputs), pinsOf(dff().outputs)]).toEqual([{ in: 1 }, { out: 0 }]); // next is the opposite of out
    m.tick();
    expect(pinsOf(dff().outputs)).toEqual({ out: 0 });
    m.tock();
    expect([pinsOf(dff().inputs), pinsOf(dff().outputs)]).toEqual([{ in: 0 }, { out: 1 }]);
  });

  it("a trace reflects inputs set since the last eval", () => {
    const m = chip("Imply");
    m.set("a", 0);
    expect(pinsOf(m.trace().outputs)).toEqual({ out: 1 });
    m.set("a", 1);
    expect(pinsOf(m.trace().outputs)).toEqual({ out: 0 });
  });

  it("findTraceNode finds a node by its exact path", () => {
    const root = sub4(1, 1, 0).trace();
    expect(findTraceNode(root, "Sub4")).toBe(root);
    expect(findTraceNode(root, "Sub4/2:TakeBit")!.path).toBe("Sub4/2:TakeBit");
    expect(findTraceNode(root, "Sub4/1:TakeBit/2:Imply")!.name).toBe("Imply");
    expect(findTraceNode(root, "Sub4/9:TakeBit")).toBeUndefined();
    expect(findTraceNode(root, "Sub4/2:TakeBit/")).toBeUndefined();
    expect(findTraceNode(root, "Other")).toBeUndefined();
  });

  it("two traces of equal machines are equal (determinism)", () => {
    expect(JSON.stringify(sub4(11, 5, 1).trace())).toBe(JSON.stringify(sub4(11, 5, 1).trace()));
  });

  it("formats a deeper tree with indentation, one line per part", () => {
    const text = formatTrace(sub4(6, 3, 1).trace({ maxDepth: 1 }));
    expect(text.split("\n")).toEqual([
      "Sub4  in: a=6 (0110) b=3 (0011) bin=1  out: out=2 (0010) bout=0  nets: k0=1 k1=1 k2=0",
      "  Sub4/0:TakeBit  in: a=0 b=1 c=1  out: diff=0 borrow=1  nets: x=1 p=0 q=1",
      "  Sub4/1:TakeBit  in: a=1 b=1 c=1  out: diff=1 borrow=1  nets: x=0 p=1 q=0",
      "  Sub4/2:TakeBit  in: a=1 b=0 c=1  out: diff=0 borrow=0  nets: x=1 p=1 q=1",
      "  Sub4/3:TakeBit  in: a=0 b=0 c=0  out: diff=0 borrow=0  nets: x=0 p=1 q=1",
    ]);
  });
});

describe("naming a pin by path", () => {
  const m = sub4(6, 3, 1);
  const message = (spec: string): string => {
    try { m.get(spec); } catch (error) { if (error instanceof HdlError) return error.message; throw error; }
    return "no error";
  };

  it("reads pins of parts, slices of buses, and is case-insensitive about the chip and part names", () => {
    expect(m.get("Sub4/1:TakeBit/c")).toBe(1);          // k0
    expect(m.get("sub4/1:takebit/borrow")).toBe(1);
    expect(m.get("TakeBit#2/diff")).toBe(1);             // the second column: 1 - 1 - 1
    expect(m.get("TakeBit#3/diff")).toBe(0);             // the third column: 1 - 0 - 1
    expect(m.get("3:TakeBit/a")).toBe(0);
    const wide = inline("CHIP W { IN a[16], b[16]; OUT out[16]; PARTS: Add16(a=a, b=b, out=out); }");
    wide.set("a", 0xabcd); wide.set("b", 0x1111); wide.eval();                 // 0xBCDE
    expect(wide.get("0:Add16/out")).toBe(0xbcde);
    expect(wide.get("Add16/out[0..7]")).toBe(0xde);
    expect(wide.get("Add16/out[8..15]")).toBe(0xbc);
    expect(wide.get("Add16/a[15]")).toBe(1);
    expect(wide.get("W/Add16/b[4..4]")).toBe(1);                                // bit 4 of 0x1111 is 1
  });

  it("explains a pin that does not exist, suggesting the nearest name", () => {
    // For a chip of yours the list includes its internal nets as well as its pins.
    expect(message("0:TakeBit/dift")).toBe('There is no pin called "dift" at "Sub4/0:TakeBit". Did you mean "diff"? Pins here: a, b, c, diff, borrow, x, p, q.');
    expect(message("binn")).toContain('Did you mean "bin"?');
    expect(message("zzz")).toContain("Pins here: a, b, bin, out, bout, k0, k1, k2.");
  });

  it("explains a slice that does not exist", () => {
    expect(message("out[4]")).toBe('"out[4]": out is 4 bits wide, so [4] does not exist. Its bits are numbered 0 to 3.');
    expect(message("out[2..5]")).toBe('"out[2..5]": out is 4 bits wide, so [2..5] does not exist. Its bits are numbered 0 to 3.');
    expect(message("out[3..1]")).toContain("does not exist");
    expect(message("bin[1]")).toContain("bin is 1 bit wide");
  });

  it("explains a malformed path", () => {
    expect(message("")).toBe("A pin name is needed.");
    expect(message("   ")).toBe("A pin name is needed.");
    expect(message("Sub4//out")).toContain('"Sub4//out" is not a valid pin path.');
    expect(message("Sub4/")).toContain("is not a valid pin path.");
    expect(message("out[")).toContain('"out[" is not a valid pin name.');
    expect(message("[3]")).toContain('"[3]" is not a valid pin name.');
    expect(message("out[1..]")).toContain("is not a valid pin name.");
    expect(message("9lives")).toContain("is not a valid pin name.");
  });

  it("explains a part that does not exist, or is not unique", () => {
    expect(message("TakeBit#9/diff")).toBe("Chip Sub4 has 4 TakeBit part(s), so TakeBit#9 does not exist. Its parts are: 0:TakeBit, 1:TakeBit, 2:TakeBit, 3:TakeBit.");
    expect(message("TakeBit#0/diff")).toContain("does not exist");
    expect(message("TakeBit/diff")).toBe("More than one part of Sub4 matches \"TakeBit\": 0:TakeBit, 1:TakeBit, 2:TakeBit, 3:TakeBit. Write the part number, for example 0:TakeBit, or TakeBit#1.");
    expect(message("Mux/out")).toContain('Sub4 has no part called "Mux"');
    expect(message("TakeB/diff")).toContain("More than one part"); // a unique-prefix rule never guesses between several
    expect(message("5/diff")).toBe("Chip Sub4 has no part number 5. Its parts are: 0:TakeBit, 1:TakeBit, 2:TakeBit, 3:TakeBit.");
  });

  it("a unique prefix names a part when nothing else matches", () => {
    const counter = chip("Down4");
    // Down4's parts: 0 Sub4, 1 Not, 2..5 And, 6 Delay4.
    expect(counter.get("Del/out")).toBe(0);
    expect(counter.get("6:Delay4/in")).toBe(15);         // 0 - 1 waits for the next clock
    expect(() => counter.get("5:Delay4/in")).toThrow("Part 5 of Down4 is a And, not a Delay4.");
  });

  it("explains a path that goes inside a part that has no parts", () => {
    const ram = inline("CHIP W { IN a[3], in[16], load; OUT out[16]; PARTS: RAM8(in=in, load=load, address=a, out=out); }");
    expect(() => ram.get("0:RAM8/0:X/out")).toThrow("RAM8 is a built-in chip, so it has no parts to look into.");
    expect(() => chip("Imply").get("0:Nand/0:X/a")).toThrow("Nand is a primitive, so it has no parts to look into.");
  });

  it("reads the pins of a Nand directly", () => {
    const column = chip("TakeBit");
    column.set("b", 1); column.eval();                   // 0 - 1: "b implies a" is false, "c implies x" is true
    expect([column.get("4:Nand/a"), column.get("4:Nand/b"), column.get("Nand/out")]).toEqual([0, 1, 1]);
  });
});

describe("Recorder", () => {
  it("samples at creation, on eval, tick, tock and reset, with phase, cycle and clock level", () => {
    const m = chip("Toggle");
    const rec = m.record(["out"]);
    m.step(); m.step();
    expect(rec.samples.map(s => [s.time, s.phase, s.cycle, s.clk, s.values[0]])).toEqual([
      [0, "eval", 0, 0, 0],
      [1, "tick", 0, 1, 0],
      [2, "tock", 1, 0, 1],
      [3, "tick", 1, 1, 1],
      [4, "tock", 2, 0, 0],
    ]);
    m.eval();
    m.reset();
    expect(rec.samples.slice(5).map(s => [s.time, s.phase, s.cycle, s.clk, s.values[0]])).toEqual([[5, "eval", 2, 0, 0], [6, "reset", 0, 0, 0]]);
    expect(rec.value(2, 0)).toBe(1);
    expect(rec.truncated).toBe(false);
  });

  it("writes a plain-text table in decimal, binary or hex", () => {
    const toggle = chip("Toggle");
    const rec = toggle.record(["out"]);
    toggle.step(); toggle.step();
    expect(rec.toTable()).toBe([
      "t  phase  cycle  clk  out",
      "0  eval   0      0    0",
      "1  tick   0      1    0",
      "2  tock   1      0    1",
      "3  tick   1      1    1",
      "4  tock   2      0    0",
    ].join("\n"));

    const m = chip("Sub4");
    const rec2 = m.record(["a", "out", "bout", "Sub4/0:TakeBit/diff", "out[1..2]", "out[3]"]);
    m.set("a", 14); m.set("b", 3); m.eval();  // 14 - 3 = 11 = 1011
    m.set("bin", 1); m.eval();                // 10 = 1010
    // Columns are padded to line up; compare cell by cell so the test states values, not spacing.
    const cells = (table: string): string[][] => table.split("\n").map(line => line.split(/\s{2,}/));
    const header = ["t", "phase", "cycle", "clk", "a", "out", "bout", "Sub4/0:TakeBit/diff", "out[1..2]", "out[3]"];
    expect(cells(rec2.toTable("hex"))).toEqual([
      header,
      ["0", "eval", "0", "0", "0", "0", "0", "0", "0", "0"],
      ["1", "eval", "0", "0", "E", "B", "0", "1", "1", "1"],   // a = 14 = E, 14 - 3 = 11 = B; the first column takes 1 from 0: diff 1
      ["2", "eval", "0", "0", "E", "A", "0", "0", "1", "1"],   // with bin = 1: 10 = A; the first column takes 1 and 1 from 0: diff 0
    ]);
    expect(cells(rec2.toTable("bin"))).toEqual([
      header,
      ["0", "eval", "0", "0", "0000", "0000", "0", "0", "00", "0"],
      ["1", "eval", "0", "0", "1110", "1011", "0", "1", "01", "1"],
      ["2", "eval", "0", "0", "1110", "1010", "0", "0", "01", "1"],
    ]);
    expect(cells(rec2.toTable("dec"))[3]).toEqual(["2", "eval", "0", "0", "14", "10", "0", "0", "1", "1"]);
  });

  it("records the counter through a reset, so the table shows the new power-up state", () => {
    const m = chip("Down4");
    const rec = m.record(["out", "restart"]);
    m.step(); m.tick(); m.tock(); m.reset();
    expect(rec.toTable("bin")).toBe([
      "t  phase  cycle  clk  out   restart",
      "0  eval   0      0    0000  0",
      "1  tick   0      1    0000  0",
      "2  tock   1      0    1111  0",
      "3  tick   1      1    1111  0",
      "4  tock   2      0    1110  0",
      "5  reset  0      0    0000  0",
    ].join("\n"));
  });

  it("refuses a pin it cannot find, naming the pins that exist", () => {
    const m = chip("Sub4");
    expect(() => m.record(["nope"])).toThrow(/There is no pin called "nope"/);
    expect(() => m.record(["out", "TakeBit/diff"])).toThrow(/More than one part/);
    expect(() => m.record([""])).toThrow("A pin name is needed.");
  });

  it("stops at maxSamples, says so, and keeps what it has", () => {
    const m = chip("Toggle");
    const rec = m.record(["out"], { maxSamples: 3 });
    for (let i = 0; i < 5; i++) m.step();
    expect(rec.samples).toHaveLength(3);
    expect(rec.truncated).toBe(true);
    expect(toVcd(rec)).toContain("$comment Recording stopped after 3 samples. $end");
  });

  it("stopRecording ends sampling and clear() empties the recorder", () => {
    const m = chip("Toggle");
    const rec = m.record(["out"]);
    m.step();
    m.stopRecording(rec);
    m.step(); m.step();
    expect(rec.samples).toHaveLength(3); // creation, tick, tock
    rec.clear();
    expect(rec.samples).toEqual([]);
    m.stopRecording(rec);                // stopping twice is harmless
  });

  it("two recorders are independent, and reading pins does not add samples", () => {
    const m = chip("Imply");
    const a = m.record(["a"]);
    const b = m.record(["out"]);
    m.set("a", 1);
    m.get("out");
    m.eval();
    expect(a.samples.map(s => s.values[0])).toEqual([0, 1]);
    expect(b.samples.map(s => s.values[0])).toEqual([1, 0]);
  });

  it("records a pin of a part by path and exposes how it was named", () => {
    const m = chip("Sub4");
    const rec = m.record(["Sub4/1:TakeBit/diff", "TakeBit#4/borrow", "k1"]);
    expect(rec.pins.map(p => [p.spec, p.scope, p.name, p.width])).toEqual([
      ["Sub4/1:TakeBit/diff", ["Sub4", "1:TakeBit"], "diff", 1],
      ["TakeBit#4/borrow", ["Sub4", "3:TakeBit"], "borrow", 1],
      ["k1", ["Sub4"], "k1", 1],
    ]);
  });

  it("is deterministic: equal runs give equal samples", () => {
    const run = (): string => {
      const m = chip("Down4");
      const rec = m.record(["out"]);
      for (let i = 0; i < 20; i++) m.step();
      return JSON.stringify(rec.samples);
    };
    expect(run()).toBe(run());
  });
});

// ---- VCD --------------------------------------------------------------------------------------------------
interface ParsedVcd {
  vars: { id: string; scope: string; name: string; width: number }[];
  changes: Map<number, Map<string, string>>;
  text: string;
}

/** A small VCD reader written from the format description, used to check that nothing is lost. */
function parseVcd(text: string): ParsedVcd {
  const vars: ParsedVcd["vars"] = [];
  const scopes: string[] = [];
  const changes = new Map<number, Map<string, string>>();
  let time = -1;
  let definitions = true;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line === "") continue;
    if (definitions) {
      let m = /^\$scope module (\S+) \$end$/.exec(line);
      if (m) { scopes.push(m[1]); continue; }
      if (line === "$upscope $end") { scopes.pop(); continue; }
      m = /^\$var wire (\d+) (\S+) (\S+)(?: \[(\d+):0\])? \$end$/.exec(line);
      if (m) {
        const width = Number(m[1]);
        if (m[4] !== undefined && Number(m[4]) !== width - 1) throw new Error(`bad range in ${line}`);
        vars.push({ id: m[2], scope: scopes.join("."), name: m[3], width });
        continue;
      }
      if (line === "$enddefinitions $end") definitions = false;
      continue;
    }
    if (line.startsWith("#")) { time = Number(line.slice(1)); if (!changes.has(time)) changes.set(time, new Map()); continue; }
    if (line === "$dumpvars" || line === "$end") continue;
    const vector = /^b([01]+) (\S+)$/.exec(line);
    if (vector) { changes.get(time)!.set(vector[2], vector[1]); continue; }
    const scalar = /^([01])(\S+)$/.exec(line);
    if (scalar) { changes.get(time)!.set(scalar[2], scalar[1]); continue; }
    throw new Error(`unexpected VCD line: ${line}`);
  }
  return { vars, changes, text };
}

/** The value of every variable at each time 0..last, carried forward between changes. */
function valuesAtEachTime(vcd: ParsedVcd, last: number): Map<string, number>[] {
  const current = new Map<string, number>();
  const result: Map<string, number>[] = [];
  for (let t = 0; t <= last; t++) {
    for (const [id, bits] of vcd.changes.get(t) ?? []) current.set(id, parseInt(bits, 2));
    result.push(new Map(current));
  }
  return result;
}

describe("toVcd", () => {
  it("writes the toggler in exactly the format of the standard (hand-written golden file)", () => {
    const m = chip("Toggle");
    const rec = m.record(["out"]);
    m.step(); m.step();
    expect(toVcd(rec)).toBe([
      "$version", "  NanoMuck HDL engine", "$end",
      "$timescale 1ns $end",
      "$scope module Toggle $end",
      "$var wire 1 ! clk $end",
      '$var wire 1 " out $end',
      "$upscope $end",
      "$enddefinitions $end",
      "#0", "$dumpvars", "0!", '0"', "$end",
      "#1", "1!",
      "#2", "0!", '1"',
      "#3", "1!",
      "#4", "0!", '0"',
      "",
    ].join("\n"));
  });

  it("writes buses as vectors, slices and single bits as their own variables, and parts in nested scopes", () => {
    const m = chip("Sub4");
    const rec = m.record(["a", "out", "bout", "Sub4/0:TakeBit/diff", "out[1..2]", "out[3]"]);
    m.set("a", 14); m.set("b", 3); m.eval();
    m.set("bin", 1); m.eval();
    expect(toVcd(rec)).toBe([
      "$version", "  NanoMuck HDL engine", "$end",
      "$timescale 1ns $end",
      "$scope module Sub4 $end",
      "$var wire 1 ! clk $end",
      '$var wire 4 " a [3:0] $end',
      "$var wire 4 # out [3:0] $end",
      "$var wire 1 $ bout $end",
      "$var wire 2 & out_1_2 [1:0] $end",
      "$var wire 1 ' out_3 $end",
      "$scope module p0_TakeBit $end",
      "$var wire 1 % diff $end",
      "$upscope $end",
      "$upscope $end",
      "$enddefinitions $end",
      "#0", "$dumpvars", "0!", 'b0000 "', "b0000 #", "0$", "0%", "b00 &", "0'", "$end",
      "#1", 'b1110 "', "b1011 #", "1%", "b01 &", "1'", // a = 14, 14 - 3 = 11 = 1011, the first column 0 - 1 shows 1, bits 1..2 = 01, bit 3 = 1
      "#2", "b1010 #", "0%",                          // bin = 1: 10 = 1010, and the first column becomes 0 - 1 - 1: 0
      "",
    ].join("\n"));
  });

  it("can leave the synthetic clock out", () => {
    const m = chip("Toggle");
    const rec = m.record(["out"]);
    m.step();
    const text = toVcd(rec, { includeClock: false });
    expect(text).not.toContain("clk");
    expect(parseVcd(text).vars.map(v => v.name)).toEqual(["out"]);
  });

  it("repeats a final time marker when the last samples changed nothing", () => {
    const m = chip("Imply");
    const rec = m.record(["out"]);
    m.eval(); m.eval();
    expect(toVcd(rec).endsWith("0!\n1\"\n$end\n#2\n")).toBe(true);
    // (time 1 and 2 changed nothing, so only the closing marker "#2" is written)
  });

  it("keeps names apart: a recorded pin called clk, and the same pin recorded twice", () => {
    const m = inline("CHIP Clk { IN clk; OUT out; PARTS: Not(in=clk, out=out); }");
    const rec = m.record(["clk", "out", "out"]);
    m.set("clk", 1); m.eval();
    const vcd = parseVcd(toVcd(rec));
    expect(vcd.vars.map(v => `${v.scope}:${v.name}`)).toEqual(["Clk:sb_clk", "Clk:clk", "Clk:out", "Clk:out_2"]);
  });

  it("writes a header with no date or machine-dependent text", () => {
    const m = chip("Imply");
    const text = toVcd(m.record(["out"]));
    expect(text).not.toMatch(/\$date/);
    expect(text.startsWith("$version\n  NanoMuck HDL engine\n$end\n$timescale 1ns $end\n")).toBe(true);
    expect(text.endsWith("\n")).toBe(true);
  });

  it("names the top scope after the chip, or after the option when no pin gives a name", () => {
    const m = chip("Imply");
    expect(toVcd(m.record(["out"])).split("\n")[4]).toBe("$scope module Imply $end");
    expect(toVcd(m.record([]), { topScope: "bench" }).split("\n")[4]).toBe("$scope module bench $end");
    expect(toVcd(m.record([])).split("\n")[4]).toBe("$scope module top $end");
  });

  it("is deterministic: the same recording always gives the same text", () => {
    const text = (): string => {
      const m = chip("Down4");
      const rec = m.record(["out", "Down4/6:Delay4/out[0..1]"]);
      for (let i = 0; i < 10; i++) m.step();
      return toVcd(rec);
    };
    expect(text()).toBe(text());
  });

  it("round trip: a parser written from the format recovers every sampled value (counter, hierarchy and clock)", () => {
    const m = chip("Down4");
    const rec = m.record(["out", "restart", "out[0]", "Down4/6:Delay4/out[2..3]"]);
    m.set("restart", 0);
    for (let i = 0; i < 18; i++) m.step();
    m.tick(); m.set("restart", 1); m.tock(); m.eval(); m.step(); m.set("restart", 0); m.step();
    const vcd = parseVcd(toVcd(rec));
    const last = rec.samples[rec.samples.length - 1].time;
    const timeline = valuesAtEachTime(vcd, last);
    const byName = new Map(vcd.vars.map(v => [`${v.scope}:${v.name}`, v.id]));
    const ids = {
      clk: byName.get("Down4:clk")!, out: byName.get("Down4:out")!, restart: byName.get("Down4:restart")!,
      bit0: byName.get("Down4:out_0")!, high: byName.get("Down4.p6_Delay4:out_2_3")!,
    };
    for (const id of Object.values(ids)) expect(id).toBeDefined();
    for (const sample of rec.samples) {
      const at = timeline[sample.time];
      expect(at.get(ids.clk), `clk at ${sample.time}`).toBe(sample.clk);
      expect(at.get(ids.out), `out at ${sample.time}`).toBe(sample.values[0]);
      expect(at.get(ids.restart), `restart at ${sample.time}`).toBe(sample.values[1]);
      expect(at.get(ids.bit0), `out[0] at ${sample.time}`).toBe(sample.values[2]);
      expect(at.get(ids.high), `out[2..3] at ${sample.time}`).toBe(sample.values[3]);
    }
    // Every variable is declared once, with a unique identifier of printable characters.
    expect(new Set(vcd.vars.map(v => v.id)).size).toBe(vcd.vars.length);
    for (const v of vcd.vars) expect(v.id).toMatch(/^[!-~]+$/);
  });

  it("round trip with random 32-bit values on a wide chip", () => {
    const m = inline("CHIP W { IN a[32]; OUT out[32]; PARTS: Not16(in=a[0..15], out=out[0..15]); Not16(in=a[16..31], out=out[16..31]); }");
    const rec = m.record(["a", "out"]);
    let state = 12345;
    const next = (): number => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state; };
    for (let i = 0; i < 40; i++) { m.set("a", next()); m.eval(); }
    const vcd = parseVcd(toVcd(rec));
    const timeline = valuesAtEachTime(vcd, rec.samples.length - 1);
    const a = vcd.vars.find(v => v.name === "a")!;
    const out = vcd.vars.find(v => v.name === "out")!;
    expect([a.width, out.width]).toEqual([32, 32]);
    for (const sample of rec.samples) {
      expect(timeline[sample.time].get(a.id)).toBe(sample.values[0]);
      expect(timeline[sample.time].get(out.id)).toBe(sample.values[1]);
      expect(sample.values[1]).toBe((~sample.values[0]) >>> 0);   // and the inversion itself is right
    }
  });

  it("identifier codes are unique printable strings, shortest first", () => {
    expect(vcdId(0)).toBe("!");
    expect(vcdId(1)).toBe('"');
    expect(vcdId(93)).toBe("~");
    expect(vcdId(94)).toBe("!!");
    expect(vcdId(95)).toBe('!"');
    const seen = new Set<string>();
    let lastLength = 1;
    for (let n = 0; n < 20000; n++) {
      const id = vcdId(n);
      expect(id).toMatch(/^[!-~]+$/);
      expect(id.length).toBeGreaterThanOrEqual(lastLength);
      lastLength = id.length;
      seen.add(id);
    }
    expect(seen.size).toBe(20000);
  });
});
