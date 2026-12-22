// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import pipelineCounter from "../ide/fixtures/pipelineCounter.json";
import type { PipelineRecord } from "../ide/pipeline";
import type { FlowStep, Job, JobSteps, RunFindings, ToolStatus } from "../types";
import {
  CopyCommand, CopyText, RecordedCommands, RunRecordDetails, SettingsDigest, commandLine, copyToClipboard, detectShell,
  maskSecrets, maskText, quotePosix, quotePowerShell, resetShell, setShell, settingsArtifact, startedIn, type Shell,
} from "./CopyCommand";
import { PipelinePanel, type PipelinePanelProps } from "./PipelinePanel";
import { ResultsBrowser } from "./ResultsBrowser";
import { RunOutputPanel } from "./RunOutputPanel";
import { RunReview } from "./RunReview";
import { StepInspector } from "./StepInspector";
import { textWithInfo } from "../ui/testing";

// The places a run's command is shown (the integration block at the end) read the service through `api`.
vi.mock("../api/client", () => ({
  api: {
    earlierRuns: vi.fn(), listJobs: vi.fn(), runFindings: vi.fn(), getJob: vi.fn(), listPipelines: vi.fn(), getPipeline: vi.fn(), startPipeline: vi.fn(),
    cancelPipeline: vi.fn(), recordExternalOutcome: vi.fn(), jobSteps: vi.fn(), debugAlias: vi.fn(),
  },
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// ------------------------------------------------------------------------------ fixtures

let root: Root | null = null;
let container: HTMLElement;
const writeText = vi.fn<(text: string) => Promise<void>>();

function fakeClipboard(behaviour: "works" | "refuses" | "missing" = "works") {
  writeText.mockReset();
  if (behaviour === "works") writeText.mockResolvedValue(undefined);
  if (behaviour === "refuses") writeText.mockRejectedValue(new DOMException("denied", "NotAllowedError"));
  if (behaviour === "missing") Reflect.deleteProperty(navigator, "clipboard");
  else Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
}

beforeEach(() => {
  window.localStorage.clear();
  resetShell();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  fakeClipboard("works");
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  container.remove();
  Reflect.deleteProperty(navigator, "clipboard");
  vi.restoreAllMocks();
});

async function show(node: ReactNode) { await act(async () => { root!.render(node); }); }
async function click(element: Element) { await act(async () => { (element as HTMLElement).click(); }); }
const button = (name: string | RegExp, within: ParentNode = container): HTMLButtonElement => {
  const found = [...within.querySelectorAll("button")].find(item => {
    const names = [item.textContent?.trim() ?? "", item.getAttribute("aria-label") ?? ""];
    return names.some(text => typeof name === "string" ? text === name : name.test(text));
  });
  if (!found) throw new Error(`No button ${String(name)}. Buttons: ${[...within.querySelectorAll("button")].map(item => item.textContent).join(" | ")}`);
  return found as HTMLButtonElement;
};
const commandText = (index = 0) => container.querySelectorAll(".cc-text")[index]?.textContent ?? "";

// -------------------------------------------------------------------- quoting, argument by argument

describe("quoting one argument", () => {
  const cases: [string, string, string, string][] = [
    // [what, argument, as bash reads it, as PowerShell reads it]
    ["a plain word", "librelane", "librelane", "librelane"],
    ["a flag with a value", "--pdk-root=/opt/pdks", "--pdk-root=/opt/pdks", "--pdk-root=/opt/pdks"],
    ["an empty argument", "", "''", "''"],
    ["a space", "my file.v", "'my file.v'", "'my file.v'"],
    ["a single quote", "it's", "'it'\\''s'", "'it''s'"],
    ["a typographic single quote (PowerShell reads it as a quote)", "it\u2019s", "'it\u2019s'", "'it\u2019\u2019s'"],
    ["double quotes", "say \"hi\"", "'say \"hi\"'", "'say \"hi\"'"],
    ["a dollar sign", "$HOME/x", "'$HOME/x'", "'$HOME/x'"],
    ["a backtick", "a`b", "'a`b'", "'a`b'"],
    ["a semicolon", "a;b", "'a;b'", "'a;b'"],
    ["an ampersand and a pipe", "a&b|c", "'a&b|c'", "'a&b|c'"],
    ["redirection and parentheses", "<a>(b)", "'<a>(b)'", "'<a>(b)'"],
    ["a comma (a list in PowerShell)", "--x=a,b", "--x=a,b", "'--x=a,b'"],
    ["a leading at sign (splatting in PowerShell)", "@list", "@list", "'@list'"],
    ["a leading tilde", "~/x", "'~/x'", "'~/x'"],
    ["a hash", "#x", "'#x'", "'#x'"],
    ["a Windows path", "C:\\work\\x.sbproj", "'C:\\work\\x.sbproj'", "C:\\work\\x.sbproj"],
    ["a Windows path with a space", "C:\\My Chips\\x", "'C:\\My Chips\\x'", "'C:\\My Chips\\x'"],
    ["two dashes alone", "--", "--", "'--'"],
    ["a new line", "a\nb", "'a\nb'", "'a\nb'"],
    ["an accented letter", "caf\u00E9", "'caf\u00E9'", "'caf\u00E9'"],
    ["an asterisk", "*.v", "'*.v'", "'*.v'"],
    ["an exclamation mark", "a!b", "'a!b'", "'a!b'"],
  ];
  it.each(cases)("%s", (_what, argument, bash, powershell) => {
    expect(quotePosix(argument)).toBe(bash);
    expect(quotePowerShell(argument)).toBe(powershell);
  });

  it("calls a program whose name needs quotes with the call operator in PowerShell only", () => {
    expect(commandLine(["C:\\Program Files\\tool.exe", "x"], "powershell")).toBe("& 'C:\\Program Files\\tool.exe' x");
    expect(commandLine(["/opt/my tool/run", "x"], "bash")).toBe("'/opt/my tool/run' x");
    expect(commandLine(["tool", "a b"], "powershell")).toBe("tool 'a b'");
    expect(commandLine([], "bash")).toBe("");
  });
});

// A reader for what each shell would do with the line, so the test checks the round trip and not just a few spellings.
function readPosix(line: string): string[] {
  const out: string[] = [];
  let current: string | null = null;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (char === "'") {
      const end = line.indexOf("'", index + 1);
      if (end < 0) throw new Error(`unterminated quote in ${line}`);
      current = (current ?? "") + line.slice(index + 1, end);
      index = end;
    } else if (char === "\\") {
      current = (current ?? "") + line[index + 1];
      index += 1;
    } else if (/\s/.test(char)) {
      if (current !== null) { out.push(current); current = null; }
    } else if (`"$\`;&|<>()*?[]{}~#!`.includes(char)) {
      throw new Error(`an unquoted ${char} in ${line}`);
    } else current = (current ?? "") + char;
  }
  if (current !== null) out.push(current);
  return out;
}
function readPowerShell(line: string): string[] {
  const out: string[] = [];
  let current: string | null = null;
  const quotes = "'\u2018\u2019\u201A\u201B";
  const rest = line.startsWith("& ") ? line.slice(2) : line;
  for (let index = 0; index < rest.length; index += 1) {
    const char = rest[index];
    if (quotes.includes(char) && current === null) {
      let text = "";
      for (index += 1; ; index += 1) {
        if (index >= rest.length) throw new Error(`unterminated quote in ${line}`);
        if (quotes.includes(rest[index])) {
          if (index + 1 < rest.length && quotes.includes(rest[index + 1])) { text += rest[index]; index += 1; continue; }
          break;
        }
        text += rest[index];
      }
      current = text;
    } else if (/\s/.test(char)) {
      if (current !== null) { out.push(current); current = null; }
    } else if (`"$\`;&|<>(){},@#`.includes(char) || quotes.includes(char)) {
      throw new Error(`an unquoted ${char} in ${line}`);
    } else current = (current ?? "") + char;
  }
  if (current !== null) out.push(current);
  return out;
}

describe("the quoted line reads back as exactly the recorded arguments", () => {
  const nasty = ["it's", "a b", "", "$x", "`y`", "q\"r", "a;b", "t\tu", "\u2019", "\u2018\u2019", "x'y'z", "back\\slash", "*", "{a,b}", "caf\u00E9", "--", "-", "a=b", "=", "~", "a#b", "!"];
  // A small seeded generator, so a failure repeats.
  const generator = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };

  it("holds for awkward arguments, in both shells", () => {
    const random = generator(20261124);
    const alphabet = [..."ab 1_-./:='\"$`;&|<>(){}[]*?~#!,@\\\t\u2018\u2019\u00E9"];
    const corpus: string[][] = [];
    for (let row = 0; row < 400; row += 1) {
      const count = 1 + Math.floor(random() * 5);
      corpus.push(Array.from({ length: count }, () => {
        if (random() < 0.15) return nasty[Math.floor(random() * nasty.length)];
        return Array.from({ length: Math.floor(random() * 9) }, () => alphabet[Math.floor(random() * alphabet.length)]).join("");
      }));
    }
    for (const argv of corpus) {
      // A line made only of spaces is not a command, and a leading empty argument cannot be told apart from none by this reader.
      expect(readPosix(commandLine(argv, "bash")), JSON.stringify(argv)).toEqual(argv);
      expect(readPowerShell(commandLine(argv, "powershell")), JSON.stringify(argv)).toEqual(argv);
    }
  });

  it("holds for a real LibreLane command", () => {
    const argv = ["librelane", "--flow", "Classic", "--manual-pdk", "--pdk-root", "/opt/siliconbench/pdks", "--pdk", "sky130A",
      "--run-tag", "run 1", "/mnt/c/Users/Ada Lovelace/Chips/counter/config.json"];
    expect(commandLine(argv, "bash")).toBe("librelane --flow Classic --manual-pdk --pdk-root /opt/siliconbench/pdks --pdk sky130A --run-tag 'run 1' '/mnt/c/Users/Ada Lovelace/Chips/counter/config.json'");
    expect(readPosix(commandLine(argv, "bash"))).toEqual(argv);
    expect(readPowerShell(commandLine(argv, "powershell"))).toEqual(argv);
  });
});

// ------------------------------------------------------------------------------------------ secrets

describe("secrets are never shown or copied", () => {
  it.each([
    ["a password flag and its value", ["tool", "--password", "hunter2", "--out", "x"], ["tool", "--password", "<secret>", "--out", "x"], 1],
    ["a flag with an equals sign", ["tool", "--api-key=abc123", "--token=zzz"], ["tool", "--api-key=<secret>", "--token=<secret>"], 2],
    ["a single dash", ["tool", "-token", "abc"], ["tool", "-token", "<secret>"], 1],
    ["an assignment whose name says so", ["env", "GITHUB_TOKEN=ghp_abc", "API_KEY=zzz", "PATH=/bin"], ["env", "GITHUB_TOKEN=<secret>", "API_KEY=<secret>", "PATH=/bin"], 2],
    ["credentials in a URL", ["git", "clone", "https://ada:pa55@host.example/x.git"], ["git", "clone", "https://<credentials>@host.example/x.git"], 1],
    ["a bearer header", ["curl", "-H", "Authorization: Bearer abcdefghijklmnop123"], ["curl", "-H", "Authorization: Bearer <secret>"], 1],
    ["a well-known token format", ["tool", "ghp_" + "0123456789abcdef".repeat(3)], ["tool", "<secret>"], 1],
    ["a key with a plain number", ["tool", "--key", "3", "--key-size=2048"], ["tool", "--key", "3", "--key-size=2048"], 0],
    ["an empty value", ["tool", "--password="], ["tool", "--password="], 0],
    ["a flag that only contains the word in another word", ["tool", "--keep-going", "--author", "ada"], ["tool", "--keep-going", "--author", "ada"], 0],
    ["a value that is already hidden", ["tool", "--password", "<secret>"], ["tool", "--password", "<secret>"], 0],
    ["nothing at all", ["librelane", "--flow", "Classic"], ["librelane", "--flow", "Classic"], 0],
  ])("%s", (_what, argv, expected, hidden) => {
    const result = maskSecrets(argv as string[]);
    expect(result.argv).toEqual(expected);
    expect(result.hidden).toBe(hidden);
    expect(result.argv).toHaveLength(argv.length);                // an argument is replaced, never dropped
  });

  it("is applied before anything is shown or copied, and says how many values were hidden", async () => {
    setShell("bash");
    await show(<CopyCommand argv={["tool", "--password", "hunter2", "--token=abc12345"]} label="Command as run" />);
    expect(commandText()).toBe("tool --password '<secret>' '--token=<secret>'");
    expect(container.textContent).not.toContain("hunter2");
    expect(container.textContent).not.toContain("abc12345");
    expect(container.querySelector(".cc-note")!.textContent).toContain("2 values were hidden");
    await click(button(/^Copy command/));
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0][0]).toBe("tool --password '<secret>' '--token=<secret>'");
    expect(writeText.mock.calls[0][0]).not.toContain("hunter2");
  });
});

