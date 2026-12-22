import { expect, it } from "vitest";
import type { CalcAnswer, Calculator } from "../../api/mntClient";
import { copiedText, keptPath, keptText } from "./keptResult";
// Node built-ins have no types here.
// @ts-ignore
const { readFileSync } = await import("node:fs");

const number = { minimum: null, maximum: null, choices: [], columns: [], columnUnits: [], optional: false, help: "", minRows: 1 };
const calc: Calculator = {
  id: "ebeam-dose-plan", title: "Dose plan", area: "ebeam", milestone: 1, summary: "", formula: "D_i = D_0 + i·ΔD", limits: [], sources: [], examples: [], outputs: [],
  inputs: [
    { ...number, key: "dose", label: "First dose", unit: "µC/cm²", kind: "number" }, { ...number, key: "resist", label: "Resist", unit: "", kind: "choice", choices: ["A"] },
    { ...number, key: "layers", label: "Layers", unit: "", kind: "table", columns: ["n", "thickness"], columnUnits: ["", "nm"] },
  ],
};
const output = (label: string, value: number | null, unit = "", note?: string) => ({ key: label, label, unit, value, valueLabel: "formula", note });
const answer: CalcAnswer = {
  calculator: calc.id, formula: calc.formula, limits: [], sources: [], label: "formula", warnings: ["The last field is close\nto the edge."],
  outputs: [output("Fields", 3), output("Highest dose", 0.1234567890123, "µC/cm²"), output("Overlap", null, "", "needs two layers")],
  series: [{ name: "Dose", xLabel: "", xUnit: "", yLabel: "", yUnit: "", points: [[0, 1]] }],
  table: { columns: ["field", "dose; first (µC/cm²)", "remark"], rows: [[1, 10.5, null], [2, 0.1234567890123, "centre; left"], [3, 1e-7, ""]] },
};
const at = new Date(2026, 11, 22, 9, 5, 7);

// The table reader of the service reads the same file (tests/daemon/test_mnt_calculators.py).
it("keeps the inputs as they were typed, the results and every row with all digits", () => {
  const file = readFileSync(new URL("../../../../tests/kept-result.csv", import.meta.url), "utf8").replaceAll("\r\n", "\n") as string;
  expect(keptText(calc, { dose: "10,5", layers: "2.3, 75\r\n\r\n# lamp 2\r\n1.38, 125\n" }, answer, at)).toBe(file);
});

it("writes a file without a table as well", () => {
  const text = keptText(calc, { dose: "1" }, { ...answer, table: null, series: [], warnings: [] }, at);
  expect(text.split("\n").filter(line => line && !line.startsWith("#"))).toEqual([]);
  expect(text).toContain("# Layers (n, thickness in nm): no value\n");
});

it("names the file after the calculator and the second", () => {
  expect(keptPath(calc.id, at)).toBe("mnt/results/ebeam-dose-plan-2026-12-22-090507.csv");
});

it("copies a table with tabs, for a spreadsheet", () => {
  expect(copiedText({ columns: ["a", "b\tc"], rows: [[1, null], [0.1234567890123, "x\ny"]] })).toBe("a\tb c\n1\t\n0.1234567890123\tx y");
});
