// @vitest-environment jsdom
import { describe, it, vi } from "vitest";
import { DEFAULT_PREFERENCES } from "../ide/preferences";
import type { Job, ProjectInfo } from "../types";
import { expectDialogContract } from "../ui/testing";
import { ChipGuidePanel } from "./ChipGuidePanel";
import { DrcFindingsPanel } from "./DrcFindingsPanel";
import { FindInFiles } from "./FindInFiles";
import { HelpDialog } from "./HelpDialog";
import { NameDialog } from "./NameDialog";
import { ProcessNodesPanel } from "./ProcessNodesPanel";
import { RunCompare } from "./RunCompare";
import { SettingsDialog } from "./SettingsDialog";
import { ToolGuide } from "./ToolGuide";

// Every request waits forever: the dialogs show their loading state, which is all the shell contract needs.
vi.mock("../api/client", async importOriginal => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  api: new Proxy({}, { get: () => () => new Promise(() => undefined) }),
}));

const project = { root: "/p", descriptorPath: "/p/t.sbproj", descriptor: { name: "Tile", design: { top: "top" } } } as unknown as ProjectInfo;
const none = () => undefined;

// Group "simple dialogs": the guides, lists and small forms that used the project-settings shell.
describe("the simple dialogs keep the one dialog contract (Escape, focus trap, focus return, named close, one scrim, three widths)", () => {
  const cases: Array<[string, (close: () => void) => React.ReactNode]> = [
    ["Chip project guide", close => <ChipGuidePanel project={project} onAction={none} onClose={close} />],
    ["Process nodes", close => <ProcessNodesPanel onClose={close} />],
    ["Rule findings", close => <DrcFindingsPanel project={project} job={{ id: "asic-1" } as Job} onOpen={none} onClose={close} />],
    ["Keyboard shortcuts", close => <HelpDialog mode="shortcuts" health={null} toolchain={null} onClose={close} />],
    ["About NanoMuck", close => <HelpDialog mode="about" health={null} toolchain={null} onClose={close} />],
    ["New file", close => <NameDialog title="New file" label="File name" initial="top.v" confirmLabel="Create" onSubmit={none} onClose={close} />],
    ["IDE settings", close => <SettingsDialog preferences={DEFAULT_PREFERENCES} onSave={none} onClose={close} />],
    ["Which tool when", close => <ToolGuide commands={[]} onOpenPalette={none} onClose={close} />],
    ["Compare builds", close => <RunCompare comparison={{ newer: "asic-2", older: "asic-1", parameters: [], files: [], settingsChanged: false, configsRecorded: true }} onClose={close} />],
    ["Find in files", close => <FindInFiles descriptorPath="/p/t.sbproj" onOpen={none} onClose={close} />],
  ];
  it.each(cases)("%s", async (name, render) => { await expectDialogContract(name, render); });
});
