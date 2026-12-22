import { chooseExample } from "./start-card";
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { appMenu, closeAppMenu, createFromSource, openAppMenu, openTool, openWorkflow, runCommand } from "./support";

// The real UI against a real daemon: no mocks. Tools that need the EDA runtime are not run
// here (CI has none); these tests cover what a user sees before and around those runs.

test("design suite exports portable inputs and imports a colleague bundle without running tools", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const project = await createProject(page, "counter", "Portable Counter");
  await openWorkflow(page, "Design", "Design suite");
  const suite = page.getByRole("region", { name: "Design suite", exact: true });
  await expect(suite.getByRole("button", { name: "RTL combination" })).toBeVisible();
  await suite.locator("summary", { hasText: /^All tools/ }).click(); // no tool is ticked in a new project, so all are folded
  await expect(suite.getByText("Icarus Verilog", { exact: false }).first()).toBeVisible();
  await suite.getByRole("button", { name: "AI assistant", exact: true }).click();
  await expect(suite.getByRole("button", { name: "Ask AI — no tool execution" })).toBeDisabled();
  await expect(suite.getByText("No images, native-window control or autonomous runs", { exact: false })).toBeVisible();
  await suite.getByRole("button", { name: "Share / import" }).click();
  await expect(suite.getByRole("button", { name: "Create the ZIP" })).toBeDisabled();
  await suite.getByLabel("I reviewed this selection for secrets, missing dependencies and redistribution rights.").check();
  const exported = page.waitForResponse(response => response.url().endsWith("/api/v1/suite/export"));
  await suite.getByRole("button", { name: "Create the ZIP" }).click();
  const result = await (await exported).json();
  expect(result.toolsBundled).toBe(false); expect(result.sha256).toMatch(/^[0-9a-f]{64}$/);
  await expect(suite.getByRole("status").filter({ hasText: "The ZIP is ready." })).toContainText(result.sha256);
  const parent = mkdtempSync(join(tmpdir(), "sb-suite-recipient-")), destination = join(parent, "imported");
  await appMenu(page, "File", "Open a shared project (ZIP)…");
  const dialog = page.getByRole("dialog", { name: "Open a shared project (ZIP)" });
  await dialog.getByLabel("ZIP file").fill(join(project.root, result.path));
  await dialog.getByLabel("Name of the new folder").fill("imported");
  await dialog.getByLabel("Put it in this folder").fill(parent);
  await dialog.getByRole("button", { name: "Import and open", exact: true }).click();
  await expect(dialog).toHaveCount(0, { timeout: 30_000 });
  expect(readFileSync(join(destination, "src/counter.sv"), "utf-8")).toContain("module counter");
  expect(JSON.parse(readFileSync(join(destination, "nanomuck-suite.json"), "utf-8")).tools).toEqual({});
  await expect(page.getByTestId("project-switcher")).toContainText("Portable Counter");
});

/** A new project through the create card. `sourceOnly`: from an example that the card does not offer. */
async function createProject(page: Page, template: string, name: string, sourceOnly = false) {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Create project" })).toBeEnabled({ timeout: 30_000 });
  if (sourceOnly) await createFromSource(page, template);
  await chooseExample(page, sourceOnly ? "counter" : template); // the request of an example is the one that is changed
  await page.getByLabel("Project name").fill(name);
  await page.locator(".path-input input").fill(mkdtempSync(join(tmpdir(), "sb-e2e-")));
  const response = page.waitForResponse(response => response.url().endsWith("/api/v1/projects") && response.request().method() === "POST");
  await page.getByRole("button", { name: "Create project" }).click();
  if (template === "empty") {
    const wizard = page.getByRole("dialog", { name: `Set up ${name}` });
    await wizard.getByLabel("Workflow", { exact: true }).selectOption("custom");
    await wizard.getByRole("button", { name: "Create empty project", exact: true }).click();
  }
  return await (await response).json();
}

// Panels and the strip: the dock tab is the only header; a panel's commands live in its menu, View > Panels and the palette.
const panelOf = (page: Page, id: string) => page.locator(`[data-workspace-panel="${id}"]`);
const tabOf = (page: Page, title: string) => page.locator(".dv-tab").filter({ hasText: title });
const activeTab = (page: Page, title: string) => page.locator(".dv-tab.dv-active-tab").filter({ hasText: title });
/**
 * The open file's name, read from the Explorer: its selected row is the active file and the editor's dock tab carries the same name.
 * Panels render in an overlay, so the editor panel's element is not inside its dock group: nothing here walks up from it.
 */
async function openFileName(page: Page) {
  const row = panelOf(page, "explorer").locator(".tree-row.selected");
  await expect(row).toHaveCount(1);
  const name = ((await row.textContent()) ?? "").trim();
  expect(name).toMatch(/\.\w+$/);
  return name;
}
/** The runtime item of the status bar, the one place that says whether the tools are ready (it replaced the title bar's Runtime setup and Connected). */
const runtimeStatus = (page: Page) => page.getByTestId("runtime-status");
async function panelMenu(page: Page, title: string, item: string) {
  await page.getByRole("button", { name: `Panel menu, ${title}` }).click();
  await page.getByRole("menuitem", { name: item }).click();
}
/** View > Layout rows are in the menu button's root list; View > Panels is its Panels submenu. */
async function viewMenu(page: Page, item: string) { await appMenu(page, item); }
async function viewPanel(page: Page, title: string) { await appMenu(page, "Panels", title); }
async function goToPanel(page: Page, title: string) {
  await page.keyboard.press("Control+Shift+P");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await palette.getByLabel("Command", { exact: true }).fill(`Go to ${title}`);
  await palette.getByRole("option").filter({ hasText: `Go to ${title}` }).first().click();
}

test("empty-project wizard previews and registers renamed digital inputs", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const folder = mkdtempSync(join(tmpdir(), "sb-e2e-wizard-"));
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Create project" })).toBeEnabled({ timeout: 30_000 });
  await page.getByRole("button", { name: "Create new project" }).click();
  await page.getByLabel("Project name").fill("Wizard Digital");
  await page.locator(".path-input input").fill(folder);
  await page.getByRole("button", { name: "Create project" }).click();
  const wizard = page.getByRole("dialog", { name: "Set up Wizard Digital" });
  await expect(wizard).toBeVisible();
  await wizard.getByLabel("rtl file path").fill("../bad.sv");
  await expect(wizard.getByRole("button", { name: "Create project and files", exact: true })).toBeDisabled();
  await expect(wizard.getByRole("alert")).toContainText("safe project-relative");
  await wizard.getByLabel("rtl file path").fill("rtl/core.sv");
  await wizard.getByLabel("Top module name").fill("core");
  await wizard.getByLabel("Digital clock period (ns)").fill("20");
  await wizard.getByLabel("Configure SKY130A / LibreLane ASIC build (requires tools and PDK)").check();
  await page.screenshot({ path: "test-results/project-setup-wizard.png" });
  await wizard.getByRole("button", { name: "Create project and files" }).click();
  await expect(wizard).toHaveCount(0, { timeout: 30_000 });
  const descriptor = JSON.parse(readFileSync(join(folder, "Wizard Digital", "Wizard Digital.nanomuck"), "utf-8"));
  expect(descriptor.design.sources).toEqual(["rtl/core.sv"]);
  expect(descriptor.simulation.top).toBe("core_tb");
  expect(descriptor.asic.clock.periodNs).toBe(20);
  expect(readFileSync(join(folder, "Wizard Digital", "rtl/core.sv"), "utf-8")).toContain("module core(");
  expect(readFileSync(join(folder, "Wizard Digital", "tb/core_tb.sv"), "utf-8")).toContain("$fatal");
  expect(readFileSync(join(folder, "Wizard Digital", "constraints/core.sdc"), "utf-8")).toContain("-period 20");
});

test("software wizard wires renamed sources into a host build and explains platform setup", async ({ page }) => {
  const folder = mkdtempSync(join(tmpdir(), "sb-e2e-software-"));
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Create project" })).toBeEnabled({ timeout: 30_000 });
  await page.getByRole("button", { name: "Create new project" }).click();
  await page.getByLabel("Project name").fill("Host Tools");
  await page.locator(".path-input input").fill(folder);
  await page.getByRole("button", { name: "Create project" }).click();
  const wizard = page.getByRole("dialog", { name: "Set up Host Tools" });
  await wizard.getByLabel("Workflow", { exact: true }).selectOption("software");
  await wizard.getByLabel("c file path", { exact: true }).fill("software/my_tool.c");
  await wizard.getByRole("button", { name: "Create project and files" }).click();
  await expect(wizard).toHaveCount(0, { timeout: 30_000 });
  const projectFolder = join(folder, "Host Tools");
  expect(readFileSync(join(projectFolder, "CMakeLists.txt"), "utf-8")).toContain('add_executable(sb_c "software/my_tool.c")');
  expect(readFileSync(join(projectFolder, "docs/platform.md"), "utf-8")).toContain("firmware pipeline");
  expect(readFileSync(join(projectFolder, "scripts/analyze.py"), "utf-8")).toContain("argparse");
  const descriptor = JSON.parse(readFileSync(join(projectFolder, "Host Tools.nanomuck"), "utf-8"));
  expect(descriptor.design?.sources ?? []).not.toContain("software/my_tool.c");
});

