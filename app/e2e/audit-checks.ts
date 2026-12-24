import { expect, type Locator, type Page } from "@playwright/test";
import { BOTTOM, DEFERRED, EXEMPT, longBlocks, MAX_VISIBLE_WORDS, measure, MINIMUM, paneCap, RIGHT } from "./measure";

// The rules e2e/audit.spec.ts applies to a state of the built UI. Each returns the problems it found as one line each,
// and a count of what it looked at, so that a rule that looked at nothing is visible in the log.

/**
 * Editors and report viewers show files as written. The 12-word guard of e2e/prose.spec.ts leaves out every output
 * document; here only one that holds a text editor (a report, the evidence of a failure) is left out, so the sentences of a
 * layout or waveform viewer count.
 */
export const AS_WRITTEN = EXEMPT.replace('[data-workspace-panel^="output:"]', '[data-workspace-panel^="output:"]:has(.monaco-editor)');

/** Third-party widgets that draw their own text and controls: the editor and the terminal. */
export const FOREIGN = ".monaco-editor, .xterm";

// ------------------------------------------------------------------------------------ one screen

/** Section 1 on what the browser drew: no sideways overflow, one group per region, no pane under its minimum. */
async function layoutProblems(page: Page, width: number) {
  const measured = await measure(page);
  const problems: string[] = [];
  const panes = measured.groups.filter(group => !group.rail && group.w > 40 && group.h > 40);
  const where = (group: { region: string; w: number; h: number }) => `${group.region} pane ${group.w}x${group.h}`;
  if (measured.scrollWidth > measured.innerWidth) problems.push(`the page scrolls sideways at width ${width}`);
  if (!panes.length || panes.length > paneCap(width)) problems.push(`${panes.length} panes at width ${width} (1 to ${paneCap(width)})`);
  for (const region of ["left", "right", "bottom"] as const)
    if (measured.groups.filter(group => group.region === region).length > 1) problems.push(`two groups in the ${region} region`);
  if (measured.groups.filter(group => group.region === "centre").length > 2) problems.push("more than two document columns");
  for (const pane of panes) {
    if (pane.region === "left" && pane.w < MINIMUM.left - 1) problems.push(`under the 200 px minimum: ${where(pane)}`);
    if (pane.region === "right" && pane.w < MINIMUM.right - 1) problems.push(`under the 320 px minimum: ${where(pane)}`);
    if (pane.region === "bottom" && pane.h < MINIMUM.bottom - 1) problems.push(`under the 120 px minimum: ${where(pane)}`);
    if (pane.region === "centre" && (pane.w < MINIMUM.centre - 1 || pane.h < 240 - 1)) problems.push(`under 360x240: ${where(pane)}`);
  }
  for (const group of measured.groups)
    if (group.right > measured.workspace.right + 1 || group.bottom > measured.workspace.bottom + 1) problems.push(`outside the workspace: ${group.tabs[0]}`);
  if (measured.tabWidths.some(tab => tab < 95)) problems.push("a tab is narrower than 96 px");
  if (measured.stripHeights.some(height => height !== 32)) problems.push(`a tab strip is not 32 px: ${measured.stripHeights.join(",")}`);
  problems.push(...await page.evaluate(sidewaysProblems, `${FOREIGN}, ${AS_WRITTEN}, .dv-tabs-container, .dv-scrollable`));
  const layout = `groups [${measured.groups.map(group => `${group.region}${group.rail ? " rail" : ""} ${group.w}x${group.h}`).join(", ")}]`;
  return { problems, panes: panes.length, groups: measured.groups.length, rails: measured.groups.filter(group => group.rail).length, layout };
}

