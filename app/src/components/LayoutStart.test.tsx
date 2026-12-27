// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "../api/client";
import { noteWrite } from "../api/written";
import type { ProjectInfo } from "../types";
import { begunText, LayoutStart, type LayoutBegun } from "./LayoutStart";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const made: LayoutBegun = { source: "layout/first.mag", placed: 12, missing: [], ideal: [], simulation: [], kept: [] };
const project = { root: "/p", descriptorPath: "/p/a.nanomuck", descriptor: { name: "A", layout: { source: "layout/first.mag", cell: "first", pdk: "gf180mcuD", reference: { spice: "schematic/first.sch", cell: "first" } } } } as unknown as ProjectInfo;
let host: HTMLElement; let root: Root;
const render = (next = project, busy = false) => act(async () => root.render(<LayoutStart project={next} busy={busy} />));
const button = () => host.querySelector("button");

beforeEach(() => { host = document.body.appendChild(document.createElement("div")); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); });

test("the button is there only while the layout is still empty", async () => {
  const can = vi.spyOn(api, "canStartLayout").mockResolvedValue({ possible: false, reason: "has a layout already" });
  await render();
  expect(host.textContent).toBe("");
  can.mockResolvedValue({ possible: true, reason: null });
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(button()?.textContent).toBe("Start the layout from the drawing");
});

test("a press makes the parts once, says what stands there and takes the button away", async () => {
  const can = vi.spyOn(api, "canStartLayout").mockResolvedValue({ possible: true, reason: null });
  let answer!: (value: LayoutBegun) => void;
  const start = vi.spyOn(api, "startLayoutFromDrawing").mockReturnValue(new Promise(done => { answer = done; }));
  await render();
  const region = host.querySelector("[role=status]");
  expect(region!.textContent).toBe("");
  await act(async () => button()!.click());
  expect(button()!.textContent).toBe("Placing the parts…");
  expect(button()!.disabled).toBe(true);
  expect(host.querySelector("[role=status]")).toBe(region); // the same place, so that it is read out
  expect(region!.textContent).toBe("Magic makes the parts of the drawing. This takes about a minute.");
  can.mockResolvedValue({ possible: false, reason: "has a layout already" });
  await act(async () => answer(made));
  expect(start).toHaveBeenCalledOnce();
  expect(start).toHaveBeenCalledWith("/p/a.nanomuck");
  expect([...host.querySelectorAll("button")].map(item => item.textContent)).toEqual(["Dismiss"]);
  expect(document.activeElement).toBe(host.querySelector("[role=status]"));
  expect(host.querySelector("[role=status]")?.textContent).toBe("12 parts of schematic/first.sch stand in layout/first.mag, with the sizes of the drawing. Open it in Magic, put the parts in place and draw the wires.");
});

test("a refusal is said and can be tried again; each project has its own answer", async () => {
  const begun = new Set<string>();
  vi.spyOn(api, "canStartLayout").mockImplementation(async path => ({ possible: !begun.has(path), reason: null }));
  const start = vi.spyOn(api, "startLayoutFromDrawing").mockRejectedValueOnce(new Error("The drawing has no parts yet."));
  await render();
  await act(async () => button()!.click());
  expect(host.querySelector(".aw-bad")?.textContent).toBe("The drawing has no parts yet.");
  expect(button()!.disabled).toBe(false);
  let answer!: (value: LayoutBegun) => void;
  start.mockReturnValue(new Promise(done => { answer = done; }));
  await act(async () => button()!.click());
  const other = { ...project, descriptorPath: "/q/b.nanomuck" };
  await render(other);
  expect(host.textContent).toBe("Start the layout from the drawing");
  begun.add("/p/a.nanomuck");
  await act(async () => answer(made));
  expect(host.textContent).not.toContain("12 parts");
  await render();
  expect(host.textContent).toContain("12 parts of schematic/first.sch stand in layout/first.mag");
  // Another layout file in the settings: the words about the old one go.
  await render({ ...project, descriptor: { ...project.descriptor, layout: { ...project.descriptor.layout!, source: "layout/second.mag" } } });
  expect(host.textContent).not.toContain("12 parts");
});

test("in the Layout view it stands in a row of its own, and says when it is done", async () => {
  vi.spyOn(api, "canStartLayout").mockResolvedValue({ possible: true, reason: null });
  vi.spyOn(api, "startLayoutFromDrawing").mockResolvedValue(made);
  const done = vi.fn();
  await act(async () => root.render(<LayoutStart strip project={{ ...project, descriptorPath: "/r/c.nanomuck" }} busy={false} onStarted={done} />));
  expect(host.firstElementChild!.className).toBe("aw-actions");
  await act(async () => button()!.click());
  expect(done).toHaveBeenCalledOnce();
});

