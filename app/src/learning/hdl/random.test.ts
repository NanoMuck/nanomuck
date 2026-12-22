import { describe, expect, it } from "vitest";
import { makeLibrary } from "./library";
import { Machine } from "./simulate";
import { exportSystemVerilog } from "./svExport";
import { SvSim } from "./svSim";

// A differential test of the whole pipeline (parse, elaborate, flatten, simulate): random but well-formed
// circuits are generated as a small data structure, written out as chip-language text, and ALSO
// interpreted directly from that data structure by the code below, which shares nothing with the engine.
// The circuits use random bus slices on both sides of a connection, constants of any width, fan-out,
// outputs split over several nets, nets built slice by slice, partial drives of OUT pins, DFFs with
// feedback, and learner chips nested three deep. Each is run for several cycles with random inputs and
// every output is compared before and after every clock cycle. The exported SystemVerilog of the
// combinational ones is executed as well.

interface Pin { name: string; width: number }
interface Behaviour { eval(inputs: number[]): number[]; step(inputs: number[]): void }
interface Kind { ins: Pin[]; outs: Pin[]; make(): Behaviour }

type Src = { net: string; lo: number } | { value: 0 | 1 };
interface Seg { pinLo: number; width: number; src: Src }
interface OutBind { pinLo: number; width: number; net: string; netLo: number }
interface Part { kind: string; inputs: Seg[][]; outputs: OutBind[][]; text: string }
interface Program {
  name: string; ins: Pin[]; outs: Pin[]; parts: Part[];
  dffs: { net: string; src: Seg }[];
  /** Text of the PARTS list, in order. */
  partLines: string[];
}

// ---- the building blocks, re-implemented in plain arithmetic -------------------------------------------
const p = (name: string, width = 1): Pin => ({ name, width });
const pure = (f: (i: number[]) => number[]) => (): Behaviour => ({ eval: f, step: () => undefined });
const BUILTINS = new Map<string, Kind>([
  ["Not16", { ins: [p("in", 16)], outs: [p("out", 16)], make: pure(([x]) => [65535 - x]) }],
  ["And16", { ins: [p("a", 16), p("b", 16)], outs: [p("out", 16)], make: pure(([a, b]) => [a & b]) }],
  ["Or16", { ins: [p("a", 16), p("b", 16)], outs: [p("out", 16)], make: pure(([a, b]) => [a | b]) }],
  ["Mux16", { ins: [p("a", 16), p("b", 16), p("sel")], outs: [p("out", 16)], make: pure(([a, b, s]) => [s === 1 ? b : a]) }],
  ["Add16", { ins: [p("a", 16), p("b", 16)], outs: [p("out", 16)], make: pure(([a, b]) => [(a + b) % 65536]) }],
  ["Inc16", { ins: [p("in", 16)], outs: [p("out", 16)], make: pure(([x]) => [(x + 1) % 65536]) }],
  ["Or8Way", { ins: [p("in", 8)], outs: [p("out")], make: pure(([x]) => [x > 0 ? 1 : 0]) }],
  ["Not", { ins: [p("in")], outs: [p("out")], make: pure(([x]) => [1 - x]) }],
  ["And", { ins: [p("a"), p("b")], outs: [p("out")], make: pure(([a, b]) => [a & b]) }],
  ["Or", { ins: [p("a"), p("b")], outs: [p("out")], make: pure(([a, b]) => [a | b]) }],
  ["Xor", { ins: [p("a"), p("b")], outs: [p("out")], make: pure(([a, b]) => [a ^ b]) }],
  ["Mux", { ins: [p("a"), p("b"), p("sel")], outs: [p("out")], make: pure(([a, b, s]) => [s === 1 ? b : a]) }],
  ["DMux", { ins: [p("in"), p("sel")], outs: [p("a"), p("b")], make: pure(([x, s]) => [s === 0 ? x : 0, s === 1 ? x : 0]) }],
  ["HalfAdder", { ins: [p("a"), p("b")], outs: [p("sum"), p("carry")], make: pure(([a, b]) => [a ^ b, a & b]) }],
  ["FullAdder", { ins: [p("a"), p("b"), p("c")], outs: [p("sum"), p("carry")], make: pure(([a, b, c]) => [a ^ b ^ c, (a & b) | (a & c) | (b & c)]) }],
  ["DMux4Way", { ins: [p("in"), p("sel", 2)], outs: [p("a"), p("b"), p("c"), p("d")], make: pure(([x, s]) => [0, 1, 2, 3].map(i => (s === i ? x : 0))) }],
  ["Mux4Way16", { ins: [p("a", 16), p("b", 16), p("c", 16), p("d", 16), p("sel", 2)], outs: [p("out", 16)], make: pure(([a, b, c, d, s]) => [[a, b, c, d][s]]) }],
]);

