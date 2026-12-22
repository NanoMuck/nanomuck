# Toolchain bundles and project locks

Date 2026-11-23, sections 13 to 19 added 2026-11-24. Checklist items [TC-1 and TC-2](LTS_RELEASE_CHECKLIST.md):
**built, verified from source only** (evidence class S, a developer machine). Nothing here was run on a clean
machine, nothing is signed, and no bundle has been promoted by a maintainer yet. This is the foundation of the
update and pinning model. **Staged install, channels, restore and the release tests of the update system (TC-3,
TC-4 and TC-8: nine scenario tests, (a) to (i), cover its six scenarios) are built as an engine, an API and a typed
client, tested against a fake backend only (evidence class S): the backend of the real managed runtime in this release
reads the installed toolchain and cannot install or switch a bundle** (sections 13 to 19). The upstream audit (TC-6) and the promotion gate (TC-7) are
not built (section 11).

The release benchmark this serves: *share a project that another user can reproduce on a supported machine.* A
project that says which tools it was built with, and a run that records which tools it really used, are what make
"reproduce" checkable.

## 1. The model

| Term | What it is | Where |
| --- | --- | --- |
| **Bundle** | One tested set of tools, PDKs and runtime layout, with an id such as `lts-2026.1` | the manifest |
| **Manifest** | The bundle written down: every tool and PDK with a version and an *immutable* pin, the runtime layout, the evidence it passed | `runtime/toolchains/*.json`, schema `schemas/toolchain-manifest.schema.json` |
| **Lock** | What a project is pinned to: the bundle id, the exact tool and PDK versions and revisions, the runtime layout | `nanomuck.lock.json` beside the project file, schema `schemas/project-lock.schema.json` |
| **Environment** | What one run resolved before it started: the lock (if any), what was installed, the result of comparing them | `environment.json` beside the run's other artifacts |
| **Channel** | How far a bundle has been promoted (section 2) | a field of the manifest and of the lock |
| **Evidence** | The verification output a bundle passed, linked by SHA-256, with its class (S, H, C, I) | the manifest |

Immutable means a **commit SHA**, a **flake narHash**, or the **SHA-256 of an artifact**. A version string or a tag
is never a pin: LibreLane's `3.0.14` is a tag that can move, so the candidate pins the commit it resolved to.

There is one installed toolchain per runtime today. A bundle is *known* to the app when its manifest is shipped with
it; the installed toolchain is *detected* from the runtime and compared with every known manifest.

