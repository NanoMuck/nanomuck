// A recorded digital signal as a source of a circuit: what the service knows about it, and the line for the netlist.
import { HTTP_BASE } from "../api/client";
import { readRefusal, RequestError } from "../api/requestError";

/** One recorded wave: the run and its .vcd. */
export interface RecordedWave { job: string; artifactPath: string }
export interface SignalDefaults {
  /** The voltage of a 1 in this project; null when the project does not say it. */ highVolts: number | null;
  /** The run that was asked for, else the newest that passed; null without one. */ run: (RecordedWave & { name: string }) | null;
  signals: { name: string; width: number }[];
  /** Signals beyond the list. */ more: number;
}

export async function signalDefaults(descriptorPath: string, wave?: RecordedWave): Promise<SignalDefaults> {
  const query = new URLSearchParams({ descriptorPath, ...wave });
  const response = await fetch(`${HTTP_BASE}/api/v1/mixed/defaults?${query}`);
  if (!response.ok) throw new RequestError(await readRefusal(response));
  return await response.json() as SignalDefaults;
}

/** The most wires that one source file takes. */
export const MAX_WIRES = 32;

/** A name for the circuit from the name of the signal: "top.count[0]" -> "COUNT_0". */
export function nodeName(signal: string): string {
  const last = signal.split(".").at(-1)!.replace(/\[(\d+)\]$/, "_$1").replace(/\[.*$/, "");
  return last.replace(/[^A-Za-z0-9_]+/g, "_").replace(/^[^A-Za-z]+|_+$/g, "").toUpperCase().slice(0, 60);
}

/** The netlist with this line before its .end, or at its end when it has none. A line that is there already is not written again. */
export function withIncludeLine(netlist: string, line: string): string {
  const lines = netlist.split("\n"), ending = netlist.includes("\r\n") ? "\r" : "";
  if (lines.some(one => one.trim() === line)) return netlist;
  const end = lines.map(one => /^\s*\.end\s*$/i.test(one)).lastIndexOf(true);
  if (end >= 0) lines.splice(end, 0, line + ending);
  else if (lines.at(-1) === "") lines.splice(-1, 0, line + ending);
  else return `${netlist}${ending}\n${line}${ending}\n`;
  return lines.join("\n");
}