test("analog wizard creates files without treating its blank schematic as a simulated design", async ({ page }) => {
  const folder = mkdtempSync(join(tmpdir(), "sb-e2e-wizard-analog-"));
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Create project" })).toBeEnabled({ timeout: 30_000 });
  await page.getByRole("button", { name: "Create new project" }).click();
  await page.getByLabel("Project name").fill("Wizard Analog");
  await page.locator(".path-input input").fill(folder);
  await page.getByRole("button", { name: "Create project" }).click();
  const wizard = page.getByRole("dialog", { name: "Set up Wizard Analog" });
  await wizard.getByLabel("Workflow", { exact: true }).selectOption("analog");
  await wizard.getByLabel("spice file path").fill("simulation/filter.cir");
  await wizard.getByRole("button", { name: "Create project and files" }).click();
  await expect(wizard).toHaveCount(0, { timeout: 30_000 });
  const descriptor = JSON.parse(readFileSync(join(folder, "Wizard Analog", "Wizard Analog.nanomuck"), "utf-8"));
  expect(descriptor.analog.netlist).toBe("simulation/filter.cir");
  expect(descriptor.analog.schematic).toBeUndefined();
  expect(readFileSync(join(folder, "Wizard Analog", "schematic/wizard_analog.sch"), "utf-8")).toContain("xschem version");
});

test("engineering workbenches dock and connect missing prerequisites to settings", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await createProject(page, "counter", "E2E Integrated engineering");
  await openWorkflow(page, "Verify", "Characterization & signoff");
  const checks = page.getByRole("region", { name: "Characterization and signoff", exact: true });
  await expect(checks).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Characterization and signoff" })).toHaveCount(0);
  await checks.getByRole("tab", { name: "Analog characterization" }).click();
  const cace = checks.locator("article").filter({ hasText: "CACE characterization" });
  await expect(cace).toContainText("Needs setup");
  await cace.getByRole("button", { name: "Set up in Project settings" }).click();
  const settings = page.getByRole("dialog", { name: "Project settings" });
  await expect(settings).toBeVisible();
  await expect(settings.locator('[data-settings-section="characterization"]')).toHaveAttribute("open", "");
  await settings.getByRole("button", { name: "Close", exact: true }).click();
  await expect(checks).toBeVisible();
  await openWorkflow(page, "Design", "Project settings");
  await expect(settings.locator('[data-settings-section="characterization"]')).not.toHaveAttribute("open", "");
  await settings.getByRole("button", { name: "Close", exact: true }).click();
  // Cross-probe is a toggle in the strip of the viewer documents, not a panel (viewers.spec.ts follows a signal to its references).
  await openWorkflow(page, "Inspect", "Cross-probe");
  await expect(page.getByRole("region", { name: "Cross-probe signal", exact: true })).toHaveCount(0);
  // Related tools start as tabs, not additional skinny columns. Users can still split them. (Another document comes forward; the old Cross-probe tab did that.)
  await openWorkflow(page, "Verify", "Improve design");
  await expect(checks).not.toBeVisible();
  await tabOf(page, "Characterization & signoff").click();
  await expect(checks).toBeVisible();
  const bounds = await checks.boundingBox();
  expect(bounds && bounds.width >= 400).toBe(true);
  await page.screenshot({ path: "test-results/integrated-characterization.png" });
  await openWorkflow(page, "Verify", "Improve design");
  const health = page.getByRole("region", { name: "Design improvement workbench" });
  await expect(health).toContainText("0 findings stop the chip");
  await expect(health).toContainText("That does not prove that every check has run");
  await page.screenshot({ path: "test-results/integrated-design-health.png" });
  await runCommand(page, "Light theme", "View");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await tabOf(page, "Characterization & signoff").click();
  await panelMenu(page, "Characterization & signoff", "Expand");
  await page.setViewportSize({ width: 750, height: 900 });
  await expect(checks).toBeVisible();
  expect(await checks.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await page.screenshot({ path: "test-results/integrated-characterization-light-narrow.png" });
});

test("repair workspace preserves older SRAM failures and opens exact current evidence", async ({ page }) => {
  const project = await createProject(page, "counter", "E2E Repair evidence");
  // Explicit test fixtures only; no production tool execution is represented by these jobs.
  for (const [id, status, date, evidence] of [
    ["asic-repair-old", "failed", "2026-10-10T00:00:00Z", { error: "wafer.space target: SRAM outside core in earlier slot" }],
    ["asic-repair-new", "succeeded", "2026-10-11T00:00:00Z", { buildEvidence: { accepted: true, policy: "test", checks: [{ id: "max_slew", label: "Transition limit", status: "review", detail: "Recorded fixture transition finding" }] } }],
  ] as const) {
    const directory = join(project.root, ".wafersmith", "runs", id);
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "job.json"), JSON.stringify({ id, kind: "asic_flow", status, projectRoot: project.root, projectName: "E2E Repair evidence", createdAt: date, artifacts: [], ...evidence }));
  }
  await page.request.post("/api/v1/projects/open", { data: { descriptorPath: project.descriptorPath } });
  await openWorkflow(page, "Verify", "Improve design");
  const health = page.getByRole("region", { name: "Design improvement workbench" });
  await page.getByRole("button", { name: "Refresh evidence" }).click(); // a panel tool: it sits in the dock tab strip
  await expect(health).toContainText("1 to look at");
  await expect(health).toContainText("0 findings stop the chip");
  const finding = health.locator(".repair-card").filter({ has: page.getByRole("heading", { name: "Transition limit" }) });
  await expect(finding).toContainText("Recorded fixture transition finding");
  await finding.getByRole("button", { name: "Inspect this run" }).click();
  await expect(page.getByLabel("Review run")).toHaveValue("asic-repair-new");
  // The step names the setting, and its button opens the ASIC flow at that one: the cursor stands in its field.
  // LibreLane is not installed here, so the list of its settings is a fixture too.
  const setting = { name: "RUN_POST_GRT_DESIGN_REPAIR", type: "bool", description: "Repairs the design after global routing.", default: false, units: null, pdk: false, steps: [], editable: true, ownedBy: null };
  await page.route("**/api/v1/flows/librelane/catalogue?*", route => route.fulfill({ json: { flows: { Classic: { variables: [setting] } } } }));
  await expect(finding).toContainText(setting.name);
  await finding.getByRole("button", { name: "Open repair switch" }).click();
  await expect(panelOf(page, "flow").getByLabel(setting.name, { exact: true })).toBeFocused();
  await openWorkflow(page, "Verify", "Improve design");
  await health.getByRole("button", { name: "Previous runs" }).click();
  await expect(health).toContainText("SRAM outside core in earlier slot");
  await health.getByRole("button", { name: "Inspect this run" }).click();
  await expect(page.getByLabel("Review run")).toHaveValue("asic-repair-old");
});

test("microfabrication Phase A records process assumptions without fabrication approval", async ({ page }) => {
  await createProject(page, "empty", "E2E Process Foundation");
  await expect(page.locator(".markdown-view")).toBeVisible();
  await openTool(page, "Microfabrication process…");
  const panel = page.getByRole("dialog", { name: "Microfabrication process", exact: true });
  await panel.getByRole("button", { name: "Create exploratory profile" }).click();
  await expect(panel).toContainText("Exploratory—not approved for fabrication");
  await expect(panel).toContainText("Material stack");
  await expect(panel).toContainText("Mask assignments");
  await expect(panel).toContainText("0 confirmed");
  await panel.getByText("Edit versioned profile JSON", { exact: true }).click();
  const editor = panel.getByLabel("Process profile JSON");
  const profile = JSON.parse(await editor.inputValue());
  profile.revision = "0.2.0";
  profile.substrate.note = "Ask the supervisor before selecting a substrate.";
  await editor.fill(JSON.stringify(profile, null, 2));
  await panel.getByRole("button", { name: "Validate & save profile" }).click();
  await expect(panel).toContainText("revision 0.2.0");
  await expect(panel).toContainText("not approved for fabrication");
  await page.screenshot({ path: "test-results/microfabrication-phase-a.png", fullPage: true });
});

