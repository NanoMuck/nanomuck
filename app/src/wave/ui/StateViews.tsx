/**
 * The states of a wave document (STA-01 to STA-04, docs/WAVEFORM_V2.md 3.3): empty, loading, error, limit and too small.
 * One component renders every row of the table from `strings.ts`; the document decides which row applies (`deriveState`).
 * Skeleton rows appear after 300 ms, the view is `aria-busy` while loading, progress is a `role="progressbar"`. An action
 * without a handler stays visible and says it is not available. `Show raw output` is only there when the host can show it.
 */
import { useEffect, useState } from "react";
import { Popover } from "../../ui/Popover";
import type { Issue } from "../model/types";
import { ACTION_LABELS, M3_SIGNALS_LINE, R7_ANALOG_LINE, STATES, S, fill, type StateActionId, type StateId } from "./strings";

export type StateParams = Readonly<Record<string, string | number | undefined>>;

export interface StateViewProps {
  id: StateId;
  params?: StateParams;
  /** The handler of each action the state offers (`Show raw output` calls the host's `onShowRaw`). */
  actions?: Partial<Record<StateActionId, () => void>>;
  /** Loading states: 0 to 100 when known, null when it is not (an indeterminate bar), absent for no bar. */
  progress?: number | null;
}

export const SKELETON_DELAY_MS = 300;

/** The words of a state: the title and the line with their values filled in, and the actions it offers. */
export function stateText(id: StateId, params: StateParams = {}): { title: string; line: string; actions: readonly StateActionId[] } {
  const text = STATES[id];
  const line = id === "M3" && params.reason === "signals" ? M3_SIGNALS_LINE : fill(id === "R7" && params.reason === "analog" ? R7_ANALOG_LINE : text.line, params);
  return { title: fill(text.title, params), line, actions: text.actions };
}

function useAfter(active: boolean, ms: number): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!active) { setLate(false); return undefined; }
    const timer = setTimeout(() => setLate(true), ms);
    return () => clearTimeout(timer);
  }, [active, ms]);
  return late;
}

export function StateView({ id, params = {}, actions = {}, progress }: StateViewProps) {
  const { title, line, actions: all } = stateText(id, params);
  const offered = all.filter((action) => action !== "raw" || actions.raw);
  const loading = id.startsWith("L") && id !== "L5";
  const skeleton = useAfter(loading, SKELETON_DELAY_MS);
  return (
    <section className={`wave-state wave-state-${id.slice(0, 1).toLowerCase()}`} data-state={id} aria-busy={loading ? true : undefined} aria-label={title || line}>
      <div className="wave-state-body">
        {title ? <p className="wave-state-title">{title}</p> : null}
        {line ? <p className="wave-state-line">{line}</p> : null}
        {progress !== undefined ? <ProgressBar label={title || line} value={progress} /> : null}
        {offered.length > 0 ? (
          <div className="wave-state-actions">
            {offered.map((action) => {
              const handler = actions[action];
              return (
                <button
                  key={action} type="button" className="wave-button" data-action={action} aria-disabled={handler ? undefined : true}
                  title={handler ? undefined : S.unavailable} onClick={() => handler?.()}
                >
                  {ACTION_LABELS[action]}
                </button>
              );
            })}
          </div>
        ) : null}
      </div>
      {skeleton ? <div className="wave-skeleton" aria-hidden="true">{[0, 1, 2, 3].map((row) => <div key={row} className="wave-skeleton-row" />)}</div> : null}
    </section>
  );
}

export function ProgressBar({ label, value }: { label: string; value: number | null }) {
  const pct = value === null ? undefined : Math.max(0, Math.min(100, Math.round(value)));
  return (
    <div className="wave-progress" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
      <div className="wave-progress-fill" style={pct === undefined ? undefined : { width: `${pct}%` }} data-indeterminate={pct === undefined ? true : undefined} />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Warning chips: status buttons that open a popover, never blocking

export interface IssueChip { id: string; label: string; text: string }

/** The chips of a finished model's issues: each kind once, with its count and the first line. */
export function issueChips(issues: readonly Issue[], counted: number, info: { name: string; end: string }): IssueChip[] {
  const kept = (kind: Issue["kind"]) => issues.filter((issue) => issue.kind === kind);
  const unseen = Math.max(0, counted - issues.length);
  const chips: IssueChip[] = [];
  if (kept("truncated").length > 0) chips.push({ id: "truncated", label: S.chips.truncated.label, text: fill(S.chips.truncated.text, { name: info.name, time: info.end }) });
  const skipped = kept("skipped-line");
  if (skipped.length > 0) {
    const first = skipped.reduce<number | null>((line, issue) => (issue.line !== null && (line === null || issue.line < line) ? issue.line : line), null);
    const n = skipped.length + unseen;
    chips.push({ id: "skipped", label: fill(S.chips.skipped.label, { n }), text: fill(S.chips.skipped.text, { n, k: first ?? "?" }) });
  }
  const order = kept("time-order");
  if (order.length > 0) chips.push({ id: "time-order", label: S.chips.timeOrder.label, text: fill(S.chips.timeOrder.text, { n: order.length }) });
  if (kept("phase-mismatch").length > 0) chips.push({ id: "phase", label: S.chips.phase.label, text: S.chips.phase.text });
  if (kept("inexact-time").length > 0) chips.push({ id: "inexact", label: S.chips.inexact.label, text: S.chips.inexact.text });
  return chips;
}

export function IssueChips({ chips }: { chips: readonly IssueChip[] }) {
  if (chips.length === 0) return null;
  return (
    <span className="wave-chips">
      {chips.map((chip) => (
        <Popover key={chip.id} label={chip.label} trigger={<span className="wave-chip">{chip.label}</span>} className="wave-chip-popover">{chip.text}</Popover>
      ))}
    </span>
  );
}
