// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { ProcessNode } from "../types";
import { click, describedBy, mount, press, typeText } from "../ui/testing";
import { ProjectSetupWizard } from "./ProjectSetupWizard";

vi.mock("../api/client", () => ({ api: { processNodes: vi.fn() } }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
// No answer from the service, unless a test gives one.
beforeEach(() => { vi.mocked(api.processNodes).mockReset().mockRejectedValue(new Error("The service does not answer")); });
it("previews structured files before creation and keeps workflow creation explicit", async () => {
  const mountPoint = document.createElement("div"); document.body.append(mountPoint); const host = document.body; /* the dialog renders in a portal */
  const root = createRoot(mountPoint), create = vi.fn(), close = vi.fn();
  try {
    await act(async () => root.render(<ProjectSetupWizard name="New lab" busy={false} onCreate={create} onClose={close} />));
    expect(host.querySelector('[role="dialog"]')).not.toBeNull();
    expect(host.textContent).toContain("Nothing is built or run automatically");
    expect(host.querySelector('[aria-label="rtl file path"]')).not.toBeNull();
    expect(create).not.toHaveBeenCalled();
    await act(async () => [...host.querySelectorAll("button")].find(button => button.textContent === "Create project and files")!.click());
    expect(create.mock.calls[0][0].files.map((file: { path: string }) => file.path)).toContain("constraints/my_design.sdc");
    await act(async () => host.querySelector("button")!.click()); expect(close).toHaveBeenCalled();
  } finally { await act(async () => root.unmount()); mountPoint.remove(); }
});
it("disables setup controls while files are being created", async () => {
  const mountPoint = document.createElement("div"); document.body.append(mountPoint); const host = document.body; /* the dialog renders in a portal */ const root = createRoot(mountPoint);
  try {
    await act(async () => root.render(<ProjectSetupWizard name="lab" busy onCreate={() => {}} onClose={() => {}} />));
    expect([...host.querySelectorAll("button")].every(button => button.matches(":disabled") || button.getAttribute("aria-disabled") === "true")).toBe(true); // a kit button stays focusable and says why
    expect(host.textContent).toContain("Creating project…");
  } finally { await act(async () => root.unmount()); mountPoint.remove(); }
});
it("changes presets and allows a genuinely empty custom project", async () => {
  const mountPoint = document.createElement("div"); document.body.append(mountPoint); const host = document.body; /* the dialog renders in a portal */ const root = createRoot(mountPoint), create = vi.fn();
  try {
    await act(async () => root.render(<ProjectSetupWizard name="lab" busy={false} onCreate={create} onClose={() => {}} />));
    const workflow = host.querySelector<HTMLSelectElement>('[aria-label="Workflow"]')!;
    await act(async () => { workflow.value = "analog"; workflow.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(host.querySelector<HTMLInputElement>('[aria-label="spice file path"]')!.disabled).toBe(false);
    expect(host.querySelector<HTMLInputElement>('[aria-label="rtl file path"]')!.disabled).toBe(true);
    await act(async () => { workflow.value = "custom"; workflow.dispatchEvent(new Event("change", { bubbles: true })); });
    await act(async () => [...host.querySelectorAll("button")].find(button => button.textContent === "Create empty project")!.click());
    expect(create.mock.calls[0][0].files).toEqual([]);
  } finally { await act(async () => root.unmount()); mountPoint.remove(); }
});

it("asks before an outside close throws away the choices made in it (ux-3)", async () => {
  const mountPoint = document.createElement("div"); document.body.append(mountPoint); const root = createRoot(mountPoint), close = vi.fn();
  const escape = () => act(async () => { document.querySelector('[role="dialog"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  try {
    await act(async () => root.render(<ProjectSetupWizard name="lab" busy={false} onCreate={() => {}} onClose={close} />));
    await escape();
    expect(close).toHaveBeenCalledTimes(1); // nothing chosen yet: it closes at once
    const workflow = document.querySelector<HTMLSelectElement>('[aria-label="Workflow"]')!;
    await act(async () => { workflow.value = "analog"; workflow.dispatchEvent(new Event("change", { bubbles: true })); });
    await escape();
    expect(close).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain("Discard the project setup choices?");
    await act(async () => [...document.querySelectorAll("button")].find(button => button.textContent === "Discard changes")!.click());
    expect(close).toHaveBeenCalledTimes(2);
  } finally { await act(async () => root.unmount()); mountPoint.remove(); }
});

const kit = (id: string, defaultScl: string, installed: boolean) => ({ id, defaultScl, installation: { installed } }) as unknown as ProcessNode;
const choose = (select: HTMLSelectElement, value: string) => act(async () => { select.value = value; select.dispatchEvent(new Event("change", { bubbles: true })); });

it("offers the installed processes, names the others as not installed, and writes the choice into the project", async () => {
  vi.mocked(api.processNodes).mockResolvedValue([kit("sky130A", "sky130_fd_sc_hd", true), kit("gf180mcuD", "gf180mcu_fd_sc_mcu7t5v0", true),
    kit("ihp-sg13g2", "sg13g2_stdcell", false), kit("ihp-sg13cmos5l", "sg13cmos5l_stdcell", false), kit("asap7", "asap7sc7p5t", false)]);
  const mountPoint = document.createElement("div"); document.body.append(mountPoint); const root = createRoot(mountPoint), create = vi.fn(), close = vi.fn();
  try {
    await act(async () => root.render(<ProjectSetupWizard name="lab" busy={false} onCreate={create} onClose={close} />));
    const process = document.querySelector<HTMLSelectElement>('[aria-label="Chip process"]')!;
    expect(process.value).toBe("sky130A");
    expect([...process.options].map(option => [option.textContent, option.disabled])).toEqual([
      ["SKY130A", false], ["GF180MCU", false], ["IHP SG13G2 (not installed)", true], ["IHP SG13CMOS5L (not installed)", true]]);
    await choose(process, "gf180mcuD");
    const build = [...document.querySelectorAll("label")].find(label => label.textContent === "Configure GF180MCU / LibreLane ASIC build (requires tools and PDK)")!;
    await act(async () => build.querySelector("input")!.click());
    await act(async () => [...document.querySelectorAll("button")].find(button => button.textContent === "Create project and files")!.click());
    expect(create.mock.calls[0][0].settings.asic).toMatchObject({ pdk: "gf180mcuD", scl: "gf180mcu_fd_sc_mcu7t5v0" });
  } finally { await act(async () => root.unmount()); mountPoint.remove(); }
});

it("says that no kit is installed, and still lets the standard process be set up", async () => {
  vi.mocked(api.processNodes).mockResolvedValue([kit("sky130A", "sky130_fd_sc_hd", false), kit("gf180mcuD", "gf180mcu_fd_sc_mcu7t5v0", false)]);
  const mountPoint = document.createElement("div"); document.body.append(mountPoint); const root = createRoot(mountPoint), close = vi.fn();
  try {
    await act(async () => root.render(<ProjectSetupWizard name="lab" busy={false} onCreate={() => {}} onClose={close} />));
    const options = [...document.querySelector<HTMLSelectElement>('[aria-label="Chip process"]')!.options];
    expect(options.every(option => option.textContent!.endsWith("(not installed)"))).toBe(true);
    expect(options.map(option => option.disabled)).toEqual([false, true, true, true]);
    // The answer of the service is no choice of the person: closing asks nothing.
    await act(async () => { document.querySelector('[role="dialog"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(close).toHaveBeenCalledTimes(1);
  } finally { await act(async () => root.unmount()); mountPoint.remove(); }
});

it("offers only the standard process when the service does not say what is installed", async () => {
  const mountPoint = document.createElement("div"); document.body.append(mountPoint); const root = createRoot(mountPoint);
  try {
    await act(async () => root.render(<ProjectSetupWizard name="lab" busy={false} onCreate={() => {}} onClose={() => {}} />));
    const process = document.querySelector<HTMLSelectElement>('[aria-label="Chip process"]')!;
    expect([...process.options].filter(option => !option.disabled).map(option => option.textContent)).toEqual(["SKY130A"]);
    expect(process.textContent).not.toContain("not installed"); // nobody looked
  } finally { await act(async () => root.unmount()); mountPoint.remove(); }
});

it("keeps an emptied clock empty, reads a decimal comma, and creates nothing while the number is wrong", async () => {
  const create = vi.fn(), close = vi.fn();
  await mount(<ProjectSetupWizard name="lab" busy={false} onCreate={create} onClose={close} />);
  const clock = document.querySelector<HTMLInputElement>('input[aria-label="Digital clock period (ns)"]')!;
  const button = (text: string) => [...document.querySelectorAll("button")].find(item => item.textContent === text)!;
  await typeText(clock, "");
  expect(clock.value).toBe("");
  expect(describedBy(button("Create project and files"))).toEqual(["Digital clock period (ns): Enter a number."]);
  await typeText(clock, "1,000");
  expect(document.body.textContent).toContain('"1,000" can mean 1 or 1000.');
  await click(button("Create project and files"));
  expect(create).not.toHaveBeenCalled();
  await press(document.querySelector('[role="dialog"]')!, "Escape");
  expect(close).not.toHaveBeenCalled(); // what is typed is a choice too, also when it is wrong
  await click(button("Keep editing"));
  await typeText(clock, "10,5");
  await click(button("Create project and files"));
  expect(create).toHaveBeenCalledOnce();
  const sdc = create.mock.calls[0]![0].files.find((file: { path: string }) => file.path.endsWith(".sdc")).content;
  expect(sdc).toContain("create_clock -name clk -period 10.5 ");
});
