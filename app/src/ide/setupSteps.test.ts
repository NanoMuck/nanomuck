import { describe, expect, it } from "vitest";
import type { RuntimeSetupState } from "../types";
import { lastLine, retries, retryWords, setupEnd, setupIsActive, setupProgress, silence, triesAgain, QUIET_MS, LOOK_MS, RETRY_LONG_MS } from "./setupSteps";

// Node built-ins have no types in this app's tsconfig; the test runs in Node.
// @ts-ignore
const { readFileSync } = await import("node:fs");
const script = (name: string) => readFileSync(`../runtime/windows/${name}`, "utf8") as string;

const plan = ({ ubuntu = true, tools = "--full", sky = "--sky130", name = "NanoMuck" } = {}) => [
  ["wsl.exe", "--install", "--no-distribution", "--web-download"], ["wsl.exe", "--update", "--web-download"],
  ...(ubuntu ? [["wsl.exe", "--install", "Ubuntu-24.04", "--name", name, "--location", "D:\\NanoMuck\\wsl", "--version", "2"]] : []),
  ["wsl.exe", "--distribution", "NanoMuck", "--user", "root", "--exec", "bash", "provision-eda.sh", sky, tools]];
const state = (patch: Partial<RuntimeSetupState> = {}): RuntimeSetupState => ({ platform: "windows", supported: true, wslInstalled: false, distributionInstalled: false, distributionName: "NanoMuck",
  installLocation: null, status: "starting", progress: 0, detail: "", commands: plan(), logs: [], error: null, updatedAt: "2026-12-26T10:00:00Z", ...patch });
const shown = (patch: Partial<RuntimeSetupState>) => {
  const progress = setupProgress(state(patch))!;
  return { at: `${progress.current} of ${progress.steps.length}`, done: progress.done, states: progress.steps.map(step => step.state).join(" "), labels: progress.steps.map(step => step.label), now: progress.now };
};

