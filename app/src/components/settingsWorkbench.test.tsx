// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";
import schema from "../../../schemas/project.schema.json";
import type { ProjectInfo } from "../types";
import { mount } from "../ui/testing";

const project = { root: "lab", descriptorPath: "lab/beam.sbproj", descriptor: { schemaVersion: 1, name: "Beam" } } as unknown as ProjectInfo;
vi.mock("../api/client", () => ({ api: { settingsSchema: vi.fn(async () => schema), openProject: vi.fn(async () => project), saveSettings: vi.fn() } }));
const { ProjectSettingsPanel, workbenchSays } = await import("./ProjectSettingsPanel");

const process = { name: "Bending beam", revision: "0.1.0", steps: 16 }, masks = { name: "Beam masks", revision: "0.1.1", devices: 1 };

it("the settings name the process and the masks that the project has without a profile", async () => {
  await mount(<ProjectSettingsPanel project={project} workbench={{ process, masks }} beforeSave={async () => {}} onSaved={async () => {}} onClose={() => {}} />);
  await act(async () => { await Promise.resolve(); });
  const section = document.querySelector<HTMLElement>('[data-settings-section="microfabrication"]')!;
  expect(section.querySelector("summary")!.textContent).toBe("Microfabrication process · no profile");
  expect(section.textContent).toContain('This project has the process "Bending beam" with 16 steps and the mask set "Beam masks" (revision 0.1.1). Edit them in Microfabrication process, tab 04.');
});

it("without a file of the workbench nothing is claimed", () => {
  expect(workbenchSays(null)).toBeNull();
  expect(workbenchSays({})).toBeNull();
  expect(workbenchSays({ process: { ...process, steps: 1 } })).toBe('This project has the process "Bending beam" with 1 step. Edit it in Microfabrication process, tab 04.');
});
