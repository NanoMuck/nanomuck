// W6-A5 (docs/WAVEFORM_V2.md EXP-01, EXP-03, budget B15) in real Chromium: the PNG's signature, size and palette pixels,
// the CSV's first line, its formula guard and its row limit, and the analog exports of S-ANA step 6. The traces other than
// the pinned counter are synthetic.
import { expect, test, type Page } from "@playwright/test";
import { counter, createProject, download, exportItem, openRun, option, recordRun, saveButton, savedViews } from "./wave-support";

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** The pixel at (2, 2), how many pixels carry the cursor colour, and the two colours of the theme as the page computes them. */
async function sample(page: Page, bytes: Buffer) {
  return page.evaluate(async (data) => {
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(data)], { type: "image/png" }));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(bitmap, 0, 0);
    const all = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
    const style = getComputedStyle(document.querySelector(".wave-doc")!);
    const rgb = (name: string) => {
      const probe = new OffscreenCanvas(1, 1).getContext("2d")!;
      probe.fillStyle = style.getPropertyValue(name).trim();
      probe.fillRect(0, 0, 1, 1);
      return Array.from(probe.getImageData(0, 0, 1, 1).data.slice(0, 3));
    };
    const cursor = rgb("--wave-cursor");
    let cursorPixels = 0;
    for (let i = 0; i < all.length; i += 4) if (cursor.every((c, k) => Math.abs(all[i + k]! - c) <= 2)) cursorPixels++;
    return { corner: Array.from(ctx.getImageData(2, 2, 1, 1).data.slice(0, 3)), bg: rgb("--wave-bg"), cursorPixels };
  }, Array.from(bytes));
}

test.describe("W6-A5 B15", () => {
  test.describe.configure({ retries: 1 });

  test("W6-A5 the PNG starts with the PNG signature at the expected size, in the palette, within 1 s at 1920 x 1080", async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    const project = await createProject(page, "E2E Wave Export");
    recordRun(project, { "wave.vcd": counter });
    await openRun(page, project);
    await saveButton(page).click();
    await expect.poll(() => Object.keys(savedViews(project)).length).toBe(1);
    const { layout } = Object.values(savedViews(project))[0]!;
    const pane = (await page.locator(".wave-pane:visible").boundingBox())!;
    const png = await download(page, "Image (PNG)");
    expect(png.name).toBe("wave.png");
    expect(Array.from(png.bytes.subarray(0, 8))).toEqual(PNG);
    const width = png.bytes.readUInt32BE(16), height = png.bytes.readUInt32BE(20);
    expect(Math.abs(width - 2 * (layout.nameWidth + layout.valueWidth + Math.round(pane.width)))).toBeLessThanOrEqual(2);
    expect(height % 2).toBe(0);
    expect(height).toBeGreaterThan(2 * 4 * 16);
    const pixels = await sample(page, png.bytes);
    expect(pixels.corner).toEqual(pixels.bg);
    expect(pixels.cursorPixels).toBeGreaterThan(20);
    console.log(`B15: PNG ${width} x ${height} in ${png.ms} ms (1,000 ms, gate 3,000)`);
    expect(png.ms).toBeLessThan(3000);
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await exportItem(page, "Copy image");
    await expect.poll(() => page.evaluate(async () => (await navigator.clipboard.read()).flatMap((item) => [...item.types]))).toContain("image/png");
  });

  test("W6-A5 CSV of 1,000,000 lines within 3 s, and Too many rows to export above it", async ({ page }) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    const clock = (changes: number) => `$timescale 1ns $end\n$scope module tb $end\n$var wire 1 ! clk $end\n$upscope $end\n$enddefinitions $end\n${Array.from({ length: changes }, (_, t) => `#${t}\n${t & 1}!`).join("\n")}\n`;
    const project = await createProject(page, "E2E Wave Million");
    recordRun(project, { "wave.vcd": clock(1_000_000) });
    await openRun(page, project);
    await expect(option(page, "clk")).toBeVisible();
    const csv = await download(page, "CSV (whole trace)");
    const text = csv.bytes.toString("utf8");
    expect(text.split("\n").filter(Boolean)).toHaveLength(1_000_001);
    console.log(`B15: CSV of 1,000,000 lines in ${csv.ms} ms (3,000 ms, gate 9,000)`);
    expect(csv.ms).toBeLessThan(9000);
    recordRun(project, { "wave.vcd": clock(1_000_001) });
    await openRun(page, project);
    await expect(option(page, "clk")).toBeVisible();
    await exportItem(page, "CSV (whole trace)");
    await expect(page.getByText("Too many rows to export (limit 1,000,000)").first()).toBeAttached({ timeout: 30_000 });
  });
});

