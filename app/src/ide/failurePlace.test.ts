import { expect, it } from "vitest";
import type { Job } from "../types";
import { failurePlace } from "./failurePlace";

const run = (details: object | null) => ({ errorDetails: details }) as Pick<Job, "errorDetails">;

it.each([
  ["a listed file is missing: the settings that list it", { action: "settings.design", file: "src/gone.sv" }, undefined, { kind: "settings", section: "design" }],
  ["the run names its line", { file: "src/a.sv", line: 7, action: "open.file" }, { file: "src/b.sv", line: 2 }, { kind: "source", file: "src/a.sv", line: 7 }],
  ["a line that only the Problems list knows", null, { file: "src/b.sv", line: 2 }, { kind: "source", file: "src/b.sv", line: 2 }],
  ["another command is the cure: the log says it", { file: "src/a.sv", action: "tools.runtime" }, undefined, { kind: "log" }],
  ["nothing is known", null, undefined, { kind: "log" }],
])("%s", (_name, details, problem, place) => { expect(failurePlace(run(details), problem)).toEqual(place); });
