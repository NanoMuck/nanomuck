import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { nameProblems } from "./audit-checks";
import { runCommand } from "./support";

// The plus button of the Explorer and the (i) beside the fields, in the real window with a service of this test's own (no chip tools).

const repo = resolve(process.cwd(), "..");
const python = resolve(repo, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
// 8812: with the offset of a slot it never meets the main port of another slot (9100 + 40 per slot), as 8820 did.
const PORT = 8812 + Number(process.env.SB_E2E_PORT_OFFSET ?? 0);
const URL_ = `http://127.0.0.1:${PORT}`;
const top = mkdtempSync(join(tmpdir(), "sb-add-"));
const home = join(top, "home");
interface Project { root: string; descriptorPath: string }
let service: ChildProcess | undefined;

const portIsFree = () => new Promise<boolean>(done => {
  const probe = createConnection({ port: PORT, host: "127.0.0.1" });
  probe.once("connect", () => { probe.destroy(); done(false); });
  probe.once("error", () => done(true));
});

test.beforeAll(async () => {
  if (!(await portIsFree())) throw new Error(`Port ${PORT} is in use; these tests need it for a service of their own.`);
  mkdirSync(home);
  service = spawn(python, ["-m", "nanomuckd", "--port", String(PORT)], { cwd: repo, stdio: "ignore", windowsHide: true,
    env: { ...process.env, PYTHONPATH: "daemon", USERPROFILE: home, HOME: home, LOCALAPPDATA: join(top, "profile"), NANOMUCK_SETTINGS_DIR: join(top, "profile", "settings"),
      NANOMUCK_WSL_DISTRO: "NanoMuck-e2e-not-installed" } });
  await expect.poll(async () => { try { return (await fetch(`${URL_}/api/v1/health`)).ok; } catch { return false; } }, { timeout: 60_000 }).toBe(true);
});
test.afterAll(() => {
  try {
    // The venv launcher starts the real interpreter as a child: stop the whole tree.
    if (process.platform === "win32") execFileSync("taskkill", ["/PID", String(service!.pid), "/T", "/F"], { stdio: "ignore" });
    else service!.kill("SIGTERM");
  } catch { /* already gone */ }
  try { rmSync(top, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); } catch { /* a file of the stopped service can stay locked */ }
});
test.use({ baseURL: URL_ });


interface Project { root: string; descriptorPath: string }
async function open(page: Page, name: string, template: string): Promise<Project> {
  const parent = join(top, "made"); mkdirSync(parent, { recursive: true });
  const made = await page.request.post("/api/v1/projects", { data: { parentPath: parent, name, template } });
  expect(made.status(), await made.text()).toBe(201);
  const project = await made.json() as Project;
  await page.goto("/");
  await page.evaluate((path: string) => localStorage.setItem("nanomuck.lastProject", path), project.descriptorPath);
  await page.reload();
  await expect(page.getByRole("button", { name: "Add files" })).toBeVisible({ timeout: 30_000 });
  return project;
}
const dialog = (page: Page) => page.getByRole("dialog", { name: "Add files" });
const settings = (project: Project) => JSON.parse(readFileSync(project.descriptorPath, "utf8")) as { design?: { top: string; sources: string[]; testbenches: string[] }; simulation?: { top: string } };

test("the plus button makes a circuit and its testbench, and a file from this computer is copied", async ({ page }) => {
  const project = await open(page, "Plus", "counter"), before = settings(project).design!.sources;
  await page.getByRole("button", { name: "Add files" }).click();
  await dialog(page).getByLabel("File name", { exact: true }).fill("adder");
  await expect(dialog(page).getByRole("status")).toHaveText("Makes src/adder.sv");
  await page.keyboard.press("Enter");
  await expect(page.locator('.tree-row[title="src/adder.sv"]')).toBeVisible();
  expect(readFileSync(join(project.root, "src", "adder.sv"), "utf8")).toContain("module adder");
  expect(settings(project).design!.sources).toEqual([...before, "src/adder.sv"]);

  await page.getByRole("button", { name: "Add files" }).click();
  await dialog(page).getByLabel("Files from this PC").setInputFiles([
    { name: "table.hex", mimeType: "text/plain", buffer: Buffer.from("00\r\n01\r\n") }, { name: "adder_tb.sv", mimeType: "text/plain", buffer: Buffer.from("module adder_tb; endmodule\n") },
    { name: "chip.gds", mimeType: "application/octet-stream", buffer: Buffer.from([0, 6, 0, 2, 255, 254]) }, { name: "tools.zip", mimeType: "application/zip", buffer: Buffer.from([80, 75, 3, 4, 0]) }]);
  await expect(dialog(page).getByRole("alert")).toContainText("tools.zip is not a text file");
  await dialog(page).getByRole("button", { name: "Add 3 files" }).click();
  await expect(page.locator('.tree-row[title="table.hex"]')).toBeVisible();
  expect(readFileSync(join(project.root, "table.hex"), "utf8")).toBe("00\n01\n"); // a new text gets plain line ends: the Linux tools read it
  expect(settings(project).design!.testbenches).toContain("tb/adder_tb.sv");
  expect([...readFileSync(join(project.root, "layout", "chip.gds"))]).toEqual([0, 6, 0, 2, 255, 254]); // a layout goes in as it is
  expect(existsSync(join(project.root, "tools.zip"))).toBe(false);

  // Of three files one exists already: the two others go in, and the one that is there keeps its text.
  await page.getByRole("button", { name: "Add files" }).click();
  await dialog(page).getByLabel("Files from this PC").setInputFiles(["mul.v", "adder.sv", "div.v"].map(name => ({ name, mimeType: "text/plain", buffer: Buffer.from(`module ${name.split(".")[0]}; endmodule\n`) })));
  await expect(dialog(page).getByText("The project has a file with this name.")).toBeVisible();
  await dialog(page).getByRole("button", { name: "Add 2 files" }).click();
  await expect(page.locator('.tree-row[title="src/div.v"]')).toBeVisible();
  await expect(page.getByText("Added src/mul.v, src/div.v and listed in the project settings. Left out: adder.sv (The project has a file with this name.)")).toBeVisible();
  expect(readFileSync(join(project.root, "src", "adder.sv"), "utf8")).toContain("say here what this block does");

  // A second file with the same name is refused, and the one that is there stays.
  await runCommand(page, "Add files");
  await dialog(page).getByLabel("File name", { exact: true }).fill("ADDER.sv");
  await page.keyboard.press("Enter");
  await expect(dialog(page).getByRole("alert")).toContainText("has this file already");
});

test("every (i) of the forms says its sentence, and the names of the fields stay as they were", async ({ page }) => {
  await open(page, "Marks", "counter");
  for (const [title, name, field] of [["Add files", "Add files", "File name"], ["IDE settings", "IDE settings", "Theme"], ["Project settings", "Project settings", "design.top"]] as const) {
    await runCommand(page, title);
    const form = page.getByRole("dialog", { name });
    const marks = form.locator(".field-help-mark");
    await expect(marks.first()).toBeVisible();
    await expect(form.getByLabel(field, { exact: true })).toBeVisible();
    await marks.first().click();
    await expect(page.locator(".ui-pop-body")).toHaveText(/^[A-Z].+\.$/);
    await page.keyboard.press("Escape");
    expect((await nameProblems(page)).problems, title).toEqual([]);
    if (process.env.SB_E2E_PICTURES) await page.screenshot({ path: join(process.env.SB_E2E_PICTURES, `${name.replaceAll(" ", "-")}.png`) });
    await page.keyboard.press("Escape");
    await expect(form).toBeHidden();
  }
});

test("the cells to leave out are ticked in a list and kept in the project", async ({ page }) => {
  const project = await open(page, "Cells", "counter");
  // A finished build of its own: one slow NOR gate and a buffer on the paths (this service has no chip tools, so no library).
  const run = join(project.root, ".wafersmith", "runs", "asic-e2e", "design", "runs", "asic-e2e");
  mkdirSync(join(run, "55-openroad-stapostpnr", "max_tt_025C_1v80"), { recursive: true });
  mkdirSync(join(run, "53-odb-cellfrequencytables"), { recursive: true });
  writeFileSync(join(run, "55-openroad-stapostpnr", "max_tt_025C_1v80", "max.rpt"),
    "     1  0.01  0.30  0.912  3.10 v _101_/Y (sky130_fd_sc_hd__nor4_1)\n     2  0.01  0.10  0.250  2.18 ^ _99_/X (sky130_fd_sc_hd__buf_1)\n");
  writeFileSync(join(run, "55-openroad-stapostpnr", "state_out.json"), "{}"); // the mark of a step that came to its end
  writeFileSync(join(run, "53-odb-cellfrequencytables", "cell.rpt"), "│ sky130_fd_sc_hd__nor4_1 │ 3 │\n│ sky130_fd_sc_hd__buf_1 │ 12 │\n");

  await runCommand(page, "Project settings");
  const form = page.getByRole("dialog", { name: "Project settings" });
  await form.getByRole("checkbox", { name: "Set: Advanced LibreLane variables" }).check();
  await form.getByRole("button", { name: "Leave out cells…" }).click();
  const picker = page.getByRole("dialog", { name: "Leave out cells" });
  await expect(picker.getByRole("alert")).toBeVisible();
  await expect(picker.locator("tbody tr")).toHaveCount(2);
  await expect(picker.locator("tbody tr").first()).toContainText("0.91");
  await picker.getByLabel("Leave out nor4_1").check();
  await picker.getByLabel("Patterns", { exact: true }).fill("sky130_fd_sc_hd__dly*");
  await expect(picker.locator(".cell-picker-sum")).toContainText("1 cell and 1 pattern left out.");
  expect((await nameProblems(page)).problems).toEqual([]);
  if (process.env.SB_E2E_PICTURES) await page.screenshot({ path: join(process.env.SB_E2E_PICTURES, "Leave-out-cells.png") });
  await picker.getByRole("button", { name: "Use these" }).click();
  await expect(picker).toBeHidden();
  await expect(form.locator(".librelane-overrides")).toContainText("EXTRA_EXCLUDED_CELLS");
  await form.getByRole("button", { name: "Validate & apply" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Settings saved." })).toBeVisible();
  const saved = JSON.parse(readFileSync(project.descriptorPath, "utf8")) as { asic: { overrides: Record<string, unknown> } };
  expect(saved.asic.overrides.EXTRA_EXCLUDED_CELLS).toEqual(["sky130_fd_sc_hd__nor4_1", "sky130_fd_sc_hd__dly*"]);
});
