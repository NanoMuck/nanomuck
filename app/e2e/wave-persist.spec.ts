// W6-A4 (docs/WAVEFORM_V2.md PER-01, PER-02, budget B17) in real Chromium against a real service: Save view and reopen,
// a teammate's changed view file, a re-run with changed data (ghost rows, the chip, the load time), and the tran and ac
// results that share waveforms.csv. The runs are recorded fixtures; the analog CSVs are synthetic.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { counter, createProject, openRun, option, recordRun, saveButton, savedViews, saveView } from "./wave-support";

const rows = (page: Page) => page.locator('.wave-doc:visible [role="option"]');
const countValue = (page: Page) => page.locator(".wave-doc:visible .wave-value").nth(3);

/** From the click on the run's waveform to its rows on screen, in ms, measured in the page. */
async function timed(page: Page, open: () => Promise<void>): Promise<number> {
  await page.addInitScript(() => {
    const w = window as unknown as { waveTiming: { clicked: number; drawn: number } };
    w.waveTiming = { clicked: 0, drawn: 0 };
    document.addEventListener("click", (event) => { if ((event.target as HTMLElement).textContent?.startsWith("Open waveform")) w.waveTiming.clicked = performance.now(); }, { capture: true });
    new MutationObserver(() => {
      if (w.waveTiming.clicked && !w.waveTiming.drawn && document.querySelectorAll('.wave-doc [role="option"]').length >= 4) w.waveTiming.drawn = performance.now();
    }).observe(document, { subtree: true, childList: true });
  });
  await open();
  await expect(rows(page)).toHaveCount(4);
  return page.evaluate(() => { const t = (window as unknown as { waveTiming: { clicked: number; drawn: number } }).waveTiming; return t.drawn - t.clicked; });
}

test("W6-A4 Save view and reopening restore the view, and a teammate's changed view file wins", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const project = await createProject(page, "E2E Wave Persist");
  recordRun(project, { "wave.vcd": counter });
  await openRun(page, project);
  await expect(countValue(page)).toHaveText(/^0x/);
  await option(page, "count [7:0]").click();
  await page.keyboard.press("r");
  await expect(countValue(page)).toHaveText(/^\d+$/);
  await saveView(page);
  await expect.poll(() => Object.keys(savedViews(project))).toEqual(["wave.vcd.sbview.json"]);
  expect(savedViews(project)["wave.vcd.sbview.json"]).toMatchObject({ key: "wave.vcd", kind: "digital" });

  await page.evaluate(() => window.localStorage.removeItem(Object.keys(window.localStorage).find((k) => k.startsWith("nanomuck.wave.view")) ?? ""));
  await openRun(page, project);
  await expect(countValue(page)).toHaveText(/^\d+$/);
  await expect(page.locator(".wave-chip[data-chip]:visible")).toHaveCount(0);

  // An unsaved change lives in session memory, then the file changes (a git pull): the file wins and the chip says so.
  await option(page, "count [7:0]").click();
  await page.keyboard.press("r");
  await page.waitForTimeout(1500);
  const view = savedViews(project)["wave.vcd.sbview.json"]!;
  writeFileSync(join(project.root, "waveform-views", "wave.vcd.sbview.json"), `${JSON.stringify({ ...view, rows: view.rows.slice(0, 3) }, null, 2)}\n`);
  await openRun(page, project);
  await expect(rows(page)).toHaveCount(3);
  await expect(page.locator('.wave-chip[data-chip="updated"]:visible')).toHaveText("Saved view updated");
});

test("W6-A4 a change made while the saved view is still being read is remembered", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const project = await createProject(page, "E2E Wave Slow Read");
  recordRun(project, { "wave.vcd": counter });
  // The traces are on screen, but the read of the saved view is held until after the first change.
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route((url) => url.href.includes("waveform-views"), async (route) => { await held; await route.continue(); });
  await openRun(page, project);
  await option(page, "count [7:0]").click();
  await page.keyboard.press("r");
  await expect(countValue(page)).toHaveText(/^\d+$/);
  release();
  await expect.poll(() => page.evaluate(() => Object.keys(window.localStorage).filter((key) => key.startsWith("nanomuck.wave.view")).length)).toBe(1);
  await openRun(page, project);
  await expect(countValue(page)).toHaveText(/^\d+$/);
});

