// Lexer of the chip description language. Hand-written character loop (no regular expressions on
// the whole source, no dynamic code). Columns count UTF-16 code units from 1; a tab is one column.

import type { Diagnostic } from "./types";

export type TokenKind = "ident" | "number" | "punct" | "eof";

export interface Token {
  kind: TokenKind;
  /** The exact source text; "" for the end-of-file token. */
  text: string;
  /** Value of a number token. */
  value: number;
  /** True for a word that starts with a digit but is not a number, such as `2x` (already reported). */
  bad: boolean;
  line: number;
  column: number;
  /** Exclusive end column (tokens never span lines). */
  endColumn: number;
  /** Offsets into the source: start, and one past the last character. */
  start: number;
  end: number;
}

export interface LexResult {
  tokens: Token[];
  diagnostics: Diagnostic[];
}

const MAX_LEX_DIAGNOSTICS = 100;

function isIdentStart(c: number): boolean {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
}
function isDigit(c: number): boolean {
  return c >= 48 && c <= 57;
}
function isIdentPart(c: number): boolean {
  return isIdentStart(c) || isDigit(c);
}

/** Unicode spaces that show up when code is pasted from a web page or a word processor. */
function isOddSpace(code: number): boolean {
  return code === 0xa0 || code === 0x1680 || (code >= 0x2000 && code <= 0x200b) || code === 0x202f
    || code === 0x205f || code === 0x3000 || code === 0xfeff;
}

function describeCharacter(ch: string, code: number): { message: string; hint: string } {
  const hex = `U+${code.toString(16).toUpperCase().padStart(4, "0")}`;
  if (isOddSpace(code)) {
    return {
      message: `Unexpected invisible space character (${hex}).`,
      hint: "It was probably copied from a web page or a document. Delete it and type a normal space.",
    };
  }
  if (ch === "“" || ch === "”" || ch === "‘" || ch === "’" || ch === '"' || ch === "'") {
    return { message: `Unexpected quote character ${ch}.`, hint: "The language has no strings or quotes. Pin and net names are plain words." };
  }
  if (ch === "–" || ch === "—" || ch === "−") {
    return { message: `Unexpected dash character (${hex}).`, hint: "A long dash was probably typed or pasted instead of a plain character. Retype it." };
  }
  if (ch === ".") {
    return { message: 'Unexpected single ".".', hint: "A bit range uses two dots: write a[0..7], with a number on each side." };
  }
  if (ch === "-" || ch === ">" || ch === "<") {
    return { message: `Unexpected character "${ch}".`, hint: "There are no arrows or operators in this language: connect pins with pin=net, as in Not(in=a, out=b)." };
  }
  if ("|&+!~*^%".includes(ch)) {
    return { message: `Unexpected character "${ch}".`, hint: "There are no operators in this language. Build the logic from chips: Nand(a=x, b=y, out=z)." };
  }
  if (ch === "#") {
    return { message: 'Unexpected character "#".', hint: "Comments start with // (to the end of the line) or /* ... */." };
  }
  if (ch === "/") {
    return { message: 'Unexpected single "/".', hint: "A comment starts with // or /*." };
  }
  if (code < 32 || code === 127) {
    return { message: `Unexpected control character (${hex}).`, hint: "Delete it. Only ordinary text belongs in a chip file." };
  }
  return { message: `Unexpected character "${ch}" (${hex}).`, hint: "Names use only letters, digits and underscores." };
}

