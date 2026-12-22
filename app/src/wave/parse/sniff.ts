/**
 * Format detection from the first bytes of a source and its file name (docs/WAVEFORM_V2.md 3.3 states M4 and R1, 5.4).
 *
 * `sniffFormat` never reads more than the head it is given (4 KiB is plenty) and never throws. It answers what the
 * bytes look like; `resolveFormat` combines that with the format a host asked for:
 *   - `fst` (and `ghw`, compressed files): by file name only, the host shows state M4 without fetching anything;
 *   - `binary`: a file whose first 24 bytes are not text (state M4 as well);
 *   - `vcd`: the first token starts with `$` (a `$date`, `$timescale`, `$scope` ... command);
 *   - `csv`: text whose first line holds a separator and does not start with `$`;
 *   - `unknown`: anything else (a log file named `.vcd` is `unknown`, the VCD parser then says `not-a-vcd`).
 */
import type { WaveFormat } from "../model/types";

export type SniffedFormat = "vcd" | "csv" | "fst" | "binary" | "unknown";

export interface Sniff {
  format: SniffedFormat;
  /** Lower-case extension without the dot, "" when the name has none. */
  extension: string;
  /** The head is empty (a zero-byte file). */
  empty: boolean;
}

const BINARY_EXTENSIONS = new Set(["fst", "ghw", "gz", "zip", "bz2", "xz", "zst", "lz4", "7z", "raw", "bin"]);

export function extensionOf(name: string | undefined): string {
  if (!name) return "";
  const base = name.split(/[\\/]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  return dot < 0 ? "" : base.slice(dot + 1).toLowerCase();
}

/** True when the first (up to 24) bytes read as text: no NUL, and nearly all printable ASCII, whitespace or UTF-8. */
function looksLikeText(head: Uint8Array, start: number): boolean {
  const end = Math.min(head.length, start + 24);
  let odd = 0;
  for (let i = start; i < end; i++) {
    const b = head[i]!;
    if (b === 0) return false;
    const printable = b === 9 || b === 10 || b === 13 || (b >= 32 && b < 127) || b >= 128;
    if (!printable) odd++;
  }
  return odd * 10 <= (end - start);
}

export function sniffFormat(head: Uint8Array, name?: string): Sniff {
  const extension = extensionOf(name);
  if (BINARY_EXTENSIONS.has(extension)) return { format: extension === "fst" ? "fst" : "binary", extension, empty: head.length === 0 };
  if (head.length === 0) return { format: "unknown", extension, empty: true };
  let start = 0;
  if (head.length >= 3 && head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) start = 3;
  if (!looksLikeText(head, start)) return { format: "binary", extension, empty: false };
  let i = start;
  while (i < head.length && (head[i] === 32 || head[i] === 9 || head[i] === 10 || head[i] === 13)) i++;
  if (i >= head.length) return { format: "unknown", extension, empty: false };
  if (head[i] === 0x24) return { format: "vcd", extension, empty: false };
  // The first line of a CSV holds a separator (comma, semicolon or tab) and no `$` command.
  let eol = i;
  while (eol < head.length && head[eol] !== 10 && head[eol] !== 13) eol++;
  for (let k = i; k < eol; k++) {
    const b = head[k]!;
    if (b === 0x2c || b === 0x3b || b === 0x09) return { format: "csv", extension, empty: false };
  }
  return { format: "unknown", extension, empty: false };
}

/**
 * The format to parse with. An explicit `vcd` or `csv` request wins; `auto` takes what the bytes look like, then the
 * extension; anything else is `unknown` (the host shows R1 for a VCD that is none, M4 for `fst` and `binary`).
 */
export function resolveFormat(requested: WaveFormat | undefined, sniff: Sniff): SniffedFormat {
  if (requested === "vcd" || requested === "csv") return sniff.format === "binary" || sniff.format === "fst" ? sniff.format : requested;
  if (sniff.format !== "unknown") return sniff.format;
  if (sniff.extension === "vcd") return "vcd";
  if (sniff.extension === "csv") return "csv";
  return "unknown";
}
