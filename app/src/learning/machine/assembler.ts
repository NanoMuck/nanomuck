// Reference assembler of the Hack-compatible machine (docs/NAND_COURSE_ARCHITECTURE.md section 4).
//
// Syntax (one statement per line):
//   // comment                      anything from // to the end of the line is ignored; blank lines too
//   (LABEL)                         names the address of the NEXT instruction; takes no address itself
//   @value | @symbol                A-instruction: value 0..32767, or a predefined symbol, label or variable
//   dest=comp;jump                  C-instruction; `dest=` and `;jump` are each optional
// Whitespace is free between tokens (`D = D + M ; JGT` is fine) but not inside a name or number.
// Symbols may use letters, digits and _ . $ : and must not start with a digit; they are case-sensitive.
// Predefined: R0..R15 = 0..15, SP LCL ARG THIS THAT = 0..4, SCREEN = 16384, KBD = 24576.
// Any other symbol that is not a label is a variable: addresses from 16 up, in order of first use.
//
// Two passes: the first parses every line, assigns ROM addresses and collects labels; the second
// resolves symbols and allocates variables. Every problem is reported with a line, a column and a
// hint; errors stop the output (words/binary stay empty), warnings do not.
//
// Spellings: the canonical mnemonics are exactly those of isa.ts. Two unambiguous variants are
// also accepted but produce a WARNING, because the course tools only accept the canonical form:
// commutative operand order (A+D, M+D, A&D, M&D, A|D, M|D, 1+D, 1+A, 1+M) and destination letters
// in another order (DM, MA, DA, ADM, ...). Case is never folded: `d=m` is an error with a hint.

import type { Diagnostic } from "../hdl/types";
import { A_VALUE_MAX, COMP, DEST, JUMP, ROM_WORDS, encodeC } from "./isa";

export { disassemble } from "./isa";

export type AsmDiagnostic = Diagnostic;

export interface ListingEntry {
  /** 1-based source line. */
  line: number;
  /** ROM address of the instruction. */
  address: number;
  /** The instruction as written (comment removed, outer whitespace trimmed). */
  text: string;
  word: number;
}

export type SymbolKind = "predefined" | "label" | "variable";

export interface AsmSymbol {
  name: string;
  value: number;
  kind: SymbolKind;
  /** Line of the label definition, or of the first use of a variable. */
  line?: number;
}

export interface AssemblyResult {
  /** True when there is no error (warnings are allowed). */
  ok: boolean;
  /** One 16-bit word per instruction; empty unless `ok`. */
  words: number[];
  /** The words as 16-character binary lines (the .hack format); empty unless `ok`. */
  binary: string[];
  /** Every symbol the program can use: predefined, then labels, then variables. */
  symbols: Record<string, number>;
  /** The same symbols in order, with their kind and line. */
  symbolTable: AsmSymbol[];
  /** One entry per instruction that assembled (kept even when other lines have errors). */
  listing: ListingEntry[];
  diagnostics: AsmDiagnostic[];
}

export const PREDEFINED_SYMBOLS: Readonly<Record<string, number>> = Object.freeze({
  R0: 0, R1: 1, R2: 2, R3: 3, R4: 4, R5: 5, R6: 6, R7: 7, R8: 8, R9: 9, R10: 10, R11: 11, R12: 12, R13: 13, R14: 14, R15: 15,
  SP: 0, LCL: 1, ARG: 2, THIS: 3, THAT: 4, SCREEN: 16384, KBD: 24576,
});

/** First RAM address given to a variable. */
export const FIRST_VARIABLE_ADDRESS = 16;
/** Variables must stay below the screen. */
const LAST_VARIABLE_ADDRESS = 16383;
const MAX_DIAGNOSTICS = 100;
const MAX_SOURCE_CHARS = 4_000_000;

