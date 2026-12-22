// The `.hack` text format: one 16-character binary word per line (docs/NAND_COURSE_ARCHITECTURE.md
// section 4). parseHack reads it with line-numbered errors; toHackText writes it.

import type { Diagnostic } from "../hdl/types";
import { ROM_WORDS } from "./isa";

export interface HackParseResult {
  /** True when every non-blank line was a valid word and the program fits in ROM. */
  ok: boolean;
  /** The words in order; empty unless `ok`. */
  words: number[];
  diagnostics: Diagnostic[];
}

const MAX_DIAGNOSTICS = 100;
const WORD_LINE = /^[01]{16}$/;

/** What a line that is not a binary word most likely is, for the hint. */
function hintFor(text: string): string {
  if (text.startsWith("//")) return "A .hack file holds only binary words: it has no comments. Remove the comment lines.";
  if (/^(@|\(|[ADM]*=|[-!0-9A-Za-z]+;)/.test(text) && !/^[0-9]+$/.test(text)) {
    return "This looks like assembly source. A .hack file holds the assembled words; run the assembler first.";
  }
  if (/^(0x[0-9a-f]+|[0-9]+)$/i.test(text)) return "Write the word as 16 binary digits (0 and 1), not as a decimal or hexadecimal number.";
  return "Each line must be exactly 16 digits, each 0 or 1, for example 0000000000010101.";
}

/**
 * Reads a `.hack` file. Lines are trimmed; blank lines are ignored. Every other line must be exactly
 * 16 characters from {0, 1}. Never throws. `words` is filled only when there is no error.
 */
export function parseHack(text: string): HackParseResult {
  const diagnostics: Diagnostic[] = [];
  const words: number[] = [];
  let errors = 0;
  let truncated = false;

  const fail = (line: number, column: number, message: string, hint: string): void => {
    errors++;
    if (diagnostics.length < MAX_DIAGNOSTICS) {
      diagnostics.push({ severity: "error", message, line, column, hint });
    } else if (!truncated) {
      truncated = true;
      diagnostics.push({
        severity: "warning", line: 0, column: 0,
        message: `More than ${MAX_DIAGNOSTICS} problems were found; the rest are not listed.`,
        hint: "Fix the first ones and read the file again.",
      });
    }
  };

  const lines = text.split(/\r\n|\r|\n/);
  let tooLong = false;
  for (let index = 0; index < lines.length; index++) {
    const raw = lines[index];
    const trimmed = raw.trim();
    if (trimmed === "") continue;
    const lineNumber = index + 1;
    const offset = raw.length - raw.trimStart().length;
    if (!WORD_LINE.test(trimmed)) {
      const badAt = trimmed.search(/[^01]/);
      const shown = trimmed.length > 24 ? `${trimmed.slice(0, 24)}...` : trimmed;
      if (badAt >= 0) {
        fail(lineNumber, offset + badAt + 1,
          `Line ${lineNumber} ("${shown}") is not a 16-digit binary word: found "${trimmed[badAt]}" at column ${offset + badAt + 1}; only 0 and 1 are allowed.`,
          hintFor(trimmed));
      } else {
        fail(lineNumber, offset + 1,
          `Line ${lineNumber} has ${trimmed.length} binary digits; a Hack word has exactly 16.`,
          trimmed.length < 16
            ? "Pad the word with leading zeros so that it has 16 digits."
            : "Remove the extra digits: each line is exactly 16 digits, one word.");
      }
      continue;
    }
    if (words.length >= ROM_WORDS) {
      if (!tooLong) {
        tooLong = true;
        fail(lineNumber, 1,
          `Line ${lineNumber} is word ${ROM_WORDS + 1}, but the ROM holds only ${ROM_WORDS} words.`,
          "Shorten the program.");
      }
      continue;
    }
    words.push(parseInt(trimmed, 2));
  }

  const ok = errors === 0;
  return { ok, words: ok ? words : [], diagnostics };
}

/** Writes words as `.hack` text: 16 binary digits per line, each line ending in a newline (empty program: empty text). */
export function toHackText(words: ArrayLike<number>): string {
  let text = "";
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (!Number.isInteger(word) || word < 0 || word > 0xffff) {
      throw new RangeError(`Word ${i} is ${word}, which is not a 16-bit word (0..65535).`);
    }
    text += `${word.toString(2).padStart(16, "0")}\n`;
  }
  return text;
}
