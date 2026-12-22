// Recursive-descent parser of the chip description language (docs/NAND_COURSE_ARCHITECTURE.md
// section 2). It builds an AST with source ranges and keeps going after a mistake (panic-mode
// recovery at `;`) so one pass reports several independent errors.
//
// Position rules, used by every diagnostic so they are predictable:
//   * a wrong or unexpected token is reported at that token;
//   * a missing separator or closer (`;` `)` `]` `,` `=` `(` `:`) is reported just after the token
//     that should have been followed by it, which is where an editor cursor would go to fix it.

import { tokenize, type Token } from "./lexer";
import {
  MAX_BUS_WIDTH, RESERVED_WORDS, resolveLimits,
  type Binding, type ChipDef, type Diagnostic, type Limits, type NetRef, type PartDef, type PinRef, type PinSpec, type SourceRange,
} from "./types";

export interface ParseResult {
  /** Present only when the source has no syntax errors. */
  chip?: ChipDef;
  diagnostics: Diagnostic[];
}

export interface ParseOptions {
  limits?: Partial<Limits>;
}

const MAX_ERRORS = 50;
const SECTION_WORDS = new Set(["IN", "OUT", "PARTS"]);
const KEYWORDS = new Set(["CHIP", "IN", "OUT", "PARTS"]);
const MAX_BIT = MAX_BUS_WIDTH - 1;

class Abort extends Error {}

const isPunct = (token: Token, text: string): boolean => token.kind === "punct" && token.text === text;
const isWord = (token: Token, text: string): boolean => token.kind === "ident" && !token.bad && token.text === text;
const isSection = (token: Token): boolean => token.kind === "ident" && SECTION_WORDS.has(token.text);

function tokenRange(token: Token): SourceRange {
  return { line: token.line, column: token.column, endLine: token.line, endColumn: Math.max(token.endColumn, token.column) };
}
function spanRange(first: Token, last: Token): SourceRange {
  return { line: first.line, column: first.column, endLine: last.line, endColumn: Math.max(last.endColumn, last.column) };
}
function mergeRange(first: SourceRange, last: SourceRange): SourceRange {
  return { line: first.line, column: first.column, endLine: last.endLine, endColumn: last.endColumn };
}

/** Text of a token for use inside a message. */
function show(token: Token): string {
  if (token.kind === "eof") return "the end of the file";
  if (token.kind === "number") return `the number ${token.text}`;
  return `"${token.text}"`;
}

class Parser {
  private p = 0;
  readonly diagnostics: Diagnostic[] = [];

  constructor(private readonly tokens: Token[]) {}

  // ---- token access --------------------------------------------------------------------------
  private peek(offset = 0): Token {
    return this.tokens[Math.min(this.p + offset, this.tokens.length - 1)];
  }
  private advance(): Token {
    const token = this.tokens[this.p];
    if (token.kind !== "eof") this.p++;
    return token;
  }
  private previous(): Token | undefined {
    return this.p > 0 ? this.tokens[this.p - 1] : undefined;
  }

  // ---- reporting -----------------------------------------------------------------------------
  private push(diagnostic: Diagnostic): void {
    this.diagnostics.push(diagnostic);
    if (this.diagnostics.length >= MAX_ERRORS) {
      this.diagnostics.push({
        severity: "error", code: "parse.too-many-errors", line: diagnostic.line, column: diagnostic.column,
        message: `More than ${MAX_ERRORS} errors: reading stopped here.`,
        hint: "Fix the first errors; the rest are often caused by them.",
      });
      throw new Abort();
    }
  }
  private errorAt(token: Token, code: string, message: string, hint?: string): void {
    this.push({ severity: "error", code, message, hint, line: token.line, column: token.column, endLine: token.line, endColumn: Math.max(token.endColumn, token.column + 1) });
  }
  private errorRange(range: SourceRange, code: string, message: string, hint?: string): void {
    this.push({ severity: "error", code, message, hint, line: range.line, column: range.column, endLine: range.endLine, endColumn: Math.max(range.endColumn, range.column + 1) });
  }
  /** Report just after the previous token (a missing separator or closer). */
  private errorAfterPrevious(code: string, message: string, hint?: string): void {
    const prev = this.previous();
    const line = prev ? prev.line : 1;
    const column = prev ? prev.endColumn : 1;
    this.push({ severity: "error", code, message, hint, line, column, endLine: line, endColumn: column + 1 });
  }

