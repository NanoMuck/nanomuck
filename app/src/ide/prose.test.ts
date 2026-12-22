import { describe, expect, it } from "vitest";
import { DOC_PAGES, loadDoc, resolveDocLink, type DocPage } from "./docs";
import { headingAnchor } from "../components/MarkdownView";
import { MAX_LINE_WORDS, clampWords, countWords } from "./prose";

// Node built-ins have no types in this app's tsconfig (the same ts-ignore as ui/ui.tokens.test.ts); the test runs in Node.
// @ts-ignore
const { existsSync, readFileSync } = await import("node:fs");

describe("countWords", () => {
  it("counts what a reader counts: separators and arrows are not words", () => {
    expect(countWords("ASIC build · took 1 min 50 s")).toBe(7);
    expect(countWords("Write → Simulate → Build")).toBe(3);
    expect(countWords("  one\ttwo\nthree  ")).toBe(3);
    expect(countWords("")).toBe(0);
  });
});

describe("clampWords", () => {
  it("leaves a short text alone", () => {
    expect(clampWords("Nothing has run yet.")).toEqual({ line: "Nothing has run yet.", clipped: false });
  });
  it("keeps the whole sentences that fit and says that more is behind the (i)", () => {
    const text = "A foundry or shuttle operator accepting this exact design. Only they can say it; no local tool can.";
    expect(clampWords(text)).toEqual({ line: "A foundry or shuttle operator accepting this exact design.", clipped: true });
  });
  it("cuts a first sentence that is itself too long at the limit, with an ellipsis, never mid-word", () => {
    const { line, clipped } = clampWords("Lengthen the clock period, enable post-route repair (Key parameters: RUN_POST_GRT_RESIZER_TIMING), or shorten the critical path.");
    expect(clipped).toBe(true);
    expect(countWords(line)).toBeLessThanOrEqual(MAX_LINE_WORDS);
    expect(line.endsWith("…")).toBe(true);
    expect(line.startsWith("Lengthen the clock period, enable post-route repair")).toBe(true);
  });
  it("keeps the first sentence whole when asked, however long it is, and only the rest goes behind the (i)", () => {
    const first = "Every tool answers, but the setup record says the environment was never verified, so some screens still say 'installed, not verified'.";
    expect(clampWords(first, 8, true)).toEqual({ line: first, clipped: false });
    expect(clampWords(`${first} Nothing is lost.`, undefined, true)).toEqual({ line: first, clipped: true });
    expect(clampWords("One two. Three four. Five six seven.", 4, true)).toEqual({ line: "One two. Three four.", clipped: true });
  });
  it("does not split a version number or a path at its dots", () => {
    const { line } = clampWords("This window and the service are the same build (0.5.0-beta.1, e38bb95). The rest is detail that goes behind the i.");
    expect(line).toBe("This window and the service are the same build (0.5.0-beta.1, e38bb95).");
  });
  it("is the start of the text, so nothing is lost", () => {
    const text = "One two three four five six seven eight nine ten eleven twelve thirteen fourteen.";
    const { line } = clampWords(text);
    expect(text.startsWith(line.replace(/…$/, ""))).toBe(true);
  });
});

describe("documentation pages", () => {
  it.each(Object.entries(DOC_PAGES))("%s points at a page that exists and that the app carries", async (name, path) => {
    const file = new URL(`../../../docs/${path}`, import.meta.url);
    expect(existsSync(file), `docs/${path} does not exist`).toBe(true);
    // Line endings aside: a Windows checkout has CRLF, and the bundle keeps what it read.
    const plain = (text: string) => text.replace(/\r\n/g, "\n");
    expect(plain(await loadDoc(name as DocPage))).toBe(plain(readFileSync(file, "utf8")));
  });
  it("resolves the links written in a page", () => {
    expect(resolveDocLink("asicFlow", "../RTL_TO_GDS.md#build-acceptance-fail-closed")).toEqual({ kind: "page", page: "rtlToGds", anchor: "build-acceptance-fail-closed" });
    expect(resolveDocLink("firstRun", "ASIC_FLOW.md")).toEqual({ kind: "page", page: "asicFlow", anchor: undefined });
    expect(resolveDocLink("firstRun", "#proxies-and-restricted-networks")).toEqual({ kind: "page", page: "firstRun", anchor: "proxies-and-restricted-networks" });
    expect(resolveDocLink("firstRun", "../PDKS.md#installing-gf180mcu-and-ihp-sg13g2")).toEqual({ kind: "page", page: "pdks", anchor: "installing-gf180mcu-and-ihp-sg13g2" });
    expect(resolveDocLink("firstRun", "../LOCAL_TRUST.md")).toEqual({ kind: "page", page: "localTrust", anchor: undefined });
    expect(resolveDocLink("firstRun", "../../examples/riscv-ooo/BUILD_FROM_SCRATCH.md")).toEqual({ kind: "file", path: "examples/riscv-ooo/BUILD_FROM_SCRATCH.md" });
    expect(resolveDocLink("learning", "https://www.nand2tetris.org/license")).toEqual({ kind: "web", url: "https://www.nand2tetris.org/license" });
  });
  it("every link inside the pages goes somewhere: a heading of a bundled page, a repository file, or the web", async () => {
    const repository = new URL("../../../", import.meta.url);
    const headings = async (page: DocPage) => new Set((await loadDoc(page)).replace(/```[\s\S]*?```/g, "").split(/\r?\n/).map((line) => /^#{1,6}\s+(.*)$/.exec(line)?.[1]).filter(Boolean).map((text) => headingAnchor(text!)));
    const broken: string[] = [];
    for (const page of Object.keys(DOC_PAGES) as DocPage[]) {
      const source = (await loadDoc(page)).replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "``");
      for (const [, href] of source.matchAll(/\]\(([^)\s]+)\)/g)) {
        const to = resolveDocLink(page, href);
        if (to.kind === "file" && !existsSync(new URL(to.path, repository))) broken.push(`${page}: ${href}`);
        if (to.kind === "page" && to.anchor && !(await headings(to.page)).has(to.anchor)) broken.push(`${page}: ${href}`);
      }
    }
    expect(broken).toEqual([]);
  });
});
