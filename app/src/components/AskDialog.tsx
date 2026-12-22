import { answer, useQuestion } from "../ide/ask";
import { Modal } from "../ui";

/** The button that changes nothing is the first one of the footer. */
const harmless = { get current() { return document.querySelector<HTMLButtonElement>('[data-testid="question"] .ui-modal-foot button'); } };

/** The one question box of the window. Escape, the scrim, the close button and the first button change nothing. */
export function AskDialog() {
  const question = useQuestion();
  if (!question) return null;
  const { id, title, message, list, yes, other, no = "Cancel", danger } = question;
  return <Modal key={id} open title={title} size={480} testId="question" onClose={() => answer("no")} secondary={no} initialFocus={danger ? harmless : undefined}
    alternate={other ? { label: other, onSelect: () => answer("other"), danger: danger === "other" } : undefined}
    primary={{ label: yes, onSelect: () => answer("yes"), danger: danger === "yes" }}>
    <p>{message}</p>
    {list?.length ? <ul>{list.map(line => <li key={line}>{line}</li>)}</ul> : null}
  </Modal>;
}
