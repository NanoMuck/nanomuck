import { describe, expect, it } from "vitest";
import { HDL_SOLUTIONS as F, describeWithSolutions } from "../testSolutions";
import { makeLibrary } from "./library";
import { Machine } from "./simulate";
import * as C from "./testChips";

// Performance of the flattened, levelised simulator (docs/NAND_COURSE_ARCHITECTURE.md sections 2 and 8:
// "a learner-built CPU of about 1,500 Nand gates runs at >= 20,000 full tick+tock cycles per second",
// "build time for a typical learner chip under 20 ms"). Two benchmark circuits of that size: a ring of cells
// made up for this test, and a small datapath built from the maintainer circuits for the exercises, which
// runs only where those are there. Each is checked against a plain JavaScript model before it is timed, so the
// numbers are for circuits that really work. The measured numbers are printed (run with
// `npx vitest run src/learning/hdl/perf.test.ts --silent=false`) and recorded in README.md.

const bitsOf = (n: number): number[] => Array.from({ length: n }, (_, i) => i);

// ---- the made-up circuit: a ring of 256 cells, 1,536 Nand gates and 256 flip-flops --------------------------
// Every cell stores one bit. While its strip is open, the next value depends on the left neighbour, the cell itself
// and the right neighbour (the table is in RingModel); while it is closed, the next value is 1. The five gates in
// front were picked only because the ring stays busy with them.
const RING: Record<string, string> = {
  Cell: `CHIP Cell {
  IN left, right, open;
  OUT out;
  PARTS:
  Nand(a=left, b=out, out=n1);
  Nand(a=left, b=right, out=n2);
  Nand(a=right, b=n1, out=n3);
  Nand(a=n1, b=n3, out=n4);
  Nand(a=n2, b=n4, out=n5);
  Nand(a=n5, b=open, out=next);
  DFF(in=next, out=out);
}`,
  Strip: `CHIP Strip {\n  IN left, right, open;\n  OUT out[16];\n  PARTS:\n${bitsOf(16).map(i =>
    `  Cell(left=${i === 0 ? "left" : `out[${i - 1}]`}, right=${i === 15 ? "right" : `out[${i + 1}]`}, open=open, out=out[${i}]);`).join("\n")}\n}`,
  Ring: `CHIP Ring {\n  IN open[16];\n  OUT ${bitsOf(16).map(k => `s${k}[16]`).join(", ")};\n  PARTS:\n${bitsOf(16).map(k =>
    `  Strip(left=s${(k + 15) % 16}[15], right=s${(k + 1) % 16}[0], open=open[${k}], out=s${k});`).join("\n")}\n}`,
};

/** The ring in plain JavaScript. */
class RingModel {
  cells: number[] = new Array<number>(256).fill(0);
  step(open: number): void {
    this.cells = this.cells.map((self, i) => {
      const left = this.cells[(i + 255) % 256];
      const right = this.cells[(i + 1) % 256];
      const isOpen = Math.floor(open / 2 ** Math.floor(i / 16)) % 2 === 1;
      return isOpen ? [0, 1, 0, 1, 0, 0, 1, 0][left * 4 + self * 2 + right] : 1; // worked out by hand for 000 to 111
    });
  }
  strip(k: number): number {
    return bitsOf(16).reduce((sum, bit) => sum + this.cells[k * 16 + bit] * 2 ** bit, 0);
  }
}

/** The same datapath in plain JavaScript: four registers, and what the outputs show after each cycle. */
class CpuModel {
  readonly regs = [0, 0, 0, 0];
  step(i: Inputs): { out: number; zero: number } {
    const a = this.regs[i.src];
    const res = i.op === 1 ? (a & i.in) : (a + i.in) % 65536;
    if (i.write === 1) this.regs[i.dst] = i.loadIn === 1 ? i.in : res;
    return this.outputs(i);
  }
  outputs(i: Inputs): { out: number; zero: number } {
    const a = this.regs[i.src];
    const res = i.op === 1 ? (a & i.in) : (a + i.in) % 65536;
    return { out: a, zero: res === 0 ? 1 : 0 };
  }
}
interface Inputs { in: number; op: number; src: number; dst: number; write: number; loadIn: number }

function lcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state; };
}
function randomInputs(next: () => number): Inputs {
  const r = next();
  const s = next();
  return { in: r >>> 16, op: (r >>> 3) & 1, src: (r >>> 5) & 3, dst: (r >>> 7) & 3, write: ((s >>> 9) & 3) === 0 ? 0 : 1, loadIn: (s >>> 11) & 1 };
}
function apply(m: Machine, i: Inputs): void {
  m.set("in", i.in); m.set("op", i.op); m.set("src", i.src); m.set("dst", i.dst); m.set("write", i.write); m.set("loadIn", i.loadIn);
}

