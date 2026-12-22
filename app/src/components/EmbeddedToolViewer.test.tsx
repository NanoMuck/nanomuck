// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import type { ToolLaunch } from "../types";
import { mount } from "../ui/testing";
import { EmbeddedToolViewer } from "./EmbeddedToolViewer";

const log = "- No SSL/TLS support (no cert file)";
const launch = (change: Partial<ToolLaunch> = {}): ToolLaunch => ({
  id: "embed-1", tool: "klayout", status: "starting", command: [], projectRoot: "/lab", path: "layout.gds", logs: [log, "proxying from 127.0.0.1:1"], error: null, ...change });
const show = async (tool: ToolLaunch) => (await mount(<EmbeddedToolViewer launch={tool} onStop={vi.fn()} maximized={false} onToggleMaximize={vi.fn()} />)).host;

it("says which tool is starting, and keeps the lines of the tool under Details", async () => {
  const host = await show(launch());
  const page = host.querySelector(".output-message")!, details = page.querySelector("details")!;
  expect(page.querySelector("strong")!.textContent).toBe("KLayout is starting");
  expect(page.querySelector("span")!.textContent).toContain("seconds");
  expect(details.open).toBe(false);
  expect(details.querySelector("summary")!.textContent).toBe("Details");
  expect(details.textContent).toContain(log);
  details.remove();
  expect(page.textContent).not.toContain("SSL");
});

it("shows a message while it starts, and opens the lines of a tool that failed", async () => {
  expect((await show(launch({ tool: "magic", error: "The old Magic opens." }))).querySelector(".output-message")!.textContent).toContain("Magic is startingThe old Magic opens.");
  const failed = await show(launch({ status: "failed", error: "klayout exited with code 2" }));
  expect(failed.querySelector(".output-message strong")!.textContent).toBe("KLayout failed");
  expect(failed.querySelector("details")!.open).toBe(true);
  expect((await show(launch({ status: "exited", logs: [] }))).querySelector(".output-message")!.textContent).toBe("KLayout is closed");
});
