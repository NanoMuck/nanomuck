// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { openForms, unsavedWork } from "../ide/unsaved";
import type { LibreLaneVariable } from "../types";
import { click, mount, typeText } from "../ui/testing";
import { KeyParameters } from "./KeyParameters";
import { LibreLaneVariables } from "./LibreLaneVariables";

vi.mock("../api/client", () => ({ api: { librelaneCatalogue: vi.fn(), validateOverrides: vi.fn() } }));
const variable = (name: string, type: string, value: unknown): LibreLaneVariable =>
  ({ name, type, default: value, description: `${name}.`, units: null, pdk: false, steps: [], editable: true, ownedBy: null });
const field = (name: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${name}"]`)!;
const button = (text: string) => [...document.querySelectorAll("button")].find(item => item.textContent === text)!;
beforeEach(() => {
  vi.mocked(api.validateOverrides).mockResolvedValue({ valid: true, error: null } as never);
  vi.mocked(api.librelaneCatalogue).mockResolvedValue({ version: "3", flows: { Classic: { variables: [
    variable("FP_CORE_UTIL", "Decimal", 50), variable("PL_TARGET_DENSITY_PCT", "Optional[Decimal]", null), variable("DRT_OPT_ITERS", "int", 64)] } } } as never);
});

it("reads a decimal comma, keeps an emptied parameter empty and says which number is wrong", async () => {
  const save = vi.fn().mockResolvedValue(undefined);
  await mount(<KeyParameters descriptorPath="p" overrides={{ FP_CORE_UTIL: 40 }} disabled={false} onSave={save} onOpenAll={() => undefined} />);
  await typeText(field("DRT_OPT_ITERS"), "10,5");
  expect(document.body.textContent).toContain("DRT_OPT_ITERS: Write a whole number, for example 4.");
  expect((button("Apply parameters") as HTMLButtonElement).disabled).toBe(true);
  await typeText(field("DRT_OPT_ITERS"), "32");
  await typeText(field("PL_TARGET_DENSITY_PCT"), "62,5");
  await typeText(field("FP_CORE_UTIL"), "");
  expect(field("FP_CORE_UTIL").value).toBe("");
  await click(button("Apply parameters"));
  expect(save).toHaveBeenCalledExactlyOnceWith({ FP_CORE_UTIL: null, PL_TARGET_DENSITY_PCT: 62.5, DRT_OPT_ITERS: 32 });
});

it("reset puts the default in place of a wrong text", async () => {
  await mount(<KeyParameters descriptorPath="p" overrides={{ FP_CORE_UTIL: 50 }} disabled={false} onSave={async () => undefined} onOpenAll={() => undefined} />);
  await typeText(field("FP_CORE_UTIL"), "1,000");
  expect((button("Apply parameters") as HTMLButtonElement).disabled).toBe(true);
  await click(button("reset"));
  expect(field("FP_CORE_UTIL").value).toBe("50");
  expect((button("Apply parameters") as HTMLButtonElement).disabled).toBe(false);
});

it("tells the form around the full list which override cannot be read, and takes it back when the row is removed", async () => {
  const change = vi.fn(), told = vi.fn();
  await mount(<LibreLaneVariables descriptorPath="p" value={{ FP_CORE_UTIL: 40 }} change={change} onProblem={told} />);
  await typeText(field("FP_CORE_UTIL value"), "1,000");
  expect(told).toHaveBeenLastCalledWith("FP_CORE_UTIL", '"1,000" can mean 1 or 1000. Write it with a decimal point, or without the comma.');
  expect(change).not.toHaveBeenCalled();
  await typeText(field("FP_CORE_UTIL value"), "35,5");
  expect(change).toHaveBeenLastCalledWith({ FP_CORE_UTIL: 35.5 });
  expect(told).toHaveBeenLastCalledWith("FP_CORE_UTIL", null);
});

it("is saved again when a value is reset and typed back, though it then stands last", async () => {
  await mount(<KeyParameters descriptorPath="p" overrides={{ FP_CORE_UTIL: 40, DRT_OPT_ITERS: 32 }} disabled={false} onSave={async () => undefined} onOpenAll={() => undefined} />);
  await click(button("reset"));
  expect(field("FP_CORE_UTIL").value).toBe("50");
  expect(unsavedWork("flow")).toEqual(["ASIC flow settings"]);
  await typeText(field("FP_CORE_UTIL"), "40");
  expect(unsavedWork("flow")).toEqual([]);
  expect((button("Apply parameters") as HTMLButtonElement).disabled).toBe(true);
});

it("counts as unsaved flow settings while a parameter is typed and not applied", async () => {
  await mount(<KeyParameters descriptorPath="p" overrides={{ FP_CORE_UTIL: 40 }} disabled={false} onSave={async () => undefined} onOpenAll={() => undefined} />);
  expect(unsavedWork("flow")).toEqual([]);
  for (const typed of ["45", "1,000"]) {
    await typeText(field("FP_CORE_UTIL"), typed);
    expect(unsavedWork("flow")).toEqual(["ASIC flow settings"]);
    await typeText(field("FP_CORE_UTIL"), "40");
    expect(unsavedWork("flow")).toEqual([]);
  }
});

it("opens the group of a named setting and puts the cursor in its field, once", async () => {
  const shown = vi.fn();
  const { rerender } = await mount(<KeyParameters descriptorPath="p" overrides={{}} disabled={false} focus="DRT_OPT_ITERS" onFocused={shown} onSave={async () => undefined} onOpenAll={() => undefined} />);
  expect(field("DRT_OPT_ITERS").closest("details")!.open).toBe(true);
  expect(field("FP_CORE_UTIL").closest("details")!.open).toBe(false);
  expect(document.activeElement).toBe(field("DRT_OPT_ITERS"));
  expect(document.querySelector(".key-param.named")!.textContent).toContain("DRT_OPT_ITERS");
  expect(shown).toHaveBeenCalledOnce();
  await rerender(<KeyParameters descriptorPath="p" overrides={{}} disabled={false} focus={null} onFocused={shown} onSave={async () => undefined} onOpenAll={() => undefined} />);
  expect(shown).toHaveBeenCalledOnce();
});

it("shows a named setting once while a build runs and its field cannot take the cursor", async () => {
  const real = Element.prototype.scrollIntoView, scrolled = vi.fn();
  Element.prototype.scrollIntoView = scrolled;
  try {
    await mount(<KeyParameters descriptorPath="p" overrides={{}} disabled running focus="DRT_OPT_ITERS" onSave={async () => undefined} onOpenAll={() => undefined} />);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 80)); });
    expect(field("DRT_OPT_ITERS").closest("details")!.open).toBe(true);
    expect(scrolled).toHaveBeenCalledOnce();
  } finally { Element.prototype.scrollIntoView = real; }
});