test("microfabrication resistor generates checked GDS with visible assumptions and recovery", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await createProject(page, "microfabrication-process", "E2E Thin Film");
  await openTool(page, "Microfabrication process…");
  const panel = page.getByRole("dialog", { name: "Microfabrication process", exact: true });
  await panel.getByRole("button", { name: "Edit process values", exact: true }).click();
  await panel.getByLabel("minimum-width status").selectOption("assumed");
  await panel.getByLabel("minimum-width value").fill("11");
  await panel.getByLabel("minimum-width source").fill("E2E teaching assumption only");
  await panel.getByLabel("Process revision").fill("0.2.0");
  await panel.getByRole("button", { name: "Save process revision", exact: true }).click();
  await expect(panel.getByRole("button", { name: "02 · Device & mask review" })).toBeEnabled();
  await panel.getByRole("button", { name: "02 · Device & mask review" }).click();
  await expect(panel.getByRole("img", { name: "Interactive resistor mask preview" })).toBeVisible();
  const widthCheck = panel.locator(".micro-checks button").filter({ hasText: "Minimum patterned conductor width" });
  await expect(widthCheck).toContainText("failed");
  await widthCheck.click();
  await expect(panel.locator(".micro-violation").first()).toBeVisible();
  await panel.getByLabel("Track width", { exact: true }).fill("15");
  await panel.getByLabel("Device revision").fill("0.2.0");
  await expect(widthCheck).toContainText("review");
  await expect(panel.getByRole("button", { name: "Export review package", exact: true })).toBeDisabled();
  await panel.getByRole("button", { name: "Close dialog", exact: true }).click();
  await expect(panel).toContainText("Discard unsaved changes?");
  await panel.getByRole("button", { name: "Keep editing", exact: true }).click();
  await panel.getByRole("button", { name: "Save device", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Export review package", exact: true })).toBeEnabled();
  await panel.getByRole("button", { name: "Export review package", exact: true }).click();
  await expect(panel).toContainText("Review package recorded");
  await expect(panel.getByRole("button", { name: "Open GDS in native KLayout" })).toBeVisible();
  await page.screenshot({ path: "test-results/microfabrication-designer.png", fullPage: true });
  await panel.getByRole("button", { name: "Close dialog", exact: true }).click();
  await openWorkflow(page, "Inspect", "Results library");
  await expect(page.getByRole("complementary", { name: "Project results" })).toContainText("device.gds");
  await page.reload();
  await expect(page.getByTestId("app-menu")).toBeVisible();
  await openTool(page, "Microfabrication process…");
  await panel.getByRole("button", { name: "02 · Device & mask review" }).click();
  await expect(panel.getByLabel("Track width", { exact: true })).toHaveValue("15");
});

test("readable saved run names appear and are searchable in Problems and Results", async ({ page }) => {
  const project = await createProject(page, "counter", "E2E Named runs");
  const id = "asic-dgee46cb";
  const directory = join(project.root, ".wafersmith", "runs", id);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "report.txt"), "Recorded named-run test report");
  const record = JSON.stringify({ id, kind: "asic_flow", runName: "CPU first routed test",
    projectName: "E2E Named runs", projectRoot: project.root, status: "succeeded",
    createdAt: "2026-10-12T07:30:00Z", buildEvidence: { accepted: true, policy: "test",
      checks: [{ id: "max_slew", label: "Slew review", status: "review", detail: "Named run finding" }] },
    artifacts: [{ name: "report.txt", path: `.wafersmith/runs/${id}/report.txt`, mediaType: "text/plain" }],
  });
  writeFileSync(join(directory, "job.json"), record);
  await page.request.post("/api/v1/projects/open", { data: { descriptorPath: project.descriptorPath } });
  await openWorkflow(page, "Inspect", "Review workspace");
  await page.getByLabel("Filter problems").fill("CPU first routed test");
  await expect(page.locator(".problem-list")).toContainText("Named run finding");
  await expect(page.locator(".problem-list")).toContainText("CPU first routed test");
  const library = page.getByRole("complementary", { name: "Project results" });
  await library.getByLabel("Search results").fill("CPU first routed test");
  await expect(library).toContainText("report.txt");
  await expect(library.getByLabel("Results run").locator(`option[value="${id}"]`)).toContainText("CPU first routed test");
  expect(readFileSync(join(directory, "job.json"), "utf-8")).toBe(record);
});

test("results library opens historical outputs beside the design and restores the split", async ({ page }) => {
  const project = await createProject(page, "counter", "E2E Results");
  const directory = join(project.root, ".wafersmith", "runs", "sim-library");
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "result.txt"), "Recorded result for split-view test");
  writeFileSync(join(directory, "job.json"), JSON.stringify({
    id: "sim-library", kind: "simulation", status: "succeeded", projectRoot: project.root,
    projectName: "E2E Results", createdAt: "2026-10-11T00:00:00Z",
    artifacts: [{ name: "result.txt", path: ".wafersmith/runs/sim-library/result.txt", mediaType: "text/plain" }],
  }));
  await page.request.post("/api/v1/projects/open", { data: { descriptorPath: project.descriptorPath } });
  await openWorkflow(page, "Inspect", "Results library");
  const library = page.getByRole("complementary", { name: "Project results" });
  await expect(library.getByText("result.txt")).toBeVisible();
  await library.getByRole("button", { name: "Split →" }).click();
  // Compare is Split right: the output is a document in the second centre column, beside the editor (no separate pinned panel, no width slider).
  const compared = panelOf(page, "output:sim-library:.wafersmith/runs/sim-library/result.txt");
  await expect(compared).toBeVisible();
  await expect(page.getByRole("region", { name: "Pinned result" })).toHaveCount(0);
  const beside = async () => { const editor = (await panelOf(page, "design").boundingBox())!; const second = (await compared.boundingBox())!; return second.x >= editor.x + editor.width - 2; };
  expect(await beside()).toBe(true);
  await page.reload();
  await expect(compared).toBeVisible({ timeout: 30_000 });
  await expect(async () => expect(await beside()).toBe(true)).toPass({ timeout: 15_000 });
  await page.screenshot({ path: "test-results/workbench-results.png", fullPage: true });
});