// ---------------------------------------------------------------------------------------- the control

describe("the copy control", () => {
  const argv = ["librelane", "--flow", "Classic", "--run-tag", "run 1", "C:\\Chips\\counter\\config.json"];

  it("shows the command in the shell of this PC and nothing when there is no command", async () => {
    await show(<CopyCommand argv={null} />);
    expect(container.innerHTML).toBe("");
    await show(<CopyCommand argv={[]} />);
    expect(container.innerHTML).toBe("");
    await show(<CopyCommand argv={argv} label="Command of run asic-1" />);
    expect(commandText()).toBe(commandLine(argv, detectShell()));
    expect(container.querySelector(".cc-label")!.textContent).toBe("Command of run asic-1");
  });

  it("offers PowerShell and bash as a toggle, and the text follows it", async () => {
    await show(<CopyCommand argv={argv} />);
    const group = container.querySelector('[role="group"][aria-label^="Quote"]')!;
    expect(group.querySelectorAll("button")).toHaveLength(2);
    await click(button("PowerShell", group));
    expect(button("PowerShell", group).getAttribute("aria-pressed")).toBe("true");
    expect(button("bash", group).getAttribute("aria-pressed")).toBe("false");
    expect(commandText()).toBe("librelane --flow Classic --run-tag 'run 1' C:\\Chips\\counter\\config.json");
    await click(button("bash", group));
    expect(button("bash", group).getAttribute("aria-pressed")).toBe("true");
    expect(commandText()).toBe("librelane --flow Classic --run-tag 'run 1' 'C:\\Chips\\counter\\config.json'");
  });

  it("copies exactly the text it shows, announces it, and forgets it when the style changes", async () => {
    await show(<CopyCommand argv={argv} label="Command as run" />);
    setShell("powershell");
    await act(async () => undefined);
    const shown = commandText();
    expect(shown).toBe("librelane --flow Classic --run-tag 'run 1' C:\\Chips\\counter\\config.json");
    const onCopied = vi.fn();
    await show(<CopyCommand argv={argv} label="Command as run" onCopied={onCopied} />);
    expect(container.querySelector(".cc-status")!.textContent).toBe("");
    await click(button(/^Copy command as run for PowerShell$/));
    expect(writeText).toHaveBeenCalledWith(shown);
    expect(container.querySelector(".cc-status")!.textContent).toBe("Copied the PowerShell command.");
    expect(button(/Copy command as run/).textContent).toBe("Copied");
    expect(onCopied).toHaveBeenCalledWith(shown, "powershell");
    await click(button("bash"));                                  // another style is not what was copied
    expect(container.querySelector(".cc-status")!.textContent).toBe("");
    await click(button(/^Copy command as run for bash$/));
    expect(writeText).toHaveBeenLastCalledWith("librelane --flow Classic --run-tag 'run 1' 'C:\\Chips\\counter\\config.json'");
  });

  it("says so, and leaves the text selected, when the clipboard refuses or is missing", async () => {
    for (const behaviour of ["refuses", "missing"] as const) {
      fakeClipboard(behaviour);
      await show(<CopyCommand argv={["tool", "x"]} shell="bash" />);
      await click(button(/^Copy command/));
      expect(container.querySelector(".cc-status")!.textContent, behaviour).toContain("The clipboard is not available here");
      expect(window.getSelection()?.toString().trim(), behaviour).toBe("tool x");
      await show(<CopyCommand argv={["tool", "y"]} shell="bash" />);   // another command: the message goes
      expect(container.querySelector(".cc-status")!.textContent).toBe("");
    }
  });

  it("is reachable from the keyboard: real buttons, a focusable text and a live region", async () => {
    await show(<CopyCommand argv={argv} />);
    const stops = [...container.querySelectorAll<HTMLElement>("button, [tabindex]")];
    expect(stops.every(item => item.tabIndex >= 0)).toBe(true);
    expect(container.querySelector(".cc-text")!.getAttribute("tabindex")).toBe("0");
    expect(container.querySelector(".cc-text")!.getAttribute("aria-label")).toMatch(/^Command as run, quoted for (PowerShell|bash)$/);
    expect(container.querySelector('.cc-status[role="status"]')).not.toBeNull();
    expect(container.querySelector(".cc-copy")!.getAttribute("aria-label")).toMatch(/^Copy command as run for /);
  });

  it("shares the quoting style between every command on the page and remembers it", async () => {
    await show(<><CopyCommand argv={["a b"]} label="First" /><CopyCommand argv={["c d"]} label="Second" /></>);
    await click(button("PowerShell", container.querySelectorAll('[role="group"][aria-label^="Quote"]')[0]));
    expect(container.querySelectorAll(".cc")[1].getAttribute("data-shell")).toBe("powershell");
    expect(window.localStorage.getItem("nanomuck.copyShell")).toBe("powershell");
    resetShell();
    await act(async () => undefined);
    expect(container.querySelectorAll(".cc")[0].getAttribute("data-shell")).toBe("powershell");   // read back from storage
  });

  it("works when storage is blocked", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    resetShell();
    await show(<CopyCommand argv={["a b"]} />);
    await click(button("PowerShell"));
    expect(container.querySelector(".cc")!.getAttribute("data-shell")).toBe("powershell");
  });
});

