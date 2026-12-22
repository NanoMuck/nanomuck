import { describe, expect, it } from "vitest";
import { alu, controlBits, toSigned, WORD_MASK, type AluResult } from "./alu";
import { COMP } from "./isa";
import { createRng } from "./prng";
import { compOracle, refAlu, signed16, SPEC_COMP } from "./testSupport";

const EDGE_VALUES = [0, 1, 0x7fff, 0x8000, 0xffff, 0xfffe];

type AluFn = (x: number, y: number, zx: number, nx: number, zy: number, ny: number, f: number, no: number) => AluResult;

/** Drives an ALU implementation with the control bits of a computation, taken from the COMP table. */
function runComp(impl: AluFn, mnemonic: string, d: number, y: number): AluResult {
  const c = controlBits(COMP[mnemonic] & 0x3f);
  return impl(d, y, c.zx, c.nx, c.zy, c.ny, c.f, c.no);
}

/** Pairs of operand values: every edge/edge pair plus seeded random pairs. */
function operandPairs(seed: number, random: number): Array<[number, number]> {
  const pairs: Array<[number, number]> = [];
  for (const x of EDGE_VALUES) for (const y of EDGE_VALUES) pairs.push([x, y]);
  const rng = createRng(seed);
  for (let i = 0; i < random; i++) pairs.push([rng.word(), rng.word()]);
  return pairs;
}

/** How many (computation, D, Y) cases an implementation gets wrong against the by-name oracle. */
function mismatchesAgainstOracle(impl: AluFn): number {
  let wrong = 0;
  for (const mnemonic of Object.keys(COMP)) {
    for (const [d, y] of operandPairs(7, 20)) {
      const got = runComp(impl, mnemonic, d, y);
      const want = compOracle(mnemonic, d, y);
      if (got.out !== want || got.zr !== (want === 0 ? 1 : 0) || got.ng !== (want >= 32768 ? 1 : 0)) wrong++;
    }
  }
  return wrong;
}

describe("alu: the 28 computations against plain arithmetic by name", () => {
  it("has exactly 28 computation mnemonics, 18 with a=0 and 10 with a=1", () => {
    const names = Object.keys(COMP);
    expect(names).toHaveLength(28);
    expect(names.filter((n) => !n.includes("M"))).toHaveLength(18);
    expect(names.filter((n) => n.includes("M"))).toHaveLength(10);
  });

  for (const mnemonic of Object.keys(COMP)) {
    it(`${mnemonic}: edge values and 2000 seeded random pairs`, () => {
      const pairs = operandPairs(0x5eed, 2000);
      expect(pairs).toHaveLength(36 + 2000);
      for (const [d, y] of pairs) {
        const got = runComp(alu, mnemonic, d, y);
        const want = compOracle(mnemonic, d, y);
        expect(got.out, `${mnemonic} with D=${d} Y=${y}`).toBe(want);
        expect(got.zr, `${mnemonic} zr with D=${d} Y=${y}`).toBe(want === 0 ? 1 : 0);
        expect(got.ng, `${mnemonic} ng with D=${d} Y=${y}`).toBe(want >= 32768 ? 1 : 0);
      }
    });
  }

  it("hand-picked values: D+1 wraps, -D of 0x8000 stays 0x8000, A-D and D-A are mirror images", () => {
    expect(runComp(alu, "D+1", 0xffff, 123).out).toBe(0);
    expect(runComp(alu, "D+1", 0x7fff, 0).out).toBe(0x8000);
    expect(runComp(alu, "-D", 0x8000, 0).out).toBe(0x8000);
    expect(runComp(alu, "-D", 1, 0).out).toBe(0xffff);
    expect(runComp(alu, "D-A", 3, 10).out).toBe(0xfff9);
    expect(runComp(alu, "A-D", 3, 10).out).toBe(7);
    expect(runComp(alu, "D&A", 0xf0f0, 0xff00).out).toBe(0xf000);
    expect(runComp(alu, "D|A", 0xf0f0, 0x0f00).out).toBe(0xfff0);
    expect(runComp(alu, "!A", 0x00ff, 0x00ff).out).toBe(0xff00);
  });
});

