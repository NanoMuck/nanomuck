# Updates: one release for the app and its service, signed updates, applied only when it is safe

Date 2026-11-24. Checklist items [UPD-1, UPD-2 and UPD-3](LTS_RELEASE_CHECKLIST.md): **built, verified from source
only** (evidence class S, a developer machine). **UPD-4 (recovery from a failed or interrupted upgrade): built
2026-12-23, checked from source only, never with a real update** (section 9). Nothing here was published, released or installed, and no real signing key exists (the only keys
made were throwaway pairs, outside the repository, for local checks; their private halves were deleted afterwards). The build in
this repository **cannot look for updates yet**: it holds a clearly invalid placeholder for the update signing key and for the update
address, and the desktop shell refuses to contact any server until both are real (section 5). The signature check, the
download and the installation by the real updater on a real signed installer are class C and **have not been run**
(section 8).

The release benchmark this serves: *a new user can install NanoMuck, build an actual GDSII, diagnose a failed run,
and share a project that another user can reproduce.* Updates must never cost a user their running work, their unsaved
edits or their projects, and must never install something nobody signed.

## 1. What is built, and how far it is checked

| | Built | Checked here (class S) | Not checked (needs class C or I) |
| --- | --- | --- | --- |
| **UPD-1** release pair, signed update artifacts | `GET /api/v1/health` carries the pair; `GET /api/v1/updates/pair`; the shell compares versions; Tauri updater plugin 2.12.0 registered; `createUpdaterArtifacts`; `scripts/make-update-manifest.py` | pair states, manifest shape and every refusal (Python, 147 tests); the real plugin refuses a wrong key, a changed installer, an unversioned signature, a signature replayed under another version and a release that is not newer, against a fixture server (Rust, 7 tests); the real Tauri CLI's signatures are accepted by the builder and by the plugin | that a **signed installer from a real release pipeline** installs on a **clean machine** and that the app restarts as the new version |
| **UPD-2** settings | notify, install when idle, off; default notify with automatic checks on; kept per user, never in a project; last check and Check now; release notes | persistence, defaults, damaged files, no write into a project (Python); the three choices, their sentences, the last check, notes as text (vitest, and the real UI against a real daemon); **off performs no request** with a fake transport that fails on any call (vitest) | a network capture of a configured build on a clean machine with the choice set to off |
| **UPD-3** apply only when safe | `GET /api/v1/activity`; one pure decision function; the shell command that asks again and refuses; idle watch | every kind of reason, an unreadable source, the real managers, races (Python, vitest); a real terminal session made the real daemon busy and the window held the update back (section 8.1) | an update attempted during a **real build** on a clean machine; unsaved state outside the code editor |
| **UPD-4** recovery | journal, kept installer, the question at the next start (`src-tauri/src/recovery.rs`) | every state of the journal (Rust, 9 tests) | everything with a real installer (section 9) |

Reproduce everything marked class S with the commands in section 8.

## 2. Release pair (UPD-1)

NanoMuck is two programs in one installer: the **app** (the desktop shell with its window) and the background
**service** (`nanomuckd`). They talk through an API that may change between releases, so a window must not silently
drive a service of another release.

### 2.1 What the service reports

`GET /api/v1/health` keeps every field it had, in the same order (the shell reads `version` from the text), and adds one
block. This is the real answer of a daemon started from this tree:

```json
{"status":"ok","daemon":"nanomuckd","version":"0.4.0-alpha.5","revision":"02aed21","apiVersion":1,
 "uptimeSeconds":0.28,"runtime":{"...":"..."},
 "release":{"appVersion":"0.4.0-alpha.5","daemonVersion":"0.4.0-alpha.5","revision":"02aed21","apiVersion":1,
            "compatibleShell":{"min":"0.4.0-alpha.5","max":"0.4.0-alpha.5","policy":"exact"}}}
```

`appVersion` is the app release this service was built to run with. It equals `daemonVersion` because both are built from
one tree and one version (`tests/daemon/test_packaging.py` keeps every manifest equal); the service cannot see the window,
so the window reports itself (next section).

### 2.2 The pair check

`GET /api/v1/updates/pair?appVersion=&appRevision=` (the window sends its own `__APP_VERSION__` and `__APP_REVISION__`)
answers `{state, title, message, nextStep, app, daemon, compatibleShell, inRange, readiness, checkedAt}`.

| `state` | Meaning | What the person sees |
| --- | --- | --- |
| `match` | Same version, same build | nothing |
| `compatible` | Different releases of one compatible line (from 1.0: same major and minor) | an information card in Settings |
| `restart` | The window is the release the app last started installing (the `applying` marker), the marker is newer than this service's start, and the service is a different release: the update was installed but the old service is still running | **Restart to finish the update**, in Settings and as a button in the status bar |
| `repair` | The two do not match and nothing explains it | **Repair the installation**, in Settings and the status bar |
| `unknown` | The window said nothing, or a build revision could not be read | nothing (readiness shows the evidence) |

**Policy.** Until 1.0, and for every pre-release, a window works only with a service of exactly its own release
(`exact`). From 1.0 a window works with any service of the same major and minor (`minor`). Versions are compared by
Semantic Versioning 2.0.0 precedence (`1.0.0-rc.1` is below `1.0.0`; `0.4.0-alpha.10` is above `0.4.0-alpha.9`); the same
rules are in `daemon/nanomuckd/updates/compat.py`, `app/src/ide/updates.ts` and (for the shell) `launch_trust.rs`,
and a text that is not a version is *not compared* rather than guessed.

