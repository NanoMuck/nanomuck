// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeAll, expect, it, vi } from "vitest";
import { TabSign } from "../components/TabSign";
import { matchShortcut } from "../ide/commands";
import { canFormat, installEditorKeys } from "./editorKeys";
import { SourceEditor } from "./SourceEditor";

const shown = vi.hoisted(() => ({ options: {} as Record<string, unknown> }));
vi.mock("@monaco-editor/react", () => ({ default: ({ options }: { options: Record<string, unknown> }) => { shown.options = options; return null; } }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
/** Monaco's own commands under the ids its keys and its right-click menu call. */
const commands = new Map<string, () => void>([["editor.action.quickCommand", () => { throw new Error("Monaco's own list opened"); }], ["editor.action.toggleTabFocusMode", () => { throw new Error("The switch nobody sees"); }]]);
beforeAll(() => installEditorKeys({ editor: { addCommand: ({ id, run }: { id: string; run: () => void }) => { expect(commands.has(id), id).toBe(true); commands.set(id, run); return { dispose() {} }; } } } as unknown as Parameters<typeof installEditorKeys>[0]));

it("F1 and the right-click menu in the text open the search of the window", () => {
  const opened: (string | undefined)[] = [];
  const window_ = (event: KeyboardEvent) => { opened.push(matchShortcut(event)?.command); };
  window.addEventListener("keydown", window_);
  commands.get("editor.action.quickCommand")!();
  window.removeEventListener("keydown", window_);
  expect(opened).toEqual(["palette.open"]);
});

it("Ctrl+M in the text: Tab leaves it, the status bar says so, and a second Ctrl+M takes both back", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = (text: boolean) => act(async () => root.render(<>{text && <SourceEditor path="rtl/a.v" value="" onChange={() => undefined} options={{ fontSize: 13 }} />}<TabSign /></>));
  const press = () => act(async () => commands.get("editor.action.toggleTabFocusMode")!());
  const sign = () => host.querySelector("[role=status]")!;
  await render(true);
  expect(sign().textContent).toBe("");
  expect(shown.options).toMatchObject({ fontSize: 13, tabFocusMode: false });
  await press();
  expect(sign().textContent).toBe("Tab leaves the text (Ctrl+M)");
  expect(shown.options.tabFocusMode).toBe(true);
  await render(false);
  expect(sign().textContent).toBe(""); // no text on the screen: nothing to leave, and the switch is still on
  await render(true);
  expect(sign().textContent).toBe("Tab leaves the text (Ctrl+M)"); // the next text is the same: the sign is true for it
  expect(shown.options.tabFocusMode).toBe(true);
  await press();
  expect(sign().querySelector(".ui-sr-only")!.textContent).toBe("Tab indents the text");
  expect(shown.options.tabFocusMode).toBe(false);
  await act(async () => root.unmount());
  host.remove();
});

it("Format document says for which files there is no formatter", () => {
  for (const path of ["counter.nanomuck", "old.sbproj", "ai/lab.json", null]) expect(canFormat(path), String(path)).toBe(true);
  expect(canFormat("rtl/counter.v")).toBe("There is no formatter for Verilog files yet.");
  expect(canFormat("tb/counter_tb.sv")).toBe("There is no formatter for Verilog files yet.");
  expect(canFormat("constraints/chip.sdc")).toBe("There is no formatter for .sdc files yet.");
  expect(canFormat("run.d/Makefile")).toBe("There is no formatter for these files yet.");
});