it("waits with a switched-off field until its page is on the screen, and only then lets the wish go", async () => {
  const real = Element.prototype.scrollIntoView, places: boolean[] = [], shown = vi.fn();
  Element.prototype.scrollIntoView = function () { places.push(this.isConnected); };
  try {
    const props = { descriptorPath: "p", overrides: {}, disabled: true, running: true, onFocused: shown, onSave: async () => undefined, onOpenAll: () => undefined };
    const { host, rerender } = await mount(<KeyParameters {...props} focus={null} />);
    host.remove(); // its tab stands behind another one
    await rerender(<KeyParameters {...props} focus="DRT_OPT_ITERS" />);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });
    expect(places.filter(Boolean)).toHaveLength(0);
    document.body.append(host);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });
    expect(places.filter(Boolean)).toHaveLength(1);
    expect(field("DRT_OPT_ITERS").closest("details")!.open).toBe(true);
    expect(shown).toHaveBeenCalledOnce();
  } finally { Element.prototype.scrollIntoView = real; }
});

it("puts the cursor in a field whose page comes to the front some frames later", async () => {
  const props = { descriptorPath: "p", overrides: {}, disabled: false, onSave: async () => undefined, onOpenAll: () => undefined };
  const { host, rerender } = await mount(<KeyParameters {...props} focus={null} />);
  host.remove();
  await rerender(<KeyParameters {...props} focus="DRT_OPT_ITERS" />);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });
  document.body.append(host);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });
  expect(document.activeElement).toBe(field("DRT_OPT_ITERS"));
});

