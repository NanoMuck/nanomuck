import { api } from "../api/client";
import type { PdkNode, ProjectInfo } from "../types";
import { pdkTitle } from "./gdsView";

/** A Magic drawing with nothing in it. Magic's technology has the name of the node (pdks.py, magic_tech), and the service opens the
 * file by it. magscale is the scale of the shapes: an empty cell has none, so only SKY130's usual line is written and Magic adds the
 * line of the others. */
export const emptyDrawing = (pdk: PdkNode) => `magic\ntech ${pdk}\n${pdk === "sky130A" ? "magscale 1 2\n" : ""}timestamp 0\n<< end >>\n`;

const HEAD = /^(magscale \d+ \d+|timestamp \d+|<< (checkpaint|properties|end) >>)$/;
/** The process of a drawing that holds nothing, or null. A line that is not known here counts as content, so nothing is ever lost. */
export function emptyDrawingOf(text: string): string | null {
  const [first, second, ...rest] = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const pdk = /^tech (\S+)$/.exec(second ?? "")?.[1];
  return first === "magic" && pdk && rest.every(line => HEAD.test(line)) ? pdk : null;
}

/** After the process of a project was changed: an empty drawing starts again in the new one, any other one is left as it is.
 * Null when they fit, or when there is no drawing to look at. */
export async function drawingFollows({ root, descriptor: { layout } }: ProjectInfo): Promise<{ again: boolean; words: string } | null> {
  if (!layout?.source.toLowerCase().endsWith(".mag")) return null;
  let text: string;
  try { text = await api.readFile(root, layout.source); } catch { return null; } // the tool says what is wrong with the file
  const drawn = /^tech (\S+)/m.exec(text)?.[1];
  if (!drawn || drawn === layout.pdk) return null;
  if (!emptyDrawingOf(text)) return { again: false, words: `The drawing ${layout.source} is made for ${pdkTitle(drawn)} and is not empty, so it stays as it is. The layout check refuses it until layout.pdk is ${pdkTitle(drawn)} again, or layout.source names another drawing.` };
  try { await api.writeFile(root, layout.source, emptyDrawing(layout.pdk), text); } catch (reason) {
    return { again: false, words: `The empty drawing ${layout.source} is still made for ${pdkTitle(drawn)}: ${reason instanceof Error ? reason.message : String(reason)} Apply once more to try again.` };
  }
  return { again: true, words: `The drawing ${layout.source} was empty, so it now starts with the layers of ${pdkTitle(layout.pdk)}.` };
}