// ---- seeded numbers ----------------------------------------------------------------------------------------
function lcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state >>> 8; };   // 24 good bits
}
type Rng = () => number;
const pick = <T>(rng: Rng, items: T[]): T => items[rng() % items.length];
const chance = (rng: Rng, percent: number): boolean => rng() % 100 < percent;

// ---- number <-> bits ---------------------------------------------------------------------------------------------
const toBits = (value: number, width: number): number[] => Array.from({ length: width }, (_, i) => Math.floor(value / 2 ** i) % 2);
const fromBits = (bits: number[]): number => bits.reduce((sum, b, i) => sum + b * 2 ** i, 0);

// ---- generator ---------------------------------------------------------------------------------------------------------
class Generator {
  private readonly avail: Pin[] = [];
  private fresh = 0;
  private readonly program: Program;
  constructor(private readonly rng: Rng, private readonly kinds: Map<string, Kind>, private readonly name: string, ins: Pin[], outs: Pin[], dffCount: number) {
    this.program = { name, ins, outs, parts: [], dffs: [], partLines: [] };
    this.avail.push(...ins);
    for (let i = 0; i < dffCount; i++) this.avail.push(p(`q${i}`));
  }

  private freshNet(width: number): Pin { const net = p(`n${this.fresh++}`, width); return net; }

  private source(width: number): Src {
    if (chance(this.rng, 10)) return { value: (this.rng() % 2) as 0 | 1 };
    const candidates = this.avail.filter(n => n.width >= width);
    if (candidates.length === 0) return { value: 0 };
    const net = pick(this.rng, candidates);
    return { net: net.name, lo: this.rng() % (net.width - width + 1) };
  }

  /** Split a pin of `width` bits into 1 to 3 consecutive segments. */
  private split(width: number): { pinLo: number; width: number }[] {
    if (width === 1 || chance(this.rng, 55)) return [{ pinLo: 0, width }];
    const cut = 1 + (this.rng() % (width - 1));
    const parts = [{ pinLo: 0, width: cut }, { pinLo: cut, width: width - cut }];
    if (width - cut > 1 && chance(this.rng, 30)) {
      const second = 1 + (this.rng() % (width - cut - 1));
      return [parts[0], { pinLo: cut, width: second }, { pinLo: cut + second, width: width - cut - second }];
    }
    return parts;
  }

  private widthOf(net: string): number {
    const found = this.avail.find(n => n.name === net) ?? this.program.outs.find(n => n.name === net);
    return found!.width;
  }

  private srcText(seg: Seg): string {
    if ("value" in seg.src) return seg.src.value ? "true" : "false";
    const net = seg.src.net;
    const netWidth = this.widthOf(net);
    if (netWidth === seg.width) return net;
    if (seg.width === 1) return chance(this.rng, 50) ? `${net}[${seg.src.lo}]` : `${net}[${seg.src.lo}..${seg.src.lo}]`;
    return `${net}[${seg.src.lo}..${seg.src.lo + seg.width - 1}]`;
  }

  private pinText(pin: Pin, seg: Seg, whole: boolean): string {
    if (whole) return chance(this.rng, 80) || pin.width === 1 ? `${pin.name}=${this.srcText(seg)}` : `${pin.name}[0..${pin.width - 1}]=${this.srcText(seg)}`;
    if (seg.width === 1) return chance(this.rng, 50) ? `${pin.name}[${seg.pinLo}]=${this.srcText(seg)}` : `${pin.name}[${seg.pinLo}..${seg.pinLo}]=${this.srcText(seg)}`;
    return `${pin.name}[${seg.pinLo}..${seg.pinLo + seg.width - 1}]=${this.srcText(seg)}`;
  }

