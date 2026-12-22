import { CircleCheck, CircleDashed, CircleX, Clock, LoaderCircle, TriangleAlert, type LucideIcon } from "lucide-react";
import { Tooltip } from "./Tooltip";
import { cx } from "./util";
import "./ui.css";

/** The fixed status vocabulary of the product. Nothing is "passed" without a saved run record (see the specification). */
export type ChipStatus = "passed" | "needs-review" | "failed" | "running" | "not-run" | "out-of-date";

export const CHIP_STATUSES: readonly ChipStatus[] = ["passed", "needs-review", "failed", "running", "not-run", "out-of-date"];
export const CHIP_WORDS: Record<ChipStatus, string> = {
  passed: "Passed", "needs-review": "Needs review", failed: "Failed", running: "Running", "not-run": "Not run", "out-of-date": "Out of date",
};
/** One icon shape per status, so colour is never the only signal. */
const ICONS: Record<ChipStatus, LucideIcon> = {
  passed: CircleCheck, "needs-review": TriangleAlert, failed: CircleX, running: LoaderCircle, "not-run": CircleDashed, "out-of-date": Clock,
};

export type ChipProps = {
  status: ChipStatus;
  /** Replaces the status word, for counts such as "8 passed". The status still decides icon and colour. */
  label?: string;
  /** A mark: icon and colour only. The word is the accessible name and the tooltip. */
  compact?: boolean;
  className?: string;
};

/** A status chip: pill, 20 px, tinted; icon + colour + word. It is never clickable, so it takes no event handlers. */
export function Chip({ status, label, compact = false, className }: ChipProps) {
  const Icon = ICONS[status];
  const word = label ?? CHIP_WORDS[status];
  const icon = <Icon size={compact ? 16 : 12} strokeWidth={compact ? 2 : 2.2} aria-hidden="true" className={status === "running" ? "ui-spin" : undefined} data-icon={status} />;
  if (compact) {
    return <Tooltip text={word}>
      <span className={cx("ui-chip", className)} data-status={status} data-compact="" role="img" aria-label={word}>{icon}</span>
    </Tooltip>;
  }
  return <span className={cx("ui-chip", className)} data-status={status}>{icon}<span>{word}</span></span>;
}
