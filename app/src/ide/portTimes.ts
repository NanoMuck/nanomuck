/** The names and values behind the two tables of Project settings that have one row for each port of the design. */

/** A port of the top module. `width` is null when the source writes it with a parameter or a type. */
export interface DesignPort { name: string; direction: "input" | "output" | "inout"; range: string; width: number | null }
/** Which times the chip build uses. `file`: where the table would be written, null when that does not help. `asks`: a person wrote something else there. */
export interface TimingUse { uses: "none" | "usual" | "file" | "table"; text: string; file: string | null; asks: boolean }
/** The answer of POST /api/v1/projects/port-timing. */
export interface PortTiming {
  top: string; ports: DesignPort[]; clocks: string[];
  /** Why the ports are not known. */ unread: string | null;
  /** The timing file that comes out of the table. */ sdc: string | null;
  /** Why it cannot be used for a build yet. */ held: string | null;
  notes: string[];
  /** Another field of the settings has a mistake, so there is no text. */ wrong: string | null;
  build: TimingUse | null;
}
export interface PortTimes { minNs?: number; maxNs?: number }

const PLAIN = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** A port with something in brackets behind its name: din[*], din[15:0], din[3]. */
const BITS = /^([A-Za-z_][A-Za-z0-9_]*)\s*\[\s*([^\]]*?)\s*\]$/;

/** The name of the whole port that is meant, or what to type in its place. */
export function readPortName(typed: string, ports: DesignPort[]): { name: string; problem?: undefined } | { name?: string; problem: string } {
  const text = typed.trim();
  if (!text) return { problem: "Write the name of a port, for example din." };
  if (PLAIN.test(text)) return { name: text };
  const bits = BITS.exec(text);
  if (!bits) return { problem: `"${text}" is no port name. Write only the name as it stands in the module, for example din.` };
  const [, name, inside] = bits, port = ports.find(item => item.name === name);
  const range = inside.replace(/\s/g, "");
  if (range === "*" || range === "" || (port && `[${range}]` === port.range.replace(/\s/g, ""))) return { name };
  return { name, problem: `Write ${name} in place of ${text}. An entry counts for the whole port, not for some of its bits.` };
}
/** The entries with "din[*]" and "din[15:0]" under the name of the port. A name that is there already, or that means only some bits, stays as it is. */
export function underPortNames<T>(value: Record<string, T>, ports: DesignPort[]): Record<string, T> {
  const taken = new Set(Object.keys(value));
  return Object.fromEntries(Object.entries(value).map(([typed, entry]) => {
    const { name, problem } = readPortName(typed, ports);
    if (typed === name || problem !== undefined || !name || taken.has(name)) return [typed, entry];
    taken.add(name);
    return [name, entry];
  }));
}

/** What is wrong with the two times of one port; null when they can be saved, or when there are none. */
export function timesProblem({ minNs, maxNs }: PortTimes): string | null {
  if (minNs === undefined && maxNs === undefined) return null;
  if (minNs === undefined) return "Fill in Min too. 0 is the careful value.";
  if (maxNs === undefined) return "Fill in Max too.";
  return minNs > maxNs ? "Min is larger than Max. Exchange them or correct one." : null;
}
/** What can be saved and will surprise. */
export function timesHint({ maxNs }: PortTimes, periodNs: number | undefined): string | null {
  return maxNs !== undefined && periodNs !== undefined && periodNs > 0 && maxNs >= periodNs
    ? `The clock period is ${periodNs} ns. A Max of ${maxNs} ns leaves no time inside the chip.` : null;
}
/** The start values of a table: what the build program takes for every port when nobody says more. */
export const USUAL_PERCENT = 20;
export const usualTimes = (periodNs: number | undefined): PortTimes => ({ minNs: 0, maxNs: periodNs && periodNs > 0 ? Number((periodNs * USUAL_PERCENT / 100).toPrecision(6)) : undefined });
