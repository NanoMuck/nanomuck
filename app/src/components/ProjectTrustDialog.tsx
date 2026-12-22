import { Modal } from "../ui";
import { answerTrust, plainText, useTrustQuestion, type TrustQuestion } from "../ide/projectTrust";

const footer = '[data-testid="project-trust"] .ui-modal-foot button';
/** Focus starts on Cancel, the first button of the footer: Enter on a question that just appeared must not run anything. */
const cancelButton = { get current() { return document.querySelector<HTMLButtonElement>(footer); } };

/** Asks before code of a project that NanoMuck did not make runs (ide/projectTrust.ts). Mounted once, by App, over whatever is open. */
export function ProjectTrustDialog() {
  const question = useTrustQuestion();
  return question ? <Question key={question.id} question={question} /> : null;
}

function Question({ question }: { question: TrustQuestion }) {
  return <Modal open title="Run code from this project?" size={640} testId="project-trust" initialFocus={cancelButton}
    onClose={() => void answerTrust(false)} secondary="Cancel" blockedReason={question.saving ? "Your answer is being saved." : undefined}
    primary={{ label: "Trust this project", busy: question.saving, onSelect: () => void answerTrust(true) }}>
    <p>NanoMuck has no record of making <strong><bdi>{plainText(question.name, 60)}</bdi></strong> (<code style={{ overflowWrap: "anywhere" }}><bdi>{plainText(question.root, 120)}</bdi></code>) on this PC. Simulating, building, checking or opening it in a native tool runs code that came with it: testbenches, scripts, constraints and commands in its project file.</p>
    <p>This is not a sandbox: that code can read and change your Windows files. NanoMuck has not checked it for harmful code. Go on only if you trust who made it.</p>
    <p>Looking at and editing files runs nothing.</p>
    {question.error && <p role="alert">{question.error}</p>}
  </Modal>;
}