/** Commutative spellings that are accepted with a warning -> the canonical spelling. */
const COMP_ALIASES: Readonly<Record<string, string>> = {
  "A+D": "D+A", "M+D": "D+M", "A&D": "D&A", "M&D": "D&M", "A|D": "D|A", "M|D": "D|M",
  "1+D": "D+1", "1+A": "A+1", "1+M": "M+1",
};

/** Destination letters in the canonical order of the DEST table (A before M before D). */
const DEST_LETTER_ORDER = "AMD";

const COMP_CHOICES = [...Object.keys(COMP), ...Object.keys(COMP_ALIASES)];
const JUMP_CHOICES = Object.keys(JUMP).filter((name) => name !== "");

const WORD_CHAR = /[A-Za-z0-9_.$:]/;
const PUNCTUATION = "@()=;+-&|!";

interface Token {
  text: string;
  /** 1-based column of the first character. */
  col: number;
  /** A run of name/number characters (as opposed to one punctuation character). */
  word: boolean;
  spaceBefore: boolean;
}

interface LexError {
  message: string;
  col: number;
  hint: string;
}

function lex(line: string): { tokens: Token[]; error?: LexError } {
  const tokens: Token[] = [];
  let space = false;
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (ch === "/" && line[i + 1] === "/") break;
    if (/\s/.test(ch)) {
      space = true;
      i++;
      continue;
    }
    if (WORD_CHAR.test(ch)) {
      let j = i + 1;
      while (j < line.length && WORD_CHAR.test(line[j])) j++;
      tokens.push({ text: line.slice(i, j), col: i + 1, word: true, spaceBefore: space });
      i = j;
      space = false;
      continue;
    }
    if (PUNCTUATION.includes(ch)) {
      tokens.push({ text: ch, col: i + 1, word: false, spaceBefore: space });
      i++;
      space = false;
      continue;
    }
    const shown = String.fromCodePoint(line.codePointAt(i) ?? 0xfffd);
    if (ch === "/") {
      return { tokens, error: { message: "A single `/` is not part of Hack assembly.", col: i + 1, hint: "Comments start with two slashes: // like this." } };
    }
    return {
      tokens,
      error: {
        message: `Unexpected character \`${shown}\`.`,
        col: i + 1,
        hint: "Hack assembly uses letters, digits and the characters @ ( ) = ; + - & | ! _ . $ :  Comments start with //.",
      },
    };
  }
  return { tokens };
}

function levenshtein(a: string, b: string): number {
  const row: number[] = [];
  for (let j = 0; j <= b.length; j++) row.push(j);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return row[b.length];
}

function commonPrefixLength(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
}

/**
 * The closest candidate within two edits (and fewer edits than the text has characters), else
 * undefined. Among equally close candidates the one sharing the longest prefix with the text wins,
 * then the earlier one: `JNEQ` suggests `JNE`, not `JEQ`.
 */
function nearest(text: string, candidates: readonly string[]): string | undefined {
  let best: string | undefined;
  let bestDistance = Math.min(3, text.length);
  let bestPrefix = -1;
  for (const candidate of candidates) {
    const distance = levenshtein(text, candidate);
    const prefix = commonPrefixLength(text, candidate);
    if (distance < bestDistance || (distance === bestDistance && best !== undefined && prefix > bestPrefix)) {
      best = candidate;
      bestDistance = distance;
      bestPrefix = prefix;
    }
  }
  return best;
}

interface Problem {
  message: string;
  hint: string;
}

