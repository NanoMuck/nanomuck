import { chooseExample } from "./start-card";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { openWorkflow } from "./support";

// The quantised inference lab in the real UI against a real daemon: no mocks. Most of this file needs no EDA
// tool (a parameter change is only a write to the project file), so CI runs it as it is. The one test that
// runs the reference script, Verilator and Yosys is skipped automatically when the daemon reports no runtime.

interface Created { root: string; descriptorPath: string }

async function createProject(page: Page, template: string, name: string): Promise<Created> {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Create project" })).toBeEnabled({ timeout: 30_000 });
  await chooseExample(page, template);
  await page.getByLabel("Project name").fill(name);
  await page.locator(".path-input input").fill(mkdtempSync(join(tmpdir(), "sb-e2e-lab-")));
  const response = page.waitForResponse(response => response.url().endsWith("/api/v1/projects") && response.request().method() === "POST");
  await page.getByRole("button", { name: "Create project" }).click();
  return await (await response).json() as Created;
}

async function openLab(page: Page) {
  await openWorkflow(page, "Design", "Quantised inference lab");
  // The dock group around the tile carries the same region name: pick the panel itself.
  const panel = page.locator("section.il-panel");
  await expect(panel).toBeVisible();
  return panel;
}

const projectFile = (project: Created) => JSON.parse(readFileSync(project.descriptorPath, "utf-8")) as { description?: string; design: { top: string; defines?: Record<string, string> }; simulation: { top: string } };
const param = (panel: ReturnType<Page["locator"]>, name: string) => panel.locator(`[data-param="${name}"]`);

/** A lab descriptor for the counter template's own files: the lab only writes defines, top and bench, so no tool is needed. */
const COUNTER_LAB = {
  schemaVersion: 1,
  title: "E2E lab",
  parameters: [
    { id: "SB_WIDTH", label: "Width", type: "int", unit: "bits", min: 2, max: 16, default: 8, description: "Counter width." },
    { id: "SB_MODE", label: "Mode", type: "int", min: 0, max: 2, default: 1, choices: [0, 1, 2], description: "0 count, 1 hold, 2 reset." },
  ],
  rules: [{ id: "mode-below-width", expr: "SB_MODE < SB_WIDTH", message: "Mode ({SB_MODE}) must stay below the width ({SB_WIDTH})." }],
  stages: [{ id: "counter", label: "Counter", description: "The starter counter.", top: "counter", testbench: "counter_tb", files: ["src/counter.sv", "tb/counter_tb.sv"] }],
};

/** The same lab with a script that writes the reference report, so the lab offers step 1 (the script is never run by the tests below). */
const SCRIPTED_LAB = {
  ...COUNTER_LAB,
  scripts: [{ id: "vectors", label: "Generate vectors", path: "ref/vectors.py", args: ["--quiet"], timeoutSeconds: 30, outputs: ["generated/report.json"] }],
  reference: { report: "generated/report.json" },
};

async function createCounterLab(page: Page, lab: object = COUNTER_LAB, files: Record<string, string> = {}): Promise<Created> {
  const project = await createProject(page, "counter", "E2E Lab");
  mkdirSync(join(project.root, "ai"), { recursive: true });
  writeFileSync(join(project.root, "ai", "inference-lab.json"), JSON.stringify(lab, null, 2) + "\n");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(project.root, path, ".."), { recursive: true });
    writeFileSync(join(project.root, path), text);
  }
  // The page opened the project before the descriptor existed: open it again so the lab sees the file.
  await page.request.post("/api/v1/projects/open", { data: { descriptorPath: project.descriptorPath } });
  await page.reload();
  await expect(page.getByTestId("project-switcher")).toContainText("E2E Lab", { timeout: 30_000 });
  return project;
}

async function runtimeAvailable(request: APIRequestContext): Promise<{ available: boolean; detail: string }> {
  const health = await (await request.get("/api/v1/health")).json() as { runtime?: { status?: string; detail?: string } };
  return { available: health.runtime?.status === "available", detail: health.runtime?.detail ?? "the daemon reported no runtime" };
}

