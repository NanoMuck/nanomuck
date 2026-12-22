/**
 * Hands an export to the person: a download (the mechanism `RunReviewExport` uses) or the clipboard; and the text of
 * Copy values (docs/WAVEFORM_V2.md EXP-04): `Time` first, then one line per row in the row's radix, tab separated; with
 * two cursors the columns are A, B and the difference (numbers only). Text that a spreadsheet would run as a formula gets
 * a leading apostrophe, as in the CSV export.
 */
import { S } from "../ui/strings";
import type { CsvCell } from "./csv";

export function downloadBlob(name: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name.replace(/[^A-Za-z0-9._ -]/g, "_");
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const downloadCsv = (name: string, parts: readonly string[]): void => downloadBlob(name, new Blob([...parts], { type: "text/csv;charset=utf-8" }));

export async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}

/** The blob may still be rendering: the promise is handed over inside the user gesture. */
export async function copyImage(blob: Promise<Blob>): Promise<boolean> {
  try { await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]); return true; } catch { return false; }
}

/** `build/counter.vcd` becomes `counter.png`. */
export const exportName = (source: string, extension: "png" | "csv"): string => `${(source.split(/[\\/]/).pop() ?? "").replace(/\.[^.]*$/, "") || "waveform"}.${extension}`;

export interface ValueRow {
  name: string;
  at(time: number): CsvCell;
}

const safe = (cell: CsvCell): string => {
  const text = cell.text.replace(/[\t\r\n]+/g, " ");
  return !cell.numeric && /^[=+\-@]/.test(text) ? `'${text}` : text;
};
const difference = (a: CsvCell, b: CsvCell): string => {
  if (!a.numeric || !b.numeric) return "";
  if (/^-?\d+$/.test(a.text) && /^-?\d+$/.test(b.text)) return (BigInt(b.text) - BigInt(a.text)).toString();
  const delta = Number(b.text) - Number(a.text);
  return Number.isFinite(delta) ? String(Number(delta.toPrecision(12))) : "";
};

export function valuesText(rows: readonly ValueRow[], a: number, b: number | null, time: (t: number) => string, x: string = S.export.time): string {
  const name = (row: ValueRow): string => safe({ text: row.name, numeric: false });
  const label = name({ name: x, at: () => ({ text: "", numeric: false }) });
  const lines = b === null
    ? [`${label}\t${time(a)}`, ...rows.map((row) => `${name(row)}\t${safe(row.at(a))}`)]
    : [
      `\tA\tB\t${S.export.delta}`, `${label}\t${time(a)}\t${time(b)}\t${time(b - a)}`,
      ...rows.map((row) => { const va = row.at(a), vb = row.at(b); return `${name(row)}\t${safe(va)}\t${safe(vb)}\t${difference(va, vb)}`; }),
    ];
  return `${lines.join("\n")}\n`;
}