/** Plain-English explanation for a computation the ALU cannot do. */
function explainUnknownComputation(text: string): Problem {
  const lead = `\`${text}\` is not a computation the Hack ALU can do.`;
  const table = "The computations are 0, 1, -1, D, A, !D, !A, -D, -A, D+1, A+1, D-1, A-1, D+A, D-A, A-D, D&A, D|A, and the same ten with M in place of A.";
  if (Object.hasOwn(JUMP, text) && text !== "") {
    return { message: `\`${text}\` is a jump, not a computation.`, hint: "A jump goes after a semicolon: `0;JMP` always jumps, `D;JGT` jumps when D is greater than 0." };
  }
  if (Object.hasOwn(DEST, text) && text !== "") {
    return { message: `\`${text}\` is a destination, not a computation.`, hint: "A destination goes before the `=`, as in `AM=M+1`." };
  }
  if (text.includes("@")) {
    return { message: lead, hint: "`@` starts an A-instruction and needs a line of its own. To use a number: write `@5` on one line, then `D=A` on the next." };
  }
  if (/^-?\d+$/.test(text)) {
    return { message: `\`${text}\` cannot be computed directly: the ALU can only produce the constants 0, 1 and -1.`, hint: `Load other numbers through A: write \`@${text.replace(/^-/, "")}\` then \`D=A\`${text.startsWith("-") ? " then `D=-D`" : ""}.` };
  }
  if (/^[AM][-+&|][AM]$/.test(text) && text[0] !== text[2]) {
    return { message: `\`${text}\` mixes A and M, which the ALU cannot do.`, hint: "The ALU combines D with either A or M, never A with M. Copy one of them into D first (for example D=M), then use D+A." };
  }
  if (/^([ADM])[-+&|]\1$/.test(text)) {
    return { message: `\`${text}\` uses ${text[0]} twice, which the ALU cannot do.`, hint: `No instruction combines ${text[0]} with itself. To double a value, save it and add it back: for example D=A then D=D+A.` };
  }
  const upper = text.toUpperCase();
  if (upper !== text && (Object.hasOwn(COMP, upper) || Object.hasOwn(COMP_ALIASES, upper))) {
    return { message: `\`${text}\` is not a computation: Hack assembly is case-sensitive.`, hint: `Write it in capitals: \`${upper}\`.` };
  }
  if (/^0-[ADM]$/.test(text)) {
    return { message: lead, hint: `To negate, write \`-${text[2]}\` instead of \`0-${text[2]}\`.` };
  }
  const suggestion = nearest(text, COMP_CHOICES);
  return { message: lead, hint: suggestion === undefined ? table : `Did you mean \`${suggestion}\`? ${table}` };
}

function explainUnknownJump(text: string): Problem {
  const table = "The jumps are JGT (>0), JEQ (=0), JGE (>=0), JLT (<0), JNE (!=0), JLE (<=0) and JMP (always).";
  if (Object.hasOwn(COMP, text)) {
    return { message: `\`${text}\` is a computation, not a jump.`, hint: `A jump name goes after the semicolon, for example \`${text};JGT\`. ${table}` };
  }
  const upper = text.toUpperCase();
  if (upper !== text && Object.hasOwn(JUMP, upper)) {
    return { message: `\`${text}\` is not a jump: Hack assembly is case-sensitive.`, hint: `Write it in capitals: \`${upper}\`.` };
  }
  const suggestion = nearest(text, JUMP_CHOICES);
  return {
    message: `\`${text}\` is not a jump.`,
    hint: suggestion === undefined ? table : `Did you mean \`${suggestion}\`? ${table}`,
  };
}

function explainUnknownDestination(text: string): Problem {
  const table = "A destination is any of M, D, MD, A, AM, AD or AMD: where the result is stored.";
  const upper = text.toUpperCase();
  if (upper !== text && /^[ADM]+$/.test(upper)) {
    return { message: `\`${text}\` is not a destination: Hack assembly is case-sensitive.`, hint: `Write it in capitals: \`${upper}\`.` };
  }
  if (Object.hasOwn(COMP, text)) {
    return { message: `\`${text}\` is not a destination: it is a computation.`, hint: `The destination goes before the \`=\` and the computation after it. ${table}` };
  }
  return { message: `\`${text}\` is not a destination.`, hint: table };
}

/** Collects problems with a cap so a hopeless file cannot flood the reader. */
class Reporter {
  readonly diagnostics: AsmDiagnostic[] = [];
  errorCount = 0;
  private truncated = false;

