import type { ChipPin, ChipPort, ChipSection, ChipSide, ChipSupplyKind } from "../types";

/** Pad and corner widths from the installed sky130_ef_io LEF (µm). */
export const PAD_WIDTH = { gpio: 80, analog: 75, supply: 75 } as const;
export const CORNER = 200;
export const RING_DEPTH = 210.965;
export const SIDES: ChipSide[] = ["south", "east", "north", "west"];
export const STANDARD_SUPPLIES: { name: string; kind: ChipSupplyKind; side: ChipSide }[] = [
  { name: "vccd", kind: "vccd", side: "east" }, { name: "vssd", kind: "vssd", side: "east" },
  { name: "vddio", kind: "vddio", side: "south" }, { name: "vssio", kind: "vssio", side: "south" },
  { name: "vdda", kind: "vdda", side: "west" }, { name: "vssa", kind: "vssa", side: "west" },
];

export function portBits(ports: Record<string, ChipPort>): { bit: string; direction: ChipPort["direction"] }[] {
  return Object.entries(ports).flatMap(([name, port]) => port.width === 1
    ? [{ bit: name, direction: port.direction }]
    : Array.from({ length: port.width }, (_, index) => ({ bit: `${name}[${index}]`, direction: port.direction })));
}

export function pinWidth(pin: ChipPin): number { return pin.kind === "analog" ? PAD_WIDTH.analog : PAD_WIDTH.gpio; }

export function sideUsage(chip: ChipSection): Record<ChipSide, number> {
  const usage = { south: 0, east: 0, north: 0, west: 0 } as Record<ChipSide, number>;
  for (const pin of chip.pins) usage[pin.side] += pinWidth(pin);
  for (const supply of chip.supplies) usage[supply.side] += PAD_WIDTH.supply;
  return usage;
}

/** Smallest square die (50 µm steps, at least 1000 µm) whose sides fit every pad between corners. */
/** Pad-ring outer edge to die edge: the 6 µm seal-ring band (default on) plus spacing. */
export const SEAL_RING_BAND = 6;
export const ringEdge = (chip: Pick<ChipSection, "edgeSpacing" | "sealRing">) => (chip.sealRing === false ? 0 : SEAL_RING_BAND) + (chip.edgeSpacing ?? 0);

export function requiredDie(chip: Pick<ChipSection, "pins" | "supplies" | "edgeSpacing" | "sealRing">): number {
  const usage = sideUsage({ dieArea: [0, 0, 0, 0], ...chip } as ChipSection);
  const longest = Math.max(...SIDES.map((side) => usage[side]));
  const needed = longest + 2 * CORNER + 2 * ringEdge(chip) + 40;
  return Math.max(1000, Math.ceil(needed / 50) * 50);
}

const identifier = (bit: string) => bit.replace(/\[(\d+)\]/, "$1").replace(/[^A-Za-z0-9_]/g, "_");

/** What is wrong with the name of a pin or a supply pad: the rule of the project file, in plain words. */
export const pinNameProblem = (name: string): string | null => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? null : "A pin name begins with a letter and holds only letters, digits and _.";

/** The pin that the build takes as the clock when none is chosen: the input pad of the design's clock. */
export const clockCarrier = (chip: Pick<ChipSection, "pins">, clockPort?: string) => chip.pins.find((pin) => pin.kind === "input" && pin.signal === clockPort)?.name;

/** A first, editable plan: every core bit gets a pad, supplies on fixed sides, `clockPort` (the clock of the design) or a usual clock name as the clock. */
export function autoPlan(ports: Record<string, ChipPort>, top = "chip_top", clockPort?: string): ChipSection {
  const bits = portBits(ports);
  const inputs = bits.filter((bit) => bit.direction === "input");
  const outputs = bits.filter((bit) => bit.direction === "output");
  const pins: ChipPin[] = [
    ...inputs.map((bit, index): ChipPin => ({ name: identifier(bit.bit), kind: "input", signal: bit.bit, side: index % 2 === 0 ? "south" : "west" })),
    ...outputs.map((bit, index): ChipPin => ({ name: identifier(bit.bit), kind: "output", signal: bit.bit, side: index % 2 === 0 ? "north" : "east", driveMode: "push_pull" })),
  ];
  const clock = inputs.find((bit) => bit.bit === clockPort) ?? inputs.find((bit) => /^(clk|clock|clk_i|i_clk)$/i.test(bit.bit));
  const chip: ChipSection = { top, dieArea: [0, 0, 1000, 1000], pins, supplies: STANDARD_SUPPLIES.map((item) => ({ ...item })), ...(clock ? { clockPin: identifier(clock.bit) } : {}) };
  const size = requiredDie(chip);
  return { ...chip, dieArea: [0, 0, size, size] };
}

export interface PadBox { name: string; kind: string; side: ChipSide; x: number; y: number; w: number; h: number }

/** Pad rectangles laid out like LibreLane's pad_cfg.tcl (even spacing between corners). */
export function padLayout(chip: ChipSection): PadBox[] {
  const [x0, y0, x1, y1] = chip.dieArea;
  const edge = ringEdge(chip);
  const boxes: PadBox[] = [];
  for (const side of SIDES) {
    const items = [
      ...chip.pins.filter((pin) => pin.side === side).map((pin) => ({ name: pin.name, kind: pin.kind, width: pinWidth(pin) })),
      ...chip.supplies.filter((supply) => supply.side === side).map((supply) => ({ name: supply.name, kind: supply.kind, width: PAD_WIDTH.supply })),
    ];
    const horizontal = side === "south" || side === "north";
    const span = (horizontal ? x1 - x0 : y1 - y0) - 2 * edge - 2 * CORNER;
    const used = items.reduce((sum, item) => sum + item.width, 0);
    const gap = Math.max(0, (span - used) / (items.length + 1));
    let position = edge + CORNER + gap;
    for (const item of items) {
      const along = position;
      if (side === "south") boxes.push({ name: item.name, kind: item.kind, side, x: x0 + along, y: y0 + edge, w: item.width, h: RING_DEPTH });
      if (side === "north") boxes.push({ name: item.name, kind: item.kind, side, x: x0 + along, y: y1 - edge - RING_DEPTH, w: item.width, h: RING_DEPTH });
      if (side === "west") boxes.push({ name: item.name, kind: item.kind, side, x: x0 + edge, y: y0 + along, w: RING_DEPTH, h: item.width });
      if (side === "east") boxes.push({ name: item.name, kind: item.kind, side, x: x1 - edge - RING_DEPTH, y: y0 + along, w: RING_DEPTH, h: item.width });
      position += item.width + gap;
    }
  }
  return boxes;
}