describe("the steps of a setup", () => {
  it("follow the record from the first question to the last check", () => {
    expect(shown({ status: "starting", detail: "Checking WSL (can take a minute)" })).toMatchObject({ at: "1 of 5", done: 0, states: "running waiting waiting waiting waiting" });
    expect(shown({ status: "installing_wsl", detail: "Installing Windows Subsystem for Linux" })).toMatchObject({ at: "2 of 5", done: 1, now: "Windows turns on WSL, its part that runs Linux programs." });
    expect(shown({ status: "installing_distribution", detail: "Downloading Ubuntu into the selected location" })).toMatchObject({ at: "3 of 5", done: 2 });
    expect(shown({ status: "installing_toolchain", detail: "Installing LibreLane, OpenROAD, and analog tools" })).toMatchObject({ at: "4 of 5", done: 3, now: "Linux starts." });
    expect(shown({ status: "verifying", detail: "Verifying the managed environment" })).toMatchObject({ at: "5 of 5", done: 4, states: "done done done done running", now: "Each chip tool is started once, to see that it answers." });
    for (const status of ["not_started", "reboot_required", "ready", "failed"] as const) {
      expect(setupProgress(state({ status }))).toBeNull();
      expect(setupIsActive(state({ status }))).toBe(false);
    }
    expect(setupProgress(null)).toBeNull();
  });

  it("names a restart only while WSL still has to be turned on", () => {
    const wsl = (patch: Partial<RuntimeSetupState>) => shown(patch).labels[1];
    expect(wsl({ status: "starting" })).toBe("Turn on or update WSL (may need a restart)");
    expect(wsl({ status: "installing_wsl" })).toBe("Turn on or update WSL (may need a restart)");
    expect(wsl({ status: "installing_wsl", wslInstalled: true })).toBe("Turn on or update WSL");
    expect(wsl({ status: "installing_toolchain", wslInstalled: true })).toBe("Turn on or update WSL");
  });

  it("are only those that this run has", () => {
    const repair = shown({ status: "installing_toolchain", commands: plan({ ubuntu: false }), detail: "Installing base packages" });
    expect(repair).toMatchObject({ at: "3 of 4", labels: ["Check Windows", "Turn on or update WSL (may need a restart)".replace(" (may need a restart)", ""), "Install the chip tools", "Check everything"] });
    // Linux from the time of an earlier name of the program is used as it is: the download of the plan does not happen.
    expect(shown({ status: "installing_toolchain", distributionName: "Wafersmith" }).labels).not.toContain("Download Ubuntu, the Linux system");
    const small = shown({ status: "installing_toolchain", commands: plan({ tools: "--minimal", sky: "--no-sky130" }), detail: "Installing base packages" });
    expect(small.labels.slice(-2)).toEqual(["Set up Linux, without the chip tools", "Check that Linux starts"]);
    expect(small.now).toBe("The basic Linux programs.");
    expect(shown({ status: "verifying", commands: plan({ tools: "--minimal" }), detail: "Verifying the managed environment" }).now).toBe("Linux is started once, to see that it works.");
    // A record without a plan: nobody knows what is left out, so nothing is.
    expect(shown({ status: "installing_wsl", commands: [] }).at).toBe("2 of 5");
  });

  it("name each part of the Linux script in plain words, in its order", () => {
    const part = (detail: string, sky = "--sky130") => shown({ status: "installing_toolchain", detail, commands: plan({ sky }) }).now;
    expect(part("Installing base packages")).toBe("Part 1 of 7: the basic Linux programs.");
    expect(part("Installing Nix with the FOSSi binary cache")).toBe("Part 2 of 7: Nix, the program that downloads the chip tools.");
    expect(part("Downloading LibreLane 3.0.14")).toBe("Part 3 of 7: LibreLane, the program that builds chips.");
    expect(part("Downloading the LibreLane-pinned SKY130 PDK")).toMatch(/^Part 4 of 7: OpenROAD, .* then SKY130, .*big download\.$/);
    expect(part("Downloading CACE for Xschem and ngspice")).toMatch(/^Part 5 of 7: CACE/);
    const [chip, analog] = ["Installing OpenROAD, KLayout, Magic and the other chip tools", "Installing Xschem, ngspice and CACE"];
    expect(part(chip)).not.toContain("big download");
    expect(part(analog)).toMatch(/^Part 7 of 7: Xschem/);
    // Without SKY130 the tools of LibreLane come only there: that is the long, silent download then.
    expect(part(chip, "--no-sky130")).toMatch(/^Part 5 of 6: OpenROAD, .*big download\.$/);
    expect(part("Something new")).toBe("Something new");
  });

  it("know every step that the two scripts name", () => {
    const linux = script("provision-eda.sh"), windows = script("setup-wsl.ps1");
    const names = [...linux.slice(0, linux.indexOf("siliconbench-toolchain-doctor <<")).matchAll(/echo "\[nanomuck\] (?!Warning)([^"]+)"/g)].map(match => match[1])
      .filter(name => !name.includes("expected commit"));       // setup stops there: the log and the error say it
    // One line of the script has two names, one for each group of tools.
    const said = names.flatMap(name => name.includes("$environment") ? [...name.matchAll(/echo '([^']+)'/g)].map(match => `Installing ${match[1]}`) : [name.replace("$librelane_release", "3.0.14")]);
    expect(said).toContain("Installing Xschem, ngspice and CACE");
    expect(said.join()).not.toContain("$");
    expect(said.length).toBeGreaterThanOrEqual(8);
    for (const detail of said) for (const sky of ["--sky130", "--no-sky130"]) expect(shown({ status: "installing_toolchain", detail, commands: plan({ sky }) }).now, detail).not.toBe(detail);
    const steps = [...windows.matchAll(/(?:Write-State|Invoke-Logged|Test-WslAvailable) "(starting|installing_wsl|installing_distribution|verifying)" [\d.]+(?: "([^"]+)")?/g)];
    expect(steps.length).toBeGreaterThanOrEqual(8);
    const details = [...steps.flatMap(match => match[2] ? [[match[1], match[2]]] : []), ["starting", "Checking WSL (can take a minute)"], ["installing_wsl", "Checking WSL (can take a minute)"],
      ...[...windows.matchAll(/\$SetupDetail = if \(.*\) \{ "([^"]+)" \} else \{ "([^"]+)" \}/g)].flatMap(match => [["installing_toolchain", match[1]], ["installing_toolchain", match[2]]])];
    for (const [status, detail] of details) expect(shown({ status: status as RuntimeSetupState["status"], detail }).now, detail).not.toBe(detail);
    // The end is told apart by the script's own last sentences.
    for (const sentence of ["WSL2 and the open-source EDA toolchain are ready.", "Digital design is ready.", "The Linux environment is ready. The design tools were not installed"]) expect(windows).toContain(sentence);
    expect(linux).toContain("SKY130 PDK not installed (optional setup choice)");
    expect(windows).toContain("Checking WSL (can take a minute)");
  });
});

describe("the last sign of a setup", () => {
  const at = Date.parse("2026-12-26T10:00:00Z");
  const quiet = (ms: number, patch: Partial<RuntimeSetupState> = {}) => silence(state({ status: "installing_distribution", ...patch }), new Date(at + ms));
  it("is quiet, then worth a look, at the times that the script and the service use", () => {
    expect(quiet(QUIET_MS - 1)).toBeNull();
    expect(quiet(QUIET_MS)).toBe("quiet");
    expect(quiet(LOOK_MS)).toBe("look");
    expect(quiet(-60_000)).toBeNull();                                          // a clock that was changed
    expect(quiet(LOOK_MS, { updatedAt: "" })).toBeNull();
    expect(quiet(LOOK_MS, { status: "starting", detail: "Waiting for Windows administrator approval..." })).toBeNull();   // the setup waits for the person
    // Longer than the check of WSL may take, and as long as the service waits before it calls a setup interrupted.
    const limit = Number(/\$StatusLimitSeconds = (\d+)/.exec(script("setup-wsl.ps1"))![1]) * 1000;
    expect(QUIET_MS).toBeGreaterThan(limit);
    const service = readFileSync("../daemon/nanomuckd/runtime/setup.py", "utf8") as string;
    expect(LOOK_MS).toBe(Number(/INTERRUPTED_AFTER = timedelta\(minutes=(\d+)\)/.exec(service)![1]) * 60_000);
    const lock = Number(/DPkg::Lock::Timeout=(\d+)/.exec(script("provision-eda.sh"))![1]) * 1000;
    expect(LOOK_MS).toBeGreaterThan(lock);
  });
});

describe("a download that Nix tries again", () => {
  const line = "warning: unable to download 'https://cache.example/abc.narinfo': Timeout was reached (28) Operation timed out after 15001 milliseconds with 0 bytes received; retrying in 330 ms";
  it("is told in plain words, and as a matter of the connection only when it goes on", () => {
    const said = (ms: number, text = line) => retryWords(text, ms);
    expect(triesAgain(lastLine(["first", line, " "]))).toBe(true);
    expect(triesAgain(lastLine([line, "copying path '/nix/store/x'"]))).toBe(false);
    expect(triesAgain(lastLine([]))).toBe(false);
    expect(said(0)).toBe("The download server did not answer in time. Setup tries again by itself.");
    expect(said(RETRY_LONG_MS)).toBe("The download server did not answer in time. Setup tries again by itself. It has tried for some minutes now: look at the internet connection. Another network can help.");
    expect(said(0, "warning: unable to download 'https://cache.example/abc': HTTP error 502; retrying in 300 ms")).toBe("A download did not work at once. Setup tries again by itself.");
  });
  it("goes on only while one such line follows the other", () => {
    const at = Date.parse("2026-12-26T10:00:00Z");
    const seen = (ms: number, last = line) => state({ status: "installing_toolchain", logs: ["first", last], updatedAt: new Date(at + ms).toISOString() });
    let tries = retries(null, seen(0));
    expect(tries).toEqual({ since: at, last: at });
    expect(retries(tries, seen(0))).toEqual(tries);                              // the same line, looked at again
    tries = retries(tries, seen(60_000));
    expect(tries).toEqual({ since: at, last: at + 60_000 });
    expect(retries(tries, seen(60_000 + QUIET_MS))).toEqual({ since: at + 60_000 + QUIET_MS, last: at + 60_000 + QUIET_MS });
    expect(retries(tries, seen(61_000, "copying path '/nix/store/x'"))).toBeNull();
  });
});

describe("the end of a setup", () => {
  it("is told apart in words", () => {
    const end = (patch: Partial<RuntimeSetupState>) => setupEnd(state(patch));
    expect(end({ status: "ready", detail: "WSL2 and the open-source EDA toolchain are ready." })).toMatchObject({ tone: "ok", message: "Runtime setup is finished. The chip tools are ready." });
    expect(end({ status: "ready", detail: "Digital design is ready. Xschem, ngspice and CACE could not be installed, so" })).toMatchObject({ tone: "warn", but: "the tools for analog circuits are missing" });
    expect(end({ status: "ready", detail: "The Linux environment is ready. The design tools were not installed; tick" })).toMatchObject({ tone: "warn", but: "without the chip tools" });
    expect(end({ status: "failed", error: "x" })).toMatchObject({ tone: "bad" });
    expect(end({ status: "reboot_required" })).toMatchObject({ tone: "warn" });
    expect(end({ status: "reboot_required", windowsRestarted: true })).toBeNull();      // the setup window opens for that by itself
    expect(end({ status: "not_started" })).toBeNull();
    expect(end({ status: "verifying" })).toBeNull();
  });
});
