import { describe, expect, it } from "vitest";
import { resolveProjectLink } from "./projectLink";

const files = ["README.md", "GUIDE.md", "src/counter.sv", "docs/notes.md", "docs/Jürgen's plan.md", "a%2fb.md"].map(path => ({ path }));
const resolve = (href: string, from = "README.md") => resolveProjectLink(from, href, files);

describe("a link in a project's Markdown file", () => {
  it.each([
    ["GUIDE.md", "README.md", "GUIDE.md"],
    ["./src/counter.sv", "README.md", "src/counter.sv"],
    ["GUIDE.md#step-2", "README.md", "GUIDE.md"],
    ["../GUIDE.md", "docs/notes.md", "GUIDE.md"],
    ["notes.md", "docs/notes.md", "docs/notes.md"],
    ["docs/J%C3%BCrgen's%20plan.md", "README.md", "docs/Jürgen's plan.md"],
  ])("%s in %s opens %s", (href, from, path) => expect(resolve(href, from)).toEqual({ kind: "file", path }));

  it("scrolls to a heading and leaves for the web", () => {
    expect(resolve("#step-2")).toEqual({ kind: "anchor", anchor: "step-2" });
    expect(resolve("https://example.com/a?b=1#c")).toEqual({ kind: "web", url: "https://example.com/a?b=1#c" });
    expect(resolve("HTTP://example.com")).toEqual({ kind: "web", url: "HTTP://example.com" });
  });

  it.each([
    "../secret.txt", "../../README.md", "src/../../README.md", "docs/../../proj/README.md", "/README.md", "//server/share/README.md",
    "C:/README.md", "C:README.md", "C:\\README.md", "\\\\server\\share\\README.md", "\\README.md", "..\\README.md", "src\\counter.sv",
    "file:///C:/README.md", "file:README.md", "javascript:alert(1)", "JavaScript:alert(1)", "data:text/html,hi", "vscode://file/README.md", "mailto:ada@example.com",
    // The same, spelled with percent signs: once decoded they are judged as above, and never decoded twice.
    "%2e%2e/secret.txt", "%2e%2e%2fREADME.md", "..%2f..%2fREADME.md", "%2FREADME.md", "%2f%2fserver/README.md", "C%3A/README.md", "%5c%5cserver%5cREADME.md", "%5CREADME.md",
    "file%3AREADME.md", "javascript%3Aalert(1)", "java%73cript:alert(1)", "data%3Atext/html,hi", "%252e%252e/README.md", "a%252fb.md%00", "https%3A//example.com",
    // Not in the project's list, not a link, or not readable.
    "missing.md", "src", "src/", "readme.md", "README.md?raw", "GUIDE.md%00", "%E0%A4%A", "#", "", "https://", "http://[",
  ])("%s stays text", href => {
    expect(resolve(href)).toEqual({ kind: "text" });
  });

  it("decodes once: a name with a percent sign is reached by its own spelling only", () => {
    expect(resolve("a%252fb.md")).toEqual({ kind: "file", path: "a%2fb.md" });
    expect(resolve("a%2fb.md")).toEqual({ kind: "text" });
  });
});
