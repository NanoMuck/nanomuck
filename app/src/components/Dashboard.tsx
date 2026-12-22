import { roundClosed } from "../ide/dates";
import type { CommandArgs } from "../ide/commands";
import { layoutRunOf } from "../ide/layoutRuns";
import { PanelTools } from "./PanelTools";
import { EarlierRunsNote } from "./EarlierRuns";
import type { ChipGuideStage, ProjectOverview, ProjectResult, ResultState } from "../types";
import type { Enabled } from "../ide/commands";
import { effectiveState, TARGET_ROW, type NextStep } from "../ide/nextStep";
import { resultWord, type ResultWord } from "../ide/resultWords";
import { Button, Chip, Loading, type DisabledState } from "../ui";
import "./dashboard.css";
import { Clamp } from "./Prose";

/** Passed needs a saved run record; the service reads "stale" when files or the run's settings digest differ. */
export function resultChip(result: ProjectResult): ResultWord {
  const state = effectiveState(result);
  return resultWord({ state: state === "passed" && !result.job ? "not_run" : state, checked: result.checked, status: result.state === "running" ? undefined : result.status });
}

/** Result-row button text. Only actions that really start a run may say "Run"; the rest open a view. */
export function resultActionLabel(action: string, state: ResultState): string {
  if (action === "run.steps") return "Inspect";
  if (action === "run.simulate" || action === "run.build") return state === "not_run" ? "Run" : "Run again";
  return "Open";
}

/** The Journey's row when the next step belongs to no recorded result: setting up, watching, or the fabrication target. */
function extraRowTitle(next: NextStep): string {
  if (next.row === TARGET_ROW) return "Fabrication target";
  return next.state === "set-up-tools" ? "Tools" : next.state === "all-passed" ? "What comes next" : "Runs";
}

/** The project at a glance: the Journey list (every result with a distinct state, the next step highlighted),
 * target, technology, the guide's stages and the waivers. The status bar owns the problem counts. */