const now = (): number => performance.now();
function build(source: string, lib: Record<string, string>): { machine: Machine; ms: number } {
  const library = makeLibrary({ learner: lib });
  const started = now();
  const built = Machine.build(source, library);
  const ms = now() - started;
  expect(built.diagnostics.filter(d => d.severity === "error")).toEqual([]);
  return { machine: built.machine!, ms };
}
function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/** `cycles` full tick+tock cycles; `drive` sets new inputs before each one. Returns cycles per second. */
function cyclesPerSecond(machine: Machine, cycles: number, drive?: (m: Machine, cycle: number) => void): number {
  const started = now();
  for (let i = 0; i < cycles; i++) { drive?.(machine, i); machine.step(); }
  return (cycles / (now() - started)) * 1000;
}

describe("the benchmark circuit: a ring of 256 cells", () => {
  it("is the size it claims to be: 1,536 Nand gates and 256 flip-flops, and no reference chips", () => {
    const { machine } = build(RING.Ring, RING);
    expect(machine.stats).toMatchObject({ nands: 256 * 6, dffs: 256, builtins: 0, depth: 3 });
    expect(machine.clocked).toBe(true);
  });

  it("computes what the JavaScript model computes, cycle by cycle (500 seeded-random cycles)", () => {
    const { machine } = build(RING.Ring, RING);
    const model = new RingModel();
    const next = lcg(2024);
    const seen = new Set<string>();
    for (let cycle = 0; cycle < 500; cycle++) {
      const open = next() >>> 16;
      machine.set("open", open);
      machine.step();
      model.step(open);
      const want = bitsOf(16).map(k => model.strip(k));
      expect(bitsOf(16).map(k => machine.get(`s${k}`)), `cycle ${cycle} with open=${open}`).toEqual(want);
      seen.add(want.join());
    }
    expect(seen.size).toBeGreaterThan(490);                // the run did something: hardly any state comes twice
    expect(machine.cycle).toBe(500);
  });

  it("is deterministic: two machines driven the same way end in the same state", () => {
    const run = (): string => {
      const { machine } = build(RING.Ring, RING);
      const next = lcg(77);
      for (let cycle = 0; cycle < 300; cycle++) { machine.set("open", next() >>> 16); machine.step(); }
      return JSON.stringify([machine.cycle, machine.trace().children.map(c => c.outputs.map(p => p.value))]);
    };
    expect(run()).toBe(run());
  });
});

describeWithSolutions("the benchmark circuit: a 1,500-Nand accumulator datapath", () => {
  const lib = F.datapathLibrary(F.FIXTURE_LIBRARY);

  it("is the size it claims to be: about 1,500 Nand gates and 64 flip-flops, 6 levels of learner chips", () => {
    const { machine } = build(lib.Cpu, lib);
    const stats = machine.stats;
    expect(stats.nands).toBeGreaterThanOrEqual(1400);
    expect(stats.nands).toBeLessThanOrEqual(1600);
    expect(stats.dffs).toBe(64);
    expect(stats.builtins).toBe(0);                 // nothing but Nand and DFF, no reference chips
    expect(stats.depth).toBeGreaterThanOrEqual(5);
    expect(machine.clocked).toBe(true);
    // Hand count: 4 Reg16 (4 * 16 * 8) + read mux (3 * 128) + ALU (240 + 32 + 128 + 45 + 1) + write mux 128 + decoder (3 * 5) = 1,485.
    expect(stats.nands).toBe(4 * 16 * 8 + 3 * 128 + (240 + 32 + 128 + 15 * 3 + 1) + 128 + 3 * 5);
  });

  it("computes what the JavaScript model computes, cycle by cycle (500 seeded-random cycles)", () => {
    const { machine } = build(lib.Cpu, lib);
    const model = new CpuModel();
    const next = lcg(2024);
    for (let cycle = 0; cycle < 500; cycle++) {
      const i = randomInputs(next);
      apply(machine, i);
      machine.step();
      const want = model.step(i);
      if (machine.get("out") !== want.out || machine.get("zero") !== want.zero) {
        expect({ out: machine.get("out"), zero: machine.get("zero") }, `cycle ${cycle} with ${JSON.stringify(i)}`).toEqual(want);
      }
    }
    expect(model.regs.some(r => r !== 0)).toBe(true);      // the run did something
    expect(machine.cycle).toBe(500);
  });

  it("is deterministic: two machines driven the same way end in the same state", () => {
    const run = (): string => {
      const { machine } = build(lib.Cpu, lib);
      const next = lcg(77);
      for (let cycle = 0; cycle < 300; cycle++) { apply(machine, randomInputs(next)); machine.step(); }
      return JSON.stringify([machine.get("out"), machine.get("zero"), machine.cycle, machine.trace().children.map(c => c.outputs.map(p => p.value))]);
    };
    expect(run()).toBe(run());
  });
});

