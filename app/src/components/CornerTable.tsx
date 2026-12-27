import { plural } from "../ide/diagnostics";
import { cornerWords } from "../ide/runName";
import { HelpMark } from "./FieldHelp";
import "./corner-table.css";

type Limit = { /** Pins over the limit. */ count: number | null; /** How many of them belong to pads; not set when none does. */ pads?: number; /** Of the pin of the core that breaks its limit most, or of a pad when only pads are over it; the tools write it only for such a pin. */ value: number | null; limit: number | null; slack: number | null; pin: string | null; /** A miss here makes a build fail; null: not recorded. */ enforced: boolean | null };
type Time = { slackNs: number | null; /** This case has no path to time. */ noPath: boolean; enforced: boolean | null };
export type Corner = { corner: string; setup: Time; hold: Time; slew: Limit; cap: Limit; fanout: Limit; unconstrained: number | null };
/** A setting with a name (`names`) for which LibreLane ends the build: it fits no case, or takes cases out with "!" in front. `unchecked`: setup or hold has no case at all, so nothing is checked. */
type NoCase = { check: "setup" | "hold" | WireCheck; setting: string; names: string[]; unchecked: boolean };
/** Every case that one timing step looked at (corner_table.py). A number that no tool wrote is null, never 0. */
export type Corners = {
  rows: Corner[];
  /** Whether a limit for the fanout was set; without one a count of 0 says nothing. */
  fanoutLimit: boolean | null;
  /** Ends of paths without a time to keep. */
  unconstrained: number | null;
  /** The build has looked at these ends and let them pass. */
  endsKnown: boolean;
  /** Limits that only pins of the pads break. */
  pads: ("slew" | "cap" | "fanout")[];
  /** Not sent by an older service. */
  noCase?: NoCase[];
};
type Check = "setup" | "hold" | "slew" | "cap" | "fanout";
export type WireCheck = "slew" | "cap";

const NAMES: Record<Check, string> = { setup: "Setup", hold: "Hold", slew: "Slew", cap: "Capacitance", fanout: "Fanout" };
const MEANING: Record<Check, string> = { setup: "Is the slowest signal early enough?", hold: "Does the fastest signal stay long enough?",
  slew: "How long an edge takes", cap: "The load at one output", fanout: "The inputs at one output" };
