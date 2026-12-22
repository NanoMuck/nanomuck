// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { InferenceRequestError, runProjectScript } from "../api/inferenceClient";
import { NOTHING_STARTED, answerAfterTrust, needsTrust, plainText, trustQuestion } from "../ide/projectTrust";
import { Modal } from "../ui";
import { ProjectTrustDialog } from "./ProjectTrustDialog";

// The question as the window meets it: the real API clients and the real dialog, with a service that refuses until it was told yes.
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const GRACE = { root: "C:\\Projects\\From grace", name: "Counter Lab" };
const ADA = { root: "C:\\Projects\\From ada", name: "Adder" };
const REFUSAL = "Nothing was started: NanoMuck has no record of making this project on this PC.";
const json = (body: unknown, status = 200, statusText = "") => new Response(JSON.stringify(body), { status, statusText, headers: { "Content-Type": "application/json" } });

let trusted: Set<string>;
let sent: { path: string; init?: RequestInit }[];
let saveAnswer: () => Promise<Response> | Response;
const posts = (path: string) => sent.filter(request => request.path === path);
async function service(url: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const path = new URL(String(url)).pathname;
  sent.push({ path, init });
  const body = JSON.parse(String(init?.body ?? "{}")) as { root?: string; descriptorPath?: string };
  if (path === "/api/v1/projects/trust") {
    const answer = await saveAnswer();
    if (answer.ok) trusted.add(body.root!);
    return answer;
  }
  const project = [GRACE, ADA].find(item => body.descriptorPath?.startsWith(item.root))!;
  return trusted.has(project.root) ? json({ id: `job-${sent.length}` }) : json({ detail: REFUSAL, code: "project-not-trusted", ...project, descriptorPath: body.descriptorPath }, 409);
}

const mine = `${GRACE.root}\\Counter_Lab.sbproj`;
const others = `${ADA.root}\\Adder.sbproj`;
const dialog = () => document.querySelector<HTMLElement>('[data-testid="project-trust"]');
const button = (name: string) => [...dialog()!.querySelectorAll("button")].find(item => item.textContent === name)!;
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
const click = async (name: string) => { await act(async () => { button(name).click(); }); await settle(); };
/** A request whose end is looked at later. */
const start = async <T,>(send: () => Promise<T>) => {
  const outcome: { value?: T; error?: Error } = {};
  send().then(value => { outcome.value = value; }, (error: Error) => { outcome.error = error; });
  await settle();
  return outcome;
};