  // ---- recovery ------------------------------------------------------------------------------
  /**
   * Skip to the end of a broken part: past the next `;`, or stop before `}`, the end of the file,
   * or something that clearly starts the next part (a name and `(` right after a `)`: the `;` was
   * simply forgotten).
   */
  private skipPart(): void {
    for (;;) {
      const t = this.peek();
      if (t.kind === "eof" || isPunct(t, "}")) return;
      if (isPunct(t, ";")) { this.advance(); return; }
      const prev = this.previous();
      if (t.kind === "ident" && isPunct(this.peek(1), "(") && prev && isPunct(prev, ")")) return;
      this.advance();
    }
  }
  /** Skip to the end of a broken header statement: past `;`, or stop before a section word / `}`. */
  private skipStatement(): void {
    for (;;) {
      const t = this.peek();
      if (t.kind === "eof" || isPunct(t, "}") || isSection(t)) return;
      if (isPunct(t, ";")) { this.advance(); return; }
      this.advance();
    }
  }
  /** Skip tokens up to (not including) one of the given punctuation marks or a statement end. */
  private skipTo(stops: string[]): void {
    for (;;) {
      const t = this.peek();
      if (t.kind === "eof" || t.kind === "punct" && (t.text === ";" || t.text === "}" || stops.includes(t.text))) return;
      this.advance();
    }
  }

  // ---- grammar -------------------------------------------------------------------------------
  parse(): ChipDef | undefined {
    try {
      return this.parseChip();
    } catch (error) {
      if (error instanceof Abort) return undefined;
      throw error;
    }
  }

