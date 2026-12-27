import { clockWords, slackSize } from "../ide/clockPeriod";
import type { SlowCase } from "../types";
import { Button } from "../ui";
import "./timing-check.css";

/**
 * A finished chip that keeps its clock in the normal cases and misses it in others. The build accepts that, so nothing else says
 * it: what it means, and the ways out with the numbers and places of this project.
 */
export function SlowCorner({ slow, onClock, onSettings, onSource, onShowPath }: { slow: SlowCase; /** Changes the period wherever it is written. */ onClock?: (periodNs: number) => void; onSettings?: (section: "asic", field?: string) => void; onSource?: (file: string, line: number) => void; onShowPath?: () => void }) {
  const { clock } = slow, file = clock?.source === "sdc" ? clock.file : null, fast = /^DELAY/i.test(slow.strategy ?? "");
  const [name, ...place] = slow.words.split(", "), { late = 1, cases = 1 } = slow;
  const where = late > 1 ? `in ${late} of ${cases} cases` : cases > 1 ? `in one of ${cases} cases` : "in one case";
  return <section className="slow-corner" role="note" aria-label={`Too slow ${where}`}>
    <strong>The chip is too slow {where}{late > 1 ? ". The worst" : ""}: {name}</strong>
    <p>{place.length > 0 && `At ${place.join(" and ")} its`}{place.length === 0 && "Its"} slowest path takes {slackSize(slow.slackNs)} too long{slow.periodNs ? ` for a clock of ${slow.periodNs} ns (${clockWords(slow.periodNs)})` : ""}. There it can count wrong. The build was completed all the same, because its rules do not ask for {late > 1 ? "these cases" : "this case"}.</p>
    <p>Choose one of these, then build again:</p>
    <ol>
      <li><span><b>A slower clock.</b> {slow.needsNs ? `It needs at least about ${slow.needsNs} ns (${clockWords(slow.needsNs, "down")}). The new build can need more: with more time the tools work less hard.` : "A longer period gives the path more time."}{file && (clock?.clocks ? ` ${file} has ${clock.clocks} clocks. Change the one that this path belongs to.` : ` The clock stands in ${file}${clock?.line ? `, line ${clock.line}` : ""}.`)}</span>
        {slow.needsNs && onClock && <Button size={28} variant="secondary" onClick={() => onClock(slow.needsNs!)}>Use {slow.needsNs} ns</Button>}
        {file ? onSource && <Button size={28} variant="secondary" onClick={() => onSource(file, clock?.line ?? 1)}>Open the clock</Button> : onSettings && <Button size={28} variant="secondary" onClick={() => onSettings("asic", "asic.clock.periodNs")}>Open the clock</Button>}</li>
      {slow.fasterGates !== false && <li><span><b>Faster gates.</b> {fast ? `The synthesis works for speed already (${slow.strategy}). Another DELAY choice of SYNTH_STRATEGY can help a little.` : `Set SYNTH_STRATEGY to DELAY 0.${slow.strategy ? ` This build had ${slow.strategy}.` : ""} The chip can get larger.`}</span>
        {onSettings && <Button size={28} variant="secondary" onClick={() => onSettings("asic", "asic.tuning.SYNTH_STRATEGY")}>Open build settings</Button>}</li>}
      <li><span><b>A shorter path.</b> Put a register into the middle of the slowest path, so that each part has a clock period of its own.</span>
        {onShowPath && <Button size={28} variant="secondary" onClick={onShowPath}>Show slowest path</Button>}</li>
    </ol>
  </section>;
}
