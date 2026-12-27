import { clockWords } from "../ide/clockPeriod";
import { roundClosed } from "../ide/dates";
import type { CommandArgs } from "../ide/commands";
import { layoutRunOf } from "../ide/layoutRuns";
import { PanelTools } from "./PanelTools";
import { EarlierRunsNote } from "./EarlierRuns";
import type { ChipGuideStage, ProjectOverview, ProjectResult, ResultState } from "../types";
import type { Enabled } from "../ide/commands";
import { effectiveState, TARGET_ROW, TIMING_ROW, type NextStep } from "../ide/nextStep";
import { resultWord, type ResultWord } from "../ide/resultWords";
import { testsOf } from "../ide/testList";
import { Button, Chip, Loading, type DisabledState } from "../ui";
import "./dashboard.css";
import { Clamp } from "./Prose";

/** Passed needs a saved run record; the service reads "stale" when files or the run's settings digest differ. */
export function resultChip(result: ProjectResult): ResultWord {
  const state = effectiveState(result);
  return resultWord({ state: state === "passed" && !result.job ? "not_run" : state, checked: result.checked, status: result.state === "running" ? undefined : result.status, kind: result.kind, ending: result.ending });
}

/** Result-row button text. Only actions that really start a run may say "Run"; the rest open a view. */
export function resultActionLabel(action: string, state: ResultState): string {
  if (action === "run.steps") return "Inspect";
  if (action === "run.timing") return state === "not_run" ? "Check the timing" : "Check again";
  if (action === "tools.timing") return "Show the paths";
  if (action === "run.simulate" || action === "run.build") return state === "not_run" ? "Run" : "Run again";
  return "Open";
}

/** The Journey's row when the next step belongs to no recorded result: setting up, watching, or the fabrication target. */
function extraRowTitle(next: NextStep): string {
  if (next.row === TARGET_ROW) return "Fabrication target";
  return next.state === "set-up-tools" ? "Tools" : next.state === "all-passed" ? "What comes next" : next.state === "add-files" ? "Circuit" : "Runs";
}