  private parseChip(): ChipDef | undefined {
    const first = this.peek();
    if (first.kind === "eof") {
      this.errorAt(first, "parse.empty", "The file is empty.", "A chip file starts with CHIP Name { and ends with }.");
      return undefined;
    }
    // CHIP keyword (skip stray words before it so a later CHIP can still be found).
    if (!isWord(first, "CHIP")) {
      const lowerCase = first.kind === "ident" && first.text.toUpperCase() === "CHIP";
      this.errorAt(first, "parse.expected-chip", `A chip file must start with CHIP, but it starts with ${show(first)}.`,
        lowerCase ? "Keywords are written in capital letters: CHIP, IN, OUT, PARTS." : "Start the file with CHIP Name {");
      while (this.peek().kind !== "eof" && !isWord(this.peek(), "CHIP")) this.advance();
      if (this.peek().kind === "eof") return undefined;
    }
    const chipToken = this.advance();

    // Name.
    let name = "";
    let nameRange: SourceRange = tokenRange(chipToken);
    const nameToken = this.peek();
    if (nameToken.kind === "ident" && !isSection(nameToken) || (nameToken.kind === "ident" && RESERVED_WORDS.has(nameToken.text))) {
      this.advance();
      name = nameToken.text;
      nameRange = tokenRange(nameToken);
      if (RESERVED_WORDS.has(name)) {
        this.errorAt(nameToken, "parse.reserved-name", `"${name}" is a reserved word, so it cannot be the name of a chip.`, "Choose a name such as Mux4 or MyAdder.");
      }
    } else {
      this.errorAt(nameToken, "parse.expected-name", `Expected a chip name after CHIP, but found ${show(nameToken)}.`, "Write CHIP followed by the name, for example: CHIP Xor {");
      if (nameToken.kind === "ident" || nameToken.kind === "number") this.advance();
      name = "Unnamed";
    }

    // Opening brace.
    if (isPunct(this.peek(), "{")) {
      this.advance();
    } else {
      this.errorAfterPrevious("parse.expected-brace-open", `Expected "{" after the chip name, but found ${show(this.peek())}.`, "The body of a chip is written between { and }.");
      if (!isSection(this.peek()) && !isPunct(this.peek(), "}") && this.peek().kind !== "eof") this.skipStatement();
    }

    // IN / OUT lists.
    const inputs: PinSpec[] = [];
    const outputs: PinSpec[] = [];
    const inputRanges: SourceRange[] = [];
    const outputRanges: SourceRange[] = [];
    const seen = new Map<string, Token>();
    let sawIn = false;
    let sawOut = false;
    for (;;) {
      const t = this.peek();
      if (isWord(t, "IN")) {
        if (sawOut) this.errorAt(t, "parse.section-order", "IN must come before OUT.", "List the input pins first, then the output pins.");
        else if (sawIn) this.errorAt(t, "parse.duplicate-section", "This chip already has an IN list.", "Put all input pins in one list, separated by commas: IN a, b;");
        sawIn = true;
        this.advance();
        this.parsePinList(inputs, inputRanges, seen);
      } else if (isWord(t, "OUT")) {
        if (sawOut) this.errorAt(t, "parse.duplicate-section", "This chip already has an OUT list.", "Put all output pins in one list, separated by commas: OUT x, y;");
        sawOut = true;
        this.advance();
        this.parsePinList(outputs, outputRanges, seen);
      } else if (isWord(t, "PARTS") || isPunct(t, "}") || t.kind === "eof") {
        break;
      } else if (t.kind === "ident" && (t.text === "BUILTIN" || t.text === "CLOCKED")) {
        this.errorAt(t, "parse.unsupported-keyword", `${t.text} is not used in NanoMuck.`,
          t.text === "BUILTIN" ? "Write the chip's parts under PARTS: instead. Reference chips are available to use as parts, but a chip file always lists its own parts."
            : "There is no CLOCKED list: a chip is sequential when it contains a DFF (or a built-in such as Register) among its parts.");
        this.skipStatement();
      } else if (t.kind === "ident" && isPunct(this.peek(1), "(")) {
        break; // a part where PARTS: was expected; reported below
      } else {
        const lower = t.kind === "ident" && SECTION_WORDS.has(t.text.toUpperCase());
        this.errorAt(t, "parse.expected-section", `Expected IN, OUT or PARTS here, but found ${show(t)}.`,
          lower ? "Keywords are written in capital letters: IN, OUT, PARTS." : "A chip body has an IN list, an OUT list and then PARTS: with the parts.");
        this.advance();
        this.skipStatement();
      }
    }

    // PARTS:
    const parts: PartDef[] = [];
    if (isWord(this.peek(), "PARTS")) {
      const partsToken = this.advance();
      if (isPunct(this.peek(), ":")) {
        this.advance();
      } else {
        this.errorAfterPrevious("parse.expected-colon", `Expected ":" after PARTS, but found ${show(this.peek())}.`, "Write PARTS: with a colon.");
        if (isPunct(this.peek(), ";")) this.advance();
      }
      void partsToken;
    } else {
      this.errorAt(this.peek(), "parse.expected-parts", `Expected PARTS: before the parts, but found ${show(this.peek())}.`,
        "After the IN and OUT lists write PARTS: even when the chip has no parts yet.");
    }

    // Parts.
    for (;;) {
      const t = this.peek();
      if (t.kind === "eof" || isPunct(t, "}")) break;
      if (isWord(t, "CHIP")) break; // the closing brace was forgotten; reported below
      const before = this.p;
      const part = this.parsePart();
      if (part) parts.push(part);
      if (this.p === before) this.advance();
    }

    // Closing brace.
    let closing = this.peek();
    let end: SourceRange;
    if (isPunct(closing, "}")) {
      this.advance();
      end = tokenRange(closing);
    } else {
      this.errorAt(closing, "parse.unclosed-chip", closing.kind === "eof"
        ? "The chip is never closed: the file ends before the closing }."
        : `Expected "}" to close the chip before ${show(closing)}.`, "Add } after the last part.");
      end = tokenRange(closing);
      closing = this.previous() ?? closing;
    }
    // Nothing may follow.
    const trailing = this.peek();
    if (trailing.kind !== "eof") {
      if (isWord(trailing, "CHIP")) {
        this.errorAt(trailing, "parse.second-chip", "A file describes one chip, but another CHIP starts here.",
          "Put each chip in its own file (its own library entry).");
      } else {
        this.errorAt(trailing, "parse.trailing", `Unexpected ${show(trailing)} after the closing }.`, "Delete it: nothing may follow the chip.");
      }
    }
    return { name, inputs, outputs, parts, range: mergeRange(tokenRange(chipToken), end), nameRange, inputRanges, outputRanges };
  }

