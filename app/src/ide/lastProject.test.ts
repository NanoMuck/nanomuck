// @vitest-environment jsdom
import { beforeEach, expect, it } from "vitest";
import { folderOf, forgetRecent, noteRecent, recentProjects, startFolder } from "./lastProject";

beforeEach(() => localStorage.clear());

it("keeps the newest first, and one path once whatever its capitals and slashes", () => {
  noteRecent("C:\\p\\Alpha\\alpha.nanomuck", "Alpha", "2026-12-22T09:00:00Z");
  noteRecent("C:\\p\\Beta\\beta.sbproj", "Beta", "2026-12-22T10:00:00Z");
  noteRecent("c:/P/alpha/ALPHA.nanomuck", "Alpha", "2026-12-22T11:00:00Z");
  expect(recentProjects().map(item => [item.name, item.at])).toEqual([["Alpha", "2026-12-22T11:00:00Z"], ["Beta", "2026-12-22T10:00:00Z"]]);
  forgetRecent("C:/p/beta/beta.sbproj");
  expect(recentProjects().map(item => item.name)).toEqual(["Alpha"]);
  for (let n = 0; n < 12; n += 1) noteRecent(`C:/p/${n}/x.nanomuck`, `P${n}`);
  expect(recentProjects()).toHaveLength(8);
  expect(recentProjects()[0]!.name).toBe("P11");
});

it("reads nonsense in the storage as an empty list", () => {
  for (const text of ["{", "7", "null", '{"a":1}', '[null,3,{"path":"C:/x"},{"path":7,"name":"n"}]']) {
    localStorage.setItem("nanomuck.recentProjects", text);
    expect(recentProjects(), text).toEqual([]);
  }
});

it("names a project by its last two folders, and starts the file window beside it", () => {
  expect(folderOf("C:\\Users\\ada\\projects\\Traffic Light\\light.nanomuck")).toBe("projects\\Traffic Light");
  expect(folderOf("/home/ada/projects/light/light.nanomuck")).toBe("projects/light");
  expect(folderOf("C:\\light.nanomuck")).toBe("C:");
  expect(startFolder("C:\\p\\Light\\light.nanomuck", "C:\\q\\Other\\o.sbproj")).toBe("C:\\p\\Light");
  expect(startFolder(null, "C:\\p\\Light\\light.nanomuck")).toBe("C:\\p");
  expect(startFolder(null, "C:\\Light\\light.nanomuck")).toBe("C:\\");
  expect(startFolder(null, null)).toBeUndefined();
});
