import { useEffect, useRef, useState, type RefObject } from "react";
import { plural } from "../ide/diagnostics";
import { slackWords } from "./CornerTable";
import { When } from "./When";
import "./wire-loads.css";

type Worst = { value: number; limit: number; corner: string; words: string };
type Numbers = { net: string; /** Without the name of the library: or4_2. Empty for an input of the design, a pad or a block. */ cell: string; loads: number; max_slew: Worst | null; max_cap: Worst | null };
export type OverloadedWire = Numbers & {
  said: string; madeFrom: string[]; driver: string | null; /** Driven by an input of the design. */ input: boolean;
  /** The wire that a repair has put a buffer behind: this one is a part of it. */
  root: string | null;
  /** Where the source of today declares a register behind the wire; null when there is not exactly one place. */
  place: { name: string; file: string; line: number } | null;
  /** Beside the build before; `sure` is false when only the cell and the registers say that it is the same wire. */
  state?: "before" | "new"; sure?: boolean; before?: Numbers | null;
};
type Slack = { value: number; corner: string; words: string } | null;
type Change = { name: string; before: string | null; after: string | null };
/** The wires of a build with too slow an edge or too much load (daemon/nanomuckd/wire_view.py). */
export type WireReport = {
  build: string; state: "read" | "no_netlist" | "large"; total: number; /** Pins over a limit whose wire the netlist does not name. */ unknown: number;
  wires: OverloadedWire[]; advice: string | null;
  repairs: { setting: string; label: string; state: string; said: string }[];
  /** The last build of the same chip that has these numbers. */
  before: { build: string; createdAt?: string | null; said: string; /** Its pins over a limit whose wire the netlist does not name. */ unknown?: number; /** Set when the limit of the edges was another one. */ limit?: { before: number; after: number } | null; goneWires: { net: string; said: string }[]; gone: number;
    worst: Record<"max_slew" | "max_cap", { before: Worst | null; after: Worst | null }>; slack: { before: Slack; after: Slack };
    /** null: a build has not recorded them. */
    settings: Change[] | null; files: { path: string; change: string }[] | null; more: number } | null;
};

const FIRST = 8;
/** Three digits that count: "1.81 ns". */
const size = (value: number, unit: string) => `${Number(value.toPrecision(3))} ${unit}`;
const driverWords = (wire: OverloadedWire) => wire.cell || (wire.input ? "an input of the design" : "a pad or a block");

/** One value beside its limit. The report lists only what is over a limit, so without a value nothing more is known. */
function Over({ worst, unit, place }: { worst: Worst | null; unit: string; /** The cases differ from wire to wire. */ place: boolean }) {
  if (!worst) return <span>not over its limit</span>;
  return <><span className="wire-over">{size(worst.value, unit)}</span><small>limit {size(worst.limit, unit)}{place && `, ${worst.words}`}</small></>;
}

function Since({ wire, otherLimit }: { wire: OverloadedWire; otherLimit: boolean }) {
  if (wire.state === "new" && otherLimit) return <span>not over the limit of that time</span>;
  if (wire.state === "new") return <span>{wire.sure === false ? "probably new" : "new"}</span>;
  const { before } = wire;
  if (!before) return null;
  const values = [before.max_slew && size(before.max_slew.value, "ns"), before.max_cap && size(before.max_cap.value, "pF")].filter(Boolean).join(", ");
  return <><span>{wire.sure === false ? "probably there before" : "there before"}</span><small>{values}, {plural(before.loads, "input", "inputs")}{before.net !== wire.net && ` (as ${before.net})`}</small></>;
}

/**
 * The wires behind the pins over a limit: many pins are often a few wires, and only a wire can be repaired. Which repairs ran in this
 * build and what changed since the build before stand below them.
 */