  /** `IN a, b[16], sel;` with the keyword already consumed. */
  private parsePinList(pins: PinSpec[], ranges: SourceRange[], seen: Map<string, Token>): void {
    let afterComma = false;
    let needName = true;
    for (;;) {
      const t = this.peek();
      if (needName) {
        if (isPunct(t, ";")) {
          if (afterComma) this.errorAt(t, "parse.expected-pin-name", 'Expected a pin name after the comma, but found ";".', "Remove the last comma or add a pin name.");
          this.advance();
          return;
        }
        if (t.kind === "ident" && !isSection(t)) {
          this.parsePinDeclaration(t, pins, ranges, seen);
          needName = false;
          afterComma = false;
          continue;
        }
        if (isSection(t) || isPunct(t, "}") || t.kind === "eof") {
          if (afterComma) this.errorAfterPrevious("parse.expected-pin-name", "Expected a pin name after the comma.", "Remove the last comma or add a pin name.");
          else this.errorAfterPrevious("parse.expected-semicolon", 'Expected ";" to end this pin list.', "Every IN and OUT list ends with a semicolon, even an empty one: OUT ;");
          return;
        }
        this.errorAt(t, "parse.expected-pin-name", `Expected a pin name, but found ${show(t)}.`, "Pin names start with a letter or underscore. A bus width goes after the name: data[16].");
        this.skipStatement();
        return;
      }
      if (isPunct(t, ",")) { this.advance(); needName = true; afterComma = true; continue; }
      if (isPunct(t, ";")) { this.advance(); return; }
      if (isSection(t) || isPunct(t, "}") || t.kind === "eof") {
        this.errorAfterPrevious("parse.expected-semicolon", 'Expected ";" to end this pin list.', "Every IN and OUT list ends with a semicolon.");
        return;
      }
      if (t.kind === "ident") {
        this.errorAfterPrevious("parse.expected-comma", `Expected "," between pin names, but found ${show(t)}.`, "Separate the pins of a list with commas: IN a, b, sel;");
        needName = true; // carry on: treat the word as the next pin
        continue;
      }
      this.errorAfterPrevious("parse.expected-comma", `Expected "," or ";" after the pin name, but found ${show(t)}.`, "Separate pins with commas and end the list with a semicolon.");
      this.skipStatement();
      return;
    }
  }

