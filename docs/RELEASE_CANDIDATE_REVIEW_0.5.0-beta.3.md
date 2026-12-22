# Release candidate review of 0.5.0-beta.3 (owner package)

> **The name.** The program was called SiliconBench then. Only its name was changed in this record afterwards. The real files are
> `SiliconBench_<version>_x64-setup.exe`, `siliconbench.exe` and `siliconbenchd.exe`, the install folder was `%LOCALAPPDATA%\SiliconBench`,
> and the variables began with `SILICONBENCH_`. Sizes and checksums are those of the files with the old name.

Template written 2026-11-24 for checklist item QUAL-4 of the [LTS release checklist](LTS_RELEASE_CHECKLIST.md).
**This copy is filled for one candidate: NanoMuck 0.5.0-beta.3, installer `4b3269a6…4376`, built from `3ca639a`**
(section 0; the checks are in section 10). Filled on 2026-11-30. Copy the file for each later candidate, fill the fields
marked **fill**, and give the copy to the owner. The filled copies of the previous candidates are kept, with only their
title and top note changed, in [RELEASE_CANDIDATE_REVIEW_0.5.0-beta.2.md](RELEASE_CANDIDATE_REVIEW_0.5.0-beta.2.md) and
[RELEASE_CANDIDATE_REVIEW_0.5.0-beta.1.md](RELEASE_CANDIDATE_REVIEW_0.5.0-beta.1.md).

> **Kept as written for 0.5.0-beta.3.** The next candidate with a review, 0.5.0-rc.1, has its own:
> [RELEASE_CANDIDATE_REVIEW.md](RELEASE_CANDIDATE_REVIEW.md). Nothing below is evidence for it. No review was filled for
> 0.5.0-beta.4 and 0.5.0-beta.5. Line numbers, the checklist columns and the links of the text below are those of its day.
>
> **Corrections of 2026-12-15.** (1) 0.5.0-beta.3 gave up unsaved text without asking; that was found later
> ([release notes](RELEASE_NOTES.md)). (2) The service has no log file in this build, as written below; 0.5.0-rc.1 writes one.
> (3) The security policy described in section 4, decision 7, was replaced: `SECURITY.md` now says that there is no public
> channel and sends a reporter to the person who gave them the installer. (4) The personal data of section 2 was removed
> from the source on 2026-12-15. It is still in this installer, in its release folder and in the history of the repository.