**One comparison, not two.** The pair verdict is computed from the readiness report's `app` component
(`nanomuckd.readiness.app_component`, the check of INS-1), reused as it is; `compat.py` adds only the range and the
`restart` explanation. A test swaps the readiness judgement and shows that the pair follows it.

**The `restart` explanation.** Just before it starts an installer the window records the version it is about to install
(`POST /api/v1/updates/applying`) and clears it if the installer did not start. After an update, the new window finds
the service it started before the update still running (the installer's hook normally stops it; if it did not, or the
person cancelled that prompt, the new window attaches to the old one). The marker is what lets the screen say "restart"
instead of "repair". The advice is "quit NanoMuck completely and start it again"; **if the old service survives the
window closing, that does not help**, so both messages add "restart the computer once: that stops the old background
service". This case is part of the clean-machine test (section 8.2).

### 2.3 The shell's own check

`update_support` (the shell command, section 5.3) reads the same `/api/v1/health` and compares its own version with the
service on the port: `same`, `different`, `unreachable` or `unknown`. The window shows that as the fallback when the
service could not be asked. The token/attach work of SEC-2 and SEC-4 (`launch_trust.rs`) applies the same policy before
the shell attaches to a service at all.

## 3. The setting (UPD-2)

| Choice | Stored as | The sentence the person reads | What never happens |
| --- | --- | --- | --- |
| **Tell me when an update is available** (default) | `notify` | NanoMuck looks for updates by itself and tells you here. Nothing is downloaded or installed until you choose Install. | a download or an install without a click |
| **Install updates when NanoMuck is idle** | `install_when_idle` | NanoMuck looks for updates, downloads one and installs it by itself, but only while no build, simulation, terminal or tool session is running and nothing is unsaved. It restarts to finish. *Going back automatically after a failed installation is not built yet: if one fails, you install the newest build by hand.* | an install while anything runs or is unsaved |
| **Never check for updates** | `off` | NanoMuck makes no request to look for updates, not even when you ask. You update by installing a newer build yourself. | any request to the update server |

* **Where.** `updates.json` in the per-user settings folder the daemon already uses for the private tool bindings:
  `NANOMUCK_SETTINGS_DIR` when set, else `%LOCALAPPDATA%\NanoMuck` (`~/.config/NanoMuck` elsewhere); a test
  keeps that rule identical to `design_suite.binding_path`. **Never in a project**: a project that is shared, exported or
  copied does not carry someone's update choice. The screen shows the exact path.
* **Defaults.** `notify`, automatic checking on (`automaticChecks: true`, derived: only `off` is false). The channel
  (`lts`, `preview`, `custom`) uses the toolchain channel names and is **display only**: today every update comes from the
  same place.
* **Routes.** `GET` and `PUT /api/v1/updates/settings` (`PUT` takes `{mode?, channel?}`; a field this version does not
  have is refused with 422); `POST /api/v1/updates/last-check` (the window reports how its check went; the service adds
  the time); `POST /api/v1/updates/applying` and `/applying/clear` (POST because the window is another origin and the CORS
  layer passes GET, POST and PUT only). The install guard of the daemon (`app.py`) lets all of these through while a
  tool installation blocks other changes: a person can always change their own update choice.
* **A damaged or newer file.** A missing file means the defaults. An unreadable file, or a value this version does not
  know, is replaced by the default *on screen* with the reason shown; the next write sets the unreadable file aside as
  `updates.json.corrupt` instead of overwriting it, keeps every key a newer NanoMuck wrote (including its higher
  schema number), and goes through a temporary file and an atomic replace (retried on Windows, where a scanner can hold
  the file).
* **The screen.** Settings, Updates: three radio buttons (the choice is shown at once; **turning updates off also counts
  at once**, while a choice that allows more, install when idle for instance, acts only after the service has kept it),
  the last check (when, how it went, version) and **Check now** unless updates are off, the release notes of an available update,
  why an update is waiting, and the notice for a mismatched pair. A command-palette entry opens it. The release notes
  are shown as plain text: the manifest is not signed (section 6), so its text is never rendered as markup.

### 3.1 Off means no request

The promise is kept at every layer, so no single bug can break it:

1. **The window** (`app/src/ide/updates.ts`): turning it off cancels every timer; `check`, `download` and `apply` stop at
   the setting *before* they touch the shell; the decision asks nobody (not even the local service) when the answer is
   already "no". Test: a shell whose every call fails the test, and a fake transport that fails on any request other than
   the two reads of the person's own settings.
2. **The shell** (`src-tauri/src/updates.rs`, `permit`): before every contact with the update server it reads the saved
   mode from the service and refuses on `off`; **if the mode cannot be read it refuses too** (an unreadable setting must
   not be a licence to ask). It also refuses first when the build holds no real key or address.
3. **The service** (`daemon/nanomuckd/updates`): it imports nothing that can reach a network (a test reads the
   imports of the package); it never contacts an update server, it stores settings and answers questions.
4. **A build with the placeholders** never asks at all (section 5.2).

