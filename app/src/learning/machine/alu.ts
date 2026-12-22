// The 16-bit ALU of the Hack-compatible machine (docs/NAND_COURSE_ARCHITECTURE.md section 4).
// Single source of truth: the reference ALU chip (hdl), the CPU emulator and the tests import it.

export const WORD_MASK = 0xffff;

export interface AluControl {
  zx: number; nx: number; zy: number; ny: number; f: number; no: number;
}

export interface AluResult {
  out: number;
  /** 1 when out is zero */
  zr: number;
  /** 1 when out is negative in two's complement (bit 15) */
  ng: number;
}

/**
 * zx: x = 0, nx: x = ~x, zy: y = 0, ny: y = ~y, f: out = f ? x + y : x & y, no: out = ~out.
 * Inputs and output are unsigned 16-bit words; addition wraps.
 */
export function alu(x: number, y: number, zx: number, nx: number, zy: number, ny: number,
  f: number, no: number): AluResult {
  let a = x & WORD_MASK;
  let b = y & WORD_MASK;
  if (zx) a = 0;
  if (nx) a = ~a & WORD_MASK;
  if (zy) b = 0;
  if (ny) b = ~b & WORD_MASK;
  let out = f ? (a + b) & WORD_MASK : a & b;
  if (no) out = ~out & WORD_MASK;
  return { out, zr: out === 0 ? 1 : 0, ng: out & 0x8000 ? 1 : 0 };
}

/** The six control bits c1..c6 (zx nx zy ny f no) packed as a 6-bit number, c1 most significant. */
export function controlBits(comp6: number): AluControl {
  return {
    zx: (comp6 >> 5) & 1, nx: (comp6 >> 4) & 1, zy: (comp6 >> 3) & 1,
    ny: (comp6 >> 2) & 1, f: (comp6 >> 1) & 1, no: comp6 & 1,
  };
}

export function toSigned(word: number): number {
  const value = word & WORD_MASK;
  return value & 0x8000 ? value - 0x10000 : value;
}