describe("copying", () => {
  it("falls back to the older route and reports a refusal of both", async () => {
    fakeClipboard("missing");
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", { value: execCommand, configurable: true });
    expect(await copyToClipboard("text")).toBe(true);
    expect(execCommand).toHaveBeenCalledWith("copy");
    execCommand.mockReturnValue(false);
    expect(await copyToClipboard("text")).toBe(false);
    Reflect.deleteProperty(document, "execCommand");
    expect(await copyToClipboard("text")).toBe(false);
  });
});

describe("a run's recorded commands", () => {
  it("shows one copy control for one command and says what the record does not hold", async () => {
    await show(<RecordedCommands commands={[["verilator", "--binary"]]} />);
    expect(container.querySelectorAll(".cc")).toHaveLength(1);
    expect(container.querySelector(".cc-label")!.textContent).toBe("Command as run");
    expect(await textWithInfo(container.querySelector(".cc-limits"))).toContain("Its folder and environment are not recorded");
    expect(container.textContent).not.toContain("Copy all");
  });

  it("numbers several, copies each, and copies all of them one per line in the chosen style", async () => {
    setShell("bash");
    await show(<RecordedCommands commands={[["yosys", "-p", "read_verilog a.v; synth"], ["librelane", "x"], []]} label="Step" />);
    expect([...container.querySelectorAll(".cc-label")].map(item => item.textContent)).toEqual(["Step 1 of 2", "Step 2 of 2"]);
    await click(button("Copy all 2"));
    expect(writeText).toHaveBeenCalledWith("yosys -p 'read_verilog a.v; synth'\nlibrelane x");
    expect(container.textContent).toContain("Copied 2 commands, one per line.");
  });

  it("shows nothing for a run that recorded no command", async () => {
    await show(<RecordedCommands commands={[]} />);
    expect(container.innerHTML).toBe("");
    await show(<RecordedCommands commands={null} />);
    expect(container.innerHTML).toBe("");
  });
});

