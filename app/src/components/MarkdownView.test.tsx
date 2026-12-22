// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { MarkdownView, type MarkdownLink } from "./MarkdownView";
import troubleshooting from "../../../docs/TROUBLESHOOTING.md?raw";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root | null = null;
async function render(source: string, link?: MarkdownLink) {
  const host = document.createElement("div"); document.body.append(host);
  if (root) await act(async () => root!.unmount());
  root = createRoot(host);
  await act(async () => { root!.render(<MarkdownView source={source} link={link} />); });
  return host;
}
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = null; document.body.innerHTML = ""; });

describe("Markdown preview", () => {
  it("renders the tutorial's structures", async () => {
    const host = await render([
      "# Tutorial: a chip", "", "This takes a **real** core and a `chip_core`,", "wrapped across lines.", "",
      "> **Note.** Not a certification.", "", "| Folder | What |", "| --- | --- |", "| `rtl/` | The core |", "",
      "* one", "* two [link](https://example.com)", "", "1. first", "2. second", "", "```", "make build", "```",
    ].join("\n"));
    expect(host.querySelector("h1")!.textContent).toBe("Tutorial: a chip");
    expect(host.querySelector("p")!.textContent).toBe("This takes a real core and a chip_core, wrapped across lines.");
    expect(host.querySelector("p strong")!.textContent).toBe("real");
    expect(host.querySelector("blockquote strong")!.textContent).toBe("Note.");
    expect([...host.querySelectorAll("th")].map((cell) => cell.textContent)).toEqual(["Folder", "What"]);
    expect(host.querySelector("td code")!.textContent).toBe("rtl/");
    expect(host.querySelectorAll("ul li")).toHaveLength(2);
    expect(host.querySelector(".md-link")!.getAttribute("title")).toBe("https://example.com");
    expect(host.querySelectorAll("ol li")).toHaveLength(2);
    expect(host.querySelector("pre code")!.textContent).toBe("make build");
  });

  it("draws a code block indented under a numbered step as a block, without its indent", async () => {
    const host = await render(["1. Find it:", "", "   ```powershell", "   Get-Process |", "     Select-Object Id", "   ```", "", "2. Stop it:", "   ```", "   Stop-Process -Name x", "   ```", "3. Reopen the app."].join("\n"));
    expect([...host.querySelectorAll("pre code")].map(item => item.textContent)).toEqual(["Get-Process |\n  Select-Object Id", "Stop-Process -Name x"]);
    expect([...host.querySelectorAll("li")].map(item => item.textContent)).toEqual(["Find it:", "Stop it:", "Reopen the app."]);
    expect([...host.querySelectorAll("ol")].map(item => item.start)).toEqual([1, 2, 3]);
    expect(host.textContent).not.toContain("`");
  });

  it("draws every code block of the Troubleshooting page", async () => {
    const host = await render(troubleshooting);
    const blocks = [...host.querySelectorAll("pre code")].map(item => item.textContent);
    expect(blocks).toContain("Stop-Process -Name nanomuckd"); // T-04, indented under a step
    expect(blocks).toHaveLength(troubleshooting.split(/^\s*```/m).length >> 1);
    expect(host.textContent).not.toContain("```");
  });

  it("keeps nesting, numbering, an indented table and a heading anchor, and draws links as the caller asks", async () => {
    const host = await render([
      "## 7. The `record`, and the viewer", "", "3. settings:", "   * one [page](PDKS.md#x);", "   * two.", "4. after", "",
      "  | Node | Result |", "  | --- | --- |", "  | SKY130A | clean |", "  | `a \\| b` | c \\| |", "", "* a", "  continued", "* b",
    ].join("\n"));
    expect(host.querySelector("h2")!.getAttribute("data-anchor")).toBe("7-the-record-and-the-viewer");
    const numbered = host.querySelector("ol")!;
    expect(numbered.getAttribute("start")).toBe("3");
    expect(numbered.querySelectorAll(":scope > li")).toHaveLength(2);
    expect(numbered.querySelectorAll(":scope > li:first-child > ul > li")).toHaveLength(2);
    expect([...host.querySelectorAll("tbody td")].map((cell) => cell.textContent)).toEqual(["SKY130A", "clean", "a | b", "c |"]);
    expect([...host.querySelectorAll(":scope > div > ul > li")].map((item) => item.textContent)).toEqual(["a continued", "b"]);
    const drawn = await render("> see [the **page**](A.md) and *[this](#b)*", (label, href, key) => <button key={key} data-href={href}>{label}</button>);
    expect([...drawn.querySelectorAll("blockquote button")].map((item) => [item.textContent, item.getAttribute("data-href")])).toEqual([["the page", "A.md"], ["this", "#b"]]);
  });

  it("never injects HTML from the file", async () => {
    const host = await render("<img src=x onerror=alert(1)> and <script>alert(2)</script>");
    expect(host.querySelector("img, script")).toBeNull();
    expect(host.textContent).toContain("<img src=x onerror=alert(1)>");
  });
});
