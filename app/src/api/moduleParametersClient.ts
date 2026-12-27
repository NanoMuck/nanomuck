/**
 * The parameters of the top module (daemon/nanomuckd/module_parameters.py):
 *   POST /api/v1/projects/module-parameters   {descriptorPath, descriptor}: the settings as they stand in the window
 * The service only reads the project.
 */
import { HTTP_BASE } from "./client";
import { connectionFailure } from "./endpoints";
import { RequestError, readRefusal } from "./requestError";

export interface ModuleParameter { name: string; type: string; /** The value as the source writes it; empty when it has none. */ source: string; /** The same as a number, when it is a plain one. */ number: number | null; line: number; /** Why it cannot be set here. */ why: string | null }
/** What one test has to have, so that it tries the values. `fixed`: a localparam of the test has the name. `lines` go into the test, `hand` to the place where it uses the module. */
export interface TestNeeds { test: string; said: string; missing: string[]; fixed: string[]; lines: string[]; hand: string }
export interface ModuleParameters {
  module: string; /** Why the parameters are not known. */ unread: string | null; /** Why no run can start with these values. */ blocked: string | null;
  parameters: ModuleParameter[]; /** Values without a parameter in the source. */ gone: { name: string; said: string | null }[]; tests: TestNeeds[];
}

const TIMEOUT_MS = 15_000;

export async function moduleParameters(descriptorPath: string, descriptor: object): Promise<ModuleParameters> {
  let response: Response, answer: ModuleParameters | null;
  try {
    response = await fetch(`${HTTP_BASE}/api/v1/projects/module-parameters`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptorPath, descriptor }), signal: AbortSignal.timeout(TIMEOUT_MS) });
    answer = response.ok ? await response.json() as ModuleParameters | null : null;
  } catch (error) { throw new Error(connectionFailure(HTTP_BASE, false), { cause: error }); }
  if (!response.ok) throw new RequestError(await readRefusal(response));
  if (!Array.isArray(answer?.parameters)) throw new Error("The answer of NanoMuck's service has no parameters.");
  return answer;
}
