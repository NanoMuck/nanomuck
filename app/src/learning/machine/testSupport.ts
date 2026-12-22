// Test support for the machine modules: hand-written specification tables and independent reference
// models. It imports NOTHING from alu.ts, isa.ts, cpu.ts or assembler.ts on purpose: every function
// here computes with plain arithmetic, string tables and named operations, so a test that compares
// the production code against it is a real cross-check and not a mirror of the same helpers.
// Only tests import this file; the application never does.

/** One row of the computation table: mnemonic, the `a` bit and the six ALU control bits zx nx zy ny f no. */
export interface SpecCompRow {
  name: string;
  a: string;
  c: string;
}

/**
 * The 28 computations, written out from the ALU specification: zx zeroes x, nx complements x, zy
 * zeroes y, ny complements y, f picks x+y (1) or x&y (0), no complements the result. Here x is D and
 * y is A (a = 0) or M (a = 1). Derivation of a few rows (every row is also re-checked against the
 * plain-arithmetic oracles below by the tests):
 *   D+1 = 011111: x = ~D, y = ~0 = -1, sum = -D-1 + -1 = -D-2, no: ~(-D-2) = D+1.
 *   D-A = 010011: x = ~D, y = A, sum = -D-1 + A, no: ~(A-D-1) = D-A.
 *   -1  = 111010: zx, nx: x = ~0 = -1; zy: y = 0; sum = -1 + 0 = -1; no = 0 leaves it.
 */
export const SPEC_COMP: readonly SpecCompRow[] = [
  { name: "0", a: "0", c: "101010" },
  { name: "1", a: "0", c: "111111" },
  { name: "-1", a: "0", c: "111010" },
  { name: "D", a: "0", c: "001100" },
  { name: "A", a: "0", c: "110000" },
  { name: "!D", a: "0", c: "001101" },
  { name: "!A", a: "0", c: "110001" },
  { name: "-D", a: "0", c: "001111" },
  { name: "-A", a: "0", c: "110011" },
  { name: "D+1", a: "0", c: "011111" },
  { name: "A+1", a: "0", c: "110111" },
  { name: "D-1", a: "0", c: "001110" },
  { name: "A-1", a: "0", c: "110010" },
  { name: "D+A", a: "0", c: "000010" },
  { name: "D-A", a: "0", c: "010011" },
  { name: "A-D", a: "0", c: "000111" },
  { name: "D&A", a: "0", c: "000000" },
  { name: "D|A", a: "0", c: "010101" },
  { name: "M", a: "1", c: "110000" },
  { name: "!M", a: "1", c: "110001" },
  { name: "-M", a: "1", c: "110011" },
  { name: "M+1", a: "1", c: "110111" },
  { name: "M-1", a: "1", c: "110010" },
  { name: "D+M", a: "1", c: "000010" },
  { name: "D-M", a: "1", c: "010011" },
  { name: "M-D", a: "1", c: "000111" },
  { name: "D&M", a: "1", c: "000000" },
  { name: "D|M", a: "1", c: "010101" },
];

/** Destination mnemonic -> the bits d1 d2 d3 (A, D, M). */
export const SPEC_DEST: Readonly<Record<string, string>> = {
  "": "000", M: "001", D: "010", MD: "011", A: "100", AM: "101", AD: "110", AMD: "111",
};

/** Jump mnemonic -> the bits j1 j2 j3 (jump when out < 0, out = 0, out > 0). */
export const SPEC_JUMP: Readonly<Record<string, string>> = {
  "": "000", JGT: "001", JEQ: "010", JGE: "011", JLT: "100", JNE: "101", JLE: "110", JMP: "111",
};

/** The 16-bit word (as a number) for `111 a cccccc ddd jjj` built from the spec tables. */
export function specCWord(dest: string, comp: string, jump: string): number {
  const row = SPEC_COMP.find((r) => r.name === comp);
  if (row === undefined) throw new Error(`not a computation: ${comp}`);
  return parseInt(`111${row.a}${row.c}${SPEC_DEST[dest]}${SPEC_JUMP[jump]}`, 2);
}

/** Every valid C-instruction as [text, word]: 28 computations x 8 destinations x 8 jumps. */
export function allSpecCInstructions(): Array<{ dest: string; comp: string; jump: string; text: string; word: number }> {
  const result: Array<{ dest: string; comp: string; jump: string; text: string; word: number }> = [];
  for (const row of SPEC_COMP) {
    for (const dest of Object.keys(SPEC_DEST)) {
      for (const jump of Object.keys(SPEC_JUMP)) {
        const text = `${dest === "" ? "" : `${dest}=`}${row.name}${jump === "" ? "" : `;${jump}`}`;
        result.push({ dest, comp: row.name, jump, text, word: specCWord(dest, row.name, jump) });
      }
    }
  }
  return result;
}

// ---- Plain-arithmetic helpers (no bit tricks shared with the production code) --------------------

/** Bitwise AND of two 16-bit values, one bit at a time. */
export function and16(x: number, y: number): number {
  let result = 0;
  for (let bit = 0; bit < 16; bit++) {
    const weight = 2 ** bit;
    if (Math.floor(x / weight) % 2 === 1 && Math.floor(y / weight) % 2 === 1) result += weight;
  }
  return result;
}