> **Nothing is published, tagged, signed, announced or installed until the owner approves it in
> [section 9](#9-owner-decision-and-sign-off).** A green table, a passing test run or a message from an agent is
> not that approval. Signing keys and publication credentials stay in the approved release infrastructure and never
> appear in this repository or in this file.
>
> **State on 2026-11-30:** one candidate, **unsigned**. It was built from a clean commit, its installer was **unpacked and
> tested without being installed**, and it was collected into a release folder. **Nothing was pushed, tagged, signed,
> published or installed**: the owner approved building it, and installing it needs a separate yes. The desktop app was
> never started, **no simulator or build tool ran on this build**, and nothing ran in the managed Linux environment. The
> recommendation is a **go for a supervised first session by the owner on this PC** on the conditions of section 2,
> **no-go for anyone else until that session passes and the
> [personal data in the package](#blocker-personal-data-in-the-package) is dealt with**, and **no-go** for anything
> public, unsupervised, signed or LTS.
>
> **Corrected and extended the same day**, after a second automated pass over the candidate (another agent on the same
> PC; not an independent tester): the sentence of section 10.1 about the first browser launch is corrected, three
> low-severity problems that the pass found are listed (section 5), and what it ran is in section 10.6. Only `docs/`
> changed: the installer is the same file, and the recommendation is the same.

## 0. This candidate at a glance

| | |
| --- | --- |
| Installer | `C:\sbw\dist-release-0.5.0-beta.3\NanoMuck_0.5.0-beta.3_x64-setup.exe`, 53,326,796 bytes, in the release folder next to its checksums (the build output, identical, is `C:\sbw\rc-cut\src-tauri\target\release\bundle\nsis\NanoMuck_0.5.0-beta.3_x64-setup.exe`) |
| SHA-256 | `4b3269a694f550521472c5feec648246d3e28a966ddccb7516774184534f4376`, equal to the build manifest, the `.sha256` file and `SHA256SUMS.txt` |
| Built from | `3ca639ab88bd009a2a771624ef7b7a5d824039b8` on `release/windows-beta`: clean tree, `scripts/build-windows.ps1 -Release`, offline, 159 s, local only |
| Branch tip | the commit that holds this review (`git rev-parse release/windows-beta`). **This review, the verification record and the evidence ledger were committed after the build; only `docs/` changed** (`git diff --stat 3ca639a..release/windows-beta`), and the installer reports revision `3ca639a` |
| Signed | **No.** Authenticode `NotSigned` on the installer, both programs inside it and the uninstaller |
| Release folder | `C:\sbw\dist-release-0.5.0-beta.3`: 16 files (installer, its SHA-256 and build manifest, `SHA256SUMS.txt`, four SBOMs, the licence gate's report, the source of the exact commit, KLayout's source, the licence bundle, release notes, tester guide, readiness audit, `RELEASE_ASSETS.md`). Status **COMPLETE**; every hash verified. **Not to be given to anyone else yet, whole or in part: the installer and the source archive hold the developer's [personal data](#blocker-personal-data-in-the-package).** Whoever receives it later gets the whole folder, never the installer alone: the source offer relies on it. Its documents are those of `3ca639a`: **it holds no filled review of 0.5.0-beta.3** (its release notes point to the candidate review, and the copy inside its source archive is the one filled for beta.2, marked as not filled for beta.3), and its release notes lack the limits added after the build (section 5) |
| Previous candidate | 0.5.0-beta.2, installed on the owner's PC and in use (as the brief for this cut states; nothing here looked at the installed app or its files). It **has the security problem this release fixes**: the top build of a chip with hardened blocks could take block files from outside a copied project or one somebody else wrote ([release notes](RELEASE_NOTES.md)). Its release folder, `C:\sbw\dist-release-0.5.0-beta.2` (installer `628bf68d…49a3`; its 15 checksums verified again for this review), is the way back on this PC; it holds the same personal data, so it is not for anyone else either |
| Go or no-go | **GO for a supervised, unsigned trial by the owner on this PC**, on the conditions in section 2, once the owner says yes to installing it. **NO-GO** to give the installer, the release folder or the source archive to anyone else until the owner has dealt with the [personal data](#blocker-personal-data-in-the-package) in them, and to other testers before that first session passes. **NO-GO** for a public or unsupervised release, for the words "signed", "clean-machine tested" or "independently tested", and for the LTS |
| Not run | installing, upgrading or uninstalling it; anything in the desktop window; any real tool or the managed runtime, a real hardened-block build and chip assembly included; a clean machine; signing; hosted CI; `npm audit`; independent testers (section 10.4 lists all of it) |

**Install command** (text only; nothing here was run, and installing is the owner's decision):

```powershell
# 1. Check the file. The hash must read 4B3269A694F550521472C5FEEC648246D3E28A966DDCCB7516774184534F4376
Get-FileHash C:\sbw\dist-release-0.5.0-beta.3\NanoMuck_0.5.0-beta.3_x64-setup.exe -Algorithm SHA256
# 2. Optional: keep copies of the two setup records (the installer does not write them), and back up your project folders
$keep = "$env:USERPROFILE\NanoMuck-before-beta3"; New-Item -ItemType Directory -Force $keep | Out-Null
Copy-Item "$env:LOCALAPPDATA\NanoMuck\runtime-*.json" $keep
# 3. Save your work, let builds finish, close NanoMuck, then install over 0.5.0-beta.2 (per user, no administrator):
C:\sbw\dist-release-0.5.0-beta.3\NanoMuck_0.5.0-beta.3_x64-setup.exe
```

Do not add `/S`: a silent install stops a running background service, and with it a running build, without asking
(`src-tauri/windows/hooks.nsh`). Windows will warn about an unknown publisher. **Going back has not been tried:**
uninstall from Windows Settings, Apps (that removes the app; projects, run records and the Linux environment stay), then
run `C:\sbw\dist-release-0.5.0-beta.2\NanoMuck_0.5.0-beta.2_x64-setup.exe`. The format of saved run records is the
same in both (read from the source, not tried). Going back also brings back the block-record problem.

**The demo sequence** (about four minutes after about five minutes of preparation builds; the exact clicks of steps 1 to
4 are in [BETA_DEMO.md](BETA_DEMO.md)): **open Counter → inspect a failed run → jump to the timing report → open the
successful GDSII → open a copy of the project and its earlier runs.**

1. *Prepare once*: **Setup and health** all *Ready*; template **Counter** in a short folder such as `C:\chips`;
   **Run RTL to GDS** (passes); set the clock to 1 ns in the constraints and the project settings, run again (fails).
2. *Open Counter*: menu button, **File**, **Open project…**.
3. *Inspect the failed run*: `Ctrl+Shift+M` (Problems), **Open evidence** on the failed build.
4. *The timing report*: `max.rpt` opens at the `slack (VIOLATED)` line under a header with the saved run, the failing
   stage, LibreLane's message and the clock constraint; then **Open evidence for Hold timing**.
5. *The layout*: **RTL to GDS pipeline**, choose the successful run in **Run**, **View layout**.
6. *New in this release*: with no build running, copy the Counter folder in Explorer and open the copy with **Open
   project…**. The Overview shows the results as not run and says how many earlier runs came with the folder; **Show in
   Results**, then under **Earlier runs from another folder** open the layout or a report of the build that passed. It is
   labelled `Earlier run` and counts nowhere.

`app/e2e/open-evidence.spec.ts` performed steps 3 and 4 and the saved-run checks around them from source in a headless
browser, on a trimmed copy of a real failed build. Step 6 was checked on the unpacked service through its API with
written fixture records, and in the interface by source tests (section 10). **No step ran with real builds on this build
or in the desktop window**: rehearse it once before showing it.

**What the owner would run to publish** (text only; nothing here was run, and nothing is authorised until section 9 says so):

```powershell
# First deal with the personal data (section 2): a release built from this source would carry it.
git log --oneline 144b1e6..release/windows-beta
git diff --stat 3ca639a..release/windows-beta             # only docs/ may appear
git push -u origin release/windows-beta                   # then the hosted runner builds ITS OWN installer (class H)
gh workflow run windows-installer.yml --ref release/windows-beta
gh run list --workflow windows-installer.yml --limit 1    # then: gh run watch <id>
git tag -a v0.5.0-beta.3 3ca639ab88bd009a2a771624ef7b7a5d824039b8 -m "NanoMuck 0.5.0-beta.3 (Windows beta, unsigned)"
git push origin v0.5.0-beta.3                             # a pushed tag cannot be moved; the workflow makes a DRAFT prerelease
```

## 1. The candidate

| Field | Value |
| --- | --- |
| Release name and version | **NanoMuck 0.5.0-beta.3** (Windows x64, unsigned beta). The version identity is held equal across the package manifests, the lock files, the Tauri configuration and the daemon by `test_every_version_identity_matches` in `tests/daemon/test_packaging.py` |
| Source revision, and whether the tree is clean | `3ca639ab88bd009a2a771624ef7b7a5d824039b8` on `release/windows-beta`: the beta.2 branch tip with `feature/moved-project-history` at `77c9355` merged without conflicts (earlier runs of a copied or moved project, the block rebuild rule and the fixes in the [release notes](RELEASE_NOTES.md)), then the version and the documents. Since the beta.2 build (`144b1e6`) no file of the tool adapters, the runtime code or its Linux scripts, the schemas, the examples or the targets changed, and the shell's files changed only in the version. `git status --porcelain` printed nothing before the build, after it, and again after the retests and the release folder, before the documents were written. The build read the main tree's packages through junctions (`.venv`, `node_modules`, `app/node_modules`); it rewrote two TypeScript cache files there, which the build script of this cut put back byte for byte with their times, and the only other change found in those folders was the time of the empty folder where Vite keeps a temporary copy of its configuration |
| Installer file and SHA-256 | `NanoMuck_0.5.0-beta.3_x64-setup.exe`, 53,326,796 bytes, SHA-256 `4b3269a694f550521472c5feec648246d3e28a966ddccb7516774184534f4376`: recomputed, and equal to the `.sha256` file, the build manifest and `SHA256SUMS.txt` of the release folder |
| Signature status | **`NotSigned`** for the installer, `nanomuck.exe`, `nanomuckd.exe` and `uninstall.exe` (`Get-AuthenticodeSignature`); nothing signs (INS-2) |
| SBOMs and notices | `C:\sbw\dist-release-0.5.0-beta.3`, written by `scripts/make-release-assets.ps1` from this clean commit: status **COMPLETE**, 16 files, four SBOMs (service bundle, Rust crates, web interface, provisioned tools), the licence gate's report (**0 findings, 29 warnings**; counsel review pending for all 15 copyleft entries, 14 decisions), the source of the exact commit, KLayout 0.30.12's source, the licence bundle and `SHA256SUMS.txt`. The four component lists are identical to 0.5.0-beta.2's (no dependency added, removed or updated). 21 legal files inside the installer equal their sources. Counsel has read none of it ([THIRD_PARTY.md](THIRD_PARTY.md)) |
| CI runs | **None.** Nothing is pushed, so no hosted run exists (class H is empty). A push or a tag starts `windows-installer`, which builds its **own** installer; it will not be byte-identical to this one |
| Toolchain bundle | `lts-2026.1-candidate`, status *candidate*, **not promoted**. One manifest is packaged in this installer (the packaged smoke lists 1 manifest, 0 invalid) |
| Evidence ledger | `docs/evidence/ledger.json`, regenerated with these documents: *current (6 entries)*. This candidate's entry is `docs/evidence/packaged-retest-0.5.0-beta.3.json`: **16 of 17 checks passed**; the one that failed is the search for [personal data](#blocker-personal-data-in-the-package) (the entry declares no ledger class, each check carries its own). Its raw files are in `C:\sbw\beta3`, outside the repository |
| Support matrix and policies | [SUPPORT_MATRIX.md](SUPPORT_MATRIX.md) (its rows were **not re-reviewed** for this release), [PROJECT_FORMAT_AND_UPGRADE_POLICY.md](PROJECT_FORMAT_AND_UPGRADE_POLICY.md), [ROLLBACK_AND_RECOVERY.md](ROLLBACK_AND_RECOVERY.md), [TROUBLESHOOTING.md](TROUBLESHOOTING.md), [MAINTENANCE_POLICY.md](MAINTENANCE_POLICY.md) |

## 2. Go or no-go

The table is the one in [section 6 of the checklist](LTS_RELEASE_CHECKLIST.md#6-gono-go-table-filled-at-each-checkpoint).
**State today** is the checklist's own column (its state of 2026-11-23, with the newer fact about the trust boundary);
**State at this candidate** is for the reviewer.

| Gate | Beta | LTS | State today | State at this candidate (0.5.0-beta.3, `3ca639a`) |
| --- | --- | --- | --- | --- |
| Signed installer, SBOM, checksums, notices (INS-2, INS-3) | required | required | **no-go**: nothing is signed; SBOMs, notices and the source offer are written and a tool collects the release folder; counsel review and the owner's items are open | **Not met as written** (unsigned on purpose; counsel has read nothing). SBOMs, notices, the source offer and checksums are inside the installer or the complete release folder |
| Guided setup with truthful readiness proven on clean machines (INS-1, INS-4) | required | required | **no-go**: readiness built and verified from source; no clean machine exists | **Not met** (no clean machine). Without a runtime the unpacked service reports *blocked* with the next step. Runtime setup from zero was not run; its scripts are unchanged since 0.5.0-beta.2 |
| Trust boundary closed (SEC-1..4) | required | required (SEC-5, SEC-6 too) | SEC-1 done; SEC-2 and SEC-4 built behind a flag that is off by default ([LOCAL_TRUST.md](LOCAL_TRUST.md)); the rest open | The flags are unchanged. New in this release: block build records that pointed outside a project are refused (source tests with fixture records; no real chip assembly). The beta.2 fix for a project's own code on opening is unchanged. The packaged service refused a foreign Origin and a non-loopback Host |
| Update system proven (UPD, TC-1..4, TC-8) | pins and manual update | full | **no-go**: pins and the lock built; no updater, no staged install | Unchanged: manual update by installer; no update key and no address. **The upgrade over 0.5.0-beta.2 was not run** |
| Digital flow proven from the installed IDE (FLOW) | Counter | Counter and accelerator, two machines | source evidence only | **Not met for this build: no simulation and no build with real tools ran on it**, from source or packaged. The latest recorded real-tool evidence is of 0.5.0-beta.1 and is evidence for that build only |
| Independent testers (QUAL-1) | supervised testers | independent on both platforms | **no-go**: none recruited | **Not met**: none recruited |
| Linux (LIN) | not required | required | **no-go**: no package | Not required for the beta; no-go for the LTS |

**Recommendation on 2026-11-30: GO for a supervised, unsigned trial of 0.5.0-beta.3 by the owner on this PC. NO-GO to give the
installer, the release folder or the source archive to anyone else until the owner has dealt with the personal data below.
NO-GO to hand it to other testers until that first session has passed. NO-GO for a public or unsupervised release, for a
"signed", "clean-machine tested" or "independently tested" claim, and for the LTS.**

### Blocker: personal data in the package

A byte search of what the release would hand out (section 10.2) found the developer's personal data: **the same files,
with the same match counts, as in 0.5.0-beta.2**. This cut changed none of them.

| Files in the repository | What they hold | Where they travel |
| --- | --- | --- |
| `examples/pwm-analog-chip/layout/combined/core-em-native.log`, `examples/pwm-analog-chip/layout/combined/density.log`, `examples/pwm-analog-chip/layout/combined/fullchip-pvt.json` | the developer's Windows account name, in paths of the project's folder on this PC | inside `nanomuckd.exe`, so in the installer and in an installed app; copied into every project made from the **PWM analog chip** template; in `nanomuck-0.5.0-beta.3-source.zip` |
| `docs/CLAUDE_HANDOFF.md` | the same account path, and an e-mail address | in `nanomuck-0.5.0-beta.3-source.zip` |

**Neither the installer, the release folder nor the source archive goes to anyone else until the owner has decided how to
remove this data, or to accept it** (decision 13, section 4). The owner's own trial on this PC is not affected.

* Removing the data from what is handed out takes a new build, with its own retest and review: the three example files
  are inside the service. `density.log` is also one of the files whose SHA-256
  `examples/pwm-analog-chip/layout/combined/verification.json` records (the packaged-evidence check compares them), so
  editing it means updating that record.
* The same four files hold it in 0.5.0-beta.1 and in the tags `v0.4.0-alpha.1` to `v0.4.0-alpha.4`; alpha.4 is recorded
  as published in the private repository. Editing the files removes nothing from git history or from builds already made.
* Outside the search terms of this blocker, and unchanged from 0.5.0-beta.2's source archive: the repository owner's
  account handle (governance files, the source offer's issue address, the RISC-V example and some guides) and the
  developer's first name as a waiver's author in two test files. Whether those matter is part of the same decision.

For the trial:

* it closes the block-record problem of the installed 0.5.0-beta.2 (checked from source with fixture records);
* the code that starts tools is the same as in 0.5.0-beta.2: what changed is how saved runs are read (history loading,
  the re-check, which block builds a chip takes, the latest netlist, the new earlier-runs list) and the interface that
  shows them;
* the gates that run from source passed on the exact build commit (section 10.1), and the unpacked installer passed its
  packaged-service, first-screen, content and legal checks and a check of the copied-project behaviour (sections 10.2 and
  10.3);
* the installer replaces the app only (projects, run records, the setup record and the Linux environment are not part of
  it), and the beta.2 installer is kept.

Against anything wider:

* the product's one job, simulating and building a design with real tools, **has not run on this build**;
* **the new block rule has not run on a real block build or chip assembly.** If it wrongly refused a block build made in
  the folder, the top build would say that the block has not been built, without saying why;
* the **desktop window was never started** for this build, and the upgrade over 0.5.0-beta.2 was not run;
* the changes of 0.5.0-beta.2 that still have no recorded check on a real runtime or in the window (terminal, Step
  Inspector, closing with unsaved changes, the redesigned window and the waveform viewer there) are unverified here too;
* the personal data above;
* three low-severity problems that a second pass found (section 5): the netlist view of an earlier run asks for controls
  that are not there, **Latest gate schematic** still takes a netlist from a run folder with no run record, and a JSON
  file in the editor raises errors in the browser console;
* unsigned, no clean machine, no independent tester, counsel pending.

**Conditions** (they are what makes the trial acceptable):

1. The owner says yes to installing it, installs it (section 0) interactively after saving work and closing the app,
   backs up the project folders first, and keeps the beta.2 release folder.
2. The first session is supervised and goes in this order; stop, and go back to beta.2 or report it, at the first failure:
   1. the window opens and the status bar reads `nanomuckd 0.5.0-beta.3 · 3ca639a` with no "different builds" warning;
   2. close it with nothing unsaved (it must close) and start it again; edit a file and close: it must ask. If the window
      does not close, end NanoMuck in Task Manager and report it;
   3. **Setup and health**: every tool and the process kit *Ready* (leave `NANOMUCK_NIX_OFFLINE_READS` unset);
   4. a project used with 0.5.0-beta.2 opens in its own folder and lists its own runs as before (runs it already carried
      from another folder now appear under **Earlier runs from another folder**);
   5. Counter: **Simulate**, open the waveform, **Run RTL to GDS**, **View layout**, then the 1 ns failure and **Open
      evidence** ([demo](BETA_DEMO.md));
   6. copy the Counter folder and open the copy (demo step 6): the runs show as earlier runs and count nowhere, their
      files open (for an earlier run's netlist choose **Browser overview** or **Mapped Verilog**, section 5),
      **Run RTL to GDS** in the copy counts there, and the original project lists its runs as before;
   7. a chip with hardened blocks, if one is used: the top build in the folder where its blocks were built assembles as
      before; in a copy it says each block has not been built until **Build block …** has run for it there;
   8. the terminal and the Step Inspector, which the beta.2 security fix changed and which have no recorded check on
      Linux: open a terminal (command palette, *New terminal*); its first lines name the project's folder, and `sb-help`
      and `sb-ps` answer. Then, on the Counter build that passed, **Inspect steps**, **Prepare debug path** (under
      **Exact LibreLane command**), select a step that recorded a command and choose **Run in terminal** next to the
      **eject** command: it writes `eject-run.sh` in that step's folder with no Python error;
   9. the checks only a real runtime can give: the LibreLane variables load, the chip planner shows a chip project's core
      ports, **Xschem preview** draws a schematic after **Run Xschem and render**
      ([what to check](BETA_VERIFICATION.md#14-050-beta3-what-was-verified-on-its-installer-and-what-was-not)).
3. Only after that session passes **and the owner has dealt with the personal data** (accepted it, or built again without
   it, with that build's own retest and review), named testers: the **whole release folder**, never the installer alone,
   **together with the filled review of that build**, which the folder does not hold; be present for each first install;
   ask for the **diagnostics bundle** with every report (the service writes no log file of its own); the owner accepts the
   open licence questions for those testers (decision 4, section 4).

**Blockers for anything beyond that** (besides the checks above): **the personal data in the installer, the release folder
and the source archive**; signing (INS-2); a clean machine (INS-4); counsel (14 decisions pending); a public place for the
release files (the repository is private); the PyInstaller source file and a copy of pthreads-win32, which the source
offer promises on request and nobody holds; independent testers (QUAL-1); the hosted CI run.

### Items the gates depend on

Fill the last two columns from the checklist's section 2 and the ledger. The class is the one the checklist's
acceptance test names; a claim may use only what its class proves.

| Item | Class required | Status at review (fill) | Evidence (fill) |
| --- | --- | --- | --- |
| INS-1 truthful readiness | S, then C | built (S); on the unpacked service without a runtime: five parts, *blocked* with the next step; class C open | section 10.3; [FIRST_RUN.md](user-guide/FIRST_RUN.md) |
| INS-2 code signing | H, C | **blocked**: no certificate or provider account | `NotSigned` (section 10.2) |
| INS-3 licence closure and SBOM | H | built (S): complete release folder, gate 0 findings, offer inside the installer; **counsel pending (14 decisions)**; hosted gate run not done | section 10.2; [THIRD_PARTY.md](THIRD_PARTY.md) section 8 |
| INS-4 clean-machine lab | C | **blocked**: no clean-machine host | none |
| INS-5 support matrix, version and doc drift | S | built (S); the matrix rows were not re-reviewed for this release | `test_every_version_identity_matches` and the document tests pass |
| SEC-1 to SEC-6 trust boundary, threat model, reporting channel | S, C, H | SEC-1 done; SEC-2 and SEC-4 built behind a flag that is off; SEC-3, SEC-5, SEC-6 open; the project-code and block-record fixes are tested from source | [LOCAL_TRUST.md](LOCAL_TRUST.md), [SECURITY.md](../SECURITY.md) |
| UPD-1 to UPD-4 update system | S, then C | built as settings and checks (S) with no key and no address; UPD-4 open | [UPDATES.md](UPDATES.md) |
| TC-1, TC-2 manifest and project lock | S | built (S); one manifest packaged | [TOOLCHAIN_PINNING.md](TOOLCHAIN_PINNING.md) |
| TC-3 to TC-8 channels, staged install, upstream audit, promotion gate, update release tests | S, H, C | engine and API only (S); no screen and no working install; TC-6, TC-7 open | [TOOLCHAIN_PINNING.md](TOOLCHAIN_PINNING.md) |
| FLOW-1 to FLOW-5 digital flow journey | S now, C later | **not run on this candidate** (no real tools); the latest recorded real-tool evidence is of 0.5.0-beta.1 | [the beta.1 review](RELEASE_CANDIDATE_REVIEW_0.5.0-beta.1.md) section 10 |
| QUAL-1 independent testers | I | **blocked**: none recruited | none |
| QUAL-2 support documents | S | built (S) | the five documents of section 7; their tests pass |
| QUAL-3 evidence ledger | S | built (S); this candidate has an entry | `docs/evidence/ledger.json`: current |
| LIN-1 to LIN-6 Linux | H, C | open | none |

## 3. The evidence ledger

`docs/evidence/ledger.json` lists every verification result by exact app build, platform, toolchain and test case,
with its evidence class and the SHA-256 of the file it comes from. It is generated, deterministic and validated against
`schemas/evidence-ledger.schema.json`. A fact the evidence does not state is `null` and named; nothing is guessed.
Regenerate and print the review table:

```powershell
.venv\Scripts\python.exe scripts\evidence_ledger.py            # writes docs/evidence/ledger.json
.venv\Scripts\python.exe scripts\evidence_ledger.py --check    # exit 1 when the evidence changed since
.venv\Scripts\python.exe scripts\evidence_ledger.py --summary  # the table below
```

Snapshot of 2026-11-30, for this candidate (regenerate it for a later one; do not reuse these rows):

| Test case | Result | Class | App build | Platform | Toolchain | Date | Evidence (SHA-256) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `inference-lab-accelerator` | failed (229/230) | S | 0.4.0-alpha.5 @ 02aed21 (dirty state not recorded) | Windows 11 build 10.0.26300, edition not recorded | unpinned; 7 tool version(s); sky130A open_pdks 8afc8346a57f (matches the LibreLane pin) | 2026-11-23 | `docs/evidence/inference-lab-accelerator.json` 89bb49bbc516 |
| `rtl-to-gds-counter` | passed (24/24) | S | 0.4.0-alpha.5 (dirty state not recorded) | not recorded | bundle not recorded; 7 tool version(s); sky130A open_pdks 8afc8346a57f (matches the LibreLane pin) | 2026-11-23 | `docs/evidence/rtl-to-gds-counter.json` 3c578cd0d5c7 |
| `packaged-retest-0.5.0-beta.2` | failed (13/14) | unknown | 0.5.0-beta.2 @ 144b1e6 (clean) | Windows 11 build 26300, Home Single Language | bundle not recorded; 0 tool version(s) | 2026-11-30 | `docs/evidence/packaged-retest-0.5.0-beta.2.json` 2c8f4875c360 |
| `packaged-retest-0.5.0-beta.3` | failed (16/17) | unknown | 0.5.0-beta.3 @ 3ca639a (clean) | Windows 11 build 26300, Home Single Language | bundle not recorded; 0 tool version(s) | 2026-11-30 | `docs/evidence/packaged-retest-0.5.0-beta.3.json` 12440bf2c133 |
| `installed-beta-journey-0.5.0-beta.1` | unknown | unknown | 0.5.0-beta.1 @ 41c49dc (clean) | Windows 11 build 26300, Home Single Language | bundle not recorded; 0 tool version(s) | not recorded | `docs/evidence/installed-beta-journey-0.5.0-beta.1.json` e39e6589e55f |
| `wave-perf-2026-11-30` | unknown | unknown | not recorded | not recorded | bundle not recorded; 0 tool version(s) | not recorded | `docs/evidence/wave-perf-2026-11-30.json` cc369d964506 |

What the ledger says it **cannot** support (computed from its entries):

* No entry has evidence class C: nothing supports saying the product was tested on a clean machine.
* No entry has evidence class I: nothing supports saying an independent tester completed the workflow.
* No entry has evidence class H: no hosted-CI result is recorded in the ledger. (A hosted-runner install and smoke
  test of 0.4.0-alpha.4 is described in [ALPHA_COMPLETION_STATUS.md](ALPHA_COMPLETION_STATUS.md); it is not machine-readable
  evidence and is not in the ledger.)
* Three entries have result failed: the inference accelerator example (item FLOW-2, in progress), and the records of
  0.5.0-beta.2 and of this candidate, whose one failed check is the
  [personal data](#blocker-personal-data-in-the-package). Two record no result the ledger understands.
* Two entries do not record the platform they ran on, two do not record the app revision, three do not record whether
  the app build was clean or dirty, and four do not record which tool versions ran.
* **No entry shows a real tool running on this candidate**, and no entry ran against a pinned toolchain bundle.
* The waveform measurement `wave-perf-2026-11-30` is not evidence for this build: its file names the earlier commit
  `92c5735`, which the table does not show.

## 4. Open decisions for the owner

From the [checklist](LTS_RELEASE_CHECKLIST.md#7-decisions-the-owner-must-make) and
[MAINTENANCE_POLICY.md](MAINTENANCE_POLICY.md#8-decisions-the-owner-must-make). Record the decision and the date.
**At this candidate none of these is recorded as decided.** Decision 11 matters first: without it the trial of
section 2 is the only real-tool check this build can get.

| # | Decision | Decided (fill) |
| --- | --- | --- |
| 1 | Signing: which provider, and who holds the identity | |
| 2 | Public distribution: the repository is private, so users cannot reach releases or an updater manifest | |
| 3 | Clean machines: a cloud VM account or a dedicated host | |
| 4 | KLayout (GPL-3.0-or-later) in the installer: bundle with a source offer, run separately, or replace; counsel. The beta bundles it and offers its source with every installer ([THIRD_PARTY.md](THIRD_PARTY.md), section 8) | |
| 5 | Closing the window: stop running builds or keep them | |
| 6 | Support: who staffs the 12 months of critical fixes (option A or B of the maintenance policy) | |
| 7 | The security reporting channel, and whether branches can be protected (the channel in `SECURITY.md` is unverified: on 2026-11-24 the repository was private, GitHub answered "Not Found" for its private vulnerability reporting, and for branch protection it answered that the feature needs a paid plan or a public repository) | |
| 8 | The LTS date and version name, from which the 12 months run | |
| 9 | Where the release files (the source archive, KLayout's source and the rest of the folder) are kept for the three years of the source offer after the last distribution of a version, who keeps them, and who holds a copy of pthreads-win32 2.9.1, which the offer promises on request ([THIRD_PARTY.md](THIRD_PARTY.md), section 8) | |
| 10 | A direct contact for the source offer besides the issue tracker, and whether everyone who may receive the installer can reach that tracker (the repository is private) | |
| 11 | Whether verification may run tools in the owner's managed Linux environment (this cut ran nothing there) | |
| 12 | Whether the offline Nix reads (`NANOMUCK_NIX_OFFLINE_READS=1`) become the default, after a check on a real runtime | |
| 13 | The developer's personal data in the packaged example files and the source archive ([section 2](#blocker-personal-data-in-the-package)): remove it and build again, or accept it. Needed before anyone else receives the installer, the release folder or the source archive | |
| 14 | Whether every reader should treat another spelling of a project's path as the same folder: after a case-only rename the folder's own runs show as earlier runs and do not count, while chip assembly and **Latest gate schematic** use them ([T-52](TROUBLESHOOTING.md#t-52-the-runs-of-a-copied-or-moved-project-do-not-count)) | |
| 15 | Whether **Latest gate schematic** and cross-probing should also pass over a run folder that holds no run record. They search it, as before this release, in a copied project too, although Results does not list that folder (section 5) | |

## 5. Known limitations

The release notes of 0.5.0-beta.3 ([RELEASE_NOTES.md](RELEASE_NOTES.md)) carry the points below, apart from the two marked
as not in them. The release folder's copy of the notes is the text of the build commit: afterwards this cut changed links in
the older sections of the notes and, after the second automated pass (section 10.6), added the three points marked
**added after the build**, which that copy lacks.

* **Personal data in the package** (section 2): the developer's account name in three files of the PWM analog chip
  example, and in the source archive also an e-mail address. A blocker for giving the build to anyone else.
* **Unsigned.** Windows will warn about an unknown publisher. A matching checksum shows which file it is, not who
  published it.
* **Not tried in an installed app, in the desktop window or with real tools** (section 10.4 lists what), including the
  new block rule on a real block build or chip assembly and what the beta.2 security fix changed in the terminal and in
  the Step Inspector's eject and re-run commands.
* **Earlier runs are for viewing.** No pipeline grouping, run review, comparison, experiments or waivers for them, and no
  later step uses them; their open tabs are not restored after a restart. A waveform view saved on an earlier run also
  applies to later runs of that bench.
* **The folder check is not proof.** A record edited to name the folder, or a folder put at the path its records name,
  counts. After a case-only rename the folder's own runs show as earlier runs and do not count in the job lists,
  Overview, guide, sign-off or exports (decision 14).
* **Netlist of an earlier run (added after the build; low).** It opens on **Native gate view**, whose text says to choose
  a cell in **Native focus** and open Yosys/xdot. For an earlier run neither control is drawn, because its files are not
  handed to native tools (`app/src/components/MappedNetlistViewer.tsx`; new in this release). The other two tabs,
  **Browser overview** and **Mapped Verilog**, do not use those controls. The fix (not made: it takes a new build) is not
  to show that tab where no native tool is offered.
* **Netlist from a run folder with no record (added after the build; low).** **Latest gate schematic** and cross-probing
  pass over a netlist only when its run folder holds a record that names another folder or cannot be read. A run folder
  with no `job.json` is searched, as before this release, so in a copied project its netlist can still appear as the
  project's own, although Results does not list that folder. This was reproduced from source on a temporary project with
  fixture records. It is deliberate in the code, and a test holds it (`tests/daemon/test_earlier_runs.py`). A build saves
  its record before it starts, so such a folder has lost its record or was put there by something else (decision 15).
* **JSON files in the editor (added after the build; low).** Opening an earlier run's `config.json` in the packaged
  interface raised uncaught errors from the editor's JSON features (`Missing requestHandler or method: doValidation` and
  others); the file's text showed. By the source this is not special to earlier runs: the editor starts only its base
  worker, whatever the language (`app/src/editor/monaco.ts`). That file and the editor library's version are unchanged
  since 0.5.0-beta.2, so it is probably older; beta.2 was not run to compare.
* **Blocks must be built again in a copy**, and the top build says only that a block has not been built, not why. A
  project holding a run record that is a JSON list, or nested extremely deeply, still fails to open, as before.
* **No clean-machine and no independent evidence.**
* **Reads that only look can still download or build** unless `NANOMUCK_NIX_OFFLINE_READS=1`, which is off by
  default. What you start yourself (simulations, builds, repository checks, native tools, **Run Xschem and render**) runs
  project code: open only projects you trust.
* **Local trust.** By default any process of any local user can use the service, and jobs run with passwordless sudo in
  the Linux environment and can read your Windows files ([local trust](LOCAL_TRUST.md)).
* **No automatic update** (a new installer is run by hand). **Not in the release notes: the toolchain is only partly
  pinned** ([TOOLCHAIN_PINNING.md](TOOLCHAIN_PINNING.md)).
* **Waveform viewer.** Its speed **was not measured on this build** (an earlier commit, `92c5735`, loaded 5 % of the
  signals of a generated 2.33 GB trace in 16 s against a target of 10 s); open traces can exceed the memory budget;
  failure times are read from log formats not confirmed with real runs; digital runs cannot be compared; FST files open
  in GTKWave; screen readers were not tried; a very short waveform panel is clipped.
* **Window.** In the desktop app **Open the file** and some external links do nothing; a few texts name menus of the old
  window. The window runs its own build of the interface (WebView2) beside the one the browser checks use.
* **Carried over:** no service log file; the uninstaller fix has not run in a real uninstall; one transient read error
  and one reset connection were each seen once (on 0.5.0-beta.1).
* **Not a tapeout tool.** A passing check means that one check passed on the recorded inputs; nothing here is signoff,
  certification or foundry or shuttle acceptance ([ENGINEERING_CAPABILITY.md](ENGINEERING_CAPABILITY.md)).
* **Not in the release notes: with hundreds of earlier runs the Overview takes longer** (counting 300 of them took about
  0.37 s in the feature's source check on this PC; not measured on this build).

## 6. Reproduction commands

Run from the repository root in PowerShell. They read and test; they install, sign and publish nothing, except the two
marked **writes**. For this candidate every one of them ran with `NANOMUCK_WSL_DISTRO` set to a distribution that
does not exist, private profile folders and offline settings, so that the owner's Linux environment was not used.

```powershell
git status --porcelain                                                  # must print nothing for a release build
git rev-parse HEAD
$env:NANOMUCK_WSL_DISTRO = "NanoMuck-e2e-not-installed"; $env:PYTHONPATH = "$PWD\daemon"
.venv\Scripts\python.exe -m ruff check daemon tests scripts
.venv\Scripts\python.exe -m pytest tests -q -p no:cacheprovider         # the whole suite
cd app; npx vitest run; npx playwright test --workers=1; cd ..          # the frontend and browser suites
cd src-tauri; cargo check --offline --locked; cargo test --release --offline --locked; cd ..   # after a build
.venv\Scripts\python.exe scripts\evidence_ledger.py --check
$env:NANOMUCK_LEDGER_STRICT = "1"; .venv\Scripts\python.exe -m pytest tests\daemon\test_evidence_ledger.py -q -p no:cacheprovider
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build-windows.ps1 -Release        # writes an installer; refuses a dirty tree
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\make-release-assets.ps1 -KlayoutSource <klayout-0.30.12.tar.gz>   # writes the release folder
Get-AuthenticodeSignature <installer>
```

`scripts\verify_rtl_to_gds.py` and every other check that needs real tools was **not** run for this candidate and must not
be run on this PC without the owner's say-so (decision 11). `npm audit` needs the network and was not run.

## 7. What the documents promise, and what backs it

| Document | Backed by |
| --- | --- |
| [SUPPORT_MATRIX.md](SUPPORT_MATRIX.md) | The PC check's own rules, `pdks.py`, the candidate manifest, the ledger. Every row names its evidence class |
| [PROJECT_FORMAT_AND_UPGRADE_POLICY.md](PROJECT_FORMAT_AND_UPGRADE_POLICY.md) | The project schema, the service code, `tests/daemon/test_release_compat.py`, `tests/daemon/test_earlier_runs.py`; proposals are marked as proposals |
| [ROLLBACK_AND_RECOVERY.md](ROLLBACK_AND_RECOVERY.md) | The installer hooks and setup scripts; steps not tried are marked *not yet verified* |
| [TROUBLESHOOTING.md](TROUBLESHOOTING.md) | The real messages, each with `file:line`, re-checked by a test |
| [MAINTENANCE_POLICY.md](MAINTENANCE_POLICY.md) | Nothing yet: a proposal waiting for the owner's decisions |

## 8. Review checklist for the reviewer

- [ ] The tree is clean and the revision above is the one the installer was built from.
- [ ] The ledger is current and every entry's class matches what the release notes claim (no "clean-machine tested" without class C, no "independently tested" without class I).
- [ ] The release notes state every limitation in section 5 that still applies.
- [ ] The release folder is whole: `RELEASE_ASSETS.md` in it says what each file is, every file is in `SHA256SUMS.txt`, and the source files the offer names (the source archive and KLayout's source) are there. The installer is not given out without them.
- [ ] The go/no-go table is filled and its recommendation follows from it.
- [ ] No key, token or credential appears in the diff or in this file.
- [ ] The documents link correctly (`pytest tests\daemon\test_evidence_ledger.py`).
- [ ] Nothing handed out holds the developer's personal data (account name, local paths, e-mail address), or the owner has accepted it.

Answers of the cut, for the reviewer to confirm: tree clean and revision equal to the installer's (**yes**: `3ca639a`; the
tip adds only `docs/`); ledger current and claims within their class (**yes**); limitations in the release notes
(**yes, but for the two points of section 5 marked as not in them**; the release folder's copy of the notes also lacks
those marked as added after the build); release folder whole (**yes**, status COMPLETE; the PyInstaller source file and
pthreads-win32 are on request and held by nobody); go/no-go table filled (**yes**); no key, token or credential in the
diff (**yes**: a pattern search of the lines added from `144b1e6` to `3ca639a` and of the documents committed with this
review found none; report `diff-credential-scan.txt` `886021fecc6e1c1f` with the other evidence files; the lines the
corrections of section 10.6 added were searched the same way, with none found, `diff-credential-scan-repair.txt`
`ac398dc255dd9924` in `C:\sbw\beta3\repair\logs`);
documents link correctly (**yes**, the document tests pass); no personal data handed out (**no**: the
[blocker of section 2](#blocker-personal-data-in-the-package), which the owner has not decided).

## 9. Owner decision and sign-off

The owner, and only the owner, fills this section. **Until it is filled, nothing is published, tagged, signed or announced.**

| Field | Value |
| --- | --- |
| Candidate (name, version, revision, installer SHA-256) | |
| Decision | [ ] publish this candidate   [ ] do not publish   [ ] publish with the conditions below |
| Conditions or required changes | |
| Open decisions in section 4 settled | [ ] yes   [ ] no, listed here: |
| Signed-off-by (name and role) | |
| Date | |

## 10. What was run on this exact installer, and what was not

Classes: **S** from source (the worktree at `3ca639a`). **P** the packaged programs inspected as files after unpacking the
installer with 7-Zip, nothing run. **B** the installer **unpacked with 7-Zip and never installed**: its service on a spare
port with a private `LOCALAPPDATA`, the packaged web interface in headless Chromium, **no managed runtime and none of
its tools**. **R** the release tool and read-only checks of what it wrote. Every check ran on the development PC (Windows 11
Home, build 26300) with a WSL distribution name that does not exist; **none ran on a clean machine, by an independent
tester, in an installed app or in the desktop window, and no Nix, simulator or build tool ran** (only the KLayout package
inside the service, for the smoke test's microfabrication exports). By the code, a service told that distribution name,
and asked for no setup or repair, asks Windows' WSL only to list distributions and for its own version and status, and
any command into a distribution names the missing one; the `wsl.exe` calls themselves were not recorded. Logs:
`C:\sbw\beta3\logs` (`gates-3ca639a`, `build-3ca639a`, `retest-3ca639a`); evidence files:
`C:\sbw\beta3\evidence\3ca639a` (outside the repository; first 16 hex digits of SHA-256); the scripts that ran them:
`C:\sbw\beta3\tools`. The check list with ids is
[section 14 of the verification record](BETA_VERIFICATION.md#14-050-beta3-what-was-verified-on-its-installer-and-what-was-not).

### 10.1 The gates on the commit (class S; clean tree at `3ca639a`; this worktree's own `daemon/` first on the path)

Run by the step that prepared the build commit; their logs were read again for this review.

| Gate | Result |
| --- | --- |
| `ruff check daemon tests scripts` | clean |
| `pytest tests -q` (the whole suite) | **2,836 passed, 101 skipped, 0 failed** (the strict evidence-ledger check is one of the skips here; it ran after these documents, below) |
| TypeScript, the two projects `tsc -b` builds (build info written outside the tree) | clean |
| `scripts/generate-themes.py --check` | current |
| `npx vitest run` | 236 files, **3,650 passed**; the service address pointed at an unused port, and a guard in the test processes recorded no connection to the installed app's port |
| `npx vite build` | ok; the bundle carries `3ca639a`, not `-dirty` |
| `npx playwright test --workers=1` (every spec) | **163 passed, 7 skipped by the specs** (five need an EDA runtime or a verified distribution, one makes screenshots, one is a known failure: the clipped short waveform panel), 0 failed, 11 min. Where a spec needs a ready runtime, a stand-in service that runs no tool provides it. A first launch, at 16:37, is not a result: its log was last written 11 s after it started and lists 36 failed entries at 0 ms (retries included), 156 entries as not run and no pass. The step that ran it stopped it about five minutes later, noting that it did so to restart it with a longer time limit; by the log it had already failed, and no cause is recorded (`b1-playwright.aborted-1637.log` and `summary.txt` with the gate logs). The port guard covered the Node processes, not the headless browser |
| `cargo check`, `cargo test --release` (offline, locked) | ok; **41 passed, 0 failed, 1 ignored** |
| Search of the lines added from `144b1e6` to `3ca639a` for key, token or password literals (by this step) | none found (`diff-credential-scan.txt` `886021fecc6e1c1f`) |
| Again **after** these documents were written (the tree with them, only `docs/` changed): `pytest tests` with `NANOMUCK_LEDGER_STRICT=1`, `ruff check daemon tests scripts`, and every relative link of the changed documents | **2,837 passed, 100 skipped, 0 failed** (the strict ledger check and the document tests included); ruff clean; 210 relative links in 6 documents, none broken; ledger current (logs `C:\sbw\beta3\logs\docs-pre`). This row and two sentences nearby were edited after that run; the five test files that read these documents then ran again on the result (549 passed, 3 skipped) with the link check (no broken link). In the full run a Python guard replaced every WSL or Nix start with a failing stub and refused the installed app's port: besides the one call that checked the guard, it caught only WSL list and status calls and calls naming the missing distribution, and nothing for that port. The frontend, browser and Rust gates were not repeated: no file they build or read changed |
| Again after the corrections of section 10.6 (`docs/` only): the same four checks | **2,837 passed, 100 skipped, 0 failed**; ruff clean; 295 relative links in 9 documents, none broken; ledger current (logs `C:\sbw\beta3\repair\logs\docs-pre`; the guard caught the same kinds of WSL calls only). This row was written after that run, and the four checks ran again on the text that holds it (logs `docs-final`). The frontend, browser and Rust gates again not repeated: nothing they build or read changed |

### 10.2 The installer and what is inside it (classes S, P and R)

| Check | Result |
| --- | --- |
| Build | `scripts/build-windows.ps1 -Release` from the clean commit, offline, 159 s. Manifest: `releaseMode` true, `revision` `3ca639a`, `NotSigned`. Built without updater files (no signing key). The same three PyInstaller warnings and the Tauri bundle-identifier warning as 0.5.0-beta.2; no download |
| Contents (7-Zip, 31 files, the same names as 0.5.0-beta.2's) | `nanomuck.exe` (16,897,024 bytes), `nanomuckd.exe` (47,614,767), `uninstall.exe` (82,957), `LICENSE.txt`, `NOTICE.txt`, `THIRD_PARTY\SOURCE_OFFER.txt`, 17 licence texts and `SOURCES.json`, and the installer's own plug-ins (7). Only the three programs differ in bytes from 0.5.0-beta.2's. No test file |
| `nanomuckd.exe` against the build output | byte for byte (SHA-256 `e05641006cab8f85f5216ac58cb4c0c909ad468cbebc279dd8d88e31eb8780b7`) |
| `nanomuck.exe` against the build output | equal except **3 bytes** at one place: Tauri's package-type marker, `__TAURI_BUNDLE_TYPE_VAR_UNK` in the build output and `…_NSS` in the copy the bundler packs |
| Signature and version | `NotSigned`: installer, both programs, uninstaller, plug-ins. File version 0.5.0-beta.3 on the installer and `nanomuck.exe` |
| Legal files | 21 installed legal files equal their sources |
| Packaged contents (`package_check.py`, 21 of 21) | every project module and data file was collected from the release worktree; 586 data files equal their sources and are tracked (`revision.txt` is generated); every tracked file of the 23 packaged example folders and of the targets is inside; **no project test, fixture or browser-test stand-in** (the Tiny Tapeout templates' own test folders are product content); no runtime script with carriage returns; both interface copies (the service's 119 files, the window's 119) equal fresh rebuilds of the commit and carry `3ca639a`; the shell holds `connect-src` with `ipc: http://ipc.localhost`, the version and the names of the window's 118 asset files (report `package-check.json` `faf1c806792bdba5`) |
| The shell's window-close and zoom commands (byte search, `shell_commands.py`) | `plugin:window\|destroy` and `plugin:webview\|set_webview_zoom` occur once each in the shell, build output and unpacked (report `shell-commands.json` `a621acc2ecf9ce8d`). The program holds the names; whether the window closes or zooms was not tried |
| Personal data in what would be handed out (byte search, `personal_data_scan.py`): the unpacked installer, every file and Python module of the service, the release folder with its archives member by member, and the window's built interface | **Found** ([section 2](#blocker-personal-data-in-the-package)): the three files of the PWM example in the service; those three and `docs/CLAUDE_HANDOFF.md` in the source archive. Nothing else matched. The same files and counts as 0.5.0-beta.2 (report `personal-data-scan.json` `d49ccbb6d4d94fe1`) |
| The packaged example's evidence (`scripts/check-packaged-evidence.py`) | 95 files match; tapeout readiness stays false |
| Dependencies | the 156 npm packages the build used equal `package-lock.json` (`deps-npm.json` `6c46947aa2aba751`); the four SBOM component lists equal 0.5.0-beta.2's |
| Source archive (`release_folder_check.py`) | its comment is the build commit; its 2,151 files equal the commit's files, line endings aside, with none missing or extra (`release-folder-check.json` `b5190aa49695e6bb`) |
| Release folder | `make-release-assets.ps1`: exit 0, COMPLETE, 16 files, licence gate 0 findings (29 warnings), readiness audit passed; the 15 hashes of `SHA256SUMS.txt` verified twice (`Get-FileHash` and `sha256sum -c`); the installer copy equals the build output; its release notes and tester guide equal those of `3ca639a`; `SHA256SUMS.txt` is `d8c6853657eca474` |

### 10.3 The unpacked installer's service and interface (class B, one row class S)

| Check | Result | Evidence |
| --- | --- | --- |
| Packaged smoke (this candidate's copy of the wrapper, and `scripts/smoke-installed.ps1` with `-ExpectVersion`, `-ExpectRevision`, `-InstallDir`) | **20 of 20**; the second script's 64 ok lines: health `0.5.0-beta.3` `3ca639a`, the bundled interface, 22 templates, the pinned target assets, process nodes, microfabrication exports, readiness with five parts and never *ready* without a runtime, the toolchain manifest, the inference lab, project lock, a foreign Origin and a non-loopback Host refused, 21 legal files, state written only under the temporary profile | `packaged-smoke-summary-*.json` `6ac8538cb3e860f1` |
| First screen of the packaged interface (headless window) | **15 pass**, 2 notes: title; status bar `nanomuckd 0.5.0-beta.3 · 3ca639a`; the window's own request reports `3ca639a`; no "different builds" warning; the banner *Blocked: Linux runtime (WSL2)* (expected without a distribution); Runtime setup, Setup readiness (five parts equal to the service's), Diagnostics and Settings, Updates read only; no console error, no failed request. The browser's 15 requests and its event socket all went to the private port | `first-screen/…json` `a2a22fbf6f48fdf8`; `browser-requests-*.txt` `372adef54af3fdeb` |
| **Copied project** on the unpacked service (`moved_folder_check.py`, saved run records written as fixtures, no tool) | **12 of 12**: in its own folder both runs count and none is earlier; a copy lists them as earlier runs that name the original, lists no job of its own and counts nothing in the Overview; a listed file is served as data (`nosniff`, sandbox) and an unlisted one is not; a re-check asked from the copy is refused and the original's files are unchanged; the copy's saved runs are not written; a second folder whose own records reuse the same ids lists them and serves its own files; no job runs | `moved-folder-check.json` `37019f1b2962771c` |
| First screen of **the window's** interface copy, served by the service **from source** (class S) | **15 pass**, 2 notes; every browser request to the private port | `window-interface-first-screen/…json` `81c315b2a7aa24bc` |

### 10.4 Not run, and why

| Not run | Why | Who can |
| --- | --- | --- |
| Installing this installer, upgrading over 0.5.0-beta.2 (settings, projects, run records, layout), the uninstall and the `uninstall.exe` fix, `/S` | no installer is run by the release work; installing needs the owner's separate yes | the owner |
| Anything in the desktop (WebView2) window: opening, closing with and without unsaved text, the content-security-policy fix of beta.2, zoom, tab dragging, **Pop out**, picture export, display scaling, the redesigned window, the waveform viewer and the earlier-runs section there | the app was not started (it would use the installed app's port) | the owner |
| Any simulator or build tool, or the managed Linux environment: tool detection in **Setup and health**, the LibreLane variables, the chip planner's core ports, the **Xschem preview**, the offline Nix reads in either setting, the setup step that keeps tool environments, a simulation, the Counter from RTL to GDSII, **Open evidence** on a new run, the layout viewer on a new layout ([the list](BETA_VERIFICATION.md#14-050-beta3-what-was-verified-on-its-installer-and-what-was-not)) | nothing may run there in this cut (decision 11) | the owner, or a verifier once allowed |
| A real hardened-block build and a chip assembly with the new block rule, in the original folder and in a copy; a run started in a copy of a project | needs real tools; the rule is tested from source with fixture records (`tests/daemon/test_blocks.py`) | the owner: section 2, condition 2, items 6 and 7 |
| On Linux, what the beta.2 security fix changed in the terminal (`sb-help`, `sb-ps`, `sb-where`) and in the Step Inspector's eject and re-run commands | nothing may run in the managed Linux environment (decision 11) | the owner: section 2, condition 2, item 8 |
| A browser test of the suite that opens the **Earlier runs** section | none exists. The build step's packaged check used the service's API, the interface is covered by source tests (`app/src/components/EarlierRuns.test.tsx`), and the second pass clicked the section in the packaged interface afterwards (section 10.6) | a later build |
| A project and records written by 0.5.0-beta.2 opened by this service | not part of this retest; the record format did not change (read from the source) | the owner: section 2, condition 2, item 4 |
| Waveform loading and drawing times on this build | not part of this retest | the owner, or a repeat with `scripts/wave/perf.mjs` |
| A clean machine: runtime setup from zero, a restart of Windows and the manual resume, a proxy, a full disk, virtualization off, a PC without WSL, a second Windows user, SmartScreen and Defender on a downloaded unsigned installer | no clean machine exists (Windows 11 Home has no Hyper-V host) | a VM host, or a tester |
| The hosted workflow on this commit (a class H result) | it needs a push, which is not authorised | the owner |
| Signing | no certificate or provider account; keys stay in release infrastructure | the owner |
| Counsel's review of the 14 copyleft decisions; the terms of Graphviz 16.0.0 inside the web interface (question 11 of [THIRD_PARTY.md](THIRD_PARTY.md)) | no lawyer has read them | the owner |
| The PyInstaller source file and a copy of pthreads-win32 2.9.1 for the source offer | the tool cannot download the first and nobody holds the second; the offer gives both on request | the owner |
| `scripts/verify_rtl_to_gds.py` and every other real-tool script; `npm audit` | real tools are not allowed in this cut; the audit needs the network | the owner, or CI |
| Independent testers | none recruited | the owner |

### 10.5 Reproduce the unpacked-installer checks

```powershell
& "C:\Program Files\7-Zip\7z.exe" x NanoMuck_0.5.0-beta.3_x64-setup.exe -o<new empty folder> -y     # unpacks; installs nothing
# the service, on a spare port, with its own profile and never the owner's Linux environment (this process only):
$env:NANOMUCK_WSL_DISTRO = "NanoMuck-e2e-not-installed"
$env:LOCALAPPDATA = "<temp profile>"; $env:NANOMUCK_SETTINGS_DIR = "<temp profile>\settings"
Start-Process <folder>\nanomuckd.exe -ArgumentList '--port','8961' -WindowStyle Hidden
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\smoke-installed.ps1 -Daemon http://127.0.0.1:8961 -ProjectsDir <new folder> -InstallDir <folder> -ExpectVersion 0.5.0-beta.3 -ExpectRevision 3ca639a
node scripts/smoke-installed-gui.mjs --mode first-screen --url http://127.0.0.1:8961 --expect-version 0.5.0-beta.3 --expect-banner blocked --out <dir>
.venv\Scripts\python.exe scripts\check-packaged-evidence.py <folder>\nanomuckd.exe
```

### 10.6 A second automated pass, after this review was written

Another agent on the same PC went over the candidate again on 2026-11-30. It is **not an independent tester (class I) and
the PC is not a clean machine**. It changed nothing in the repository and installed and published nothing. Its scripts,
screenshots and logs are in `C:\sbw\beta3\check`, outside the repository. The rows below are those whose record was looked
at again for this correction; the evidence record and the ledger were not changed.

| What the second pass did | What came of it |
| --- | --- |
| Unpacked the installer into its own folder with 7-Zip (class P) | its `nanomuckd.exe` has the SHA-256 of section 10.2 |
| `pytest tests` from source (class S) | 2,836 passed, 101 skipped (`logs\pytest-full.log`) |
| The unpacked service on port 8985 with its own profile, and its interface in headless Chromium, on a copy of a sample project that carries saved outputs of earlier runs; nothing was run on them (class B) | a report, the layout picture, the GDSII layout (drawn), a netlist, a waveform and a `config.json` of earlier runs opened in tabs labelled `Earlier run` (screenshots in `ui`) |
| Judged the candidate | go for a supervised trial by the owner only. It found the sentence of section 10.1 about the first browser launch wrong (corrected), the three low-severity problems of section 5, and the personal data as recorded here (the blocker is unchanged) |