  error(line: number, column: number, problem: Problem): void {
    this.errorCount++;
    this.add({ severity: "error", message: problem.message, line, column, hint: problem.hint });
  }

  warning(line: number, column: number, problem: Problem): void {
    this.add({ severity: "warning", message: problem.message, line, column, hint: problem.hint });
  }

  private add(diagnostic: AsmDiagnostic): void {
    if (this.diagnostics.length < MAX_DIAGNOSTICS) {
      this.diagnostics.push(diagnostic);
    } else if (!this.truncated) {
      this.truncated = true;
      this.diagnostics.push({
        severity: "warning", line: 0, column: 0,
        message: `More than ${MAX_DIAGNOSTICS} problems were found; the rest are not listed.`,
        hint: "Fix the first ones and assemble again.",
      });
    }
  }
}

interface AsmInstruction {
  line: number;
  text: string;
  address: number;
  /** Known after parsing for a C-instruction and for an A-instruction with a number. */
  word?: number;
  /** An A-instruction whose symbol still has to be resolved. */
  symbol?: string;
  symbolCol?: number;
  /** A C-instruction that jumps (some j bit is set). */
  jumps: boolean;
}

interface LabelInfo {
  address: number;
  line: number;
}

const WORD_TEXT = /^[0-9]+$/;

function parseLabel(tokens: Token[], line: number, address: number, labels: Map<string, LabelInfo>, reporter: Reporter): void {
  const open = tokens[0];
  const nameToken = tokens[1];
  if (nameToken === undefined || !nameToken.word) {
    reporter.error(line, nameToken?.col ?? open.col + 1, {
      message: "A label needs a name after `(`.",
      hint: "Write the label as (NAME), with the name between the parentheses.",
    });
    return;
  }
  const closeToken = tokens[2];
  if (closeToken !== undefined && closeToken.word && closeToken.spaceBefore) {
    reporter.error(line, closeToken.col, {
      message: `A label name cannot contain spaces: \`${nameToken.text} ${closeToken.text}\`.`,
      hint: "Use underscores or dots instead, for example (MY_LABEL).",
    });
    return;
  }
  if (closeToken === undefined || closeToken.text !== ")") {
    reporter.error(line, closeToken?.col ?? nameToken.col + nameToken.text.length, {
      message: `The label \`${nameToken.text}\` is missing its closing parenthesis.`,
      hint: "Write the label as (NAME), with both parentheses.",
    });
    return;
  }
  if (tokens.length > 3) {
    reporter.error(line, tokens[3].col, {
      message: `Unexpected text after the label (${nameToken.text}).`,
      hint: "A label stands alone on its line. Put the instruction on the next line.",
    });
  }
  const name = nameToken.text;
  if (/^[0-9]/.test(name)) {
    reporter.error(line, nameToken.col, {
      message: `\`${name}\` is not a valid label name: a name cannot start with a digit.`,
      hint: "Start the name with a letter or one of _ . $ :",
    });
    return;
  }
  if (Object.hasOwn(PREDEFINED_SYMBOLS, name)) {
    reporter.error(line, nameToken.col, {
      message: `\`${name}\` is a predefined symbol and cannot be used as a label.`,
      hint: "Pick another name. Predefined: R0..R15, SP, LCL, ARG, THIS, THAT, SCREEN, KBD.",
    });
    return;
  }
  const existing = labels.get(name);
  if (existing !== undefined) {
    reporter.error(line, nameToken.col, {
      message: `The label \`${name}\` is already defined on line ${existing.line}.`,
      hint: "Each label name can be defined once. Rename one of them.",
    });
    return;
  }
  labels.set(name, { address, line });
}