test("editing a parameter and applying it writes the project file, and a reload shows it again", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 1000 });
  const project = await createCounterLab(page);
  const panel = await openLab(page);
  await expect(panel).toBeVisible(); // the dock tab is the heading; the panel has no title row of its own
  await expect(panel.getByRole("heading", { name: "Inference lab" })).toHaveCount(0);
  await expect(panel.getByRole("radio", { name: "Counter" })).toBeChecked();
  await expect(param(panel, "SB_WIDTH")).toHaveValue("8");
  await expect(panel.getByText("The project matches these values.")).toBeVisible();

  // Nothing is written until Apply, and an invalid value cannot be applied.
  await param(panel, "SB_WIDTH").fill("17");
  await expect(panel.locator("#il-param-SB_WIDTH-error")).toHaveText("Width must be at most 16 bits.");
  await expect(panel.getByRole("button", { name: "Apply to project" })).toBeDisabled();
  await param(panel, "SB_MODE").selectOption("2");
  await param(panel, "SB_WIDTH").fill("2");
  await expect(panel.getByRole("alert").filter({ hasText: "Mode (2) must stay below the width (2)." })).toBeVisible();     // the descriptor's rule
  await expect(panel.getByRole("button", { name: "Apply to project" })).toBeDisabled();
  expect(projectFile(project).design.defines ?? {}).toEqual({});

  await param(panel, "SB_WIDTH").fill("12");
  await expect(panel.getByRole("button", { name: "Apply to project" })).toBeEnabled();
  const applied = page.waitForResponse(response => response.url().endsWith("/api/v1/inference/apply") && response.request().method() === "POST");
  await panel.getByRole("button", { name: "Apply to project" }).click();
  expect((await applied).status()).toBe(200);
  await expect(panel.getByText("Applied Counter to the project")).toBeVisible({ timeout: 20_000 });

  const saved = projectFile(project);
  expect(saved.design.defines).toEqual({ SB_WIDTH: "12", SB_MODE: "2" });          // every parameter of the stage is written, so the file shows what runs
  expect(saved.design.top).toBe("counter");
  expect(saved.simulation.top).toBe("counter_tb");

  await page.reload();
  await expect(page.getByTestId("project-switcher")).toContainText("E2E Lab", { timeout: 30_000 });
  const reopened = await openLab(page);
  await expect(param(reopened, "SB_WIDTH")).toHaveValue("12");
  await expect(param(reopened, "SB_MODE")).toHaveValue("2");
  await expect(reopened.getByText("The project matches these values.")).toBeVisible();
});

test("a project file edited elsewhere is not overwritten: the lab reloads it and applies on the second try", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 1000 });
  const project = await createCounterLab(page);
  const panel = await openLab(page);
  await param(panel, "SB_WIDTH").fill("10");

  // Someone edits the project file on disk after the IDE read it.
  const edited = projectFile(project);
  edited.description = "Edited by a colleague";
  writeFileSync(project.descriptorPath, JSON.stringify(edited, null, 2) + "\n");

  await panel.getByRole("button", { name: "Apply to project" }).click();
  await expect(panel.getByRole("alert").filter({ hasText: "Project settings changed on disk" })).toBeVisible({ timeout: 20_000 });      // after the host reopened the file
  await expect(panel.getByRole("alert").filter({ hasText: "The lab reloaded the project from disk" })).toBeVisible();
  expect(projectFile(project)).toMatchObject({ description: "Edited by a colleague" });
  expect(projectFile(project).design.defines).toBeUndefined();                       // nothing of the lab's was written

  // The typed value is kept; the second Apply is made against the file as it is now, and keeps the colleague's edit.
  await expect(param(panel, "SB_WIDTH")).toHaveValue("10");
  await panel.getByRole("button", { name: "Apply to project" }).click();
  await expect(panel.getByText("Applied Counter to the project")).toBeVisible({ timeout: 20_000 });
  const saved = projectFile(project);
  expect(saved.description).toBe("Edited by a colleague");
  expect(saved.design.defines).toEqual({ SB_WIDTH: "10", SB_MODE: "1" });
});

test("shows nothing verified or estimated for a project that has run nothing", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 1000 });
  await createCounterLab(page);
  const panel = await openLab(page);
  const table = panel.getByRole("article", { name: "Verified, estimated and not performed" });
  await expect(table).toContainText("Not run");
  await expect(table).toContainText("Not performed");
  await expect(panel.locator('[data-verdict="verified"]')).toHaveCount(0);            // no green without a recorded run
  await expect(panel.locator(".il-tone-ok")).toHaveCount(0);
  await expect(panel.getByText("Nothing here is tapeout-readiness certification.")).toBeVisible();
});