test("workspace tiles float, maximize, restore and review historical findings", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const project = await createProject(page, "counter", "E2E Tile Review");
  const directory = join(project.root, ".wafersmith", "runs", "asic-old-review");
  const step = join(directory, "design", "runs", "asic-old-review", "09-tool");
  mkdirSync(step, { recursive: true });
  writeFileSync(join(step, "tool.log"), "[WARNING ABC-002] Recorded fanout warning\n");
  writeFileSync(join(step, "state_out.json"), JSON.stringify({ metrics: { custom__violation__count: 4 } }));
  writeFileSync(join(directory, "job.json"), JSON.stringify({
    id: "asic-old-review", kind: "asic_flow", status: "succeeded", projectRoot: project.root,
    projectName: "E2E Tile Review", createdAt: "2026-10-11T00:00:00Z",
    buildEvidence: { accepted: true, policy: "test", checks: [{ id: "custom", label: "Custom check", status: "review", detail: "Inspect this historical finding" }] }, artifacts: [],
  }));
  await page.request.post("/api/v1/projects/open", { data: { descriptorPath: project.descriptorPath } });
  await openWorkflow(page, "Inspect", "Run review · violations & reports");
  await expect(page.getByRole("region", { name: "Historical run findings" })).toContainText("Inspect this historical finding");
  await page.getByRole("button", { name: /^events / }).click();
  await expect(page.getByRole("region", { name: "Historical run findings" })).toContainText("Recorded fanout warning");
  await page.getByRole("button", { name: /^metrics / }).click();
  await expect(page.getByRole("region", { name: "Historical run findings" })).toContainText("custom__violation__count");
  // Export: every indexed finding of the selected run, with provenance, redacted by default.
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export findings JSON" }).click();
  const saved = await (await download).path();
  const exported = JSON.parse(readFileSync(saved, "utf-8"));
  expect(exported.run.id).toBe("asic-old-review");
  expect(exported.sharing.redacted).toBe(true);
  expect(exported.findings.checks[0].detail).toBe("Inspect this historical finding");
  expect(exported.findings.events.some((event: { message: string }) => event.message.includes("Recorded fanout warning"))).toBe(true);
  // The unique temporary folder only appears through an unredacted absolute path.
  expect(JSON.stringify(exported)).not.toContain(project.root.split(/[\\/]/).at(-2));
  await tabOf(page, "Results").click();
  await panelMenu(page, "Results", "Float inside the window");
  await expect(page.getByRole("dialog", { name: "Results", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Panel menu, Results" }).click();
  await expect(page.getByRole("menuitem", { name: "Expand" })).toHaveAttribute("aria-disabled", "true"); // a popped-out window cannot be expanded
  await page.keyboard.press("Escape");
  await viewMenu(page, "Reset this layout");
  await expect(page.getByRole("dialog", { name: "Results", exact: true })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("region", { name: "Historical run findings" })).toBeVisible({ timeout: 30_000 });
  // Small/light workspace: long file names must not wrap into the next row.
  await page.setViewportSize({ width: 900, height: 720 });
  await runCommand(page, "Light theme", "View");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  const row = page.locator(".tile-content .tree-row").filter({ hasText: "E2E Tile Review.nanomuck" });
  const rowBounds = await row.boundingBox();
  expect(rowBounds?.height).toBe(32); // exactly one list row (--row-list, docs/UI_DESIGN_V2.md section 3): no wrap
  await page.screenshot({ path: "test-results/tiled-review.png", fullPage: true });
});

test("every area has its samples, including tape-out and process nodes, and the card starts with a new project", async ({ page }) => {
  await page.goto("/");
  const card = page.locator(".create-card");
  await expect(card.getByRole("button", { name: "Create new project" })).toHaveAttribute("aria-pressed", "true");
  await expect(card.locator(".example-list")).toHaveCount(0);
  await expect(card.getByLabel("Project name")).toHaveValue("My project");
  await card.getByRole("button", { name: "Examples" }).click();
  const groups = await card.locator(".example-list section").evaluateAll(
    (nodes) => nodes.map((node) => [node.getAttribute("aria-label"), ...[...node.querySelectorAll("input")].map((input) => input.value)]));
  expect(groups).toEqual([
    ["Digital", "counter", "digital-fifo"], ["Analog", "rc-transient", "sky130-ota"], ["Mixed signal", "pwm-analog-lab", "sine-dac"],
    ["Thin film", "microfabrication-process", "optical-filter"], ["MEMS and nano", "pressure-sensor", "nanowire-sensor"],
    ["Processors", "ttihp-mcu", "tiny8-processor"], ["AI hardware", "inference-mac", "build-experiment"],
    ["Process nodes", "gf180-node", "ihp-node"], ["Tape-out", "ttihp-counter", "ttihp-uart"], ["Whole chips", "ws-chip", "mcu-chip"],
  ]);
  await expect(card.getByRole("radio")).toHaveCount(20); // none beside the groups
  await expect(card.getByRole("radio", { checked: true })).toHaveValue("counter");
  await expect(card.getByLabel("Project name")).toHaveValue("Counter Lab");
});

test("a Tiny Tapeout tile project opens with its files and an honest guide", async ({ page }) => {
  await createProject(page, "ttihp-counter", "E2E Tile");
  await expect(page.locator('.tree-row[title="src/tt_um_wafersmith_counter.v"]')).toBeVisible({ timeout: 30_000 });
  await openTool(page, "Chip project guide…");
  const guide = page.getByRole("dialog", { name: "Chip project guide" });
  await expect(guide.locator(".guide-stages li")).toHaveCount(7);
  await expect(guide).toContainText("Choose a fabrication target");
  await expect(guide).toContainText("Author is empty");
  await expect(guide).not.toContainText("Ready to submit");
});

test("the process nodes panel lists every node and marks ASAP7 as learning only", async ({ page }) => {
  await createProject(page, "counter", "E2E Nodes");
  await openTool(page, "Process nodes…");
  const panel = page.getByRole("dialog", { name: "Process nodes" });
  await panel.locator("summary").first().click();
  await expect(panel.locator("tbody tr")).toHaveCount(5, { timeout: 30_000 });
  await expect(panel).toContainText("GlobalFoundries GF180MCU");
  await expect(panel).toContainText("IHP SG13G2");
  await expect(panel).toContainText("IHP SG13CMOS5L");
  await expect(panel).toContainText("No fabrication route (predictive)");
});

test("a multi-block project offers a build for each block", async ({ page }) => {
  await createProject(page, "multi-block", "E2E Blocks", true);
  await expect(page.getByText("dual_counter.v").first()).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("primary-more").click();
  await expect(page.getByRole("menuitem", { name: "Build block count4" })).toBeVisible();
});

test("the RISC-V tutorial opens on its README and its wafer.space target is fully visible", async ({ page }) => {
  await createProject(page, "riscv-ooo", "E2E RISC-V", true);
  await expect(page.getByText("Tutorial: an out-of-order RISC-V chip").first()).toBeVisible({ timeout: 30_000 });
  await openTool(page, "wafer.space…");
  const panel = page.getByRole("dialog", { name: "wafer.space target" });
  await expect(panel).toContainText(/1x1 slot · (hand in by|closed on)/, { timeout: 30_000 });
  await expect(panel).toContainText("150 ns (6.67 MHz)");
  await expect(panel.locator(".ws-macro")).toHaveCount(16);
  await expect(panel.getByLabel("SRAM 1 instance")).toHaveValue("u_soc.u_ram.u_icopy.b1_0");
  await expect(panel.getByRole("checkbox", { name: "rst_n_PAD" })).toBeChecked();
  await expect(panel.getByRole("checkbox", { name: "bidir_PAD[0]" })).not.toBeChecked();
  await expect(panel).toContainText("Saved target settings are valid.");
  await expect(panel).toContainText("No build yet.");
  await expect(panel.getByRole("button", { name: "Saved" })).toBeDisabled();
  await expect(panel.locator("rect.ws-pad")).toHaveCount(74);
  await panel.getByRole("button", { name: "Show SRAM 1 in RTL" }).click();
  const hierarchy = page.getByRole("dialog", { name: "Design hierarchy" });
  await expect(hierarchy.locator(".hier-detail h3")).toContainText("b1_0", { timeout: 30_000 });
  await expect(hierarchy).toContainText("Placed at (560, 4095)");
});

test("the design hierarchy ties RTL instances to their SRAM placements and opens sources", async ({ page }) => {
  await createProject(page, "riscv-ooo", "E2E Hierarchy", true);
  await expect(page.getByText("Tutorial: an out-of-order RISC-V chip").first()).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".statusbar")).toContainText("✓ Design connected", { timeout: 30_000 });
  await openTool(page, "Design hierarchy… Ctrl+Shift+H");
  const panel = page.getByRole("dialog", { name: "Design hierarchy" });
  await expect(panel).toContainText("18 modules, 35 instances", { timeout: 30_000 });
  await expect(panel).toContainText("every SRAM placement names a real macro instance");
  await panel.getByRole("button", { name: "Expand all" }).click();
  await panel.getByRole("button", { name: /^b0_0 gf180mcu_fd_ip_sram/ }).first().click();
  await expect(panel).toContainText("Placed at (560, 3530) µm, orientation N");
  await panel.getByRole("button", { name: "Simulation view" }).click();
  await expect(panel).toContainText("19 modules, 20 instances");   // the test and all below it
  await panel.getByPlaceholder("Filter by instance or module…").fill("rename");
  await panel.getByRole("button", { name: /^u_rename ooo_rename/ }).click();
  await panel.getByRole("button", { name: /^Open definition/ }).click();
  await expect(page.getByRole("dialog", { name: "Design hierarchy" })).toHaveCount(0);
  await expect(activeTab(page, "ooo_rename.sv").first()).toBeVisible();
});

