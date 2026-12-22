// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import installer from "../../../src-tauri/tauri.conf.json?raw";
import type { ToolchainStatus } from "../types";
import { HelpDialog, LICENCE_FILES } from "./HelpDialog";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("says the version of the app before its revision, also when the service does not answer", async () => {
  const mountPoint = document.createElement("div"); document.body.append(mountPoint);
  const root = createRoot(mountPoint);
  await act(async () => root.render(<HelpDialog mode="about" health={null} toolchain={null} onClose={() => undefined} />));
  const [name] = document.querySelectorAll("dt"), [words] = document.querySelectorAll("dd");
  expect(name.textContent).toBe("App");
  expect(words.textContent).toBe(`version ${__APP_VERSION__}, revision ${__APP_REVISION__}`);
  expect(__APP_VERSION__).toMatch(/^\d+\.\d+\.\d+/);
  await act(async () => root.unmount());
});

it("shows a short version for each tool, with the tool's own answer as a hint, and copies them without a folder of this PC", async () => {
  const answers: [string, string | null][] = [["Yosys", "Yosys 0.62 (git sha1 7326bb7, clang++ 21.1.2)"], ["Xschem", "Using run time directory XSCHEM_SHAREDIR = /nix/store/abc-xschem-3.4.6/share/xschem"], ["OpenROAD", "dcf36133a3691b9f2f9b2d4e7bd6a5a9d1c0f3aa"], ["CACE", null], ["Netgen", null]];
  const toolchain = { ready: true, tools: answers.map(([name, version], id) => ({ id: String(id), name, available: name !== "Netgen", version, detail: "C:\\Users\\ada\\tools", purpose: "" })) } as unknown as ToolchainStatus;
  const writeText = vi.fn(async (_text: string) => undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const mountPoint = document.createElement("div"); document.body.append(mountPoint);
  const root = createRoot(mountPoint);
  await act(async () => root.render(<HelpDialog mode="about" health={null} toolchain={toolchain} onClose={() => undefined} />));
  const shown = (name: string) => [...document.querySelectorAll("dt")].find(item => item.textContent === name)!.nextElementSibling as HTMLElement;
  expect(["Yosys", "Xschem", "OpenROAD", "CACE", "Netgen"].map(name => shown(name).textContent)).toEqual(["0.62", "3.4.6", "build dcf3613", "available", "missing — C:\\Users\\ada\\tools"]);
  expect(shown("Xschem").title).toBe(answers[1][1]);
  await act(async () => [...document.querySelectorAll("button")].find(item => item.textContent === "Copy versions")!.click());
  expect(writeText).toHaveBeenCalledExactlyOnceWith(`NanoMuck ${__APP_VERSION__} (revision ${__APP_REVISION__})\nYosys 0.62\nXschem 3.4.6\nOpenROAD build dcf3613\nCACE available\nNetgen missing`);
  await act(async () => root.unmount()); vi.unstubAllGlobals();
});

it("says which licences there are and names files that the installer really brings", async () => {
  const mountPoint = document.createElement("div"); document.body.append(mountPoint);
  const root = createRoot(mountPoint);
  await act(async () => root.render(<HelpDialog mode="about" health={null} toolchain={null} onClose={() => undefined} />));
  const text = document.querySelector(".help-dialog")!.textContent!;
  expect(text).toContain("NanoMuck's own code is under the Apache License 2.0.");
  expect(text).toContain("also contains KLayout (GPL-3.0-or-later) and other software");
  expect(text).toContain("%LOCALAPPDATA%\\NanoMuck");
  expect(text).toContain("The source files are published in the same place as the installer.");
  // Two programs, two licences (NOTICE): one licence for "NanoMuck" as such would be wrong.
  expect(text).toContain("the background service as a whole is offered under the GPL-3.0-or-later");
  expect(text).not.toMatch(/License: Apache-2\.0|NanoMuck is (licensed|under)/);
  const brought = Object.values(JSON.parse(installer).bundle.resources as Record<string, string>).map(name => name.replaceAll("/", "\\"));
  expect(LICENCE_FILES.map(([name]) => name)).toEqual(["NOTICE.txt", "LICENSE.txt", "THIRD_PARTY\\licenses", "THIRD_PARTY\\third-party-licences.zip", "THIRD_PARTY\\SOURCE_OFFER.txt"]);
  for (const [name, content] of LICENCE_FILES) {
    expect(brought).toContain(name);
    expect(text).toContain(name + content);
  }
  await act(async () => root.unmount());
});
