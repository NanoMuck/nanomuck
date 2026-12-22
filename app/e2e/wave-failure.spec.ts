// W6-A7 (docs/WAVEFORM_V2.md S-FAIL steps 1, 2, 5 and 6, INT-01, INT-07) in real Chromium against a real service. The events
// route is milestone W7's and does not exist yet: its answer and the failing run's log are SYNTHETIC, written by hand from
// the shape INT-05 states, and served by the test. The trace is the pinned counter.
import { expect, test } from "@playwright/test";
import { S } from "../src/wave/ui/strings";
import { counter, createProject, download, exportItem, openRun, option, recordRun, reopen, savedViews, saveView, viewerMenu } from "./wave-support";
import { runCommand } from "./support";

const LOG = ["[synthetic] %Error: counter_tb.v:41: Assertion failed in counter_tb: count mismatch at 200 ns", "[synthetic] Aborting..."];

test("W6-A7 S-FAIL steps 1, 2, 5 and 6, and the follow toggle probes once after the selection settles", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const project = await createProject(page, "E2E Wave Failure");
  recordRun(project, { "wave.vcd": counter }, { status: "failed", logs: LOG });
  await page.route("**/api/v1/jobs/*/sim-events", (route) => route.fulfill({
    json: { time: { value: "200", unit: "ns", source: "message" }, message: "count mismatch", signals: ["TOP.counter_tb.count", "TOP.counter_tb.rst_n"] },
  }));
  const probes: string[] = [];
  page.on("request", (r) => { const url = new URL(r.url()); if (url.pathname.endsWith("/api/v1/projects/cross-probe")) probes.push(url.searchParams.get("signal")!); });

  // Step 1: Run review offers the action; the waveform opens at the time with a flag, the cursor and the banner.
  await reopen(page, project);
  await runCommand(page, "Run review");
  await page.getByRole("button", { name: "Open waveform at failure" }).click({ timeout: 30_000 });
  await expect(page.locator(".wave-banner:visible")).toContainText("Failed at 200 ns: count mismatch (time from message)");
  await expect(page.locator(".wave-doc:visible .wave-cursor-text")).toHaveText("Cursor 200 ns");
  // Step 2: the group of the named signals, expanded.
  await expect(page.locator('.wave-doc:visible [role="option"]').filter({ hasText: "Failure at 200 ns" })).toBeVisible();
  await expect(option(page, "count [7:0]").first()).toBeVisible();

  // Step 5: a double-click probes the source; with follow on, a settled selection probes once.
  const cross = page.getByRole("button", { name: "Cross-probe", exact: true });
  await cross.click();
  await expect(cross).toHaveAttribute("aria-pressed", "true");
  await option(page, "count [7:0]").first().dblclick();
  await expect.poll(() => probes).toEqual(["TOP.counter_tb.count"]);
  const follow = page.locator('[data-tool="follow"]:visible'), followItem = page.getByRole("menuitemcheckbox", { name: S.follow.toggle });
  if (await follow.count()) {
    await follow.click();
    await expect(follow).toHaveAttribute("aria-pressed", "true");
  } else { // a tight strip: on the menu of the header
    await viewerMenu(page).click();
    await followItem.click();
    await viewerMenu(page).click();
    await expect(followItem).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Escape");
  }
  probes.length = 0;
  await option(page, "rst_n").first().click();
  await option(page, "clk").first().click();   // within 150 ms: only the settled selection probes
  await expect.poll(() => probes).toEqual(["TOP.counter_tb.clk"]);
  await page.waitForTimeout(700);
  expect(probes).toEqual(["TOP.counter_tb.clk"]);

  // Step 6: save the view, export a PNG with the flag, copy the values.
  await saveView(page);
  await expect.poll(() => Object.keys(savedViews(project))).toEqual(["wave.vcd.sbview.json"]);
  const png = await download(page, "Image (PNG)");
  expect(Array.from(png.bytes.subarray(1, 4))).toEqual([0x50, 0x4e, 0x47]);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await exportItem(page, "Copy values");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toMatch(/^Time\t200 ns\r?\n/);

  // After a re-run the viewer opens the saved view on the new data and the flag is gone.
  recordRun(project, { "wave.vcd": counter });
  await openRun(page, project);
  await expect(page.locator('.wave-doc:visible [role="option"]').filter({ hasText: "Failure at 200 ns" })).toBeVisible();
  await expect(page.locator(".wave-banner:visible")).toHaveCount(0);
});

test("W6-A7 Open in GTKWave shows M7 with Set up tools when GTKWave is missing", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const project = await createProject(page, "E2E Wave Gtkwave");
  recordRun(project, { "wave.vcd": counter });
  await openRun(page, project);
  page.on("response", (r) => { if (r.url().includes("/api/v1/tools/embedded")) void r.text().then((body) => console.log(`DEBUG embedded ${r.status()} ${body.slice(0, 400)}`)); });
  // In the dock the viewer's help is part of the one (i) of the header.
  await page.getByRole("button", { name: "Run, file and time" }).first().click();
  await page.locator('[data-tool="gtkwave"]:visible').click();
  // The viewer's own state: the top bar offers Set up tools too while the runtime is not ready.
  await expect(page.getByLabel("GTKWave is not installed").getByRole("button", { name: "Set up tools" })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/GTKWave/).first()).toBeVisible();
});
