# Local trust: the access token and the attach check (SEC-2, SEC-4)

Status 2026-11-24: **built behind a flag, default OFF, evidence class S** (source, unit and browser tests on a
developer machine). The shipped app does not change: without `NANOMUCK_REQUIRE_TOKEN=1` the shell starts and
attaches exactly as before (it now also explains a failed start in a dialog and has the service write a log file:
section 12), and a service started without `NANOMUCK_TOKEN` accepts exactly what it accepted
before. **Nothing here has run in a packaged app or on a clean machine** (class C), and no independent tester has
used it (class I): section 7 says what that needs and section 8 what must be proven before the default changes.
Plan and acceptance: [LTS_RELEASE_CHECKLIST.md](LTS_RELEASE_CHECKLIST.md) items SEC-2 and SEC-4; the browser-facing
rules this sits behind (Host and Origin) are SEC-1, [SECURITY.md](../SECURITY.md).

## 1. What it is for, and what it is not

The service listens on `127.0.0.1:8765`. SEC-1 already refuses other web pages and rebound host names. A client that
sends no `Origin` (a script, another program) is still served, and so is **another Windows user** or any process
that can open a loopback connection. The token closes that: with it on, the service answers only a caller that
holds the 256-bit token its own shell made for this start.

It does **not** defend against code that runs as the same user at the same integrity level: such a process can read
the shell's and the service's environment and memory (Windows allows that by default) and could run the EDA tools
directly. SECURITY.md already puts "an attacker who already has the local user's privileges" out of scope. It also
does not cover the embedded tool viewers (noVNC), which listen on loopback ports of their own with their own
per-session password in the URL, nor `/ws/v1/terminals/*`'s own per-terminal secret (that stays, and is checked
after the token).

## 2. The flag

| Side | Variable | Effect |
| --- | --- | --- |
| Shell | `NANOMUCK_REQUIRE_TOKEN=1` (exactly `1`; `0`, `true`, empty, unset: off) | makes a token, starts the service with it, creates the window only when the service proves it holds it, gives the window the token, refuses a busy port |
| Service | `NANOMUCK_TOKEN` set (non-empty) | requires the token on every request, except the open health answer and the files of the hosted UI |

The shell sets the service's variable **only** when its own flag is on. A developer can start the service by hand
with a token (and then needs the window to be given it, which only the shell does), or with none (the default).
A `NANOMUCK_TOKEN` shorter than 32 hex characters, or not hex, does not switch the protection off: the service
answers every request `503` ("started with a NANOMUCK_TOKEN that is not usable"; WebSocket: close 4411).

## 3. The service (`daemon/nanomuckd/trust.py`, class `TokenGate`)

* **Where the token goes.** Header `X-NanoMuck-Token`, or query parameter `sbtoken` (a browser cannot put a
  header on a WebSocket, an `<img>`, a link or a frame). *The brief said `?token=`; that name is already the terminal
  socket's per-session secret (`/ws/v1/terminals/{id}?token=`), so the service's token has its own name and the
  two are checked independently* (a test pins that `token=<service token>` does not authenticate).
* **Compared** with `hmac.compare_digest` over bytes, against every presented value (the first header, the first
  `sbtoken`), so timing says nothing about which one matched. Missing or wrong: HTTP `401` with
  `WWW-Authenticate: NanoMuck-Token`, `Cache-Control: no-store` and a fixed message; a WebSocket handshake is
  closed before it is accepted (code 4411; 403 on the wire). The refusal happens before routing, so an unknown
  path, `OPTIONS` and `HEAD` are refused too (a browser's CORS preflight is the one exception, see Order).
* **Open.** `GET /api/v1/health` answers `{service, version, revision, tokenRequired: true}` and nothing else,
  so a shell or a command line can tell what it is talking to. With a `?nonce=` of 16 to 64 lower-case hex
  characters it adds `proof` = hex HMAC-SHA256 (key: the token text; message: `nanomuck-health-v1:` + nonce).
  That is how the shell knows a listener holds *its* token without ever sending the token to an unverified
  listener (section 5). *This proof is an addition to the brief; without a nonce the answer is exactly the four
  fields.* With a valid token health is the normal full answer. The files of the UI the service may host (GET and
  HEAD outside `/api` and `/ws`) are open, because the page has to load before it can be given the token; they
  carry no project data. `/docs`, `/redoc` and `/openapi.json` are **not** open.
* **Order.** `TrustBoundary` (Host and Origin, 403) is outermost, then CORS, then `TokenGate`. A browser preflight
  cannot carry a token, so CORS answers it, and lists `X-NanoMuck-Token` as an allowed header only when a token
  is configured; a refusal stays readable by the IDE origin.
* **Never echoed.** The header and `sbtoken` are removed from the request before a handler or error handler sees
  it; no response, job record, evidence file or error contains it; uvicorn's own request lines have the value of
  `sbtoken=` and `token=` replaced by `[redacted]` (a filter installed when a token is set, and whenever the
  service writes its log file, section 12). A response to an
  address that holds the token (an image, a link) is marked `Cache-Control: no-store`, so the browser's cache does
  not keep that address, and the token in it, on disk.

## 4. The window (`app/src/api/token.ts`, `TokenNotice.tsx`)

The shell defines `window.__SB_TOKEN__` before any page script runs (section 5). The page reads it, in memory only
(never local or session storage, a cookie or a URL it stores), and only if it looks like a token. The one place it
shows in the page is the `src` or `href` of an image or link the browser loads by itself (below), which cannot
carry a header. `client.ts` calls `installTokenTransport` once; with no token that returns at once and touches
nothing.

* **fetch**: one wrapper adds the header to every request whose URL is the service's own address (same scheme,
  host and port as the configured HTTP base or events socket), and to no other. Every client in the app uses
  `fetch`, so all are covered; a `401` from the service marks the token refused.
