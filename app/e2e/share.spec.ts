import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { STAND_IN_URL } from "./standin";
import { appMenu, runCommand } from "./support";
import { createProject, type Project } from "./wave-support";

// A project goes to another person: shared as a ZIP, opened under a new folder, with every file it needs. Real UI, real service, one PC:
// nothing here shows that a second PC builds it.
const shared = { "constraints/timing.sdc": "create_clock -period 10 [get_ports clk]\n", "inc/defs.vh": "`define STEP 1'b1\n" };

/** A project in a folder with an umlaut whose clock constraints and header are named by the project only, not listed as sources. */
async function projectToShare(page: Page, name: string): Promise<Project> {
  const parent = join(mkdtempSync(join(tmpdir(), "sb-e2e-")), "Jürgen");
  mkdirSync(parent);
  const { origin } = new URL(page.url());
  const made = await page.request.post(`${origin}/api/v1/projects`, { headers: { Origin: origin }, data: { parentPath: parent, name, template: "counter" } });
  expect(made.ok(), await made.text()).toBe(true);
  const project = await made.json() as Project;
  for (const [path, text] of Object.entries(shared)) {
    mkdirSync(join(project.root, path, ".."), { recursive: true });
    writeFileSync(join(project.root, path), text);
  }
  const source = join(project.root, "src", "counter.sv");
  writeFileSync(source, `\`include "defs.vh"\n${readFileSync(source, "utf8")}`);
  writeFileSync(join(project.root, "notes of ada.txt"), "not needed\n");
  const descriptor = JSON.parse(readFileSync(project.descriptorPath, "utf8"));
  descriptor.design.includeDirs = ["inc"];
  descriptor.asic.sdc = "constraints/timing.sdc";
  writeFileSync(project.descriptorPath, JSON.stringify(descriptor, null, 2));
  await page.evaluate(path => localStorage.setItem("nanomuck.lastProject", path), project.descriptorPath);
  await page.reload();
  await expect(page.getByTestId("project-switcher")).toContainText(name, { timeout: 30_000 });
  return project;
}
const suite = (page: Page) => page.getByRole("region", { name: "Design suite", exact: true });
const importer = (page: Page) => page.getByRole("dialog", { name: "Open a shared project (ZIP)" });
async function makeZip(page: Page): Promise<string> {
  await suite(page).getByLabel("I reviewed this selection for secrets, missing dependencies and redistribution rights.").check();
  await suite(page).getByRole("button", { name: "Create the ZIP" }).click();
  const ready = suite(page).getByRole("status").filter({ hasText: "The ZIP is ready." });
  await expect(ready).toContainText("Send the ZIP and its SHA-256 to the other person.");
  const [zip, sha256] = await ready.locator("code").allTextContents();
  expect(createHash("sha256").update(readFileSync(zip!)).digest("hex")).toBe(sha256);
  return zip!;
}
async function openZip(page: Page, zip: string, parent: string, name?: string) {
  await importer(page).getByLabel("ZIP file").fill(`"${zip}"`);
  if (name) await importer(page).getByLabel("Name of the new folder").fill(name);
  await importer(page).getByLabel("Put it in this folder").fill(parent);
  await importer(page).getByRole("button", { name: "Import and open" }).click();
}

test("a shared project arrives with every file it needs and opens under another folder", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  const project = await projectToShare(page, "Shared Counter");
  await appMenu(page, "File", "Share project…");
  const needed = suite(page).getByRole("group", { name: "Files this project needs" });
  await expect(needed.locator("label")).toHaveCount(await needed.locator("input:checked").count());
  for (const path of [...Object.keys(shared), "src/counter.sv", "tb/counter_tb.sv"]) await expect(needed.getByLabel(path)).toBeChecked();
  // The notes, and the timing file of the sample: this project names another one.
  await expect(suite(page)).toContainText("2 other project files are not in the ZIP.");

  // A needed file that is unticked is named above the button; nothing is blocked.
  await needed.getByLabel("constraints/timing.sdc").uncheck();
  await expect(suite(page)).toContainText("The receiver may not be able to build without: constraints/timing.sdc.");
  await needed.getByLabel("constraints/timing.sdc").check();
  await expect(suite(page)).not.toContainText("may not be able to build");
  const zip = await makeZip(page);

  // The receiver: from the same tab here, on one PC.
  const parent = join(mkdtempSync(join(tmpdir(), "sb-e2e-")), "Jürgen O'Brien");
  mkdirSync(parent);
  await suite(page).getByRole("button", { name: "Open a shared project (ZIP)…" }).click();
  await expect(importer(page)).toContainText("Importing runs nothing.");
  await expect(importer(page)).toContainText("You can look at the files now. To run it, set up the Linux tools first (Runtime Setup).");
  await importer(page).getByLabel("ZIP file").fill(zip);
  await expect(importer(page).getByLabel("Name of the new folder")).toHaveValue("Shared Counter");
  await openZip(page, zip, parent, "Received Counter");
  await expect(importer(page)).toBeHidden({ timeout: 30_000 });
  const received = join(parent, "Received Counter");
  await expect.poll(() => page.evaluate(() => localStorage.getItem("nanomuck.lastProject"))).toContain("Received Counter");
  for (const path of [...Object.keys(shared), "src/counter.sv", "tb/counter_tb.sv", "README.md"]) expect(readFileSync(join(received, path))).toEqual(readFileSync(join(project.root, path)));
  expect(() => readFileSync(join(received, "notes of ada.txt"))).toThrow();

  // The same folder again: the service's own sentence, and the dialog stays.
  await runCommand(page, "Open a shared project", "File");
  await openZip(page, zip, parent, "Received Counter");
  await expect(importer(page).getByRole("alert")).toContainText("exists already. Choose a new folder");
});