  /** Add a part of `kindName`; outputs go to fresh nets in a random style, or to the given OUT bindings. */
  private addPart(kindName: string, fixedOutputs?: (OutBind[] | undefined)[]): void {
    const kind = this.kinds.get(kindName)!;
    const inputs: Seg[][] = kind.ins.map(pin => this.split(pin.width).map(s => ({ pinLo: s.pinLo, width: s.width, src: this.source(s.width) })));
    const connections: string[] = [];
    kind.ins.forEach((pin, i) => {
      const whole = inputs[i].length === 1;
      for (const seg of inputs[i]) connections.push(this.pinText(pin, seg, whole));
    });
    const outputs: OutBind[][] = [];
    const newNets: Pin[] = [];
    kind.outs.forEach((pin, o) => {
      const fixed = fixedOutputs?.[o];
      if (fixed) {
        outputs.push(fixed);
        for (const b of fixed) {
          const covers = b.pinLo === 0 && b.width === pin.width;
          connections.push(covers && b.netLo === 0 && this.widthOf(b.net) === pin.width ? `${pin.name}=${b.net}`
            : `${pin.name}[${b.pinLo}${b.width > 1 ? `..${b.pinLo + b.width - 1}` : ""}]=${b.net}${this.widthOf(b.net) === b.width && b.netLo === 0 ? "" : `[${b.netLo}${b.width > 1 ? `..${b.netLo + b.width - 1}` : ""}]`}`);
        }
        return;
      }
      const binds: OutBind[] = [];
      const style = pin.width === 1 ? pick(this.rng, [0, 1, 1, 3]) : pick(this.rng, [0, 1, 1, 2, 3, 4]);
      if (style === 1) {
        const net = this.freshNet(pin.width);
        newNets.push(net);
        binds.push({ pinLo: 0, width: pin.width, net: net.name, netLo: 0 });
        connections.push(`${pin.name}=${net.name}`);
      } else if (style === 2) {
        const cut = 1 + (this.rng() % (pin.width - 1));
        const lo = this.freshNet(cut);
        const hi = this.freshNet(pin.width - cut);
        newNets.push(lo, hi);
        binds.push({ pinLo: 0, width: cut, net: lo.name, netLo: 0 }, { pinLo: cut, width: pin.width - cut, net: hi.name, netLo: 0 });
        connections.push(`${pin.name}[0..${cut - 1}]=${lo.name}`, `${pin.name}[${cut}..${pin.width - 1}]=${hi.name}`);
      } else if (style === 3) {
        const a = this.freshNet(pin.width);
        const b = this.freshNet(pin.width);
        newNets.push(a, b);
        binds.push({ pinLo: 0, width: pin.width, net: a.name, netLo: 0 }, { pinLo: 0, width: pin.width, net: b.name, netLo: 0 });
        connections.push(`${pin.name}=${a.name}`, `${pin.name}=${b.name}`);
      } else if (style === 4) {
        const cut = 1 + (this.rng() % (pin.width - 1));
        const big = this.freshNet(pin.width);
        newNets.push(big);
        binds.push({ pinLo: 0, width: cut, net: big.name, netLo: 0 }, { pinLo: cut, width: pin.width - cut, net: big.name, netLo: cut });
        connections.push(`${pin.name}[0..${cut - 1}]=${big.name}[0..${cut - 1}]`, `${pin.name}[${cut}..${pin.width - 1}]=${big.name}[${cut}..${pin.width - 1}]`);
      }
      outputs.push(binds);
    });
    this.avail.push(...newNets);
    this.program.parts.push({ kind: kindName, inputs, outputs, text: "" });
    this.program.partLines.push(`${kindName}(${connections.join(", ")});`);
  }

  /** Random middle parts, then drivers for every OUT pin, then the DFF inputs. */
  build(middle: number, outputDrivers: (g: Generator) => void): Program {
    const names = [...this.kinds.keys()];
    for (let i = 0; i < middle; i++) this.addPart(pick(this.rng, names));
    outputDrivers(this);
    const dffCount = this.avail.filter(n => /^q\d+$/.test(n.name)).length;
    for (let i = 0; i < dffCount; i++) {
      const seg: Seg = { pinLo: 0, width: 1, src: this.source(1) };
      this.program.dffs.push({ net: `q${i}`, src: seg });
      this.program.partLines.push(`DFF(in=${this.srcText(seg)}, out=q${i});`);
    }
    return this.program;
  }