/** Parses `@...`; returns the instruction, or undefined (after reporting) when the line is not usable. */
function parseAInstruction(tokens: Token[], line: number, text: string, address: number, reporter: Reporter): AsmInstruction | undefined {
  const at = tokens[0];
  const operand = tokens[1];
  if (operand === undefined) {
    reporter.error(line, at.col, {
      message: "`@` needs a number or a name after it.",
      hint: "Write @17 to load the number 17, or @name to use a label, a variable or a predefined symbol.",
    });
    return undefined;
  }
  if (!operand.word) {
    if (operand.text === "-") {
      reporter.error(line, operand.col, {
        message: "An A-instruction cannot be negative.",
        hint: "It holds 0 to 32767. To get a negative number such as -5, write `@5` then `D=-A`.",
      });
    } else {
      reporter.error(line, operand.col, {
        message: `Expected a number or a name after \`@\`, found \`${operand.text}\`.`,
        hint: "Write @17 to load the number 17, or @name for a label or variable.",
      });
    }
    return undefined;
  }
  if (tokens.length > 2) {
    const extra = tokens[2];
    reporter.error(line, extra.col, extra.word && extra.spaceBefore
      ? {
        message: `A symbol or number cannot contain spaces: \`${operand.text} ${extra.text}\`.`,
        hint: "Use underscores or dots inside a name, for example @my_var.",
      }
      : {
        message: `Unexpected \`${extra.text}\` after \`@${operand.text}\`.`,
        hint: "An A-instruction is just @ and a number or a name, on its own line.",
      });
    return undefined;
  }
  const name = operand.text;
  if (WORD_TEXT.test(name)) {
    const value = Number(name);
    if (value > A_VALUE_MAX) {
      reporter.error(line, operand.col, {
        message: `\`@${name.length > 12 ? `${name.slice(0, 12)}...` : name}\` is too large: an A-instruction holds 0 to ${A_VALUE_MAX}.`,
        hint: "Bit 15 of an A-instruction is always 0. Build larger values from smaller ones: load a number with D=A, then add.",
      });
      return undefined;
    }
    return { line, text, address, word: value, jumps: false };
  }
  if (/^[0-9]/.test(name)) {
    reporter.error(line, operand.col, {
      message: `\`${name}\` is not a valid number or symbol: a symbol cannot start with a digit.`,
      hint: "Numbers are plain decimal digits (@17). Symbols start with a letter or one of _ . $ :",
    });
    return undefined;
  }
  return { line, text, address, symbol: name, symbolCol: operand.col, jumps: false };
}

function parseDestination(group: Token[], line: number, reporter: Reporter): number | undefined {
  if (group.length !== 1 || !group[0].word) {
    const shown = group.map((t) => t.text).join(" ");
    reporter.error(line, group[0].col, {
      message: `\`${shown}\` is not a destination.`,
      hint: "A destination is any of M, D, MD, A, AM, AD or AMD, written before the `=`.",
    });
    return undefined;
  }
  const token = group[0];
  const text = token.text;
  if (!/^[ADM]+$/.test(text)) {
    const problem = explainUnknownDestination(text);
    reporter.error(line, token.col, problem);
    return undefined;
  }
  const letters = new Set(text);
  if (letters.size !== text.length) {
    const repeated = [...letters].find((letter) => text.split(letter).length > 2) ?? text[0];
    reporter.error(line, token.col, {
      message: `The destination \`${text}\` names ${repeated} more than once.`,
      hint: "Name each place once: M, D, MD, A, AM, AD or AMD.",
    });
    return undefined;
  }
  const canonical = [...DEST_LETTER_ORDER].filter((letter) => letters.has(letter)).join("");
  if (canonical !== text) {
    reporter.warning(line, token.col, {
      message: `The destination \`${text}\` was read as \`${canonical}\`.`,
      hint: `The course tools only accept the spelling \`${canonical}\`; write it that way to stay compatible.`,
    });
  }
  return DEST[canonical];
}