/** Runs in the page: panel bodies and shell rows that scroll sideways, and controls cut off by their panel or the window. */
export function sidewaysProblems(exempt: string): string[] {
  const out: string[] = [];
  const seen = (element: Element) => {
    const box = element.getBoundingClientRect();
    return box.width > 1 && box.height > 1 && (element.checkVisibility?.({ visibilityProperty: true }) ?? true);
  };
  const name = (element: Element) => {
    const panel = element.closest("[data-workspace-panel]")?.getAttribute("data-workspace-panel") ?? element.closest("header, footer")?.className ?? "shell";
    const own = typeof element.className === "string" ? element.className.split(" ")[0] : "";
    return `${panel} <${element.tagName.toLowerCase()}${own ? `.${own}` : ""}>`;
  };
  for (const element of Array.from(document.querySelectorAll<HTMLElement>("header.topbar *, footer.statusbar *, .tile-workspace [data-workspace-panel], .tile-workspace [data-workspace-panel] *"))) {
    if (element.closest(exempt) || !seen(element)) continue;
    const style = getComputedStyle(element);
    if (/(auto|scroll)/.test(style.overflowX) && element.scrollWidth > element.clientWidth + 1)
      out.push(`scrolls sideways: ${name(element)} (${element.scrollWidth} px in ${element.clientWidth})`);
    if (!element.matches("button, input, select, textarea, a[href]")) continue;
    const box = element.getBoundingClientRect();
    let limit = window.innerWidth;
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      const overflow = getComputedStyle(parent).overflowX;
      if (/(auto|scroll)/.test(overflow)) { limit = Number.POSITIVE_INFINITY; break; } // reachable by scrolling, reported above
      if (overflow !== "visible") limit = Math.min(limit, parent.getBoundingClientRect().right);
    }
    if (box.right > limit + 1) out.push(`cut off at the right edge: ${name(element)} "${(element.textContent || element.getAttribute("aria-label") || "").trim().slice(0, 40)}"`);
  }
  return out;
}

/**
 * Runs in the page: "colour never alone". Everything painted in a status colour (text, fill, border, ::before or ::after)
 * needs a word in its row or chip, or an icon shape with a name; a small plain dot needs a status word beside it. The kit
 * chips and the stage marks are also checked for their own contract: one icon shape per status, and the word on screen
 * or as the name.
 */
export function statusProblems(foreign: string): { problems: string[]; seen: number } {
  const root = getComputedStyle(document.documentElement);
  const probe = document.body.appendChild(document.createElement("span"));
  const resolve = (token: string) => { probe.style.color = `var(${token})`; return getComputedStyle(probe).color; };
  const plain = new Set(["--text", "--muted", "--border", "--border-control", "--panel", "--panel-2", "--panel-3", "--bg"].map(resolve));
  const colours = new Set(["--ok", "--warn", "--danger", "--info", "--ok-line", "--warn-line", "--danger-line", "--info-line"]
    .filter(token => root.getPropertyValue(token).trim()).map(resolve).filter(colour => !plain.has(colour)));
  probe.remove();
  const problems: string[] = [];
  let seen = 0;
  const letters = (text: string | null | undefined) => /\p{L}{2,}/u.test(text ?? "");
  const statusWord = /pass|fail|run|review|ready|error|warn|problem|need|date|saved|unsaved|connect|offline|current|block/i;
  const shown = (element: Element) => {
    const box = element.getBoundingClientRect();
    return box.width > 1 && box.height > 1 && (element.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) ?? true);
  };
  const painted = (style: CSSStyleDeclaration) => (colours.has(style.backgroundColor) && "fill")
    || (["Top", "Right", "Bottom", "Left"].some(side => parseFloat(style.getPropertyValue(`border-${side.toLowerCase()}-width`)) > 0
      && style.getPropertyValue(`border-${side.toLowerCase()}-style`) !== "none" && colours.has(style.getPropertyValue(`border-${side.toLowerCase()}-color`))) && "border");
  const describe = (element: Element) => {
    const panel = element.closest("[data-workspace-panel]")?.getAttribute("data-workspace-panel") ?? "shell";
    const own = element.getAttribute("class")?.split(" ")[0];
    return `${panel} <${element.tagName.toLowerCase()}${own ? `.${own}` : ""}>`;
  };
  for (const element of Array.from(document.body.querySelectorAll<HTMLElement>("*"))) {
    if (element instanceof SVGElement || element.closest(foreign) || !shown(element)) continue;
    const style = getComputedStyle(element);
    const pseudo = ["::before", "::after"].some(which => { const part = getComputedStyle(element, which); return part.content !== "none" && Boolean(painted(part) || colours.has(part.color) && part.content.length > 2); });
    const ownText = Array.from(element.childNodes).some(node => node.nodeType === Node.TEXT_NODE && node.textContent?.trim()) && colours.has(style.color);
    if (!painted(style) && !pseudo && !ownText) continue;
    seen++;
    const box = element.getBoundingClientRect();
    const dot = box.width <= 16 && box.height <= 16 && !element.querySelector("svg") && !element.textContent?.trim();
    let carried = false;
    for (let at: Element | null = element, depth = 0; at && depth < 4 && !carried; at = at.parentElement, depth++) {
      if (depth > 0 && at.getBoundingClientRect().height > 64) break; // beyond the row, chip or control that holds the colour
      const named = `${at.getAttribute("aria-label") ?? ""} ${at.getAttribute("title") ?? ""}`;
      const text = (at as HTMLElement).innerText;
      if (dot) carried = statusWord.test(`${text} ${named}`);
      else carried = letters(text) || (letters(named) && (at.matches("svg") || Boolean(at.querySelector("svg"))));
    }
    if (!carried) problems.push(`status colour without a word or a named icon: ${describe(element)} "${element.textContent?.trim().slice(0, 30)}"`);
  }
  for (const chip of Array.from(document.querySelectorAll(".ui-chip")).filter(shown)) {
    seen++;
    const status = chip.getAttribute("data-status");
    const icon = chip.querySelector("svg[data-icon]")?.getAttribute("data-icon");
    const word = chip.hasAttribute("data-compact") ? chip.getAttribute("aria-label") : (chip as HTMLElement).innerText;
    if (icon !== status || !letters(word)) problems.push(`chip without its icon or word: ${describe(chip)} ${status}`);
  }
  // The words of src/ide/stages.ts and resultWords.ts: one colour can stand for several of them, but never without one.
  const words: Record<string, string[]> = { passed: ["Passed"], "needs-review": ["Needs review", "Warnings", "Limits not met", "Not accepted", "Only in part"], failed: ["Failed"], running: ["Running"], "not-run": ["Not run"], "out-of-date": ["Out of date"] };
  for (const stage of Array.from(document.querySelectorAll("button.stage")).filter(shown)) {
    const mark = stage.getAttribute("data-mark") ?? "none";
    if (mark === "none") continue;
    seen++;
    if (!stage.querySelector(".ui-chip[data-compact] svg") || !words[mark]!.some(word => stage.getAttribute("aria-label")?.toLowerCase().includes(word.toLowerCase())))
      problems.push(`stage mark without icon or word: ${stage.getAttribute("data-testid")} ${mark} "${stage.getAttribute("aria-label")}"`);
  }
  return { problems, seen };
}