const UNITS: Record<WireCheck | "fanout", string> = { slew: " ns", cap: " pF", fanout: "" };
const isTime = (check: Check): check is "setup" | "hold" => check === "setup" || check === "hold";
const and = (words: string[]) => words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}` : words[0] ?? "";
/** Four digits that count, never "1.500000". */
const short = (value: number) => String(Number(value.toPrecision(4)));

/** `early`: a run up to one step, which is never judged. `before`: the times are from before the layout. */
export type Stage = { early?: boolean; before?: boolean };
/** The pins over a limit that count: the limits are made for the cells inside the chip, not for its pads. */
const inCore = ({ count, pads = 0 }: Limit) => count === null ? null : Math.max(0, count - pads);
/** Whether a case misses a check; null: not recorded. A pin of a pad is a miss only where it makes the build fail. */
function missedIn(row: Corner, check: Check): boolean | null {
  if (isTime(check)) return row[check].slackNs === null ? row[check].noPath ? false : null : row[check].slackNs < 0;
  const { count, value, enforced } = row[check];
  return count === null ? value !== null || null : (enforced ? count : inCore(row[check])!) > 0;
}

/** Where a miss makes the build fail, and what was missed there and in the other cases, in words. The verdict of the build is not known here. */
export function cornerHeadline({ rows, fanoutLimit, noCase = [] }: Pick<Corners, "rows"> & Partial<Corners>, { early, before }: Stage = {}): string {
  const all = rows.length, build = early ? "a whole build" : "your build";
  // Without a limit for the fanout nothing is checked: that has a sentence of its own.
  const checks = (["setup", "hold", "slew", "cap", "fanout"] as const).filter(check => check !== "fanout" || fanoutLimit !== false || rows.some(row => row.fanout.count));
  const low = (list: readonly Check[]) => and(list.map(check => NAMES[check].toLowerCase()));
  const counted = (check: Check) => rows.filter(row => row[check].enforced).length;
  const missed = (check: Check, enforced?: boolean | null) => rows.filter(row => (enforced === undefined || row[check].enforced === enforced) && missedIn(row, check)).length;
  /** "setup is missed in 3 cases, slew in 3"; with `of`: "in 2 of 3 cases". */
  const told = (list: readonly Check[], enforced?: boolean | null, of = false) => all === 1 ? `${low(list)} ${list.length > 1 ? "are" : "is"} missed`
    : and(list.map((check, index) => { const total = of ? counted(check) : missed(check, enforced); return `${NAMES[check].toLowerCase()}${index ? "" : " is missed"} in ${missed(check, enforced)}${of ? ` of ${total}` : ""}${index ? "" : total === 1 ? " case" : " cases"}`; }));
  const apart = noCase.map(one => one.check).filter(check => !counted(check)); // the setting has a sentence of its own
  const counting = checks.filter(check => counted(check) > 0), others = checks.filter(check => !(apart as Check[]).includes(check) && rows.some(row => row[check].enforced === false)), unknown = checks.filter(check => rows.some(row => row[check].enforced === null));
  const places = and(counting.map(check => counted(check) === all ? all === 1 ? NAMES[check].toLowerCase() : `all ${all} for ${NAMES[check].toLowerCase()}` : `${plural(counted(check), "case", "cases")} for ${NAMES[check].toLowerCase()}`));
  const rule = counting.length > 0 && `A miss makes ${build} fail ${all === 1 ? "for" : "in"} ${places}.`;
  const notSaid = unknown.length > 0 && `Whether a miss in ${low(unknown)} makes a build fail is not recorded`, first = `Checked in ${plural(all, "case", "cases")}`;
  const some = checks.filter(check => missed(check) > 0), sure = checks.some(check => rows.some(row => missedIn(row, check) === null)) ? ", as far as it is recorded" : "";
  if (early || before) return [`${first}${before ? " before the layout" : ""}.`, early ? "This run itself fails nothing." : "A build is judged after the layout, not here.", rule, notSaid && `${notSaid}.`,
    some.length ? `Here ${told(some)}.` : `Nothing is missed here${sure}.`].filter(Boolean).join(" ");
  const except = apart.length ? `, except for ${low(apart)},` : "", rest = `${counting.length ? "Everywhere else" : "Everywhere"}${except}`;
  if (!some.length) return [`${first}, and nothing is missed in ${all === 1 ? "it" : "any of them"}${sure}.`, rule, others.length > 0 && `${rest} ${counting.length ? "it" : "a miss"} is only a finding.`, notSaid && `${notSaid}.`].filter(Boolean).join(" ");
  const fails = counting.filter(check => missed(check, true) > 0), finds = others.filter(check => missed(check, false) > 0), open = unknown.filter(check => missed(check, null) > 0);
  return [`${first}.`,
    counting.length > 0 && `Where a miss makes your build fail, ${fails.length ? told(fails, true, true) : `nothing is missed${sure}: ${places}`}.`,
    others.length > 0 && `${rest} a miss is only a finding${finds.length ? `: ${told(finds, false)}` : `, and nothing is missed there${sure}`}.`,
    notSaid && `${notSaid}${open.length ? `: ${told(open, null)}` : ""}.`].filter(Boolean).join(" ");
}
/** What is wrong with a setting that names the cases, and what to do. */
function noCaseWords({ check, setting, names, unchecked }: NoCase, { early, before }: Stage): string {
  const build = early || before ? "a" : "the", list = names.length ? ` (${names.join(", ")})` : "", out = names.filter(name => name.startsWith("!")), other = names.filter(name => !name.startsWith("!"));
  return `The setting ${setting} ${unchecked ? `names no case${list && ` of this build${list}`}, so ${NAMES[check].toLowerCase()} is not checked and ${build} build is not accepted`
    : `${and([...(other.length ? [`names a case that this build does not have (${other.join(", ")})`] : []), ...(out.length ? [`takes cases out (${out.join(", ")})`] : [])])}. LibreLane ends ${build} build with an error for that`}. Correct it in the build settings, or take it out.`;
}

/** The rows with the worst value of a column; none when all of them are the same. */
function worstOf(rows: Corner[], check: Check): Set<string> {
  // The smaller, the worse. Limits are compared by how much is too much, and by the number of pins when that is not recorded for all.
  const sized = !isTime(check) && rows.every(row => !inCore(row[check]) || row[check].slack !== null);
  const ranks = rows.map(row => isTime(check) ? row[check].slackNs : inCore(row[check]) ? sized ? row[check].slack : -inCore(row[check])! : null), known = ranks.filter((value): value is number => value !== null), least = Math.min(...known);
  return new Set(known.length && !(known.length === rows.length && known.every(value => value === least)) ? rows.filter((_, index) => ranks[index] === least).map(row => row.corner) : []);
}
/** The slack in words: spare time, or how much a signal misses. */
export function slackWords(slackNs: number, kind: "setup" | "hold"): string {
  const size = Math.abs(slackNs), ns = `${size > 0 && size < 0.01 ? "under 0.01" : size.toFixed(2)} ns`;
  return slackNs >= 0 ? `${ns} spare` : `${ns} too ${kind === "setup" ? "late" : "early"}`;
}

/**
 * All cases of one timing step in one table. The worst value of a column has a word beside it, and what makes a build fail has a filled
 * dot and a word for screen readers: nothing here is said by colour alone. `pathOf` gives the way to the slowest or fastest path of a
 * case when its report exists; `onWires` the way to the wires behind too slow an edge or too much load.
 */
export function CornerTable({ corners, early, before, pathOf, onWires }: Stage & { corners: Corners; pathOf?: (corner: string, kind: "setup" | "hold") => (() => void) | null; onWires?: (corner: string, check: WireCheck) => void }) {
  const { rows, fanoutLimit, unconstrained, endsKnown, pads, noCase = [] } = corners;
  if (!rows.length) return null;
  // Without a limit there is nothing to compare the fanout with: one sentence instead of a column of zeros.
  const noFanout = fanoutLimit === false && rows.every(row => !row.fanout.count);
  const checks = (["setup", "hold", "slew", "cap", "fanout"] as const).filter(check => check !== "fanout" || !noFanout);
  const worst = Object.fromEntries(checks.map(check => [check, worstOf(rows, check)])) as Record<Check, Set<string>>;
  const quiet = checks.some(check => !isTime(check) && rows.some(row => row[check].count === 0));
  const apart = checks.some(check => !isTime(check) && rows.some(row => row[check].pads && inCore(row[check])));
  const cell = (row: Corner, check: Check) => {
    const nowhere = noCase.some(one => one.check === check) && rows.every(one => !one[check].enforced), enforced = nowhere ? null : row[check].enforced, place = cornerWords(row.corner) ?? row.corner;
    let said: string, detail: string | null = null, open: (() => void) | null = null, missed = false, opens = "";
    if (isTime(check)) {
      const { slackNs, noPath } = row[check];
      missed = slackNs !== null && slackNs < 0;
      said = slackNs === null ? noPath ? "no path to time" : "not recorded" : slackWords(slackNs, check);
      open = slackNs === null ? null : pathOf?.(row.corner, check) ?? null;
      opens = `Opens the ${check === "setup" ? "slowest" : "fastest"} path in this case`;
    } else {
      const { count, pads: onPads = 0, value, limit, slack, pin } = row[check], unit = UNITS[check], core = inCore(row[check]), only = count !== null && count > 0 && !core;
      missed = missedIn(row, check) === true;
      said = core === null ? value === null ? "not recorded" : "over the limit, number of pins not recorded" : only ? "only pins of pads over the limit" : core === 0 ? "none over the limit" : `${plural(core, "pin", "pins")} over the limit`;
      detail = `${only ? `${plural(count, "pin", "pins")}, ` : ""}${value !== null && limit !== null ? `${pin}: ${short(value)}${unit}, limit ${short(limit)}${unit}${slack === null ? "" : `, ${short(Math.abs(slack))}${unit} too much`}` : count ? "value not recorded" : ""}${onPads && core ? `. ${plural(onPads, "pin of a pad is", "pins of pads are")} not counted` : ""}` || null;
      open = missed && !only && onWires && check !== "fanout" ? () => onWires(row.corner, check) : null; // the list of wires has no limit for the fanout
      opens = "Opens the wires behind it";
    }
    const isWorst = worst[check].has(row.corner);
    return <td key={check} role="cell" data-label={NAMES[check]} data-missed={missed || undefined} data-worst={isWorst || undefined}>
      <span className="corner-said"><span className="corner-dot" data-enforced={enforced ?? "unknown"} aria-hidden="true" />{open ? <button type="button" className="eng-link" title={opens} aria-label={`${NAMES[check]}, ${place}: ${said}. ${opens}`} onClick={open}>{said}</button> : <span>{said}</span>}
        {isWorst && <> <b className="corner-worst">worst</b></>}
        <span className="corner-hidden"> ({nowhere ? "its setting names no case of this build" : enforced === null ? "whether it counts is not recorded" : enforced ? "a miss makes the build fail" : "only analysed"})</span>
        {detail && <small>{detail}</small>}</span>
    </td>;
  };
  /** How the table is made. What it found stands below it, never behind the (i). */
  const made = [quiet && "Where no pin is over the limit, the largest value is not recorded: the tools write it only for a pin that is over.", apart && "Pins of pads are counted apart: the limits are made for the cells inside the chip."].filter(Boolean).join(" ");
  return <section className="corner-table" aria-label="All cases in one table">
    <div><strong>All cases in one table</strong> {made && <HelpMark name="the numbers in the table" text={made} />}</div>
    <p>{cornerHeadline(corners, { early, before })}</p>
    {noCase.map(one => <p className="eng-needs" key={one.check}>{noCaseWords(one, { early, before })}</p>)}
    <p className="corner-legend"><span><span className="corner-dot" data-enforced="true" aria-hidden="true" /> a miss makes {early ? "a" : "the"} build fail</span>
      <span><span className="corner-dot" data-enforced="false" aria-hidden="true" /> only analysed: a miss is a finding, and the build goes on</span></p>
    <table role="table" aria-label="Setup, hold, slew, capacitance and fanout in every case">
      <thead role="rowgroup"><tr role="row"><th role="columnheader" scope="col">Case</th>{checks.map(check => <th key={check} role="columnheader" scope="col">{NAMES[check]}<small>{MEANING[check]}</small></th>)}</tr></thead>
      <tbody role="rowgroup">{rows.map(row => <tr role="row" key={row.corner}><th role="rowheader" scope="row" title={row.corner}>{cornerWords(row.corner) ?? row.corner}</th>{checks.map(check => cell(row, check))}</tr>)}</tbody>
    </table>
    {noFanout && <p className="eng-needs">The fanout is not checked: the timing file of this {early ? "run" : "build"} sets no limit for it (set_max_fanout).</p>}
    {fanoutLimit === null && <p className="eng-muted">Whether a limit for the fanout was set is not recorded. Without one, nothing can be over it.</p>}
    {pads.length > 0 && <p className="eng-muted">{and(pads.map(check => NAMES[check]))}: only pins of the pads are over the limit. It is made for the cells inside the chip, so this is no fault.</p>}
    {unconstrained === null ? <p className="eng-muted">Whether every end of a path has a time to keep is not recorded.</p>
      : unconstrained > 0 && <p className={endsKnown ? "eng-muted" : "eng-needs"}>{plural(unconstrained, "end of a path has", "ends of paths have")} no time to keep, so this table says nothing about {unconstrained === 1 ? "it" : "them"}. {endsKnown ? "The check of the constraints knows them and says why they pass." : "Give them a time in your timing file."}</p>}
    {unconstrained === 0 && <p className="eng-muted">Every end of a path has a time to keep.</p>}
  </section>;
}
