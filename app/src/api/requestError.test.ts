import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./client";
import { getInferenceLab } from "./inferenceClient";

// What a person reads when the service refuses a request: always words, never "[object Object]".
const answer = (body: string, status = 422, statusText = "Unprocessable Content") => vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status, statusText })));
const said = () => api.createProject("C:\\Projects", "Zähler", "counter").then(() => "no error", (error: Error) => error.message);
afterEach(() => { vi.unstubAllGlobals(); });

describe("the message of a refused request", () => {
  it.each([
    ["a sentence", { detail: "Project already exists" }, "Project already exists"],
    ["a field that was not valid", { detail: [{ type: "string_pattern_mismatch", loc: ["body", "name"], msg: "String should match pattern '^[A-Za-z0-9]'" }] }, "name: String should match pattern '^[A-Za-z0-9]'"],
    ["the first three of several", { detail: ["a", "b", "c", "d"].map(field => ({ loc: ["body", "settings", field, 0], msg: "Field required" })) }, "a: Field required; b: Field required; c: Field required"],
    ["a request without a body", { detail: [{ loc: ["body"], msg: "Field required" }] }, "Field required"],
    ["an object", { detail: { message: "The time limit is too long", reason: "limit" } }, "The time limit is too long"],
    ["an object without words", { detail: { reason: "limit" } }, "422 Unprocessable Content"],
    ["an empty list", { detail: [] }, "422 Unprocessable Content"],
    ["nothing", {}, "422 Unprocessable Content"],
  ])("%s", async (_, body, expected) => {
    answer(JSON.stringify(body));
    expect(await said()).toBe(expected);
    await expect(getInferenceLab("C:\\x.sbproj")).rejects.toThrow(expected);
  });

  it("is the HTTP status when the answer is not JSON", async () => {
    answer("<html>", 502, "Bad Gateway");
    expect(await said()).toBe("502 Bad Gateway");
  });

  it("follows the plain word Error in the views that show String(error)", async () => {
    answer(JSON.stringify({ detail: "Project root does not exist" }), 400, "Bad Request");
    expect(String(await api.openProject("C:\\x.sbproj").catch((error: unknown) => error))).toBe("Error: Project root does not exist");
  });

  it("travels with the status, the code and the whole answer", async () => {
    const body = { detail: "Refused", code: "lock-mismatch", reasons: ["tool"] };
    answer(JSON.stringify(body), 409, "Conflict");
    await expect(api.openProject("C:\\x.sbproj")).rejects.toMatchObject({ message: "Refused", status: 409, code: "lock-mismatch", body });
    await expect(getInferenceLab("C:\\x.sbproj")).rejects.toMatchObject({ message: "Refused", status: 409, code: "lock-mismatch", body });
  });
});

describe("a body is sent as JSON", () => {
  // Without the header the service takes the body for plain text and refuses every such request.
  it.each([["the signoff deck", () => api.startSignoff("C:\\x.sbproj")], ["the submission workspace", () => api.prepareSubmission("C:\\x.sbproj")]])("by %s", async (_, send) => {
    answer("{}", 200, "OK");
    await send();
    const init = vi.mocked(fetch).mock.calls[0][1]!;
    expect(new Headers(init.headers).get("content-type")).toBe("application/json");
  });
});