  private parsePinDeclaration(nameToken: Token, pins: PinSpec[], ranges: SourceRange[], seen: Map<string, Token>): void {
    this.advance();
    let range = tokenRange(nameToken);
    if (RESERVED_WORDS.has(nameToken.text)) {
      this.errorAt(nameToken, "parse.reserved-name", `"${nameToken.text}" is a reserved word, so it cannot be the name of a pin.`, "Choose another name, such as sel or load.");
    }
    let width = 1;
    if (isPunct(this.peek(), "[")) {
      const open = this.advance();
      const w = this.peek();
      if (w.kind === "number") {
        this.advance();
        if (w.value < 1 || w.value > MAX_BUS_WIDTH) {
          this.errorAt(w, "parse.bad-width", `A bus width must be from 1 to ${MAX_BUS_WIDTH}, but ${w.text} was written.`,
            w.value === 0 ? "A single wire is declared without brackets: write sel, not sel[0]." : `Buses in this course are at most ${MAX_BUS_WIDTH} bits wide.`);
        } else {
          width = w.value;
        }
        if (isPunct(this.peek(), "..")) {
          this.errorAt(this.peek(), "parse.width-range", "A pin declaration takes one width, not a range.", `Write ${nameToken.text}[${w.value > 0 ? w.value + 1 : 16}] for a bus of that many bits. Ranges such as [0..7] are for connecting part of a bus.`);
          this.skipTo(["]", ","]);
        }
      } else {
        this.errorAt(w, "parse.expected-width", `Expected the bus width (a number) after "[", but found ${show(w)}.`, `Write the width in brackets after the name, for example ${nameToken.text}[16].`);
        this.skipTo(["]", ","]);
      }
      if (isPunct(this.peek(), "]")) {
        range = mergeRange(range, tokenRange(this.advance()));
      } else {
        this.errorAfterPrevious("parse.expected-bracket", 'Expected "]" after the bus width.', "Close the width with ]: data[16]");
        range = mergeRange(range, tokenRange(open));
      }
    }
    const earlier = seen.get(nameToken.text);
    if (earlier) {
      this.errorAt(nameToken, "parse.duplicate-pin", `The pin name "${nameToken.text}" is used twice.`,
        `It was first declared at line ${earlier.line}, column ${earlier.column}. Pin names must be unique across IN and OUT.`);
    } else {
      seen.set(nameToken.text, nameToken);
      pins.push({ name: nameToken.text, width });
      ranges.push(range);
    }
  }

  /** `Name(pin=net, ...);` */
  private parsePart(): PartDef | undefined {
    const nameToken = this.peek();
    if (nameToken.kind !== "ident") {
      this.errorAt(nameToken, "parse.expected-chip-name", `Expected the name of a chip to start a part, but found ${show(nameToken)}.`,
        "A part looks like Not(in=a, out=b);");
      this.skipPart();
      return undefined;
    }
    if (isSection(nameToken)) {
      this.errorAt(nameToken, "parse.section-in-parts", `${nameToken.text} cannot appear after PARTS:.`,
        nameToken.text === "PARTS" ? "PARTS: appears once, after the IN and OUT lists." : "The IN and OUT lists come before PARTS:.");
      this.advance();
      this.skipPart();
      return undefined;
    }
    if (nameToken.text === "true" || nameToken.text === "false") {
      this.errorAt(nameToken, "parse.expected-chip-name", `"${nameToken.text}" is a constant, not a chip.`, "A part starts with the name of a chip, for example Not(in=a, out=b);");
      this.skipPart();
      return undefined;
    }
    this.advance();
    if (!isPunct(this.peek(), "(")) {
      const upper = nameToken.text.toUpperCase();
      this.errorAfterPrevious("parse.expected-paren-open", `Expected "(" after the chip name "${nameToken.text}", but found ${show(this.peek())}.`,
        KEYWORDS.has(upper) && upper !== nameToken.text
          ? "Keywords are written in capital letters: CHIP, IN, OUT, PARTS."
          : "Write the connections in parentheses: Not(in=a, out=b);");
      this.skipPart();
      return undefined;
    }
    this.advance(); // (
    const bindings: Binding[] = [];
    let trailingComma = false;
    if (!isPunct(this.peek(), ")")) {
      for (;;) {
        const binding = this.parseBinding();
        if (!binding) return undefined; // parseBinding already reported and skipped the rest of the part
        bindings.push(binding);
        const t = this.peek();
        if (isPunct(t, ",")) {
          this.advance();
          if (isPunct(this.peek(), ")")) {
            this.errorAt(this.peek(), "parse.expected-pin-name", 'Expected another connection after the comma, but found ")".', "Remove the last comma.");
            trailingComma = true;
            break;
          }
          continue;
        }
        if (isPunct(t, ")")) break;
        // Anything else: report once and give up on this part.
        const prev = this.previous();
        if (isPunct(t, ";")) {
          this.errorAfterPrevious("parse.expected-paren-close", 'Expected ")" to close the connection list, but found ";".', "Close the parentheses before the semicolon.");
          this.advance();
        } else if (isPunct(t, "}") || t.kind === "eof" || (t.kind === "ident" && prev && t.line > prev.line)) {
          // The closing parenthesis (and semicolon) were forgotten; the next part is intact.
          this.errorAfterPrevious("parse.expected-paren-close", `Expected ")" to close the connection list, but found ${show(t)}.`, "Close the parentheses and end the part with a semicolon: Not(in=a, out=b);");
        } else if (t.kind === "ident") {
          this.errorAfterPrevious("parse.expected-comma", `Expected "," between connections, but found ${show(t)}.`, "Separate connections with commas: Not(in=a, out=b)");
          this.skipPart();
        } else {
          this.errorAfterPrevious("parse.expected-comma", `Expected "," or ")" after this connection, but found ${show(t)}.`, "Separate connections with commas and close the list with a parenthesis.");
          this.skipPart();
        }
        return undefined;
      }
    }
    // Now at ")".
    const close = this.advance();
    const make = (last: Token): PartDef => ({ chip: nameToken.text, chipRange: tokenRange(nameToken), bindings, range: spanRange(nameToken, last) });
    if (isPunct(this.peek(), ";")) {
      const semicolon = this.advance();
      return trailingComma ? undefined : make(semicolon);
    }
    this.errorAfterPrevious("parse.expected-semicolon", `Expected ";" to end the part, but found ${show(this.peek())}.`, "Every part ends with a semicolon.");
    // A forgotten semicolon is recovered in place: the next name starts the next part.
    const next = this.peek();
    if (next.kind === "ident" || isPunct(next, "}") || next.kind === "eof") return trailingComma ? undefined : make(close);
    this.skipPart();
    return undefined;
  }