/** Each look has marks of its own: a strip that was out of the page while the old marks were taken off comes back with one. */
let looks = 0;
/** Controls that show no letter or digit (icon only, or an empty field) must have an accessible name. */
export async function nameProblems(page: Page, again = true): Promise<{ problems: string[]; seen: number }> {
  const look = `look${++looks}-`;
  const found = await page.evaluate(([foreign, mark]) => {
    const out: string[] = [];
    document.querySelectorAll("[data-audit-name]").forEach(element => element.removeAttribute("data-audit-name"));
    const controls = 'button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="tab"], [role="menuitem"], [role="checkbox"], [role="switch"], [tabindex]:not([tabindex="-1"])';
    for (const element of Array.from(document.querySelectorAll<HTMLElement>(controls))) {
      if (element.closest(foreign) || element.closest('[aria-hidden="true"], [inert]')) continue;
      const box = element.getBoundingClientRect();
      if (box.width <= 1 || box.height <= 1 || !(element.checkVisibility?.({ visibilityProperty: true }) ?? true)) continue;
      const field = element.matches("input, select, textarea");
      if (!field && /[\p{L}\p{N}]/u.test(element.innerText)) continue;
      const panel = element.closest("[data-workspace-panel]")?.getAttribute("data-workspace-panel") ?? "shell";
      out.push(`${panel} ${element.outerHTML.slice(0, 110)}`);
      element.setAttribute("data-audit-name", `${mark}${out.length - 1}`);
    }
    return out;
  }, [FOREIGN, look] as const);
  const problems: string[] = [];
  for (const [index, what] of found.entries()) {
    const named = await expect(page.locator(`[data-audit-name="${look}${index}"]`)).toHaveAccessibleName(/[\p{L}\p{N}]/u, { timeout: 3_000 }).then(() => true, () => false);
    // The window drew this control anew since it was marked (a busy PC): the new one is looked at instead.
    if (!named && again && await page.locator(`[data-audit-name="${look}${index}"]`).count() === 0) return nameProblems(page, false);
    if (!named) problems.push(`control without an accessible name: ${what}`);
  }
  return { problems, seen: found.length };
}

