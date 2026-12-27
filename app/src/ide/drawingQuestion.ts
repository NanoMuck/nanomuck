import type { ProjectInfo } from "../types";
import type { Question } from "./ask";
import { isDrawing, isEmptySheet, isRunCopy, simulatedCircuit } from "./simulatedCircuit";

/** The drawings beside which Run SPICE goes on with the circuit of the settings: the person has answered that once. */
const KEPT = "nanomuck.circuitsKept", MOST = 100;
const entry = (project: string, drawing: string, circuit: string) => [project.toLowerCase(), drawing, circuit].join("|");
function kept(): string[] {
  try { const saved: unknown = JSON.parse(localStorage.getItem(KEPT) ?? "[]"); return Array.isArray(saved) ? saved.filter((item): item is string => typeof item === "string") : []; } catch { return []; }
}

/** The question before Run SPICE simulates another circuit than the drawing on the screen, which the person takes for it.
 * Null: it is that circuit, it is empty, or the answer is known. `keep` remembers the answer for the circuit of the settings. */
export function drawingQuestion(project: ProjectInfo, path: string | null, source: string): { question: Question; keep: () => void } | null {
  const circuit = simulatedCircuit(project.descriptor);
  if (!circuit || !path || path === circuit || !isDrawing(path) || isRunCopy(path) || isEmptySheet(source)) return null;
  const key = entry(project.descriptorPath, path, circuit), name = (file: string) => file.split("/").at(-1)!;
  if (kept().includes(key)) return null;
  const [shown, set] = name(path) === name(circuit) ? [path, circuit] : [name(path), name(circuit)];
  return {
    question: { title: `Simulate the drawing or ${set}?`, message: `The drawing ${shown} is open, but this project simulates ${set}. Your answer is kept. Use this circuit, beside Run SPICE, changes it later.`, yes: `Simulate ${shown}`, other: `Simulate ${set}` },
    keep: () => { try { localStorage.setItem(KEPT, JSON.stringify([key, ...kept()].slice(0, MOST))); } catch { /* storage unavailable: it asks again */ } },
  };
}

/** Whether the simulated sheet has this drawing in it, also through other sheets: the run then simulates the drawing too, and there
 * is nothing to ask. A sheet names a part by its symbol, seen from its own folder or from the project's; the drawing has the symbol's
 * name. `files`: the paths of the project; only those are read. */
export async function hasDrawing(circuit: string | null, drawing: string, files: string[], read: (path: string) => Promise<string>): Promise<boolean> {
  const known = new Set(files), seen = new Set<string>(), pending = circuit && isDrawing(circuit) ? [circuit] : [];
  for (let sheet = pending.pop(); sheet; sheet = pending.pop()) {
    if (seen.has(sheet)) continue;
    seen.add(sheet);
    const text = await read(sheet).catch(() => ""), folder = sheet.includes("/") ? sheet.slice(0, sheet.lastIndexOf("/") + 1) : "";
    for (const [, symbol] of text.matchAll(/^C \{([^}]+)\.sym\}/gm)) {
      const places = [`${folder}${symbol}.sch`, `${symbol}.sch`].filter(place => known.has(place));
      if (places.includes(drawing)) return true;
      pending.push(...places);
    }
  }
  return false;
}