describe("speed", () => {
  it("runs the ring of 1,536 Nand gates at well over 20,000 full tick+tock cycles per second", () => {
    const { machine, ms } = build(RING.Ring, RING);
    const next = lcg(5);
    const stimulus = Array.from({ length: 3000 }, () => next() >>> 16);
    const run = (): number => cyclesPerSecond(machine, stimulus.length, (m, i) => m.set("open", stimulus[i]));
    run();                                                        // warm up the JIT
    const rates = [run(), run(), run()];
    const best = Math.max(...rates);
    const stats = machine.stats;
    console.log(`[hdl perf] ring of 256 cells: ${Math.round(best).toLocaleString("en-US")} cycles/s with new inputs every cycle ` +
      `(runs: ${rates.map(r => Math.round(r)).join(", ")}); ${stats.nands} Nand, ${stats.dffs} DFF, ${stats.wires} wires, ${stats.levels} levels; ` +
      `build ${ms.toFixed(1)} ms`);
    expect(best).toBeGreaterThanOrEqual(20_000);
  });

  it("runs the ring when the inputs hold still (one settle per cycle, no pin writes)", () => {
    const { machine } = build(RING.Ring, RING);
    machine.set("open", 0xa5c3);
    for (let i = 0; i < 200; i++) machine.step();
    const rate = cyclesPerSecond(machine, 4000);
    console.log(`[hdl perf] ring of 256 cells, inputs unchanged: ${Math.round(rate).toLocaleString("en-US")} cycles/s`);
    expect(rate).toBeGreaterThanOrEqual(20_000);
  });

  it("reports gate evaluations per second, so the figure can be compared with other circuit sizes", () => {
    const { machine } = build(RING.Ring, RING);
    const next = lcg(8);
    // Each cycle settles the netlist twice (after the inputs change and after the clock edge).
    const gateEvalsPerSecond = cyclesPerSecond(machine, 3000, m => m.set("open", next() >>> 16)) * 2 * machine.stats.nands;
    console.log(`[hdl perf] ring of 256 cells: about ${(gateEvalsPerSecond / 1e6).toFixed(1)} million Nand evaluations per second`);
    expect(gateEvalsPerSecond).toBeGreaterThan(10_000_000);
  });

  it("a netlist with reference chips (ALU, Register, RAM8, PC) also runs well over 20,000 cycles per second", () => {
    const source = `CHIP BCpu {
  IN in[16], zx, nx, zy, ny, f, no, load, a[3];
  OUT out[16], pc[16];
  PARTS:
  ALU(x=acc, y=in, zx=zx, nx=nx, zy=zy, ny=ny, f=f, no=no, out=res, zr=zr);
  Register(in=res, load=load, out=acc);
  RAM8(in=res, load=load, address=a, out=mem);
  Mux16(a=acc, b=mem, sel=load, out=out);
  PC(in=res, load=zr, inc=true, reset=false, out=pc);
}`;
    const { machine } = build(source, {});
    const next = lcg(9);
    const drive = (): void => {
      const r = next();
      machine.set("in", r >>> 16); machine.set("zx", (r >>> 1) & 1); machine.set("nx", (r >>> 2) & 1); machine.set("zy", (r >>> 3) & 1);
      machine.set("ny", (r >>> 4) & 1); machine.set("f", (r >>> 5) & 1); machine.set("no", (r >>> 6) & 1); machine.set("load", (r >>> 7) & 1);
      machine.set("a", (r >>> 8) & 7);
      machine.step();
    };
    for (let i = 0; i < 300; i++) drive();
    const started = now();
    const cycles = 3000;
    for (let i = 0; i < cycles; i++) drive();
    const rate = (cycles / (now() - started)) * 1000;
    console.log(`[hdl perf] reference-chip netlist (ALU, Register, RAM8, PC, Mux16): ${Math.round(rate).toLocaleString("en-US")} cycles/s`);
    expect(machine.stats.builtins).toBe(5);
    expect(rate).toBeGreaterThanOrEqual(20_000);
  });
});

