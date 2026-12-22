// Instruction encoding of the Hack-compatible 16-bit machine (docs/NAND_COURSE_ARCHITECTURE.md
// section 4). A-instruction: 0vvvvvvvvvvvvvvv. C-instruction: 111accccccdddjjj.

export type Instruction =
  | { kind: "A"; value: number }
  | { kind: "C"; a: number; comp: number; dest: number; jump: number };

/** Mnemonic -> 7 bits `a c1..c6`. Canonical spellings only; the assembler may accept more. */
export const COMP: Readonly<Record<string, number>> = {
  "0": 0b0101010, "1": 0b0111111, "-1": 0b0111010,
  D: 0b0001100, A: 0b0110000, "!D": 0b0001101, "!A": 0b0110001,
  "-D": 0b0001111, "-A": 0b0110011, "D+1": 0b0011111, "A+1": 0b0110111,
  "D-1": 0b0001110, "A-1": 0b0110010, "D+A": 0b0000010, "D-A": 0b0010011,
  "A-D": 0b0000111, "D&A": 0b0000000, "D|A": 0b0010101,
  M: 0b1110000, "!M": 0b1110001, "-M": 0b1110011, "M+1": 0b1110111,
  "M-1": 0b1110010, "D+M": 0b1000010, "D-M": 0b1010011, "M-D": 0b1000111,
  "D&M": 0b1000000, "D|M": 0b1010101,
};

/** Destination mnemonic -> 3 bits `d1 d2 d3` = A D M (the empty string means no destination). */
export const DEST: Readonly<Record<string, number>> = {
  "": 0b000, M: 0b001, D: 0b010, MD: 0b011, A: 0b100, AM: 0b101, AD: 0b110, AMD: 0b111,
};

/** Jump mnemonic -> 3 bits `j1 j2 j3` = out<0, out=0, out>0 (the empty string means no jump). */
export const JUMP: Readonly<Record<string, number>> = {
  "": 0b000, JGT: 0b001, JEQ: 0b010, JGE: 0b011, JLT: 0b100, JNE: 0b101, JLE: 0b110, JMP: 0b111,
};

export function decode(word: number): Instruction {
  const w = word & 0xffff;
  if ((w & 0x8000) === 0) return { kind: "A", value: w };
  return { kind: "C", a: (w >> 12) & 1, comp: (w >> 6) & 0x3f, dest: (w >> 3) & 7, jump: w & 7 };
}

export function encodeA(value: number): number {
  if (!Number.isInteger(value) || value < 0 || value > 0x7fff) {
    throw new RangeError(`A-instruction value ${value} is outside 0..32767`);
  }
  return value;
}

export function encodeC(a: number, comp6: number, dest: number, jump: number): number {
  return 0xe000 | ((a & 1) << 12) | ((comp6 & 0x3f) << 6) | ((dest & 7) << 3) | (jump & 7);
}

export function toBinary(word: number): string {
  return (word & 0xffff).toString(2).padStart(16, "0");
}

export function fromBinary(text: string): number {
  if (!/^[01]{16}$/.test(text)) throw new RangeError(`"${text}" is not a 16-bit binary word`);
  return parseInt(text, 2);
}

// ---------------------------------------------------------------------------------------------
// Additions for the emulator, assembler and tests. Everything above is unchanged.
// ---------------------------------------------------------------------------------------------

/** Largest value an A-instruction can hold: bit 15 is the instruction-type bit, 15 bits remain. */
export const A_VALUE_MAX = 0x7fff;

/** Words in the instruction ROM. The program counter is 15 bits wide, so it addresses exactly this many. */
export const ROM_WORDS = 32768;

/** The program counter is 15 bits wide and wraps from ROM_WORDS - 1 back to 0. */
export const PC_MASK = 0x7fff;

function invert(table: Readonly<Record<string, number>>): ReadonlyMap<number, string> {
  const result = new Map<number, string>();
  for (const [name, bits] of Object.entries(table)) result.set(bits, name);
  return result;
}

const COMP_NAMES = invert(COMP);
const DEST_NAMES = invert(DEST);
const JUMP_NAMES = invert(JUMP);

/** The 28 canonical computation mnemonics, in table order. */
export const COMP_MNEMONICS: readonly string[] = Object.keys(COMP);

/** Canonical mnemonic for the seven bits `a c1..c6`, or undefined when those bits are not one of the 28 computations. */
export function compMnemonic(a: number, comp6: number): string | undefined {
  return COMP_NAMES.get(((a & 1) << 6) | (comp6 & 0x3f));
}

/** Canonical destination mnemonic for the bits `d1 d2 d3` (A D M); the empty string means no destination. */
export function destMnemonic(dest: number): string {
  return DEST_NAMES.get(dest & 7) ?? "";
}

/** Canonical jump mnemonic for the bits `j1 j2 j3`; the empty string means no jump. */
export function jumpMnemonic(jump: number): string {
  return JUMP_NAMES.get(jump & 7) ?? "";
}

/**
 * True for every word the assembler can produce: any A-instruction, and a C-instruction whose
 * three high bits are 111 and whose seven computation bits are one of the 28 listed computations.
 * (The CPU still executes other words with bit 15 set, exactly as the hardware would, but they
 * are not valid Hack instructions: the emulator reports them as faults.)
 */
export function isValidInstruction(word: number): boolean {
  const w = word & 0xffff;
  if ((w & 0x8000) === 0) return true;
  return (w & 0xe000) === 0xe000 && COMP_NAMES.has((w >> 6) & 0x7f);
}

/**
 * Canonical assembly text of a word: `@value` for an A-instruction, `dest=comp;jump` (leaving out an
 * empty dest or jump) for a valid C-instruction. Any other word with bit 15 set is reported as
 * `invalid <16 binary digits>`; that text is deliberately not assembly. For every valid word,
 * `assemble(disassemble(word))` gives the word back.
 */
export function disassemble(word: number): string {
  const w = word & 0xffff;
  if ((w & 0x8000) === 0) return `@${w}`;
  const comp = (w & 0xe000) === 0xe000 ? COMP_NAMES.get((w >> 6) & 0x7f) : undefined;
  if (comp === undefined) return `invalid ${toBinary(w)}`;
  const dest = DEST_NAMES.get((w >> 3) & 7) ?? "";
  const jump = JUMP_NAMES.get(w & 7) ?? "";
  return `${dest === "" ? "" : `${dest}=`}${comp}${jump === "" ? "" : `;${jump}`}`;
}
