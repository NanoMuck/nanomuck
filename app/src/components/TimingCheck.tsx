import { timingSaid } from "../ide/nextStep";
import type { ProjectResult } from "../types";
import { Button, Chip, type DisabledState } from "../ui";
import { resultChip } from "./Dashboard";
import { Explain } from "./Prose";
import "./timing-check.css";

/**
 * The times before the layout: a build that ends after the gates are made and timed. One button starts it, on the page ASIC flow and
 * beside the timing paths. It is an estimate, and it says so. Nothing is drawn for a flow without this step (`check` is null).
 */
export function TimingCheck({ check, blocked, onRun, onShow, fix }: { /** What one press can do about what the check found. Not shown for a check of an older state. */ fix?: { label: string; title: string; onPress: () => void } | null; check: ProjectResult | null | undefined; /** Why it cannot start now. */ blocked?: string | null; onRun: () => void; /** Shows the paths; without it something beside this does. */ onShow?: () => void }) {
  if (!check) return null;
  const why = check.state === "running" ? "It is running." : blocked;
  const disabled: DisabledState = why ? { disabled: true, disabledReason: why } : {};
  const { path, size, took } = timingSaid(check), now = check.state !== "running" && check.state !== "stale";
  return <section className="timing-check" aria-label="Timing before layout">
    <div className="timing-check-head"><strong>Timing before layout</strong><Chip {...resultChip(check)} /></div>
    <p>Does your logic fit into one clock period?</p>
    <p>{took ? `The last check took ${took}.` : "A small design needs seconds, a large one minutes."}</p>
    {check.state !== "not_run" && <p>{check.detail}</p>}
    {now && path?.text && <p>{path.text}</p>}
    {now && path?.next && <p>{path.next}</p>}
    {now && size && <p className={size.small ? "timing-check-size" : undefined}>{size.text}</p>}
    <div className="timing-check-actions"><Button size={28} variant="secondary" onClick={onRun} {...disabled}>Check the timing</Button>
      {fix && check.job && check.state !== "stale" && check.state !== "running" && <Button size={28} variant="secondary" title={fix.title} onClick={fix.onPress}>{fix.label}</Button>}
      {onShow && check.job && ["review", "passed", "stale"].includes(check.state) && <Button size={28} variant="ghost" onClick={onShow}>Show the paths</Button>}</div>
    <small>{check.routed ? "Stopped before the last checks. It does not replace the build." : "An estimate without the wires. It does not replace the build."}{" "}
      <Explain label="About these times">{check.routed ? "The wires are in these times. But the run stopped before the last checks of the chip."
        : "The wires are not in it yet: they make the chip slower. The build also puts in stronger gates: they make it faster."}</Explain></small>
  </section>;
}
