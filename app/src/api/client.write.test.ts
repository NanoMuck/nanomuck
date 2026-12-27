import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, ownLostSave } from "./client";
import { fileChanged } from "./requestError";

/** The file on the disk, and what happens to the next saves: "lost" is carried out and its answer never comes, "away" never arrives.
 * `looks`: how often the file was read. */
let disk: string, fate: ("lost" | "away")[], sent: { content: string; expected?: string }[], looks: number, readable: boolean;
const answer = (status: number, body: unknown = null) => ({ ok: status < 400, status, statusText: "", json: async () => body });
const failure = async (work: Promise<unknown>) => work.then(() => null, (reason: unknown) => reason);
const save = (content: string, expected?: string, path = "a.cir") => api.writeFile("C:/p", path, content, expected);

beforeEach(() => {
  disk = "old\n"; fate = []; sent = []; looks = 0; readable = true;
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
    if (init?.method !== "PUT") {
      looks += 1;
      if (!readable) throw new TypeError("Failed to fetch");
      return { ...answer(200), text: async () => disk };
    }
    const { content, expected } = JSON.parse(String(init.body)) as { content: string; expected?: string }, now = fate.shift();
    sent.push({ content, expected });
    if (now === "away") throw new TypeError("Failed to fetch");
    if (expected !== undefined && expected !== disk) return answer(409, { detail: { code: "file_changed", message: "changed by another program" } });
    disk = content;
    if (now === "lost") throw new TypeError("Failed to fetch");
    return answer(204);
  });
});
afterEach(async () => { await save("", undefined); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("a save whose answer never came", () => {
  it("is no change by another program when it is sent again, or when more was typed since", async () => {
    fate = ["lost"];
    expect(String(await failure(save("mine\n", "old\n")))).toContain("does not answer");
    expect(await failure(save("mine\n", "old\n"))).toBeNull();
    fate = ["lost", "away", "away"];
    for (const text of ["more\n", "more and\n", "more and more\n"]) await failure(save(text, "mine\n"));
    expect(disk).toBe("more\n");
    expect(await failure(save("the end\n", "mine\n"))).toBeNull();
    expect(disk).toBe("the end\n");
  });

  it("does not hide a change by another program", async () => {
    fate = ["lost"];
    await failure(save("mine\n", "old\n"));
    disk = "theirs\n";
    expect(fileChanged(await failure(save("mine again\n", "old\n")))).toBe(true);
    expect(disk).toBe("theirs\n");
    // The person looked at that text and loaded it: what was sent before is over.
    disk = "mine\n";
    expect(fileChanged(await failure(save("on top\n", "theirs\n")))).toBe(true);
    expect(disk).toBe("mine\n");
  });

  it("is forgotten once a save is answered, and says nothing about another file", async () => {
    fate = ["lost"];
    await failure(save("mine\n", "old\n"));
    expect(fileChanged(await failure(save("x\n", "old\n", "b.cir")))).toBe(true);
    expect(await failure(save("next\n", "old\n"))).toBeNull();
    disk = "mine\n"; // somebody put the older text back
    expect(fileChanged(await failure(save("last\n", "next\n")))).toBe(true);
    expect(disk).toBe("mine\n");
  });

  it("is over when the file was read with another text, also when somebody puts the text of that save back", async () => {
    fate = ["lost"];
    await failure(save("mine\n", "old\n"));
    expect(await api.readFile("C:/p", "a.cir")).toBe("mine\n"); // the person opens the file again
    expect(ownLostSave("C:/p", "a.cir", "\ufeffmine\r\n")).toBe(true);
    disk = "theirs\n";
    expect(await api.readFile("C:/p", "a.cir")).toBe("theirs\n");
    disk = "mine\n";
    expect(fileChanged(await failure(save("on top\n", "theirs\n")))).toBe(true);
    expect([disk, ownLostSave("C:/p", "a.cir", "mine\n")]).toEqual(["mine\n", false]);
  });

  it("costs one look at the file and one more save at most, however many tries were lost", async () => {
    for (let at = 0; at < 40; at++) { fate = ["away"]; await failure(save(`text ${at}\n`, "old\n")); }
    disk = "theirs\n"; sent = [];
    expect(fileChanged(await failure(save("the end\n", "old\n")))).toBe(true);
    expect([sent.length, looks]).toEqual([1, 1]);
    fate = ["lost", "away", "away"]; disk = "old\n";
    for (const text of ["one\n", "two\n", "three\n"]) await failure(save(text, "old\n"));
    sent = []; looks = 0;
    expect(await failure(save("the end\n", "old\n"))).toBeNull();
    expect([sent.length, looks, disk]).toEqual([2, 1, "the end\n"]);
  });

  it("is not called a change by another program while nobody can look at the file", async () => {
    fate = ["lost"];
    await failure(save("mine\n", "old\n"));
    readable = false;
    const reason = await failure(save("mine again\n", "old\n"));
    expect([fileChanged(reason), String(reason)]).toEqual([false, "Error: NanoMuck's service does not answer. Try again in a moment."]);
    readable = true;
    expect(await failure(save("mine again\n", "old\n"))).toBeNull();
    expect(disk).toBe("mine again\n");
  });
});

it("a change by another program is refused with one request, as before", async () => {
  disk = "theirs\n";
  expect(fileChanged(await failure(save("mine\n", "old\n")))).toBe(true);
  expect([sent, looks]).toEqual([[{ content: "mine\n", expected: "old\n" }], 0]);
});
