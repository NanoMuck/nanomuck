import type { CalcAnswer, Calculator } from "../../api/mntClient";
import type { Numbers } from "./calcMemory";
import { formatWhen } from "../../ide/dates";

type Table = NonNullable<CalcAnswer["table"]>;
const two = (value: number) => String(value).padStart(2, "0");
const cell = (value: unknown, separator: RegExp, instead: string) => String(value ?? "").replace(separator, instead);
const inUnit = (unit: string) => unit ? ` ${unit}` : "";

/** The table for a spreadsheet: a heading, tabs between the columns, all digits. */
export function copiedText({ columns, rows }: Table): string {
  return [columns, ...rows].map(row => row.map(value => cell(value, /\s+/g, " ")).join("\t")).join("\n");
}

export function keptPath(calculator: string, at: Date): string {
  return `mnt/results/${calculator}-${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}.csv`;
}

/**
 * One calculation as a file that a person can read. Everything but the table stands behind a #, so that the table can be
 * pasted into a calculator again. The inputs stay as they were typed; the results have all their digits.
 */
export function keptText(calc: Calculator, typed: Numbers, answer: CalcAnswer, at: Date): string {
  const inputs = calc.inputs.flatMap(input => {
    const text = (typed[input.key] ?? "").trim();
    if (input.kind !== "table") return [`${input.label}${input.unit ? ` (${input.unit})` : ""}: ${text || "no value"}`];
    const columns = input.columns.map((column, i) => column + (input.columnUnits[i] ? ` in ${input.columnUnits[i]}` : "")).join(", ");
    return text ? [`${input.label} (${columns}):`, ...text.split(/\r\n|\r|\n/).map(line => line.trim() && `  ${line}`)] : [`${input.label} (${columns}): no value`];
  });
  const results = answer.outputs.map(({ label, unit, value, valueLabel, note }) => `${label}: ${value === null ? `no value${note ? ` (${note})` : ""}` : `${value}${inUnit(unit)} (${valueLabel})`}`);
  const [day, time] = [formatWhen(at).slice(0, -6), formatWhen(at).slice(-5)];
  const remarks = [
    calc.title, `Kept from NanoMuck on ${day} ${at.getFullYear()}, ${time}`, `Formula: ${calc.formula.replace(/\s+/g, " ")}`,
    "", "Inputs, as typed", ...inputs, "", "Results", ...results, "",
    ...answer.warnings.map(text => `Warning: ${text.replace(/\s+/g, " ")}`),
    ...(answer.series.length ? ["The curve is not in this file: Calculate with the same inputs draws it again."] : []),
  ];
  const table = answer.table ? [answer.table.columns, ...answer.table.rows].map(row => row.map(value => cell(cell(value, /\s+/g, " "), /;/g, ",")).join(";")) : [];
  return [...remarks.map(line => `# ${line}`.trimEnd()), ...table].join("\n") + "\n";
}