function parseComputation(group: Token[], line: number, reporter: Reporter): number | undefined {
  const col = group[0].col;
  for (let i = 1; i < group.length; i++) {
    if (group[i].word && group[i - 1].word) {
      const second = group[i].text;
      reporter.error(line, group[i].col, Object.hasOwn(JUMP, second) && second !== ""
        ? {
          message: `\`${group[i - 1].text} ${second}\`: a jump needs a semicolon before it.`,
          hint: `Write the computation, then ;${second}, for example 0;${second}.`,
        }
        : {
          message: `Missing operator between \`${group[i - 1].text}\` and \`${second}\`.`,
          hint: "A computation is one of the forms in the table, such as D+M or A-1. Operands are joined by +, -, & or |.",
        });
      return undefined;
    }
  }
  const text = group.map((t) => t.text).join("");
  if (Object.hasOwn(COMP, text)) return COMP[text];
  if (Object.hasOwn(COMP_ALIASES, text)) {
    const canonical = COMP_ALIASES[text];
    reporter.warning(line, col, {
      message: `\`${text}\` was read as \`${canonical}\`.`,
      hint: `The course tools only accept \`${canonical}\`; write it that way to stay compatible.`,
    });
    return COMP[canonical];
  }
  reporter.error(line, col, explainUnknownComputation(text));
  return undefined;
}

function parseJump(group: Token[], line: number, reporter: Reporter): number | undefined {
  if (group.length !== 1 || !group[0].word) {
    const shown = group.map((t) => t.text).join(" ");
    reporter.error(line, group[0].col, {
      message: `\`${shown}\` is not a jump.`,
      hint: "The jumps are JGT (>0), JEQ (=0), JGE (>=0), JLT (<0), JNE (!=0), JLE (<=0) and JMP (always).",
    });
    return undefined;
  }
  const text = group[0].text;
  if (Object.hasOwn(JUMP, text) && text !== "") return JUMP[text];
  reporter.error(line, group[0].col, explainUnknownJump(text));
  return undefined;
}

/** Parses `dest=comp;jump`; returns the instruction, or undefined (after reporting) when any part is bad. */
function parseCInstruction(tokens: Token[], line: number, text: string, address: number, reporter: Reporter): AsmInstruction | undefined {
  let eq = -1;
  let semi = -1;
  let structureOk = true;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.text === "=") {
      if (eq >= 0) {
        reporter.error(line, token.col, { message: "A second `=` in one instruction.", hint: "An instruction has at most one `=`: dest=comp;jump." });
        structureOk = false;
      } else if (semi >= 0) {
        reporter.error(line, token.col, { message: "The `=` must come before the `;`.", hint: "The order is dest=comp;jump." });
        structureOk = false;
      } else {
        eq = i;
      }
    } else if (token.text === ";") {
      if (semi >= 0) {
        reporter.error(line, token.col, { message: "A second `;` in one instruction.", hint: "An instruction has at most one `;`: dest=comp;jump." });
        structureOk = false;
      } else {
        semi = i;
      }
    }
  }
  if (!structureOk) return undefined;

  const destGroup = eq >= 0 ? tokens.slice(0, eq) : [];
  const compStart = eq >= 0 ? eq + 1 : 0;
  const compGroup = tokens.slice(compStart, semi >= 0 ? semi : tokens.length);
  const jumpGroup = semi >= 0 ? tokens.slice(semi + 1) : [];

  let ok = true;
  if (eq >= 0 && destGroup.length === 0) {
    reporter.error(line, tokens[eq].col, { message: "Nothing before the `=`.", hint: "Write the destination before `=` (for example D=D+1), or leave out the `=`." });
    ok = false;
  }
  if (compGroup.length === 0) {
    const anchor = tokens[semi >= 0 ? semi : eq >= 0 ? eq : 0];
    reporter.error(line, anchor.col + (semi < 0 && eq >= 0 ? 1 : 0), semi >= 0
      ? { message: "A jump needs a computation before the `;`.", hint: "`0;JMP` jumps always; `D;JGT` jumps when D is greater than 0." }
      : { message: "Nothing to compute after the `=`.", hint: "Write a computation after the `=`, for example D=D+1." });
    ok = false;
  }
  if (semi >= 0 && jumpGroup.length === 0) {
    reporter.error(line, tokens[semi].col + 1, { message: "A jump is missing after the `;`.", hint: "Write one of JGT, JEQ, JGE, JLT, JNE, JLE or JMP." });
    ok = false;
  }

  const dest = destGroup.length > 0 ? parseDestination(destGroup, line, reporter) : 0;
  const comp = compGroup.length > 0 ? parseComputation(compGroup, line, reporter) : undefined;
  const jump = jumpGroup.length > 0 ? parseJump(jumpGroup, line, reporter) : 0;
  if (!ok || dest === undefined || comp === undefined || jump === undefined) return undefined;
  return { line, text, address, word: encodeC(comp >> 6, comp & 0x3f, dest, jump), jumps: jump !== 0 };
}

