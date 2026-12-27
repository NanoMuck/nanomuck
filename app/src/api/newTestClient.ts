/**
 * A new test for a circuit, made from its pins (daemon/nanomuckd/new_test.py):
 *   POST /api/v1/projects/new-test   {descriptorPath, module, test}: the text for the module `test`
 * The service only reads the project. The window writes the file, so this is no change that the Explorer has to look for (written.ts).
 */
import { HTTP_BASE } from "./client";
import { connectionFailure } from "./endpoints";
import { RequestError, readRefusal } from "./requestError";

/** `from`: "frame" when no test can be made for these pins. Then the text is the empty frame, and `unread` says why. */
export interface NewTest { text: string; module: string; from: "pins" | "frame"; unread: string | null }

const TIMEOUT_MS = 15_000;

export async function newTest(descriptorPath: string, module: string, test: string): Promise<NewTest> {
  let response: Response, answer: NewTest | null;
  try {
    response = await fetch(`${HTTP_BASE}/api/v1/projects/new-test`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath, module, test }), signal: AbortSignal.timeout(TIMEOUT_MS) });
    answer = response.ok ? await response.json() as NewTest | null : null;
  } catch (error) { throw new Error(connectionFailure(HTTP_BASE, false), { cause: error }); }
  if (!response.ok) throw new RequestError(await readRefusal(response));
  if (typeof answer?.text !== "string") throw new Error("The answer of NanoMuck's service has no text.");
  return answer;
}