/** Bitwise OR of two 16-bit values, one bit at a time. */
export function or16(x: number, y: number): number {
  let result = 0;
  for (let bit = 0; bit < 16; bit++) {
    const weight = 2 ** bit;
    if (Math.floor(x / weight) % 2 === 1 || Math.floor(y / weight) % 2 === 1) result += weight;
  }
  return result;
}

/** Two's complement reading of a 16-bit value. */
export function signed16(value: number): number {
  return value >= 32768 ? value - 65536 : value;
}

/**
 * Reference ALU written from the specification with arithmetic only. `controls` is the six control
 * bits as a string, for example "011111" for D+1. Returns the 16-bit output.
 */
export function refAlu(x: number, y: number, controls: string): number {
  let a = x;
  let b = y;
  if (controls[0] === "1") a = 0;
  if (controls[1] === "1") a = 65535 - a;
  if (controls[2] === "1") b = 0;
  if (controls[3] === "1") b = 65535 - b;
  let out = controls[4] === "1" ? (a + b) % 65536 : and16(a, b);
  if (controls[5] === "1") out = 65535 - out;
  return out;
}

/**
 * What each computation means, by name, in plain JavaScript arithmetic. `d` is the D register and
 * `y` is A (for the names that mention A) or M (for the names that mention M).
 */
export function compOracle(name: string, d: number, y: number): number {
  switch (name.replace(/M/g, "A")) {
    case "0": return 0;
    case "1": return 1;
    case "-1": return 65535;
    case "D": return d;
    case "A": return y;
    case "!D": return 65535 - d;
    case "!A": return 65535 - y;
    case "-D": return (65536 - d) % 65536;
    case "-A": return (65536 - y) % 65536;
    case "D+1": return (d + 1) % 65536;
    case "A+1": return (y + 1) % 65536;
    case "D-1": return (d + 65535) % 65536;
    case "A-1": return (y + 65535) % 65536;
    case "D+A": return (d + y) % 65536;
    case "D-A": return (d - y + 65536) % 65536;
    case "A-D": return (y - d + 65536) % 65536;
    case "D&A": return and16(d, y);
    case "D|A": return or16(d, y);
    default: throw new Error(`no oracle for ${name}`);
  }
}

/** Whether a jump mnemonic fires for an ALU output, by name and signed comparison. */
export function jumpOracle(jump: string, out: number): boolean {
  const s = signed16(out);
  switch (jump) {
    case "": return false;
    case "JGT": return s > 0;
    case "JEQ": return s === 0;
    case "JGE": return s >= 0;
    case "JLT": return s < 0;
    case "JNE": return s !== 0;
    case "JLE": return s <= 0;
    case "JMP": return true;
    default: throw new Error(`no oracle for ${jump}`);
  }
}

// ---- Reference interpreter ----------------------------------------------------------------------

export interface RefState {
  a: number;
  d: number;
  pc: number;
}

export interface RefOutcome {
  next: RefState;
  /** The memory write the instruction performs, if any (address = the OLD A, low 15 bits). */
  write?: { address: number; value: number };
  /** The ALU output of a C-instruction. */
  out?: number;
  jumped: boolean;
}

export type RefDecoded =
  | { kind: "A"; value: number }
  | { kind: "C"; comp: string; dest: string; jump: string }
  | { kind: "invalid" };

/** Decodes a word by slicing its 16-character binary text and looking the fields up in the spec tables. */
export function refDecode(word: number): RefDecoded {
  const text = word.toString(2).padStart(16, "0");
  if (text[0] === "0") return { kind: "A", value: word };
  const row = SPEC_COMP.find((r) => r.a === text[3] && r.c === text.slice(4, 10));
  const dest = Object.keys(SPEC_DEST).find((name) => SPEC_DEST[name] === text.slice(10, 13));
  const jump = Object.keys(SPEC_JUMP).find((name) => SPEC_JUMP[name] === text.slice(13, 16));
  if (text.slice(0, 3) !== "111" || row === undefined || dest === undefined || jump === undefined) return { kind: "invalid" };
  return { kind: "C", comp: row.name, dest, jump };
}

/**
 * One instruction, from the specification: ALU inputs are the registers before the instruction;
 * M is read and written at the old A; the jump target is the old A; reset forces pc to 0.
 * `readM` supplies RAM[address]. Throws for a word that is not a valid instruction.
 */
export function refStep(state: RefState, word: number, readM: (address: number) => number, reset = false): RefOutcome {
  const decoded = refDecode(word);
  if (decoded.kind === "invalid") throw new Error(`not a valid instruction: ${word.toString(2)}`);
  if (decoded.kind === "A") {
    return { next: { a: decoded.value, d: state.d, pc: reset ? 0 : (state.pc + 1) % 32768 }, jumped: false };
  }
  const oldA = state.a;
  const y = decoded.comp.includes("M") ? readM(oldA % 32768) : oldA;
  const out = compOracle(decoded.comp, state.d, y);
  const jump = jumpOracle(decoded.jump, out);
  const next: RefState = {
    a: decoded.dest.includes("A") ? out : state.a,
    d: decoded.dest.includes("D") ? out : state.d,
    pc: reset ? 0 : jump ? oldA % 32768 : (state.pc + 1) % 32768,
  };
  const outcome: RefOutcome = { next, out, jumped: jump && !reset };
  if (decoded.dest.includes("M")) outcome.write = { address: oldA % 32768, value: out };
  return outcome;
}

/** 16-character binary text of a word. */
export function bin16(word: number): string {
  return word.toString(2).padStart(16, "0");
}