  /** Drive an OUT pin (or part of one) with a part of the given kind. */
  drive(kindName: string, outIndex: number, binds: OutBind[]): void {
    const kind = this.kinds.get(kindName)!;
    const fixed: (OutBind[] | undefined)[] = kind.outs.map(() => undefined);
    fixed[outIndex] = binds;
    this.addPart(kindName, fixed);
  }
}

function describeTop(rng: Rng, kinds: Map<string, Kind>, name: string, withWide: boolean): Program {
  const ins = [p("a", 16), p("b", 16), p("k"), ...(withWide ? [p("w", 32)] : [])];
  const outs = [p("o1", 16), p("o2"), p("o3", 3), ...(withWide ? [p("o4", 16)] : [])];
  const gen = new Generator(rng, kinds, name, ins, outs, chance(rng, 70) ? 1 + (rng() % 3) : 0);
  const program = gen.build(5 + (rng() % 9), g => {
    // o1: one 16-bit part, or two halves
    if (chance(rng, 50)) g.drive("Or16", 0, [{ pinLo: 0, width: 16, net: "o1", netLo: 0 }]);
    else { g.drive("Add16", 0, [{ pinLo: 0, width: 8, net: "o1", netLo: 0 }]); g.drive("Not16", 0, [{ pinLo: 8, width: 8, net: "o1", netLo: 8 }]); }
    g.drive("Xor", 0, [{ pinLo: 0, width: 1, net: "o2", netLo: 0 }]);
    for (const [kind, bitIndex] of [["Not", 0], ["Or", 1], ["And", 2]] as const) g.drive(kind, 0, [{ pinLo: 0, width: 1, net: "o3", netLo: bitIndex }]);
    if (withWide) {
      g.drive("And16", 0, [{ pinLo: 0, width: 8, net: "o4", netLo: 0 }]);
      g.drive("Mux16", 0, [{ pinLo: 8, width: 8, net: "o4", netLo: 8 }]);
    }
  });
  return program;
}

function render(program: Program): string {
  const decl = (pin: Pin): string => (pin.width === 1 ? pin.name : `${pin.name}[${pin.width}]`);
  return `CHIP ${program.name} {\n  IN ${program.ins.map(decl).join(", ")};\n  OUT ${program.outs.map(decl).join(", ")};\n  PARTS:\n${program.partLines.map(l => `  ${l}`).join("\n")}\n}`;
}

// ---- interpreter of the generated structure -------------------------------------------------------------------------------
class Instance implements Behaviour {
  private state: number[];
  private readonly subs: Behaviour[];
  constructor(private readonly program: Program, private readonly kinds: Map<string, Kind>) {
    this.state = program.dffs.map(() => 0);
    this.subs = program.parts.map(part => kinds.get(part.kind)!.make());
  }

  private read(values: Map<string, number[]>, seg: Seg): number[] {
    if ("value" in seg.src) return new Array<number>(seg.width).fill(seg.src.value);
    const bits = values.get(seg.src.net)!;
    return bits.slice(seg.src.lo, seg.src.lo + seg.width);
  }

  private run(inputs: number[]): { values: Map<string, number[]>; partInputs: number[][] } {
    const values = new Map<string, number[]>();
    this.program.ins.forEach((pin, i) => values.set(pin.name, toBits(inputs[i], pin.width)));
    this.program.outs.forEach(pin => values.set(pin.name, new Array<number>(pin.width).fill(0)));
    this.program.dffs.forEach((dff, i) => values.set(dff.net, [this.state[i]]));
    const partInputs: number[][] = [];
    this.program.parts.forEach((part, index) => {
      const kind = this.kinds.get(part.kind)!;
      const inVals = kind.ins.map((pin, i) => {
        const bits = new Array<number>(pin.width).fill(0);
        for (const seg of part.inputs[i]) this.read(values, seg).forEach((b, k) => { bits[seg.pinLo + k] = b; });
        return fromBits(bits);
      });
      partInputs.push(inVals);
      const outVals = this.subs[index].eval(inVals);
      kind.outs.forEach((pin, o) => {
        const bits = toBits(outVals[o], pin.width);
        for (const bind of part.outputs[o]) {
          const target = values.get(bind.net) ?? new Array<number>(this.netWidth(bind.net)).fill(0);
          for (let k = 0; k < bind.width; k++) target[bind.netLo + k] = bits[bind.pinLo + k];
          values.set(bind.net, target);
        }
      });
    });
    return { values, partInputs };
  }