test("the import dialog closes once the project is on screen, also while the tools have not answered", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await projectToShare(page, "Slow Tools");
  await appMenu(page, "File", "Share project…");
  const zip = await makeZip(page);
  await page.route("**/api/v1/tools/verilator**", () => undefined); // a Linux runtime that has only just started: no answer
  await runCommand(page, "Open a shared project", "File");
  await openZip(page, zip, mkdtempSync(join(tmpdir(), "sb-e2e-")), "Arrived");
  await expect.poll(() => page.evaluate(() => localStorage.getItem("nanomuck.lastProject")), { timeout: 30_000 }).toContain("Arrived");
  await expect(importer(page)).toBeHidden();
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("an incomplete ZIP still opens and names what is missing; an ordinary ZIP says what it is", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  const project = await projectToShare(page, "Half Counter");
  await appMenu(page, "File", "Share project…");
  await suite(page).getByLabel("inc/defs.vh").uncheck();
  const zip = await makeZip(page);
  const parent = mkdtempSync(join(tmpdir(), "sb-e2e-"));
  await page.evaluate(() => localStorage.clear());
  await page.reload();

  // From the start screen, with no project open.
  await page.getByRole("button", { name: "Open a shared project (ZIP)…" }).click();
  const broken = join(parent, "broken.zip");
  writeFileSync(broken, "not a ZIP");
  await openZip(page, broken, parent);
  await expect(importer(page).getByRole("alert")).toContainText("This is not a ZIP file, or it did not arrive whole.");
  await openZip(page, zip, parent);
  await expect(importer(page).getByRole("alert")).toContainText("This project names files that are not in the ZIP: inc, defs.vh. Ask the sender to share it again with these files.");
  await importer(page).getByRole("button", { name: "Close", exact: true }).click();
  await expect(page.getByTestId("project-switcher")).toContainText("Half Counter");
  expect(readFileSync(join(parent, "broken.zip"), "utf8")).toBe("not a ZIP");
  expect(readFileSync(join(project.root, "inc", "defs.vh"), "utf8")).toContain("STEP");
});

test.describe("with a ready runtime (stand-in, runs no tool)", () => {
  test.use({ baseURL: STAND_IN_URL });
  test("a start refused because of the recorded tool versions offers the service's choices, and run once starts it once", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const project = await createProject(page, "E2E Other Tools");
    const lock = join(project.root, "nanomuck.lock.json");
    writeFileSync(lock, "{ damaged");
    const asked: { path: string; status: number }[] = [];
    page.on("response", response => {
      const path = new URL(response.url()).pathname;
      if (response.request().method() === "POST" && /\/(flows\/asic|projects\/lock.*)$/.test(path)) asked.push({ path, status: response.status() });
    });
    await runCommand(page, "Build ASIC", "Run");
    const refused = page.getByRole("dialog", { name: "The recorded tool versions cannot be read" });
    await expect(refused).toBeVisible({ timeout: 30_000 });
    await expect(refused.getByRole("button", { name: "Cancel" })).toBeFocused();
    await expect(refused).toContainText("restore the file yourself");
    expect(asked).toEqual([{ path: "/api/v1/flows/asic", status: 409 }]);
    await refused.getByRole("button", { name: "Run once with this PC's tools" }).click();
    await expect(refused).toBeHidden();
    await expect.poll(() => asked).toEqual([
      { path: "/api/v1/flows/asic", status: 409 }, { path: "/api/v1/projects/lock/custom-run", status: 200 }, { path: "/api/v1/flows/asic", status: 202 },
    ]);
    expect(readFileSync(lock, "utf8")).toBe("{ damaged");
  });
});
