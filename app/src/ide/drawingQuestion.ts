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
