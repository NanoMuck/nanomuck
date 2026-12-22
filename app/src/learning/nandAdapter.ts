// The engine and lessons (Codex) as the workbench uses them; TypeScript checks them against
// the contract here.
import type { GateLesson, LearningEngine } from "./contract";
import { gateLessons, nandIntroduction } from "./gateLessons";
import { evaluateChip, parseChip, verifyTruthTable } from "./nandCore";

export const nandEngine: LearningEngine = { parseChip, evaluateChip, verifyTruthTable };
export const nandLessons: GateLesson[] = gateLessons;
export const nandIntro: GateLesson = nandIntroduction;
