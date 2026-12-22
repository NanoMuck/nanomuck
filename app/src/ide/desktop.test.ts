import { expect, it, vi } from "vitest";
import { closeDesktopWindow, opensInBrowser } from "./desktop";

const invoke = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

it("closing tells the desktop program what happens to running work, by the name it listens to", async () => {
  await closeDesktopWindow("stop");
  expect(invoke).toHaveBeenCalledWith("close_window", { work: "stop" });
  const { default: shell } = await import("../../../src-tauri/src/service.rs?raw") as { default: string };
  expect(shell).toMatch(/#\[tauri::command\]\s+pub fn close_window\([^)]*work: String/);
});

it("opens only pages of the list, and every page that the window links to is on it", async () => {
  const sources = import.meta.glob(["../**/*.ts", "../**/*.tsx", "!../**/*.test.*", "!../**/*.fixture.*"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;
  const linked = Object.entries(sources).flatMap(([file, text]) => [...text.matchAll(/(?:url|href)[=:]\s*\{?["`](https:\/\/[^"`$\s]+)/g)].map(match => [file, match[1]!] as const));
  expect(linked.length).toBeGreaterThan(5);
  expect(linked.filter(([, url]) => !opensInBrowser(url))).toEqual([]);
  expect(["http://github.com/", "https://github.com.evil.example/", "https://a@github.com/", "https://github.com:444/", "nothing"].filter(opensInBrowser)).toEqual([]);
});