  private netWidth(net: string): number {
    let width = 0;
    for (const part of this.program.parts) for (const binds of part.outputs) for (const b of binds) if (b.net === net) width = Math.max(width, b.netLo + b.width);
    return width;
  }

  eval(inputs: number[]): number[] {
    const { values } = this.run(inputs);
    return this.program.outs.map(pin => fromBits(values.get(pin.name)!));
  }

  step(inputs: number[]): void {
    const { values, partInputs } = this.run(inputs);
    const next = this.program.dffs.map(dff => this.read(values, dff.src)[0]);
    this.subs.forEach((sub, i) => sub.step(partInputs[i]));
    this.state = next;
  }
}

// ---- the test ------------------------------------------------------------------------------------------------------------------
interface Trial { source: string; library: Record<string, string>; top: Program; kinds: Map<string, Kind> }

function makeTrial(seed: number, hierarchical: boolean): Trial {
  const rng = lcg(seed);
  const kinds = new Map(BUILTINS);
  const library: Record<string, string> = {};
  if (hierarchical) {
    for (const name of ["G1", "G2"]) {
      const program = describeTop(rng, kinds, name, false);
      library[name] = render(program);
      const sub = program;
      kinds.set(name, { ins: sub.ins, outs: sub.outs, make: () => new Instance(sub, kinds) });
    }
  }
  const top = describeTop(rng, kinds, "Top", true);
  return { source: render(top), library, top, kinds };
}

function randomInputs(rng: Rng, pins: Pin[]): number[] {
  return pins.map(pin => {
    if (pin.width <= 24) return rng() % 2 ** pin.width;
    return ((rng() % 65536) * 65536 + (rng() % 65536)) % 2 ** pin.width;      // 32 bits from two 16-bit draws
  });
}

/** How many of the top chip's output pins took more than one value over the run (so the comparison said something). */
interface RunStats { outputs: number; varying: number; clocked: boolean; stateMatters: boolean }

function run(trial: Trial, cycles: number, seed: number): RunStats {
  const lib = makeLibrary({ learner: trial.library });
  const built = Machine.build(trial.source, lib);
  const errors = built.diagnostics.filter(d => d.severity === "error");
  if (errors.length > 0 || !built.machine) throw new Error(`the generated chip was rejected:\n${errors.map(d => `${d.chip ?? "Top"} ${d.line}:${d.column} ${d.message}`).join("\n")}\n${trial.source}\n${JSON.stringify(trial.library, null, 1)}`);
  const machine = built.machine;
  const oracle = new Instance(trial.top, trial.kinds);
  const rng = lcg(seed);
  const compare = (inputs: number[], when: string): void => {
    const want = oracle.eval(inputs);
    trial.top.outs.forEach((pin, i) => {
      const got = machine.get(pin.name);
      if (got !== want[i]) {
        throw new Error(`${when}: ${pin.name} is ${got}, the model says ${want[i]}, inputs ${JSON.stringify(inputs)}\n${trial.source}\n${JSON.stringify(trial.library, null, 1)}`);
      }
    });
  };
  const seen = trial.top.outs.map(() => new Set<number>());
  let stateMatters = false;
  for (let cycle = 0; cycle < cycles; cycle++) {
    const inputs = randomInputs(rng, trial.top.ins);
    trial.top.ins.forEach((pin, i) => machine.set(pin.name, inputs[i]));
    machine.eval();
    compare(inputs, `cycle ${cycle} before the clock`);
    const before = trial.top.outs.map(pin => machine.get(pin.name));
    machine.step();
    oracle.step(inputs);
    compare(inputs, `cycle ${cycle} after the clock`);
    trial.top.outs.forEach((pin, i) => {
      const after = machine.get(pin.name);
      seen[i].add(before[i]); seen[i].add(after);
      if (after !== before[i]) stateMatters = true;        // the clock edge changed an output with the same inputs
    });
  }
  return { outputs: seen.length, varying: seen.filter(s => s.size > 1).length, clocked: machine.clocked, stateMatters };
}