test("asks before running a project script and starts nothing when the answer is no", async ({ page, request }) => {
  const runtime = await runtimeAvailable(request);
  test.skip(!runtime.available, `no EDA runtime: ${runtime.detail} (the run buttons stay disabled without one)`);
  await page.setViewportSize({ width: 1500, height: 1000 });
  const project = await createCounterLab(page, SCRIPTED_LAB, { "ref/vectors.py": "print('would run')\n" });
  const started: string[] = [];
  page.on("request", seen => { if (seen.url().includes("/api/v1/scripts/run")) started.push(seen.url()); });
  const panel = await openLab(page);
  await panel.getByRole("button", { name: "Run step 1: Generate reference and vectors" }).click();
  const dialog = panel.getByRole("alertdialog");
  await expect(dialog).toContainText("Run a Python script from this project?");
  await expect(dialog).toContainText("ref/vectors.py with --quiet (at most 30 s)");
  await expect(dialog).toContainText("with your permissions");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await page.keyboard.press("Tab");                                                  // nothing was queued behind the question
  expect(started).toEqual([]);
  expect(existsSync(join(project.root, ".wafersmith", "runs"))).toBe(false);       // no job of any kind was created
});

/** What a lab bench prints after its PASS line (docs/INFERENCE_LAB.md): the counter bench stands in for the accelerator bench. */
const BENCH_RESULT = String.raw`    $display("SB_RESULT {\"bench\":\"counter_tb\",\"vectors\":260,\"mismatches\":0,\"cycles_per_inference\":1,\"load_cycles\":0,\"total_cycles\":260,\"ovf\":1,\"sat\":0,\"params\":{\"SB_WIDTH\":8,\"SB_MODE\":1}}");`;
/** A reference script in the lab's contract: python3 -I -B, standard library only, parameters from the project file, one report with no timestamps. */
const REFERENCE_SCRIPT = `import glob
import json
import os

project = json.load(open(glob.glob("*.sbproj")[0], encoding="utf-8"))
defines = (project.get("design") or {}).get("defines") or {}
params = {"SB_WIDTH": int(defines.get("SB_WIDTH", 8)), "SB_MODE": int(defines.get("SB_MODE", 1))}
report = {
    "tool": "e2e", "script": "ref/vectors.py", "stage": "counter", "images": 24, "params": params, "vectors": 260,
    "accuracy": {"dataset": "float baseline and quantised model on this 24-image synthetic set; no claim is made for any other data",
                 "float": {"correct": 23, "total": 24}, "quantised": {"correct": 22, "total": 24}},
    "predicted": {"cyclesPerInference": 1, "loadCycles": 0, "totalCycles": 260, "formula": "one cycle per count"},
    "files": {},
}
os.makedirs("generated", exist_ok=True)
with open("generated/report.json", "w", encoding="utf-8", newline="\\n") as handle:
    json.dump(report, handle, indent=2)
    handle.write("\\n")
print("report written for", params)
`;