What is *not* shown here: a packet capture of a configured build. The steps are in section 8.2.

## 4. Applying only when it is safe (UPD-3)

### 4.1 What is running

`GET /api/v1/activity` answers `{idle, reasons: [{kind, id, summary}], checkedAt}`, read from the daemon's own managers
**every time** (no cache; the route runs on the event loop, so it sees one consistent moment). A real answer, with a build
running:

```json
{"idle":false,"reasons":[{"kind":"job","id":"job-fixture","summary":"Counter Lab: chip build (ASIC flow) is running (detailed routing)"}],"checkedAt":"2026-11-24T03:16:19.07Z"}
```

| `kind` | Reported while | Source |
| --- | --- | --- |
| `job` | a job of any kind is queued or running (simulation, analog, layout verification, chip build, characterization, Monte Carlo, signoff, lint, digital verification, microfabrication) or an experiment runs | every job manager, including the ORFS manager and the experiment manager |
| `pipeline` | an RTL-to-GDS run is alive (a run being admitted counts) | `PipelineManager.live_ids` |
| `terminal` | a terminal session is open (it may hold a program the person is using) | `TerminalManager` |
| `native_tool` | Xschem, Magic, KLayout, GTKWave or an embedded display is starting or running | the two tool managers |
| `toolchain_install` | a tool installation in the Linux runtime, a staged toolchain bundle install (TC-4), or the installation gate is held | the version-install manager, the toolchain manager's jobs, `installation_gate` |
| `runtime_setup` | the Linux runtime setup is running (a run of this service, or a record written within the last 30 minutes by one it did not start) | `WslSetupManager` |
| `unknown` | a source could not be read | the monitor itself |

**`unknown` is busy.** A source that raises is reported as an `unknown` reason and the answer is not idle: an update that
interrupts a build is worse than an update that waits a minute. The shell does the same with an answer it cannot read
(`json_bool` reads `"idle": true` only when it is exactly that; anything else is "cannot tell").

**Not seen by this API**: a request being served right now that has no manager (an AI review, a project export); work the
person started in the Linux runtime outside NanoMuck; unsaved edits (the window adds those, below).

### 4.2 The decision

`decideApply` (`app/src/ide/updates.ts`) is the one place that decides, and it is a pure function of its input.

| Input | Meaning |
| --- | --- |
| `trigger` | `user` (the person chose Install now) or `automatic` (the idle watch of "install when idle") |
| `mode`, `shell` | the person's setting; whether this is the desktop app and holds a real key and address |
| `currentVersion`, `offered`, `downloaded` | the version of this window; the offered version; whether the signature-verified installer is downloaded |
| `activity` | the service's answer, or `null` when it could not be asked |
| `unsaved` | the files with unsaved edits, read from the editor now |