it("says when the installed LibreLane does not have the named setting, and counts what is set elsewhere", async () => {
  await mount(<KeyParameters descriptorPath="p" overrides={{ FP_CORE_UTIL: 40, ROUTING_CORES: 4 }} disabled={false} focus="RUN_POST_GRT_DESIGN_REPAIR" onSave={async () => undefined} onOpenAll={() => undefined} />);
  expect(document.querySelector('[role="status"]')!.textContent).toBe("The installed LibreLane has no RUN_POST_GRT_DESIGN_REPAIR to set here. Look in All LibreLane variables.");
  expect(document.body.textContent).toContain("2 set by you, 1 only in All LibreLane variables");
});

it("keeps what is typed when the project gets another setting from somewhere else", async () => {
  const page = (overrides: Record<string, unknown>) => <KeyParameters descriptorPath="p" overrides={overrides} disabled={false} onSave={async () => undefined} onOpenAll={() => undefined} />;
  const { rerender } = await mount(page({ FP_CORE_UTIL: 40 }));
  await typeText(field("FP_CORE_UTIL"), "45");
  await rerender(page({ FP_CORE_UTIL: 40, DRT_OPT_ITERS: 32 }));
  expect([field("FP_CORE_UTIL").value, field("DRT_OPT_ITERS").value]).toEqual(["45", "32"]);
  await rerender(page({ FP_CORE_UTIL: 50, DRT_OPT_ITERS: 32 })); // the same setting, changed on purpose later
  expect(field("FP_CORE_UTIL").value).toBe("50");
  expect(unsavedWork("flow")).toEqual([]);
});

it("says what changes when a value is set, or let go, that is the default all the same", async () => {
  vi.mocked(api.librelaneCatalogue).mockResolvedValue({ version: "3", flows: { Classic: { variables: [variable("RUN_POST_GRT_DESIGN_REPAIR", "bool", true), variable("DRT_OPT_ITERS", "int", 64)] } } } as never);
  await mount(<KeyParameters descriptorPath="p" overrides={{ DRT_OPT_ITERS: 64 }} disabled={false} onSave={async () => undefined} onOpenAll={() => undefined} />);
  await click(field("RUN_POST_GRT_DESIGN_REPAIR"));
  expect(openForms("flow")[0]!.changes).toEqual(["RUN_POST_GRT_DESIGN_REPAIR: off instead of the default (on)"]);
  await click(field("RUN_POST_GRT_DESIGN_REPAIR"));
  await click([...document.querySelectorAll("button")].filter(item => item.textContent === "reset").at(-1)!);
  expect(openForms("flow")[0]!.changes).toEqual(["DRT_OPT_ITERS: the default again. It is also 64.", "RUN_POST_GRT_DESIGN_REPAIR: on, now set by you. The default is also on."]);
});

it("says what is changed, puts it into the project for somebody else, and leads to a wrong field", async () => {
  const save = vi.fn().mockResolvedValue(false);
  await mount(<KeyParameters descriptorPath="p" overrides={{ FP_CORE_UTIL: 40, DRT_OPT_ITERS: 32 }} disabled={false} running onSave={save} onOpenAll={() => undefined} />);
  expect(openForms("flow")).toEqual([]);
  await typeText(field("FP_CORE_UTIL"), "45"); await typeText(field("PL_TARGET_DENSITY_PCT"), "60");
  await click([...document.querySelectorAll("button")].filter(item => item.textContent === "reset").at(-1)!);
  expect(openForms("flow")[0]).toMatchObject({ mistake: null, wait: "A build is running", changes: ["FP_CORE_UTIL: 45 instead of 40", "DRT_OPT_ITERS: the default (64) instead of 32", "PL_TARGET_DENSITY_PCT: 60 instead of the default"] });
  let worked: unknown;
  await act(async () => { worked = await openForms("flow")[0]!.apply(); });
  expect(worked).toBe(false);
  expect(save).toHaveBeenCalledExactlyOnceWith({ FP_CORE_UTIL: 45, PL_TARGET_DENSITY_PCT: 60 });
  await typeText(field("DRT_OPT_ITERS"), "10,5");
  field("DRT_OPT_ITERS").closest("details")!.open = false;
  expect(openForms("flow")[0]!.mistake).toBe("DRT_OPT_ITERS: Write a whole number, for example 4.");
  await act(async () => openForms("flow")[0]!.show());
  expect(field("DRT_OPT_ITERS").closest("details")!.open).toBe(true);
  expect(document.activeElement).toBe(field("DRT_OPT_ITERS"));
});