test("the editor hovers a module's ports and goes to its definition in another file", async ({ page }) => {
  await createProject(page, "riscv-ooo", "E2E Navigation", true);
  await expect(page.getByText("Tutorial: an out-of-order RISC-V chip").first()).toBeVisible({ timeout: 30_000 });
  await page.getByText("rv32_core.sv", { exact: true }).first().click();
  await expect(activeTab(page, "rv32_core.sv").first()).toBeVisible({ timeout: 15_000 });
  await page.locator(".monaco-editor .view-lines").click();
  await page.keyboard.press("Control+F");
  await page.keyboard.type("ooo_rename u_rename");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Home");
  await page.keyboard.press("Control+ArrowRight");
  await page.keyboard.press("ArrowLeft");
  // The hover comes from the design index, which loads after the project opens: ask again
  // until it answers instead of relying on the first request.
  await expect(async () => {
    await page.keyboard.press("Control+K");
    await page.keyboard.press("Control+I");
    await expect(page.locator(".monaco-hover:visible").first()).toContainText("module ooo_rename", { timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await expect(page.locator(".monaco-hover:visible").first()).toContainText("[31:0] d_pc");
  await page.keyboard.press("Escape");
  await page.keyboard.press("F12");
  await expect(activeTab(page, "ooo_rename.sv").first()).toBeVisible({ timeout: 15_000 });
  await expect(page.locator(".monaco-editor .view-lines")).toContainText("module ooo_rename (");
});

test("an empty project opens on its README, shows images, and remembers the projects folder", async ({ page }) => {
  const folder = mkdtempSync(join(tmpdir(), "sb-e2e-folder-"));
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Create project" })).toBeEnabled({ timeout: 30_000 });
  await page.getByRole("button", { name: "Create new project" }).click();
  await page.getByLabel("Project name").fill("E2E Empty");
  await page.locator(".path-input input").fill(folder);
  await page.getByText("Always create new projects in this folder").click();
  await page.getByRole("button", { name: "Create project" }).click();
  const wizard = page.getByRole("dialog", { name: "Set up E2E Empty" });
  await wizard.getByLabel("Workflow", { exact: true }).selectOption("custom");
  await wizard.getByRole("button", { name: "Create empty project", exact: true }).click();
  // The README is about this project, not about an example.
  await expect(page.locator(".markdown-view h1")).toHaveText("E2E Empty", { timeout: 30_000 });
  await expect(page.locator(".markdown-view")).toContainText("There are no files yet besides these two texts and the settings file");
  // An image added outside the IDE appears when the window regains focus, and opens as an image.
  writeFileSync(join(folder, "E2E Empty", "block.png"), Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.getByText("block.png", { exact: true }).click();
  await expect(page.locator(".image-view img")).toBeVisible();
  // The folder is remembered: Settings shows it.
  await page.keyboard.press("Control+,");
  await expect(page.getByLabel("Projects folder")).toHaveValue(folder);
});

test("the overview, Problems panel and Runs work together as one workspace", async ({ page }) => {
  await createProject(page, "riscv-ooo", "E2E Workspace", true);
  await expect(page.getByText("Tutorial: an out-of-order RISC-V chip").first()).toBeVisible({ timeout: 30_000 });
  await goToPanel(page, "Project overview");
  const overview = page.locator('.dashboard[aria-label="Project overview"]');
  await expect(overview).toContainText("wafer.space GF180MCU Run 3", { timeout: 30_000 });
  await expect(overview).toContainText("150 ns (6.67 MHz)");
  await expect(overview.locator(".dash-results .ui-chip").first()).toHaveText("Not run");
  // One next step: the Journey's Next row and the top bar's primary name the same action; the Overview has no filled button and no counts.
  const nextRow = overview.getByTestId("journey-next-row");
  await expect(nextRow).toHaveCount(1);
  await expect(page.getByTestId("primary-run")).toHaveText((await nextRow.getByTestId("journey-next").textContent())!);
  await expect(overview.locator('[data-variant="primary"], button.primary')).toHaveCount(0);
  await expect(overview).not.toContainText("Fabrication target");
  await expect(overview.locator(".workbench-launchpad")).toHaveCount(0);
  await expect(overview.locator('.dash-metadata')).not.toHaveAttribute("open", "");
  await page.screenshot({ path: "test-results/project-status-ide.png" });
  // Problems panel from the keyboard, then the Runs tab.
  await page.keyboard.press("Control+Shift+M");
  const dock = page.getByLabel("Problems and runs");
  await expect(dock).toContainText("No known problems.");
  await dock.getByRole("button", { name: /^History/ }).click();
  await expect(dock).toContainText("No runs yet.");
  await expect(page.locator(".statusbar .status-problems")).toHaveAccessibleName("Problems: 0 errors, 0 warnings");
  // Opening a file leaves the overview; the Overview tab brings it back.
  await page.locator('.tile-content .tree-row').filter({ hasText: /^chip_core\.sv$/ }).click();
  await expect(activeTab(page, "chip_core.sv").first()).toBeVisible({ timeout: 15_000 });
  await goToPanel(page, "Project overview");
  await expect(page.locator('.dashboard[aria-label="Project overview"]')).toBeVisible();
});

test("the colour theme switches from the status bar and is remembered", async ({ page }) => {
  await createProject(page, "counter", "E2E Theme");
  const html = page.locator("html");
  await expect(html).toHaveAttribute("data-theme", "dark");
  await page.locator(".statusbar .status-theme").click();
  await expect(html).toHaveAttribute("data-theme", "soft");
  await expect(page.locator(".statusbar .status-theme")).toContainText("Soft light");
  await page.locator(".statusbar .status-theme").click();
  await expect(html).toHaveAttribute("data-theme", "light");
  await page.getByText("counter.sv", { exact: true }).first().click();
  await expect(page.locator(".monaco-editor.vs").first()).toBeVisible({ timeout: 15_000 });   // Monaco follows
  await page.reload();
  await expect(html).toHaveAttribute("data-theme", "light");
  await page.locator(".statusbar .status-theme").click();
  await expect(html).toHaveAttribute("data-theme", "contrast");
});

test("a slot the RISC-V SRAMs do not fit in is flagged before it can be saved", async ({ page }) => {
  await createProject(page, "riscv-ooo", "E2E RISC-V slot", true);
  await expect(page.getByText("Tutorial: an out-of-order RISC-V chip").first()).toBeVisible({ timeout: 30_000 });
  await openTool(page, "wafer.space…");
  const panel = page.getByRole("dialog", { name: "wafer.space target" });
  await expect(panel).toContainText("1x1 slot", { timeout: 30_000 });
  await expect(panel.locator(".ws-macro-bad")).toHaveCount(0);
  await panel.getByLabel("Slot").selectOption("0p5x1");
  await expect(panel.locator(".ws-macro-bad").first()).toBeVisible();
  await expect(panel).toContainText("Not saved: these changes would stop the build before it starts.");
  await expect(panel.getByRole("button", { name: "Save target settings" })).toBeDisabled();
  await panel.getByLabel("Slot").selectOption("1x1");
  await expect(panel.getByRole("button", { name: "Saved" })).toBeDisabled();
  await expect(panel.locator(".ws-macro-bad")).toHaveCount(0);
});

test("which tool when explains every tool and opens it", async ({ page }) => {
  await createProject(page, "riscv-ooo", "E2E tool guide", true);
  await expect(page.getByText("Tutorial: an out-of-order RISC-V chip").first()).toBeVisible({ timeout: 30_000 });
  await appMenu(page, "Help", "Which tool when…");
  const guide = page.getByRole("dialog", { name: "Which tool when" });
  await expect(guide).toContainText("After every RTL or testbench change");
  await guide.getByLabel("Search tools").fill("hierarchy");
  await expect(guide.locator(".tool-guide-entry")).toHaveCount(1);
  await guide.locator(".tool-guide-entry").getByRole("button", { name: "Open" }).click();
  await expect(page.getByRole("dialog", { name: "Design hierarchy" })).toBeVisible({ timeout: 30_000 });
});

test("a resistor test coupon shows its measurement map, exports a recorded run and reopens from Results", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await createProject(page, "microfabrication-process", "E2E Coupon");
  await openTool(page, "Microfabrication process…");
  const panel = page.getByRole("dialog", { name: "Microfabrication process", exact: true });
  await panel.getByRole("button", { name: "03 · Test coupon array" }).click();
  await expect(panel.getByRole("img", { name: "Coupon mask preview" })).toBeVisible({ timeout: 30_000 });
  await expect(panel.locator(".coupon-table tbody tr")).toHaveCount(9);
  await expect(panel).toContainText("GDS layer 1/0 comes from the process profile");
  await expect(panel.getByRole("button", { name: "Export review package", exact: true })).toBeDisabled();
  await panel.getByLabel("Coupon sheet resistance", { exact: true }).fill("2");
  await panel.getByLabel("Coupon sheet resistance source").fill("E2E teaching assumption only");
  await expect(panel.locator(".coupon-table tbody tr").first()).not.toContainText("—");   // estimate shown
  await panel.getByRole("button", { name: "Add device" }).click();
  await expect(panel.locator(".coupon-table tbody tr")).toHaveCount(10);
  await expect(panel.getByLabel("Device 10 ID")).toHaveValue("R10");
  await panel.getByRole("button", { name: "Save coupon", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Export review package", exact: true })).toBeEnabled({ timeout: 30_000 });
  await panel.getByRole("button", { name: "Export review package", exact: true }).click();
  await expect(panel).toContainText("Review package recorded");
  await panel.getByRole("button", { name: "Show in Results" }).click();
  const results = page.getByRole("complementary", { name: "Project results" });
  await expect(results).toContainText("coupon.gds");
  await expect(results).toContainText("measurements.csv");
  await expect(results.getByLabel("Search results")).toHaveValue("");
  await expect(results.getByLabel("Results run")).toHaveValue(/^microcoupon-/);
  await expect(results.locator(".result-run-navigation article")).toHaveCount(1);
});

test("beginner NAND labs run without a project: live gates, a failing exercise, export and reload", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await page.getByRole("button", { name: "New to logic? Build gates from NAND" }).click();
  const lab = page.getByRole("region", { name: "Learning workbench" });
  await expect(lab).toContainText("Learning only");
  await expect(lab.getByRole("heading", { name: "Start here: digital design" })).toBeVisible();
  await lab.getByLabel("0", { exact: true }).check();
  await lab.getByRole("button", { name: "Check prediction", exact: true }).click();
  await expect(lab.getByRole("status")).toContainText("Correct. Both inputs");
  await lab.getByRole("button", { name: "Start NAND explorer", exact: true }).click();
  await expect(lab.getByLabel("Output out")).toHaveText("?");   // first the prediction, then the answer
  await lab.getByRole("button", { name: "Show the answer", exact: true }).click();
  await expect(lab.getByLabel("Output out")).toHaveText("1");
  await lab.getByRole("button", { name: "Input a is 0" }).click();
  await lab.getByRole("button", { name: "Input b is 0" }).click();
  await expect(lab.getByLabel("Output out")).toHaveText("?");
  await lab.getByRole("button", { name: "Predict out 0", exact: true }).click();
  await lab.getByRole("button", { name: "Check my prediction", exact: true }).click();
  await expect(lab.getByLabel("Output out")).toHaveText("0");
  await expect(lab.getByRole("status")).toContainText("Your prediction matches your circuit");
  await lab.getByRole("button", { name: "Input a is 1" }).click();
  await expect(lab.getByRole("status")).toHaveCount(0);
  const wirePicker = lab.getByLabel("Inspect learning wire");
  const outputWire = await wirePicker.locator("option").allTextContents();
  await wirePicker.selectOption(outputWire.find(name => name.endsWith("/out"))!);
  await expect(lab.getByLabel("Selected wire connections")).toContainText("out=?");
  await lab.getByRole("button", { name: "Show the answer", exact: true }).click();
  await expect(lab.getByLabel("Selected wire connections")).toContainText("out=1");
  await expect(lab.getByLabel("Live NAND gate diagrams").getByRole("img")).toHaveCount(1);
  await page.screenshot({ path: "test-results/nand-immersive-experiment.png" });
  await lab.getByRole("button", { name: /^Turn a bit upside down/ }).click();
  const editor = lab.getByLabel("HDL source");
  const starter = await editor.inputValue();
  // A deliberately wrong circuit (out is always 1): the real engine must report the in=1 row.
  await editor.fill(starter.replace("PARTS:", "PARTS:\n    Nand(a=in, b=false, out=out);"));
  await expect(lab.locator(".learn-status")).toHaveText("Not passing yet");
  await expect(lab.locator(".learn-table h3")).toContainText("1 of 2 rows differ");
  const download = page.waitForEvent("download");
  await lab.getByRole("button", { name: "Export my work" }).click();
  const exported = JSON.parse(readFileSync(await (await download).path(), "utf-8"));
  expect(exported.kind).toBe("wafersmith-nand-learning");
  expect(exported.drafts.not).toContain("Nand(a=in, b=false, out=out);");
  await page.reload();
  await page.getByRole("button", { name: "New to logic? Build gates from NAND" }).click();
  await expect(lab.locator(".learn-status")).toHaveText("Not passing yet");
  await expect(lab.getByLabel("HDL source")).toHaveValue(/Nand\(a=in, b=false, out=out\);/);
  await lab.getByRole("button", { name: /^Official Web IDE/ }).click();
  await expect(lab).toContainText("All twelve projects");
  await expect(lab.locator("iframe")).toHaveCount(0);        // nothing loads from the internet unless asked
  await expect(lab.getByRole("link", { name: "Open the Web IDE in your browser" })).toHaveAttribute("href", "https://nand2tetris.github.io/web-ide/");
});

test("learning journey opens actual tools and explains missing project prerequisites", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "New to logic? Build gates from NAND" }).click();
  const lab = page.getByRole("region", { name: "Learning workbench" });
  await lab.getByRole("button", { name: "Learn the IDE", exact: true }).click();
  const lessons = lab.getByRole("navigation", { name: "Lessons about the IDE" });
  const strip = page.getByRole("region", { name: "Current lesson" });
  // A lesson that needs a project says so before it begins, and in the strip.
  await lessons.getByRole("button", { name: /^From RTL to a layout/ }).click();
  await expect(lab.getByRole("note").filter({ hasText: "Needs a project with an ASIC section" })).toBeVisible();
  await lab.getByRole("button", { name: "Start this lesson" }).click();
  await expect(lab).toHaveCount(0);
  await expect(strip).toContainText("This step needs a project with an ASIC section.");
  await expect(strip.getByRole("button", { name: "Show me" })).toHaveCount(0);
  await strip.getByRole("button", { name: "All lessons" }).click();
  await lessons.getByRole("button", { name: /^Make a project and edit a file/ }).click();
  await expect(lab).toContainText("not SystemVerilog");
  await page.screenshot({ path: "test-results/learn-the-ide.png" });
  await lab.getByRole("button", { name: "Start this lesson" }).click();
  await expect(lab).toHaveCount(0);
  await createProject(page, "counter", "E2E Learning bridge");
  await expect(strip.locator(".tour-state")).toHaveText("Done.");
  await openTool(page, "Learn: first gates from NAND…");
  await lab.getByRole("button", { name: "Learn the IDE", exact: true }).click();
  await lessons.getByRole("button", { name: /^Panels, stages and the next step/ }).click();
  await lab.getByRole("button", { name: "Start this lesson" }).click();
  while (!(await strip.locator(".tour-where").textContent())!.includes("Step 4 of")) await strip.getByRole("button", { name: /^(Skip step|Continue)$/ }).click();
  await strip.getByRole("button", { name: "Show me" }).click();
  await expect(page.getByRole("complementary", { name: "Project results" })).toBeVisible();
  await expect(strip.locator(".tour-state")).toHaveText("Done.");
});

test("workspace tools reveal existing tabs and source navigation returns to design", async ({ page }) => {
  await page.goto("/");
  await createProject(page, "counter", "E2E Workspace navigation");
  await openWorkflow(page, "Verify", "Characterization & signoff");
  await expect(panelOf(page, "characterization")).toBeVisible();
  // Cross-probe is a toggle in the strip of the viewer documents now: the command opens no panel and no tab.
  await openWorkflow(page, "Inspect", "Cross-probe");
  await expect(panelOf(page, "cross-probe")).toHaveCount(0);
  await expect(tabOf(page, "Cross-probe")).toHaveCount(0);
  await openWorkflow(page, "Verify", "Characterization & signoff");
  await expect(panelOf(page, "characterization")).toBeVisible();
  await goToPanel(page, "Editor");
  await expect(panelOf(page, "design")).toBeVisible();
});

test("no Windows strip: a tab, View > Panels and the palette each open a panel, and the editor closes without a ghost", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await createProject(page, "counter", "E2E Panel ways in");
  // P02: the permanent strip, its sentence and the Windows menu are gone (checked once the workspace is on screen, not before)
  await expect(page.locator(".tile-workspace .dv-tab").first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("group", { name: "Window and tile manager" })).toHaveCount(0);
  await expect(page.getByLabel("Select workspace window")).toHaveCount(0);
  for (const name of ["Focus", "Float", "Maximize", "Hide", "Restore", "Reset layout"]) await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0);
  await expect(page.getByText("Drag tabs to group or split")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Windows", exact: true })).toHaveCount(0);
  await page.screenshot({ path: "test-results/panel-strip-default.png" });

  // View > Panels lists every panel with a check that follows its state
  await openAppMenu(page, "Panels");
  await expect(page.getByRole("menuitemcheckbox")).toHaveCount(16);   // not Compare or Cross-probe (a Split right and a viewer toggle); Results and Setup and health are one each
  await expect(page.getByRole("menuitemcheckbox", { name: "Results", exact: true })).toHaveAttribute("aria-checked", "false");
  await closeAppMenu(page);

  // Three panels, each reached by View > Panels, closed from its panel menu, reached again by the palette, then by its tab
  const three = [["Results", "results"], ["Problems & run history", "problems"], ["Design suite", "suite"]] as const;
  for (const [title, id] of three) {
    await viewPanel(page, title);
    await expect(panelOf(page, id)).toBeVisible();
    await openAppMenu(page, "Panels");
    await expect(page.getByRole("menuitemcheckbox", { name: title, exact: true })).toHaveAttribute("aria-checked", "true");
    await closeAppMenu(page);
    await panelMenu(page, title, "Close");
    await expect(tabOf(page, title)).toHaveCount(0);
    await goToPanel(page, title);
    await expect(panelOf(page, id)).toBeVisible();
  }
  for (const [title, id] of three) {
    await tabOf(page, title).first().click();
    await expect(panelOf(page, id)).toBeVisible();
  }

  await tabOf(page, "Results").first().click();
  await page.screenshot({ path: "test-results/panel-strip-three.png" });

  // Expand: a double-click on a tab or Ctrl+M fills the workspace with that panel; Escape or Restore brings the rest back (the centre shows the document that was in front: Design suite is a document of the centre, the editor is behind it)
  await tabOf(page, "Results").first().dblclick();
  await expect(panelOf(page, "results")).toBeVisible();
  await expect(panelOf(page, "suite")).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(panelOf(page, "suite")).toBeVisible();
  await tabOf(page, "Results").first().click();
  await page.keyboard.press("Control+m");
  await expect(panelOf(page, "suite")).toBeHidden();
  await panelMenu(page, "Results", "Restore");
  await expect(panelOf(page, "suite")).toBeVisible();

  // P11: closing the editor's own tab leaves no ghost file tab, and an unrelated open does not bring the editor back
  const name = await openFileName(page);
  await expect(panelOf(page, "design")).toHaveCount(1);
  await expect(tabOf(page, name)).toHaveCount(1);
  await tabOf(page, name).first().click(); // the editor sits behind Design suite in the documents region: bring it forward, then close it
  await tabOf(page, name).first().locator(".dv-default-tab-action").click();
  await expect(panelOf(page, "design")).toHaveCount(0);
  await expect(tabOf(page, name)).toHaveCount(0);
  await viewPanel(page, "Run output");
  await expect(panelOf(page, "simulation")).toBeVisible();
  await expect(panelOf(page, "design")).toHaveCount(0);
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  await page.locator(".tile-content .tree-row").filter({ hasText: new RegExp("^" + escaped + "$") }).first().click();
  await expect(panelOf(page, "design")).toBeVisible();

  // Reset this layout: one item, nothing closed, and a default where the editor is wide and the tools are tabs of one group
  await viewPanel(page, "Setup and health");   // a right panel no preset puts in front, as Run review was
  await viewMenu(page, "Reset this layout");
  await expect(panelOf(page, "design")).toBeVisible();
  const box = await panelOf(page, "design").boundingBox();
  expect(box!.width).toBeGreaterThanOrEqual(360);
  const shown = await Promise.all(["suite", "setup"].map(id => panelOf(page, id).isVisible()));
  expect(shown.filter(Boolean)).toHaveLength(1);
  await expect(tabOf(page, "Design suite")).toHaveCount(1);
  await expect(tabOf(page, "Setup and health")).toHaveCount(1);
});

test("the top bar stays on screen at desktop and narrow widths, and the palette reaches what the workflow row reached", async ({ page }) => {
  await createProject(page, "counter", "Workspace UX");
  for (const width of [1440, 760]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(page.getByTestId("topbar")).toBeVisible();
    for (const id of ["app-menu", "stage-write", "stage-simulate", "stage-build", "stage-review", "topbar-search", "primary-run", "primary-more", "settings-button"]) {
      const box = await page.getByTestId(id).boundingBox();
      expect(box, `${id} at ${width}`).not.toBeNull();
      expect(box!.x, `${id} at ${width}`).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width, `${id} at ${width}`).toBeLessThanOrEqual(width);
    }
    await page.screenshot({ path: `test-results/workspace-ux-${width}.png` });
    await openWorkflow(page, "Inspect", "Results library");
    await expect(panelOf(page, "results")).toBeVisible();
    // The runtime item of the status bar stays on screen at both widths (it replaced the title bar's Runtime setup button).
    await expect(runtimeStatus(page)).toBeVisible();
    const status = await runtimeStatus(page).boundingBox();
    expect(status!.x + status!.width).toBeLessThanOrEqual(width);
  }
});