describe("the exact settings link", () => {
  it("shows the settings digest in short and offers the exact settings when there are some to show", async () => {
    const onShow = vi.fn();
    const digest = "9f2c0b7a4d1e8c3b5a6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b";
    await show(<SettingsDigest digest={digest} onShow={onShow} />);
    expect(container.querySelector("code")!.textContent).toBe("9f2c0b7a4d1e");
    expect(container.querySelector("code")!.getAttribute("title")).toBe(digest);
    await click(button("Show exact settings"));
    expect(onShow).toHaveBeenCalledTimes(1);
  });

  it("says when no digest was recorded, offers the link only when it can be followed, and is silent with neither", async () => {
    await show(<SettingsDigest digest={null} onShow={() => undefined} showLabel="Show exact settings (config.json)" />);
    expect(container.textContent).toContain("No digest of the settings was recorded for this run.");
    expect(button("Show exact settings (config.json)")).toBeTruthy();
    await show(<SettingsDigest digest="abc123" />);
    expect(container.querySelector("button")).toBeNull();
    await show(<SettingsDigest />);
    expect(container.innerHTML).toBe("");
  });
});

describe("the shell this PC most likely uses", () => {
  it.each<[string, string, Shell]>([
    ["Win32", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130", "powershell"],
    ["MacIntel", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", "bash"],
    ["Linux x86_64", "Mozilla/5.0 (X11; Linux x86_64)", "bash"],
  ])("%s", (platform, agent, expected) => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(agent);
    expect(detectShell()).toBe(expected);
  });
});

describe("a command that was recorded as text", () => {
  it("hides secrets in it the same way, and says so", () => {
    expect(maskText("openroad -exit x.tcl")).toEqual({ text: "openroad -exit x.tcl", hidden: 0 });
    expect(maskText("tool --password hunter2 --out x")).toEqual({ text: "tool --password <secret> --out x", hidden: 1 });
    expect(maskText("tool --api-key=abc123 --token 'a b c'")).toEqual({ text: "tool --api-key=<secret> --token <secret>", hidden: 2 });
    expect(maskText("env GITHUB_TOKEN=ghp_abc API_KEY=zzz PATH=/bin")).toEqual({ text: "env GITHUB_TOKEN=<secret> API_KEY=<secret> PATH=/bin", hidden: 2 });
    expect(maskText("git clone https://ada:pa55@host/x.git").text).toBe("git clone https://<credentials>@host/x.git");
    expect(maskText("curl -H 'Authorization: Bearer abcdefghijklmnop123'").text).toBe("curl -H 'Authorization: Bearer <secret>'");
    expect(maskText("--keep-going --verbose").hidden).toBe(0);
  });

  it("is copied exactly as the tool wrote it, without a trailing new line", async () => {
    await show(<CopyText text={"openroad -exit detailed_route.tcl\n"} label="Recorded command" />);
    expect(commandText()).toBe("openroad -exit detailed_route.tcl");
    await click(button("Copy recorded command"));
    expect(writeText).toHaveBeenCalledWith("openroad -exit detailed_route.tcl");
    expect(container.querySelector(".cc-status")!.textContent).toBe("Copied the command.");
    await show(<CopyText text={"  \n"} />);
    expect(container.innerHTML).toBe("");
  });

  it("never copies a secret it hid", async () => {
    await show(<CopyText text="tool --password hunter2" />);
    expect(container.textContent).not.toContain("hunter2");
    await click(button(/^Copy/));
    expect(writeText).toHaveBeenCalledWith("tool --password <secret>");
    expect(container.querySelector(".cc-note")!.textContent).toContain("1 value was hidden");
  });
});

describe("what a run kept of how it was started", () => {
  const record = (over: Partial<Job> = {}) => ({
    commands: [["librelane", "--flow", "Classic", "--run-tag", "asic-1", "config.json"]], generatedConfig: ".wafersmith/runs/asic-1/design/config.json",
    artifacts: [{ name: "config.json", path: ".wafersmith/runs/asic-1/design/config.json", mediaType: "application/json" }],
    settingsDigest: "9f2c0b7a4d1e8c3b5a6d", ...over,
  }) as Pick<Job, "commands" | "generatedConfig" | "artifacts" | "settingsDigest">;

  it("finds the file that holds the exact settings, and the folder the command was started in", () => {
    expect(settingsArtifact(record())).toEqual({ name: "config.json", path: ".wafersmith/runs/asic-1/design/config.json", mediaType: "application/json" });
    expect(settingsArtifact(record({ artifacts: [] }))).toEqual({ name: "config.json", path: ".wafersmith/runs/asic-1/design/config.json", mediaType: "application/json" });
    expect(settingsArtifact(record({ generatedConfig: ".wafersmith/runs/x/config.mk", artifacts: [] }))?.mediaType).toBe("text/plain");
    expect(settingsArtifact(record({ generatedConfig: null }))).toBeNull();
    expect(startedIn(record())).toBe(".wafersmith/runs/asic-1/design");
    expect(startedIn(record({ commands: [["verilator", "--binary"]] }))).toBeNull();          // not next to its configuration
    expect(startedIn(record({ generatedConfig: null }))).toBeNull();
    expect(startedIn(record({ generatedConfig: "config.json" }))).toBe(".");
  });

  it("offers the commands, the digest and the settings, closed to start with", async () => {
    setShell("bash");
    const onOpen = vi.fn();
    const run = record();
    await show(<RunRecordDetails job={run} onOpen={onOpen} />);
    const details = container.querySelector<HTMLDetailsElement>("details.cc-record")!;
    expect(details.open).toBe(false);
    expect(details.querySelector("summary")!.textContent).toBe("How this run was started");
    expect(commandText()).toBe("librelane --flow Classic --run-tag asic-1 config.json");
    expect(details.textContent).toContain("Settings digest 9f2c0b7a4d1e");
    expect(await textWithInfo(details)).toContain("started next to its configuration, inside the project folder");
    expect(details.textContent).toContain("Started in .wafersmith/runs/asic-1/design");
    await click(button("Show exact settings (config.json)"));
    expect(onOpen).toHaveBeenCalledWith(run, { name: "config.json", path: ".wafersmith/runs/asic-1/design/config.json", mediaType: "application/json" });
  });

  it("says what is missing instead of inventing it", async () => {
    await show(<RunRecordDetails job={record({ commands: [], generatedConfig: null, settingsDigest: null, artifacts: [] })} />);
    expect(container.textContent).toContain("No command has been recorded for this run.");
    expect(container.textContent).toContain("No digest of the settings was recorded for this run.");
    expect(container.querySelector(".cc-text")).toBeNull();
    expect(container.querySelector(".cc-link")).toBeNull();
    await show(<RunRecordDetails job={record({ generatedConfig: null, artifacts: [] })} />);
    expect(container.textContent).toContain("recorded a digest of its settings, not the settings");
    expect(container.querySelector(".cc-link")).toBeNull();                      // no link to something that is not there
    await show(<RunRecordDetails job={{ commands: undefined, generatedConfig: null, artifacts: undefined, settingsDigest: undefined } as unknown as Job} />);
    expect(container.textContent).toContain("No command has been recorded for this run.");
  });
});

// ------------------------------------------------------------------------------ where a run is shown

describe("every place a run's command is shown offers it to copy", () => {
  const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  const configPath = ".wafersmith/runs/asic-1/design/config.json";
  const asicJob = {
    id: "asic-1", kind: "asic_flow", status: "succeeded", stage: "complete", projectRoot: "/p", projectName: "P", createdAt: "2026-10-11T00:00:00Z",
    startedAt: null, completedAt: null, commands: [["librelane", "--flow", "Classic", "--run-tag", "run 1", "config.json"]],
    toolVersions: { librelane: "3.0.14" }, logs: [], settingsDigest: "9f2c0b7a4d1e8c3b5a6d", generatedConfig: configPath,
    artifacts: [{ name: "config.json", path: configPath, mediaType: "application/json" }],
  } as unknown as Job;
  beforeEach(() => { setShell("bash"); vi.mocked(api.listPipelines).mockReset(); vi.mocked(api.getPipeline).mockReset(); });

  it("the run output of a simulation: every command, as run", async () => {
    const tool: ToolStatus = { name: "verilator", available: true, version: "Verilator 5.020", detail: "" };
    const simulation = { ...asicJob, id: "sim-1", kind: "simulation", commands: [["verilator", "--binary", "-o", "my sim"], ["./obj_dir/Vtop", "+seed=1"]],
      generatedConfig: null, settingsDigest: null, artifacts: [], logs: ["compiling"] } as unknown as Job;
    await show(<RunOutputPanel domain="digital" toolName="Verilator" tool={tool} job={simulation} runLabel="Simulate" busy={false}
      onRun={vi.fn()} onStop={vi.fn()} onOpen={vi.fn()} onRuntimeSetup={vi.fn()} />);
    const technical = container.querySelector(".simulation-technical")!;
    expect([...technical.querySelectorAll(".cc-text")].map(item => item.textContent)).toEqual(["verilator --binary -o 'my sim'", "./obj_dir/Vtop +seed=1"]);
    await click(button("Copy all 2", technical));
    expect(writeText).toHaveBeenCalledWith("verilator --binary -o 'my sim'\n./obj_dir/Vtop +seed=1");
    await show(<RunOutputPanel domain="digital" toolName="Verilator" tool={tool} job={{ ...simulation, commands: [] } as Job} runLabel="Simulate" busy={false}
      onRun={vi.fn()} onStop={vi.fn()} onOpen={vi.fn()} onRuntimeSetup={vi.fn()} />);
    expect(container.textContent).toContain("No command has been recorded for this run.");
  });

  it("the run review: the command, the digest and a link that opens the exact settings", async () => {
    const review: RunFindings = { jobId: "asic-1", status: "succeeded", checks: [], events: [], snapshots: [], reports: [], markers: [],
      coverage: { logsScanned: 0, limitedFiles: [], note: "Checks are recorded evidence." } };
    vi.mocked(api.listJobs).mockResolvedValue([asicJob]);
    vi.mocked(api.runFindings).mockResolvedValue(review);
    const onOpen = vi.fn();
    await show(<RunReview root="/p" descriptorPath="/p/p.sbproj" onOpen={onOpen} />);
    await settle();
    const details = container.querySelector("details.cc-record")!;
    expect(details.querySelector(".cc-text")!.textContent).toBe("librelane --flow Classic --run-tag 'run 1' config.json");
    expect(details.textContent).toContain("Settings digest 9f2c0b7a4d1e");
    await click(button("Show exact settings (config.json)"));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: "asic-1" }), { name: "config.json", path: configPath, mediaType: "application/json" });
    await click(button(/^Copy command as run for bash$/, details));
    expect(writeText).toHaveBeenCalledWith("librelane --flow Classic --run-tag 'run 1' config.json");
  });

  it("the results library: every run lists how it was started", async () => {
    vi.mocked(api.listJobs).mockResolvedValue([asicJob, { ...asicJob, id: "asic-2", runName: "Second", generatedConfig: null, settingsDigest: null, artifacts: [] } as unknown as Job]);
    await show(<ResultsBrowser root="/p" descriptorPath="/p/p.sbproj" onOpen={vi.fn()} onPin={vi.fn()} onReview={vi.fn()} />);
    await settle();
    const articles = [...container.querySelectorAll(".result-run-navigation article")];
    expect(articles).toHaveLength(2);
    for (const article of articles) expect(article.querySelector("details.cc-record .cc-text")!.textContent).toContain("librelane --flow Classic");
    expect(articles[0].querySelector(".cc-link")!.textContent).toBe("Show exact settings (config.json)");
    expect(articles[1].querySelector(".cc-link")).toBeNull();
  });

  it("the RTL to GDS record: the command line used, and a link to the resolved configuration", async () => {
    const record = structuredClone(pipelineCounter) as unknown as PipelineRecord;
    record.command = ["librelane", "--flow", "Classic", "--run-tag", "run 1", "config.json"];
    const resolved = { name: "resolved.json", step: null, path: ".wafersmith/runs/asic-bcdfa72c3478/design/runs/x/resolved.json", bytes: 10, mediaType: "application/json", role: "config", jobId: "asic-bcdfa72c3478" };
    record.stages.at(-1)!.artifacts = [...record.stages.at(-1)!.artifacts, resolved];
    vi.mocked(api.listPipelines).mockResolvedValue({ runs: [] });
    vi.mocked(api.getPipeline).mockResolvedValue(record);
    const onOpenArtifact = vi.fn();
    const project = { descriptorPath: "C:/p/m1.sbproj", descriptor: { schemaVersion: 1, name: "m1", asic: { flow: "librelane", pdk: "sky130A" } } } as unknown as PipelinePanelProps["project"];
    await show(<PipelinePanel project={project} onOpenArtifact={onOpenArtifact} />);
    await settle();
    const technology = [...container.querySelectorAll("section")].find(item => item.querySelector("h3")?.textContent === "Tools and technology")!;
    const command = technology.querySelector("details:last-of-type")!;
    expect(command.querySelector("summary")!.textContent).toBe("Command line used");
    expect(command.querySelector(".cc-text")!.textContent).toBe("librelane --flow Classic --run-tag 'run 1' config.json");
    expect(command.hasAttribute("open")).toBe(false);
    await click(button("Show exact settings (the resolved configuration)", command));
    expect(onOpenArtifact).toHaveBeenCalledWith("asic-bcdfa72c3478", { name: "resolved.json", path: resolved.path, mediaType: "application/json" });
    await click(button(/^Copy command as run for bash$/, command));
    expect(writeText).toHaveBeenCalledWith("librelane --flow Classic --run-tag 'run 1' config.json");
    // a record whose build kept no resolved configuration offers no link to one
    const bare = structuredClone(pipelineCounter) as unknown as PipelineRecord;
    bare.command = ["librelane", "--flow", "Classic"];
    vi.mocked(api.getPipeline).mockResolvedValue(bare);
    await act(async () => { root!.unmount(); });
    root = createRoot(container);
    await show(<PipelinePanel project={project} onOpenArtifact={onOpenArtifact} />);
    await settle();
    expect(container.textContent).toContain("Command line used");
    expect(container.textContent).not.toContain("Show exact settings");
  });

  it("the build steps: the exact LibreLane command and each step's own recorded command", async () => {
    const step = (index: number, status: FlowStep["status"]): FlowStep => ({
      index, id: `Step.${index}`, name: `Step ${index}`, slug: `step-${index}`, status, runtime: null, directory: `d/${index}`,
      commands: status === "failed" ? "openroad -exit detailed_route.tcl\n" : null, truncatedFiles: 0, files: [],
      debug: { cd: "cd /tmp/x", eject: "eject", rerun: "rerun" },
    });
    const steps: JobSteps = { jobId: "asic-1", status: "failed", runDirectory: "d", scratchAlias: "/tmp/x", command: ["librelane", "--flow", "Classic", "config.json"],
      debugAliasSupported: false, flowFiles: [], steps: [step(1, "completed"), step(2, "failed")] };
    vi.mocked(api.jobSteps).mockResolvedValue(steps);
    await show(<StepInspector job={{ ...asicJob, status: "failed" } as Job} onOpenOutput={vi.fn()} onRunTo={vi.fn()} onClose={vi.fn()} />);
    await settle();
    const exact = [...document.body.querySelectorAll("details")] /* the dialog renders in a portal */.find(item => item.querySelector("summary")?.textContent === "Exact LibreLane command")!;
    expect(exact.querySelector(".cc-text")!.textContent).toBe("librelane --flow Classic config.json");
    const detail = document.body.querySelector('[aria-label="Step 2"]')!;
    expect(detail.querySelector(".cc-text")!.textContent).toBe("openroad -exit detailed_route.tcl");
    await click(button("Copy recorded command", detail));
    expect(writeText).toHaveBeenCalledWith("openroad -exit detailed_route.tcl");
  });
});
