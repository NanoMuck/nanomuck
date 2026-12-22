// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { ProjectMarkdown } from "./ProjectMarkdown";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root | null = null;
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = null; document.body.innerHTML = ""; delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__; });
const SOURCE = ["# Counter", "Start with [the **guide**](GUIDE.md), then [testing](#testing). [Site](https://example.com/a) [Away](../secret.txt) [Run](javascript:alert(1))", "## Testing", "Text"].join("\n\n");
async function mount(onOpenFile = vi.fn()) {
  const host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => root!.render(<ProjectMarkdown path="README.md" source={SOURCE} files={[{ path: "README.md" }, { path: "GUIDE.md" }]} onOpenFile={onOpenFile} />));
  return { host, onOpenFile };
}

it("opens a project file, goes to a heading, and leaves everything else as text", async () => {
  const { host, onOpenFile } = await mount();
  const links = [...host.querySelectorAll("button")];
  expect(links.map(item => item.textContent)).toEqual(["the guide", "testing"]);
  await act(async () => links[0].click());
  expect(onOpenFile).toHaveBeenCalledExactlyOnceWith("GUIDE.md");
  await act(async () => links[1].click());
  expect(document.activeElement!.textContent).toBe("Testing");
  expect([...host.querySelectorAll("a")].map(item => item.getAttribute("href"))).toEqual(["https://example.com/a"]);
  expect(host.textContent).toContain("Away");
});

it("shows the address of a web page in the desktop window, where a link cannot open one", async () => {
  Object.assign(window, { __TAURI_INTERNALS__: {} });
  const { host } = await mount();
  expect(host.querySelector("a")).toBeNull();
  expect(host.textContent).toContain("https://example.com/a");
});
