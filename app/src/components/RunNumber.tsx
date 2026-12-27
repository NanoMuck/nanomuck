import type { ProjectTest } from "../types";

/** The random number that a run was given, and for a failed one the way to the same run once more. */
export function RunNumber({ number, failed, asked, test, why, onAgain }: {
  number: number; failed: boolean;
  /** What the settings give the test now, null for nothing. Left out when that is not known here. */ asked?: ProjectTest["seed"] | null;
  /** The name of the test, where the button stands beside those of other tests. */ test?: string;
  /** Why nothing can be started now, else empty. */ why: string;
  onAgain?: () => void;
}) {
  // With another number in the settings such a run would say nothing about the test.
  const other = asked !== undefined && asked !== "new" && asked !== number;
  return <div className="run-number"><span>Random number {number}</span>
    {failed && other ? <span>{asked === null ? `The test has no random number now. To try ${number} again, choose The same each time under Change the test…, More, and write it there.` : `The test uses the number ${asked} now. To try ${number} again, write it under Change the test…, More, The number.`}</span>
      : failed && onAgain && <button type="button" aria-label={test && `Run again with this number: ${test}`} disabled={Boolean(why)} title={why || undefined} onClick={onAgain}>Run again with this number</button>}</div>;
}