export function WireLoads({ report, database, current, stale, onSource, onTimingNative, box }: { report: WireReport; database?: string | null; /** The build is about the project as it is now. */ current: boolean; stale: string;
  onSource: (path: string, line: number) => void; onTimingNative: (path: string, pin: string, nets?: string[]) => void; box?: RefObject<HTMLElement | null> }) {
  const [all, setAll] = useState(false), firstNew = useRef<HTMLTableRowElement>(null);
  // The pressed button is gone then: the cursor goes on where the list goes on.
  useEffect(() => { if (all) firstNew.current?.focus(); }, [all]);
  const { wires, total, before, repairs, unknown, advice } = report, listed = all ? wires : wires.slice(0, FIRST);
  const cases = [...new Set(wires.flatMap(wire => [wire.max_slew?.words, wire.max_cap?.words]).filter(Boolean))], place = cases.length > 1;
  const beside = Boolean(before) && total > 0, worst = before?.worst.max_slew.before || before?.worst.max_slew.after ? { name: "Slowest edge", unit: "ns", ...before.worst.max_slew } : { name: "Largest load", unit: "pF", ...before?.worst.max_cap };
  const now = (value: Worst | null | undefined, unit: string) => value ? size(value.value, unit) : "none over the limit";
  const late = (slack: Slack) => slack ? `${slackWords(slack.value, "setup")} (${slack.words})` : "not recorded";
  return <section className="wire-loads" aria-label="Wires over a limit" ref={box} tabIndex={-1}>
    <strong>Wires over a limit</strong>
    {report.state !== "read" ? <p className="eng-needs">The netlist of this build cannot be read here, so only the pins are known, not their wires.</p>
      : <p className="wire-first">{before?.said ?? (total ? `${plural(total, "wire has", "wires have")} too slow an edge or too much load.` : unknown ? "The netlist names no wire that is over a limit." : "No wire inside the chip has too slow an edge or too much load.")}</p>}
    {/* Without a wire in this build the comparison has these pins in its first sentence. */}
    {unknown > 0 && (total > 0 || !before) && <p className="eng-needs">{total > 0 ? `Not in the list: ${plural(unknown, "pin", "pins")} over a limit on ${unknown === 1 ? "a wire" : "wires"} without a name.`
      : `${plural(unknown, "pin is", "pins are")} over a limit, and the netlist does not name ${unknown === 1 ? "its wire" : "their wires"}.`}</p>}
    {before && <p>{worst.name}{(unknown > 0 || Boolean(before.unknown)) && " on a wire with a name"}: {now(worst.before, worst.unit)} before, {now(worst.after, worst.unit)} now. Slowest path: {late(before.slack.before)} before, {late(before.slack.after)} now.</p>}
    {advice && <p>{advice}</p>}
    {cases.length === 1 && <p className="eng-muted">Every value in this list is from one case, the worst one: {cases[0]}.</p>}
    {total > 0 && <table role="table" aria-label="Each wire over a limit, the worst first">
      <thead role="rowgroup"><tr role="row">{["Wire", "Driven by", "Drives", "Edge", "Load", ...(beside ? ["Build before"] : []), "See it"].map(name => <th key={name} role="columnheader" scope="col">{name}</th>)}</tr></thead>
      <tbody role="rowgroup">{listed.map((wire, at) => <tr role="row" key={wire.net} {...(all && at === FIRST && { ref: firstNew, tabIndex: -1 })}>
        <th role="rowheader" scope="row"><code>{wire.net}</code>
          {wire.madeFrom.length > 0 && wire.madeFrom[0] !== wire.net && <small>made from {wire.madeFrom.slice(0, 4).join(", ")}{wire.madeFrom.length > 4 && ` and ${wire.madeFrom.length - 4} more`}</small>}
          {wire.root && <small>a part of {wire.root}, behind a buffer</small>}</th>
        <td role="cell" data-label="Driven by">{driverWords(wire)}</td>
        <td role="cell" data-label="Drives">{plural(wire.loads, "input", "inputs")}</td>
        <td role="cell" data-label="Edge"><Over worst={wire.max_slew} unit="ns" place={place} /></td>
        <td role="cell" data-label="Load"><Over worst={wire.max_cap} unit="pF" place={place} /></td>
        {beside && <td role="cell" data-label="Build before"><Since wire={wire} otherLimit={Boolean(before?.limit)} /></td>}
        <td role="cell"><div className="eng-actions">
          {database && <button aria-label={`Show ${wire.net} in the layout`} disabled={!current} title={current ? "Opens the chip in OpenROAD with this wire highlighted" : stale} onClick={() => onTimingNative(database, "", [wire.net])}>Show in the layout</button>}
          {wire.place && <button aria-label={`Find ${wire.place.name} of ${wire.net} in the source`} title={`Opens ${wire.place.file}, line ${wire.place.line}`} onClick={() => onSource(wire.place!.file, wire.place!.line)}>Find {wire.place.name} in the source</button>}
        </div></td>
      </tr>)}</tbody>
    </table>}
    {!all && wires.length > FIRST && <div className="eng-actions"><button onClick={() => setAll(true)}>{total > wires.length ? `Show the ${wires.length} worst wires` : `Show all ${total} wires`}</button></div>}
    {all && total > wires.length && <p className="eng-muted">These are the {wires.length} worst of {total} wires.</p>}
    <details open={wires.length > 0}><summary>Which repairs ran in this build</summary>
      <ul>{repairs.map(repair => <li key={repair.setting}><b>{repair.label}.</b> {repair.said}</li>)}</ul></details>
    {before && <details><summary>What changed since the build before{before.createdAt && <> (<When value={before.createdAt} />)</>}</summary>
      <ul>
        {before.settings === null ? <li>The settings of one of the builds are not recorded.</li> : before.settings.length === 0 ? <li>No setting changed.</li>
          : before.settings.map(item => <li key={item.name}><code>{item.name}</code>: {item.before ?? "not set"} before, {item.after ?? "not set"} now</li>)}
        {before.files === null ? <li>The source files of one of the builds are not recorded.</li> : before.files.length === 0 ? <li>No file changed.</li>
          : before.files.map(file => <li key={file.path}><code>{file.path}</code>: {file.change}</li>)}
        {before.more > 0 && <li>{plural(before.more, "more change is", "more changes are")} not listed here.</li>}
        {before.goneWires.length > 0 && <li>{before.limit ? "Over the limit of that time and not over the one of now" : "No longer over a limit"}: {before.goneWires.slice(0, 10).map(wire => wire.net).join(", ")}{before.gone > 10 && ` and ${before.gone - 10} more`}.</li>}
      </ul></details>}
  </section>;
}