  /** `pin=net` with optional slices on both sides. Returns undefined after reporting an error. */
  private parseBinding(): Binding | undefined {
    const pinToken = this.peek();
    if (pinToken.kind !== "ident") {
      this.errorAt(pinToken, "parse.expected-pin-name", `Expected a pin name, but found ${show(pinToken)}.`, "Each connection is pin=net, for example in=a.");
      this.skipPart();
      return undefined;
    }
    if (pinToken.text === "true" || pinToken.text === "false") {
      this.errorAt(pinToken, "parse.expected-pin-name", `"${pinToken.text}" is a constant, so it cannot be a pin name.`, `Constants go on the right of the equals sign: in=${pinToken.text}`);
      this.skipPart();
      return undefined;
    }
    this.advance();
    const pin: PinRef = { name: pinToken.text, range: tokenRange(pinToken) };
    if (isPunct(this.peek(), "[")) {
      const slice = this.parseSubscript();
      if (!slice) { this.skipPart(); return undefined; }
      pin.lo = slice.lo;
      pin.hi = slice.hi;
      pin.range = mergeRange(pin.range, slice.range);
    }
    if (!isPunct(this.peek(), "=")) {
      this.errorAfterPrevious("parse.expected-equals", `Expected "=" after the pin "${pinToken.text}", but found ${show(this.peek())}.`,
        `Connect a pin to a net with an equals sign: ${pinToken.text}=net`);
      this.skipPart();
      return undefined;
    }
    const equals = this.advance();
    const netToken = this.peek();
    let net: NetRef;
    if (netToken.kind === "ident") {
      this.advance();
      if (netToken.text === "true" || netToken.text === "false") {
        net = { kind: "const", value: netToken.text === "true" ? 1 : 0, range: tokenRange(netToken) };
        if (isPunct(this.peek(), "[")) {
          this.errorAt(this.peek(), "parse.const-slice", `"${netToken.text}" cannot be sliced.`,
            `${netToken.text} already takes the width of the pin it feeds: write ${pinToken.text}=${netToken.text}, or give each slice of the pin its own connection.`);
          this.skipPart();
          return undefined;
        }
      } else {
        if (RESERVED_WORDS.has(netToken.text)) {
          this.errorAt(netToken, "parse.reserved-name", `"${netToken.text}" is a reserved word, so it cannot be a net name.`, "Choose another name for the net.");
        }
        const named: NetRef = { kind: "net", name: netToken.text, range: tokenRange(netToken) };
        if (isPunct(this.peek(), "[")) {
          const slice = this.parseSubscript();
          if (!slice) { this.skipPart(); return undefined; }
          named.lo = slice.lo;
          named.hi = slice.hi;
          named.range = mergeRange(named.range, slice.range);
        }
        net = named;
      }
    } else {
      this.errorAt(netToken, "parse.expected-net", `Expected a net name after "=", but found ${show(netToken)}.`,
        netToken.kind === "number"
          ? "A number is not a net. Use true or false for constant wires, or a bit of a bus such as a[3]."
          : "Write the net that this pin connects to, for example in=a. Use true or false for constant wires.");
      void equals;
      this.skipPart();
      return undefined;
    }
    return { pin, net, range: mergeRange(pin.range, net.range) };
  }

