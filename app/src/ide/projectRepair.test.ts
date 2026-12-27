import { describe, expect, it } from "vitest";
import { RequestError } from "../api/requestError";
import { damagedProject, putGoodSettings, wrongLine } from "./projectRepair";

const refused = (message: string, status = 400) => new RequestError({ message, status, code: null, body: { detail: message } });
const good = JSON.stringify({ schemaVersion: 1, name: "Lab", design: { top: "a", sources: ["a.v"] }, asic: { flow: "x", clock: { port: "clk", periodNs: 10 } }, analog: { checks: [{ name: "one", at: 1 }, { name: "two", at: 2 }] } }, null, 2);
const lineOf = (text: string, part: string) => text.slice(0, text.indexOf(part)).split("\n").length;
const disk = (files: Record<string, string>) => async (root: string, path: string) => { const text = files[`${root}|${path}`]; if (text === undefined) throw new Error("Project file does not exist"); return text; };

describe("the line of a project file that has to be changed", () => {
  it("comes from the words of the service, at the start and after a save that was refused", () => {
    expect(wrongLine("The project file Lab.nanomuck cannot be read. Line 2: a comma is missing.", "{")).toBe(2);
    expect(wrongLine("Not saved. Project file, line 14: a value is missing.", "{")).toBe(14);
    expect(wrongLine("The project file Lab.nanomuck cannot be read. It is empty.", "")).toBeNull();
  });
  it("is the one of the setting that is refused", () => {
    const at = (message: string, text = good) => wrongLine(`Invalid project descriptor at ${message}`, text);
    expect(at("asic.clock.periodNs: It must be a number.")).toBe(lineOf(good, '"periodNs"'));
    expect(at("analog.checks.1 (two): 'from' is a required property")).toBe(lineOf(good, '"two"') - 1);
    expect(at("analog.checks.1 (two).at: It must be a number.")).toBe(lineOf(good, '"at": 2'));
    expect(at("asic: Additional properties are not allowed ('flow' was unexpected)")).toBe(lineOf(good, '"flow"'));
    expect(at("project: Additional properties are not allowed ('name' was unexpected)")).toBe(lineOf(good, '"name": "Lab"'));
    const newer = "The project may have been saved with a newer version of NanoMuck. Open it with that version, or correct the name";
    expect(at(`asic: "flow" is not known here. ${newer}.`)).toBe(lineOf(good, '"flow"'));
    expect(at(`project: "name" is not known here. ${newer}.`)).toBe(lineOf(good, '"name": "Lab"'));
    expect(at(`asic: "flow" and "clock" are not known here. ${newer}s.`)).toBe(lineOf(good, '"flow"')); // the first of several
    expect(at(`design: "top", "sources" and 4 more are not known here. ${newer}s.`)).toBe(lineOf(good, '"top"'));
  });
  it("is not guessed", () => {
    expect(wrongLine("Invalid project descriptor at project: 'schemaVersion' is a required property", good)).toBeNull();
    expect(wrongLine("Invalid project descriptor at asic.clock: x", "{ no longer good")).toBeNull();
    expect(wrongLine("Die area must have positive width and height", good)).toBeNull();
  });
});

describe("a project file that does not open", () => {
  const path = "C:\\chips\\Lab\\Lab.nanomuck", folder = "C:\\chips\\Lab", copy = `${folder}|.wafersmith/last-good/Lab.nanomuck.json`;
  const reason = refused("The project file Lab.nanomuck cannot be read. Line 1: a value is missing.");
  it("comes with its text and the last good settings", async () => {
    const found = await damagedProject(path, reason, disk({ [`${folder}|Lab.nanomuck`]: "{", [copy]: JSON.stringify({ savedAt: "2026-12-22T19:14:00Z", text: good }) }));
    expect(found).toEqual({ path, folder, file: "Lab.nanomuck", reason: reason.message, text: "{", good: { savedAt: "2026-12-22T19:14:00Z", text: good } });
  });
  it("is offered no copy that is damaged, is no copy or is the same text", async () => {
    for (const kept of ["{", "[]", "null", JSON.stringify({ savedAt: "x" }), JSON.stringify({ savedAt: "2026-12-22T19:14:00Z", text: "{" })])
      expect((await damagedProject(path, reason, disk({ [`${folder}|Lab.nanomuck`]: "{", [copy]: kept })))!.good).toBeNull();
  });
  it("can be no text at all, and then the good settings are the way", async () => {
    const found = await damagedProject("C:\\Lab.nanomuck", reason, disk({ "C:\\|.wafersmith/last-good/Lab.nanomuck.json": JSON.stringify({ savedAt: "2026-12-22T19:14:00Z", text: good }) }));
    expect([found!.folder, found!.text, found!.good!.text]).toEqual(["C:\\", null, good]);
    expect(await damagedProject(path, reason, disk({}))).toBeNull(); // nothing to show or to bring back
  });
  it("is another matter when the file is gone, is no project or the service did not answer", async () => {
    const all = disk({ [`${folder}|Lab.nanomuck`]: "{" });
    for (const other of [refused(`${path} is not there any more. It was moved, renamed or deleted.`), refused("Choose a NanoMuck project: a file that ends in .nanomuck."), refused("x", 500), new Error("The service does not answer.")])
      expect(await damagedProject(path, other, all)).toBeNull();
  });
  it("is named after the good settings took its place", async () => {
    const files = ["Lab.nanomuck", "Lab damaged.txt"], written: unknown[][] = [];
    const kept = await putGoodSettings({ path, folder, file: "Lab.nanomuck", reason: "", text: "{", good: { savedAt: "", text: good } }, {
      readFile: async () => "{",
      listFiles: async () => files.map(name => ({ path: name, kind: "file" as const })),
      writeFile: async (...args: unknown[]) => { written.push(args); files.push("Lab damaged 2.txt"); } });
    expect(kept).toBe("Lab damaged 2.txt");
    expect(written).toEqual([[folder, "Lab.nanomuck", good]]); // no text is expected: the service keeps what is there then
  });
});