Checks run in this order and the first that fails decides: settings not read → `unavailable`; **off → `unavailable`**;
this build cannot verify updates → `unavailable` (with the shell's own reason); nothing offered → `unavailable`;
**the offered version is not newer → `unavailable`** (a downgrade is never applied; an unreadable version counts as not
newer); not downloaded → `unavailable`; **notify mode with an automatic trigger → `ask`** (never an install without the
person); then anything running, an unreadable answer, or anything unsaved → **`defer`** with every reason, each in plain
words ("Running job: Counter Lab: chip build (ASIC flow) is running (synthesis)", "Unsaved changes in src/top.v");
otherwise `apply`.

### 4.3 One attempt, step by step

1. **Window**: ask `decideApply` with placeholders. If the answer is already `unavailable` or `ask`, stop (nobody is asked).
2. **Window**: ask the service (`GET /api/v1/activity`) and read the editor, then decide again: `defer` shows the reasons.
3. **Window**: record the update about to be applied (`applying`), then **look again** at the setting and the editor.
4. **Shell** (`update_install`): read the saved mode again (`permit`); ask the service (`/api/v1/activity`) **once more**;
   refuse on busy or on an answer it cannot read; take the verified installer it downloaded for exactly the version the
   window named; start the installer.
5. On Windows the plugin starts the NSIS installer (`/P /UPDATE /R`) and ends the process; the installer's hook stops the
   background service and the installer restarts the app. An error before that means nothing changed, and the verified
   download is kept for another try.

### 4.4 Races, and what handles each

| Race | Handled by | Test |
| --- | --- | --- |
| Work starts after the window asked the service | the shell asks again at step 4 and answers `refused: busy` with the service's own list; the window clears the marker and shows the reasons | `updates.test.ts` (shell refuses), `test_updates.py` (the answer changes between two asks) |
| Something becomes unsaved after the service was asked | the window re-reads the editor at step 3 and defers without calling the shell | `updates.test.ts` |
| The person turns updates off while the marker is being recorded | step 3 looks at the setting again; the shell reads the saved mode | `updates.test.ts` |
| The service cannot be asked, or answers in a way that cannot be read | `activity: null` → defer; the shell answers `refused: unknown` | both sides |
| Two attempts at once (the person's click and the idle watch) | one attempt at a time in the window; in the shell `begin()` refuses a second step while one runs (not unit-tested) | `updates.test.ts` |
| A page or a refused request tries to change the setting | the global Host/Origin guard (SEC-1) refuses it before any handler runs | `test_updates.py` (every update route) |

### 4.5 Install when idle

After a check finds a newer version the window downloads it (the shell verifies the signature while downloading) and tries
to apply it **at once**, then every 15 seconds while it waits; each try asks the service and the editor afresh. Switching
to another choice stops the watch. Checks themselves run 20 seconds after the window connects (never slower to start),
then every 6 hours, 30 minutes after a failure; a check made recently is not repeated at start, and a record that says no
request was made does not count as a check.

### 4.6 Windows that remain open (stated, not hidden)

* **Milliseconds between the shell's read of the activity and the installer starting.** A job that starts in that
  instant is not seen. The window is the length of one local HTTP request plus the unpacking of the installer.
* **Unsaved state other than the code editor.** The window tracks the open file's buffer. Text typed into a dialog or a
  panel that has its own Save button (project settings, for example) is not tracked, so an update in `install_when_idle`
  mode could close such a form. People who keep forms open should choose "tell me".
* **Work outside NanoMuck** and requests without a manager (section 4.1).
* **The plugin ends the process on Windows.** It leaves through `std::process::exit`, so the shell's own exit handling
  does not run; the installer's hook stops the service (section 5.4).

## 5. The desktop shell (UPD-1)

### 5.1 The plugin, and why the window has no updater

* `tauri-plugin-updater = "=2.12.0"` (one exact version, in `src-tauri/Cargo.toml` and `Cargo.lock`). 2.12.0 is the newest
  release that works with the tauri 2.11.6 this project is locked to: the crates.io index lists 2.13.0 and later as
  requiring tauri 2.12. It is registered in `lib.rs`.
* **There is no JavaScript updater package** (`@tauri-apps/plugin-updater` is not installed, and a test keeps it out) and
  **the window's capability grants no updater permission** (`src-tauri/capabilities/default.json`; the resolved
  `gen/schemas/capabilities.json` is written by the build). The window's permissions are `core:default`, full screen, zoom,
  closing itself (`core:window:allow-destroy`: the page sees every close, asks about unsaved changes and then closes the window) and the file picker. The
  window cannot call the plugin's `check`, `download` or `install` itself. It asks the four commands of
  `src-tauri/src/updates.rs`, which enforce the person's setting and the idle check, so a page cannot skip a rule.
* **Windows install mode** is `passive` (the plugin's default, written out): a progress bar and no questions of its own.

### 5.2 Configuration (`src-tauri/tauri.conf.json`)

| Key | Value | Why |
| --- | --- | --- |
| `bundle.createUpdaterArtifacts` | `true` | `tauri build` writes `<installer>.sig` beside the installer, signed with the release key |
| `plugins.updater.pubkey` | `REPLACE_AT_RELEASE_TIME__NOT_A_KEY__...` | **a placeholder that is not a key.** The release infrastructure sets the real public key (the `.pub` file of the key pair, base64, as `tauri signer generate` prints it). A value that is not a minisign public key makes the shell refuse to look for updates, with a plain message |
| `plugins.updater.endpoints` | `https://updates.invalid/nanomuck/{{target}}-{{arch}}/latest.json` | `.invalid` is reserved and never resolves. The real address is an owner decision (checklist section 7). Plain http is refused by the shell and by the plugin |
| `plugins.updater.requireSignedVersion` | `true` | the manifest is fetched over TLS but is not signed; without this an attacker who can serve a manifest could pair a higher `version` with an **older, validly signed** installer. With it the plugin reads the version out of the signature (covered by the signature) and refuses a different announced version |
| `plugins.updater.windows.installMode` | `passive` | |
| not set | `allowDowngrades`, any `dangerous*` key | never an older release; never plain http or unchecked TLS |

**Fails closed until it is set.** `update_check`, `update_download` and `update_install` each begin with `permit`, which
refuses with a plain message while the public key is not a key or the address is not https or is `.invalid`. A build from
this repository therefore never contacts anything.

**No signing key anywhere.** The private key is made and kept by the release infrastructure and reaches `tauri build`
only through `TAURI_SIGNING_PRIVATE_KEY`. Tests scan the files of this feature (and the workflows) for key material.

**The installer build without the key.** *Measured* with the Tauri CLI 2.11.5, in a scratch copy of `src-tauri` (offline,
nothing of the repository touched):

| Run | Result |
| --- | --- |
| `tauri bundle --bundles nsis`, updater artifacts on, the placeholder public key, **no** private key | the installer is written, then **exit code 1**: "A public key has been found, but no private key" |
| the same with `--config {"bundle":{"createUpdaterArtifacts":false}}` | exit code 0, an unsigned installer |
| private key set, placeholder public key still configured | exit code 1: "failed to decode pubkey" (a release cannot be built with the placeholder) |
| private key and public key of one throwaway pair | exit code 0, installer and `.sig`; the signature's trusted comment reads `timestamp:...` `file:SiliconBench_0.4.0-alpha.5_x64-setup.exe` `version:0.4.0-alpha.5` (tab-separated) |

Because the first row would have stopped every unsigned installer build, `scripts/build-windows.ps1` now builds **without
updater artifacts, and says so**, when `TAURI_SIGNING_PRIVATE_KEY` is not set (a small hunk before the `tauri build`
call; the real full build through the script was *not* run here). Only the build variable `TAURI_SIGNING_PRIVATE_KEY`
(the key's content, as measured; the Tauri documentation says path or content) is read by `tauri build`:
`TAURI_SIGNING_PRIVATE_KEY_PATH` is for `tauri signer sign`.

### 5.3 The four commands (`updates.rs`)

All answers are strings only, so the shell needs no JSON library; the two small readers of the service's answers fail
closed.

| Command | Does | Answer |
| --- | --- | --- |
| `update_support` | what this build can do | `{shellVersion, configured: "true"/"false", reason, pair, daemonVersion}` |
| `update_check` | `permit`, then asks the update server | `{state: up_to_date}` or `{state: available, currentVersion, version, date, notes, host, downloaded}` (notes cut at 8,000 characters) |
| `update_download` | `permit`, then downloads the offered update **for the version the window names** and verifies its signature | `{state: downloaded}`, `missing` or `changed`; progress as the event `nanomuck://update-progress` |
| `update_install` | `permit`, asks the service, refuses on busy or unreadable, then starts the installer | `{state: installing}`, `refused` (with `why` and the service's list) or `missing` |

### 5.4 The installer on Windows (read from the plugin's source, not yet observed)

The plugin starts the NSIS installer with `/P /UPDATE /R` and the app's own arguments (the installer is per-user,
`installMode: currentUser`, so no elevation), then ends the process. `src-tauri/windows/hooks.nsh` stops the packaged
service before files are replaced: the service is two processes (a launcher and the service) and closing the window stops
only the launcher. When the hook finds a service running it asks "Stop the service and continue?"; its default answer
applies only in silent mode (`/S`), so **in passive mode the question is probably shown**. Because an update is applied only
when the service is idle, nothing is lost by answering yes, but whether the person sees the question during an
"install when idle" update is an observation for the clean-machine test (8.2).

## 6. Making an update available

Done by the release infrastructure, never by a developer machine. Nothing here has been run for a real release.

1. **Key.** Once, outside the repository: `npx tauri signer generate -w <path outside the repository>` (a password is
   recommended). The private key and its password stay in the release infrastructure's secret store.
2. **Configure.** Put the **public** key in `plugins.updater.pubkey` and the https address the manifest will be published
   at in `plugins.updater.endpoints`. Both are release-infrastructure values; the checklist decision on public hosting
   (section 7, item 2) comes first. *This is what switches updates on for real* (section 9 says what was not tried yet).
   Proposed address: `https://raw.githubusercontent.com/NanoMuck/nanomuck/main/updates/latest.json`, a file in the public repository.
   GitHub's `releases/latest/download/` does not work here: it skips pre-releases, and every release so far is one (404 on 2026-12-23).
   The installers stay on their release page: `--url-prefix https://github.com/NanoMuck/nanomuck/releases/download/v<version>/`.
3. **Build and sign.** `TAURI_SIGNING_PRIVATE_KEY=<the key> TAURI_SIGNING_PRIVATE_KEY_PASSWORD=<...>` in the build
   environment, then `scripts\build-windows.ps1 -Release`. `tauri build` writes `NanoMuck_<version>_x64-setup.exe` and
   `...-setup.exe.sig`; the signature is bound to the version. (By hand, `tauri signer sign --app-version <version>`.)
4. **Build the manifest.** `scripts/make-update-manifest.py` takes the installer and its `.sig` and writes `latest.json` in
   the Tauri updater format:

   ```text
   .venv\Scripts\python.exe scripts\make-update-manifest.py --version 0.4.1 ^
       --artifact windows-x86_64-nsis=dist-release\NanoMuck_0.4.1_x64-setup.exe ^
       --url-prefix https://downloads.example.org/nanomuck/v0.4.1/ ^
       --notes-file docs\RELEASE_NOTES.md --output dist-release\latest.json
   .venv\Scripts\python.exe scripts\make-update-manifest.py --check dist-release\latest.json --artifact-dir dist-release
   ```

   ```json
   {"version": "0.4.1", "notes": "...", "pub_date": "2026-11-24T10:00:00Z",
    "platforms": {"windows-x86_64-nsis": {"signature": "<the .sig file, as it is>", "url": "https://.../NanoMuck_0.4.1_x64-setup.exe"}},
    "nanomuck": {"manifestVersion": 1, "channel": "lts", "artifacts": {"windows-x86_64-nsis": {"file": "...", "sha256": "...", "size": 0}}}}
   ```

   The `nanomuck` block is for people and tools (the plugin keeps unknown fields). The platform key `windows-x86_64-nsis`
   is looked up first, then `windows-x86_64`; the endpoint's `{{target}}-{{arch}}` is `windows-x86_64`.
5. **Publish** `latest.json` and the installers over https, next to each other. **The manifest is not signed** (a limit of
   the updater: only installers are); `requireSignedVersion` and the signature protect against a tampered manifest, TLS
   protects the manifest itself.

**The builder never signs and refuses (exit status 2, every reason listed, nothing written)** when: an installer has no
`.sig` (the message says it never signs and how to produce one); a signature file is empty, not base64, or not a minisign
signature; the installer was changed after it was signed; the signature was made by another key than the configured public
key; the signature names another file or another version, or **no version at all** (the app requires one); the
configuration still holds the placeholder key or address, is for another version, or has updater artifacts off; an address
is not https or does not end in the installer's file name; a platform key is not one the updater looks up; the notes hold
control characters or are over 20,000 characters; a date has no time zone. The signature is verified here with the same
algorithm the app uses (BLAKE2b-512 prehash, Ed25519, the global signature over the trusted comment) when the
`cryptography` package is installed (`--verify always` refuses without it); the app verifies again on every machine.
`--check` validates an existing manifest and, with `--artifact-dir`, the installers' hashes, sizes and signatures.

## 7. Interfaces at a glance

| Route / command | Shape |
| --- | --- |
| `GET /api/v1/health` | existing fields plus `release: {appVersion, daemonVersion, revision, apiVersion, compatibleShell: {min, max, policy}}` |
| `GET /api/v1/updates/pair?appVersion&appRevision` | `{state, title, message, nextStep, app: {version, revision, reported}, daemon: {version, revision, apiVersion, startedAt}, compatibleShell, inRange, readiness, checkedAt}` |
| `GET /api/v1/activity` | `{idle, reasons: [{kind, id, summary}], checkedAt}` |
| `GET /api/v1/updates/settings` | `{settings: {mode, channel, automaticChecks}, lastCheck: {at, outcome, trigger, version, message} or null, applying: {version, at} or null, problem, location}` |
| `PUT /api/v1/updates/settings` | `{mode?, channel?}` → the same as the GET |
| `POST /api/v1/updates/last-check` | `{outcome: up_to_date/available/failed/skipped, trigger: automatic/manual, version?, message? (600 characters)}` |
| `POST /api/v1/updates/applying`, `/applying/clear` | `{version}`; nothing |
| shell commands | section 5.3 |

Code: `daemon/nanomuckd/updates/` (`compat.py`, `policy.py`, `activity.py`, `api.py`), `app/src/ide/updates.ts` (shapes,
the decision, the controller), `app/src/api/updatesClient.ts`, `app/src/components/UpdateSettings.tsx` (+ `updates.css`),
`src-tauri/src/updates.rs`, `scripts/make-update-manifest.py`. Mounted in `app.py` (the router, the health block, the
install-guard exemption), `App.tsx` (the controller, a command, a status-bar button), `SettingsDialog.tsx`.

## 8. Verification

### 8.1 From source (class S), and how to reproduce it

```powershell
.venv\Scripts\python.exe -m pytest tests\daemon\test_updates.py tests\daemon\test_api.py tests\daemon\test_trust_boundary.py tests\daemon\test_readiness.py -q -p no:cacheprovider -W ignore   # 325 passed (test_updates.py: 147)
cd app; npx vitest run src/ide/updates.test.ts src/api/updatesClient.test.ts src/components/UpdateSettings.test.tsx            # 105 passed
cd ..\src-tauri; cargo check --locked; cargo test --locked --lib                                                              # check passes; 41 passed, 1 ignored (the whole crate; updates.rs: 9)
.venv\Scripts\python.exe -m ruff check tests\daemon\test_updates.py daemon\nanomuckd\updates scripts\make-update-manifest.py
```

`npx tsc -b` is red only in `src/learning/course/*` and `src/learning/run/*` (other people's unfinished work); no error is in
a file of this feature. `tests/daemon/test_packaging.py` keeps its two known failures (the untracked schema files) and
passes its stylesheet rules for `updates.css`.

Tests that **can fail** were checked by breaking the code on purpose: ignoring unsaved edits, letting `check()` reach the shell
while off, and counting an unreadable source as idle each failed several tests (the files were restored from copies and
compared).

**Run the plugin fixture tests (the real updater plugin against a fixture server).** `updates.rs` holds six tests (and one
that needs a key made on the spot) that run the real `tauri-plugin-updater` 2.12.0 in tauri's mock runtime against a
loopback fixture server, with the *shipped* configuration (only the key and the address replaced). They use the signature
the minisign tool itself made for the bytes `test` (a published test vector of the minisign-verify crate, so no key of
ours is involved) and are behind a feature, because tauri's mock runtime makes a Windows test executable import
`TaskDialogIndirect` from comctl32 v6, and an executable without that manifest cannot even start (exit code
`0xc0000139`), which would stop every other Rust test of this crate. On Windows:

```powershell
cd src-tauri
cargo test --locked --lib --features updater-fixture-tests --no-run --message-format short     # names the test executable
Copy-Item target\debug\deps\nanomuck_lib-<hash>.exe $env:TEMP\fixture-tests.exe            # work on a copy: the manifest is added to the file
# comctl6.manifest: <assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0"><dependency><dependentAssembly>
#   <assemblyIdentity type="win32" name="Microsoft.Windows.Common-Controls" version="6.0.0.0" processorArchitecture="*" publicKeyToken="6595b64144ccf1df" language="*"/>
#   </dependentAssembly></dependency></assembly>
& "${env:ProgramFiles(x86)}\Windows Kits\10\bin\<sdk>\x64\mt.exe" -nologo -manifest comctl6.manifest "-outputresource:$env:TEMP\fixture-tests.exe;#1"
& $env:TEMP\fixture-tests.exe plugin_behaviour --test-threads=1
```

Result on 2026-11-24 (6 passed): a signature valid for the exact bytes downloads (when the version is not required); **the
shipped rule refuses a signature that does not name its version**; a changed installer is refused ("The signature
verification failed"); another key is refused ("The signature was created with a different key than the one provided"); a
release that is not newer (equal, lower, a pre-release of the current version) is never offered; a manifest without this
platform is an error, never an update.

The seventh test needs a signature made by the real Tauri CLI and a key **made outside the repository for the run**:

```powershell
npx tauri signer generate --ci -p "" -w $env:TEMP\throwaway.key            # never a real key
Set-Content -NoNewline payload.exe "any bytes"
npx tauri signer sign -f $env:TEMP\throwaway.key -p "" --app-version 9.9.9 payload.exe
$env:SB_FIXTURE_PUBKEY_FILE="$env:TEMP\throwaway.key.pub"; $env:SB_FIXTURE_PAYLOAD="payload.exe"; $env:SB_FIXTURE_SIGNATURE_FILE="payload.exe.sig"; $env:SB_FIXTURE_VERSION="9.9.9"
& $env:TEMP\fixture-tests.exe plugin_behaviour --include-ignored --test-threads=1 --nocapture
```

Result on 2026-11-24 (passed): the file signed with `--app-version 9.9.9` verifies and downloads byte for byte when announced
as 9.9.9, and is refused with the plugin's own message ("The update was signed for version 9.9.9 but the update endpoint
announced version 10.0.0. The endpoint response may have been tampered with to force installing a different release.") when
the same signature is announced as 10.0.0 or 9.9.8. The manifest builder accepted the same real signature, and, on a
signature made by `tauri bundle` itself (section 5.2), it also reads `version:0.4.0-alpha.5`.

**Against a real daemon and a real browser** (throwaway scripts, outside the repository, a fresh profile and a daemon on its
own port; screenshots were read): the built UI served by the real `nanomuckd` showed the three choices and their
sentences, kept the choice across a reload, wrote `updates.json` into the settings folder only, refused a foreign origin with
403, and contacted no host but the service. A second run simulated only the desktop shell (the four commands answering
strings in the format of `updates.rs`) and left everything else real: Check now showed the update with its notes as text; a
**real terminal session** in a real (temporary) project made the real `GET /api/v1/activity` busy, the window said "The update
is waiting: Open terminal ..." and the shell was never asked to install; after the terminal was closed the next attempt
recorded the update as applying and asked the shell once; the real daemon computed "Restart to finish the update" and then
"Repair the installation" for a window that claimed another release. What this does **not** show: any behaviour of the real shell.

### 8.2 What is not verified here, and how to verify it (class C)

Everything below needs a **signed** build from the release pipeline and a **clean** machine or VM on a named image (checklist
INS-4); the update address must be reachable from it. Use a **throwaway key pair** for the test builds (`tauri signer generate`
outside the repository), put its public key in the test build with `tauri build --config`, never the release key.

1. **Valid update.** Build version A and version B (higher) with the throwaway key; `make-update-manifest.py` for B; host the
   installer and `latest.json` over https. Install A on the clean VM. *Expect*: Settings, Updates shows the three choices,
   "Not checked yet", notify selected. Check now → "An update is available (version B)" with the notes; nothing downloaded.
   Download and install → the installer runs, the app restarts; Help, About shows B for the window **and** the service;
   `Get-Process nanomuckd` shows one service, started after the update; a hash of a project folder made before is
   unchanged; Settings still shows the same choice. *Record*: the installer's SHA-256, a screen recording, `/api/v1/health`
   before and after, `updates.json`.
2. **Wrong key.** A manifest whose installer was signed by another key. *Expect*: the download ends with "The update was not
   installed: it could not be downloaded or its signature did not verify", the installed version is unchanged.
3. **Tampered file.** Change one byte of the hosted installer. *Expect*: the same refusal.
4. **Downgrade and replay.** (a) A manifest announcing a version lower than the installed one: nothing offered. (b) B's
   signature announced as a higher version: refused (the version binding).
5. **Off, on the wire.** Choose "Never check". Capture all traffic of the VM (Wireshark or `pktmon`) for 30 minutes and start
   the program several times; there is no Check now. *Expect*: no packet to the update host or its address (the DNS lookup included).
6. **Settings.** Each choice survives quitting and starting; deleting `updates.json` returns to notify with automatic checks
   on; a damaged `updates.json` shows the reason and is set aside as `.corrupt` by the next change.
7. **Active build.** Choose install when idle; start a build (the Counter example, about 3 minutes); the update is found and
   downloaded, then **waits** with "Running job: ... chip build ..." shown; when the build ends the update installs by itself.
   Repeat with a terminal open and with a tool session open.
8. **Unsaved edit.** Edit a file without saving: the update waits with "Unsaved changes in ..." until it is saved.
9. **What the person sees from the installer.** In install-when-idle mode, note whether the hook's "Stop the service and
   continue?" box (section 5.4) appears and whether the app comes back by itself (`/R`).
10. **Pair after an update.** Make the hook fail on purpose (answer No to the prompt): the new window should say "Restart to
    finish the update", and a restart (and, if the old service survives, a reboot) should clear it.

## 9. The way back (UPD-4): built, not yet tried with a real update

`src-tauri/src/recovery.rs`. Everything is in `updates` inside the program's own data folder; projects, settings, `updates.json` and
the Linux part are never touched.

1. **Before the installer starts** the shell writes a copy of it (`next-setup.exe`) and a journal (`update.txt`: from-version, to-version,
   SHA-256, starts). If that fails (a full disk, for example) nothing is installed.
2. **The old version starts again**: the update did not finish. Before a window opens NanoMuck offers *Try again* or *Stay*.
3. **The new version works** when its page runs and its service answers as the same release (`update_support`). Its installer becomes the
   kept one (`kept-setup.exe`) and the journal goes.
4. **The new version started twice and never got that far**: the third start offers *Go back*, when the installer of the version before is kept and
   its SHA-256 is right. Nothing is started while the service says that work is running.
5. A version that the person declined after a failure, or went back from, is not offered again; the next one is.

**What it cannot do.** The first version with updates is installed by hand, so there is no installer of it to go back to. A program file that was
left half written cannot ask anything: the installer has to be run by hand. With the access token on (`NANOMUCK_REQUIRE_TOKEN=1`) no question
is asked.

**Still to do, with real installers** (section 8.2 applies): the download cut off; the installer ended in the middle; the new service or the new
window does not start; the kept installer going back over a newer version; hashes of a project and the settings before and after each.
The sentence under "install when idle" says that this was not tried until it is.

## 10. Open issues and decisions

* **Owner**: the signing provider and who holds the key; where `latest.json` is published (the installers
  are on the release page of the public repository); both feed section 6 and are not decided (checklist section 7). Until they are, the product cannot update itself,
  and says so.
* The Tauri CLI reads the **content** of the private key from `TAURI_SIGNING_PRIVATE_KEY` in the build; the first real release
  build will show whether a path works too (the documentation says it does; not measured).
* The clean-machine observations of 8.2 (the hook's question, the restart, an old service that survives) decide whether the
  advice in the `restart`/`repair` messages and the passive install mode are right.
* Unsaved state beyond the code editor is not tracked (4.6).
* Linux (LIN-5) needs its own update path (package manager or AppImage updater); `compat.py` and the activity API are not
  Windows-specific, the shell commands and the installer are.
* The two packaging tests that need the new schema files tracked stay red until those files are committed (not part of this work).

## Appendix: packages added (2026-11-24)

Only the Rust crate `tauri-plugin-updater` was added, pinned to **2.12.0**; **no npm package** (`@tauri-apps/plugin-updater`
is not used, section 5.1). Cargo resolved the plugin and 40 crates it needs that the lock did not hold: 41 crate downloads,
9,699,635 bytes of archives in all (`cargo fetch`, `cargo check`; the archives are in the local Cargo cache). The sizes are
those of the `.crate` archives. `tauri-plugin-updater` itself is 67,868 bytes. `tauri-plugin-updater` 3.0.0-alpha.3 (77,409
bytes) was also downloaded earlier on 2026-11-23, while the version was being chosen; it is **not** in the lock and is not
used.

| Crate | Version | Bytes | Crate | Version | Bytes |
| --- | --- | ---: | --- | --- | ---: |
| tauri-plugin-updater | 2.12.0 | 67,868 | minisign-verify | 0.2.5 | 24,812 |
| ring | 0.17.14 | 1,502,610 | rustls | 0.23.46 | 386,227 |
| rustls-webpki | 0.103.17 | 93,433 | rustls-pki-types | 1.16.0 | 40,077 |
| rustls-native-certs | 0.8.5 | 21,110 | rustls-platform-verifier | 0.7.1 | 60,698 |
| rustls-platform-verifier-android | 0.2.0 | 16,451 | tokio-rustls | 0.26.6 | 29,259 |
| hyper-rustls | 0.27.10 | 23,240 | webpki-root-certs | 1.0.12 | 137,381 |
| untrusted | 0.9.0 | 14,447 | subtle | 2.6.1 | 14,562 |
| zeroize | 1.9.2 | 30,529 | openssl-probe | 0.2.2 | 9,148 |
| schannel | 0.1.30 | 34,744 | security-framework | 3.7.0 | 89,115 |
| security-framework-sys | 2.17.0 | 21,078 | core-foundation | 0.9.4 | 27,743 |
| system-configuration | 0.7.0 | 18,064 | system-configuration-sys | 0.6.0 | 11,090 |
| zip | 4.6.1 | 115,842 | tar | 0.4.46 | 70,809 |
| arbitrary | 1.5.0 | 38,686 | derive_arbitrary | 1.5.0 | 12,306 |
| filetime | 0.2.30 | 17,688 | xattr | 1.7.0 | 14,250 |
| tempfile | 3.27.0 | 44,780 | errno | 0.3.15 | 12,800 |
| getrandom | 0.2.17 | 40,780 | rustix | 1.1.6 | 426,484 |
| linux-raw-sys | 0.12.1 | 3,006,116 | windows-sys | 0.52.0 | 2,576,877 |
| windows-registry | 0.6.1 | 13,358 | jni | 0.22.4 | 199,347 |
| jni-macros | 0.22.4 | 63,557 | simd_cesu8 | 1.2.0 | 320,024 |
| simdutf8 | 0.1.5 | 28,488 | osakit | 0.3.1 | 16,176 |
| objc2-osa-kit | 0.3.2 | 7,581 | | | |

(Several of these are for other operating systems and are never compiled on Windows; `cargo fetch` downloads them all. The
tauri `test` feature added for the gated fixture tests is a feature of an existing package and downloads nothing.)