export function tokenize(source: string): LexResult {
  const tokens: Token[] = [];
  const diagnostics: Diagnostic[] = [];
  let dropped = 0;
  const length = source.length;
  let i = 0;
  let line = 1;
  let lineStart = 0;

  const report = (diagnostic: Diagnostic): void => {
    if (diagnostics.length < MAX_LEX_DIAGNOSTICS) diagnostics.push(diagnostic);
    else dropped++;
  };
  const push = (kind: TokenKind, start: number, end: number, value = 0, bad = false): void => {
    tokens.push({ kind, text: source.slice(start, end), value, bad, line, column: start - lineStart + 1, endColumn: end - lineStart + 1, start, end });
  };

  while (i < length) {
    const c = source.charCodeAt(i);
    // Line breaks: \n, \r\n and a lone \r each end one line.
    if (c === 10) { i++; line++; lineStart = i; continue; }
    if (c === 13) { i++; if (i < length && source.charCodeAt(i) === 10) i++; line++; lineStart = i; continue; }
    if (c === 32 || c === 9 || c === 12 || c === 11) { i++; continue; }
    // A byte-order mark at the very start of the file is invisible and harmless.
    if (c === 0xfeff && i === 0) { i++; lineStart = i; continue; }
    if (c === 47 /* / */ && i + 1 < length) {
      const next = source.charCodeAt(i + 1);
      if (next === 47) { // line comment
        i += 2;
        while (i < length && source.charCodeAt(i) !== 10 && source.charCodeAt(i) !== 13) i++;
        continue;
      }
      if (next === 42) { // block comment
        const startLine = line;
        const startColumn = i - lineStart + 1;
        let j = i + 2;
        let closed = false;
        while (j < length) {
          const d = source.charCodeAt(j);
          if (d === 42 && j + 1 < length && source.charCodeAt(j + 1) === 47) { j += 2; closed = true; break; }
          if (d === 10) { line++; lineStart = j + 1; } else if (d === 13) {
            if (j + 1 < length && source.charCodeAt(j + 1) === 10) j++;
            line++; lineStart = j + 1;
          }
          j++;
        }
        if (!closed) {
          report({
            severity: "error", code: "lex.unterminated-comment", line: startLine, column: startColumn,
            endLine: startLine, endColumn: startColumn + 2,
            message: "This /* comment is never closed.",
            hint: "Add */ where the comment should end. Everything after /* is treated as comment until then.",
          });
        }
        i = j;
        continue;
      }
    }
    if (isIdentStart(c) || isDigit(c)) {
      let j = i + 1;
      while (j < length && isIdentPart(source.charCodeAt(j))) j++;
      const word = source.slice(i, j);
      if (isDigit(c)) {
        if (/^[0-9]+$/.test(word)) {
          push("number", i, j, Number(word));
        } else {
          report({
            severity: "error", code: "lex.bad-name", line, column: i - lineStart + 1,
            endLine: line, endColumn: j - lineStart + 1,
            message: `"${word}" is not a valid name or number.`,
            hint: "Names start with a letter or an underscore. Bit numbers contain digits only.",
          });
          push("ident", i, j, 0, true);
        }
      } else {
        push("ident", i, j);
      }
      i = j;
      continue;
    }
    if (c === 46 /* . */ && i + 1 < length && source.charCodeAt(i + 1) === 46) {
      push("punct", i, i + 2);
      i += 2;
      continue;
    }
    if (c === 123 || c === 125 || c === 40 || c === 41 || c === 91 || c === 93 || c === 44 || c === 59 || c === 58 || c === 61) {
      push("punct", i, i + 1);
      i++;
      continue;
    }
    // Anything else is not part of the language. Report it and carry on after it.
    const code = source.codePointAt(i) ?? c;
    const ch = String.fromCodePoint(code);
    const info = describeCharacter(ch, code);
    report({
      severity: "error", code: "lex.unexpected-character", line, column: i - lineStart + 1,
      endLine: line, endColumn: i - lineStart + 1 + ch.length, message: info.message, hint: info.hint,
    });
    i += ch.length;
  }
  if (dropped > 0) {
    diagnostics.push({
      severity: "error", code: "lex.too-many", line: 0, column: 0,
      message: `${dropped} more unexpected characters were not listed.`,
      hint: "This does not look like a chip description. Check that you opened the right file.",
    });
  }
  tokens.push({ kind: "eof", text: "", value: 0, bad: false, line, column: i - lineStart + 1, endColumn: i - lineStart + 1, start: length, end: length });
  return { tokens, diagnostics };
}
