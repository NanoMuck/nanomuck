/**
 * Groups, dividers and renaming (SIG-05, docs/WAVEFORM_V2.md 3.1): pure edits of the row list the reducer keeps. One level only
 * (a group holds signals, never another group). A group's key is `group:<name>` and a divider's `divider:<label>`, so a name
 * is unique among groups and a label among dividers; every function says why it refused instead of throwing.
 */
import type { ViewRow } from "../../model/types";
import { rowKeyOf } from "../../state/selectors";
import { S } from "../strings";

/** A name no longer than this is kept; the saved view allows 512 characters. */
export const MAX_NAME = 128;

function takenNames(rows: readonly ViewRow[], type: "group" | "divider"): Set<string> {
  const names = new Set<string>();
  for (const row of rows) if (row.type === type) names.add(row.type === "group" ? row.name : row.label);
  return names;
}

/** `Group 1`, `Group 2`...: the smallest number whose name is free (a divider counts its own labels). */
export function nextName(rows: readonly ViewRow[], type: "group" | "divider"): string {
  const taken = takenNames(rows, type);
  const base = type === "group" ? S.digital.groupBase : S.digital.dividerBase;
  for (let n = 1; ; n++) if (!taken.has(`${base} ${n}`)) return `${base} ${n}`;
}

export interface RowsEdit { rows: ViewRow[]; /** The key to select afterwards. */ key: string }

/** Moves the selected signal rows into a new group at the place of the first one; groups left empty vanish. Null when nothing is selected. */
export function groupSelected(rows: readonly ViewRow[], selected: ReadonlySet<string>, name: string): (RowsEdit & { moved: number }) | null {
  const picked: ViewRow[] = [];
  const out: ViewRow[] = [];
  let at = -1;
  for (const row of rows) {
    if (row.type === "signal") {
      if (selected.has(rowKeyOf(row))) { if (at < 0) at = out.length; picked.push(row); } else out.push(row);
    } else if (row.type === "group") {
      const keep: ViewRow[] = [];
      let touched = false;
      for (const child of row.rows) {
        if (child.type === "signal" && selected.has(rowKeyOf(child))) { picked.push(child); touched = true; } else keep.push(child);
      }
      if (!touched) { out.push(row); continue; }
      if (keep.length > 0) { out.push({ ...row, rows: keep }); if (at < 0) at = out.length; } else if (at < 0) at = out.length;
    } else out.push(row);
  }
  if (picked.length === 0) return null;
  out.splice(Math.max(0, at), 0, { type: "group", name, collapsed: false, rows: picked });
  return { rows: out, key: `group:${name}`, moved: picked.length };
}

/** Dissolves every group that is selected or holds a selected row; the rows stay where the group was. Null when there is none. */
export function ungroupSelected(rows: readonly ViewRow[], selected: ReadonlySet<string>): { rows: ViewRow[]; keys: string[] } | null {
  const out: ViewRow[] = [];
  const keys: string[] = [];
  let changed = false;
  for (const row of rows) {
    if (row.type === "group" && (selected.has(rowKeyOf(row)) || row.rows.some((child) => selected.has(rowKeyOf(child))))) {
      changed = true;
      for (const child of row.rows) { out.push(child); keys.push(rowKeyOf(child)); }
    } else out.push(row);
  }
  return changed ? { rows: out, keys } : null;
}

/** A divider after the top-level row that holds `afterKey` (at the end when there is none). */
export function addDivider(rows: readonly ViewRow[], afterKey: string | null): RowsEdit {
  const label = nextName(rows, "divider");
  const at = afterKey === null ? -1 : rows.findIndex((row) => rowKeyOf(row) === afterKey || (row.type === "group" && row.rows.some((child) => rowKeyOf(child) === afterKey)));
  const out = rows.slice();
  out.splice(at < 0 ? out.length : at + 1, 0, { type: "divider", label });
  return { rows: out, key: `divider:${label}` };
}

/** Opens or closes a group; null when `key` is not a group. */
export function setCollapsed(rows: readonly ViewRow[], key: string, collapsed: boolean): ViewRow[] | null {
  let changed = false;
  const next = rows.map((row) => {
    if (row.type !== "group" || rowKeyOf(row) !== key || row.collapsed === collapsed) return row;
    changed = true;
    return { ...row, collapsed };
  });
  return changed ? next : null;
}

export type RenameResult = RowsEdit | { error: "empty" | "taken" | "kind" };

/** Renames a group or a divider. The key follows the name, so a name that another row of the same kind has is refused. */
export function renameRow(rows: readonly ViewRow[], key: string, text: string): RenameResult {
  const name = text.trim().slice(0, MAX_NAME);
  const target = rows.find((row) => rowKeyOf(row) === key);
  if (!target || target.type === "signal") return { error: "kind" };
  if (name === "") return { error: "empty" };
  const current = target.type === "group" ? target.name : target.label;
  if (name === current) return { rows: rows.slice(), key };
  if (takenNames(rows, target.type).has(name)) return { error: "taken" };
  const next = rows.map((row) => (row === target ? (target.type === "group" ? { ...target, name } : { ...target, label: name }) : row));
  return { rows: next, key: target.type === "group" ? `group:${name}` : `divider:${name}` };
}

/** How many signal rows a group holds (for its summary line). */
export const groupSize = (row: ViewRow): number => (row.type === "group" ? row.rows.filter((child) => child.type === "signal").length : 0);