describe("random well-formed circuits agree with an independent interpreter", () => {
  function runMany(count: number, multiplier: number, hierarchical: boolean, seedBase: number): RunStats[] {
    const all: RunStats[] = [];
    for (let seed = 1; seed <= count; seed++) all.push(run(makeTrial(seed * multiplier, hierarchical), 8, seed + seedBase));
    return all;
  }
  /** The comparisons must be informative: most outputs vary, many chips are clocked, and the clock edge matters. */
  function expectInformative(stats: RunStats[]): void {
    const outputs = stats.reduce((s, r) => s + r.outputs, 0);
    const varying = stats.reduce((s, r) => s + r.varying, 0);
    expect(varying / outputs, "share of outputs that took more than one value").toBeGreaterThan(0.6);
    expect(stats.filter(r => r.clocked).length / stats.length, "share of clocked chips").toBeGreaterThan(0.4);
    expect(stats.filter(r => r.stateMatters).length, "chips in which a clock edge changed an output").toBeGreaterThan(stats.length / 5);
  }

  it("flat circuits: 250 random chips, 8 cycles each", () => {
    expectInformative(runMany(250, 7919, false, 0));
  });

  it("nested circuits: 150 random chips that use two generated learner chips, 8 cycles each", () => {
    expectInformative(runMany(150, 104729, true, 5000));
  });

  it("the generator really produces buses, slices, constants, fan-out and flip-flops (it is not testing trivia)", () => {
    const texts = Array.from({ length: 60 }, (_, i) => makeTrial(i * 31 + 3, i % 2 === 1).source).join("\n");
    expect(texts).toMatch(/\[\d+\.\.\d+\]=\w+\[\d+\.\.\d+\]/);   // slices on both sides
    expect(texts).toMatch(/=true|=false/);
    expect(texts).toMatch(/out=n\d+, out=n\d+/);                   // fan-out
    expect(texts).toMatch(/out\[0\.\.\d+\]=n\d+\[0\.\.\d+\]/);     // a net built slice by slice
    expect(texts).toMatch(/DFF\(in=/);
    expect(texts).toMatch(/o1\[0\.\.7\]|o4\[0\.\.7\]|o3\[\d\]/);   // partial drives of an OUT pin
    expect(texts).toMatch(/G2\(/);                                 // nested learner chips
  });

  it("the interpreter is not vacuous: a deliberately broken engine input is caught", () => {
    const trial = makeTrial(424242, false);
    run(trial, 4, 1);                                                         // passes as generated
    const broken = { ...trial, source: trial.source.replace(/Or16\(/, "And16(") };
    // Changing a part kind in the text (but not in the model) must be noticed, or the comparison proves nothing.
    expect(broken.source).not.toBe(trial.source);
    expect(() => run(broken, 12, 2)).toThrow(/model says|rejected/);
  });

  it("exported SystemVerilog of random combinational circuits computes the same outputs as the engine", () => {
    let compared = 0;
    for (let seed = 1; compared < 25 && seed < 400; seed++) {
      const trial = makeTrial(seed * 15485863, seed % 3 === 0);
      if (trial.source.includes("DFF(")) continue;
      if ([...Object.values(trial.library)].some(s => s.includes("DFF("))) continue;
      const lib = makeLibrary({ learner: trial.library });
      const machine = Machine.build(trial.source, lib).machine!;
      const exp = exportSystemVerilog(trial.source, lib);
      expect(exp.diagnostics.filter(d => d.severity === "error"), `seed ${seed}`).toEqual([]);
      const sim = new SvSim(exp.files, exp.top);
      const rng = lcg(seed);
      for (let v = 0; v < 6; v++) {
        const inputs = randomInputs(rng, trial.top.ins);
        trial.top.ins.forEach((pin, i) => { machine.set(pin.name, inputs[i]); sim.set(pin.name, inputs[i]); });
        machine.eval();
        for (const pin of trial.top.outs) expect(sim.get(pin.name), `seed ${seed} ${pin.name} ${JSON.stringify(inputs)}`).toBe(machine.get(pin.name));
      }
      compared++;
    }
    expect(compared).toBe(25);
  });
});