/** Everything that can be read off one drawn screen. */
export async function screenProblems(page: Page, width: number) {
  const layout = await layoutProblems(page, width);
  // Three panels are deferred, as in e2e/prose.spec.ts.
  const blocks = (await page.evaluate(longBlocks, { limit: MAX_VISIBLE_WORDS, exempt: AS_WRITTEN }))
    .filter(item => { const deferred = DEFERRED[item.where]; return !deferred || (deferred.only !== undefined && item.at.includes(deferred.only)); });
  const status = await page.evaluate(statusProblems, FOREIGN);
  const names = await nameProblems(page);
  return {
    ...layout,
    problems: [...layout.problems, ...blocks.map(item => `${item.words} words in ${item.where} <${item.at}>: "${item.text}"`), ...status.problems, ...names.problems],
    statusSeen: status.seen, iconOnly: names.seen, longBlocks: blocks.length,
  };
}

// ------------------------------------------------------------------------------------ the keyboard

const openLayers = (page: Page) => page.locator('[role="dialog"]:visible, dialog[open], [role="menu"]:visible');
const focused = (page: Page) => page.evaluate(() => {
  const element = document.activeElement;
  return !element || element === document.body ? "the page body" : `${element.tagName.toLowerCase()} "${(element.getAttribute("aria-label") || element.textContent || "").trim().slice(0, 40)}"`;
});

/**
 * Opens a layer from `origin` and presses Escape once: the layer must close and the focus must be on `origin` again.
 * Returns undefined when nothing opened.
 */
export async function escapeRoundTrip(page: Page, label: string, origin: Locator, open: () => Promise<void>): Promise<string[] | undefined> {
  await open();
  if (!await openLayers(page).first().waitFor({ state: "visible", timeout: 4_000 }).then(() => true, () => false)) return undefined;
  await page.waitForTimeout(200); // a dialog that loads its content moves the focus once
  const problems: string[] = [];
  await page.keyboard.press("Escape");
  if (!await expect(openLayers(page)).toHaveCount(0, { timeout: 3_000 }).then(() => true, () => false)) {
    problems.push(`Escape does not close: ${label}`);
    for (let again = 0; again < 3 && await openLayers(page).count() > 0; again++) await page.keyboard.press("Escape");
    const close = openLayers(page).getByRole("button", { name: /^(Close|Cancel)/ }).first();
    if (await close.isVisible().catch(() => false)) await close.click();
  }
  if (!await expect(origin).toBeFocused({ timeout: 2_000 }).then(() => true, () => false))
    problems.push(`focus does not return after Escape: ${label} (it is on ${await focused(page)})`);
  return problems;
}

/** Every menu button and (i) popover that is on screen, opened with Enter. */
async function popupProblems(page: Page) {
  const triggers = page.locator('[aria-haspopup="menu"]:visible:not([role="menuitem"]), [aria-haspopup="dialog"]:visible');
  const problems: string[] = [];
  let opened = 0;
  const count = await triggers.count();
  for (let index = 0; index < count; index++) {
    const trigger = triggers.nth(index);
    if (!await trigger.isEnabled().catch(() => false) || await trigger.getAttribute("aria-disabled") === "true") continue;
    const label = `popup of "${await trigger.getAttribute("aria-label") ?? (await trigger.textContent())?.trim()}"`;
    await trigger.focus();
    const result = await escapeRoundTrip(page, label, trigger, () => page.keyboard.press("Enter"));
    if (result === undefined) problems.push(`Enter opens nothing: ${label}`);
    else { opened++; problems.push(...result); }
  }
  return { problems, opened };
}

/** Commands that open a dialog without saying so with an ellipsis. */
const PLAIN_DIALOG_COMMANDS = ["New project", "Project settings", "Keyboard shortcuts", "About NanoMuck & tool versions"];
/** Never run: a terminal would start a shell, and closing the project would end the walk. */
const LEFT_OUT = /terminal|shell|close project/i;

