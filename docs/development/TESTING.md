# Testing

From an activated Python environment with `.[dev]` installed:

```text
pytest
ruff check daemon tests
```

From the repository root after `npm install`:

```text
npm test
npm run check
npm run build
```

The Rust shell can be checked with `cargo check --manifest-path src-tauri/Cargo.toml` on a machine with the Tauri system prerequisites. It needs the files that the installer brings along; empty ones are enough for the check:
`src-tauri/resources/nanomuckd.exe` and `work/installer/third-party-licences.zip`.

## End-to-end UI tests

`app/e2e/` drives the built UI in Chromium against a real `nanomuckd`. Playwright
starts that daemon on port 8799 from `.venv`:

```text
npm run build
npx --workspace app playwright install chromium   # once
npm run e2e
```

**The browser tests never use your managed WSL runtime.** `app/playwright.config.ts` points every
service at a distribution that does not exist, so no tool can run, and a test that needs real tools
skips with its reason. Playwright also starts a second service on port 8795
(`app/e2e/standin_service.py`) for the few tests that must see a ready installation: the same
service with its runtime and setup record replaced by recorded values. It runs nothing, refuses to
start `wsl.exe` and keeps its own profile folder. A test chooses it with
`test.use({ baseURL: STAND_IN_URL })` (`app/e2e/standin.ts`).

For a second checkout, `SB_E2E_PORT` moves the first service, `SB_E2E_PORT_OFFSET` shifts the other
ports (the second service and the services some specs start themselves), and
`SB_E2E_STANDIN_PORT` sets the second service's port by itself. The first service gets an empty
profile of its own for each run (`LOCALAPPDATA` and `NANOMUCK_SETTINGS_DIR` in a new temporary
folder), so the tests neither read nor write the profile of an installed NanoMuck;
`SB_E2E_PROFILE` names that folder when you want to look at it.

`SB_E2E_REAL_TOOLS=1` opts in to the real runtime. Then run the tests one at a time:
`npx --workspace app playwright test --workers=1`. Playwright's default is one worker per two cores,
every page the tests open asks the shared service about the runtime, and the tool probes of twelve
pages overlapped: on 2026-11-24 hundreds of `wsl.exe` processes were alive at once, and nine tests
(those that start real tools, and several that only wait for a slow answer) timed out; the same nine
passed when run one at a time.

When the daemon serves the UI from `127.0.0.1` or `localhost`, the UI talks to that same
daemon on whatever port it uses. The tests:

* check that every template group is offered. Before this test existed, the welcome
  screen hid the Tiny Tapeout and process-node templates;
* create projects through the welcome form;
* open the chip project guide and the process-nodes panel;
* check the multi-block "Build block" command.

CI runs them in the `e2e` job and uploads traces when a test fails. Steps that need the
EDA runtime are covered by the native tests below, not here.

## Upgrade safety

`tests/daemon/test_release_compat.py` opens every project descriptor and a job record
exactly as an earlier release wrote them (`tests/daemon/fixtures/release-68adab0`).
`tests/daemon/test_packaging.py` checks that everything the wheel and the Windows build
bundle is tracked by git.


## What often goes wrong

* A shell script that runs in the Linux environment needs LF line ends. On Windows, Python's `write_text`
  writes CRLF, and bash then stops with `set: pipefail: invalid option`. Write such files as bytes
  (`tests/daemon/test_packaging.py` checks the `.sh` files in `runtime/linux` and `runtime/windows`).
* A new sample, schema or runtime script must be named in `scripts/build-windows.ps1` **and** in
  `pyproject.toml`, or the installed program does not have it. `tests/daemon/test_packaging.py` notices a
  missing sample or schema, but not a missing runtime script.
* The unit tests of the window are only the files named in `app/vitest.config.ts`; the tests in `app/e2e/`
  belong to Playwright.
* A run keeps only the last lines of its log (5,000 or 10,000). Judge a tool by its own report files, not by
  the text in the log.
* A skipped real-tool test is not a pass.

## Real-tool integration tests (EDA evidence)

Everything above uses test-double runtimes. They check contracts, path safety
and persistence, but they are **not** evidence that a flow works. The tests that
drive real tools through NanoMuck's own code paths are opt-in:

| Variable | Enables | Needs |
| --- | --- | --- |
| `NANOMUCK_NATIVE_TESTS=1` | Native digital tests (Yosys, Verilator) | Tools on `PATH` (Linux CI installs them) |
| `NANOMUCK_SKY130_TESTS=1` | `tests/daemon/test_native_integration.py`: LibreLane variable catalogue, terminal bridge, Yosys core-port elaboration, structural CDC, GF180/IHP transistor models at every corner | LibreLane, Yosys and SKY130A in the detected runtime (managed WSL on Windows, native on Linux) |
| `NANOMUCK_SKY130_TESTS=1` | `tests/daemon/test_newer_magic.py`: the Magic that draws GF180MCU, its path, the resistor marks, one layout check | As above, one chip build for wafer.space done before, and `NANOMUCK_NATIVE_TESTS=1` too on Windows; otherwise its real-tool tests are skipped |
| `NANOMUCK_SKY130_TESTS=1` | `tests/daemon/test_starter_timing.py`: the timing file of a new project through the timing step before layout, for each process | As above, and `NANOMUCK_NATIVE_TESTS=1` too on Windows. A process that is not installed is skipped |
| `NANOMUCK_SLOW_TESTS=1` (with the above) | Full physical builds: partial digital build, Counter Chip Lab padframe build (`examples/chip-padframe`), the first-chip path (Tiny Tapeout SKY130 tile through precheck, export and repository checks), GF180 and IHP builds, Multi-block Lab (`examples/multi-block`), Chip Blocks Lab (`examples/chip-blocks`, blocks inside the pad ring), Tiny Tapeout GF180 and IHP tiles with their prechecks, wafer.space whole chip with its official precheck, ASAP7 through ORFS | Several minutes per build; the first precheck and ORFS run fetch pinned tools and PDK data once |

Some of these examples are only in the source: the New project list does not offer them
(`SOURCE_ONLY` in `daemon/nanomuckd/projects/templates.py`). Their tests stay.

On Linux, set `NANOMUCK_PDK_ROOT` when the PDK is not under `~/.ciel`.

```text
# Windows (PowerShell), managed WSL runtime installed
$env:NANOMUCK_NATIVE_TESTS="1"; $env:NANOMUCK_SKY130_TESTS="1"; $env:NANOMUCK_SLOW_TESTS="1"
pytest tests/daemon/test_native_integration.py tests/daemon/test_newer_magic.py tests/daemon/test_starter_timing.py -v
```

Before each release, run these on Windows + WSL and on native Linux, and record
the outcome in the release notes.
