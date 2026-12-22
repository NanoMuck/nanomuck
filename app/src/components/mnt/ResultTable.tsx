import { useState } from "react";
import type { CalcAnswer } from "../../api/mntClient";
import { useCopy } from "../CopyCommand";
import { copiedText } from "./keptResult";

const FIRST_ROWS = 500;
const amount = (rows: number) => `${rows.toLocaleString("en-US")} ${rows === 1 ? "row" : "rows"}`;

/** The table of a result in a box with its own scroll bar. Every row can be reached; a very long table is drawn in two steps. */
export function ResultTable({ table }: { table: NonNullable<CalcAnswer["table"]> }) {
  const [all, setAll] = useState(false);
  const { state, copy } = useCopy();
  const { columns, rows } = table;
  return <>
    <div className="mnt-result-table wide-table" role="region" aria-label="Result table" tabIndex={0}>
      <table className="ws-table"><thead><tr>{columns.map(c => <th key={c} scope="col">{c}</th>)}</tr></thead><tbody>{(all ? rows : rows.slice(0, FIRST_ROWS)).map((row, i) => <tr key={i}>{row.map((cell, j) => <td key={j}>{typeof cell === "number" ? Number(cell.toPrecision(6)) : String(cell ?? "")}</td>)}</tr>)}</tbody></table>
    </div>
    <div className="micro-actions">
      {!all && rows.length > FIRST_ROWS && <button type="button" onClick={() => setAll(true)}>Show all {amount(rows.length)}</button>}
      <button type="button" title="All rows with all digits, for a spreadsheet" onClick={() => void copy(copiedText(table))}>Copy the table</button>
      <span role="status">{state === "copied" ? `${amount(rows.length)} copied.` : state === "failed" ? "The clipboard is not available here. Keep the result in the project and copy it from the file." : ""}</span>
    </div>
  </>;
}