export function Dashboard({ overview, next, nextReason, onNext, onAction, onOpenProblems, onRefresh, notReady = {}, onCheckTools, onOpenLayout }: {
  overview: ProjectOverview | null;
  /** The one next action (ide/nextStep.ts), the same the top bar's primary button names, and why it cannot run. */
  next: NextStep; nextReason: Enabled; onNext: () => void;
  onAction: (action: string, context?: CommandArgs) => void;
  onOpenProblems: () => void; onRefresh: () => void;
  /** Why a row's run cannot start: set only when the service said so, never while it is asked or the question failed. */
  notReady?: Partial<Record<string, string>>; onCheckTools?: () => void;
  /** Opens the layout that a chip build recorded. */
  onOpenLayout?: (job: string) => void;
}) {
  if (!overview) return <div className="dashboard"><Loading label="Reading the project…" /></div>;
  const resultAction = (result: ProjectResult) => result.kind === "simulation" ? "run.simulate" : result.kind === "asic_flow" ? (result.job && result.state !== "not_run" ? "run.steps" : "run.build") : result.job ? "run.open" : layoutRunOf(result.kind) ? "tools.layout" : result.kind === "analog_simulation" ? "tools.analog" : "tools.characterization";
  const pointed = next.state !== "reading" && next.state !== "unread" && next.state !== "no-project";
  const nextResult = pointed ? overview.results.find(result => result.kind === next.row) : undefined;
  const extra = pointed && !nextResult;
  const cannot: DisabledState = nextReason === true ? {} : { disabled: true, disabledReason: nextReason };
  const nextButton = <Button variant="secondary" size={28} data-testid="journey-next" onClick={onNext} {...cannot}>{next.label}</Button>;
  const nextPill = <span className="dash-next-pill">Next</span>;
  const extraRow = extra && <tr role="row" className="dash-next-row" aria-current="step" data-testid="journey-next-row">
    <td role="cell">{extraRowTitle(next)} {nextPill}</td>
    <td role="cell" />
    <td role="cell" className="dash-detail">{next.detail}{next.state === "choose-target" && <small className="dash-targets">Also: <button type="button" className="link" onClick={() => onAction("tools.waferspace")}>wafer.space</button> <button type="button" className="link" onClick={() => onAction("tools.chip")}>Chip &amp; pads</button></small>}</td>
    <td role="cell" />
    <td role="cell" className="dash-result-actions">{nextButton}</td>
  </tr>;
  return <div className="dashboard" aria-label="Project overview">
    <PanelTools info={<>Project {overview.name}<br />{overview.root}</>} infoLabel="About this project"><button type="button" onClick={onRefresh}>Refresh</button></PanelTools>

    <section className="dash-section dash-journey" aria-label="Journey">
      <div className="dash-section-head"><h2>Journey</h2><span className="dash-links"><button className="link" onClick={() => onAction("tools.characterization")}>Verify &amp; characterize</button><button className="link" onClick={() => onOpenProblems()}>Open Problems</button></span></div>
      <EarlierRunsNote count={overview.earlierRuns ?? 0} onShow={() => onAction("run.outputs", { job: "all" })} />
      {overview.results.length === 0 && !extra ? <p className="muted">Nothing to run yet: add RTL, simulation or ASIC settings in Project build settings.</p> :
        <div className="dash-table-scroll"><table className="dash-results" role="table" aria-label="Journey">
          <thead className="dash-visually-hidden"><tr role="row">{["Check", "State", "Detail", "Run ID", "Actions"].map(name => <th key={name} role="columnheader" scope="col">{name}</th>)}</tr></thead>
          <tbody>{next.row !== TARGET_ROW && extraRow}{overview.results.map((result) => {
          const action = resultAction(result);
          const isNext = result === nextResult;
          const why = !isNext ? notReady[action] : undefined;
          const whyId = why ? `journey-why-${result.kind}` : undefined;
          return <tr role="row" key={result.kind} className={isNext ? "dash-next-row" : undefined} aria-current={isNext ? "step" : undefined} data-testid={isNext ? "journey-next-row" : undefined}>
            <td role="cell">{result.label} {isNext && nextPill}</td><td role="cell"><Chip {...resultChip(result)} /></td>
            <td role="cell" className="dash-detail">{/* P14: a failed run's own sentence is a finding (Problems, Evidence); the Journey owns the state. */}{resultChip(result).status !== "failed" && result.detail}{isNext && <small className="dash-next-why">{next.detail}</small>}</td>
            <td role="cell">{result.job && <code>{result.job}</code>}</td>
            <td role="cell" className="dash-result-actions">{result.job && result.state !== "not_run" && result.state !== "running" && <>
              {result.kind === "simulation" && (result.waveform
                ? <button onClick={() => onAction("run.open", { job: result.job })} title="Open the last run's waveform without running again">Waveform</button>
                : <button onClick={() => onAction("run.log")} title="This run recorded no waveform. Open what the simulator said">Open log</button>)}
              {result.layout && onOpenLayout && <button onClick={() => onOpenLayout(result.job!)} title="Open the layout (GDS) this build made">Layout</button>}
              <button onClick={() => onAction("run.outputs", { job: result.job })} title="Every log, report, netlist, waveform and layout this run recorded">Outputs</button></>}
              {isNext ? nextButton : action && <button disabled={Boolean(why)} title={why} aria-describedby={whyId} onClick={() => onAction(action, action === "tools.layout" ? { layoutRun: layoutRunOf(result.kind) } : { job: result.job })}>{resultActionLabel(action, result.state)}</button>}
              {why && <small className="dash-why"><span id={whyId}>{why}</span> <button type="button" className="link" onClick={onCheckTools}>Check again</button></small>}</td>
          </tr>;
        })}{next.row === TARGET_ROW && extraRow}</tbody></table></div>}
    </section>

    <details className="dash-metadata">
      <summary>Target &amp; technology</summary>
      <section className="dash-cards">
      <div className="dash-card">
        <h3>Target</h3>
        <strong>{overview.target.title}</strong>
        {overview.target.detail && <span>{overview.target.detail}</span>}
        {overview.target.deadline && <small>{roundClosed(overview.target.deadline) ? `This round closed on ${overview.target.deadline}. You can still build and check the chip.` : `Hand in by ${overview.target.deadline} (check the organiser for current dates).`}</small>}
        {overview.target.action && <button onClick={() => onAction(overview.target.action!)}>Open target</button>}
      </div>
      <div className="dash-card">
        <h3>Technology</h3>
        <dl>
          <dt>Top</dt><dd>{overview.technology.top ?? "—"}</dd>
          <dt>PDK</dt><dd>{overview.technology.pdk ?? "—"}</dd>
          <dt>Cells</dt><dd>{overview.technology.scl ?? "—"}</dd>
          <dt>Clock</dt><dd>{overview.technology.clockNs ? `${overview.technology.clockNs} ns (${(1000 / overview.technology.clockNs).toFixed(2)} MHz)` : "—"}</dd>
        </dl>
      </div>
      </section>
    </details>

    <details className="dash-section dash-evidence">
      <summary>Evidence &amp; prerequisites</summary>
      <ol className="dash-guide">{overview.guide.map((stage: ChipGuideStage) => <li key={stage.number} className={`guide-${stage.status}`}>
        <span className="dash-guide-status">{stage.number.toString().padStart(2, "0")} · {stage.status.replace("_", " ")}</span><strong>{stage.title}</strong><small><Clamp text={stage.detail} label={`About step ${stage.number}`} docs="firstChip" /></small>{stage.action && <button onClick={() => onAction(stage.action!)}>Open step →</button>}
      </li>)}</ol>
    </details>

    {overview.waivers.length > 0 && <section className="dash-section">
      <h2>Accepted findings</h2>
      <div className="dash-table-scroll"><table className="dash-results dash-waivers" role="table" aria-label="Accepted findings">
        <thead className="dash-visually-hidden"><tr role="row">{["Check", "Run ID", "Reason", "Recorded by"].map(name => <th key={name} role="columnheader" scope="col">{name}</th>)}</tr></thead>
        <tbody>{overview.waivers.map((waiver) => <tr role="row" key={`${waiver.job}-${waiver.check}`}>
        <td role="cell">{waiver.label ?? waiver.check}</td><td role="cell"><code>{waiver.job}</code></td><td role="cell" className="dash-detail">{waiver.reason}</td><td role="cell">{waiver.author}, {waiver.date}</td>
      </tr>)}</tbody></table></div>
      <small className="muted">This counts for one build. A new build shows the finding again.</small>
    </section>}
  </div>;
}