test("runs a project script, the simulation and the three Yosys estimates through the real daemon (needs the EDA runtime)", async ({ page, request }) => {
  test.setTimeout(420_000);
  const runtime = await runtimeAvailable(request);
  test.skip(!runtime.available, `no EDA runtime: ${runtime.detail}`);
  await page.setViewportSize({ width: 1500, height: 1200 });
  const project = await createCounterLab(page, SCRIPTED_LAB, { "ref/vectors.py": REFERENCE_SCRIPT });
  const bench = join(project.root, "tb", "counter_tb.sv");
  writeFileSync(bench, readFileSync(bench, "utf-8").replace("$finish;", `${BENCH_RESULT}\n    $finish;`));
  const panel = await openLab(page);

  // Nothing is recorded yet: nothing is green.
  await expect(panel.locator('[data-step="reference"] .il-badge')).toHaveText("Not run");
  await expect(panel.locator('[data-step="simulate"] .il-badge')).toHaveText("Not run");
  await expect(panel.locator('[data-verdict="verified"]')).toHaveCount(0);

  await panel.getByRole("button", { name: "Run steps 1 to 3 in order" }).click();
  await panel.getByRole("alertdialog").getByRole("button", { name: "Run the script" }).click();
  await expect(panel.locator('[data-step="reference"] .il-badge')).toHaveText("Generated", { timeout: 120_000 });
  expect(JSON.parse(readFileSync(join(project.root, "generated", "report.json"), "utf-8")).params).toEqual({ SB_WIDTH: 8, SB_MODE: 1 });
  await expect(panel.locator('[data-step="simulate"] .il-badge')).toHaveText("Verified bit-exact", { timeout: 240_000 });
  for (const target of ["generic", "ice40", "xc7"]) {
    await expect(panel.locator(`[data-step="estimates"] [data-target="${target}"] .il-badge`)).toHaveText("Estimate", { timeout: 240_000 });
  }

  // What the daemon recorded, as the panel shows it.
  const result = panel.getByRole("article", { name: "Bit-exact result" });
  await expect(result).toContainText("Verified bit-exact");
  await expect(result.locator(".il-facts")).toContainText("Vectors260");
  await expect(result.locator(".il-facts")).toContainText("Mismatches0");
  await expect(result).toContainText("Verilator");
  await expect(panel.getByRole("article", { name: "Cycles" })).toContainText("Match");
  await expect(panel.getByRole("article", { name: "Accuracy" })).toContainText("22 of 24 (91.7%)");
  await expect(panel.getByRole("article", { name: "Accuracy" })).toContainText("on this 24-image synthetic set");
  const estimates = panel.getByRole("article", { name: "Resource estimates" });
  for (const target of ["generic", "ice40", "xc7"]) await expect(estimates.locator(`tr[data-target="${target}"]`)).toContainText("Estimate");
  await estimates.locator('tr[data-target="ice40"] button.il-pop-trigger').click();
  const provenance = estimates.locator('tr[data-target="ice40"] [role="dialog"]');
  await expect(provenance).toContainText("Yosys");
  await expect(provenance).toContainText("synth_ice40");                              // the exact script Yosys ran
  await expect(provenance).toContainText("src/counter.sv");                           // an input, with its hash
  await expect(provenance).toContainText("no placement");                             // what the number does not cover
  await page.keyboard.press("Escape");

  // The claims table: simulation verified, Yosys estimates, nothing said about the ASIC flow or an FPGA flow that did not run.
  const claims = panel.getByRole("article", { name: "Verified, estimated and not performed" });
  await expect(claims.locator('[data-row="simulation"]')).toContainText("Verified bit-exact");
  await expect(claims.locator('[data-row="resource-xc7"]')).toContainText("Estimate");
  await expect(claims.locator('[data-row="asic"]')).toContainText("Not run");
  await expect(claims.locator('[data-row="fpga"]')).toContainText("Not performed");

  // Changing a parameter marks the recorded results stale instead of leaving them green.
  await param(panel, "SB_WIDTH").fill("12");
  await panel.getByRole("button", { name: "Apply to project" }).click();
  await expect(panel.getByText("Applied Counter to the project")).toBeVisible({ timeout: 20_000 });
  await expect(panel.locator('[data-step="simulate"] .il-badge')).toHaveText("Stale");
  await expect(result.locator(".il-badge")).toHaveText("Stale");
  await expect(panel.locator('[data-verdict="verified"]')).toHaveCount(0);
});

test("exports the FPGA handoff ZIP and says what it is not", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 1000 });
  const project = await createCounterLab(page);
  const panel = await openLab(page);
  const exported = page.waitForResponse(response => response.url().endsWith("/api/v1/projects/handoff") && response.request().method() === "POST");
  await panel.getByRole("button", { name: "Run step 5: Export FPGA handoff ZIP" }).click();
  const result = await (await exported).json() as { path: string; sha256: string; readyForTapeout: boolean };
  expect(result.readyForTapeout).toBe(false);
  expect(existsSync(join(project.root, result.path))).toBe(true);                    // the ZIP is on disk, in the project
  const step = panel.locator('[data-step="handoff"]');
  await expect(step).toContainText("Written to", { timeout: 20_000 });
  await expect(step).toContainText(result.sha256.slice(0, 12));
  await expect(step.locator(".il-badge")).toHaveText("Exported");
  await expect(step).toContainText("not a place-and-route result, not a foundry package and not tapeout readiness");
});

test("a project without a lab opens the panel, which says how to get one", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 1000 });
  await createProject(page, "counter", "No Lab");
  await page.getByTestId("topbar-search").click();
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await palette.getByLabel("Command", { exact: true }).fill("Quantised inference lab");
  const offer = palette.getByRole("option").filter({ hasText: "Quantised inference lab" }).first();
  await offer.click();
  const panel = page.locator("section.il-panel");
  await expect(panel).toContainText("This project has no inference lab yet.");
  await expect(panel).toContainText("ai/inference-lab.json");
  await expect(panel.getByRole("button", { name: "Show the samples" })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Read how to add one" })).toBeVisible();
});

