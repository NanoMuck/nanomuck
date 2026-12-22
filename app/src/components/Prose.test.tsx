// @vitest-environment jsdom
import { act } from "react";
import { expect, it } from "vitest";
import { closeDoc, loadDoc } from "../ide/docs";
import { countWords } from "../ide/prose";
import { RECORD_STATUS_DETAIL, STATE_MEANING_MORE } from "../ide/pipeline";
import { POPOVER_MAX_WORDS } from "../ui";
import { mount, textWithInfo } from "../ui/testing";
import { DocsReader } from "./DocsReader";
import { Clamp, Explain } from "./Prose";

// The 12-word rule is guarded in the browser by e2e/prose.spec.ts (what is visible). These tests guard the other half: what
// sits behind an (i) is at most 40 words, and the two components behave as the panels rely on.
const sources = import.meta.glob(["./*.tsx", "!./*.test.tsx"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

it("Explain is an (i) named by its label that opens the explanation and the page of the docs", async () => {
  const { host } = await mount(<><p>A short line. <Explain label="About the line" docs="asicFlow">Why it is short.</Explain></p><DocsReader /></>);
  const info = host.querySelector<HTMLButtonElement>('button[aria-label="About the line"]')!;
  expect(info.getAttribute("aria-expanded")).toBe("false");
  await act(async () => { info.click(); });
  const popup = document.querySelector(".ui-pop")!;
  expect(popup.textContent).toContain("Why it is short.");
  // No link that leaves the window: the desktop app drops those (release-1). "Read more" is a button of the app itself.
  expect(popup.querySelector("a")).toBeNull();
  const more = [...popup.querySelectorAll("button")].find((item) => item.textContent === "Read more")!;
  await act(async () => { more.click(); await loadDoc("asicFlow"); });
  expect(document.querySelector(".docs-reader")?.textContent).toContain("docs/user-guide/ASIC_FLOW.md");
  await act(async () => { closeDoc(); });
});

it("Clamp leaves a short text plain and puts the rest of a long one behind an (i) that holds the whole text", async () => {
  const long = "The first sentence is short. The second sentence is long enough to push the whole text well past the twelve word line.";
  const { host } = await mount(<><p id="short"><Clamp text="Nothing has run yet." label="More" /></p><p id="long"><Clamp text={long} label="More about the long one" /></p></>);
  expect(host.querySelector("#short")!.textContent).toBe("Nothing has run yet.");
  expect(host.querySelector("#short button")).toBeNull();
  expect(host.querySelector("#long")!.textContent!.trim()).toBe("The first sentence is short.");
  expect(host.querySelector("#long button")!.getAttribute("aria-label")).toBe("More about the long one");
  expect(await textWithInfo(host.querySelector("#long"))).toContain(long);
});

it("every (i) written in a component holds 40 words at most", () => {
  const found: string[] = [];
  let seen = 0;
  for (const [file, source] of Object.entries(sources)) {
    for (const match of source.matchAll(/<Explain\b[^>]*>([\s\S]*?)<\/Explain>/g)) {
      seen += 1;
      const body = match[1].replace(/\{[^{}]*\}/g, " ").replace(/<[^>]+>/g, " ").replace(/&apos;/g, "'");
      if (countWords(body) > POPOVER_MAX_WORDS) found.push(`${file}: ${countWords(body)} words: ${body.trim().slice(0, 60)}`);
    }
  }
  expect(seen).toBeGreaterThan(10);
  expect(found).toEqual([]);
});

it("the explanations kept in the pipeline's tables hold 40 words at most", () => {
  for (const text of [...Object.values(RECORD_STATUS_DETAIL), ...Object.values(STATE_MEANING_MORE)]) {
    expect(countWords(text), text).toBeLessThanOrEqual(POPOVER_MAX_WORDS);
  }
});
