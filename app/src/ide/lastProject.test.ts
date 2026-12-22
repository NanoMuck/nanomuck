// @vitest-environment jsdom
import { beforeEach, expect, it } from "vitest";
import { folderOf, forgetRecent, lastFile, noteFile, noteRecent, recentProjects, startFolder } from "./lastProject";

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

it("keeps for each project the file on the screen and its line, for as many projects as the list has", () => {
  const alpha = "C:\\p\\Alpha\\alpha.nanomuck";
  expect(lastFile(alpha)).toBeNull();
  noteFile(alpha, "rtl/a.v", 12);
  noteFile("C:/p/beta/beta.sbproj", "rtl/b.v", 3);
  expect(lastFile("c:/P/alpha/ALPHA.nanomuck")).toEqual({ file: "rtl/a.v", line: 12 });
  noteFile(alpha, "rtl/a.v"); // shown again, before anybody has moved in it
  expect(lastFile(alpha)).toEqual({ file: "rtl/a.v", line: 12 });
  noteFile(alpha, "tb/a_tb.v");
  expect(lastFile(alpha)).toEqual({ file: "tb/a_tb.v" }); // the line belongs to its file
  expect(lastFile("C:/p/beta/beta.sbproj")).toEqual({ file: "rtl/b.v", line: 3 });
  for (let n = 0; n < 8; n += 1) noteFile(`C:/p/${n}/x.nanomuck`, "x.v", 1);
  expect(lastFile(alpha)).toBeNull();
  for (const text of ["{", "null", '[null,{"project":"C:/q/x","file":7}]', '[{"project":"C:/q/x"}]']) { localStorage.setItem("nanomuck.lastFiles", text); expect(lastFile("C:/q/x"), text).toBeNull(); }
  localStorage.setItem("nanomuck.lastFiles", '[{"project":"C:/q/x","file":"a.v","line":"9"}]');
  expect(lastFile("C:/q/x")).toEqual({ file: "a.v" });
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
