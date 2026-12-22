import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { defineConfig } from "@playwright/test";
import { STAND_IN_PORT, STAND_IN_URL } from "./e2e/standin";

// End-to-end tests: the built UI (app/dist), served by a real nanomuckd on port 8799 (SB_E2E_PORT overrides it, for a second checkout),
// driven in Chromium. Run `npm run build` first, then `npm run e2e`.
//
// Parallel runs (several agents on one machine): SB_E2E_PORT picks the service port (default 8799, the CI value; never
// 8765, the installed application's service) and SB_E2E_PROFILE a private folder that holds the service's settings and
// data, so runs with different values never share a port or a profile. The specs' own helper processes read the same
// settings folder. Without SB_E2E_PROFILE each run gets a new temporary folder. SB_E2E_PORT_OFFSET shifts the ports of
// the specs that start a service of their own, and of the stand-in below (SB_E2E_STANDIN_PORT sets that one alone).
function servicePort(name: string, value: number): number {
  if (!Number.isInteger(value) || value < 1024 || value > 65535 || value === 8765) {
    throw new Error(`${name} must be a port from 1024 to 65535 and never 8765 (the installed service): ${value}`);
  }
  return value;
}
const port = servicePort("SB_E2E_PORT", Number(process.env.SB_E2E_PORT || 8799));
servicePort("The stand-in port (SB_E2E_STANDIN_PORT, SB_E2E_PORT_OFFSET)", STAND_IN_PORT);
const python = resolve(process.cwd(), "..", ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");

// Tests must not run tools in the managed Linux distribution of the person's own NanoMuck: the services that the
// specs use are pointed at a distribution that does not exist, so the tests that need the EDA runtime skip.
// SB_E2E_REAL_TOOLS=1 opts in; NANOMUCK_WSL_DISTRO then chooses the distribution as usual.
// The second service (e2e/standin.ts) is for the tests that must see a ready runtime; it never has the real one.
if (process.env.SB_E2E_REAL_TOOLS !== "1") process.env.NANOMUCK_WSL_DISTRO = "NanoMuck-e2e-not-installed";

// The first service must not read or write the profile of the person's own NanoMuck
// (%LOCALAPPDATA%\NanoMuck: setup record, tool bindings, update settings). Without SB_E2E_PROFILE it gets an
// empty one, made once per run: the workers load this file again and inherit the variable.
process.env.SB_E2E_PROFILE ||= mkdtempSync(join(tmpdir(), "nanomuck-e2e-profile-"));
const profile = resolve(process.env.SB_E2E_PROFILE);
mkdirSync(join(profile, "settings"), { recursive: true });
// Specs also run daemon code themselves (scripts/make_pipeline_fixture.py records a run). That code must read the
// settings the service reads: otherwise the record's input fingerprint carries the runtime generation of an
// installed NanoMuck, and the service shows the run as "Out of date". Daemons that specs start set their own.
// The stand-in keeps a folder of its own inside this one.
process.env.NANOMUCK_SETTINGS_DIR = join(profile, "settings");

export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  retries: 0,
  use: { baseURL: `http://127.0.0.1:${port}`, trace: "retain-on-failure" },
  webServer: [
    {
      command: `"${python}" -m nanomuckd --port ${port}`,
      cwd: "..",
      env: { PYTHONPATH: "daemon", LOCALAPPDATA: profile, NANOMUCK_SETTINGS_DIR: join(profile, "settings") },
      url: `http://127.0.0.1:${port}/api/v1/health`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: `"${python}" app/e2e/standin_service.py --port ${STAND_IN_PORT}`,
      cwd: "..",
      env: { PYTHONPATH: "daemon" },
      url: `${STAND_IN_URL}/api/v1/health`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
