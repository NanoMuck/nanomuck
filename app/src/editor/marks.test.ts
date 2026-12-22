import { expect, it } from "vitest";
import type { Problem } from "../types";
import { marksAfter, marksOf } from "./marks";

const problem = (over: Partial<Problem>) => ({ id: "1", source: "simulation", severity: "error", message: "syntax error, unexpected end", file: "rtl/a.v", line: 32, ...over }) as Problem;

it("marks the lines of the open file that the current runs complain about, with what to do", () => {
  const all = [problem({ hint: "Often a ; is missing at the end of the line before (line 31)." }), problem({ severity: "warning", line: 4, message: "Unused" }),
    problem({ file: "rtl/b.v" }), problem({ line: undefined }), problem({ scope: "historical" }), problem({ severity: "info" })];
  expect(marksOf(all, "rtl/a.v")).toEqual([
    { line: 32, severity: "error", text: "syntax error, unexpected end\nOften a ; is missing at the end of the line before (line 31)." }, { line: 4, severity: "warning", text: "Unused" }]);
  expect(marksOf(all, null)).toEqual([]);
});

it("takes the mark from a line that is changed, and moves the marks below with their lines", () => {
  const marks = marksOf([problem({ line: 5 }), problem({ line: 9 })], "rtl/a.v"), lines = (startLineNumber: number, endLineNumber: number, text: string) => marksAfter(marks, [{ range: { startLineNumber, endLineNumber }, text }]).map(mark => mark.line);
  expect(lines(5, 5, ";")).toEqual([9]);
  expect(lines(4, 4, ";")).toEqual([5, 9]);
  expect(lines(2, 2, "\n\n")).toEqual([7, 11]);
  expect(lines(1, 3, "")).toEqual([3, 7]);
  expect(marksAfter(marks, [{ range: { startLineNumber: 1, endLineNumber: 1 }, text: "\n" }, { range: { startLineNumber: 9, endLineNumber: 9 }, text: "x" }]).map(mark => mark.line)).toEqual([6]);
});
