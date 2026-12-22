import { useEffect, useRef } from "react";
import type { api } from "../api/client";
import { plural } from "../ide/diagnostics";
import { cornerWords } from "../ide/runName";
import { When } from "./When";

type Answer = Awaited<ReturnType<typeof api.timingPaths>>;
type Path = Answer["reports"][number]["paths"][number];
type Worst = Path & { report: string; corner?: string | null };
type Kind = "setup" | "hold";
/** What the service says beside the list; an older one sends the list alone. */
export type Timing = Omit<Answer, "reports"> & {
  reports: (Answer["reports"][number] & { corner?: string | null; kind?: Kind | null; slackNs?: number | null })[];
  worst?: { setup: Worst | null; hold: Worst | null };
  build?: { id: string; createdAt?: string | null; status?: string; current: boolean; changed?: "files" | "tools" | "settings" | "unknown" | null; accepted?: boolean | null; newest: boolean; final: boolean } | null;
  /** Reports whose list of paths is not whole, or that are too large to read. */
  cut?: string[];
};

/** "count[3] (rising edge-triggered flip-flop clocked by clk)" without what it is. */
const pin = (name?: string) => name?.split(/\s+\(/)[0] ?? "an unknown end";
const cornerOf = (folder?: string | null) => (folder && (cornerWords(folder) ?? folder)) || null;
/** The slack in words: spare time, or how much a signal misses. */
export function slackWords(slackNs: number, kind: Kind): string {
  const size = Math.abs(slackNs), ns = `${size > 0 && size < 0.01 ? "under 0.01" : size.toFixed(2)} ns`;
  return slackNs >= 0 ? `${ns} spare` : `${ns} too ${kind === "setup" ? "late" : "early"}`;
}

/** The slowest and the fastest path of the last build, each in one sentence with its buttons; every other report is folded. */
export function TimingPaths({ timing, onSource, onTimingNative }: {
  timing: Timing;
  onSource: (path: string, line: number) => void;
  onTimingNative: (path: string, pin: string, nets?: string[]) => void;
}) {
  const heading = useRef<HTMLElement>(null);
  // The answer stands below all the cards: it is brought into sight, and read out.
  useEffect(() => { heading.current?.scrollIntoView?.({ block: "nearest" }); heading.current?.focus({ preventScroll: true }); }, [timing]);
  const { reports, worst, build } = timing;
  const unread = timing.cut?.filter(path => !reports.some(report => report.path === path)) ?? [];
  const database = reports.find(report => report.database)?.database;
  const changed = build?.changed === "settings" ? "The settings changed since this build."
    : build?.changed === "unknown" ? "This build does not say which settings it was made with." : build?.changed === "tools" ? "The tools changed since this build." : "The sources changed since this build.";
  const stale = `${changed} Build again to see the path in the layout.`;
  const broken = build?.status === "cancelled" ? "This build was stopped." : build?.status === "failed" ? "This build failed." : null;
  const sentence = (kind: Kind) => {
    const path = worst?.[kind];
    if (!path || path.slackNs === undefined) return null;
    const what = kind === "setup" ? "Slowest path" : "Fastest path", place = cornerOf(path.corner);
    return <div key={kind}>
      <p><strong>{what}{kind === "setup" && (build?.newest === false ? ` of the last build with ${build.final ? "timing after layout" : "times"}` : " of the last build")}: {pin(path.startpoint)} to {pin(path.endpoint)}.</strong>{" "}
        <span className={path.slackNs < 0 ? "eng-needs" : undefined}>{slackWords(path.slackNs, kind)}</span>{place && ` (${place})`}.</p>
      <div className="eng-actions">
        {database && Boolean(path.nets?.length) && <button disabled={!build?.current} title={build?.current ? "Opens the chip in OpenROAD with the wires of this path highlighted" : stale}
          onClick={() => onTimingNative(database, "", path.nets)}>Show in the layout</button>}
        <button onClick={() => onSource(path.report, path.line)}>Open the report</button>
      </div>
    </div>;
  };
  const told = [sentence("setup"), sentence("hold")].filter(Boolean);
  const late = Boolean(worst && [worst.setup, worst.hold].some(path => (path?.slackNs ?? 0) < 0));
  const list = reports.map(report => <details key={report.path}><summary title={report.path}>{report.kind && report.corner
    ? `${report.kind === "setup" ? "Slowest paths" : "Fastest paths"}, ${cornerOf(report.corner)}` : report.path}{report.current || build ? "" : " · the sources changed since"}</summary>
    {report.paths.map(path => <div className="eng-actions" key={path.line}>
      <button className="eng-link" onClick={() => onSource(report.path, path.line)}>{path.startpoint} → {path.endpoint ?? "unknown endpoint"} · slack {path.slackNs ?? "unknown"} ns</button>
      {report.database && path.endpoint && <button disabled={!report.current} title={report.current ? "Native endpoint fan-in cone; not a selected exact STA path" : stale} onClick={() => onTimingNative(report.database!, pin(path.endpoint))}>Native timing cone</button>}
      {report.database && Boolean(path.nets?.length) && <button disabled={!report.current} title={report.current ? "Highlight only nets listed in this STA path, including reported clock nets" : stale} onClick={() => onTimingNative(report.database!, "", path.nets)}>Highlight reported path nets</button>}
    </div>)}
  </details>);
  return <section className="eng-card" aria-label="Timing paths of the last build" ref={heading} tabIndex={-1}>
    <header className="eng-card-head"><strong>Timing paths</strong>{build?.createdAt && <small>Build of <When value={build.createdAt} /></small>}</header>
    {!reports.length && !unread.length && <p>No timing paths found. Run Build ASIC first; it writes the reports.</p>}
    {told}
    {broken && build?.final && <p className="eng-needs">{broken} The timing of its wires was finished before that, so these times are complete.</p>}
    {build && !build.final && told.length > 0 && <p className="eng-needs">{broken && `${broken} `}These times are an estimate from before the layout: no whole build of this project has got as far as the timing of its wires.</p>}
    {build && !build.current && <p className="eng-needs">{changed} Build again to see the new times.</p>}
    {late && build?.accepted && <p className="eng-muted">This build was accepted all the same: its rules do not judge every case that was timed.</p>}
    {unread.length > 0 && <p className="eng-needs">{plural(unread.length, "report is", "reports are")} too large to read here, so a worse path may stand there: {unread.join(", ")}</p>}
    {told.length ? <details><summary>More reports ({reports.length})</summary>{list}
      <p className="eng-muted">Each shows 100 paths at most. The reports of earlier steps and builds are in Results, with their build.</p></details> : list}
    {timing.truncated && <p className="eng-muted">Report list limited to 100 files.</p>}
  </section>;
}
