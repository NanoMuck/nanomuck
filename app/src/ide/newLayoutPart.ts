import type { ProjectInfo } from "../types";

type Draft = Partial<ProjectInfo["descriptor"]>;
const stem = (path: string) => path.split("/").at(-1)!.replace(/\.[^.]*$/, "");
const inProject = (path: string) => !/(^|\/)\./.test(path); // no recorded runs
/** The file of one of these endings (the first one that has it counts) with this name. */
const named = (files: readonly string[], name: string, endings: readonly string[]) => endings.flatMap(ending => files.filter(file => file.toLowerCase().endsWith(ending) && stem(file) === name))[0];

/**
 * The part "Analog layout & extraction" as it is added: the process of the project, its Magic drawing and the circuit of the same name.
 * `empty` is the part as the schema makes it; what the project does not say stays empty.
 */
export function newLayoutPart(empty: object, draft: Draft, paths: readonly string[]): object {
  const files = paths.filter(inProject), layouts = files.filter(file => /\.mag$/i.test(file));
  const circuit = (file: string) => named(files, stem(file), [".sch", ".spice", ".cir"]);
  // Magic writes every transistor as a file of its own beside the drawing, so the one with a circuit is asked for first.
  const source = layouts.find(circuit) ?? (layouts.length === 1 ? layouts[0] : ""), cell = source ? stem(source) : "";
  const pdk = draft.analog?.pdk ?? draft.asic?.pdk;
  return { ...empty, ...(pdk ? { pdk } : {}), source, cell, reference: { cell, spice: (source && circuit(source)) || "" } };
}

/** The simulation of the layout as it is ticked: the test that the drawn circuit already has. */
export function newLayoutTest(empty: object, draft: Draft): object {
  const { analog, layout } = draft;
  if (!analog) return empty;
  const compared = layout?.reference?.spice, bench = [analog.schematic, analog.netlist].find(file => file && file !== compared) ?? "";
  const { type, step, stop, signals } = analog.analysis;
  return { ...empty, bench, corner: analog.corner ?? "tt", ...(type === "transient" && step ? { analysis: { step, stop, signals: [...signals] } } : {}) };
}
