import { Button, Modal } from "../ui";
import { fixesOfPoint, type ProblemFix } from "../ide/problemFixes";
import { answerStart, useStartQuestion, type StartPoint } from "../ide/startQuestion";
import "./start-question.css";

/** Focus starts on Cancel, the first button of the footer: Enter on a question that just appeared must not start anything. */
const cancelButton = { get current() { return document.querySelector<HTMLButtonElement>('[data-testid="start-question"] .ui-modal-foot button'); } };

/**
 * What the service found before a run starts (ide/startQuestion.ts), in one question with the way out of each point. Mounted once, by
 * App. `onFix` carries an offer out after the start has ended; it never starts the run again. `project`: the open one, the only one
 * that an offer can change.
 */
export function StartQuestionDialog({ project, onFix }: { project: string | null; onFix: (point: StartPoint, fix: ProblemFix) => void }) {
  const question = useStartQuestion();
  if (!question) return null;
  const { id, title, points, stopped } = question, here = question.descriptorPath === project;
  // The start ends first, with all that waits for it: only then the settings are free to change.
  const press = (point: StartPoint, fix: ProblemFix) => { answerStart(false); window.setTimeout(() => onFix(point, fix)); };
  return <Modal key={id} open title={title} size={640} testId="start-question" initialFocus={cancelButton} onClose={() => answerStart(false)} secondary="Cancel"
    alternate={stopped ? undefined : { label: "Start all the same", onSelect: () => answerStart(true) }}>
    <div className="start-question">
      {!stopped && <p>{points.length > 1 ? `NanoMuck found ${points.length} things to look at first. Nothing has started.` : "Look at this first. Nothing has started."}</p>}
      <ul>{points.map((point, index) => <li key={`${point.id}:${index}`}>
        <p>{point.message}</p>
        {point.hint && <p className="start-question-hint">{point.hint}</p>}
        {here && <div>{fixesOfPoint(point).map(fix => <Button key={fix.label} title={fix.title} onClick={() => press(point, fix)}>{fix.label}</Button>)}</div>}
      </li>)}</ul>
    </div>
  </Modal>;
}