/** Every dialog the palette offers (and the direct buttons on screen), opened from a focused control and left with Escape. */
async function dialogProblems(page: Page) {
  const search = page.getByTestId("topbar-search");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  const problems: string[] = [];
  const dialogs: string[] = [];
  const none: string[] = [];
  const off: string[] = [];
  const run = async (label: string, origin: Locator, open: () => Promise<void>) => {
    const result = await escapeRoundTrip(page, label, origin, open);
    if (result === undefined) none.push(label);
    else { dialogs.push(label); problems.push(...result); }
  };

  // The buttons on screen first: the walk through the palette ends away from the project.
  const gear = page.getByRole("button", { name: "Settings", exact: true });
  await gear.focus();
  await run("Settings (the gear)", gear, () => page.keyboard.press("Enter"));
  for (const [label, trigger, row] of [
    ["File > Open project (menu button)", page.getByTestId("app-menu"), ["File", /^Open project…/]],
    ["Help > Keyboard shortcuts (menu button)", page.getByTestId("app-menu"), ["Help", /^Keyboard shortcuts/]],
    ["Project settings (project switcher)", page.getByTestId("project-switcher"), [/^Project settings/]],
  ] as const) {
    await trigger.focus();
    await run(label, trigger, async () => {
      await page.keyboard.press("Enter");
      for (const name of row) { // as a keyboard reaches a row: focus it, press Enter
        await page.getByRole("menuitem", { name }).first().focus();
        await page.keyboard.press("Enter");
      }
    });
  }
  for (const name of [/^Inspect steps/, /^Compare/]) {
    const button = page.locator(".tile-workspace").getByRole("button", { name }).first();
    if (!await button.isVisible().catch(() => false) || !await button.isEnabled()) continue;
    await button.focus();
    await run(`"${await button.textContent()}" in a panel`, button, () => page.keyboard.press("Enter"));
  }
  await search.focus();
  await run("the command palette (Ctrl+Shift+P)", search, () => page.keyboard.press("Control+Shift+P"));
  await search.focus();
  await page.keyboard.press("Enter");
  await palette.getByRole("option").first().waitFor();
  const titles = await palette.locator('[role="option"]:not([aria-disabled="true"]) > span').evaluateAll(rows =>
    rows.map(row => Array.from(row.childNodes).filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent).join("").trim()));
  await page.keyboard.press("Escape");
  const wanted = [...new Set(titles.filter(title => (title.endsWith("…") || PLAIN_DIALOG_COMMANDS.includes(title)) && !LEFT_OUT.test(title)))];
  // "New project" leaves the project for the start screen, so it is walked last.
  for (const title of wanted.sort((a, b) => Number(a === "New project") - Number(b === "New project"))) {
    await search.focus();
    await page.keyboard.press("Enter");
    await palette.getByLabel("Command", { exact: true }).fill(title);
    const row = palette.locator('[role="option"]').filter({ hasText: title }).first();
    if (await row.getAttribute("aria-disabled") === "true") {
      off.push(`${title} (${await row.getAttribute("title")})`);
      await page.keyboard.press("Escape");
      continue;
    }
    // A command that opened a panel or a file picker instead leaves nothing to close.
    await run(title, search, async () => {
      await row.click();
      await expect(palette).toBeHidden();
    });
  }

  return { problems, dialogs, none, off };
}

/** Where the focus is, in the words of section 3: banner, stages, one of the four regions, status. */
function focusRegion([right, bottom]: [string[], string[]]): { region: string; key: string } {
  const element = document.activeElement as (HTMLElement & { auditKey?: string }) | null;
  if (!element || element === document.body) return { region: "body", key: "body" };
  element.auditKey ??= `${Math.random()}`;
  const key = element.auditKey;
  if (element.closest("nav.stagebar")) return { region: "stages", key };
  if (element.closest("header.topbar")) return { region: "banner", key };
  if (element.closest("footer.statusbar")) return { region: "status", key };
  const box = element.getBoundingClientRect();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  for (const group of Array.from(document.querySelectorAll(".tile-workspace .dv-groupview"))) {
    const area = group.getBoundingClientRect();
    if (x < area.left || x > area.right || y < area.top || y > area.bottom) continue;
    const tabs = Array.from(group.querySelectorAll(".dv-tab"), tab => tab.textContent?.trim() ?? "");
    const region = tabs.some(tab => tab.startsWith("Explorer")) ? "left" : tabs.some(tab => right.some(name => tab.startsWith(name))) ? "right"
      : tabs.some(tab => bottom.some(name => tab.startsWith(name))) ? "bottom" : "centre";
    return { region, key };
  }
  return { region: `elsewhere (${element.tagName.toLowerCase()}.${element.className})`, key };
}