**Exception (2026-12-17): a process with its own toolchain.** IHP SG13CMOS5L builds with a LibreLane and a PDK that
NanoMuck pins by commit in `pdks.py`, outside every bundle. Such a build uses nothing a lock pins, so a lock beside
the project is left alone and not used (`lock-not-used` among the run's problems), and the run records **Own toolchain**
with both commits. The lock applies again when the project goes back to another process.

## 2. Channels (as they will appear in the IDE)

The IDE has no channel screen yet (TC-3: the engine, the API and the typed client are built, section 13; the screen
is not). The channel is already recorded in every manifest and lock, and `app/src/ide/toolchain.ts` has the words
the screens will use. What a channel may contain depends on signatures: section 15.

| Channel | Meaning | Today |
| --- | --- | --- |
| **LTS** | A tested bundle a maintainer promoted; only critical fixes change it | one bundle, `lts-2026.1-candidate`, status *candidate*: nobody has promoted it |
| **Preview** | Newer tools under test, may change before promotion | no bundle |
| **Custom** | The user's own combination; always labelled unverified | a run can be started as a custom combination (section 7); no custom bundle can be made in the IDE |

A manifest also has a *status*: `draft` (the script's output, not valid or not reviewed; cannot be pinned),
`candidate` (valid and linked to evidence, waiting for a maintainer), `released` (promoted by a maintainer),
`withdrawn` (must not be used for new pins). Promotion is a maintainer editing `status` after the gates passed
(TC-7 will make that a protected step). **Only `candidate` and `released` bundles can be pinned.**

## 3. The manifest

A JSON Schema 2020-12 document in which every object is closed (an unknown key is an error). The loader
(`daemon/nanomuckd/toolchains/manifest.py`) adds what a schema cannot say.

| Field | Content |
| --- | --- |
| `id`, `channel`, `status`, `title`, `createdAt`, `supersedes` | identity and promotion |
| `platforms` | host platforms the bundle was verified on (`windows-x64`; `linux-x64` has no bundle: LIN-3) |
| `runtime` | `{platform: wsl2 \| linux, base: "Ubuntu-24.04", generation}`: the layout `runtime/windows/provision-eda.sh` writes is generation 1 |
| `tools[]` | `{id, version, external, reportedRevision, source, evidence[], notes}`; `source` is `{kind: nix-flake \| git \| release-asset \| apt \| ciel, url, ref, revision, digest}` (a flake source also has `lockSha256` and the locked `inputs` with their narHash) |
| `pdks[]` | `{name, version, revision, source, evidence[]}`: the open_pdks commit ciel installs |
| `evidence[]` | `{id, kind, class, description, path or url, sha256, hashing}`: the verification output, hashed with CRLF read as LF so a Windows and a Linux checkout agree |
| `compatibility[]` | plain-language limits of the bundle |

Rules the loader enforces, each with the exact JSON pointer of the offending field:

* A non-external tool needs an immutable pin for its source kind: a commit SHA for `git`/`ciel`, a commit SHA or a
  flake narHash for `nix-flake`, the artifact digest for `release-asset`/`apt`. A tag or version string is rejected.
* A tool marked `external` (the user provides it) has no source, is never pinned by a lock and is labelled
  *unverified* everywhere.
* Every tool and PDK links evidence that exists in the manifest; ids are unique; evidence paths are relative with
  forward slashes; a bundle id found in two files is used by neither (an ambiguous pin must not be resolved by file
  order); an invalid file is listed with its problems and never used.
* The identity of a manifest is `manifestSha256`: the SHA-256 of its canonical JSON (sorted keys, no whitespace), so
  line endings and key order do not change it. A lock stores it; editing a manifest after projects were pinned is
  reported (`manifest-changed`) and the lock's own versions are what is checked.

### The candidate and what could not be read

`runtime/toolchains/lts-candidate.json` (id `lts-2026.1-candidate`, status `candidate`) was produced by
`scripts/make-toolchain-manifest.py` from this developer machine's real managed runtime, and links
`docs/evidence/rtl-to-gds-counter.json` (24 of 24 checks, class S) by SHA-256. Running the script again reproduces
the file byte for byte except `createdAt`. Every field the schema requires was readable. What the runtime does not
give, and what the manifest therefore does not claim:

* **KLayout, Magic, Netgen and Verilator print no revision**, so `reportedRevision` is `null`. Their immutable pin is
  the closure they come from: the LibreLane commit `f24e0ea5db22...` whose `flake.lock` (SHA-256 recorded, inputs with
  their narHash listed once on the LibreLane entry) pins nix-eda, nixpkgs and the rest; Verilator's is the SHA-256 of
  the Ubuntu `.deb` apt installed.
* **No Nix store path or derivation hash is recorded.** The closure is determined by the flake lock; the app checks
  the commit of the checkout (and that it has no local changes), not the store paths `nix develop` realises.
* **Nothing pins what the provisioning script leaves floating**: it fetches the Nix installer live and installs
  Verilator at whatever version apt chose (audit item INS-6). The manifest records what was installed; a second
  machine provisioned later can get different apt packages.
* xschem, ngspice and CACE come from the same provisioning but are not part of this bundle: the verification
  evidence does not cover them.

## 4. The lock

`nanomuck.lock.json`, beside the project file. Portable: no file path, LF endings, two-space indent, keys in a
fixed order, tools sorted by id, so the same inputs always give the same bytes. Written only by an explicit pin
(section 8); opening a project, reading a lock or running a build never creates or rewrites one.

```json
{
  "schemaVersion": 1,
  "bundle": {"id": "lts-2026.1-candidate", "channel": "lts", "manifestSha256": "2dc343f0...ce1e"},
  "tools": {
    "klayout":   {"version": "0.30.7", "revision": "f24e0ea5db22...", "reportedRevision": null},
    "librelane": {"version": "3.0.14", "revision": "f24e0ea5db22...", "reportedRevision": "f24e0ea5db22..."},
    "openroad":  {"version": "dcf36133a369...", "revision": "f24e0ea5db22...", "reportedRevision": "dcf36133a369..."},
    "verilator": {"version": "5.020", "revision": "bb74ca8c32c7...", "reportedRevision": null},
    "yosys":     {"version": "0.62", "revision": "f24e0ea5db22...", "reportedRevision": "7326bb7d6641..."}
  },
  "pdk": {"name": "sky130A", "version": "open_pdks 8afc8346a57f", "revision": "8afc8346a57fe1ab7934ba5a6056ea8b43078e71"},
  "runtime": {"base": "Ubuntu-24.04", "generation": 1},
  "descriptorSha256": "9f2c...",
  "createdBy": {"app": "NanoMuck IDE 0.4.0-alpha.5", "daemon": "0.4.0-alpha.5"},
  "pinnedAt": "2026-11-23T12:00:00Z"
}
```

(Abbreviated; magic and netgen are pinned the way klayout is.) `revision` is the immutable pin from the manifest;
`reportedRevision` is what the installed tool must print about itself. `descriptorSha256` is the hash of the project
descriptor when the lock was written: a later difference is *reported* and never refuses a run (settings change all
the time; the tools and the PDK are what the lock protects). The lock holds only the PDK of the project; a project
that builds for no PDK has `"pdk": null`.

A lock written by a newer NanoMuck (`schemaVersion` above 1) is *unreadable* here and says so. A lock copied to
another directory or machine resolves the same way, because nothing in it is a path.

## 5. Resolving before a run

`nanomuckd.toolchains.resolve.resolve_environment` is a function of three things only: the project, what is
installed and the known manifests. `EnvironmentResolver` adds the probing, a short cache, the custom-run allowance
and the files. It is called when a pipeline run starts and when an ASIC flow job is created (the build a pipeline
creates takes over the pipeline's own resolution, so one run has one resolution). A detection used to start a run
is at most 10 seconds old; the panel's polling may use a 60 second cache; simultaneous requests share one probe.

| State | When | A run |
| --- | --- | --- |
| `unpinned` | no lock beside the project | **starts**; recorded as `unpinned: default bundle X` (X: the known bundle the installed toolchain equals) or `unpinned: the installed toolchain matches no known bundle` |
| `pinned-matches` | the installed toolchain satisfies the lock | **starts**; recorded as `pinned: bundle X ...` |
| `pinned-mismatch` | tools are installed but differ from the lock, or the lock does not cover what the run needs (a PDK it does not pin) | **refused** |
| `pinned-unavailable` | a pinned tool or the PDK is not installed, or there is no runtime | **refused** |
| `invalid` | the lock cannot be read, is not valid, is a link out of the folder, or is from a newer NanoMuck | **refused**; the app never edits a lock it cannot read |

What is compared, for the tools the run depends on (LibreLane, Yosys, OpenROAD, KLayout, Magic, Netgen; Verilator
too when the pipeline simulates), the project's PDK and the runtime:

| Item | Compared with | Result recorded as |
| --- | --- | --- |
| a tool's version, normalised by `versions.py` (`LibreLane v3.0.14` is `3.0.14`) | the pinned version | always |
| a tool that prints a revision (Yosys, OpenROAD) | the pinned `reportedRevision` | `version+revision` |
| LibreLane | the commit of the provisioning checkout, which must have no local changes | `version+revision` |
| a tool that prints no revision (KLayout, Magic, Netgen, Verilator) | nothing more is checked | `version` (the record says "version only") |
| the PDK | the open_pdks commit(s) in the PDK's `SOURCES` | `revision` |
| the base system and the runtime layout | `/etc/os-release`; the doctor script and the checkout's `flake.lock` | `value` |

A value that cannot be read is *unknown* and never counts as a match; a pinned revision the installed tool does not
report is a difference, not a pass. The layout generation is inferred from those two files because provisioning does
not record it yet. Not covered: analog, Verilator-only simulation and the other job kinds do not resolve a pin (only
the ASIC flow and the pipeline do); the Nix store contents; the signature or provenance of anything (nothing here is
signed, and a lock is an unsigned claim a user can edit by hand).

## 6. A refused run

A refused start answers HTTP 409 and starts nothing: no job, no manifest, no folder. The message names the exact
versions on both sides and the options (here from the test suite, whose bundle is named `lts-test`):

```text
This project is pinned to toolchain bundle lts-test (nanomuck.lock.json), but the installed toolchain differs, so the run was not started.
  - Yosys: pinned 0.62, installed 0.61; pinned revision 7326bb7d6641, installed revision 111111111111.
  - OpenROAD: pinned dcf36133a369, installed 111111111111.
Options: (1) Install the pinned bundle lts-test - not available: This release cannot install or switch toolchain bundles yet. Provision a runtime that has the versions listed above, then try again. (2) Move this project to the installed bundle - not available: The installed toolchain matches no known bundle exactly, so there is no bundle to move the project to. (3) Run once as a custom combination
```

In the window an ASIC build that is refused opens a dialog (`app/src/components/LockRefusalDialog.tsx`): what the
project records, what this PC has, and the options below as the service answers them for this project. A possible one is
a button; one that is not possible is text with the reason. Nothing is written or started before a click, **Cancel** has
the focus, and moving the project or installing a bundle is asked a second time. The pipeline panel and the build
experiments show the refusal as text instead. While no Linux tools are installed, a build is refused before the lock is
looked at: the window says that LibreLane is not available, without this dialog.

| Option | When it is available | What it does |
| --- | --- | --- |
| Install the pinned bundle | only when the backend can install and the update source offers a signed, compatible bundle while nothing runs (section 13); never on the real runtime in this release | `POST /api/v1/toolchains/install` (a job), otherwise says why |
| Set up the managed runtime (**Open Runtime Setup**) | there is no runtime | opens Runtime Setup |
| Move this project to the installed bundle (**Use this PC's tools from now on**) | the installed toolchain equals a known bundle that covers the project's PDK | `POST /api/v1/projects/lock`: rewrites the lock file only; earlier runs keep the environment they recorded |
| Run once as a custom combination (**Run once with this PC's tools**) | there is a runtime | `POST /api/v1/projects/lock/custom-run`, then the window starts the same run again, once (section 7) |
| Restore the lock | the lock is invalid | guidance only; replacing it needs `replaceInvalid` |

A project without a lock opens normally as `unpinned`; `GET /api/v1/projects/lock` offers the pin (the known bundle
the installed toolchain equals), and nothing is written until it is accepted. The window offers it in **File → Share
project…** as **Record them now**, or gives the reason why it cannot. A new project is pinned to that
bundle at creation **only** when the daemon already holds a detection less than a minute old (the IDE's toolchain
query makes one) and the project builds for a PDK the bundle covers; the creation never probes and never fails
because of it. An empty project has no PDK yet, so it stays unpinned and offers the pin.

## 7. Custom combinations

A custom combination is a run on a toolchain the project's lock does not allow, started on purpose. It is labelled,
never hidden:

* the user first allows it (`POST /api/v1/projects/lock/custom-run`): it covers **one** run of that project and
  lapses after five minutes; a run that needed no allowance does not spend it;
* the run starts, and its `environment.json` says `state: "custom"`, `source: "custom"`, `verified: false`, a
  `summary` that begins `custom (unverified)`, and a `custom` block with what it overrode and every difference;
* the lock is **not** changed, and no screen may describe the run as pinned or verified;
* a tool the project binds itself (Design Suite) is marked `external`, shown as the user's own executable, and keeps
  the environment from being called verified.

A custom *bundle* (a manifest with `channel: custom`) is valid for the loader and can be pinned like any other
candidate, but nothing in the IDE makes one yet.

## 8. API

All routes are under the daemon's global Host/Origin guard (SEC-1). `descriptorPath` is the project file.

| Route | Does |
| --- | --- |
| `GET /api/v1/toolchains[?refresh=true]` | `{manifests[], invalid[], installed, matches[], match, default, directories}`: the bundles this app knows (and invalid files with their exact problems), the toolchain detected in the runtime, and for each manifest how many comparisons equal (`exact` only when all do). `match.bundleId` is the bundle the installed toolchain equals, the default for new pins |
| `GET /api/v1/projects/lock?descriptorPath=` | `{state, lock, lockSha256, bundle, default, comparison[], problems[], options[], message?, summary, descriptorChanged, scope, installed}`; never writes |
| `POST /api/v1/projects/lock` | `{descriptorPath, bundleId?, expectedLockSha256?, replaceInvalid?, createdByApp?}`: the explicit pin or migration. Answers the same shape with `written: true`. 404 unknown bundle; 400 a draft or withdrawn bundle, or one without a pin for the project's PDK; **409 while the project has an active run** (jobs, a pipeline, an experiment), or when `expectedLockSha256` (`"absent"`: the caller saw none) is not the lock on disk, or the lock is unreadable and `replaceInvalid` is not set. One writer at a time; the file is written through a temporary file and replaced; no other file is touched |
| `POST /api/v1/projects/lock/custom-run` | `{descriptorPath}` answers `{allowed, scope: "next run", expiresInSeconds}` |

`comparison[]` rows are `{kind: tool \| pdk \| runtime, id, result: match \| differs \| missing \| not-pinned \| unknown,
checked, pinned, installed, message}`; `options[]` are `{id, label, available, reason, effect, bundleId, request}`.
`app/src/api/toolchainClient.ts` is the typed wrapper and `app/src/ide/toolchain.ts` reads the answers and has the
plain-language descriptions (a lock state, the recovery options with their confirmations, what a run recorded, what
the evidence allows anyone to say); both are tested against answers the daemon really produced.

## 9. What a run records

`environment.json` is written beside the run's other artifacts: `.wafersmith/runs/<job>/` for an ASIC flow job
(next to `job.json`, which also gets `toolVersions.toolchain`) and `.wafersmith/pipelines/<run>/` for a pipeline
(whose `pipeline.json` keeps `environment: {file, sha256, state, summary, bundleId}`). It holds the state, `source`
(`lock`, `default` or `custom`), the bundle, the full lock as it was, the installed and pinned versions of every
tool and the PDK, the comparison, the problems and when it was resolved and detected. `build_pipeline` shows it as
the record's `environment` block, with the file's path and digest. A run from before locks has no file and shows
`state: "unrecorded"`: it is **not** assumed to have used the current toolchain.

`verified` in the record is narrow: true only for a lock that matched a *known, unedited* bundle that links
evidence, with no tool the user supplied (or, for an unpinned run, an installed toolchain that equals such a
bundle). It never says a maintainer promoted the bundle (read its `status`) and never says what class of evidence
backs it (the manifest says). It is always false for a custom combination and for a run that left no record, and
the IDE helpers refuse to show a custom run as verified whatever a record claims.

## 10. Make, check and promote a manifest

```powershell
.venv\Scripts\python.exe scripts\make-toolchain-manifest.py --id lts-2026.1 --output runtime\toolchains\lts-2026.1.json
.venv\Scripts\python.exe scripts\make-toolchain-manifest.py --check runtime\toolchains\lts-candidate.json
```

The script probes the managed runtime through the daemon's `Runtime` abstraction (read-only: tool versions, the
LibreLane checkout's commit, tag, origin and `flake.lock`, `apt-cache` for Verilator, the PDK's `SOURCES`, ciel's
data source), reads the pins of `daemon/nanomuckd/pdks.py` and `runtime/windows/provision-eda.sh`, and links the
verification output by SHA-256. It never invents a value: whatever it cannot read is `null`, the draft is written
with status `draft`, and the exact missing fields are printed (exit status 2). It also fails a draft that disagrees
with its evidence (a different tool version than the verification run recorded, a PDK commit that differs from the
LibreLane pin, a provisioning tag that differs from the checkout). A valid result is `candidate`. **A maintainer
promotes it** (`status: released`) after the gates; the script never does. `--facts-out` and `--facts-in` keep what
was read, for review or an offline rerun.

## 11. Implemented, and not

| | State |
| --- | --- |
| TC-1 manifest schema, loader, validation, the script, one candidate from this machine | **built** (class S) |
| TC-2 lock, states, refusal with versions and options, explicit pin and migrate, environment record, API, helpers | **built** (class S) |
| One installed bundle, the pin check, the record | works as above |
| Several installed bundles side by side, switching, restoring a previous bundle | **built as an engine** against a fake backend (class S, sections 13 to 19); **not on the real runtime**: its backend has one toolchain and never switches |
| Staged install: download aside, verify digest and authenticity, atomic activation, last known good | **built as an engine** (class S): signature, digests, health, one atomic pointer swap, rollback, journal, job; **the real backend raises `NotAvailable`** (class C), so "install the pinned bundle" stays unavailable on this machine |
| Channels, new-project default and per-project pin in the IDE | API and typed client **built** (`GET /api/v1/toolchains/channels`, `toolchainClient.ts`, `toolchain.ts`); in the window only the pin in **File → Share project…** and the dialog of a refused run; **no screen** for channels |
| Bring-your-own tool versions with visible compatibility | the verdict (verified combination or custom combination, unverified) **built** (`POST /api/v1/toolchains/custom/verdict`); **no way to install or select a custom version in the IDE** (TC-5) |
| Scheduled upstream audit, candidate manifests from upstream changes | **not built** (TC-6) |
| Promotion gate with maintainer approval | **not built** (TC-7); promotion is a manual edit |
| Real signing keys and a public update source | **not built**: the trusted key list is empty, so nothing can be called signed or tested in this release; the feed of this release is the manifests shipped with the app |
| Release tests of the update system (a project on A reopens after B is installed, interrupted downloads, ...) | the nine scenarios (a) to (i) **pass at source level** against a fake backend and a local update server (class S, section 18); **on a clean image: not run** (class C) |

Still open at source level before this can ship in an installer: the manifests are not packaged (an installed daemon
reads `nanomuckd/resources/toolchains`, so `pyproject.toml` and `scripts/build-windows.ps1` must ship
`runtime/toolchains`, which they do not yet; until then an installed build knows no bundle and every project is
"unpinned, matches no known bundle"); and the two schemas, the candidate and the evidence file it links
(`docs/evidence/rtl-to-gds-counter.json`) are not committed, which keeps two packaging guard tests red by design.

> **Note of 2026-12-15: the paragraph above is out of date.** The manifests have been in the installers since 0.5.0-beta.1
> (`scripts/build-windows.ps1:90`, `pyproject.toml:73`), and the two schemas, the candidate and the evidence file are committed.

Needs a clean machine or an independent tester (classes C and I), none of which this work has: provisioning a
fresh Windows 11 machine and finding that its detected toolchain equals the candidate; a project exported on one
machine, imported on another and rerun with the same recorded versions (FLOW-4); Ubuntu 24.04 (no bundle: LIN-3).

## 12. Verify it yourself

```powershell
.venv\Scripts\python.exe -m pytest tests\daemon\test_toolchains.py tests\daemon\test_toolchain_staging.py -q -p no:cacheprovider
$env:NANOMUCK_NATIVE_TESTS = "1"; .venv\Scripts\python.exe -m pytest tests\daemon\test_toolchains.py tests\daemon\test_toolchain_staging.py -k real_managed -q   # the real runtime, read-only
cd app; npx vitest run src/ide/toolchain.test.ts src/api/toolchainClient.test.ts src/ide/toolchainChannels.test.ts src/api/toolchainChannelsClient.test.ts
```

The daemon tests use a fake runtime that answers with the exact strings the managed runtime printed
(`docs/evidence/rtl-to-gds-counter.json`), so they need no WSL. The one opt-in test asks the real runtime which
bundle it equals. Re-running `scripts/verify_rtl_to_gds.py` rewrites the evidence file, and
`test_the_candidate_equals_what_the_verification_run_recorded` then fails on purpose until the manifest is made
again with `scripts/make-toolchain-manifest.py`. The code is `daemon/nanomuckd/toolchains/`: `manifest.py` (schema and loader), `lock.py`,
`installed.py` (detection through `Runtime`), `resolve.py` (states, refusal, options, environment), `record.py`
(reading a run's environment back), `api.py` (routes), `draft.py` (the script's engine), `versions.py` (version
normalisation). TC-3 and TC-4 add `backend.py` (the install backend: the fake and the real read-only one),
`signing.py` with `trusted-keys.json` (authenticity), `journal.py` (the crash-safe record of an install),
`channels.py` (feed, trust rules, compatibility, custom verdicts) and `staging.py` (the engine); their tests are
`tests/daemon/test_toolchain_staging.py`, which drives the engine against `FakeBackend` and the local update server
of `tests/daemon/fixtures/toolchains/update_server.py`.

## 13. Channels and the staged install (TC-3, TC-4)

Evidence class **S**. Everything in sections 13 to 18 is tested against `FakeBackend`, a small on-disk runtime inside
a temporary folder, and a directory standing in for an update server. **The real backend of this release only reads.**
Nothing here installs a bundle on this or any machine, and nothing has been run on a clean image (class C).

| Piece | What it is |
| --- | --- |
| `InstallBackend` | the machine a bundle is installed onto: `fetch(bundle, staging_dir, progress)` puts the pieces into the staging folder and returns them with their SHA-256; `probe_installed()`; `health(bundle)`; `activate(bundle)` (one atomic pointer swap, which also makes the bundle part of the store); `current()` and `previous()` (the two ends of the pointer) |
| `FakeBackend` | the test double: an on-disk runtime (`installed/<id>.json`, `pointer.json`) that copies artifacts from the update-server directory and injects every fault a scenario needs (a wrong file, a crash after N bytes or right after the swap, a failing health check, a gate that parks the download). **It is never wired into the app** |
| `WslRuntimeBackend` | the real one. `current()`, `probe_installed()` and `health()` come from the daemon's existing detection of the managed runtime; `fetch` and `activate` raise `NotAvailable("adding another bundle to the managed runtime needs clean-machine verification, which has not been done yet")`. It writes nothing: reading the channels creates no file |
| `ToolchainManager` | the engine of `staging.py`: install, activate, restore, the channel report, recovery after a crash |
| the feed | where manifests come from: a directory of `<id>.json` and `<id>.json.sig`. In this release it is the manifests shipped with the app (`BundleFeed` is the seam for a network source, which is not built) |

The engine keeps its own state in `%LOCALAPPDATA%\NanoMuck\toolchains\` (never inside a project): `install-journal.json`
(section 16), `state.json` (active, previous, last known good, a short history), `accepted/` (the manifest and signature
of every installed bundle exactly as they were accepted) and `staging/<install id>/`. The runtime's own store (what is
installed, where the pointer is) belongs to the backend.

### The install

```text
queued -> fetching -> verifying -> health -> activating -> done (activated | staged)
              \            \          \          \
               +------------+----------+----------+--> failed | cancelled | interrupted
```

| State | What happens | Fails with |
| --- | --- | --- |
| request | before anything is downloaded: nothing else is running, the backend can install, the bundle exists, its manifest is valid and admitted (section 15), it is not installed already, it is compatible with this machine (section 17) | `409` with a code (section 14); nothing is created |
| `fetching` | the exact bytes of the manifest and signature that were judged are copied into the staging folder; the backend fetches the pieces *aside*, into that folder, keeping every file that is already whole | `fetch-failed` |
| `verifying` | the signature is checked again on the staged copy; **the engine hashes every file itself** against the digest the manifest pins (the backend's own digest is never trusted) and compares a component pinned by a commit or narHash with the revision the backend resolved it to | `staged-manifest-changed`, `digest-mismatch`, `revision-mismatch`, `artifact-*` |
| `health` | compatibility (platform, base system, layout generation, the app and daemon ranges), the backend's health check, and the version each tool reports against the manifest's | `health-failed`, `incompatible-*` |
| `activating` | refused when anything runs (looked at again right before the swap); the verified manifest is kept in `accepted/`; one atomic pointer swap; the new bundle is checked; a bundle that fails is put back at once | `busy` (the bundle waits, verified), `activation-failed`, `activation-health-failed` |
| `done` | `activated`, or `staged` (verified and healthy, waiting for the moment nothing is running or because `activate` was false) | |

Any failure leaves the active bundle as it was and removes the staging folder. (The one exception: a bundle that fails
its check right after the swap when there is no earlier bundle to put back, `health-failed-after-switch`.) The last
known good bundle is the bundle the new one replaced, **if it passed its own health check at that moment**. Restoring puts it back through the same
checks. **An install never touches a project's lock**: a pin changes only through `POST /api/v1/projects/lock`.

### Channels, retention and pins

* **LTS, Preview, Custom** are the `channel` of a manifest; what a channel may contain depends on signatures (section
  15). A bundle is **tested** only when it has a valid signature from a trusted key **and** its manifest links evidence;
  the IDE reader checks both again.
* An older bundle stays installed when a newer one is activated (**retained**). A project pinned to a retained bundle is
  judged by *that bundle's* tools and keeps resolving as `pinned-matches`; one pinned to a bundle that is installed
  nowhere is `pinned-unavailable`, with the exact pinned versions, what is installed, and an *install the pinned
  bundle* option when the bundle can be installed here. While the pointer is being moved a run is refused with "being
  switched right now" rather than judged by a half-moved toolchain.
* **New projects pin the active bundle** (the channel default); activating another bundle changes what *new* projects
  pin and nothing else. Moving an existing project is the explicit pin of section 8.
* **Limit**: retention and per-project resolution are proven at the level of the resolved environment and the run
  record. Launching a run with a retained bundle's tools while another is active needs a backend that keeps per-bundle
  roots and adapters that honour the pinned bundle (`environment.json` already says `toolchain.retained`); no such
  backend exists yet (class C, section 19).

## 14. API of channels and installs

All routes are under the daemon's global Host/Origin guard. A refused change answers `{detail, code, reasons}`: `detail`
is the sentence to show, `code` is stable, `reasons` lists what is running behind a `busy`.

| Route | Does |
| --- | --- |
| `GET /api/v1/toolchains/channels[?appVersion=]` | `{channels[{id, label, meaning, recommended, bundles[]}], active, previous, lastKnownGood, newProjectDefault, restore, installed[], install, invalid[], busy, switching, backend, runtime, host, detected, trust, customAdapters, notes}`. Reads. Its only write is to bring `state.json` in line when something else moved the runtime's pointer, and it never records a pointer that this process is moving (a status poll in the middle of an activation must not adopt a bundle that is about to be put back) |
| `POST /api/v1/toolchains/install` | `{bundleId, activate?: true, allowUnverified?: false, appVersion?}` starts the install as a **job** of kind `toolchain_install` (`202`), or refuses (`409` busy, unsigned, incompatible, already installed, ...; `404` unknown bundle; `501` not available) |
| `POST /api/v1/toolchains/activate` | `{bundleId, appVersion?}` makes an installed or staged bundle the active one: `{action: {changed, active, previous, lastKnownGood, reason, message?}, channels}` |
| `POST /api/v1/toolchains/restore` | `{}` puts the last known good bundle back (same answer) |
| `POST /api/v1/toolchains/custom/verdict` | `{baseBundleId, overrides: {tool: version}}` the verdict on your own versions (section 17); changes nothing |

A **bundle** of the report carries `id, title, channel` (where it is shown; an unverified install of a Preview bundle
reads `custom`), `declaredChannel, status, createdAt, manifestSha256, supersedes, platforms, runtime, tools[], pdks[]`,
`signature {state, code, message, keyId}`, `tested`, `trust` (`tested | signed | unsigned | invalid-signature |
untrusted-signature | unverified`), `evidenceClasses[]`, the flags `installed, active, retained, previous,
lastKnownGood, staged, interrupted, conflict, unverified`, `compatibility {state, checks[], notes[], requires[]}`,
`install {allowed, reason, needsOptIn, optInChannel, optIn, request}` and `activate {allowed, reason, request}`. Every
disabled button has its `reason`; an allowed one carries the `request` to send. `optIn` is present only for an
unsigned Preview or Custom bundle and carries the request with `allowUnverified: true`. `restore {allowed, reason,
target, request}` is the same for the restore button. `install` is the journal of section 16 (no staging paths).

The install job appears in `GET /api/v1/jobs`, can be cancelled with `POST /api/v1/jobs/{id}/cancel` until it starts
activating, publishes `job.created`, `job.updated`, `job.log` and `job.completed` on the event stream (and
`toolchain.changed` after a switch), and **counts as activity for the app-update check** (UPD-3). Refusal codes:

| Code | Meaning |
| --- | --- |
| `busy` | a project run, a pipeline, an experiment, a terminal, a native tool session, a runtime setup or a tool installation is active, or what runs could not be read (which counts as busy) |
| `change-in-progress` | an install, activation or restore is already under way |
| `unsigned`, `bad-signature`, `untrusted-signature` | section 15 |
| `bundle-status`, `unsafe-bundle-id`, `invalid-manifest` | a draft or withdrawn bundle; an id that is a Windows device name (`nul`, `con`, ...) and cannot name a file; a manifest that does not validate |
| `incompatible-platform`, `-runtime`, `-base`, `-layout`, `-daemon`, `-app`, `-requirement` | section 17 |
| `already-installed`, `already-staged`, `bundle-id-conflict` | the bundle is here; the update source serves other content under the id of an installed bundle (an id never changes content) |
| `not-installed`, `manifest-unknown`, `health-failed`, `nothing-to-restore`, `runtime-unavailable` | activation and restore preconditions |
| `digest-mismatch`, `revision-mismatch`, `artifact-missing`, `artifact-unexpected`, `fetch-failed`, `staged-manifest-changed`, `staged-signature-changed`, `staging-missing` | what verification found (in the journal; the job fails) |
| `activation-failed`, `activation-health-failed`, `health-failed-after-switch` | the swap failed; the new bundle failed its check and the previous one was put back; it failed and there was nothing to put back (the one case where the active bundle is not the one that was) |
| `not-available` (`501`) | this release's backend cannot install or activate: the sentence of section 13 |

## 15. Authenticity: signed manifests

A manifest says which tools a bundle is made of and the digest of each, so whoever can change a manifest can change what
is installed. `signing.py` verifies a **detached Ed25519 signature over the canonical manifest bytes** (the sorted-key,
no-whitespace, ASCII JSON that already defines `manifestSha256`, so line endings and key order never matter).

* The signature is `<manifest>.json.sig`, a small closed JSON document `{schemaVersion: 1, algorithm: "ed25519", keyId,
  signature (base64, 64 bytes), manifestSha256?}`. The manifest's own schema is closed and has no signature field.
* The keys that count are in `daemon/nanomuckd/toolchains/trusted-keys.json` (`{id, algorithm, publicKey, channels,
  status, notBefore, notAfter, note}`). **In this repository the list is empty**: no release signing key exists, real
  keys live in release infrastructure and only their public halves are ever added here, by a reviewed change. The tests
  generate throwaway keys at run time and never read the file; **the app therefore accepts no signed bundle, and
  every bundle of this release reads "unsigned"**. A list that cannot be read trusts nothing, and a malformed or ambiguous
  entry is dropped, never half trusted (fail closed). The file is added to the installer (`scripts/build-windows.ps1`,
  `--add-data`); that the frozen daemon finds it is not tested (class C).
* The verdict is `valid`, `missing`, `invalid` (bad format, a signature that does not verify, a manifest changed after
  it was signed) or `untrusted` (unknown, revoked, not yet valid or expired key, or a key that may not sign this channel).

| Manifest | LTS | Preview | Custom |
| --- | --- | --- | --- |
| valid signature | admitted: **tested** if it links evidence, else only *signed* | admitted | admitted |
| no signature | **never**, not even with the opt-in | only when you explicitly choose to install it as an unverified Custom bundle (`allowUnverified`); it stays labelled unverified everywhere and is never "tested" | the same |
| invalid or untrusted signature | refused | refused | refused |
| status `draft` or `withdrawn`, or an unsafe id | refused | refused | refused |

**Decision needed (dependency).** The daemon does not declare `cryptography` (it is installed in the developer
environment only), so verification is RFC 8032 implemented with the standard library. It checks the scalar range, the
canonical encodings and small-order keys, passes the RFC 8032 test vectors, agrees with `cryptography` in a test when
that package is present, and takes about 2 ms per signature. It handles only public data, so it needs no constant-time
arithmetic. Before real keys are used the owner should either declare `cryptography` and pass it in through
`SignatureVerifier` (the one seam), or have this verifier reviewed from outside. The module can verify and never sign.

## 16. The journal and recovery after a crash

`install-journal.json` is written (temporary file, flush to disk, atomic replace) **before** the work a state announces
starts, so the file never claims more than what happened. A file that is not a journal is moved aside, never deleted.
At the next start the engine decides what an install in flight is, and removes what nothing refers to:

| When the process died | At the next start | Then |
| --- | --- | --- |
| `queued`, `fetching`, `verifying`, `health` | `interrupted`, resumable; the active bundle was never touched | installing the same bundle again resumes: files whose digest is right are kept (not downloaded again); choosing another bundle drops the staging folder and records "discarded" |
| `activating` | the backend's pointer decides: moved, and the bundle passes its check: recorded as installed and done; not moved: `interrupted` | no half-recorded activation |
| `done` (staged), waiting | kept for activation, verified again first; if its files are gone: `failed` (`staging-missing`) | |
| any finished state | staging folder removed, leftover temporary files removed | |

A pointer that moved without the engine (a runtime that was re-provisioned) is adopted, never overwritten, and the
bundle it left becomes the last known good only if it is still installed.

## 17. Compatibility and custom combinations

`channels.py` checks, for every bundle, the host platform (`platforms`), the runtime's platform, base system and layout
generation (this app runs generation 1), and the app and daemon version ranges. The manifest schema is closed and has no
range field, so a range is a line of the manifest's own `compatibility` list that begins `requires:` (for example
`requires: daemon >=0.4.0a5,<0.5`); every other line is a plain note. A range this app cannot read **blocks** (fail
closed); a version the window did not report is "not checked", said so and never assumed fine (`compatible`,
`unchecked`, `incompatible`).

Bring-your-own versions are supported where an adapter supports them (the report's `customAdapters`: `own-executable`,
a binding to the user's own program, always unverified; `apt-version`, an explicit repository version). The verdict is
**verified combination** only when a *tested* bundle lists exactly that set of tool versions; otherwise **custom
combination (unverified)** with the reasons. **An OpenROAD override inside a managed LibreLane bundle is always a custom
combination until a manifest says it is verified.** A tool no adapter can run in another version is refused. This is the
verdict only: nothing installs or selects a custom version yet (TC-5).

## 18. The TC-8 scenarios, at source level

`tests/daemon/test_toolchain_staging.py` (79 tests that run, one opt-in) with the update server of
`tests/daemon/fixtures/toolchains/update_server.py` (a directory of signed manifests and artifacts; every key is
generated inside the test). Each scenario test is named for what it proves. During this pass each guard was also
checked by hand by breaking the rule it guards (13 deliberate mutations of the engine: an invalid signature admitted, an
unsigned LTS bundle admitted, a wrong digest or revision accepted, the busy check skipped at either look, a failed health
check ignored, no last known good recorded, no rollback, a swapped staged manifest, an unmarked interrupted install, a
missing pin not unavailable, an incompatible bundle installable); every one was caught by a test, and two gaps that this
found (a status poll adopting a pointer in motion, the last look before the swap) now have tests. The mutation script is
not kept.

The answers of the daemon that the window's reader is tested against are
`app/src/ide/fixtures/toolchain-{channels*,verdict-*,action-*,refusal-*,install-job}.json`. They are made by
`test_the_windows_fixtures_are_what_the_engine_answers`, which compares the shape of every stored answer with what the
engine answers now and fails when they differ; after a change of the engine's answers run it with
`NANOMUCK_WRITE_FIXTURES=1` to rewrite them, then run the window's vitest.

| Scenario | Test |
| --- | --- |
| (a) a project pinned to A reopens and reruns after B is installed and activated, while another project is explicitly migrated to B | `test_tc8_a_...` (one lock rewritten, nobody else's) and `test_a_new_project_pins_the_channel_default_...` |
| (b) invalid signature refused, nothing staged is activated | `test_tc8_b_an_invalid_signature_...` (tampered, garbage, impostor key, another bundle's signature, unknown key), `test_tc8_b_a_manifest_swapped_after_it_was_judged_...`, `test_an_unsigned_bundle_is_never_accepted_into_lts_...` |
| (c) invalid digest refused | `test_tc8_c_...` (a changed file, a wrong commit, a missing file), `test_a_digest_is_checked_by_the_engine_...` |
| (d) a pin to a bundle that is not installed names the exact versions and the options | `test_tc8_d_a_pin_to_a_bundle_...`, `test_tc8_d_the_offer_to_install_says_why_...` |
| (e) interrupted download: resumes or is cleaned, the active bundle untouched | `test_tc8_e_...` (a kill mid-file, mid-hashing, mid-check, right after the swap; a different bundle chosen after a restart) |
| (f) incompatible combination refused or labelled | `test_tc8_f_...` (daemon and app range, base, layout, platform, an unreadable range; a version nobody reported; custom verdicts) |
| (g) activation while a build is active is refused with the reason | `test_tc8_g_...` (activate, restore and install; a build that starts during the download or during the checks) |
| (h) failed health check after staging leaves the previous bundle active, recorded | `test_tc8_h_...` (a failing check, a tool that reports another version, a bundle that fails after the swap and is put back) |
| (i) last known good restore after a bad activation | `test_tc8_i_the_last_known_good_bundle_is_restored_...` |

**What these do not show**: that a real bundle can be downloaded, hashed, unpacked and switched in the managed WSL
distribution; that the downloaded bytes are what a maintainer built (no key exists); that a clean machine ends up in
the same state. The one opt-in test (`NANOMUCK_NATIVE_TESTS=1`) reads the real runtime of the developer machine,
finds it equal to `lts-2026.1-candidate`, shows it as unsigned, and checks that a read creates no file.

## 19. What is not built, and what needs a clean machine or a tester

| Item | State |
| --- | --- |
| A backend that installs into the managed runtime (per-bundle roots, hashed downloads, an atomic pointer, health by running the tools) | **not built**; needs class C |
| Launching a run with a retained bundle's tools while another is active | **not built** (needs that backend and adapters that read `toolchain.retained`) |
| A signing key, a network update source, a publication step | **not built**; keys stay in release infrastructure |
| A screen for channels, installs, restore and custom versions | **not built** (the API, the typed client and the words are) |
| Installing or selecting a custom version | **not built** (TC-5); only the verdict exists |
| Disk-space and network-proxy preflight for a download | **not built** |
| Removing a retained bundle | **not built**: bundles are kept; nothing is deleted by this code. The protocol has no "remove": a bundle that was activated, failed its check and was put back stays in the backend's store (it reads as installed; activating it again runs the same checks and it is refused, or put back again, while it is still unhealthy) |
| Clean-machine run of the nine scenarios; an independent tester on a machine of their own | **not run** (classes C and I) |