test("the palette keeps the workflow descriptions, and the gear opens the IDE settings", async ({ page }) => {
  await createProject(page, "counter", "Command integration");
  await page.getByTestId("topbar-search").click();
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await palette.getByLabel("Command", { exact: true }).fill("Project settings");
  const option = palette.getByRole("option").filter({ hasText: "Project settings" }).first();
  await expect(option).toContainText("Sources, constraints and build parameters");
  await option.click();
  await expect(page.getByRole("dialog", { name: "Project settings" })).toBeVisible();
  await page.getByRole("dialog", { name: "Project settings" }).getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const preferences = page.getByRole("dialog", { name: "IDE settings", exact: true });
  await expect(preferences.getByRole("heading", { name: "IDE settings", exact: true })).toBeVisible();
  await expect(preferences.getByLabel("Projects folder", { exact: true })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Project settings" })).toHaveCount(0);
});

test("project settings explain portable paths and protect invalid edits without browser popups", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await createProject(page, "counter", "Settings validation");
  await openWorkflow(page, "Design", "Project settings");
  const settings = page.getByRole("dialog", { name: "Project settings", exact: true });
  let browserDialogs = 0;
  page.on("dialog", dialog => { browserDialogs++; void dialog.dismiss(); });
  await settings.getByLabel("design.sources", { exact: true }).fill("../outside.sv");
  await expect(settings.getByLabel("design.sources", { exact: true })).toHaveAttribute("aria-invalid", "true");
  await expect(settings.getByRole("button", { name: "Validate & apply", exact: true })).toBeDisabled();
  await settings.getByRole("button", { name: "Close", exact: true }).click();
  await expect(settings.getByRole("button", { name: "Keep editing", exact: true })).toBeVisible();
  await settings.getByRole("button", { name: "Keep editing", exact: true }).click();
  await expect(settings.getByLabel("design.sources", { exact: true })).toHaveValue("../outside.sv");
  await page.screenshot({ path: "test-results/project-settings-validation.png" });
  await settings.getByRole("button", { name: "Close", exact: true }).click();
  await settings.getByRole("button", { name: "Discard changes", exact: true }).click();
  await expect(settings).toHaveCount(0);
  expect(browserDialogs).toBe(0);
});

