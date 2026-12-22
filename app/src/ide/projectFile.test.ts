import { expect, it } from "vitest";
import { isProjectFile } from "./projectFile";

it("knows both endings, whatever their capitals, and nothing else", () => {
  expect(["C:\\p\\Light.nanomuck", "/p/light.sbproj", "LIGHT.NanoMuck", "a.b.sbproj"].map(isProjectFile)).toEqual([true, true, true, true]);
  expect(["light.json", "nanomuck", "light.nanomuck.bak", ""].map(isProjectFile)).toEqual([false, false, false, false]);
});
