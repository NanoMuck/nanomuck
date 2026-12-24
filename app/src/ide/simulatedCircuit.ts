import type { Job, ProjectInfo } from "../types";

type Descriptor = ProjectInfo["descriptor"];

/** The circuit that Run SPICE simulates: the drawing, else the circuit file. The service has the same rule (adapters/ngspice.py). */
export function simulatedCircuit(descriptor: Descriptor | undefined | null): string | null {
  return descriptor?.analog?.schematic ?? descriptor?.analog?.netlist ?? null;
}

export const isDrawing = (path: string) => /\.sch$/i.test(path);
/** Whether a drawing has no part yet. */
export const isEmptySheet = (source: string) => !/^C \{/m.test(source);
/** A file that Run SPICE can simulate. */
export const isCircuit = (path: string) => /\.(sch|cir|sp|spice)$/i.test(path);

/** A file that a run wrote for itself: the next run does not read it, and its commands end the simulator. */
export const isRunCopy = (path: string) => /^\.(wafersmith|siliconbench)\//i.test(path);

/** The circuit that a recorded run simulated. Older records of a project with a drawing and a circuit file name the circuit
 * file, although the drawing ran: there the command of Xschem tells. */
export function circuitOfRun(job: Pick<Job, "kind" | "benchId" | "commands">): string | null {
  if (job.kind !== "analog_simulation") return null;
  const drawn = job.commands?.find(command => command.includes("xschem"))?.at(-1);
  return drawn && isDrawing(drawn) ? drawn : job.benchId ?? null;
}

/** The project with this file as the circuit of Run SPICE. A circuit file takes the drawing out of the settings, because a
 * drawing goes first; a drawing leaves the circuit file there: Monte Carlo and RTL to SPICE use it. */
export function chooseCircuit(descriptor: Descriptor, path: string): Descriptor {
  const next = structuredClone(descriptor);
  if (!next.analog || isRunCopy(path)) return next;
  if (isDrawing(path)) next.analog.schematic = path;
  else { next.analog.netlist = path; delete next.analog.schematic; }
  return next;
}

const listed = (items: string[]) => items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

/** The saved signals that this circuit cannot have: their node or part is no word of its text. A net inside a part (x1.y) and
 * the numbered nets of a drawing (net1) do not stand in the text. */
function missingSignals(signals: string[], source: string): string[] {
  const words = new Set(source.toLowerCase().split(/[\s=(){},;'"]+/));
  return signals.filter(signal => {
    const name = /^[vi]\((.+)\)$/i.exec(signal)?.[1]?.toLowerCase();
    return name !== undefined && !name.includes(".") && !/^#?net\d+$/.test(name) && !words.has(name);
  });
}

/** What a person has to know after `chooseCircuit`; `descriptor` is the project before it, `source` the text of the file.
 * `signals`: the way to the analysis settings is needed. */
export function chosenCircuit(descriptor: Descriptor, path: string, source: string): { message: string; signals: boolean } {
  const parts = [`Run SPICE now simulates ${path.split("/").at(-1)}.`];
  const drawing = isDrawing(path), file = descriptor.analog?.netlist;
  const users = (drawing ? !file : file === path) ? [] : [descriptor.monteCarlo && "Monte Carlo", descriptor.simulation && "RTL to SPICE"].filter(Boolean) as string[];
  const use = users.length > 1 ? "use" : "uses";
  if (users.length) parts.push(drawing ? `${listed(users)} still ${use} ${file!.split("/").at(-1)}.` : `${listed(users)} ${use} this file too.`);
  const missing = missingSignals(descriptor.analog?.analysis.signals ?? [], source);
  if (missing.length) parts.push(`Check the signals in Analysis settings: ${listed(missing)} ${missing.length > 1 ? "are" : "is"} not in this circuit.`);
  return { message: parts.join(" "), signals: missing.length > 0 };
}