  /** `[3]` or `[0..7]`. Reports and returns undefined on error. */
  private parseSubscript(): { lo: number; hi: number; range: SourceRange } | undefined {
    const open = this.advance(); // [
    const first = this.peek();
    if (first.kind !== "number") {
      this.errorAt(first, "parse.expected-bit", `Expected a bit number after "[", but found ${show(first)}.`, "Write a bit number such as [3], or a range such as [0..7].");
      return undefined;
    }
    this.advance();
    let lo = first.value;
    let hi = lo;
    let lastNumber = first;
    if (isPunct(this.peek(), "..")) {
      this.advance();
      const second = this.peek();
      if (second.kind !== "number") {
        this.errorAt(second, "parse.expected-bit", `Expected a bit number after "..", but found ${show(second)}.`, "A range has a number on each side: [0..7].");
        return undefined;
      }
      this.advance();
      hi = second.value;
      lastNumber = second;
    }
    let bad = false;
    if (lo > MAX_BIT || hi > MAX_BIT) {
      const offender = lo > MAX_BIT ? first : lastNumber;
      this.errorAt(offender, "parse.bad-index", `Bit ${offender.text} does not exist: a bus has at most ${MAX_BUS_WIDTH} bits, numbered 0 to ${MAX_BIT}.`,
        "Bit 0 is the least significant bit.");
      bad = true;
    } else if (hi < lo) {
      this.errorAt(first, "parse.backwards-range", `The range ${lo}..${hi} is written backwards.`, `Write the lower bit first: [${hi}..${lo}]. Bit 0 is the least significant bit.`);
      bad = true;
    }
    let close: Token;
    if (isPunct(this.peek(), "]")) {
      close = this.advance();
    } else {
      this.errorAfterPrevious("parse.expected-bracket", `Expected "]" to close the bit range, but found ${show(this.peek())}.`, "Close the range with ]: a[0..7]");
      return undefined;
    }
    if (bad) return undefined;
    return { lo, hi, range: spanRange(open, close) };
  }
}

/** Parse the source of one chip. `chip` is present only when there are no errors. */
export function parseChip(source: string, options: ParseOptions = {}): ParseResult {
  const limits = resolveLimits(options.limits);
  if (typeof source !== "string") {
    return { diagnostics: [{ severity: "error", code: "parse.not-text", message: "The chip source must be text.", line: 1, column: 1 }] };
  }
  if (source.length > limits.maxSourceChars) {
    return {
      diagnostics: [{
        severity: "error", code: "parse.too-large", line: 1, column: 1,
        message: `This chip file has ${source.length.toLocaleString("en-US")} characters, which is over the limit of ${limits.maxSourceChars.toLocaleString("en-US")} (${Math.round(limits.maxSourceChars / 1024)} KiB).`,
        hint: "Split the design into smaller chips and use them as parts.",
      }],
    };
  }
  const { tokens, diagnostics: lexical } = tokenize(source);
  const parser = new Parser(tokens);
  const chip = parser.parse();
  const diagnostics = [...lexical, ...parser.diagnostics];
  diagnostics.sort((a, b) => a.line - b.line || a.column - b.column);
  const hasError = diagnostics.some(d => d.severity === "error");
  return hasError || !chip ? { diagnostics } : { chip, diagnostics };
}
