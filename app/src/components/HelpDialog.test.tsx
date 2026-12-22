// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import installer from "../../../src-tauri/tauri.conf.json?raw";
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