test.describe("W6-A4 B17", () => {
  test.describe.configure({ retries: 1 });   // a timing gate: a 3x margin and one retry (docs/WAVEFORM_V2.md 6.3)

  test("W6-A4 a re-run with changed data reloads in place with ghost rows and '2 rows missing' within 1.2 x the first load", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const project = await createProject(page, "E2E Wave Rerun");
    recordRun(project, { "wave.vcd": counter });
    const first = await timed(page, () => openRun(page, project));
    await option(page, "count [7:0]").click();
    await page.keyboard.press("r");
    await expect(countValue(page)).toHaveText(/^\d+$/);
    await page.waitForTimeout(1500);   // session memory is written 1 s after the change
    recordRun(project, { "wave.vcd": counter.replace(/ rst_n \$end/g, " rst_x $end").replace(/ enable \$end/g, " en_x $end") });
    const again = await timed(page, () => openRun(page, project));
    await expect(page.locator('.wave-chip[data-chip="missing"]:visible')).toContainText("2 rows missing");
    await expect(rows(page)).toHaveCount(4);
    await expect(option(page, "rst_n")).toHaveClass(/is-missing/);
    await expect(option(page, "rst_n")).toHaveAttribute("title", /not in this run/);
    await expect(countValue(page)).toHaveText(/^\d+$/);
    const line = `B17: first load ${first.toFixed(0)} ms, reload ${again.toFixed(0)} ms (1.2 x, gate 3.6 x)`;
    test.info().annotations.push({ type: "measured", description: line });
    console.log(line);
    expect(again).toBeLessThan(Math.max(first, 100) * 1.2 * 3);
  });
});

const TRAN = `time,v(in),v(out)\n${Array.from({ length: 101 }, (_, i) => `${i * 1e-5},${i ? 2 : 0},${1 - Math.exp(-i / 10)}`).join("\n")}\n`;
const AC = `frequency_hz,mag(v(out))\n${Array.from({ length: 41 }, (_, i) => `${10 ** (i / 10)},${1 / Math.hypot(1, 10 ** (i / 10) / 1000)}`).join("\n")}\n`;

test("W6-A4 tran and ac results that share waveforms.csv keep views of their own", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const project = await createProject(page, "E2E Wave Analog", "rc-transient");
  recordRun(project, { "waveforms.csv": TRAN }, { kind: "analog_simulation" });
  await openRun(page, project, "waveforms.csv", "Analog");
  await saveView(page);
  await expect.poll(() => Object.values(savedViews(project)).map((v) => v.key)).toEqual(["waveforms.csv#tran"]);
  recordRun(project, { "waveforms.csv": AC }, { kind: "analog_simulation" });
  await openRun(page, project, "waveforms.csv", "Analog");
  await saveView(page);
  await expect.poll(() => Object.values(savedViews(project)).map((v) => v.key).sort()).toEqual(["waveforms.csv#ac", "waveforms.csv#tran"]);
  expect(new Set(Object.keys(savedViews(project))).size).toBe(2);
});

// What the viewer settles by itself (the fit, the sizes) is not a change of the person's, however late the read ends.
for (const [domain, template, file] of [["Digital", "counter", "wave.vcd"], ["Analog", "rc-transient", "waveforms.csv"]] as const) {
  for (const delay of [0, 1000]) {
    test(`W6-A4 an untouched ${domain.toLowerCase()} view is not remembered, its saved view read after ${delay} ms`, async ({ page }) => {
      await page.setViewportSize({ width: 1920, height: 1080 }); // room for the buttons: only there a missing Revert view says that nothing was changed
      let reads = 0;
      await page.route((url) => url.href.includes("waveform-views"), async (route) => {
        reads++;
        if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
        await route.continue();
      });
      const project = await createProject(page, `E2E Wave Untouched ${domain}`, template);
      if (domain === "Digital") recordRun(project, { [file]: counter });
      else recordRun(project, { [file]: TRAN }, { kind: "analog_simulation" });
      await openRun(page, project, file, domain);
      await page.waitForTimeout(delay + 2000);   // the read, then the 1 s after which a change is written
      expect(reads).toBeGreaterThan(0);
      expect(await page.evaluate(() => Object.keys(window.localStorage).filter((key) => key.startsWith("nanomuck.wave.view")))).toEqual([]);
      await expect(saveButton(page)).toBeVisible();
      await expect(page.locator('[data-command="view.revert"]:visible')).toHaveCount(0);
    });
  }
}