* **WebSocket**: a subclass adds `sbtoken` to the service's socket addresses only (the events socket and the
  terminals).
* **Elements the browser loads itself** cannot send a header: `api.rawFileUrl` carries
  `sbtoken` itself; for an artifact address use `api.browserUrl(url)` (artifact URLs stay plain because callers
  append `?view=true` or `?tail=`). Today that is two components: `OutputViewer` and `FlowPanel`. A third one,
  `HeaterPanel`, was left out of 0.5.0-beta.1 and is not in this source.
  **A new `<img src>`, `<a href>` or `<iframe src>` that points at the service must use it**, or it breaks with the
  token on and nowhere else.
* **Telling the person.** `GET /api/v1/health` is the first thing the page asks. A service that wants a token and
  gets none (or a wrong one) answers with only its name, and `TokenNotice` says so: "This window has no access
  token ... Close NanoMuck, restart the computer and open it again. For development in a browser, start the service
  without NANOMUCK_TOKEN", or "The NanoMuck service refused this window's access token ... close NanoMuck
  completely and open it again". The notice renders nothing in every other case.

## 5. The shell (`src-tauri/src/launch_trust.rs`, hooks in `lib.rs`)

With `NANOMUCK_REQUIRE_TOKEN=1`, `lib.rs` keeps the configured window from being created at start-up and runs:

