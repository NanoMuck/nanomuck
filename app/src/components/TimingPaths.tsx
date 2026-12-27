import { useEffect, useRef, type ReactNode } from "react";
import type { api } from "../api/client";
import { plural } from "../ide/diagnostics";
import { cornerWords } from "../ide/runName";
import { takeWiresWish } from "../ide/wiresWish";
import type { ClockSource, SlowCase } from "../types";
import { CornerTable, slackWords, type Corners, type WireCheck } from "./CornerTable";
import { SlowCorner } from "./SlowCorner";
import { When } from "./When";
import { WireLoads, type WireReport } from "./WireLoads";

type Answer = Awaited<ReturnType<typeof api.timingPaths>>;
type Path = Answer["reports"][number]["paths"][number];
type Worst = Path & { report: string; corner?: string | null; /** Its ends in the names of the source, where they are known. */ from?: string; to?: string };
type Kind = "setup" | "hold";
/** What the service says beside the list; an older one sends the list alone. */
export type Timing = Omit<Answer, "reports"> & {
  reports: (Answer["reports"][number] & { corner?: string | null; kind?: Kind | null; slackNs?: number | null })[];
  worst?: { setup: Worst | null; hold: Worst | null };
  build?: { id: string; createdAt?: string | null; status?: string; current: boolean; changed?: "files" | "tools" | "settings" | "unknown" | null; accepted?: boolean | null; newest: boolean; final: boolean; /** Set on a run up to one step: before the layout, in the middle of it, or after it. */ phase?: "pre" | "mid" | "post" | null } | null;
  /** Reports whose list of paths is not whole, or that are too large to read. */
  cut?: string[];
  /** Every case of the step that wrote these reports; null for a step that looks at one case only. */
  corners?: Corners | null;
  /** The wires of the build that break a limit; null when it was never timed with its real wires. */
  wires?: WireReport | null;
  /** The paths of a newer run that stopped before the layout. They stand beside those of the build and never in their place. */
  check?: Omit<Timing, "check" | "slow" | "clock"> | null;
  /** A case in which the accepted build shown here is slower than its clock. */
  slow?: SlowCase | null;
  clock?: ClockSource | null;
};

