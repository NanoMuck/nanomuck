/**
 * The Choose signals dialog (PRF-05, docs/WAVEFORM_V2.md 3.3 States): a large file opens with its header only, and the user
 * picks which signals one pass keeps. The tree has check boxes (the top scope and the clock rows are chosen to begin with),
 * the summary says `{k} of {n} signals · about {proj}`, and Load is disabled with `Over the memory limit` while the projection
 * is above the budget. The dialog is the kit's Modal: a scrim, a trapped focus that returns to the opener, Esc and the named
 * close button. The projection is an estimate from the declared widths, scaled to the engine's projection of the whole file.
 */
import { useMemo, useState } from "react";
import { Modal } from "../../ui/Modal";
import { scopeTree } from "../model/hierarchy";
import { declCount, filterDecls, isAlias, keyAt, nameAt } from "../model/packed";
import type { PackedHeader } from "../model/types";
import { classifyName } from "../query/defaults";
import { SignalTree, formatCount } from "./SignalTree";
import { S, fill } from "./strings";

/** Model bytes of one signal per change: 4 for the time index plus the payload (the layout of B6). */
function weightOf(header: PackedHeader, decl: number): number {
  if (isAlias(header, decl)) return 0;
  const width = header.width[decl]!;
  return width <= 1 ? 5 : 4 + 4 * Math.ceil(width / 32);
}

export function sizeText(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return S.unknownSize;
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return `${unit === 0 ? Math.round(value) : Math.round(value * 10) / 10} ${units[unit]}`;
}

/** The first choice: the signals directly in the shallowest scope that has any, and the clock rows (at most 64) anywhere. */
export function defaultChoice(header: PackedHeader): Uint8Array {
  const chosen = new Uint8Array(declCount(header));
  const index = scopeTree(header);
  let best = -1;
  for (let s = 0; s < index.scopeCount; s++) {
    if (index.declStart[s + 1]! === index.declStart[s]!) continue;
    if (best < 0 || index.depth[s]! < index.depth[best]!) best = s;
  }
  for (let k = index.declStart[Math.max(0, best)]!; best >= 0 && k < index.declStart[best + 1]!; k++) chosen[index.decls[k]!] = 1;
  for (const word of ["clk", "clock"]) {
    for (const decl of filterDecls(header, word, { limit: 64 })) if (classifyName(nameAt(header, decl)) === "clock") chosen[decl] = 1;
  }
  return chosen;
}

export interface ChooseSignalsProps {
  open: boolean;
  header: PackedHeader;
  /** Model bytes of the whole file at its peak, as the engine projected them, and the budget it is compared with. */
  projectedAll: number;
  budget: number;
  /** The keys (path plus range) of the signals to keep: one pass loads exactly these. */
  onLoad(keys: string[]): void;
  onCancel(): void;
}

export function ChooseSignals(props: ChooseSignalsProps) {
  const { header } = props;
  const [selected, setSelected] = useState<Uint8Array>(() => defaultChoice(header));
  const total = declCount(header);
  const { count, weight, allWeight } = useMemo(() => {
    let k = 0;
    let w = 0;
    let all = 0;
    for (let d = 0; d < total; d++) {
      const x = weightOf(header, d);
      all += x;
      if (selected[d]) { k++; w += x; }
    }
    return { count: k, weight: w, allWeight: all };
  }, [header, selected, total]);
  const projection = allWeight > 0 ? (props.projectedAll * weight) / allWeight : 0;
  const over = projection > props.budget;
  const reason = count === 0 ? S.choose.none : over ? S.choose.over : undefined;
  const load = () => {
    const keys: string[] = [];
    for (let d = 0; d < total; d++) if (selected[d]) keys.push(keyAt(header, d));
    props.onLoad(keys);
  };
  return (
    <Modal
      open={props.open} title={S.choose.title} size={640} onClose={props.onCancel} secondary={S.choose.cancel}
      primary={reason === undefined ? { label: S.choose.load, onSelect: load } : { label: S.choose.load, onSelect: load, disabledReason: reason }}
    >
      <p className="wave-choose-summary" role="status" aria-live="polite">
        {fill(S.choose.summary, { k: formatCount(count), n: formatCount(total), proj: sizeText(projection) })}
      </p>
      <SignalTree header={header} activity={null} mode="choose" choose={{ selected, onChange: setSelected }} height={280} label={S.choose.list} />
    </Modal>
  );
}
