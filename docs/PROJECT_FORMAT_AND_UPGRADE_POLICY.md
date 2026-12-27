# Project format and upgrade policy

Date 2026-11-24, version updated 2026-12-15. Source: version 0.5.0-rc.1. Checklist item QUAL-2 of the
[LTS release checklist](LTS_RELEASE_CHECKLIST.md); it builds on [TOOLCHAIN_PINNING.md](TOOLCHAIN_PINNING.md).

> **Status.** Each section has two parts. **Today** is read from the source and, where a command is shown,
> was run against it (evidence class S: a developer machine, never a clean one). **Proposal for the LTS**
> is what the first LTS release would promise; it becomes a promise only when the owner accepts it together
> with the [maintenance policy](MAINTENANCE_POLICY.md). Nothing here was tested on a second machine
> (class C) or by an independent tester (class I).

## 1. In short

* A project is an ordinary folder with one `<name>.nanomuck` file (plain JSON, relative paths) beside your
  sources. The app does not hide it from you and does not need to rewrite it to open it.
* Projects from version 0.5.0-rc.5 and before end in `.sbproj`. They open and are saved under their old
  name; nothing is renamed. An older NanoMuck cannot open `.nanomuck`: rename the file to `.sbproj` there. The
  content is the same. If the project uses a setting that the older version does not know (own blocks in a chip, a time or a range
  in a Monte Carlo measurement, a DC sweep that ends below zero, the temperature of a simulation, the frequency of a curve
  as a limit or as a Monte Carlo measurement, a Monte Carlo run of a drawing without a circuit file, several tests, options of a
  test (`plusargs`) or its random number (`seed`), values for the parameters of the top module, or another
  simulator than Verilator in the project file), the older version
  refuses it and names the place: take the setting out there, or keep a copy of the project from before the update.
* **Opening a project never changes your project files** (the descriptor, your sources, the toolchain lock).
  Upgrading NanoMuck never changes them or your recorded runs either. Only things you do (Save, Pin,
  Apply, Run) write. The one thing opening can write is a note in a build experiment's own record that its
  run was interrupted (section 5).
* A newer project cannot be opened by an older app. Today there is only one project format (version 1),
  so every release opens the content of every project; the rules for the day a second version exists are in section 3.
* Sharing a project means sending a **portable ZIP** (section 6). It carries your files and tool
  requirements, **not** your recorded runs, tool paths, tools or PDKs. The other person re-runs it.
* Recorded runs belong to the folder they were made in (section 5). Back the folder up and restore it to
  the **same path**.

## 2. What is in a project

