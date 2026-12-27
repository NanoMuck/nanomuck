import type { PdkNode } from "../types";
import type { Point } from "./schematicParts";
import type { SheetPart } from "./schematicFile";
import { pdkTitle } from "./gdsView";

// The two usual transistors of a process, as the symbols of its kit for Xschem want them. Xschem writes the circuit from their fields: name=M1 W=1 L=0.15
// nf=1 of nfet_01v8.sym becomes "XM1 d g s b sky130_fd_pr__nfet_01v8 L=0.15 W=1 nf=1". Sizes count in micrometres here.
// A wire beside a pin looks connected and is not, so a kit stands here only with the places of its pins. Both kits are proven with the real Xschem and
// ngspice, n and p, also mirrored: the circuit and its curves are those of the same circuit written by hand.

export type FetKind = "n" | "p";
interface Kit { folder: string; model: string; /** What the kit writes behind a size. */ unit: "" | "u"; narrowest: number; shortest: number; /** How often the part is there, beside each other. */ copies: string }
const KITS: Partial<Record<PdkNode, Kit>> = {
  sky130A: { folder: "sky130_fd_pr", model: "fet_01v8", unit: "", narrowest: 0.42, shortest: 0.15, copies: "mult" },
  gf180mcuD: { folder: "symbols", model: "fet_03v3", unit: "u", narrowest: 0.22, shortest: 0.28, copies: "m" },
};
export type Fet = Kit & { kind: FetKind };
export const FET_NAMES: Record<FetKind, string> = { n: "n transistor", p: "p transistor" };
/** The processes whose transistors can be drawn. */
export const FET_PROCESSES = Object.keys(KITS) as PdkNode[];
/** The pins in the order of the circuit file. */
export const FET_PINS = ["Drain", "Gate", "Source", "Body"] as const;
/** Fields that the kit works out from the width and the fingers. */
export const FOLLOWS_WIDTH = ["ad", "as", "pd", "ps", "nrd", "nrs"];

/** Why no transistor can be put on a sheet of this project, or null. */
export function noTransistors(pdk: PdkNode | null | undefined): string | null {
  if (!pdk) return "Transistors come from the chip process of the project. Choose one in Project settings, Analog simulation.";
  return KITS[pdk] ? null : `NanoMuck cannot draw the transistors of ${pdkTitle(pdk)} yet. Write them in the circuit file (.cir), or draw them in Xschem.`;
}

/** The transistor that this part of a sheet is, or null. Only for the process of the project, and not for a turned one: where its pins are is not proven. */
export function fetOf({ symbol, rotation }: Pick<SheetPart, "symbol" | "rotation">, pdk: PdkNode | null | undefined): Fet | null {
  const kit = pdk && KITS[pdk], kind = kit && rotation === 0 && (["n", "p"] as const).find((one) => symbol === `${kit.folder}/${one}${kit.model}.sym`);
  return kind ? { ...kit, kind } : null;
}

/** A new one in the usual size: the shortest length, and the p transistor twice as wide, because it carries less current. */
export function newFet(kind: FetKind, pdk: PdkNode, name: string): { symbol: string; values: Record<string, string> } {
  const { folder, model, unit, shortest, copies } = KITS[pdk]!;
  return { symbol: `${folder}/${kind}${model}.sym`, values: { name, W: `${kind === "n" ? 1 : 2}${unit}`, L: `${shortest}${unit}`, nf: "1", [copies]: "1", model: `${kind}${model}`, spiceprefix: "X" } };
}

/** Its pins from the middle, in the order of FET_PINS. The drain of an n transistor is above, that of a p transistor below. */
export function fetPins({ kind }: Fet, { x, y, flip }: SheetPart): Point[] {
  const side = flip ? -20 : 20, drain = kind === "n" ? -30 : 30;
  return [{ x: x + side, y: y + drain }, { x: x - side, y }, { x: x + side, y: y - drain }, { x: x + side, y }];
}

const SCALE: Record<string, number> = { u: 1, n: 1e-3, "": 1e6 };
/** A size of the file in micrometres, or null for a formula, a name and what the kit would read as something else. */
export function micrometres(written: string | undefined, { unit }: Kit): number | null {
  const [, number, letter] = /^(\d+\.?\d*|\.\d+)([un]?)$/.exec(written ?? "") ?? [];
  if (number === undefined || !unit && letter) return null;
  return Number((Number(number) * (unit ? SCALE[letter!]! : 1)).toPrecision(9));
}
/** The narrowest transistor of so many fingers: each of them needs the lowest width of the kit. */
export const narrowest = (fet: Fet, fingers: number) => Number((fet.narrowest * fingers).toFixed(6));
export const mostFingers = (fet: Fet, width: number) => Math.max(1, Math.floor(width / fet.narrowest + 1e-6));

/** Its size in words, or as W/L beside the sign. */
export function fetSize(fet: Fet, { W = "", L = "", nf = "1" }: Record<string, string>, words = false): string {
  const [wide, long] = [W, L].map((written) => { const size = micrometres(written, fet); return size === null ? written : words ? `${size} µm` : String(size); });
  return words ? `width ${wide} length ${long}${nf === "1" ? "" : ` fingers ${nf}`}` : `${wide}/${long}${nf === "1" ? "" : ` nf=${nf}`}`;
}
