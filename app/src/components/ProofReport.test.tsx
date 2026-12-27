// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Job } from "../types";
import { ProofReport } from "./ProofReport";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let host: HTMLDivElement, root: Root, runs = 0;
beforeEach(() => { host = document.body.appendChild(document.createElement("div")); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

const line = (at: number, more: object = {}) => ({ name: null, file: "src/cpu.v", line: at, text: `assert(x == ${at})`, ...more });
const rule = (at: number, tried: boolean | null = true, result = "proven") => line(at, { tried, result });
const report = (more: object = {}) => ({ mode: "bounded", depth: 12, holdsForSteps: 12, rules: [rule(612), rule(667, false)], assumed: [line(602, { text: "assume(sys_rst)" })],
  covers: [line(788, { text: "cover(stop)", result: "not_reached", withinSteps: 12 }), line(789, { text: "cover(dout == 30)", result: "reached", withinSteps: 12 })], memories: [{ name: "GPR" }], ...more });
const show = async (answer: unknown, status = "succeeded", ok = true, name = "formal-report.json") => {
  const ask = vi.fn(async (_url: string) => ({ ok, json: async () => answer })), onSource = vi.fn();
  vi.stubGlobal("fetch", ask);
  await act(async () => root.render(<ProofReport onSource={onSource} job={{ id: `formal-${++runs}`, status, artifacts: [{ name, path: `a/${name}` }] } as unknown as Job} />));
  return { ask, onSource };
};
/** Opens the explanation behind an (i). */
const about = (name: string) => act(async () => [...host.querySelectorAll("button")].find(button => button.textContent === `About ${name}`)!.click());
const list = (name: string) => [...host.querySelectorAll(`ul[aria-label="${name}"] li`)].map(item => [item.querySelector(".ui-chip")?.textContent ?? null, item.querySelector("code")!.textContent]);

it("lists the rules, what was taken as true and the cover lines, each with its answer", async () => {
  const { onSource } = await show(report());
  // What a person has to look at stands first; a rule that was never tried is not green.
  expect(list("Rules")).toEqual([["Holds, not tested", "assert(x == 667)"], ["Proven for 12 steps", "assert(x == 612)"]]);
  expect(host.textContent).toContain("the if around it never became true");
  expect(list("Assumed")).toEqual([[null, "assume(sys_rst)"]]);
  expect(host.textContent).toContain("takes these lines as true and does not check them");
  expect(list("Cover lines")).toEqual([["Not reached within 12 steps", "cover(stop)"], ["Reached", "cover(dout == 30)"]]);
  expect(host.textContent).toContain("each word of GPR became a register");
  act(() => [...host.querySelectorAll("button")].find(button => button.textContent === "Open src/cpu.v, line 667")!.click());
  expect(onSource).toHaveBeenCalledWith("src/cpu.v", 667);
});

it("says which registers begin with a value that a chip does not have", async () => {
  const at = (name: string) => ({ name, file: "src/cpu.v", line: 9 });
  await show(report({ startValues: [at("past"), at("ram")] }));
  expect(host.textContent).toContain("The proof begins with the start values that your files give to past, ram. A chip does not have them.");
  expect(host.textContent).not.toContain("a register needs a reset");
  await about("start values");
  expect(document.body.textContent).toContain("In a chip they can have any value when the power comes: a register needs a reset, and a memory has to be written first.");
  await show(report({ startValues: Array.from({ length: 9 }, (_, index) => at(`r${index}`)) }));
  expect(host.textContent).toContain("to r0, r1, r2, r3, r4, r5 and 3 more. A chip does not have them.");
  await show(report({ startValues: [] }));
  expect(host.textContent).not.toContain("start values");
});

it("says that a proof with several clocks does not show a safe crossing", async () => {
  await show(report({ severalClocks: true }));
  // What the proof does not show stands there at once; how it counts its steps is behind the (i).
  expect(host.textContent).toContain("This proof has more than one clock. It does not show that a crossing from one clock to another is safe. Look at \"Clock / reset review\" for that, and take more steps than with one clock.");
  expect(host.textContent).not.toContain("at its own time");
  await about("a proof with several clocks");
  expect(document.body.textContent).toContain("A step is one clock edge, and each clock ticks at its own time. Edges at the same moment are one step. In the proof all bits of a crossing arrive together; in a chip they do not.");
  await show(report({ severalClocks: false }));
  expect(host.textContent).not.toContain("crossing");
  // Both edges of one clock: nothing goes from one clock to another.
  await show(report({ severalClocks: true, clocks: ["clk"] }));
  expect(host.textContent).not.toContain("crossing");
  await show(report({ severalClocks: true, clocks: ["clk", "ck2"] }));
  expect(host.textContent).toContain("crossing");
});

it("says above the rules what the proof chose or left out by itself", async () => {
  const notes = ["This design has more than one clock: clk and ck2. Every clock ticks at its own time in this proof.", "The proof leaves out #1 in src/cpu.v, line 4. It looks at whole clock cycles and knows no time."];
  await show(report({ notes }));
  const shown = [...host.querySelectorAll("p")].slice(0, 2);
  expect(shown.map(item => item.textContent)).toEqual(notes);
  // They limit what "Proven" means, so they do not stand in small grey letters.
  expect(shown.some(item => item.classList.contains("eng-muted"))).toBe(false);
});

it("shows the broken rule first, how far the others hold, and that nothing asked about the cover lines", async () => {
  await show(report({ depth: 40, holdsForSteps: 22, rules: [rule(612, null, "not_decided"), rule(667, null, "broken")], covers: [line(788, { result: "not_checked", withinSteps: null })] }), "failed");
  expect(list("Rules").map(([word]) => word)).toEqual(["Broken", "Holds for 22 steps"]);
  expect(list("Cover lines")[0]![0]).toBe("Not checked");
  expect(host.textContent).toContain("only after the rules hold");
});

it("never calls a rule proven when the proof was not decided or not made", async () => {
  await show(report({ holdsForSteps: 0, rules: [rule(612, null, "not_decided")] }), "failed");
  expect(list("Rules")[0]![0]).toBe("Not decided");
  await show(report({ holdsForSteps: 0, rules: [rule(612, null, "not_checked")], covers: [], assumed: [], memories: [] }), "failed");
  expect(list("Rules")[0]![0]).toBe("Not checked");
  expect(host.textContent).not.toContain("Assumed");
  await show(report({ mode: "induction", rules: [rule(612), rule(613, null)] }));
  expect(list("Rules").map(([word]) => word)).toEqual(["Holds, not known if tested", "Proven for all time"]);
});

it("keeps a long list closed unless a rule in it is broken", async () => {
  const many = Array.from({ length: 27 }, (_, at) => rule(600 + at));
  await show(report({ rules: many }));
  const open = () => [...host.querySelectorAll("details")].map(item => item.open);
  expect(open()).toEqual([false, true, true]);
  expect(host.querySelector("summary")!.textContent).toBe("Rules (27)");
  await show(report({ rules: [...many, rule(700, null, "broken")] }), "failed");
  expect(open()[0]).toBe(true);
});

it("asks for a new run when the report is old or damaged, and is silent for other runs", async () => {
  await show({ passed: true, depth: 100 });
  expect(host.textContent).toBe("This proof is from an earlier version. Run it again to see each rule here.");
  await show(null);
  expect(host.textContent).toContain("cannot be read");
  const { ask } = await show(report(), "succeeded", true, "cdc-report.json");
  expect(host.textContent).toBe("");
  await show(report(), "running");
  expect(host.textContent).toBe("");
  expect(ask).not.toHaveBeenCalled();
});