describe("alu: control bits", () => {
  it("every one of the 64 control combinations matches an arithmetic reference ALU", () => {
    const rng = createRng(99);
    const values = [...EDGE_VALUES, ...Array.from({ length: 12 }, () => rng.word())];
    for (let comp6 = 0; comp6 < 64; comp6++) {
      const controls = comp6.toString(2).padStart(6, "0");
      const c = controlBits(comp6);
      for (const x of values) {
        for (const y of values) {
          const got = alu(x, y, c.zx, c.nx, c.zy, c.ny, c.f, c.no).out;
          expect(got, `controls ${controls} x=${x} y=${y}`).toBe(refAlu(x, y, controls));
        }
      }
    }
  });

  it("each control bit alone does what the specification says (hand-computed with x=0x1234, y=0x00FF)", () => {
    const x = 0x1234;
    const y = 0x00ff;
    expect(alu(x, y, 0, 0, 0, 0, 0, 0).out).toBe(0x0034); // f=0: x AND y
    expect(alu(x, y, 0, 0, 0, 0, 1, 0).out).toBe(0x1333); // f=1: x + y
    expect(alu(x, y, 1, 0, 0, 0, 0, 0).out).toBe(0x0000); // zx: x = 0, so 0 AND y
    expect(alu(x, y, 1, 0, 0, 0, 1, 0).out).toBe(0x00ff); // zx with sum: 0 + y
    expect(alu(x, y, 0, 1, 0, 0, 0, 0).out).toBe(0x00cb); // nx: ~x = 0xEDCB, AND y
    expect(alu(x, y, 0, 0, 1, 0, 1, 0).out).toBe(0x1234); // zy with sum: x + 0
    expect(alu(x, y, 0, 0, 0, 1, 0, 0).out).toBe(0x1200); // ny: ~y = 0xFF00, x AND ~y
    expect(alu(x, y, 0, 0, 0, 0, 0, 1).out).toBe(0xffcb); // no: ~(x AND y)
    expect(alu(x, y, 0, 0, 0, 0, 1, 1).out).toBe(0xeccc); // no with sum: ~0x1333
  });

  it("controlBits unpacks the six bits c1..c6 most significant first, for all 64 values", () => {
    for (let comp6 = 0; comp6 < 64; comp6++) {
      const text = comp6.toString(2).padStart(6, "0");
      expect(controlBits(comp6)).toEqual({
        zx: Number(text[0]), nx: Number(text[1]), zy: Number(text[2]),
        ny: Number(text[3]), f: Number(text[4]), no: Number(text[5]),
      });
    }
  });

  it("controlBits ignores everything above the low six bits", () => {
    expect(controlBits(0b1_011111)).toEqual(controlBits(0b011111));
    expect(controlBits(0xffff)).toEqual({ zx: 1, nx: 1, zy: 1, ny: 1, f: 1, no: 1 });
  });

  it("the COMP table control bits equal the spec rows (cross-check of the two sources)", () => {
    for (const row of SPEC_COMP) {
      expect(COMP[row.name], row.name).toBe(parseInt(row.a + row.c, 2));
    }
  });
});

describe("alu: flags, width and wrapping", () => {
  it("zr is 1 exactly for 0 and ng is 1 exactly for values with bit 15 set", () => {
    // out = x AND y with y = 0xffff passes x through (f=0, nothing else set).
    const cases: Array<[number, number, number]> = [
      [0x0000, 1, 0], [0x0001, 0, 0], [0x7fff, 0, 0], [0x8000, 0, 1], [0xffff, 0, 1], [0xfffe, 0, 1],
    ];
    for (const [value, zr, ng] of cases) {
      const result = alu(value, 0xffff, 0, 0, 0, 0, 0, 0);
      expect(result).toEqual({ out: value, zr, ng });
    }
  });

  it("addition wraps at 16 bits and the flags follow the wrapped value", () => {
    expect(alu(0xffff, 1, 0, 0, 0, 0, 1, 0)).toEqual({ out: 0, zr: 1, ng: 0 });
    expect(alu(0x7fff, 1, 0, 0, 0, 0, 1, 0)).toEqual({ out: 0x8000, zr: 0, ng: 1 });
    expect(alu(0x8000, 0x8000, 0, 0, 0, 0, 1, 0)).toEqual({ out: 0, zr: 1, ng: 0 });
  });

  it("inputs are masked to 16 bits (documented behaviour for out-of-range numbers)", () => {
    expect(alu(0x10001, 0x10002, 0, 0, 0, 0, 1, 0).out).toBe(3);
    expect(alu(-1, 0xffff, 0, 0, 0, 0, 0, 0).out).toBe(0xffff); // -1 is read as the word 0xffff
    expect(WORD_MASK).toBe(0xffff);
  });

  it("outputs are always unsigned 16-bit integers", () => {
    const rng = createRng(1234);
    for (let i = 0; i < 2000; i++) {
      const c = controlBits(rng.int(0, 63));
      const out = alu(rng.word(), rng.word(), c.zx, c.nx, c.zy, c.ny, c.f, c.no).out;
      expect(Number.isInteger(out) && out >= 0 && out <= 0xffff).toBe(true);
    }
  });
});

