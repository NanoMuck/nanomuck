/** "Use in an analog circuit…" in the menus of the rows and of the signal browser. The host makes the source. */
import type { MenuEntry } from "../../ui/Menu";
import { keyAt, pathAt } from "../model/packed";
import type { PackedHeader } from "../model/types";
import type { RowView } from "../state/selectors";
import { S } from "./strings";

interface Wires { path: string; width: number }

/** One wire needs its number: `count` with the label `count [3]` is `count[3]`. */
const withNumber = (path: string, label: string): string => {
  const number = /\[-?\d+\]$/.exec(label.trim())?.[0] ?? "";
  return path.endsWith(number) ? path : path + number;
};
export const signalOfRow = (view: Pick<RowView, "path" | "label" | "width">): Wires =>
  ({ path: view.width === 1 ? withNumber(view.path, view.label) : view.path, width: view.width });
export const signalOfDecl = (header: PackedHeader, decl: number): Wires => {
  const width = header.width[decl]!, path = pathAt(header, decl);
  return { path: width === 1 ? withNumber(path, keyAt(header, decl)) : path, width };
};

/** The entry, or none in a document whose host has no circuit to offer. */
export const toAnalogEntry = (use: ((signal: Wires) => void) | undefined, signal: () => Wires): MenuEntry[] =>
  use ? [{ kind: "item", id: "to-analog", label: S.tree.toAnalog, onSelect: () => use(signal()) }] : [];
