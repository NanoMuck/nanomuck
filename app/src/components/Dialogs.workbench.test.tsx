// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { Job, ProjectInfo } from "../types";
import { expectDialogContract, mount, nameOf, press } from "../ui/testing";
import { ChipPlanner } from "./ChipPlanner";
import { DesignHierarchyPanel } from "./DesignHierarchyPanel";
import { ExperimentsPanel } from "./ExperimentsPanel";
import { MicrofabricationPanel } from "./MicrofabricationPanel";
import { ProjectSettingsPanel } from "./ProjectSettingsPanel";
import { StepInspector } from "./StepInspector";
import { TinyTapeoutPanel } from "./TinyTapeoutPanel";
import { WaferSpacePanel } from "./WaferSpacePanel";

// Every request waits forever: the dialogs show their loading state, which is all the shell contract needs.
vi.mock("../api/client", async importOriginal => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  api: new Proxy({}, { get: () => () => new Promise(() => undefined) }),
}));

const project = { root: "/p", descriptorPath: "/p/t.sbproj", descriptor: { name: "Tile", design: { top: "top" } } } as unknown as ProjectInfo;
const none = () => undefined;
const later = async () => undefined;
const waits = () => new Promise<never>(() => undefined);

// Group "workbench dialogs": the large editors and inspectors that used the project-settings shell.
describe("the workbench dialogs keep the one dialog contract (Escape, focus trap, focus return, named close, one scrim, three widths)", () => {
  const cases: Array<[string, (close: () => void) => React.ReactNode]> = [
    ["Chip & pads", close => <ChipPlanner project={project} beforeSave={later} saveProject={waits} onSaved={later} onBuild={none} onClose={close} />],
    ["Design hierarchy", close => <DesignHierarchyPanel project={project} onOpenSource={none} onClose={close} />],
    ["Build experiments", close => <ExperimentsPanel project={project} beforeRun={later} beforePromote={later} onPromoted={later} onOpenOutput={none} onOpenNative={none} onOpenFile={none} onClose={close} />],
    ["Microfabrication process", close => <MicrofabricationPanel project={project} onSaved={later} onNative={none} onClose={close} />],
    ["Run steps", close => <StepInspector job={{ id: "asic-1", status: "succeeded" } as Job} onOpenOutput={none} onClose={close} />],
    ["Tiny Tapeout target", close => <TinyTapeoutPanel project={project} beforeSave={later} saveProject={waits} onSaved={later} onBuild={none} onClose={close} />],
    ["wafer.space target", close => <WaferSpacePanel project={project} beforeSave={later} saveProject={waits} onSaved={later} onBuild={none} onInspect={none} onClose={close} />],
    ["Project build settings", close => <ProjectSettingsPanel project={project} beforeSave={later} onSaved={later} onClose={close} />],
  ];
  it.each(cases)("%s", async (name, render) => { await expectDialogContract(name, render); });

  it("Build experiments hidden stays mounted: what is loaded in it survives, and it is out of the tab order and the accessibility tree", async () => {
    const props = { project, beforeRun: later, beforePromote: later, onPromoted: later, onOpenOutput: none, onOpenNative: none, onOpenFile: none, onClose: none };
    const { rerender } = await mount(<ExperimentsPanel {...props} />);
    const dialog = () => document.querySelector<HTMLElement>('[role="dialog"].ui-modal')!;
    expect(nameOf(dialog())).toBe("Build experiments");
    const scrim = dialog().closest<HTMLElement>(".ui-scrim")!;
    await rerender(<ExperimentsPanel {...props} hidden />);
    expect(scrim.isConnected).toBe(true); // same element: nothing was torn down
    expect(scrim.hidden).toBe(true);
    await rerender(<ExperimentsPanel {...props} />);
    expect(scrim.hidden).toBe(false);
    expect(dialog().closest(".ui-scrim")).toBe(scrim);
  });

  it("a Project build settings dialog with nothing edited closes at once on Escape (the edited case is in ProjectSettingsPanel.test.tsx)", async () => {
    const onClose = vi.fn();
    await mount(<ProjectSettingsPanel project={project} beforeSave={later} onSaved={later} onClose={onClose} />);
    await press(document.querySelector<HTMLElement>('[role="dialog"].ui-modal')!, "Escape");
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