test("the open file is saved before the parts are made", async () => {
  const can = vi.spyOn(api, "canStartLayout").mockResolvedValue({ possible: true, reason: null });
  const start = vi.spyOn(api, "startLayoutFromDrawing").mockResolvedValue(made);
  let saved!: () => void;
  await act(async () => root.render(<LayoutStart project={{ ...project, descriptorPath: "/s/d.nanomuck" }} busy={false} beforeStart={() => new Promise(done => { saved = done; })} />));
  await act(async () => button()!.click());
  expect(start).not.toHaveBeenCalled();
  expect(button()!.disabled).toBe(true);
  expect(host.querySelector("[role=status]")!.textContent).toBe("Saving the open file first.");
  can.mockResolvedValue({ possible: false, reason: "has a layout already" });
  await act(async () => saved());
  expect(start).toHaveBeenCalledOnce();
  expect(host.textContent).toContain("12 parts of schematic/first.sch stand in layout/first.mag");
});

test("when the open file cannot be saved, nothing starts and the reason is said", async () => {
  vi.spyOn(api, "canStartLayout").mockResolvedValue({ possible: true, reason: null });
  const start = vi.spyOn(api, "startLayoutFromDrawing").mockResolvedValue(made), done = vi.fn();
  await act(async () => root.render(<LayoutStart project={{ ...project, descriptorPath: "/t/e.nanomuck" }} busy={false} onStarted={done} beforeStart={async () => { throw new Error("schematic/first.sch is not saved: it was changed outside this window."); }} />));
  await act(async () => button()!.click());
  expect(host.querySelector(".aw-bad")?.textContent).toBe("The layout was not started. schematic/first.sch is not saved: it was changed outside this window.");
  expect(button()!.disabled).toBe(false);
  expect(start).not.toHaveBeenCalled();
  expect(done).not.toHaveBeenCalled();
});

const looksAgain = () => act(async () => { window.dispatchEvent(new Event("focus")); });
const press = (name: string) => act(async () => [...host.querySelectorAll("button")].find(item => item.textContent === name)!.click());

test("words that are no longer true go", async () => {
  const can = vi.spyOn(api, "canStartLayout").mockResolvedValue({ possible: true, reason: null });
  const start = vi.spyOn(api, "startLayoutFromDrawing").mockRejectedValueOnce(new Error("first.sch has no pins."));
  const own = { ...project, descriptorPath: "/u/f.nanomuck" };
  await render(own);
  await press("Start the layout from the drawing");
  await looksAgain();
  expect(host.querySelector(".aw-bad")?.textContent).toBe("first.sch has no pins."); // it can still be the reason
  can.mockResolvedValue({ possible: false, reason: "layout/first.mag has a layout already." }); // drawn by hand meanwhile
  await looksAgain();
  expect(host.textContent).not.toContain("has no pins");
  can.mockResolvedValue({ possible: true, reason: null });
  await looksAgain();
  expect(host.textContent).toBe("Start the layout from the drawing");
  start.mockImplementationOnce(async () => { can.mockResolvedValue({ possible: false, reason: "layout/first.mag has a layout already." }); return made; });
  await press("Start the layout from the drawing");
  await looksAgain();
  expect(host.textContent).toContain("12 parts of schematic/first.sch");
  can.mockResolvedValue({ possible: true, reason: null }); // the layout was deleted
  await act(async () => { noteWrite({ ok: true } as Response, { method: "DELETE" }); });
  expect(host.textContent).toBe("Start the layout from the drawing");
});

test("when the advice of a refusal was followed and no start is possible any more, the window says why", async () => {
  const can = vi.spyOn(api, "canStartLayout").mockResolvedValue({ possible: true, reason: null });
  vi.spyOn(api, "startLayoutFromDrawing").mockRejectedValue(new Error("layout/first.mag is open in Magic."));
  const own = { ...project, descriptorPath: "/x/i.nanomuck" };
  await render(own);
  await press("Start the layout from the drawing");
  const drawn = "layout/first.mag has a layout already. Go on with it in Magic.";
  can.mockResolvedValue({ possible: false, reason: drawn }); // saved in Magic
  await looksAgain();
  expect(host.querySelector("[role=status]")?.textContent).toBe(drawn);
  await looksAgain();
  expect(host.querySelector("[role=status]")?.textContent).toBe(drawn);
  expect([...host.querySelectorAll("button")].map(item => item.textContent)).toEqual(["Dismiss"]);
  const gone = "The drawing does not exist: schematic/first.sch";
  can.mockResolvedValue({ possible: false, reason: gone }); // the reason of now, not that of before
  await looksAgain();
  expect(host.querySelector("[role=status]")?.textContent).toBe(gone);
  // Of another layout file nothing was asked yet.
  await render({ ...own, descriptor: { ...own.descriptor, layout: { ...own.descriptor.layout!, source: "layout/second.mag" } } });
  await looksAgain();
  expect(host.textContent).toBe("");
});

