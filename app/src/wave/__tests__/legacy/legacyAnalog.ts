/**
 * FROZEN ORACLE: the legacy analog CSV parser, a verbatim copy of `parseAnalogCsv` from
 * app/src/components/AnalogWaveformViewer.tsx at 165bd55 (only `export` keywords added). Do not edit it and do not import
 * from the component. Known defects kept on purpose: one non-finite cell drops the whole row, quoted headers are not
 * understood, the x column is assumed first, plain arrays instead of typed columns.
 */

export interface AnalogTrace { name: string; values: number[] }
export interface AnalogData { time: number[]; traces: AnalogTrace[]; axis?: string }

export function parseAnalogCsv(source: string): AnalogData {
  const lines = source.trim().split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return { time: [], traces: [] };
  const headers = lines[0].split(",").map((value) => value.trim());
  const columns = headers.map(() => [] as number[]);
  for (const line of lines.slice(1)) {
    const values = line.split(",").map(Number);
    if (values.length !== headers.length || values.some((value) => !Number.isFinite(value))) continue;
    values.forEach((value, index) => columns[index].push(value));
  }
  return { axis: headers[0], time: columns[0], traces: headers.slice(1).map((name, index) => ({ name, values: columns[index + 1] })) };
}