test("learning entry is readable in every theme and works without a daemon connection", async ({ page }) => {
  await page.goto("/");
  const entry = page.getByRole("button", { name: "New to logic? Build gates from NAND", exact: true });
  const families = ["mint", "ocean", "violet", "paper", "rose", "graphite", "christmas"];
  const looks = [...["dark", "soft", "light"].flatMap(theme => families.map(palette => [theme, palette] as const)), ["contrast", "mint"] as const];
  for (const [theme, palette] of looks) {
    await page.evaluate(([mode, family]) => { document.documentElement.dataset.theme = mode; document.documentElement.dataset.palette = family; }, [theme, palette] as const);
    await expect(entry).toBeVisible(); await expect(entry).toBeEnabled();
    const ratio = await entry.evaluate(element => {
      const style = getComputedStyle(element);
      const luminance = (color: string) => {
        const channels = color.match(/[\d.]+/g)!.slice(0, 3).map(Number).map(value => {
          const x = value / 255; return x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4;
        });
        return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722;
      };
      const a = luminance(style.color), b = luminance(style.backgroundColor);
      return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
    });
    expect(ratio).toBeGreaterThanOrEqual(4.5);
    await page.screenshot({ path: `test-results/learning-entry-${theme}-${palette}.png` });
  }
  await page.context().setOffline(true);
  await entry.click();
  await expect(page.getByRole("region", { name: "Learning workbench" })).toBeVisible();
  const showMap = page.getByRole("button", { name: "Show course map", exact: true });
  if (await showMap.isVisible()) await showMap.click();
  await page.getByText("Go on elsewhere (official course)", { exact: true }).click();
  await page.getByRole("button", { name: /^3\. Memory/ }).click();
  await expect(page.getByRole("heading", { name: "Project 3: Memory", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Checkpoints", exact: true })).toBeVisible();
  await expect(page.getByText("Official tools required:", { exact: false })).toBeVisible();
  await page.screenshot({ path: "test-results/structured-course-module.png" });
  await page.context().setOffline(false);
});

test("on a narrow window the NAND course map starts collapsed and the lab is on the first screen", async ({ page }) => {
  await page.setViewportSize({ width: 750, height: 900 });
  await page.goto("/");
  await page.getByRole("button", { name: "New to logic? Build gates from NAND" }).click();
  const lab = page.getByRole("region", { name: "Learning workbench" });
  await expect(lab.getByRole("navigation", { name: "Course roadmap" })).toHaveCount(0);
  await lab.getByLabel("Go to lesson").selectOption("and");
  const editor = lab.getByLabel("HDL source");
  await expect(editor).toBeVisible();
  const box = await editor.boundingBox();
  expect(box && box.y < 900).toBe(true);                    // the editor starts within the first screen
  await page.screenshot({ path: "test-results/nand-learning-narrow.png" });
  await lab.getByRole("button", { name: "Show course map" }).click();
  await expect(lab.getByRole("navigation", { name: "Course roadmap" })).toBeVisible();
  await expect(lab.getByRole("button", { name: "Hide course map" })).toHaveAttribute("aria-expanded", "true");
  const map = await lab.getByRole("navigation", { name: "Course roadmap" }).boundingBox();
  expect(map && map.height <= 900 * 0.4 + 1).toBe(true);   // an open map scrolls instead of filling the screen
});

test("a narrow NAND learning tile inside a wide window lays out by its own width", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto("/");
  // Stand-in for a docked 600 px tile: the workbench's container is narrow, the window is wide.
  await page.addStyleTag({ content: ".learning-overlay { right: auto !important; width: 600px !important; }" });
  await page.getByRole("button", { name: "New to logic? Build gates from NAND" }).click();
  const lab = page.getByRole("region", { name: "Learning workbench" });
  await expect(lab.getByRole("navigation", { name: "Course roadmap" })).toHaveCount(0);   // collapsed by tile width
  await lab.getByRole("button", { name: "Start NAND explorer", exact: true }).click();
  const columns = await lab.locator(".learn-grid").evaluate(element => getComputedStyle(element).gridTemplateColumns.split(" ").length);
  expect(columns).toBe(1);                                                                // no 250 px + 300 px side columns
  const editor = await lab.getByLabel("HDL source").boundingBox();
  expect(editor && editor.width > 500).toBe(true);                                        // the editor gets the tile's width
  await lab.getByRole("button", { name: "Show course map" }).click();
  expect(await lab.locator(".learn-grid").evaluate(element => getComputedStyle(element).gridTemplateColumns.split(" ").length)).toBe(1);
});

test("W3c-A2: the digital run panel reopens the last recorded run and its waveform without running again", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const project = await createProject(page, "counter", "E2E Run Panel");
  const id = "sim-e2erun0001";
  const directory = join(project.root, ".wafersmith", "runs", id);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "wave.vcd"), "$timescale 1ns $end\n$scope module tb $end\n$var wire 1 ! clk $end\n$var wire 2 \" q [1:0] $end\n$upscope $end\n$enddefinitions $end\n#0\n0!\nb00 \"\n#5\n1!\nb01 \"\n#10\n0!\nb10 \"\n");
  writeFileSync(join(directory, "job.json"), JSON.stringify({ id, kind: "simulation", status: "succeeded", stage: "complete", progress: 1,
    projectRoot: project.root, projectName: "E2E Run Panel", createdAt: "2026-10-16T00:00:00Z", startedAt: "2026-10-16T00:00:00Z", completedAt: "2026-10-16T00:00:03Z",
    commands: [["verilator", "--binary"]], toolVersions: { verilator: "fixture" }, logs: ["fixture"],
    artifacts: [{ name: "wave.vcd", path: `.wafersmith/runs/${id}/wave.vcd`, mediaType: "application/vnd.vcd" }] }));
  await page.request.post("/api/v1/projects/open", { data: { descriptorPath: project.descriptorPath } });
  await page.reload();
  await goToPanel(page, "Run output");
  const panel = page.getByRole("region", { name: "Digital run output" });
  await expect(panel).toContainText(/Checking Verilator|Verilator ready|Verilator unavailable/);
  await expect(panel).not.toContainText("Verilator unavailable Checking runtime");
  const recorded = panel.getByRole("article", { name: "Last recorded run" });
  await expect(recorded).toBeVisible({ timeout: 30_000 });
  await recorded.getByRole("button", { name: "Open waveform (wave.vcd)" }).click();
  const waveform = page.getByRole("img", { name: /Simulation waveform, 2 signals over 10 ns/ });
  await expect(waveform).toBeVisible();
  await expect(page.getByRole("region", { name: "Waveform", exact: true })).toBeVisible();
  // W3b-1: the cursor starts at the first change after the initial dump (MRK-01) and the slider is the one focusable control (ACC-03).
  await expect(page.locator(".wave-cursor-bar")).toContainText("5 ns");
  await expect(page.locator(".wave-cursor-bar")).toContainText("q [1:0] = 0x1");
  await page.getByRole("slider", { name: "Cursor time" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator(".wave-cursor-bar")).toContainText("10 ns");
  await expect(page.locator(".wave-cursor-bar")).toContainText("q [1:0] = 0x2");
});