test("Dismiss hands the keyboard on to the button before it", async () => {
  const can = vi.spyOn(api, "canStartLayout").mockResolvedValue({ possible: true, reason: null });
  vi.spyOn(api, "startLayoutFromDrawing").mockRejectedValueOnce(new Error("first.sch has no pins.")).mockResolvedValue(made);
  const row = (strip: boolean, busy = false) => act(async () => root.render(<><button type="button">Open layout in Magic</button><button type="button" disabled>Off</button><LayoutStart strip={strip} project={{ ...project, descriptorPath: "/y/j.nanomuck" }} busy={busy} /></>));
  const dismiss = async () => { [...host.querySelectorAll("button")].at(-1)!.focus(); expect(document.activeElement?.textContent).toBe("Dismiss"); await press("Dismiss"); };
  await row(false);
  await press("Start the layout from the drawing");
  await dismiss();
  expect(document.activeElement?.textContent).toBe("Start the layout from the drawing");
  can.mockResolvedValue({ possible: false, reason: "has a layout already" });
  await press("Start the layout from the drawing");
  await dismiss();
  expect(document.activeElement?.textContent).toBe("Open layout in Magic");
  // The row in the Layout view goes away as a whole.
  can.mockResolvedValue({ possible: true, reason: null });
  await row(true);
  await looksAgain();
  can.mockResolvedValue({ possible: false, reason: "has a layout already" });
  await press("Start the layout from the drawing");
  await dismiss();
  expect(host.querySelector(".aw-actions")).toBeNull();
  expect(document.activeElement?.textContent).toBe("Open layout in Magic");
});

test("a refusal that takes the button away is still read, and can be put away", async () => {
  const can = vi.spyOn(api, "canStartLayout").mockResolvedValue({ possible: true, reason: null });
  const reason = "layout/first.mag has a layout already.";
  vi.spyOn(api, "startLayoutFromDrawing").mockImplementation(async () => { can.mockResolvedValue({ possible: false, reason }); throw new Error(reason); });
  await render({ ...project, descriptorPath: "/v/g.nanomuck" });
  await press("Start the layout from the drawing");
  await looksAgain();
  expect(host.querySelector(".aw-bad")?.textContent).toBe(reason);
  await press("Dismiss");
  expect(host.textContent).toBe("");
});

test("an answer that was asked for before the parts were there does not take the result away", async () => {
  const can = vi.spyOn(api, "canStartLayout").mockResolvedValue({ possible: true, reason: null });
  let parts!: (value: LayoutBegun) => void, late!: (value: { possible: boolean; reason: null }) => void;
  vi.spyOn(api, "startLayoutFromDrawing").mockReturnValue(new Promise(done => { parts = done; }));
  await render({ ...project, descriptorPath: "/w/h.nanomuck" });
  await press("Start the layout from the drawing");
  can.mockReturnValueOnce(new Promise(done => { late = done; }));
  await looksAgain();
  can.mockResolvedValue({ possible: false, reason: "has a layout already" });
  await act(async () => parts(made));
  await act(async () => late({ possible: true, reason: null }));
  expect(host.textContent).toContain("12 parts of schematic/first.sch");
});

test("each kind of part that is missing has its own next step", () => {
  const text = begunText({ ...made, placed: 1, missing: ["XR1 (my_resistor)"], ideal: ["R9 (1k)"], simulation: ["V1", "B1"], kept: ["half.mag", "third.mag"] }, "a.sch");
  expect(text).toBe("1 part of a.sch stands in layout/first.mag, with the sizes of the drawing. Open it in Magic, put the parts in place and draw the wires."
    + " Magic cannot make XR1 (my_resistor). Add it by hand."
    + " R9 (1k) is an ideal part and has no layout. Put a part of the process kit in its place in the drawing, and add the same part in Magic."
    + " V1, B1 are only for the simulation. Move them from this drawing to the test circuit."
    + " half.mag, third.mag were there already. They stand in the layout as you drew them.");
  const other = begunText({ ...made, missing: ["X1 (a)", "X2 (b)"], ideal: ["R9 (1k)", "C1 (1p)"], simulation: ["V1"], kept: ["half.mag"] }, "a.sch");
  expect(other).toContain("Magic cannot make X1 (a), X2 (b). Add them by hand.");
  expect(other).toContain("R9 (1k), C1 (1p) are ideal parts and have no layout. Put parts of the process kit in their place in the drawing, and add the same parts in Magic.");
  expect(other).toContain("V1 is only for the simulation. Move it from this drawing to the test circuit.");
  expect(other).toContain("half.mag was there already. It stands in the layout as you drew it.");
  expect(begunText({ ...made, notice: "This process uses its own Magic." }, "a.sch")).toMatch(/draw the wires\. This process uses its own Magic\.$/);
});