/**
 * Assembles Hack assembly text. Never throws; problems come back as diagnostics. `words` and
 * `binary` are filled only when there is no error, so a broken program cannot be run by accident.
 */
export function assemble(source: string): AssemblyResult {
  const reporter = new Reporter();
  const labels = new Map<string, LabelInfo>();
  const instructions: AsmInstruction[] = [];

  const finish = (words: number[], variables: Map<string, LabelInfo>): AssemblyResult => {
    const symbols: Record<string, number> = Object.create(null) as Record<string, number>;
    const symbolTable: AsmSymbol[] = [];
    for (const [name, value] of Object.entries(PREDEFINED_SYMBOLS)) {
      symbols[name] = value;
      symbolTable.push({ name, value, kind: "predefined" });
    }
    for (const [name, info] of labels) {
      symbols[name] = info.address;
      symbolTable.push({ name, value: info.address, kind: "label", line: info.line });
    }
    for (const [name, info] of variables) {
      symbols[name] = info.address;
      symbolTable.push({ name, value: info.address, kind: "variable", line: info.line });
    }
    const listing: ListingEntry[] = [];
    for (const instruction of instructions) {
      if (instruction.word !== undefined) {
        listing.push({ line: instruction.line, address: instruction.address, text: instruction.text, word: instruction.word });
      }
    }
    const ok = reporter.errorCount === 0;
    // Source order; a note that is about the whole file (line 0) goes last.
    const order = (d: AsmDiagnostic): number => (d.line === 0 ? Number.MAX_SAFE_INTEGER : d.line);
    const diagnostics = reporter.diagnostics.slice().sort((x, y) => order(x) - order(y) || x.column - y.column);
    return {
      ok,
      words: ok ? words : [],
      binary: ok ? words.map((word) => word.toString(2).padStart(16, "0")) : [],
      symbols,
      symbolTable,
      listing,
      diagnostics,
    };
  };

  if (source.length > MAX_SOURCE_CHARS) {
    reporter.error(0, 0, {
      message: `The source is ${source.length} characters long; the limit is ${MAX_SOURCE_CHARS}.`,
      hint: "A full ROM is at most 32768 short lines.",
    });
    return finish([], new Map());
  }

  // ---- Pass 1: parse every line, give instructions their ROM addresses, collect labels --------------
  const lines = source.split(/\r\n|\r|\n/);
  let overflow = false;
  for (let index = 0; index < lines.length && !overflow; index++) {
    const lineNumber = index + 1;
    const raw = lines[index];
    const lexed = lex(raw);
    const comment = raw.indexOf("//");
    const text = (comment < 0 ? raw : raw.slice(0, comment)).trim();
    const tokens = lexed.tokens;
    const startsLabel = tokens.length > 0 && tokens[0].text === "(";

    if (lexed.error !== undefined) {
      reporter.error(lineNumber, lexed.error.col, { message: lexed.error.message, hint: lexed.error.hint });
      if (!startsLabel && (tokens.length > 0 || text !== "")) {
        if (instructions.length >= ROM_WORDS) overflow = true;
        else instructions.push({ line: lineNumber, text, address: instructions.length, jumps: false });
      }
      continue;
    }
    if (tokens.length === 0) continue;

    if (startsLabel) {
      parseLabel(tokens, lineNumber, instructions.length, labels, reporter);
      continue;
    }

    if (instructions.length >= ROM_WORDS) {
      reporter.error(lineNumber, tokens[0].col, {
        message: `The program is too long: the ROM holds ${ROM_WORDS} instructions and this is instruction ${ROM_WORDS + 1}.`,
        hint: "Shorten the program; every @ line and every computation line is one instruction.",
      });
      overflow = true;
      continue;
    }

    const address = instructions.length;
    const parsed = tokens[0].text === "@"
      ? parseAInstruction(tokens, lineNumber, text, address, reporter)
      : parseCInstruction(tokens, lineNumber, text, address, reporter);
    // A line that failed still occupies its slot, so later addresses match the corrected program.
    instructions.push(parsed ?? { line: lineNumber, text, address, jumps: false });
  }
  if (overflow) return finish([], new Map());

  // ---- Pass 2: resolve symbols, allocate variables --------------------------------------------------
  const variables = new Map<string, LabelInfo>();
  let nextVariable = FIRST_VARIABLE_ADDRESS;
  for (let i = 0; i < instructions.length; i++) {
    const instruction = instructions[i];
    const name = instruction.symbol;
    if (name === undefined) continue;
    const column = instruction.symbolCol ?? 1;
    let value: number | undefined;
    if (Object.hasOwn(PREDEFINED_SYMBOLS, name)) value = PREDEFINED_SYMBOLS[name];
    else if (labels.has(name)) value = labels.get(name)?.address;
    else if (variables.has(name)) value = variables.get(name)?.address;
    else {
      if (nextVariable > LAST_VARIABLE_ADDRESS) {
        reporter.error(instruction.line, column, {
          message: `Too many variables: \`${name}\` would need address ${nextVariable}, which is the screen.`,
          hint: "Variables live in RAM addresses 16..16383. Reuse variables or use arrays.",
        });
        continue;
      }
      value = nextVariable++;
      variables.set(name, { address: value, line: instruction.line });
      warnAboutVariable(name, instruction.line, column, reporter);
    }
    if (value === undefined) continue;
    if (value > A_VALUE_MAX) {
      reporter.error(instruction.line, column, {
        message: `\`${name}\` is at address ${value}, which an A-instruction cannot hold (the maximum is ${A_VALUE_MAX}).`,
        hint: "A label at the very end of a full 32768-instruction program cannot be used with @.",
      });
      continue;
    }
    instruction.word = value;
    // A variable used as the target of the very next jump is almost always a misspelt label.
    const next = instructions[i + 1];
    if (variables.has(name) && next !== undefined && next.jumps) {
      const near = nearest(name, [...labels.keys()]);
      reporter.warning(instruction.line, column, {
        message: `\`${name}\` is used as a jump target, but there is no label (${name}). It became the variable at RAM address ${value}, so the jump will not go where you expect.`,
        hint: near === undefined
          ? `Add a line (${name}) where the jump should land.`
          : `Did you mean the label \`${near}\`? Otherwise add a line (${name}) where the jump should land.`,
      });
    }
  }

  const words = reporter.errorCount === 0 ? instructions.map((instruction) => instruction.word as number) : [];
  return finish(words, variables);
}

function warnAboutVariable(name: string, line: number, column: number, reporter: Reporter): void {
  if (name === "A" || name === "D" || name === "M") {
    reporter.warning(line, column, {
      message: `\`@${name}\` refers to a variable named ${name}, not to the ${name} register.`,
      hint: "@ loads an address or a number into A; it never reads a register. Use a different variable name.",
    });
    return;
  }
  const upper = name.toUpperCase();
  if (upper !== name && Object.hasOwn(PREDEFINED_SYMBOLS, upper)) {
    reporter.warning(line, column, {
      message: `\`${name}\` is a new variable, not the predefined symbol ${upper}.`,
      hint: `Predefined symbols are written in capitals: @${upper}.`,
    });
  }
}