test("analog settings show units and refuse a value ngspice would misread", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await createProject(page, "rc-transient", "E2E Analog Settings");
  const settings = page.locator("details.analog-workbench");
  await settings.locator("summary").click();
  await expect(settings.locator("summary")).toContainText("Transient · 0 – ");
  const stop = settings.getByLabel("Stop");
  await stop.fill("20m");
  await expect(settings).toContainText("= 20 ms");
  await expect(settings).toContainText("unsaved changes");
  await stop.fill("20 ms");
  await expect(settings.getByRole("alert")).toContainText("is not a SPICE number");
  await expect(settings.getByRole("button", { name: "Save analysis settings" })).toBeDisabled();
  await settings.getByRole("button", { name: "Discard changes" }).click();
  await expect(settings).not.toContainText("unsaved changes");
});

test("cleanup: one Explorer, no second tab row, no phase text, and one runtime item in the status bar", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  // No project yet: no second Explorer, no runtime controls in the title bar, one runtime item and no phase text in the status bar.
  await expect(page.locator("aside.sidebar")).toHaveCount(0);
  await expect(page.getByTestId("topbar").getByText(/Runtime setup|Connected/i)).toHaveCount(0);
  const runtime = runtimeStatus(page);
  await expect(runtime).toHaveCount(1);
  await expect(runtime).toHaveAttribute("data-connection", "connected", { timeout: 30_000 });
  await expect(page.locator(".statusbar")).not.toContainText("Phase 0");
  await expect(page.locator(".statusbar")).not.toContainText("Runtime:");

  await createProject(page, "counter", "E2E Cleanup");
  await expect(page.locator("aside.sidebar")).toHaveCount(0);
  await expect(page.locator(".editor-tabs")).toHaveCount(0);
  await expect(panelOf(page, "explorer")).toHaveCount(1);
  await expect(panelOf(page, "design")).toBeVisible();
  const file = await openFileName(page);
  await expect(tabOf(page, file)).toHaveCount(1);
  await expect(activeTab(page, file)).toHaveCount(1);
  // Simulate and Save moved into the editor's strip; nothing was lost with the row.
  const tools = page.locator(".strip-tools");
  await expect(tools.getByRole("button", { name: "Simulate", exact: true })).toBeVisible();
  await expect(tools.getByRole("button", { name: "Save", exact: true })).toBeVisible();
  // Unsaved changes: the editor's tab carries a dot (the removed tab row showed one) until the file is saved.
  await panelOf(page, "explorer").locator(".tree-row").filter({ hasText: /^counter\.sv$/ }).click();
  const source = activeTab(page, "counter.sv");
  await expect(source).toHaveCount(1);
  await expect(source).not.toContainText("•");
  await expect(tools.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await expect(page.locator(".monaco-editor .view-lines").first()).toBeVisible({ timeout: 30_000 });
  await page.locator(".monaco-editor .view-lines").first().click();
  await page.keyboard.type("// edited ");
  await expect(source).toContainText("•");
  await expect(tools.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
  await tools.getByRole("button", { name: "Save", exact: true }).click();
  await expect(source).not.toContainText("•");
  await expect(tools.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  // The runtime item opens Setup and health (the readiness tile until the two merge).
  await runtime.click();
  await expect(panelOf(page, "setup")).toBeVisible();
});
