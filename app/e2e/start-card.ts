import type { Locator, Page } from "@playwright/test";

/** The start page: "Examples", then this one. "empty" is a new project of one's own. */
export async function chooseExample(page: Page | Locator, id: string) {
  await page.getByRole("button", { name: id === "empty" ? "Create new project" : "Examples" }).click();
  if (id !== "empty") await page.locator(`.example-list input[value="${id}"]`).check();
}