test("the Portable inference MAC template opens in the lab and persists a parameter of the accelerator stage", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 1000 });
  const project = await createProject(page, "inference-mac", "E2E Inference");
  test.skip(!existsSync(join(project.root, "ai", "inference-lab.json")), "this checkout's Portable inference MAC template has no ai/inference-lab.json yet");
  await page.reload();
  await expect(page.getByTestId("project-switcher")).toContainText("E2E Inference", { timeout: 30_000 });
  const panel = await openLab(page);

  // The original lesson stays the first stage, and the unchanged project starts on it.
  const stages = panel.getByRole("radiogroup").getByRole("radio");
  await expect(stages).toHaveCount(3);                       // web-first: waits for the three stages instead of counting once
  await expect(stages.first()).toBeChecked();

  // Move to the last stage (the matrix-vector accelerator) and change its shift.
  await stages.last().check();
  const shift = param(panel, "SB_SHIFT");
  await expect(shift).toBeVisible();
  const before = await shift.inputValue();
  const next = String(Number(before) === 5 ? 4 : 5);
  await shift.fill(next);
  const applied = page.waitForResponse(response => response.url().endsWith("/api/v1/inference/apply") && response.request().method() === "POST");
  await panel.getByRole("button", { name: "Apply to project" }).click();
  expect((await applied).status()).toBe(200);
  await expect(panel.getByText(/^Applied .* to the project/)).toBeVisible({ timeout: 20_000 });

  const lab = await (await page.request.get(`/api/v1/inference/lab?descriptorPath=${encodeURIComponent(project.descriptorPath)}`)).json() as { descriptor: { stages: { id: string; top: string; testbench: string }[] } };
  const last = lab.descriptor.stages.at(-1)!;
  const saved = projectFile(project);
  expect(saved.design.defines?.SB_SHIFT).toBe(next);
  expect(saved.design.top).toBe(last.top);
  expect(saved.simulation.top).toBe(last.testbench);

  await page.reload();
  await expect(page.getByTestId("project-switcher")).toContainText("E2E Inference", { timeout: 30_000 });
  const reopened = await openLab(page);
  await expect(reopened.getByRole("radiogroup").getByRole("radio").last()).toBeChecked();
  await expect(param(reopened, "SB_SHIFT")).toHaveValue(next);
});

test("runs the reference script, the simulation and the Yosys estimates on the shipped example (needs the EDA runtime)", async ({ page, request }) => {
  test.setTimeout(420_000);
  const runtime = await runtimeAvailable(request);
  test.skip(!runtime.available, `no EDA runtime: ${runtime.detail}`);
  await page.setViewportSize({ width: 1500, height: 1000 });
  const project = await createProject(page, "inference-mac", "E2E Inference Run");
  test.skip(!existsSync(join(project.root, "ai", "inference-lab.json")), "this checkout's Portable inference MAC template has no ai/inference-lab.json yet");
  await page.reload();
  await expect(page.getByTestId("project-switcher")).toContainText("E2E Inference Run", { timeout: 30_000 });
  const panel = await openLab(page);

  await panel.getByRole("radiogroup").getByRole("radio").last().check();
  await panel.getByRole("button", { name: "Apply to project" }).click();
  await expect(panel.getByText(/^Applied .* to the project/)).toBeVisible({ timeout: 20_000 });
  await expect(panel.locator('[data-step="simulate"] .il-badge')).toHaveText("Not run");       // nothing recorded yet for these parameters

  await panel.getByRole("button", { name: "Run steps 1 to 3 in order" }).click();
  await panel.getByRole("alertdialog").getByRole("button", { name: "Run the script" }).click();       // the lab asks before it runs a project script
  await expect(panel.locator('[data-step="reference"] .il-badge')).toHaveText("Generated", { timeout: 120_000 });
  await expect(panel.locator('[data-step="simulate"] .il-badge')).toHaveText("Verified bit-exact", { timeout: 240_000 });
  for (const target of ["generic", "ice40", "xc7"]) {
    await expect(panel.locator(`[data-step="estimates"] [data-target="${target}"] .il-badge`)).toHaveText("Estimate", { timeout: 240_000 });
  }
  const result = panel.getByRole("article", { name: "Bit-exact result" });
  await expect(result).toContainText("Verified bit-exact");
  await expect(result.locator(".il-facts")).toContainText("Mismatches0");
  await expect(panel.getByRole("article", { name: "Accuracy" })).toContainText("Accuracy on 24 images");
  // The ASIC build and the FPGA tools were not run: the table says so.
  const claims = panel.getByRole("article", { name: "Verified, estimated and not performed" });
  await expect(claims.locator('[data-row="asic"]')).toContainText("Not run");
  await expect(claims.locator('[data-row="fpga"]')).toContainText("Not performed");
});