1. **Token.** 32 bytes from `getrandom` (version 0.3.4, already in the dependency tree through tauri; on Windows
   it calls `ProcessPrng`, the system generator the Rust standard library itself uses), written as 64 lower-case hex
   digits. It lives in memory, is never written to disk, and is also set in the shell's own environment so the
   update check (`updates.rs`) can ask the service whether it is idle. A process the shell starts later may
   inherit it (the service needs it; Windows gives a child the parent's environment unless it is told otherwise).
2. **Look at the port first** (SEC-4). `GET /api/v1/health?nonce=...` with no token, no `Origin`, bounded in time
   (1.5 s) and size (64 KiB). Free: go on. Anything else answers: **stop**, say so in a dialog, change nothing.
   The shell never attaches to a service it did not start (it cannot know that service's token) and never stops
   one. The dialog says which of: not a NanoMuck service; a NanoMuck service of this or another version
   that this window did not start (and whether it uses a token), "NanoMuck has not stopped it. End the process
   nanomuckd.exe in Task Manager (or close the program that started it), then start NanoMuck again".
3. **Start its own service** with `NANOMUCK_TOKEN` in the child's environment only (not on its command line,
   not on disk), hidden window as before.
4. **Wait until the listener proves it is that child**: the answer to a fresh nonce carries the right HMAC proof.
   A squatter that won the race for the port, or a service left over from before, cannot give it, so the token is
   never handed to it. Up to 60 s; if the child ends first the shell says so ("stopped while it was starting").
   Then the version is checked: until 1.0, and for every pre-release, the app and service must be the same release
   (the policy of `nanomuckd/updates/compat.py`), else the shell stops and says "reinstall".
5. **Only then create the window**, with an initialization script that defines `window.__SB_TOKEN__`
   (non-writable, non-configurable, non-enumerable) in the top frame of the IDE's own origins only
   (`tauri.localhost` over http and https, `tauri://localhost`, the dev server on port 1420). Tauri 2.11.6 documents
   that on Windows an initialization script also runs in subframes (project output is shown in frames), and that
   a script should check the origin; the script does both. The window is built on the thread the shell made for
   start-up, not on the main thread: the same documentation says `WebviewWindowBuilder::from_config` deadlocks on
   Windows inside an event handler or a synchronous command. **This path has never run**: it compiles, and the
   pieces around it are tested, but no window has been created this way (section 7).
6. **On quit** it stops the service's whole process tree (`taskkill /T`): the packaged service is a launcher plus
   the service, and a service must not outlive its token.

Dependencies: `src-tauri/Cargo.toml` gains direct entries for `getrandom` and `sha2` (the HMAC; no HMAC crate and
no hand-made SHA-256), both **already in `Cargo.lock`** as dependencies of tauri: nothing new is downloaded or
compiled. `serde_json` (read the health answer) is the dependency the updater work added.

## 6. What was verified (class S, 2026-11-24, this PC)

| Check | Result |
| --- | --- |
| `tests/daemon/test_token.py` (flag off unchanged; on: missing, wrong, right token over HTTP and WebSocket; every route of the OpenAPI inventory and every WebSocket route refuses without it; health open but minimal; constant-time compare; token never echoed; a real service in a child process: preflight, handshake, log, and **a real terminal in the managed WSL runtime: it opens only with both the service's token and its own session secret, runs a command, and its shell has no `NANOMUCK_TOKEN`**; a response to an address that holds the token is `no-store`) and `tests/daemon/test_trust_boundary.py` (SEC-1 rules, plus: a token does not open a foreign origin or a rebound host) | 95 passed (56 + 39) |
| `tests/daemon/test_token.py` also reads `launch_trust.rs`, `token.ts` and `updates.rs` and pins that the three sides use the same variable, header, query, global, proof prefix and IDE origins | included above |
| `app/src/api/token.test.ts`, `client.token.test.ts`, `TokenNotice.test.tsx` | 42 passed (29 + 9 + 4) |
| `cargo test --lib` (pure parts, a fake squatter on real sockets, the RFC 4231 HMAC vectors, the same proof value the daemon's test computes) | 32 `launch_trust` tests passed (and 9 of the update work's), 1 ignored |
| `cargo test --lib -- --ignored` (spawns `.venv\Scripts\nanomuckd.exe` with a token: open answer, proof accepted, another token refused, the port is free again after the tree is stopped, a service without a token answers in full) | 1 passed |
| `app/e2e/token.spec.ts` (7) against a real service started with a token, in Chromium | page without the token: the notice, no data, `Create project` disabled, every other API answer 401; wrong token: the "refused" notice; with the init-script token: connected, project created and reopened after a reload, overview shown, every request carries the header, sockets carry `sbtoken`, nothing refused, **no trace of the token in storage, address, markup, the service's log, its profile or the project**; an image the browser loads by itself loads through `sbtoken=` in its address and the same address without it is refused; a real Verilator simulation job in the managed WSL runtime leaves no trace either; the shared service without a token: no notice, no header, nothing refused |
| flag off, unchanged | whole daemon suite (section 9); final run, one worker: `pipeline.spec.ts` 4 of 4, `readiness.spec.ts` 4 of 4, `inference-lab.spec.ts` 8 of 9 (the one failure is a test that does not wait, section 9) |
| WSL does not forward the variable (measured: `printenv` in the managed distribution, variable set in the caller, `WSLENV` empty) | printed nothing, exit 1: the Linux side of a job does not receive the token |

## 7. Not verified: manual steps for a clean machine (class C) and a tester (class I)

The Tauri launch path, the window with its injected script under WebView2, the squatter and leftover cases, and the
two-user case have **not** run on a packaged app. Steps on a clean Windows 11 image, installed from the CI installer,
signed in as an ordinary user A:

1. `$env:NANOMUCK_REQUIRE_TOKEN = "1"`, then start NanoMuck from that shell. Expect: no window for a few
   seconds, then the window, `Connected`, no red notice; Task Manager shows `NanoMuck.exe` and `nanomuckd.exe`.
2. From another PowerShell as A: `curl.exe -s http://127.0.0.1:8765/api/v1/health` shows only `service`, `version`,
   `revision`, `tokenRequired`; `curl.exe -si http://127.0.0.1:8765/api/v1/runtime/wsl` is `401`. In the window:
   create the Counter project, build to GDSII, open the layout image, open a run's artifact link, reload.
3. As a second Windows user B (switch user, leave A running): the same two `curl` calls give the same answers; B
   cannot use A's service.
4. WebView2: start the shell with `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222`, open
   `http://127.0.0.1:9222/json`, evaluate `typeof window.__SB_TOKEN__` in the page (`"string"`) and in a project
   output frame (`"undefined"`).
5. Squatter: close NanoMuck; run `python -m http.server 8765 --bind 127.0.0.1`; start NanoMuck with the flag.
   Expect the dialog "Port 8765 is in use by a program that is not the NanoMuck service ...", no window, exit
   code 1, and the squatter still running.
6. Leftover: start with the flag, end only `NanoMuck.exe` in Task Manager, start again. Expect the dialog
   "already used by a NanoMuck service ... that this window did not start". End `nanomuckd.exe`; start
   again: it works. A normal quit leaves no `nanomuckd.exe` and a free port.
7. Flag off (the default), same image: the window opens, a leftover service is attached as today, the `curl` calls
   above answer `200`.
8. Update with the flag on: the update check reaches the service (it uses the token from the shell's environment).
9. A tester (class I) uses the flag-on build for a working session on their own design and reports any `401`,
   broken image or link, or dialog.

## 8. Before the default is turned on

* Steps 1 to 8 above pass on a named clean image, unattended, three times in a row (INS-4's lab), and one tester
  (class I) has used it.
* **An orphaned service.** A service whose shell was ended abnormally (crash, Task Manager) keeps its port and its
  lost token, and the next start refuses with the "leftover" dialog until `nanomuckd.exe` is ended. With the flag
  off today the same service would simply be re-attached. A Windows job object that ends the service with the shell
  is the candidate fix. **Not built**; decide before the default changes.
* **Per-user port.** SEC-2 as planned said "per-user port and token". The port stays 8765 (the page's security
  policy and its client name it); a busy port is refused, not worked around. Not built.
* Every place that points an element at the service uses `api.browserUrl` (section 4); the embedded tool viewers are
  a separate surface and need their own decision.
* Every script that talks to the service without a token (the installer smoke test, `scripts/verify_*.py`) must
  start its own service without one, never use the app's.
* Measure what the preflight of every `GET` from a webview costs on the Counter flow (the header makes each one
  non-simple); not measured here.
* **Nothing is on screen while the service starts.** The window is created only after the service has proved
  itself, which takes seconds with the packaged service. A second click on the shortcut in that time finds the first
  start's service on the port and shows the "already used by a NanoMuck service" dialog (flag off: the second
  window just attaches). A start-up window or a single-instance guard is not built.
* The attach check without the token (SEC-4 on its own, with the flag off) would change shipped behaviour: a
  leftover service of another version would no longer be re-attached. It is not enabled; say if it should be.

## 9. Open issues

* **No Tauri window has been created by this code.** Port 8765 on this PC was in use by a `nanomuckd.exe` that
  was already running (0.4.0-alpha.5, started 2026-11-23 from `%LOCALAPPDATA%\NanoMuck\`, not by this work).
  A flag-on shell must refuse that port, and the work must not stop a process it did not start, so the launch path
  could not be run here, even from a debug build. Everything on that path is source, unit tests, and a real service
  started from the venv on a port of its own.
* Two flaky checks seen while proving "flag off, unchanged"; with the flag off the page runs none of the new code
  (the token transport returns at once, the notice renders nothing). One `pipeline.spec.ts` test timed out once on
  a click whose button kept being re-rendered, then passed in the next four runs (not root-caused). One
  `inference-lab.spec.ts` test (`the Portable inference MAC template ...`, owned by the milestone 3 work) counts
  radio buttons with `expect(await stages.count())`, which does not wait for the lab to load: it failed in three of
  four runs, and the page snapshot Playwright keeps shows the three stage radios present a moment later.
* The whole daemon suite (`tests/daemon`, 2026-11-24): 26 failed, 2727 passed, 149 skipped. The 26 are the ones that
  were there before this work and are not in these files: 22 in `test_neuromorphic_analog.py`, 2 in
  `test_example_guides.py`, 2 in `test_packaging.py` (the untracked schema files). One more failed in an earlier run,
  `test_pipeline.py::test_a_flow_without_step_directories_uses_the_jobs_own_stages`, while another agent was editing
  `pipeline.py`; it passed on the next run. `trust.py` and `docs/LOCAL_TRUST.md` are themselves untracked, as the
  SEC-1 files were: nothing here is committed.

## 10. Files, and the hunks in shared files

New: `daemon/nanomuckd/trust.py` (the token rule is in the file SEC-1 made), `tests/daemon/test_token.py`,
`app/src/api/token.ts` and `token.test.ts`, `app/src/api/client.token.test.ts`, `app/src/components/TokenNotice.tsx`,
`token-notice.css` and `TokenNotice.test.tsx`, `app/e2e/token.spec.ts`, `src-tauri/src/launch_trust.rs`, this file.

Hunks in files other work shares: `daemon/nanomuckd/app.py` (the import, `app.add_middleware(TokenGate)` and
`allow_headers=cors_allow_headers()`), `tests/daemon/test_trust_boundary.py` (five added tests), `app/src/api/client.ts`
(the import, `installTokenTransport(...)` after `WS_URL`, `health` through `checkHealthAnswer`, `rawFileUrl`
through `withTokenQuery`, and `api.browserUrl`), `app/src/App.tsx` (the import and `<TokenNotice />`),
`OutputViewer.tsx`, `FlowPanel.tsx` and `HeaterPanel.tsx` (one image or link each through `api.browserUrl`; the heater
screen is not in this source),
`src-tauri/src/lib.rs` (`mod launch_trust`, the switch and `hold_windows_back` before `.build(context)`, the
`launch_trust::start` branch of `setup`, `kill_process_tree` in `stop_daemon`), `src-tauri/Cargo.toml` (`getrandom`,
`sha2`), `SECURITY.md` (one sentence) and the two checklist rows.

## 11. Another switch, off by default: no Nix downloads in the views that only read

Not part of the token or the attach check, and a separate setting: `NANOMUCK_NIX_OFFLINE_READS=1` (exactly `1`;
`0`, `true`, empty, unset: off), read by the service at each check. It applies to the version checks, the LibreLane variable
catalogue and the chip planner's reading of the core's ports: with it Nix may not download or build in them, each has a time
limit and a missing tool environment is said so; without it they run as in 0.5.0-beta.1: Nix may download a missing
environment, and also renews its package index and fetches small helper programs when all of it is there. Builds and analog
simulations start Nix the same way, and this switch does not cover them: see
[the internet after setup](user-guide/RUNTIME_SETUP.md#the-internet-after-setup). It does not change what keeps a
downloaded project's own code from running in these reads, which is always on.
**Not checked on a real managed runtime** ([BETA_VERIFICATION.md](BETA_VERIFICATION.md#12-050-beta2-the-offline-nix-reads-are-an-opt-in)
has the commands of both settings and what to check before turning it on). The app starts its service with the app's own
environment, and a service already listening on the port is reused: after changing the variable, sign out of Windows and in
again.

## 12. With the token off: a failed start is explained, and the service writes a log

Neither part changes which service the window uses: the shell still starts its own only when nothing accepts a TCP
connection on `127.0.0.1:8765`, and otherwise uses what is there. Refusing it stays the owner's decision (section 8).

**The start report** (`src-tauri/src/launch_trust.rs`, `report_start`). A thread of its own looks at the start and shows
at most one dialog. It stops, refuses and closes nothing, and the window opens without waiting for it.

| What happened | What the dialog says |
| --- | --- |
| `nanomuckd.exe` is not there | It names the folder, and says to run the same installer again and not to turn security software off |
| Windows did not start it | What Windows reported |
| It ended before the port answered | The exit code, and the log file if this start wrote to it (the file stays from one start to the next). First the port is asked, up to three times with 5 s each: when the app was opened twice in a row, the service of the other window has it and no dialog is shown |
| The port was in use: NanoMuck of this release | Nothing |
| ... NanoMuck of this release that wants an access token | A service that this window cannot use is still running, and a restart of the computer ends it and a build that still runs. The word token is not used |
| ... NanoMuck of another release | Both versions, and that a restart of the computer ends the old service and a build that still runs |
| ... a clear answer that is not NanoMuck's | Another program uses the port |
| ... no whole answer after three questions of 5 s | Something uses the port; it can be NanoMuck's own service on a busy PC. It is never called another program |

The question is the health request of section 5, step 2: without a token and without anything private.

**The log** (`daemon/nanomuckd/__main__.py`). The shell sets `NANOMUCK_SERVICE_LOG=1` for the service it starts, in both
modes, because it discards the service's output. The service then writes `%LOCALAPPDATA%\NanoMuck\logs\nanomuckd.log`:
first a line with time, version, build and process number, then start, stop, warnings and errors. At 5 MB the file becomes
`nanomuckd.log.1` and a new one starts, also while the service runs. Request lines are left out, because addresses hold
project folders and the diagnostics bundle carries the end of this file; `sbtoken=` and `token=` are blanked in both modes
(WebSocket handshakes are still written). An error message can name a file. A service started by hand writes to its console
as before.

**Evidence class S.** Cargo tests with real sockets and a stand-in process, daemon tests with a real service in a child
process. No dialog was seen in a real window, and no installed app has written the log yet.
