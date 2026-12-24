import type { ChipPin, ChipPort, ChipSection, ChipSide, ChipSupplyKind } from "../types";

/** Sizes from the installed sky130_ef_io LEF (µm): how wide a pad is, how far it reaches into the chip, and the corner cell. */
export const PAD_WIDTH = { gpio: 80, analog: 75, supply: 75 } as const;
const PAD_DEPTH = { gpio: 210.965, analog: 200, supply: 197.965 } as const;
export const CORNER = 200;
export const CORNER_HEIGHT = 204;
/** Free space (µm) that two pads keep at a corner, a cautious choice: CORNER_SPACE in daemon/nanomuckd/chip/planner.py. */
const CORNER_SPACE = 3;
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

/** Pad-ring outer edge to die edge: the 6 µm seal-ring band (default on) plus spacing. */
export const SEAL_RING_BAND = 6;
export const ringEdge = (chip: Pick<ChipSection, "edgeSpacing" | "sealRing">) => (chip.sealRing === false ? 0 : SEAL_RING_BAND) + (chip.edgeSpacing ?? 0);

/** The first square chip with room for every pad, also at the corners, in steps of 10 µm from 1000 µm on. No lower limit: the gap between the pads grows by whole micrometres, and each time the room at the corners falls back, so a larger chip can be too small again. */
export function requiredDie(chip: Pick<ChipSection, "pins" | "supplies" | "edgeSpacing" | "sealRing">): number {
  let size = 1000;
  while (size < 20000 && tooSmall({ ...chip, dieArea: [0, 0, size, size] } as ChipSection)) size += 10;
  return size;
}

/** The same pads with the load of the four sides made even: a pad moves only from the fullest side to the emptiest. Supply pads stay. */
export function spreadPads(chip: ChipSection): ChipSection {
  const pins = [...chip.pins];
  for (;;) {
    const usage = sideUsage({ ...chip, pins });
    const fullest = SIDES.reduce((one, other) => usage[other] > usage[one] ? other : one), emptiest = SIDES.reduce((one, other) => usage[other] < usage[one] ? other : one);
    const index = pins.map((pin) => pin.side === fullest && usage[fullest] > usage[emptiest] + pinWidth(pin)).lastIndexOf(true);
    if (index < 0) return { ...chip, pins };
    pins[index] = { ...pins[index], side: emptiest };
  }
}

/** The free length of a side between its two corner cells. */
export function betweenCorners(chip: Pick<ChipSection, "dieArea" | "edgeSpacing" | "sealRing">, side: ChipSide): number {
  const [x0, y0, x1, y1] = chip.dieArea;
  return (side === "south" || side === "north" ? x1 - x0 - 2 * CORNER : y1 - y0 - 2 * CORNER_HEIGHT) - 2 * ringEdge(chip);
}

/** Whether a side has more pads than room, or two pads stand closer than CORNER_SPACE at a corner. The service says which (planner.py). */
export function tooSmall(chip: ChipSection): boolean {
  const usage = sideUsage(chip);
  if (SIDES.some((side) => usage[side] > betweenCorners(chip, side))) return true;
  const boxes = padLayout(chip), flat = boxes.filter((box) => box.side === "south" || box.side === "north"), upright = boxes.filter((box) => box.side === "west" || box.side === "east");
  // The free space beside or above each other. A typed size can end between two steps of a float: the third decimal decides, as in the service.
  return flat.some((one) => upright.some((other) => Math.round(1000 * Math.max(one.x - other.x - other.w, other.x - one.x - one.w, one.y - other.y - other.h, other.y - one.y - one.h)) / 1000 < CORNER_SPACE));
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

/** The pads where LibreLane's pad_cfg.tcl puts them: whole micrometres between the pads, and what is left over at the two ends. */
export function padLayout(chip: ChipSection): PadBox[] {
  const [x0, y0, x1, y1] = chip.dieArea;
  const edge = ringEdge(chip);
  const boxes: PadBox[] = [];
  for (const side of SIDES) {
    const items = [
      ...chip.pins.filter((pin) => pin.side === side).map((pin) => ({ name: pin.name, kind: pin.kind as string, width: pinWidth(pin), depth: PAD_DEPTH[pin.kind === "analog" ? "analog" : "gpio"] as number })),
      ...chip.supplies.filter((supply) => supply.side === side).map((supply) => ({ name: supply.name, kind: supply.kind as string, width: PAD_WIDTH.supply as number, depth: PAD_DEPTH.supply as number })),
    ];
    const left = Math.max(0, betweenCorners(chip, side) - items.reduce((sum, item) => sum + item.width, 0));
    const gap = Math.floor(left / (items.length + 1));
    let along = edge + (side === "south" || side === "north" ? CORNER : CORNER_HEIGHT) + Math.floor((left - gap * (items.length - 1)) / 2);
    for (const { name, kind, width, depth } of items) {
      if (side === "south") boxes.push({ name, kind, side, x: x0 + along, y: y0 + edge, w: width, h: depth });
      if (side === "north") boxes.push({ name, kind, side, x: x0 + along, y: y1 - edge - depth, w: width, h: depth });
      if (side === "west") boxes.push({ name, kind, side, x: x0 + edge, y: y0 + along, w: depth, h: width });
      if (side === "east") boxes.push({ name, kind, side, x: x1 - edge - depth, y: y0 + along, w: depth, h: width });
      along += width + gap;
    }
  }
  return boxes;
}