describe("toSigned", () => {
  it("maps the edge values", () => {
    expect(toSigned(0)).toBe(0);
    expect(toSigned(1)).toBe(1);
    expect(toSigned(0x7fff)).toBe(32767);
    expect(toSigned(0x8000)).toBe(-32768);
    expect(toSigned(0xffff)).toBe(-1);
    expect(toSigned(0xfffe)).toBe(-2);
  });

  it("agrees with the arithmetic definition on 2000 random words and masks its input", () => {
    const rng = createRng(31);
    for (let i = 0; i < 2000; i++) {
      const w = rng.word();
      expect(toSigned(w)).toBe(signed16(w));
    }
    expect(toSigned(0x10000 + 5)).toBe(5);
  });
});

describe("alu mutation checks: deliberately wrong ALUs must be caught", () => {
  it("the real ALU has no mismatches (so the harness can be trusted to reach zero)", () => {
    expect(mismatchesAgainstOracle(alu)).toBe(0);
  });

  const mutants: Array<[string, AluFn]> = [
    ["ignores no (never complements the output)", (x, y, zx, nx, zy, ny, f) => alu(x, y, zx, nx, zy, ny, f, 0)],
    ["ignores zy", (x, y, zx, nx, _zy, ny, f, no) => alu(x, y, zx, nx, 0, ny, f, no)],
    ["ignores ny", (x, y, zx, nx, zy, _ny, f, no) => alu(x, y, zx, nx, zy, 0, f, no)],
    ["inverts f (adds when it should AND)", (x, y, zx, nx, zy, ny, f, no) => alu(x, y, zx, nx, zy, ny, f ? 0 : 1, no)],
    ["swaps the operands", (x, y, zx, nx, zy, ny, f, no) => alu(y, x, zx, nx, zy, ny, f, no)],
    ["applies nx before zx", (x, y, zx, nx, zy, ny, f, no) => {
      const flipped = nx ? ~x & 0xffff : x;
      return alu(zx ? 0 : flipped, y, 0, 0, zy, ny, f, no);
    }],
    ["does not wrap addition", (x, y, zx, nx, zy, ny, f, no) => {
      const real = alu(x, y, zx, nx, zy, ny, f, no);
      if (!f || no) return real;
      const a = (nx ? ~(zx ? 0 : x) : zx ? 0 : x) & 0xffff;
      const b = (ny ? ~(zy ? 0 : y) : zy ? 0 : y) & 0xffff;
      const out = a + b; // 17 bits: not masked
      return { out, zr: out === 0 ? 1 : 0, ng: out & 0x8000 ? 1 : 0 };
    }],
    ["sets ng from bit 14 instead of bit 15", (x, y, zx, nx, zy, ny, f, no) => {
      const real = alu(x, y, zx, nx, zy, ny, f, no);
      return { ...real, ng: real.out & 0x4000 ? 1 : 0 };
    }],
    ["zr is 1 for a negative output too", (x, y, zx, nx, zy, ny, f, no) => {
      const real = alu(x, y, zx, nx, zy, ny, f, no);
      return { ...real, zr: real.out === 0 || real.out >= 0x8000 ? 1 : 0 };
    }],
  ];

  for (const [name, impl] of mutants) {
    it(`catches a mutant that ${name}`, () => {
      expect(mismatchesAgainstOracle(impl)).toBeGreaterThan(0);
    });
  }
});
