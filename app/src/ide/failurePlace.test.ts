import { expect, it } from "vitest";
import type { Job } from "../types";
import { failurePlace } from "./failurePlace";

const run = (details: object | null, kind = "simulation") => ({ errorDetails: details, kind }) as Pick<Job, "errorDetails" | "kind">;

it.each([
  ["a listed file is missing: the settings that list it", { action: "settings.design", file: "src/gone.sv" }, undefined, { kind: "settings", section: "design" }],
  ["the run names its line", { file: "src/a.sv", line: 7, action: "open.file" }, { file: "src/b.sv", line: 2 }, { kind: "source", file: "src/a.sv", line: 7 }],
  ["a line that only the Problems list knows", null, { file: "src/b.sv", line: 2 }, { kind: "source", file: "src/b.sv", line: 2 }],
  ["another command is the cure: the log says it", { file: "src/a.sv", action: "tools.runtime" }, undefined, { kind: "log" }],
  ["nothing is known", null, undefined, { kind: "log" }],
])("%s", (_name, details, problem, place) => { expect(failurePlace(run(details), problem)).toEqual(place); });

it("a test that printed FAIL ends in Run output: the waveform is open already and does not say where to look", () => {
  expect(failurePlace({ ...run(null), status: "succeeded" })).toEqual({ kind: "box" });
  expect(failurePlace({ ...run(null), status: "failed" })).toEqual({ kind: "log" });
});

it.each([{ action: "settings.analog" }, { file: "analog/rc.cir", line: 3 }, null])("a failed circuit run is shown in Run output, which says the reason and has the button to its cause: %o", details => {
  expect(failurePlace(run(details, "analog_simulation"), { file: "analog/rc.cir", line: 3 })).toEqual({ kind: "box" });
});
