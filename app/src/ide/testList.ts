import type { ProjectInfo, ProjectResult } from "../types";

/** Several tests of a project that run one after the other as one piece of work (daemon/nanomuckd/tests_run.py). `pipeline`: the build that waits for them.
 * `stopping`: told to end, and the test at work has not ended yet. */
export interface TestListRecord {
  id: string; projectRoot: string; createdAt: string; completedAt: string | null; status: "running" | "done" | "cancelled"; pipeline: string | null; stopping?: boolean;
  tests: { name: string; jobId: string | null; state: "waiting" | "running" | "ended" | "not_started" | "left_out"; error: string | null }[];
}
/** What the overview says of one test. */
export type TestPart = NonNullable<ProjectResult["parts"]>[number];

/** Whether the project file names more than one test. */
export const severalTests = (descriptor: Pick<ProjectInfo["descriptor"], "simulation"> | null | undefined): boolean => Boolean(descriptor?.simulation?.moreTests?.length);

/** The tests behind the row of the simulation. Null for a project with one test, and for the digital checks: their row has parts, too. */
export const testsOf = (result: Pick<ProjectResult, "kind" | "parts"> | null | undefined): TestPart[] | null => result?.kind === "simulation" && result.parts?.length ? result.parts : null;

export const listRuns = (list: TestListRecord | null | undefined): list is TestListRecord & { status: "running" } => list?.status === "running";

/** How far a list is. None of this ever goes back, so of two answers about one list the higher one is the later one. */
const far = (list: TestListRecord) => (listRuns(list) ? Number(Boolean(list.stopping)) : 2)
  + list.tests.reduce((sum, { state, jobId }) => sum + (state === "waiting" ? 0 : state === "running" ? 1 : 3) + Number(Boolean(jobId)), 0);

/** Of what is known and an answer: the later one. A message can be faster than an answer, and after a restart the service knows of no list. */
export function laterList(known: TestListRecord | null, answer: TestListRecord | null): TestListRecord | null {
  if (!known || !answer || known.projectRoot !== answer.projectRoot) return answer;
  return known.id === answer.id ? (far(known) > far(answer) ? known : answer) : Date.parse(known.createdAt) > Date.parse(answer.createdAt) ? known : answer;
}

/** The run that the list has begun last, also between two tests. */
export const runOfList = (list: TestListRecord | null | undefined): string | undefined => listRuns(list) ? list.tests.filter(test => test.jobId).at(-1)?.jobId ?? undefined : undefined;

/** The sentence of the service about a list at work (daemon/nanomuckd/tests_row.py), before the overview has it. */
export function listSaid({ tests }: TestListRecord): string {
  const at = (["running", "waiting"] as const).map(state => tests.findIndex(test => test.state === state)).find(found => found >= 0) ?? tests.length - 1;
  return `Test ${at + 1} of ${tests.length} is running: ${tests[at]?.name}.`;
}

/** A setting of a further test, such as simulation.moreTests.0.top. */
export const isFurtherTest = (at: string): boolean => /^simulation\.moreTests\.\d+\./.test(at);