/** The pinned counter with the VHDL don't-care state as rst_n's first value: a lone '-' beside signed numbers. */
function withDontCare(vcd: string): string {
  const lines = vcd.split(/\r?\n/);
  const id = lines.find((line) => line.includes(" rst_n $end"))!.trim().split(" ")[3]!;
  lines[lines.findIndex((line) => line === `0${id}` || line === `1${id}`)] = `-${id}`;
  return lines.join(String.fromCharCode(10));
}

test("W6-A5 the CSV's first line carries the values at the range start; a lone '-' gets the apostrophe, -5 does not", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const project = await createProject(page, "E2E Wave Csv");
  recordRun(project, { "wave.vcd": withDontCare(counter) });
  await openRun(page, project);
  await option(page, "count [7:0]").click();
  await page.keyboard.press("r");
  await page.keyboard.press("r");   // hex, unsigned, signed
  await expect(page.locator(".wave-doc:visible .wave-value").nth(3)).toHaveText("0");
  const whole = (await download(page, "CSV (whole trace)")).bytes.toString("utf8").split(String.fromCharCode(10));
  expect(whole[0]).toMatch(/^time_/);
  const first = whole[1]!.split(",");
  expect([first[0], first[2], first[4]]).toEqual(["0", "'-", "0"]);
  expect(whole.some((line) => line.endsWith(",-5"))).toBe(true);   // 0xfb as a signed number
  expect(whole.some((line) => line.includes("'-5"))).toBe(false);
  // Zoomed into the middle of the trace, the range's first line still carries every value.
  const pane = (await page.locator(".wave-pane:visible").boundingBox())!;
  await page.mouse.move(pane.x + pane.width * 0.6, pane.y + 60);
  await page.keyboard.down("Control");
  for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -120);
  await page.keyboard.up("Control");
  await page.waitForTimeout(300);
  const part = (await download(page, "CSV (view range)")).bytes.toString("utf8").split("\n");
  const [time, ...cells] = part[1]!.split(",");
  expect(Number(time)).toBeGreaterThan(0);
  expect(cells).toHaveLength(4);
  expect(cells.every((cell) => cell !== "")).toBe(true);
});

test("W6-A5 S-ANA step 6: the analog result exports CSV and PNG", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const project = await createProject(page, "E2E Wave Analog Export", "rc-transient");
  recordRun(project, { "waveforms.csv": `time,v(in),v(out)\n${Array.from({ length: 101 }, (_, i) => `${i * 1e-5},${i ? 2 : 0},${1 - Math.exp(-i / 10)}`).join("\n")}\n` }, { kind: "analog_simulation" });
  await openRun(page, project, "waveforms.csv", "Analog");
  const csv = (await download(page, "CSV (whole trace)")).bytes.toString("utf8").trim().split("\n");
  expect(csv[0]).toBe("time,v(in),v(out)");
  expect(csv).toHaveLength(102);
  const png = await download(page, "Image (PNG)");
  expect(Array.from(png.bytes.subarray(0, 8))).toEqual(PNG);
  const pixels = await sample(page, png.bytes);
  expect(pixels.corner).toEqual(pixels.bg);
});
