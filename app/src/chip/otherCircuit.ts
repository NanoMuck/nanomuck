import type { ChipPin, ChipPort, ChipSection, DesignHierarchy } from "../types";
import { autoPlan, requiredDie, SIDES, sideUsage, tooSmall } from "./plan";

type Ports = Record<string, ChipPort>;
const signalsOf = (pin: ChipPin): string[] => (pin.kind === "inout" ? [pin.in, pin.out, pin.oe] : [pin.signal]).filter((signal): signal is string => Boolean(signal));
/** The signal as `autoPlan` writes it, and its direction; null when the circuit does not have it. A port of one bit may be written with [0], as in _bit of daemon/nanomuckd/chip/planner.py. */
const find = (ports: Ports, signal: string): { bit: string; direction: ChipPort["direction"] } | null => {
  const [, name, bit] = /^(.*?)(?:\[(\d+)\])?$/.exec(signal)!, port = ports[name!];
  if (!port || (bit === undefined ? port.width !== 1 : Number(bit) >= port.width)) return null;
  return { bit: port.width === 1 ? name! : `${name}[${Number(bit)}]`, direction: port.direction };
};

/** The signals of a plan that the circuit at the top does not have, each once. With one of them the plan cannot be built, whatever its size is. */
export const strangers = (chip: ChipSection, ports: Ports): string[] =>
  [...new Set([...chip.pins.flatMap(signalsOf), ...Object.keys(chip.tieInputs ?? {})])].filter((signal) => !find(ports, signal));

/** Whether the circuit has the signals of a pad, and in the direction of the pad. */
const fits = (pin: ChipPin, ports: Ports): boolean => signalsOf(pin).every((signal) => {
  const found = find(ports, signal);
  return found && (pin.kind === "analog" || found.direction === (pin.kind === "output" || (pin.kind === "inout" && signal !== pin.in) ? "output" : "input"));
});

/** a, b, c and 4 more. */
export const listed = (names: string[], most = 3): string => {
  const said = names.length > most ? [...names.slice(0, most), `${names.length - most} more`] : names;
  return said.length > 1 ? `${said.slice(0, -1).join(", ")} and ${said.at(-1)}` : said.join("");
};

/** The one module of the project whose ports have every signal of the plan. None or several: not told. */
export function fitsModule(chip: ChipSection, definitions: DesignHierarchy["definitions"], top: string): { name: string; file: string } | null {
  const names = [...new Set(chip.pins.flatMap(signalsOf).map((signal) => signal.replace(/\[.*$/, "")))];
  const found = Object.entries(definitions ?? {}).filter(([name, { ports }]) => name !== top && names.length > 0 && names.every((wanted) => ports.some((port) => port.name === wanted)));
  return found.length === 1 ? { name: found[0]![0], file: found[0]![1].file } : null;
}

export interface TakenOver { chip: ChipSection; kept: number; gone: number; added: number; resized: boolean }
/** The same plan for the circuit that is at the top now: pads whose signals it has stay where they are, its other ports get new pads, and the supply pads and the settings stay. The size grows only when the pads do not fit. */
export function takeOver(chip: ChipSection, ports: Ports, clockPort?: string): TakenOver {
  const kept = chip.pins.filter((pin) => fits(pin, ports)), used = new Set(kept.flatMap(signalsOf).map((signal) => find(ports, signal)!.bit));
  const ties = Object.fromEntries(Object.entries(chip.tieInputs ?? {}).filter(([signal]) => find(ports, signal)?.direction === "input")), tied = new Set(Object.keys(ties).map((signal) => find(ports, signal)!.bit));
  const pins = [...kept], names = new Set([...pins, ...chip.supplies].map((pad) => pad.name)), fresh = autoPlan(ports, chip.top, clockPort);
  for (const pin of fresh.pins.filter((item) => !used.has(item.signal!) && !tied.has(item.signal!))) {
    let name = pin.name;
    for (let count = 2; names.has(name); count++) name = `${pin.name}_${count}`;
    names.add(name);
    const usage = sideUsage({ ...chip, pins }), side = SIDES.reduce((one, other) => usage[other] < usage[one] ? other : one);
    pins.push({ ...pin, name, side });
  }
  const { clockPin, resetPin, tieInputs: _ties, coreArea, ...rest } = chip, is = (name?: string) => name !== undefined && kept.some((pin) => pin.name === name);
  const carries = fresh.pins.find((pin) => pin.name === fresh.clockPin)?.signal, clock = is(clockPin) ? clockPin : pins.find((pin) => pin.kind === "input" && pin.signal === carries)?.name;
  const next: ChipSection = { ...rest, pins, ...(clock ? { clockPin: clock } : {}), ...(is(resetPin) ? { resetPin } : {}), ...(Object.keys(ties).length ? { tieInputs: ties } : {}) };
  const resized = tooSmall(next), size = resized ? requiredDie(next) : 0;
  return { chip: resized ? { ...next, dieArea: [0, 0, size, size] } : { ...next, ...(coreArea ? { coreArea } : {}) }, kept: kept.length, gone: chip.pins.length - kept.length, added: pins.length - kept.length, resized };
}