let root: Root;
beforeEach(async () => {
  trusted = new Set(); sent = []; saveAnswer = () => json({ trusted: true, how: "asked", at: "2026-12-15T10:00:00Z" });
  vi.stubGlobal("fetch", vi.fn(service));
  const place = document.createElement("div"); document.body.append(place);
  root = createRoot(place);
  await act(async () => root.render(<ProjectTrustDialog />));
});
afterEach(async () => {
  while (dialog()) await click("Cancel");
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("Run code from this project?", () => {
  it("asks in plain words, with the focus on Cancel", async () => {
    const run = await start(() => api.startSimulation(mine, "verilator"));
    expect(run).toEqual({});
    expect(dialog()!.querySelector("h2")!.textContent).toBe("Run code from this project?");
    expect([...dialog()!.querySelectorAll(".ui-modal-body p")].map(item => item.textContent).join(" ")).toBe(
      "NanoMuck has no record of making Counter Lab (C:\\Projects\\From grace) on this PC. Simulating, building, checking or opening it in a native tool runs code that came with it: testbenches, scripts, constraints and commands in its project file. "
      + "This is not a sandbox: that code can read and change your Windows files. NanoMuck has not checked it for harmful code. Go on only if you trust who made it. Looking at and editing files runs nothing.");
    expect(document.activeElement).toBe(button("Cancel"));
    expect(button("Trust this project")).toBeTruthy();
  });

  it("asks once for two runs and sends each again exactly once after the yes", async () => {
    const simulation = await start(() => api.startSimulation(mine, "verilator"));
    const build = await start(() => api.startAsicFlow(mine));
    const script = await start(() => runProjectScript(mine, { path: "ref/gen.py" }));
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    await click("Trust this project");
    expect(dialog()).toBeNull();
    expect(posts("/api/v1/projects/trust")).toHaveLength(1);
    expect(JSON.parse(String(posts("/api/v1/projects/trust")[0].init!.body))).toEqual({ root: GRACE.root });
    for (const path of ["/api/v1/simulations", "/api/v1/flows/asic", "/api/v1/scripts/run"]) {
      const [first, second, ...more] = posts(path);
      expect(more).toEqual([]);
      expect(second.init).toEqual(first.init); // the very same request
    }
    for (const run of [simulation, build, script]) expect(run.value).toMatchObject({ id: expect.stringMatching(/^job-/) });
    const later = await start(() => api.startSimulation(mine, "verilator"));
    expect(later.value).toBeTruthy(); // and nothing is asked again
    expect(dialog()).toBeNull();
  });

  it.each([["Cancel", () => click("Cancel")],
    ["Escape", () => act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); })]])(
    "starts nothing after %s and says so, in both clients", async (_, answer) => {
      const simulation = await start(() => api.startSimulation(mine, "verilator"));
      const script = await start(() => runProjectScript(mine, { path: "ref/gen.py" }));
      await answer(); await settle();
      expect(dialog()).toBeNull();
      expect(simulation.error!.message).toBe(NOTHING_STARTED);
      expect(script.error).toBeInstanceOf(InferenceRequestError);
      expect(script.error!.message).toBe("Nothing was started: you did not trust this project.");
      expect(needsTrust(simulation.error) && needsTrust(script.error)).toBe(true);
      expect(sent.map(request => request.path)).toEqual(["/api/v1/simulations", "/api/v1/scripts/run"]);
    });

  it("asks about another project on its own", async () => {
    const first = await start(() => api.startSimulation(mine, "verilator"));
    const second = await start(() => api.startSimulation(others, "verilator"));
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(dialog()!.textContent).toContain(GRACE.root);
    await click("Cancel");
    expect(first.error!.message).toBe(NOTHING_STARTED);
    expect(second).toEqual({});
    expect(dialog()!.textContent).toContain(ADA.root);
    expect(document.activeElement).toBe(button("Cancel"));
    await click("Trust this project");
    expect(second.value).toBeTruthy();
    expect([...trusted]).toEqual([ADA.root]);
  });

  it("drops a request that is given up while it waits, and closes when nobody waits any more", async () => {
    const leaving = new AbortController(); const staying = new AbortController();
    const gone = await start(() => runProjectScript(mine, { path: "a.py" }, leaving.signal));
    const kept = await start(() => runProjectScript(mine, { path: "b.py" }, staying.signal));
    await act(async () => leaving.abort());
    expect(gone.error!.name).toBe("AbortError");
    expect(dialog()).not.toBeNull();
    await act(async () => staying.abort());
    expect(kept.error!.name).toBe("AbortError");
    expect(dialog()).toBeNull();
    expect(trustQuestion()).toBeNull();
    expect(posts("/api/v1/scripts/run")).toHaveLength(2); // neither was sent again
  });

  it("keeps the question open with the reason when the yes cannot be saved", async () => {
    saveAnswer = () => json({ detail: "Nothing was started: your answer could not be saved (disk full)." }, 500);
    const run = await start(() => api.startSimulation(mine, "verilator"));
    await click("Trust this project");
    expect(dialog()!.querySelector('[role="alert"]')!.textContent).toBe("Nothing was started: your answer could not be saved (disk full).");
    saveAnswer = () => { throw new TypeError("Failed to fetch"); };
    await click("Trust this project");
    expect(dialog()!.querySelector('[role="alert"]')!.textContent).toContain("the NanoMuck service did not answer");
    expect(posts("/api/v1/simulations")).toHaveLength(1);
    saveAnswer = () => json({ trusted: true });
    await click("Trust this project");
    expect(run.value).toBeTruthy();
    expect(dialog()).toBeNull();
  });

  it("cannot be answered twice while the yes is being saved", async () => {
    let saved: (answer: Response) => void = () => undefined;
    saveAnswer = () => new Promise(resolve => { saved = resolve; });
    const run = await start(() => api.startSimulation(mine, "verilator"));
    await click("Trust this project");
    await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    await click("Cancel");
    expect(run).toEqual({});
    expect(dialog()).not.toBeNull();
    await act(async () => saved(json({ trusted: true }))); await settle();
    expect(run.value).toBeTruthy();
    expect(posts("/api/v1/projects/trust")).toHaveLength(1);
  });

  it("does not ask in a circle when the service refuses again", async () => {
    saveAnswer = () => new Response("{}", { status: 200 });
    const run = await start(() => api.startSimulation(mine, "verilator"));
    trusted.add = () => trusted; // the record is gone again before the second try
    await click("Trust this project");
    expect(dialog()).toBeNull();
    expect(run.error!.message).toBe(REFUSAL);
    expect(posts("/api/v1/simulations")).toHaveLength(2);
  });

  it("leaves the refusal as it is for a body that cannot be sent a second time", async () => {
    const refused = json({ detail: REFUSAL, code: "project-not-trusted", ...GRACE }, 409);
    const again = vi.fn(async () => json({}));
    expect(await answerAfterTrust(refused, { method: "POST", body: new FormData() }, again, async () => undefined)).toBe(refused);
    expect(again).not.toHaveBeenCalled();
    expect(trustQuestion()).toBeNull();
  });

  it("never opens for a request that nobody clicked", async () => {
    const ports = await start(() => api.chipCorePorts(mine));
    const plan = await start(() => api.chipPlan(mine));
    expect(dialog()).toBeNull();
    expect(needsTrust(plan.error)).toBe(true);
    expect(ports.error).toBeTruthy();
  });

  it("lies over a dialog that is open already and gives the focus back to it", async () => {
    let run: Awaited<ReturnType<typeof start>> = {};
    function Below() {
      const [open, setOpen] = useState(true);
      return <Modal open={open} title="Checks" onClose={() => setOpen(false)}><button id="run" onClick={() => void start(() => api.startSimulation(mine, "verilator")).then(value => { run = value; })}>Run</button></Modal>;
    }
    await act(async () => root.render(<><Below /><ProjectTrustDialog /></>));
    const opener = document.querySelector<HTMLButtonElement>("#run")!;
    opener.focus();
    await act(async () => opener.click()); await settle();
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(2);
    expect(document.activeElement).toBe(button("Cancel"));
    await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); }); await settle();
    expect([...document.querySelectorAll('[role="dialog"] h2')].map(item => item.textContent)).toEqual(["Checks"]); // only the question closed
    expect(document.activeElement).toBe(opener);
    expect((run as { error?: Error }).error!.message).toBe(NOTHING_STARTED);
  });

  it("shows a name and a folder as plain text", async () => {
    expect(plainText("O'Brien\u202e\u2066 <b>Jürgen</b>\n\u0007\u200b\u2028", 60)).toBe("O'Brien <b>Jürgen</b>");
    const long = `C:\\Users\\ada\\${"deep\\".repeat(60)}Last folder`;
    const short = plainText(long, 120);
    expect([...short]).toHaveLength(120);
    expect(short.startsWith("C:\\Users\\ada\\") && short.includes("…") && short.endsWith("Last folder")).toBe(true);
    expect(plainText("x".repeat(120), 120)).toBe("x".repeat(120));
  });
});