describeWithSolutions("speed of the datapath", () => {
  const lib = F.datapathLibrary(F.FIXTURE_LIBRARY);

  it("runs the 1,500-Nand datapath at well over 20,000 full tick+tock cycles per second", () => {
    const { machine, ms } = build(lib.Cpu, lib);
    const next = lcg(5);
    const stimulus = Array.from({ length: 3000 }, () => randomInputs(next));
    const run = (): number => {
      const started = now();
      for (const i of stimulus) { apply(machine, i); machine.step(); }
      return (stimulus.length / (now() - started)) * 1000;
    };
    run();                                                        // warm up the JIT
    const rates = [run(), run(), run()];
    const best = Math.max(...rates);
    const stats = machine.stats;
    console.log(`[hdl perf] 1,500-Nand datapath: ${Math.round(best).toLocaleString("en-US")} cycles/s with new inputs every cycle ` +
      `(runs: ${rates.map(r => Math.round(r)).join(", ")}); ${stats.nands} Nand, ${stats.dffs} DFF, ${stats.wires} wires, ${stats.levels} levels; ` +
      `build ${ms.toFixed(1)} ms`);
    expect(best).toBeGreaterThanOrEqual(20_000);
  });

  it("runs faster when the inputs hold still (one settle per cycle, no pin writes)", () => {
    const { machine } = build(lib.Cpu, lib);
    const next = lcg(6);
    apply(machine, randomInputs(next));
    for (let i = 0; i < 200; i++) machine.step();
    const started = now();
    const cycles = 4000;
    for (let i = 0; i < cycles; i++) machine.step();
    const rate = (cycles / (now() - started)) * 1000;
    console.log(`[hdl perf] 1,500-Nand datapath, inputs unchanged: ${Math.round(rate).toLocaleString("en-US")} cycles/s`);
    expect(rate).toBeGreaterThanOrEqual(20_000);
  });

  it("reports gate evaluations per second, so the figure can be compared with other circuit sizes", () => {
    const { machine } = build(lib.Cpu, lib);
    const next = lcg(8);
    const started = now();
    const cycles = 3000;
    for (let i = 0; i < cycles; i++) { apply(machine, randomInputs(next)); machine.step(); }
    const seconds = (now() - started) / 1000;
    // Each cycle settles the netlist twice (after the inputs change and after the clock edge).
    const gateEvalsPerSecond = (cycles * 2 * machine.stats.nands) / seconds;
    console.log(`[hdl perf] about ${(gateEvalsPerSecond / 1e6).toFixed(1)} million Nand evaluations per second`);
    expect(gateEvalsPerSecond).toBeGreaterThan(10_000_000);
  });
});

/** The median time of `builds` builds after one to warm up, printed and held under `limitMs`. */
function expectBuildUnder(limitMs: number, builds: number, label: string, source: string, lib: Record<string, string>): void {
  build(source, lib);                                            // warm up
  const times = Array.from({ length: builds }, () => build(source, lib).ms);
  const typicalMs = median(times);
  console.log(`[hdl perf] build ${label}: median ${typicalMs.toFixed(2)} ms (max ${Math.max(...times).toFixed(2)} ms)`);
  expect(typicalMs, label).toBeLessThan(limitMs);
}

describe("build time", () => {
  it("builds a typical learner chip in under 20 ms (median of 25 builds)", () => {
    expectBuildUnder(20, 25, "Sub4 (4-bit subtraction)", C.SUB4, C.TEST_CHIPS);
    expectBuildUnder(20, 25, "Down4 (Sub4, gates and 4 DFF)", C.DOWN4, C.TEST_CHIPS);
    expectBuildUnder(20, 25, "Strip (96 Nand + 16 DFF)", RING.Strip, RING);
  });

  it("builds the whole ring of 1,536 Nand gates in well under a second", () => {
    expectBuildUnder(500, 7, "ring of 256 cells", RING.Ring, RING);
  });

  it("evaluates the interactive budget quickly: one eval of the ring is far below the 250 ms default", () => {
    const { machine } = build(RING.Ring, RING);
    const started = now();
    for (let i = 0; i < 100; i++) { machine.set("open", i); machine.eval(); }
    expect((now() - started) / 100).toBeLessThan(5);
  });
});

describeWithSolutions("build time of the solutions and the datapath", () => {
  const lib = F.datapathLibrary(F.FIXTURE_LIBRARY);

  it("builds a typical learner chip in under 20 ms (median of 25 builds)", () => {
    expectBuildUnder(20, 25, "Add4 (4 full adders, 60 Nand)", F.ADD4, F.FIXTURE_LIBRARY);
    expectBuildUnder(20, 25, "Counter4 (Nand + DFF, 4 levels)", F.COUNTER4, F.FIXTURE_LIBRARY);
    expectBuildUnder(20, 25, "Adder16 (240 Nand)", lib.Adder16, lib);
    expectBuildUnder(20, 25, "Reg16 (128 Nand + 16 DFF)", lib.Reg16, lib);
  });

  it("builds the whole 1,500-Nand CPU in well under a second", () => {
    expectBuildUnder(500, 7, "1,500-Nand CPU", lib.Cpu, lib);
  });

  it("evaluates the interactive budget quickly: one eval of the CPU is far below the 250 ms default", () => {
    const { machine } = build(lib.Cpu, lib);
    machine.set("in", 123);
    const started = now();
    for (let i = 0; i < 100; i++) { machine.set("in", i); machine.eval(); }
    expect((now() - started) / 100).toBeLessThan(5);
  });
});
