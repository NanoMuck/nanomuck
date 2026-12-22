import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { runCommand } from "./support";

// release-1: "Read more" in an (i) shows the documentation inside the app. The desktop window drops a link that asks for a
// new window, and the repository the links pointed at is private, so the pages travel with the build.
const source = readFileSync(resolve(process.cwd(), "..", "docs", "user-guide", "RUNTIME_SETUP.md"), "utf-8");
const heading = source.split(/\r?\n/)[0]!.replace(/^#\s+/, "");

test("Read more shows the bundled page over the dialog it was asked from, and nothing leaves the window", async ({ page, context }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const away: string[] = [];
  context.on("request", request => { const url = new URL(request.url()); if (/^https?:$/.test(url.protocol) && url.hostname !== "127.0.0.1") away.push(url.href); });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await runCommand(page, "Setup readiness", "Tools");
  const setup = page.getByRole("dialog", { name: "Setup readiness" });
  // The report is read first: a popover closes when what is under it scrolls, and the arriving report moves the dialog.
  await expect(setup.getByRole("list", { name: "Setup components" }).getByRole("listitem")).toHaveCount(5, { timeout: 30_000 });
  const info = setup.getByRole("button", { name: "About the PC check" });
  // Scrolled to first, with the scroll event delivered: the popover closes on a scroll that arrives after it opened.
  await info.scrollIntoViewIfNeeded();
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  await info.click();
  const popup = page.getByRole("dialog", { name: "About the PC check" });
  await expect(popup.getByRole("button", { name: "Read more" })).toBeVisible();
  await expect(popup.locator("a")).toHaveCount(0);
  await popup.getByRole("button", { name: "Read more" }).click();

  const docs = page.getByRole("dialog", { name: "Documentation" });
  await expect(docs.getByRole("heading", { level: 1, name: heading })).toBeVisible();
  await expect(docs).toContainText("Shipped with this version: docs/user-guide/RUNTIME_SETUP.md");
  await expect(docs.locator("a")).toHaveCount(0);
  await expect(docs.getByRole("heading", { level: 1, name: heading })).toBeInViewport(); // the page opens at its top
  await page.screenshot({ path: "test-results/docs-reader.png" });
  await page.keyboard.press("Escape");
  await expect(docs).toHaveCount(0);
  await expect(setup).toBeVisible();
  await expect(info).toBeFocused();
  expect(context.pages()).toHaveLength(1);
  expect(away).toEqual([]);
  expect(errors).toEqual([]);
});
