// @vitest-environment jsdom
// The answer to a start that was refused because of nanomuck.lock.json: only what the service offers, nothing before a click.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { answerAfterTrust, answerTrust } from "../ide/projectTrust";
import invalid from "../ide/fixtures/toolchain-lock-invalid.json";
import mismatch from "../ide/fixtures/toolchain-lock-mismatch.json";
import unavailable from "../ide/fixtures/toolchain-lock-unavailable.json";
import { LockRefusalDialog } from "./LockRefusalDialog";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
type Sent = { method: string; path: string; body: unknown };
let sent: Sent[], answers: Record<string, unknown>;
const posts = () => sent.filter(item => item.method === "POST");
let unmount = async () => {};
const dialog = () => document.querySelector<HTMLElement>('[data-testid="lock-refusal"]');
const button = (name: string) => [...dialog()!.querySelectorAll("button")].find(item => item.textContent === name)!;
const press = (name: string) => act(async () => button(name).click());
/** Every control of the dialog's body: what a person could click. */
const offered = () => [...dialog()!.querySelectorAll<HTMLElement>(".eng-card button")].map(item => item.textContent);

async function show(state: { message: string }) {
  answers["/api/v1/projects/lock"] = state;
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  unmount = async () => { await act(async () => root.unmount()); host.remove(); };
  const refused = { descriptorPath: "C:/chips/lab/lab.sbproj", message: state.message, again: vi.fn() };
  const props = { onRuntimeSetup: vi.fn(), onNotice: vi.fn(), onClose: vi.fn() };
  await act(async () => root.render(<LockRefusalDialog refused={refused} {...props} />));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
  return { ...props, again: refused.again };
}
beforeEach(() => {
  sent = []; answers = { "/api/v1/projects/lock/custom-run": { allowed: true, scope: "next run", expiresInSeconds: 300 } };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname;
    sent.push({ method: init.method ?? "GET", path, body: init.body ? JSON.parse(init.body as string) : null });
    return new Response(JSON.stringify(answers[path]), { status: 200 });
  }));
});
afterEach(async () => { await unmount(); vi.unstubAllGlobals(); });

it("a mismatch with one known bundle shows no dead button: what cannot be done is text with its reason", async () => {
  const ui = await show(mismatch);
  expect(offered()).toEqual(["Run once with this PC's tools"]);
  const text = dialog()!.textContent!;
  expect(text).toContain("This project records other tool versions");
  expect(text).toContain("Yosys: the project records 0.62"); expect(text).toContain("this PC has 0.61");
  expect(text).toContain("Use this PC's tools from now onNot possible now: The installed toolchain matches no known bundle exactly");
  expect(text).toContain("Install the pinned bundle lts-testNot possible now:");
  expect(text).toContain("Its result is recorded as custom and unverified: it does not reproduce the result of the person who shared the project."); // before the click
  expect(document.activeElement).toBe(button("Cancel"));
  expect(posts()).toEqual([]);
  await press("Cancel");
  expect(ui.onClose).toHaveBeenCalledTimes(1); expect(ui.again).not.toHaveBeenCalled(); expect(posts()).toEqual([]);
  expect(ui.onNotice.mock.calls).toEqual([["Nothing was started: you did not choose which tool versions to use."]]);
});

it("run once allows one custom run and asks for the same start again exactly once", async () => {
  const ui = await show(mismatch);
  await press("Run once with this PC's tools");
  expect(posts()).toEqual([{ method: "POST", path: "/api/v1/projects/lock/custom-run", body: mismatch.options.find(option => option.id === "run-custom")!.request!.body }]);
  expect(ui.again).toHaveBeenCalledTimes(1); expect(ui.onClose).toHaveBeenCalledTimes(1); expect(ui.onNotice).not.toHaveBeenCalled();
  expect(ui.onClose.mock.invocationCallOrder[0]!).toBeLessThan(ui.again.mock.invocationCallOrder[0]!); // the dialog is gone before the start can ask anything
});

it("a lock that cannot be read shows its own text, and replacing it is asked twice", async () => {
  const ui = await show(invalid);
  expect(dialog()!.textContent).toContain("The recorded tool versions cannot be read");
  expect(dialog()!.textContent).toContain("restore the file yourself, or replace it below");
  expect(offered()).toEqual(["Use this PC's tools from now on", "Run once with this PC's tools"]);
  await press("Use this PC's tools from now on");
  expect(posts()).toEqual([]);
  expect(dialog()!.textContent).toContain("Move this project to lts-test?");
  answers["/api/v1/projects/lock"] = { ...mismatch, state: "pinned-matches" };
  await press("Move project");
  expect(posts()).toEqual([{ method: "POST", path: "/api/v1/projects/lock", body: expect.objectContaining({ bundleId: "lts-test", replaceInvalid: true }) }]);
  expect(ui.again).not.toHaveBeenCalled();
  expect(ui.onNotice).toHaveBeenCalledWith("The project now uses the tools of this PC. Start the run again.");
});

it("without a runtime it leads to Runtime Setup; an install the service offers is asked twice", async () => {
  const setup = { id: "setup-runtime", label: "Set up the managed runtime", available: true, reason: null, action: "open-runtime-setup", bundleId: "lts-test", request: null, effect: "Opens Runtime Setup." };
  const install = { ...unavailable.options[0], available: true, reason: null, effect: "Downloads the bundle.", request: { method: "POST", path: "/api/v1/toolchains/install", body: { bundleId: "lts-test" } } };
  const ui = await show({ ...unavailable, options: [setup, install, ...unavailable.options.slice(1)] } as typeof unavailable);
  expect(offered()).toEqual(["Open Runtime Setup", "Install the pinned bundle lts-test", "Run once with this PC's tools"]);
  await press("Install the pinned bundle lts-test");
  expect(dialog()!.textContent).toContain("Install lts-test?");
  expect(posts()).toEqual([]);
  expect(ui.onRuntimeSetup).not.toHaveBeenCalled();
  await unmount();
  const next = await show({ ...unavailable, options: [setup] } as unknown as typeof unavailable);
  await press("Open Runtime Setup");
  expect(next.onRuntimeSetup).toHaveBeenCalledTimes(1); expect(next.onClose).toHaveBeenCalledTimes(1);
  expect(posts()).toEqual([]);
});

it("is never open at the same time as the question whether the project is trusted", async () => {
  await show(mismatch);
  const refusal = new Response(JSON.stringify({ code: "project-not-trusted", root: "C:/chips/other", name: "other" }), { status: 409 });
  let waiting!: Promise<Response>;
  await act(async () => { waiting = answerAfterTrust(refusal, undefined, async () => new Response("{}"), async () => undefined); await new Promise(resolve => setTimeout(resolve, 5)); });
  expect(dialog()).toBeNull();
  await act(async () => { await answerTrust(false); await waiting; });
  expect(dialog()).not.toBeNull();
});

it("says why when the state cannot be read or the choice is refused, and keeps Cancel", async () => {
  vi.mocked(fetch).mockImplementation(async () => new Response(JSON.stringify({ detail: "The project file is gone." }), { status: 400 }));
  await show(mismatch);
  expect(dialog()!.textContent).toContain("but the installed toolchain differs, so the run was not started.");
  expect(dialog()!.querySelector('[role="alert"]')!.textContent).toBe("The project file is gone.");
  expect(offered()).toEqual([]); expect(button("Cancel")).toBeDefined();
});