/**
 * Runs in the page: moves the focus to the first control past the element that kept it (before it for Shift+Tab), so that
 * the walk can report the other regions too. The trap itself stays reported.
 */
function stepPast(backwards: boolean): boolean {
  const holder = document.activeElement?.closest("[data-workspace-panel], .monaco-editor, .xterm");
  if (!holder) return false;
  const all = Array.from(document.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, summary, [tabindex]'))
    .filter(element => element.tabIndex >= 0 && !element.matches(":disabled") && element.getBoundingClientRect().width > 0 && (element.checkVisibility?.({ visibilityProperty: true }) ?? true));
  const outside = all.filter(element => !holder.contains(element)
    && holder.compareDocumentPosition(element) & (backwards ? Node.DOCUMENT_POSITION_PRECEDING : Node.DOCUMENT_POSITION_FOLLOWING));
  const next = backwards ? outside.at(-1) : outside[0];
  next?.focus();
  return Boolean(next);
}

/**
 * Tab (or Shift+Tab) from the first control: the regions reached, and the controls that kept the focus, if any did. The
 * code editor keeps Tab for indenting, as editors do; its own switch, Ctrl+M, hands Tab back to the page, and the walk
 * uses it. Anything that still holds the focus after that is a trap.
 */
async function tabWalk(page: Page, key: "Tab" | "Shift+Tab") {
  await page.getByTestId("app-menu").focus();
  const reached = new Set<string>(["banner"]);
  const seen = new Set<string>();
  const traps: string[] = [];
  let last = "", same = 0, steps = 0, editor = false;
  for (; steps < 400; steps++) {
    await page.keyboard.press(key);
    const at = await page.evaluate(focusRegion, [RIGHT, BOTTOM] as [string[], string[]]);
    if (at.region !== "body") reached.add(at.region);
    same = at.key === last ? same + 1 : 0;
    last = at.key;
    if (same >= 3 && at.region !== "body") {
      if (!editor && await page.evaluate(() => Boolean(document.activeElement?.closest(".monaco-editor")))) {
        editor = true;
        same = 0;
        await page.keyboard.press("Control+m");
        continue;
      }
      traps.push(`${at.region}: ${await focused(page)}`);
      same = 0;
      if (traps.length > 3 || !await page.evaluate(stepPast, key === "Shift+Tab")) break;
      const past = await page.evaluate(focusRegion, [RIGHT, BOTTOM] as [string[], string[]]);
      reached.add(past.region);
      last = past.key;
    }
    if (seen.has(last) && at.region === "banner" && steps > 10) break; // round the page once
    seen.add(last);
  }
  return { reached, traps, steps, editor };
}

async function tabProblems(page: Page) {
  const regions = new Set((await measure(page)).groups.map(group => group.region));
  const expected = ["banner", "stages", ...regions, "status"];
  const forward = await tabWalk(page, "Tab");
  const backward = await tabWalk(page, "Shift+Tab");
  const reached = new Set([...forward.reached, ...backward.reached]);
  const problems = expected.filter(region => !reached.has(region)).map(region => `Tab does not reach the ${region} region`);
  for (const [key, walk] of [["Tab", forward], ["Shift+Tab", backward]] as const) for (const trap of walk.traps) problems.push(`${key} cannot leave ${trap}`);
  const walked = (walk: typeof forward) => `${[...walk.reached].join(",")} in ${walk.steps} steps${walk.editor ? " (Ctrl+M to leave the editor)" : ""}`;
  return { problems, summary: `regions ${expected.join(",")}; Tab reached ${walked(forward)}; Shift+Tab ${walked(backward)}` };
}

export async function keyboardProblems(page: Page, options: { dialogs: boolean }) {
  const tab = await tabProblems(page);
  const popups = await popupProblems(page);
  const problems = [...tab.problems, ...popups.problems];
  let summary = `${tab.summary}; ${popups.opened} menus and popovers`;
  if (options.dialogs) {
    const dialogs = await dialogProblems(page);
    problems.push(...dialogs.problems);
    if (dialogs.dialogs.length < 10) problems.push(`only ${dialogs.dialogs.length} dialogs were reached`);
    summary += `; ${dialogs.dialogs.length} dialogs (${dialogs.dialogs.join("; ")}); opened no dialog: ${dialogs.none.join("; ") || "none"}; disabled: ${dialogs.off.join("; ") || "none"}`;
  }
  return { problems, summary };
}