/** "count[3] (rising edge-triggered flip-flop clocked by clk)" without what it is. */
const pin = (name?: string) => name?.split(/\s+\(/)[0] ?? "an unknown end";
const goTo = (part: HTMLElement | null) => { part?.scrollIntoView?.({ block: "nearest" }); part?.focus({ preventScroll: true }); };
const cornerOf = (folder?: string | null) => (folder && (cornerWords(folder) ?? folder)) || null;

/** What the times of a run up to one step are worth, by how far it got. */
const ABOUT_PART = {
  pre: "These times are an estimate and do not replace a build. The wires are not in them yet: they make the chip slower. A build also puts in stronger gates: they make it faster.",
  mid: "These times are an estimate and do not replace a build. The wires are only guessed so far.",
  post: "The wires are in these times, but the run stopped before its last checks. A chip needs a whole build.",
};
type Go = { onSource: (path: string, line: number) => void; onTimingNative: (path: string, pin: string, nets?: string[]) => void; /** Shows the wires with too slow an edge or too much load in one case. */ onWires?: (corner: string, check: WireCheck) => void };

/**
 * The times of the last build, and beside them those of a newer check before the layout. The check stands first only when the build is
 * about an older state of the project: an estimate never hides what a build measured of the same state.
 */
export function TimingPaths({ timing, onSettings, onClock, ...go }: Go & { timing: Timing; onClock?: (periodNs: number) => void; onSettings?: (section: "asic", field?: string) => void }) {
  const heading = useRef<HTMLElement>(null);
  // The answer stands below all the cards: it is brought into sight, and read out.
  useEffect(() => goTo((takeWiresWish() && heading.current?.querySelector<HTMLElement>(".wire-loads")) || heading.current), [timing]);
  const { check } = timing, some = timing.reports.length > 0 || Boolean(timing.cut?.length);
  const checkFirst = Boolean(check) && (!some || (!timing.build?.current && Boolean(check!.build?.current)));
  const worst = timing.worst?.setup;
  const waysOut = some && timing.slow && <SlowCorner slow={timing.slow} onClock={onClock} onSettings={onSettings} onSource={go.onSource} onShowPath={worst ? () => go.onSource(worst.report, worst.line) : undefined} />;
  const built = (some || !check) && <Part key="build" timing={timing} {...go} waysOut={waysOut || undefined} />;
  const early = check && <Part key="check" timing={check} {...go} />;
  return <section className="eng-card" aria-label={some || !check ? "Timing paths of the last build" : "Timing paths before layout"} ref={heading} tabIndex={-1}>
    {checkFirst ? <>{early}{built}</> : <>{built}{early}</>}
  </section>;
}

/** The slowest and the fastest path of one run, each in one sentence with its buttons; every other report is folded. */
function Part({ timing, onSource, onTimingNative, onWires, waysOut }: Go & { timing: Timing; /** What to do about a chip that is too slow. It stands right below the paths: the table of the cases and the list of wires are long. */ waysOut?: ReactNode }) {
  const { reports, worst, build } = timing, early = build?.phase !== undefined;
  const wireBox = useRef<HTMLElement>(null);
  const unread = timing.cut?.filter(path => !reports.some(report => report.path === path)) ?? [];
  const database = reports.find(report => report.database)?.database;
  const changed = build?.changed === "settings" ? "The settings changed since this build."
    : build?.changed === "unknown" ? "This build does not say which settings it was made with." : build?.changed === "tools" ? "The tools changed since this build." : "The sources changed since this build.";
  const what = early ? "timing check" : "build", changedNow = early ? changed.replace(/build/g, "timing check") : changed;
  const stale = `${changedNow} Build again to see the path in the layout.`;
  const broken = build?.status === "cancelled" ? `This ${what} was stopped.` : build?.status === "failed" ? `This ${what} failed.` : null;
  const sentence = (kind: Kind) => {
    const path = worst?.[kind];
    if (!path || path.slackNs === undefined) return null;
    const which = kind === "setup" ? "Slowest path" : "Fastest path", place = cornerOf(path.corner);
    return <div key={kind}>
      <p><strong>{which}{early ? (build?.phase === "pre" ? " before layout" : " of the part that ran") : kind === "setup" && (build?.newest === false ? ` of the last build with ${build.final ? "timing after layout" : "times"}` : " of the last build")}: {path.from ?? pin(path.startpoint)} to {path.to ?? pin(path.endpoint)}.</strong>{" "}
        <span className={path.slackNs < 0 ? "eng-needs" : undefined}>{slackWords(path.slackNs, kind)}</span>{place && ` (${place})`}.</p>
      <div className="eng-actions">
        {database && Boolean(path.nets?.length) && <button disabled={!build?.current} title={build?.current ? "Opens the chip in OpenROAD with the wires of this path highlighted" : stale}
          onClick={() => onTimingNative(database, "", path.nets)}>Show in the layout</button>}
        <button onClick={() => onSource(path.report, path.line)}>Open the report</button>
      </div>
    </div>;
  };
  const told = [sentence("setup"), sentence("hold")].filter(Boolean);
  const pathOf = (corner: string, kind: Kind) => {
    const report = reports.find(item => item.corner === corner && item.kind === kind), worstHere = worst?.[kind];
    if (!report) return null;
    const line = worstHere?.report === report.path ? worstHere.line : (report.paths.find(path => path.slackNs === report.slackNs) ?? report.paths[0])?.line;
    return () => onSource(report.path, line ?? 1);
  };
  const late = Boolean(worst && [worst.setup, worst.hold].some(path => (path?.slackNs ?? 0) < 0));
  const list = reports.map(report => <details key={report.path}><summary title={report.path}>{report.kind && report.corner
    ? `${report.kind === "setup" ? "Slowest paths" : "Fastest paths"}, ${cornerOf(report.corner)}` : report.path}{report.current || build ? "" : " · the sources changed since"}</summary>
    {report.paths.map(path => <div className="eng-actions" key={path.line}>
      <button className="eng-link" onClick={() => onSource(report.path, path.line)}>{path.startpoint} → {path.endpoint ?? "unknown endpoint"} · slack {path.slackNs ?? "unknown"} ns</button>
      {report.database && path.endpoint && <button disabled={!report.current} title={report.current ? "Native endpoint fan-in cone; not a selected exact STA path" : stale} onClick={() => onTimingNative(report.database!, pin(path.endpoint))}>Native timing cone</button>}
      {report.database && Boolean(path.nets?.length) && <button disabled={!report.current} title={report.current ? "Highlight only nets listed in this STA path, including reported clock nets" : stale} onClick={() => onTimingNative(report.database!, "", path.nets)}>Highlight reported path nets</button>}
    </div>)}
  </details>);
  // The service sends the newest check that has times. Why the one after it has none is not in the answer, so the sentence is true for each reason.
  const older = early && build?.newest === false;
  const body = <>
    {told}
    {broken && build?.final && <p className="eng-needs">{broken} The timing of its wires was finished before that, so these times are complete.</p>}
    {early && told.length > 0 && <p className="eng-needs">{broken && `${broken} `}{ABOUT_PART[build?.phase ?? "pre"]}</p>}
    {build?.phase === "pre" && worst?.hold && (worst.hold.slackNs ?? 0) < 0 && <p className="eng-muted">A fastest path that is too early is usual here: the clock wires come later, and the build repairs such paths then.</p>}
    {build && !early && !build.final && told.length > 0 && <p className="eng-needs">{broken && `${broken} `}These times are an estimate from before the layout: no whole build of this project has got as far as the timing of its wires.</p>}
    {build && !build.current && <p className="eng-needs">{changedNow}{!older && ` ${early ? "Check the timing again" : "Build again"} to see the new times.`}</p>}
    {late && build?.accepted && !waysOut && <p className="eng-muted">This build was completed all the same: its rules do not judge every case that was timed.</p>}
    {waysOut}
    {timing.corners && <CornerTable corners={timing.corners} early={early} before={early ? build?.phase === "pre" : build?.final === false} pathOf={pathOf} onWires={timing.wires?.total ? () => goTo(wireBox.current) : onWires} />}
    {timing.wires && <WireLoads box={wireBox} report={timing.wires} database={database} current={Boolean(build?.current)} stale={`${changedNow} Build again to see the wire in the layout.`} onSource={onSource} onTimingNative={onTimingNative} />}
    {unread.length > 0 && <p className="eng-needs">{plural(unread.length, "report is", "reports are")} too large to read here, so a worse path may stand there: {unread.join(", ")}</p>}
    {told.length ? <details><summary>More reports ({reports.length})</summary>{list}
      <p className="eng-muted">Each shows 100 paths at most. The reports of earlier steps and builds are in Results, with their build.</p></details> : list}
    {timing.truncated && <p className="eng-muted">Report list limited to 100 files.</p>}
  </>;
  return <>
    <header className="eng-card-head"><strong>{!early ? "Timing paths" : build?.phase === "pre" ? "Timing before layout" : "Timing of a part of a build"}</strong>{build?.createdAt && !older && <small>{early ? "Checked" : "Build of"} <When value={build.createdAt} /></small>}</header>
    {!reports.length && !unread.length && <p>No timing paths found. Run Build ASIC first; it writes the reports. For an estimate without a whole build, press Check the timing.</p>}
    {older ? <><p className="eng-needs">The newest timing check has no times. It timed no path, or it did not finish. Is the clock in the settings, or in the timing file, an input of your design?</p>
      <details><summary>Times of an older check, <When value={build.createdAt} /></summary>{body}</details></> : body}
  </>;
}
