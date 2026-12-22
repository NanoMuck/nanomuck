import { expect, it } from "vitest";
import { windowTitle } from "./windowTitle";

it("names the project, with a dot while something is not saved", () => {
  expect([windowTitle("Traffic Light", false), windowTitle("Traffic Light", true), windowTitle(null, true)]).toEqual(["Traffic Light - NanoMuck", "● Traffic Light - NanoMuck", "NanoMuck"]);
});