| What | Where | Travels in a shared ZIP | Written by |
| --- | --- | --- | --- |
| The project descriptor | `<name>.nanomuck` (older projects: `<name>.sbproj`) | yes (required) | you, through Save or the settings panels |
| Sources, testbenches, constraints, notes | the folders you made | the files the project is known to need are ticked for you; you can tick more | you |
| Tool requirements (which tools, which versions) | `nanomuck-suite.json` | yes, added automatically | the Design suite panel, on **Save toolchain** |
| The toolchain lock | `nanomuck.lock.json` beside the project file | yes: it is ticked for you when the project has one | **Record them now** in the share panel, another explicit pin, or the creation of a project from a template ([when](TOOLCHAIN_PINNING.md#6-a-refused-run)); never on open or run |
| The project file as it was when it was last saved or when a run last began, for the day when another program damages it | `.wafersmith/last-good/<project file>.json` | **no**: hidden folders are refused | the daemon, when it writes good settings or starts a run, never on open (`_keep_last_good` in `daemon/nanomuckd/projects/service.py`) |
| Recorded runs, results, exports, native-tool wrappers | `.wafersmith/` | **no**: hidden folders are refused | the daemon, when you run something |
| Local executable bindings | `%LOCALAPPDATA%\NanoMuck\tool-bindings\<hash>.json` (or `NANOMUCK_SETTINGS_DIR`), outside the project | **no** | the Design suite panel |

`daemon/nanomuckd/design_suite.py` (`binding_path`, `safe_bundle_path`) is the source for the last three
rows. A project created from a template is a **copy** of it: a newer template in a newer app never changes a
project you already have.

## 3. The project file and its versions

**Today.** The format is `schemas/project.schema.json`. `schemaVersion` is the constant `1`
(`schemas/project.schema.json:64-66`); `name` is required; nearly every object is closed
(`additionalProperties: false`), so a key the schema does not know is an error. The project service
validates on open and before every write (`daemon/nanomuckd/projects/service.py:123-127`). These are the
real answers of the validator to a descriptor that is newer or extended (checked on 2026-11-24 against
`examples/counter/counter.sbproj` with the schema of this tree):

| The file has | The app says |
| --- | --- |
| `"schemaVersion": 2` | `Invalid project descriptor at schemaVersion: 1 was expected` |
| an extra top-level key | `Invalid project descriptor at project: "futureField" is not known here. The project may have been saved with a newer version of NanoMuck. Open it with that version, or correct the name.` |
| an extra key inside `asic` | `Invalid project descriptor at asic: "futureField" is not known here. The project may have been saved with a newer version of NanoMuck. Open it with that version, or correct the name.` |
| no `schemaVersion` | `Invalid project descriptor at project: 'schemaVersion' is a required property` |

Three consequences, all verified from source:

1. There is **no migration code** for project files. The only migration in the repository is the toolchain
   lock's explicit "move this project to the installed bundle" (section 4), which rewrites the lock file
   and nothing else.
2. A newer app cannot make a project the older app still opens by adding a key: **any added key breaks
   older readers**, even without a version bump.
3. A key that this version does not know is refused with a sentence that names a newer version as a possible
   reason. A higher `schemaVersion` still gives only `1 was expected`.

What protects projects today is a test: `tests/daemon/test_release_compat.py` opens all 18 example descriptors
exactly as release `68adab0` (the installer of 2026-10-07) shipped them, and a job record written on
2026-09-29, in the current source. The old job record loads but is **never** counted as current evidence.

### Proposal for the LTS

| Rule | Meaning | Needs before it can be promised |
| --- | --- | --- |
| **Never on open** | Opening, reading or running a project never writes its descriptor. Migration is an explicit action that shows what will change, keeps the old file beside the new one and writes only the descriptor. | The migration feature (not built) |
| **N and N-1** | A release whose newest project format is N opens projects of formats N and N-1. | Fixtures of format N-1 for every template, opened by format N in a test, **before** N=2 ships. Today N=1, so the rule holds trivially |
| **Refuse a newer project in words** | A project of format above N is refused with a message naming both versions and telling the user to update. | A dedicated message for a higher `schemaVersion` (today: `1 was expected`) |
| **A frozen schema inside an LTS line** | Patch releases of an LTS line do not change `schemas/project.schema.json`. A fix that needs a new key waits for the next minor line, with a version bump. | A test that pins the schema's SHA-256 for the line |
| **One format, many tools** | The format stays usable without NanoMuck: plain JSON, relative paths, no machine paths. | Already a design rule ([CONTRIBUTING.md](../CONTRIBUTING.md#design-rules)); keep the test |

## 4. The toolchain lock

The lock is described in full in [TOOLCHAIN_PINNING.md](TOOLCHAIN_PINNING.md); this is what an upgrade does
to it.

**Today.**

* `nanomuck.lock.json` has `schemaVersion` 1 and no file path in it, so a copy resolves the same way
  on another machine.
* It is written only by `POST /api/v1/projects/lock` (an explicit pin or migration), never by opening a
  project, reading a lock or running a build. A new project is pinned at creation only when the daemon
  already holds a detection less than a minute old and the project builds for a PDK the bundle covers.
* An app upgrade does not touch it. After an upgrade, a project whose lock names a bundle the new app does
  not know is `pinned-unavailable` or `pinned-mismatch` and **its runs are refused with the exact versions
  and the options** ([TOOLCHAIN_PINNING.md](TOOLCHAIN_PINNING.md#6-a-refused-run)).
* A lock written by a newer NanoMuck (`schemaVersion` above 1) is *invalid* in this one: runs are
  refused and the app never edits a lock it cannot read (`daemon/nanomuckd/toolchains/lock.py:135`).
  That is the one place where **rolling back the app can lock you out of a project**; today it cannot
  happen because the lock format is still 1.
* The bundle manifests are listed for packaging in source (`pyproject.toml`, `scripts/build-windows.ps1`) but no
  installer was built with them in this work, so what an installed build knows is *not yet verified*. An installer
  made before that change knew no bundle and treated every project as "unpinned, matches no known bundle"
  ([TOOLCHAIN_PINNING.md](TOOLCHAIN_PINNING.md#11-implemented-and-not)).

**Proposal for the LTS.** The lock format is frozen inside an LTS line like the project format. A bundle
is added by a new manifest, never edited: a manifest that changed after projects were pinned is reported
(`manifest-changed`). Moving a project to a newer bundle is always the user's explicit action.

## 5. What is recorded with a run, and how long it stays readable

**Today.** Everything below lives inside the project under `.wafersmith/`, next to the work it describes.

| Record | File | Holds |
| --- | --- | --- |
| A job (simulation, ASIC build, analog run, ...) | `.wafersmith/runs/<job>/job.json` | the exact commands, `toolVersions`, an `inputFingerprint` (SHA-256 of every input file), a digest of the settings the run read, the name, the options and the random number of its test, stages, metrics, the build-acceptance checklist, artifacts, errors (`daemon/nanomuckd/models.py:349-408`) |
| Which lines a simulation reached | `.wafersmith/runs/<job>/reached.json` | only of a run that was started with **Measure which lines the test reaches** (`runOptions` in its `job.json` says `measure`): per design file the counted lines, those that were never reached and those that were reached in part. Beside it lie `nanomuck_reached.sv`, the file that NanoMuck gave the simulator for this, and `nanomuck_reached.dat`, the counts of the simulator, from which the list of all tests together is made. No result depends on them (`daemon/nanomuckd/reached.py`) |
| The toolchain a run resolved | `.wafersmith/runs/<job>/environment.json` | the state (`pinned-matches`, `unpinned`, `custom`, ...), the full lock as it was, installed and pinned versions of every tool and the PDK, the comparison ([TOOLCHAIN_PINNING.md](TOOLCHAIN_PINNING.md#9-what-a-run-records)) |
| A pipeline (simulate, then build) | `.wafersmith/pipelines/<id>/pipeline.json` | the two job ids, status, options, and a pointer to its `environment.json` with its SHA-256 |
| Artifacts | beside the job: GDS, reports, logs, `wafersmith-build-evidence.json` | what the tools wrote |
| Experiments, exports, an externally reported outcome | `.wafersmith/experiments/`, `.wafersmith/exports/`, `.wafersmith/acceptance/` | their own records |

How long they stay readable:

* **Nothing deletes them.** The daemon contains no retention, pruning or expiry code for run records (a search
  for it finds none). They stay until you delete the folder.
* **Opening reads them and does not rewrite them**, with one exception: when a project is opened, a build
  experiment whose daemon stopped mid-run is brought up to date in **its own record**: finished results are
  adopted from the saved job records, unfinished candidates are marked *interrupted*, and its owner marker is
  removed; nothing is re-run (`daemon/nanomuckd/experiments/service.py:971-976`). A job or pipeline that was
  still "running" when the daemon stopped is *shown* as interrupted or failed with "outcome unknown" and is never
  shown as passed; the file on disk is not changed (`daemon/nanomuckd/jobs/manager.py:23-24`;
  `daemon/nanomuckd/jobs/manager.py:216-219`;
  `daemon/nanomuckd/pipeline.py:255-261` for a job, and for a pipeline `daemon/nanomuckd/pipeline.py:1179-1186`:
  "The daemon stopped during this run; its outcome is unknown.").
* **A run from before locks has no environment file** and is shown as *unrecorded*. It is not assumed to
  have used today's toolchain (`daemon/nanomuckd/toolchains/record.py`).
* **An old passing result is shown, but marked out of date** when the files or settings it was made from
  changed since, and a record that predates the settings digest never counts as current evidence
  (`tests/daemon/test_release_compat.py`).
* **Since 0.6.0 a record says that it names every file that was there** (`2:` before the digest under
  `descriptor` in its `inputFingerprint`). Earlier releases did not find every file that a schematic or a CACE
  data sheet uses, so their records can be silent about one. Such a result stays current only while no time of
  the file, nor of a folder on the way to it, is later than the run (`daemon/nanomuckd/freshness.py`). Three
  changes leave no such time and are not noticed: the file is not there any more (moved away or renamed), an
  older file was copied over it (Windows leaves every time as it was), or one was moved from another disk
  into the main folder of the project. Run the check again if you did one of these. An earlier release opens
  the newer records, but its sign-off page does not count them until you run the check there again.
* **A record the reader does not understand is skipped, not shown**: a malformed record never stops a
  project from opening (`daemon/nanomuckd/jobs/manager.py:225-227`), and a job whose `kind` the running
  release does not know is skipped. So after **rolling back**, runs of a kind only the newer release knows
  disappear from the lists; their files are still there.
* **Records are tied to the folder they were made in.** Each job and pipeline record names its project
  folder (`projectRoot`) and counts only for that exact folder; this is deliberate (a record that came
  with someone else's project must not pass as yours). In a project folder copied or moved to another path,
  **Results** lists the records that came with it as **earlier runs**: read-only, never counted by the
  Overview, the guide, sign-off or exports, and nothing is adopted or rewritten
  (`daemon/nanomuckd/earlier_runs.py`). The folder name is not proof that a run happened on this PC:
  a record edited to name the folder, or a folder placed at the path its records name, counts.
  Chip assembly follows the same rule: block builds that came with the folder must be built again here. It and
  **Latest gate schematic** ask which folder a record names, not whether the text is identical: another spelling
  of this folder's path (letter case, slashes, a trailing separator, a `\\?\` prefix) is this folder for them.
  **Latest gate schematic** also searches a run folder that holds no record at all; such a folder is not listed.
  The earlier-runs list and chip assembly read a record only from the run folder it names as its own, under one
  link rule: `.wafersmith` and `runs` may be links or junctions only to a place inside the project, a run
  folder and its record may not be links, and every file taken must stay inside its run folder. 0.5.0-beta.2
  and earlier releases do not list earlier runs.
  Restore a backup to the same path to have its runs count again.

**Proposal for the LTS.**

* A run record written by any release of an LTS line stays readable by every later release of that line, and
  an upgrade never rewrites a record. *Not yet verified*: the one compatibility test (section 3) covers one job
  record from one earlier release; a test per record kind is needed before this is promised.
* Every record kind gets a `schemaVersion`. Today three of the four carry one (`environment.json`, `pipeline.json`
  and the experiment record) and `job.json` has none (`daemon/nanomuckd/models.py:349-408`). Readers skip a
  newer record with a visible note instead of silently.
* A way to make a project's run history count again after it moves, as an explicit step recorded outside
  the project (today the history can be seen as earlier runs, and does not count).

## 6. Sharing a project so another user can reproduce it

"Reproduce" here means: the other person installs the same NanoMuck, sets up the same toolchain, imports the
project and gets the **same recorded tool versions and the same accepted result**. A **byte-identical GDS on a
second machine is not claimed** and has not been checked (checklist item FLOW-4 is open: it needs a second
machine).

### What the portable ZIP does

From **File → Share project…** (`app/src/components/SharePanel.tsx`; the daemon side is
`daemon/nanomuckd/declared_files.py` and `daemon/nanomuckd/design_suite.py`):

* The panel ticks the files the project is known to need: the descriptor, every file it names, what decides whether a
  result is current, what those files include or load by a name written out in them, the schematic of an Xschem symbol,
  the record of a finished chip with the files it was made with, the lock and the guides. A needed file that is
  unticked or missing is named in a warning, and the number of other project files that stay behind is always shown.
  The list cannot be complete: a script can open a file whose name is put together while it runs. You
  must confirm you reviewed the selection for secrets, missing dependencies and redistribution rights ("Review selected
  files and redistribution rights before sharing", `daemon/nanomuckd/design_suite.py:425`).
* The ZIP holds those files, `nanomuck-suite.json`, a manifest with a SHA-256 for every file, and a short
  README. At most 2000 files and 64 MiB in all (`daemon/nanomuckd/design_suite.py:430` and
  `daemon/nanomuckd/design_suite.py:448`). Hidden files and folders, credentials by name, tool binaries and
  ZIPs inside the ZIP are refused, each with its reason ("This looks like a key or a password file. It is
  never shared.", `daemon/nanomuckd/design_suite.py:291`).
* The manifest says `readyForTapeout: false` and `toolsBundled: false`. Tools, PDKs, licences, credentials, earlier
  runs and imported measurements are not included.
* **Import** (**Open a shared project (ZIP)…**) creates a **new** folder (it refuses an existing one), checks every
  file against its SHA-256, rejects Windows-reserved and non-portable names, links and paths that are too long for
  Windows, opens the descriptor to validate it, and only then moves the folder into place
  (`daemon/nanomuckd/design_suite.py:495-651`). A refused ZIP leaves nothing behind, and the message says which check
  failed and names the file. The one folder an import may make besides the new one is the suggested projects folder
  (`NanoMuck` in your home folder), when it does not exist yet.
* The fingerprints detect **corruption**, not a malicious author. Imported scripts are untrusted: they never
  run on open, but they run when you start the job that uses them. Before the first such start, NanoMuck asks
  **Run code from this project?**, once for each folder. It does not ask only for a project that this version made in that
  folder from a template ([WORKSPACE.md](user-guide/WORKSPACE.md#trusting-a-project)).

### Checklist for the sender

1. Run the build once on your machine and keep it green: the recorded versions are what the receiver
   will be compared with.
2. Choose **File → Share project…**. If the project does not record its tool versions, the panel says so. **Record them
   now** writes `nanomuck.lock.json` beside the project file and nothing else; it is offered only when your installed
   tools equal a known bundle, and otherwise the panel gives the reason. Without a lock the project arrives
   **unpinned**: the receiver's runs then use the receiver's versions without a question.
3. Leave the ticked files ticked, the lock among them, and look at the other project files once.
4. Keep paths relative and short. Do not put credentials, binaries or generated bulk in the selection.
5. **Create the ZIP** and send it with the SHA-256 the panel shows, your NanoMuck version and build, the bundle
   id in the lock, and the result you got (accepted or not, and which checks were reviewed).

### Checklist for the receiver

1. Install the same NanoMuck release and finish setup until the readiness panel says **Ready to build**
   ([FIRST_RUN.md](user-guide/FIRST_RUN.md)). The same release does not guarantee the same tool versions. Looking at
   the files works without the Linux tools.
2. Check the ZIP's SHA-256: `Get-FileHash .\project.zip -Algorithm SHA256`.
3. Choose **Open a shared project (ZIP)…** on the start screen or in the **File** menu, then the ZIP, a name for the
   **new** folder and a folder with a short path. If files are named as missing, ask the sender for them. Read the
   README and the scripts before running anything.
4. If the project is pinned and your toolchain differs, an ASIC build is refused and a dialog shows the exact versions
   on both sides and what can be done; read it before choosing a custom, unverified run
   ([TOOLCHAIN_PINNING.md](TOOLCHAIN_PINNING.md#6-a-refused-run)).
5. Run it. Compare the new `environment.json` (same bundle, same versions) and the accepted result with what the
   sender reported. A different result with the same versions is a finding worth reporting.

### What does not follow the project

Recorded runs (section 5), local tool bindings, the toolchain and PDKs, the Windows-side settings, and anything
under a hidden folder. A project folder that is zipped by hand and unpacked elsewhere keeps its files, but its runs
no longer count there (Results lists them as earlier runs), and it **bypasses the verification above**: prefer the
portable ZIP. The import refuses such a ZIP and says so; extract it and open its project file instead.

### What was checked

On 2026-11-24, class S, one machine (the developer PC with its real runtime), against a throwaway service on
another port and the Counter template:

* The two PowerShell commands of the sender's step 2 answered `unpinned` (offering the bundle
  `lts-2026.1-candidate`) and then `pinned-matches` with `written: true`, and the lock file appeared beside the
  descriptor.
* A ZIP made from the panel's default selection held the descriptor, the source, the testbench,
  `nanomuck-suite.json`, `nanomuck-bundle.json` and `BUNDLE-README.md` and **no lock**. The same selection with
  the lock ticked held `nanomuck.lock.json` as well.
* Export without an `Origin` header was refused with HTTP 403: it is an action of the panel, not of a script.
* The SHA-256 of the ZIP equalled the one the export returned.
* Import into a new folder gave a project whose lock resolved `pinned-matches`; the folder also holds
  `nanomuck-bundle.json` and `BUNDLE-README.md`. Importing into that folder again was refused (HTTP 400), and the
  received project listed no runs.

The sender's step 2 was two PowerShell commands then, and the default selection held no lock. Both have changed since.

On 2026-12-15, class S, from source, with no EDA runtime:

* Every project template was made, shared with the panel's default selection and imported into a new folder
  (`tests/daemon/test_declared_files.py`). Each file its descriptor names arrived, the files that decide whether a
  result is current were the same, and the lock was in the default selection. What the default selection leaves out of
  each template is listed in that test with the reason.
* In a headless browser against the service (`app/e2e/share.spec.ts`), a project in a folder named `Jürgen` was shared,
  imported under another folder and opened. The desktop window was not used.

Both are round trips **on one PC**. No second PC was used, and no imported copy was built with the real tools.

This shows the mechanics on one machine. It is **not** reproduction on a second machine (FLOW-4).

## 7. What an app upgrade may and may not do

| An upgrade may | An upgrade may not |
| --- | --- |
| Replace the app and the background service together (the installer asks before it stops a running service) | Change or rename a project file, change a source file, `nanomuck-suite.json` or `nanomuck.lock.json` |
| Change what the readiness panel and the PC check say, and the bundled templates for **new** projects | Rewrite, move or delete `.wafersmith/` records (apart from the interrupted-experiment note in section 5), or re-run anything |
| Know a different set of toolchain bundles, so a pinned project may be refused with named options | Switch your toolchain, your PDK or your WSL distribution by itself |
| Write new run records when you run something | Delete the managed `NanoMuck` WSL distribution or your projects on uninstall |

The first two rows of the right-hand column are verified from source for opening and reading. That an installer
upgrade leaves all four untouched was checked by CI for 0.4.0-alpha.4 only on a hosted runner (class H,
[ALPHA_COMPLETION_STATUS.md](ALPHA_COMPLETION_STATUS.md)); an upgrade on a real PC with real projects, and the
rule that the new app opens what the old one wrote *and the reverse*, are *not yet verified* (checklist items
UPD-4 and TC-8).

## 8. Verify it yourself

```powershell
# every released example descriptor still opens, and old job records load without counting as evidence
.venv\Scripts\python.exe -m pytest tests\daemon\test_release_compat.py tests\daemon\test_projects.py -q -p no:cacheprovider
# the toolchain lock and its refusal messages
.venv\Scripts\python.exe -m pytest tests\daemon\test_toolchains.py -q -p no:cacheprovider
# the portable ZIP: what it refuses and what it verifies
.venv\Scripts\python.exe -m pytest tests\daemon\test_design_suite.py -q -p no:cacheprovider
```

## Saved waveform views

`waveform-views/` holds the views that Save view in the waveform viewer writes: one `<key>.sbview.json` per trace, UTF-8 with LF line ends, two-space indent, sorted keys and no timestamps, so differences in git stay small. The key is the path of the trace (for a run output the path inside the run, with the analysis kind for analog results and the testbench the run recorded), so a re-run finds the same view. A file saved under the key without the testbench is still read while the testbench has none of its own. Each file records its own `format` and `version`; the viewer validates every field, migrates older versions in memory, opens the default view when a file is not usable and never overwrites a file except on an explicit Save. The files belong to the project: commit them to share views. Removing the folder loses only saved views. Unsaved view changes stay in the viewer's own storage, never in the project.
