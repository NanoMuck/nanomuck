import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { STAND_IN_URL } from "./standin";

// A simulation that fails a few seconds after it was started, in the real window against a real service. The stand-in tells what a
// compiler would have said (.wafersmith/stand-in.json); no tool runs.
test.use({ baseURL: STAND_IN_URL });
const SYNTAX = "%Error: src/counter.sv:9:5: syntax error, unexpected end, expecting ';'";
/** What the window makes of it: the place, the compiler's words, and at the end how it stopped. */
const TOLD = "src/counter.sv, line 9: The Verilog text has a mistake here or just before: syntax error, unexpected end, expecting ';'. (Verilator compilation failed with exit code 1)";

/** The service's messages reach the page in groups, as on a busy PC: those of 300 ms are handed over in one go. */
const inGroups = (page: Page) => page.addInitScript(() => {
  const Real = window.WebSocket;
  window.WebSocket = class extends Real {
    set onmessage(take: ((event: MessageEvent) => void) | null) {
      let waiting: MessageEvent[] = [];
      super.onmessage = event => {
        if (waiting.push(event) === 1) window.setTimeout(() => { const all = waiting; waiting = []; for (const item of all) take?.(item); }, 300);
      };
    }
  } as typeof WebSocket;
});

/** A new project (a Counter), opened, whose next simulation ends after `seconds` with the compiler's refusal. */
async function open(page: Page, name: string, seconds: number, template = "counter", said = SYNTAX) {
  const made = await page.request.post("/api/v1/projects", { data: { parentPath: mkdtempSync(join(tmpdir(), "sb-e2e-")), name, template } });
  expect(made.status(), await made.text()).toBe(201);
  const project = await made.json() as { root: string; descriptorPath: string };
  mkdirSync(join(project.root, ".wafersmith"), { recursive: true });
  writeFileSync(join(project.root, ".wafersmith", "stand-in.json"), JSON.stringify({ seconds, lines: [said], exit: 1 }));
  await page.addInitScript((path: string) => localStorage.setItem("nanomuck.lastProject", path), project.descriptorPath);
  await page.goto("/");
  await expect(page.getByTestId("project-switcher")).toContainText(name, { timeout: 30_000 });
}
const run = (page: Page) => page.getByRole("region", { name: "Digital run output" });

test("a simulation that fails seconds after its start is told as failed everywhere, without a reload", async ({ page }) => {
  await inGroups(page);
  await open(page, "Fails late", 4);
  await page.getByRole("button", { name: "Run simulation", exact: true }).first().click();
  await expect(page.locator(".status-running")).toBeVisible();
  await expect(run(page).getByText("Run needs attention")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".status-running")).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Stages" }).getByRole("button", { name: /^Simulate/ })).toHaveAccessibleName(/failed/);
  await expect(page.getByRole("button", { name: /^Problems:/ })).toHaveAccessibleName(/1 error/);
  await expect(page.getByRole("button", { name: "Open failing check" }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Build chip" })).toHaveCount(0);

  // It did not compile: there is no waveform to offer, and what it said is one click away.
  const row = page.getByRole("row", { name: /RTL simulation/ });
  await expect(row.getByRole("button", { name: "Waveform" })).toHaveCount(0);
  await page.locator(".dv-tab").filter({ hasText: "Run output" }).locator(".dv-default-tab-action, button").first().click();
  await expect(run(page)).toHaveCount(0);
  await row.getByRole("button", { name: "Open log" }).click();
  await expect(run(page).getByText(TOLD).first()).toBeVisible();
  await row.getByRole("button", { name: "Outputs" }).click();
  await expect(page.getByText("This run has no files to show.")).toBeVisible();
});

test("what the RTL simulator said opens from the Analog and the Layout view too", async ({ page }) => {
  const said = "the RTL model could not be built";
  await open(page, "Log of the RTL", 0, "pwm-analog-chip", `%Error: ${said}`);
  await page.getByRole("button", { name: "Run simulation", exact: true }).first().click();
  await expect(run(page).getByText("Run needs attention")).toBeVisible({ timeout: 30_000 });
  const views = page.getByLabel("Design view"), row = page.getByRole("row", { name: /RTL simulation/ });
  for (const view of ["Analog", "Layout"]) {
    await views.getByRole("button", { name: view, exact: true }).click();
    await expect(run(page)).toHaveCount(0);
    await row.getByRole("button", { name: "Open log" }).click();
    await expect(run(page).getByText(said).first()).toBeVisible();
    await expect(views.getByRole("button", { name: "RTL", exact: true })).toHaveClass(/active/);
  }
});

for (const [width, height] of [[1440, 900], [1100, 720]] as const) test(`what went wrong is on screen when a run fails (${width}x${height})`, async ({ page }) => {
  await page.setViewportSize({ width, height });
  await open(page, `Says why ${width}`, 0);
  await page.getByRole("button", { name: "Run simulation", exact: true }).first().click();
  await expect(run(page).getByText("Run needs attention")).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(400); // the panels have taken their places
  const card = run(page).locator(".simulation-result.failed");
  await expect(card).toContainText(/unexpected end, expecting ';'.*exit code 1/);
  await expect(card.getByText(TOLD)).toBeInViewport({ ratio: 1 });
  if (process.env.SB_SHOTS) await page.screenshot({ path: join(process.env.SB_SHOTS, `failed-run-${width}.png`) });
});
