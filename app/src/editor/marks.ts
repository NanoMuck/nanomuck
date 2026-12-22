import type { Problem } from "../types";

/** A line of the open file that a run complains about. */
export type LineMark = { line: number; severity: "error" | "warning"; text: string };

/** The marks for `file`: what the current runs say about its lines, each with what to do. Findings of older runs mark nothing. */
export function marksOf(problems: readonly Problem[], file: string | null): LineMark[] {
  return problems.filter(problem => file && problem.file === file && problem.line && problem.scope !== "historical" && (problem.severity === "error" || problem.severity === "warning"))
    .map(problem => ({ line: problem.line!, severity: problem.severity as LineMark["severity"], text: problem.hint ? `${problem.message}\n${problem.hint}` : problem.message }));
}

/** The marks after typing: a line that was changed loses its mark, and the lines below keep theirs where they are now. */
export function marksAfter(marks: readonly LineMark[], changes: readonly { range: { startLineNumber: number; endLineNumber: number }; text: string }[]): LineMark[] {
  return [...changes].sort((one, other) => other.range.startLineNumber - one.range.startLineNumber).reduce<LineMark[]>((left, { range, text }) => {
    const by = text.split("\n").length - 1 - (range.endLineNumber - range.startLineNumber);
    return left.flatMap(mark => mark.line < range.startLineNumber ? [mark] : mark.line > range.endLineNumber ? [{ ...mark, line: mark.line + by }] : []);
  }, [...marks]);
}
