import { expect, test, type Page } from "@playwright/test";
import { runCommand } from "./support";

// The Runtime setup dialog at 1100 x 720, the smallest desktop window the app is checked at, in its three themes. The service
// is the real one of these tests; what it would say about this PC and about a setup is replaced, so nothing is asked of WSL and
// nothing is installed.

const GIB = 1024 ** 3;
const LONG_FOLDER = "C:\\Users\\ada\\AppData\\Local\\NanoMuck-Linux";
const THEMES = [["dark", "Dark theme"], ["light", "Light theme"], ["contrast", "High contrast theme"]] as const;
const record = (patch: object) => ({ platform: "windows", supported: true, wslInstalled: true, distributionInstalled: false, distributionName: "NanoMuck", installLocation: null, status: "not_started",
  progress: 0, detail: "Choose where NanoMuck should store its WSL2 virtual disk.", commands: [], logs: [], error: null, updatedAt: "2026-12-15T10:00:00Z", windowsRestarted: false, cause: null, startedAt: null, ...patch });
const check = (id: string, label: string, state: string, value: string, message: string, nextStep: string) => ({ id, label, state, value, message, nextStep });
const pc = {
  checkedAt: "2026-12-15T10:00:00Z", location: "D:\\NanoMuck\\wsl", suggestedLocation: LONG_FOLDER, alternativeLocation: "D:\\NanoMuck\\wsl", minimumFreeBytes: 20 * GIB, recommendedFreeBytes: 40 * GIB,
  minimumDerivation: "Measured on one machine.", canStart: false, summary: "Fix before installing: virtualization.",
  checks: [
    check("windows", "Windows version", "ok", "Windows 11 Home, build 26100, AMD64", "Windows 11 on a 64-bit PC is the system this release is tested on.", "Nothing to do."),
    check("virtualization", "Virtualization", "blocked", "off (the firmware reports it disabled and no hypervisor is running)", "Hardware virtualization is off, and WSL2 cannot start without it.",
      "Turn on Intel VT-x or AMD SVM in the firmware (BIOS/UEFI) settings and restart; in a virtual machine, enable nested virtualization. Then check again."),
    check("location", "Where the Linux disk goes", "ok", "D:\\NanoMuck\\wsl", "This folder can hold the Linux disk.", "Nothing to do."),
    check("disk", "Free disk space", "attention", "31 GB free", "Enough to install (20 GB needed), tight for big designs (40 GB recommended).", "Free up more space if you plan to build large chips."),
    check("memory", "Memory", "ok", "16 GB installed; WSL can use 8 GB (WSL's default of half the installed memory)", "Enough for the tutorial designs.", "Nothing to do."),
  ],
};
const longLine = `copying path '/nix/store/${"a1b2c3d4".repeat(40)}-openroad' from 'https://nix-cache.fossi-foundation.org'...`;
const STATES: Record<string, object> = {
  "before an installation": record({}),
  "while setup works": record({ status: "installing_toolchain", progress: 0.6, detail: "Downloading the LibreLane-pinned SKY130 PDK", logs: ["[nanomuck] Downloading the LibreLane-pinned SKY130 PDK", longLine], startedAt: "2026-12-15T09:00:00Z" }),
  "after a failure": record({ status: "failed", detail: "Runtime setup failed. Review the setup log and retry safely.", error: "Installing Nix with the FOSSi binary cache failed with exit code 6",
    cause: `Probably: the download server could not be reached. Check the internet connection, then choose Resume setup. The log says: "${longLine.slice(0, 200)}..."`, logs: Array.from({ length: 60 }, () => longLine) }),
};

/** What sticks out of the dialog, or out of the window, to the side. Runs in the page. */
const overflow = (page: Page) => page.getByRole("dialog", { name: "Runtime setup" }).evaluate(dialog => {
  const outer = dialog.getBoundingClientRect();
  const found = [...dialog.querySelectorAll<HTMLElement>("*")].filter(item => {
    const box = item.getBoundingClientRect();
    return box.width > 0 && (box.right > outer.right + 1 || box.left < outer.left - 1) && !item.closest(".runtime-plan, .runtime-log pre");
  }).map(item => `${item.tagName}.${item.className}`);
  if (outer.left < 0 || outer.top < 0 || outer.right > innerWidth || outer.bottom > innerHeight) found.push("the dialog itself");
  for (const item of dialog.querySelectorAll<HTMLElement>(".ui-modal-body, .runtime-setup, .runtime-body, .runtime-state, .runtime-checks")) {
    if (item.scrollWidth > item.clientWidth + 1) found.push(`${item.className} scrolls sideways`);
  }
  return found;
});

test("the Runtime setup dialog fits a 1100 x 720 window in every state and theme", async ({ page }, info) => {
  let state = STATES["before an installation"];
  let toolQuestions = 0;
  await page.route("**/api/v1/runtime/wsl", route => route.fulfill({ json: state }));
  await page.route("**/api/v1/readiness/preflight**", route => route.fulfill({ json: pc }));
  page.on("request", request => { if (new URL(request.url()).pathname === "/api/v1/tools") toolQuestions += 1; });
  await page.setViewportSize({ width: 1100, height: 720 });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Create project" })).toBeEnabled({ timeout: 30_000 });
  const dialog = page.getByRole("dialog", { name: "Runtime setup" });
  for (const [theme, title] of THEMES) {
    if ((await page.locator("html").getAttribute("data-theme")) !== theme) await runCommand(page, title, "View");
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    for (const [name, next] of Object.entries(STATES)) {
      state = next;
      const asked = toolQuestions;
      await runCommand(page, "Runtime setup", "Tools");
      await expect(dialog).toBeVisible();
      if (name === "before an installation") {
        await expect(dialog.getByLabel("WSL storage location")).toHaveValue("D:\\NanoMuck\\wsl");
        await expect(dialog).toContainText("Drive C: has too little free space");
        await expect(dialog).toContainText("needs at least 20 GB free on that drive (40 GB recommended)");
        await expect(dialog.getByRole("button", { name: "Install runtime" })).toHaveAttribute("aria-disabled", "true");
        // The plan is beside the button that carries it out, also before the dialog is scrolled.
        for (const button of ["Review plan", "Install runtime"]) await expect(dialog.getByRole("button", { name: button })).toBeInViewport({ ratio: 1 });
        // No label of the kit's buttons is cut at its lower edge.
        expect(await dialog.locator(".ui-btn-label").evaluateAll(labels => labels.filter(label => label.scrollHeight > label.clientHeight).map(label => label.textContent))).toEqual([]);
        await dialog.getByLabel("Install anyway").check();
        await expect(dialog.getByRole("button", { name: "Install runtime" })).not.toHaveAttribute("aria-disabled", "true");    // never clicked here
      } else if (name === "while setup works") {
        await expect(dialog).toContainText("Last line of the log: copying path");
        await page.waitForTimeout(2_500);                                          // one more look at the record
        expect(toolQuestions, "the tools are not asked while setup works").toBe(asked);
      } else {
        await expect(dialog).toContainText("Probably: the download server could not be reached");
        await expect(dialog.locator(".runtime-log pre")).toBeVisible();
      }
      expect(await overflow(page), `${name}, ${theme}`).toEqual([]);
      await page.screenshot({ path: info.outputPath(`${theme}-${name.replaceAll(" ", "-")}.png`) });
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
    }
  }
});