/** A step of a digital project whose part of the settings is not there yet. Its line shows where it comes in the order, and sets it up. */
type Row = ProjectResult & { section?: "simulation" | "asic" };
const BENCHES = ["simulation", "analog_simulation", "layout_verification"];
/** The lines of the Journey in their order. The service reports only what the project declares; the times before the layout come from a field of their own. */
export function journeyRows({ results, timingCheck, technology }: Pick<ProjectOverview, "results" | "timingCheck" | "technology">): Row[] {
  const rows: Row[] = [...results], has = (...kinds: string[]) => results.some(result => kinds.includes(result.kind));
  if (technology.top && !has(...BENCHES)) rows.unshift({ kind: "simulation", label: "RTL simulation", state: "not_run", section: "simulation", detail: "No test is set up yet. Name the file that tests your design." });
  if (technology.top && !has("asic_flow", "analog_simulation", "layout_verification")) rows.push({ kind: "asic_flow", label: "ASIC build", state: "not_run", section: "asic", detail: "Not set up yet: it needs a process and a clock." });
  const at = rows.findIndex(result => result.kind === "asic_flow");
  if (timingCheck) rows.splice(at < 0 ? rows.length : at, 0, timingCheck);
  return rows;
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
  const resultAction = (result: ProjectResult) => result.kind === TIMING_ROW ? (["review", "passed"].includes(result.state) ? "tools.timing" : result.state === "running" ? "panel.go.pipeline" : "run.timing") : result.kind === "simulation" ? "run.simulate" : result.kind === "asic_flow" ? (result.job && result.state !== "not_run" ? "run.steps" : "run.build") : result.job ? "run.open" : layoutRunOf(result.kind) ? "tools.layout" : result.kind === "analog_simulation" ? "tools.analog" : "tools.characterization";
  const rows = journeyRows(overview);
  // A timing file with a clock of its own counts more than the settings.
  const clockNs = overview.technology.clock?.source === "sdc" ? overview.technology.clock.periodNs : overview.technology.clockNs;
  const pointed = next.state !== "reading" && next.state !== "unread" && next.state !== "no-project";
  const nextResult = pointed ? rows.find(result => result.kind === next.row) : undefined;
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
      {rows.length === 0 && !extra ? <p className="muted">Nothing to run yet: add RTL, simulation or ASIC settings in Project settings.</p> :
        <div className="dash-table-scroll"><table className="dash-results" role="table" aria-label="Journey">
          <thead className="dash-visually-hidden"><tr role="row">{["Check", "State", "Detail", "Run ID", "Actions"].map(name => <th key={name} role="columnheader" scope="col">{name}</th>)}</tr></thead>
          <tbody>{next.row !== TARGET_ROW && extraRow}{rows.map((result) => {
          const action = result.section ? "project.settings" : resultAction(result);
          const isNext = result === nextResult, tests = testsOf(result);
          const why = !isNext ? notReady[action] : undefined;
          const whyId = why ? `journey-why-${result.kind}` : undefined;
          return <tr role="row" key={result.kind} className={isNext ? "dash-next-row" : undefined} aria-current={isNext ? "step" : undefined} data-testid={isNext ? "journey-next-row" : undefined}>
            <td role="cell">{result.label} {isNext && nextPill}</td><td role="cell">{result.section ? <Chip status="not-run" label="Not set up" /> : <Chip {...resultChip(result)} />}</td>
            <td role="cell" className="dash-detail">{/* P14: a failed run's own sentence is a finding (Problems, Evidence); the Journey owns the state. Of several tests it says which of them failed. */}{(tests || resultChip(result).status !== "failed") && result.detail}{isNext && !(tests && next.detail === result.detail) && <small className="dash-next-why">{next.detail}</small>}</td>
            <td role="cell">{result.job && <code>{result.job}</code>}</td>
            <td role="cell" className="dash-result-actions">{tests?.some(part => part.job) && <button onClick={() => onAction("run.log")} title="Each test with its result, its output and its waveform">Show the tests</button>}{result.job && result.state !== "not_run" && result.state !== "running" && <>
              {result.kind === "simulation" && !tests && (result.waveform
                ? <button onClick={() => onAction("run.open", { job: result.job })} title="Open the last run's waveform without running again">Waveform</button>
                : <button onClick={() => onAction("run.log")} title="This run recorded no waveform. Open what the simulator said">Open log</button>)}
              {result.layout && onOpenLayout && <button onClick={() => onOpenLayout(result.job!)} title="Open the layout (GDS) this build made">Layout</button>}
              <button onClick={() => onAction("run.outputs", { job: result.job })} title="Every log, report, netlist, waveform and layout this run recorded">Outputs</button></>}
              {isNext ? nextButton : action && <button disabled={Boolean(why)} title={why} aria-describedby={whyId} onClick={() => onAction(action, action === "tools.layout" ? { layoutRun: layoutRunOf(result.kind) } : result.section ? { section: result.section } : { job: result.job })}>{result.section ? "Set up" : tests ? "Run all tests" : resultActionLabel(action, result.state)}</button>}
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
          <dt>Clock</dt><dd>{clockNs ? `${clockNs} ns (${clockWords(clockNs)})` : "—"}</dd>
        </dl>
      </div>
      </section>
    </details>

    <details className="dash-section dash-evidence">
      <summary>Evidence &amp; prerequisites</summary>
      <ol className="dash-guide">{overview.guide.map((stage: ChipGuideStage) => <li key={stage.number} className={`guide-${stage.status}`}>
        <span className="dash-guide-status">{stage.number.toString().padStart(2, "0")} · {stage.status.replace("_", " ")}</span><strong>{stage.title}</strong><small><Clamp text={stage.detail} label={`About step ${stage.number}`} docs="firstChip" /></small>{stage.action && <button onClick={() => stage.section ? onAction(stage.action!, { section: stage.section }) : onAction(stage.action!)}>Open step →</button>}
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
