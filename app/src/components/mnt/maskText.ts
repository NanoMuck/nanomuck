import type { MaskSet } from "../../api/mntClient";

/** The text of a mask set, in the form in which the service writes the file: a drawn shape stands on one line, or 1000 wires would be 18,000 lines. */
export function maskText(doc: MaskSet): string {
  const drawn = (doc as { drawn?: unknown } | null)?.drawn;
  if (!Array.isArray(drawn) || drawn.length === 0) return JSON.stringify(doc, null, 2);
  const plain = JSON.stringify(doc), lines: string[] = [];
  let mark = "shape";
  while (plain.includes(mark)) mark += "_"; // a name of the person's own must not be taken for a shape
  const short = drawn.map(group => Array.isArray(group?.polygons) ? { ...group, polygons: group.polygons.map((points: unknown) => `${mark}${lines.push(JSON.stringify(points)) - 1}`) } : group);
  return JSON.stringify({ ...doc, drawn: short }, null, 2).replace(new RegExp(`"${mark}(\\d+)"`, "g"), (_, line) => lines[Number(line)]);
}
