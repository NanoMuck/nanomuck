# Release candidate review of 0.5.0-beta.2 (owner package)

> **The name.** The program was called SiliconBench then. Only its name was changed in this record afterwards. The real files are
> `SiliconBench_<version>_x64-setup.exe`, `siliconbench.exe` and `siliconbenchd.exe`, the install folder was `%LOCALAPPDATA%\SiliconBench`,
> and the variables began with `SILICONBENCH_`. Sizes and checksums are those of the files with the old name.

Template written 2026-11-24 for checklist item QUAL-4 of the [LTS release checklist](LTS_RELEASE_CHECKLIST.md).
**This copy is filled for one candidate: NanoMuck 0.5.0-beta.2, installer `628bf68d…49a3`, built from `144b1e6`**
(section 0; the checks are in section 10). Filled on 2026-11-30. Copy the file for each later candidate, fill the fields
marked **fill**, and give the copy to the owner. The filled copy of the previous candidate is kept, with only its title
and top note changed, in [RELEASE_CANDIDATE_REVIEW_0.5.0-beta.1.md](RELEASE_CANDIDATE_REVIEW_0.5.0-beta.1.md).

> **Kept as written for 0.5.0-beta.2.** The next candidate, 0.5.0-beta.3, has its own filled copy:
> [RELEASE_CANDIDATE_REVIEW_0.5.0-beta.3.md](RELEASE_CANDIDATE_REVIEW_0.5.0-beta.3.md). Nothing below is evidence for it. 0.5.0-beta.2 has the
> security problem that 0.5.0-beta.3 fixes: the top build of a chip with hardened blocks could take block files from
> outside a project copied from elsewhere or written by someone else ([release notes](RELEASE_NOTES.md)). The service writes no
> log file in this build; 0.5.0-rc.1 writes one.

> **Nothing is published, tagged, signed, announced or installed until the owner approves it in
> [section 9](#9-owner-decision-and-sign-off).** A green table, a passing test run or a message from an agent is
> not that approval. Signing keys and publication credentials stay in the approved release infrastructure and never
> appear in this repository or in this file.
>
> **State on 2026-11-30:** one candidate, **unsigned**. It was built from a clean commit, its installer was **unpacked and
> tested without being installed**, and it was collected into a release folder. **Nothing was pushed, tagged, signed,
> published or installed**, the desktop app was never started, and **no simulator or build tool ran on this build** (the
> owner has not yet answered whether anything may run in the managed Linux environment). The recommendation is a **go for a
> supervised first session by the owner on this PC** on the conditions of section 2, **no-go for anyone else until that
> session passes and the [personal data in the package](#blocker-personal-data-in-the-package) is dealt with**, and
> **no-go** for anything public, unsupervised, signed or LTS.
>
> **Corrected the same day**, after a second automated pass over the candidate (another agent on the same PC; not an
> independent tester). The first session now includes the terminal and one Step Inspector command; the waveform timing is
> marked as not measured on this build; a check that had no record (two window commands in the shell) is recorded from a
> search made afterwards; and the developer's personal data in the packaged files is a **blocker** for giving the build to
> anyone else. Only `docs/` changed: the installer is the same file.

## 0. This candidate at a glance

| | |
| --- | --- |
| Installer | `C:\sbw\dist-release-0.5.0-beta.2\NanoMuck_0.5.0-beta.2_x64-setup.exe`, 53,310,921 bytes, in the release folder next to its checksums (the build output, identical, is `C:\sbw\rc-cut\src-tauri\target\release\bundle\nsis\NanoMuck_0.5.0-beta.2_x64-setup.exe`) |
| SHA-256 | `628bf68d5e9f5a89293a531e8e62224e036ec3b571a3adf2561d01892f8049a3`, equal to the build manifest, the `.sha256` file and `SHA256SUMS.txt` |
| Built from | `144b1e6bdd65deaaeb6c291b4e7b55c5dcf67020` on `release/windows-beta`: clean tree, `scripts/build-windows.ps1 -Release`, offline, 137 s, local only |
| Branch tip | the commit that holds this review (`git rev-parse release/windows-beta`). **This review, the verification record and the evidence ledger were committed after the build; only `docs/` changed** (`git diff --stat 144b1e6..release/windows-beta`), and the installer reports revision `144b1e6` |
| Signed | **No.** Authenticode `NotSigned` on the installer, both programs inside it and the uninstaller |
| Release folder | `C:\sbw\dist-release-0.5.0-beta.2`: 16 files (installer, its SHA-256 and build manifest, `SHA256SUMS.txt`, four SBOMs, the licence gate's report, the source of the exact commit, KLayout's source, the licence bundle, release notes, tester guide, readiness audit, `RELEASE_ASSETS.md`). Status **COMPLETE**; every hash verified. **Not to be given to anyone else yet, whole or in part: the installer and the source archive hold the developer's [personal data](#blocker-personal-data-in-the-package).** Whoever receives it later gets the whole folder, never the installer alone: the source offer relies on it. Its documents are those of `144b1e6`: **it holds no filled review of 0.5.0-beta.2** (its release notes point to the candidate review, and the copy inside its source archive is the one filled for beta.1, marked as not filled for beta.2), and its release notes lack the later corrections (section 5) |
| Previous candidate | 0.5.0-beta.1, installed on the owner's PC (not looked at for this review). It **has the security problem this release fixes**: opening someone else's project could run its code ([release notes](RELEASE_NOTES.md)). Its release folder, `C:\sbw\dist-release-0.5.0-beta.1`, is the way back on this PC; it holds the same personal data, so it is not for anyone else either |
| Go or no-go | **GO for a supervised, unsigned trial by the owner on this PC**, on the conditions in section 2. **NO-GO** to give the installer, the release folder or the source archive to anyone else until the owner has dealt with the [personal data](#blocker-personal-data-in-the-package) in them, and to other testers before that first session passes. **NO-GO** for a public or unsupervised release, for the words "signed", "clean-machine tested" or "independently tested", and for the LTS |
| Not run | installing, upgrading or uninstalling it; anything in the desktop window; any real tool or the managed runtime, the changed terminal and Step Inspector commands included; waveform timings on this build; a clean machine; signing; hosted CI; independent testers (section 10.4 lists all of it) |

**Install command** (text only; nothing here was run, and installing is the owner's decision):

```powershell
# 1. Check the file. The hash must read 628BF68D5E9F5A89293A531E8E62224E036EC3B571A3ADF2561D01892F8049A3
Get-FileHash C:\sbw\dist-release-0.5.0-beta.2\NanoMuck_0.5.0-beta.2_x64-setup.exe -Algorithm SHA256
# 2. Optional: keep copies of the two setup records (the installer does not write them), and back up your project folders
$keep = "$env:USERPROFILE\NanoMuck-before-beta2"; New-Item -ItemType Directory -Force $keep | Out-Null
Copy-Item "$env:LOCALAPPDATA\NanoMuck\runtime-*.json" $keep
# 3. Save your work, let builds finish, close NanoMuck, then install over 0.5.0-beta.1 (per user, no administrator):
C:\sbw\dist-release-0.5.0-beta.2\NanoMuck_0.5.0-beta.2_x64-setup.exe
```

Do not add `/S`: a silent install stops a running background service, and with it a running build, without asking
(`src-tauri/windows/hooks.nsh`). Windows will warn about an unknown publisher. **Going back has not been tried:**
uninstall from Windows Settings, Apps (that removes the app; projects, run records and the Linux environment stay), then
run `C:\sbw\dist-release-0.5.0-beta.1\NanoMuck_0.5.0-beta.1_x64-setup.exe`. Saved run records gained one optional
field, which 0.5.0-beta.1 ignores (read from the code, not tried).

**The demo sequence** (about three minutes after about five minutes of preparation builds; the exact clicks are in
[BETA_DEMO.md](BETA_DEMO.md)): **open Counter → inspect a failed run → jump to the timing report → open the successful
GDSII.**

1. *Prepare once*: **Setup and health** all *Ready*; template **Counter** in a short folder such as `C:\chips`;
   **Run RTL to GDS** (passes); set the clock to 1 ns in the constraints and the project settings, run again (fails).
2. *Open Counter*: menu button, **File**, **Open project…**.
3. *Inspect the failed run*: `Ctrl+Shift+M` (Problems), **Open evidence** on the failed build.
4. *The timing report*: `max.rpt` opens at the `slack (VIOLATED)` line under a header with the saved run, the failing
   stage, LibreLane's message and the clock constraint; then **Open evidence for Hold timing**.
5. *The layout*: **RTL to GDS pipeline**, choose the successful run in **Run**, **View layout**.
6. *New in this release, if there is time*: open the simulation's waveform in the new viewer and set two cursors.

`app/e2e/open-evidence.spec.ts` performed steps 3 and 4 and the saved-run checks around them from source in a headless
browser, on a trimmed copy of a real failed build (section 10.1). **No step ran with real builds on this build or in the
desktop window**: rehearse it once before showing it.

**What the owner would run to publish** (text only; nothing here was run, and nothing is authorised until section 9 says so):

```powershell
# First deal with the personal data (section 2): a release built from this source would carry it.
git log --oneline fb2f85d..release/windows-beta
git diff --stat 144b1e6..release/windows-beta            # only docs/ may appear
git push -u origin release/windows-beta                  # then the hosted runner builds ITS OWN installer (class H)
gh workflow run windows-installer.yml --ref release/windows-beta
gh run list --workflow windows-installer.yml --limit 1   # then: gh run watch <id>
git tag -a v0.5.0-beta.2 144b1e6bdd65deaaeb6c291b4e7b55c5dcf67020 -m "NanoMuck 0.5.0-beta.2 (Windows beta, unsigned)"
git push origin v0.5.0-beta.2                            # a pushed tag cannot be moved; the workflow makes a DRAFT prerelease
```

## 1. The candidate

| Field | Value |
| --- | --- |
| Release name and version | **NanoMuck 0.5.0-beta.2** (Windows x64, unsigned beta). The version identity is held equal across the package manifests, the lock files, the Tauri configuration and the daemon by `test_every_version_identity_matches` in `tests/daemon/test_packaging.py` |
| Source revision, and whether the tree is clean | `144b1e6bdd65deaaeb6c291b4e7b55c5dcf67020` on `release/windows-beta`: `feature/waveform-v2` at `51c6dad` (the redesigned window, the new waveform viewer and the review fixes) merged without conflicts, then the offline Nix reads as an opt-in, the content-security-policy fix, the version and the documents. `git status --porcelain` printed nothing before the build, after it, and again after the retests and the release folder, before the documents were written. The build and the checks read the main tree's packages through junctions (`.venv`, `node_modules`, `app/node_modules`); after the build, the only changes found in those three folders were two TypeScript cache files rewritten with identical content and the folder where Vite keeps a temporary copy of its configuration (empty again) |
| Installer file and SHA-256 | `NanoMuck_0.5.0-beta.2_x64-setup.exe`, 53,310,921 bytes, SHA-256 `628bf68d5e9f5a89293a531e8e62224e036ec3b571a3adf2561d01892f8049a3`: recomputed, and equal to the `.sha256` file, the build manifest and `SHA256SUMS.txt` of the release folder |
| Signature status | **`NotSigned`** for the installer, `nanomuck.exe`, `nanomuckd.exe` and `uninstall.exe` (`Get-AuthenticodeSignature`); nothing signs (INS-2) |
| SBOMs and notices | `C:\sbw\dist-release-0.5.0-beta.2`, written by `scripts/make-release-assets.ps1` from this clean commit: status **COMPLETE**, 16 files, four SBOMs (service bundle, Rust crates, web interface, provisioned tools), the licence gate's report (**0 findings, 29 warnings**; counsel pending for 14 of 15 copyleft components), the source of the exact commit, KLayout 0.30.12's source, the licence bundle and `SHA256SUMS.txt`. The four component lists are identical to 0.5.0-beta.1's (no dependency added or removed). 21 legal files inside the installer equal their sources. Counsel has read none of it ([THIRD_PARTY.md](THIRD_PARTY.md)) |
| CI runs | **None.** Nothing is pushed, so no hosted run exists (class H is empty). A push or a tag starts `windows-installer`, which builds its **own** installer; it will not be byte-identical to this one |
| Toolchain bundle | `lts-2026.1-candidate`, status *candidate*, **not promoted**. One manifest is packaged in this installer (the packaged smoke lists 1 manifest, 0 invalid) |
| Evidence ledger | `docs/evidence/ledger.json`, regenerated with these documents: *current (5 entries)*. This candidate's entry is `docs/evidence/packaged-retest-0.5.0-beta.2.json`: **13 of 14 checks passed**; the one that failed is the search for [personal data](#blocker-personal-data-in-the-package), made after the retest (the entry declares no ledger class, each check carries its own). Its raw files are in `C:\sbw\beta2`, outside the repository |
| Support matrix and policies | [SUPPORT_MATRIX.md](SUPPORT_MATRIX.md) (its rows were **not re-reviewed** for this release), [PROJECT_FORMAT_AND_UPGRADE_POLICY.md](PROJECT_FORMAT_AND_UPGRADE_POLICY.md), [ROLLBACK_AND_RECOVERY.md](ROLLBACK_AND_RECOVERY.md), [TROUBLESHOOTING.md](TROUBLESHOOTING.md), [MAINTENANCE_POLICY.md](MAINTENANCE_POLICY.md) |

## 2. Go or no-go

The table is the one in [section 6 of the checklist](LTS_RELEASE_CHECKLIST.md#6-gono-go-table-filled-at-each-checkpoint).
**State today** is the checklist's own column (its state of 2026-11-23, with the newer fact about the trust boundary);
**State at this candidate** is for the reviewer.

| Gate | Beta | LTS | State today | State at this candidate (0.5.0-beta.2, `144b1e6`) |
| --- | --- | --- | --- | --- |
| Signed installer, SBOM, checksums, notices (INS-2, INS-3) | required | required | **no-go**: nothing is signed; SBOMs, notices and the source offer are written and a tool collects the release folder; counsel review and the owner's items are open | **Not met as written** (unsigned on purpose; counsel has read nothing). SBOMs, notices, the source offer and checksums are inside the installer or the complete release folder |
| Guided setup with truthful readiness proven on clean machines (INS-1, INS-4) | required | required | **no-go**: readiness built and verified from source; no clean machine exists | **Not met** (no clean machine). Without a runtime the unpacked service reports *blocked* with the next step. Runtime setup from zero was not run, and its script changed in this release (it keeps the tool environments from Nix garbage collection) |
| Trust boundary closed (SEC-1..4) | required | required (SEC-5, SEC-6 too) | SEC-1 done; SEC-2 and SEC-4 built behind a flag that is off by default ([LOCAL_TRUST.md](LOCAL_TRUST.md)); the rest open | The flags are unchanged. The hole of the earlier betas (a downloaded project's code ran on opening a panel) is fixed and tested from source with planted files and test doubles, not with real tools. The packaged service refused a foreign Origin and a non-loopback Host |
| Update system proven (UPD, TC-1..4, TC-8) | pins and manual update | full | **no-go**: pins and the lock built; no updater, no staged install | Unchanged: manual update by installer; no update key and no address. **The upgrade over 0.5.0-beta.1 was not run** |
| Digital flow proven from the installed IDE (FLOW) | Counter | Counter and accelerator, two machines | source evidence only | **Not met for this build: no simulation and no build with real tools ran on it**, from source or packaged. The Counter evidence of 0.5.0-beta.1 is evidence for that build only |
| Independent testers (QUAL-1) | supervised testers | independent on both platforms | **no-go**: none recruited | **Not met**: none recruited |
| Linux (LIN) | not required | required | **no-go**: no package | Not required for the beta; no-go for the LTS |

**Recommendation on 2026-11-30: GO for a supervised, unsigned trial of 0.5.0-beta.2 by the owner on this PC. NO-GO to give the
installer, the release folder or the source archive to anyone else until the owner has dealt with the personal data below.
NO-GO to hand it to other testers until that first session has passed. NO-GO for a public or unsupervised release, for a
"signed", "clean-machine tested" or "independently tested" claim, and for the LTS.**

### Blocker: personal data in the package

A byte search of what the release would hand out (section 10.2), made after the retest, found the developer's personal
data. It is older than this release; neither the release folder's notes nor the first version of this review mentioned it.

| Files in the repository | What they hold | Where they travel |
| --- | --- | --- |
| `examples/pwm-analog-chip/layout/combined/core-em-native.log`, `examples/pwm-analog-chip/layout/combined/density.log`, `examples/pwm-analog-chip/layout/combined/fullchip-pvt.json` | the developer's Windows account name, in paths of the project's folder on this PC | inside `nanomuckd.exe`, so in the installer and in an installed app; copied into every project made from the **PWM analog chip** template; in `nanomuck-0.5.0-beta.2-source.zip` |
| `docs/CLAUDE_HANDOFF.md` | the same account path, and an e-mail address | in `nanomuck-0.5.0-beta.2-source.zip` |

**Neither the installer, the release folder nor the source archive goes to anyone else until the owner has decided how to
remove this data, or to accept it** (decision 13, section 4). The owner's own trial on this PC is not affected.

* Nothing was edited: the files and the installer are as they were built.
* Removing the data from what is handed out takes a new build, with its own retest and review: the three example files
  are inside the service. `density.log` is also one of the files whose SHA-256
  `examples/pwm-analog-chip/layout/combined/verification.json` records (the packaged-evidence check compares them), so
  editing it means updating that record.
* 0.5.0-beta.1 carries the same: the three files in its installer, all four in its source archive (same search). The same
  four files hold it in the tags `v0.4.0-alpha.1` to `v0.4.0-alpha.4` too; alpha.4 is recorded as published in the private
  repository, and its published files were not looked at. Editing the files removes nothing from git history or from
  builds already made.

For the trial:

* the gates that run from source passed on the exact build commit (section 10.1; the strict evidence-ledger check came
  with the documents), and the unpacked installer passed its packaged-service, first-screen, content and legal checks
  (sections 10.2 and 10.3);
* 0.5.0-beta.1, which the owner's PC has, can run code from someone else's project when it is opened; this build closes
  that (checked from source);
* the installer replaces the app only (projects, run records, the setup record and the Linux environment are not part of
  it), and the beta.1 installer is kept.

Against anything wider:

* the product's one job, simulating and building a design with real tools, **has not run on this build**, although the code
  that starts tools changed (version checks, the protection against a project's own code, the Linux terminal and its
  helpers, the Step Inspector's eject and re-run commands, the chip planner, which waveforms a simulation lists). None of
  it has run on Linux for this build;
* the **desktop window was never started**. Closing it goes through new code (it asks about unsaved text and needs a new
  window permission) that only source tests cover; the content-security-policy fix, zoom, the redesigned window and the
  waveform viewer are unverified in WebView2;
* the upgrade over 0.5.0-beta.1 was not run;
* the personal data above;
* unsigned, no clean machine, no independent tester, counsel pending.

**Conditions** (they are what makes the trial acceptable):

1. The owner installs it (section 0), interactively, after saving work and closing the app, and keeps the beta.1 release
   folder.
2. The first session is supervised and goes in this order; stop, and go back to beta.1 or report it, at the first failure:
   1. the window opens and the status bar reads `nanomuckd 0.5.0-beta.2 · 144b1e6` with no "different builds" warning;
   2. close it with nothing unsaved (it must close) and start it again; edit a file and close: it must ask. If the window
      does not close, end NanoMuck in Task Manager and report it;
   3. **Setup and health**: every tool and the process kit *Ready* (leave `NANOMUCK_NIX_OFFLINE_READS` unset);
   4. a project made with 0.5.0-beta.1 opens and lists its runs;
   5. Counter: **Simulate**, open the waveform, **Run RTL to GDS**, **View layout**, then the 1 ns failure and **Open
      evidence** ([demo](BETA_DEMO.md));
   6. the terminal and the Step Inspector, which the security fix changed and which have not run on Linux for this build:
      open a terminal (command palette, *New terminal*); its first lines name the project's folder, and `sb-help` and
      `sb-ps` answer. Then, on the Counter build that passed, **Inspect steps**, **Prepare debug path** (under **Exact
      LibreLane command**), select a step that recorded a command and choose **Run in terminal** next to the **eject**
      command: it writes `eject-run.sh` in that step's folder with no Python error;
   7. the checks only a real runtime can give: the LibreLane variables load, the chip planner shows a chip project's core
      ports, **Xschem preview** draws a schematic after **Run Xschem and render**
      ([what to check](BETA_VERIFICATION.md#13-050-beta2-what-was-verified-on-its-installer-and-what-was-not)).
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
| SEC-1 to SEC-6 trust boundary, threat model, reporting channel | S, C, H | SEC-1 done; SEC-2 and SEC-4 built behind a flag that is off; SEC-3, SEC-5, SEC-6 open; the project-code fixes are tested from source | [LOCAL_TRUST.md](LOCAL_TRUST.md), [SECURITY.md](../SECURITY.md) |
| UPD-1 to UPD-4 update system | S, then C | built as settings and checks (S) with no key and no address; UPD-4 open | [UPDATES.md](UPDATES.md) |
| TC-1, TC-2 manifest and project lock | S | built (S); one manifest packaged | [TOOLCHAIN_PINNING.md](TOOLCHAIN_PINNING.md) |
| TC-3 to TC-8 channels, staged install, upstream audit, promotion gate, update release tests | S, H, C | engine and API only (S); no screen and no working install; TC-6, TC-7 open | [TOOLCHAIN_PINNING.md](TOOLCHAIN_PINNING.md) |
| FLOW-1 to FLOW-5 digital flow journey | S now, C later | **not run on this candidate** (no real tools); the latest real-tool evidence is of 0.5.0-beta.1 | [the beta.1 review](RELEASE_CANDIDATE_REVIEW_0.5.0-beta.1.md) section 10 |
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
| `installed-beta-journey-0.5.0-beta.1` | unknown | unknown | 0.5.0-beta.1 @ 41c49dc (clean) | Windows 11 build 26300, Home Single Language | bundle not recorded; 0 tool version(s) | not recorded | `docs/evidence/installed-beta-journey-0.5.0-beta.1.json` e39e6589e55f |
| `wave-perf-2026-11-30` | unknown | unknown | not recorded | not recorded | bundle not recorded; 0 tool version(s) | not recorded | `docs/evidence/wave-perf-2026-11-30.json` cc369d964506 |

What the ledger says it **cannot** support (computed from its entries):

* No entry has evidence class C: nothing supports saying the product was tested on a clean machine.
* No entry has evidence class I: nothing supports saying an independent tester completed the workflow.
* No entry has evidence class H: no hosted-CI result is recorded in the ledger. (A hosted-runner install and smoke
  test of 0.4.0-alpha.4 is described in [ALPHA_COMPLETION_STATUS.md](ALPHA_COMPLETION_STATUS.md); it is not machine-readable
  evidence and is not in the ledger.)
* Two entries have result failed: the inference accelerator example (item FLOW-2, in progress) and this candidate's
  record, whose one failed check is the [personal data](#blocker-personal-data-in-the-package). Two record no result the
  ledger understands.
* Two entries do not record the platform they ran on, two do not record the app revision, and three do not record whether
  the app build was clean or dirty, or which tool versions ran.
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
| 11 | Whether verification may run tools in the owner's managed Linux environment (asked for this release; no answer yet) | |
| 12 | Whether the offline Nix reads (`NANOMUCK_NIX_OFFLINE_READS=1`) become the default, after a check on a real runtime | |
| 13 | The developer's personal data in the packaged example files and the source archive ([section 2](#blocker-personal-data-in-the-package)): remove it and build again, or accept it. Needed before anyone else receives the installer, the release folder or the source archive | |

## 5. Known limitations

The release notes of 0.5.0-beta.2 ([RELEASE_NOTES.md](RELEASE_NOTES.md)) carry these. They were written before the build,
and the release folder's copy is that text. The copy in `docs/` was corrected after the build: it adds the terminal and
Step Inspector commands to what is unverified, says that the waveform timing was not measured on this build, and records
the personal data. The last three points are in neither.

* **Personal data in the package** (section 2): the developer's account name in three files of the PWM analog chip
  example, and in the source archive also an e-mail address. A blocker for giving the build to anyone else.
* **Unsigned.** Windows will warn about an unknown publisher. A matching checksum shows which file it is, not who
  published it.
* **Not tried in the desktop window and not verified on a real managed runtime** (section 10.4 lists what), including
  what the security fix changed in the terminal and in the Step Inspector's eject and re-run commands.
* **No clean-machine and no independent evidence.** Everything ran on one developer PC (Windows 11 Home), apart from a
  hosted-runner install test of 0.4.0-alpha.4.
* **Reads that only look can still download or build.** Version checks, the LibreLane variables and the chip planner's
  port read run Nix as 0.5.0-beta.1 did unless `NANOMUCK_NIX_OFFLINE_READS=1`, which is off by default. A project's
  own code does not run in those reads in either setting. What you start yourself (simulations, builds, repository checks,
  native tools, **Run Xschem and render**) runs project code: open only projects you trust.
* **Local trust.** By default any process of any local user can use the service, and jobs run with passwordless sudo in
  the Linux environment and can read your Windows files ([local trust](LOCAL_TRUST.md)).
* **The toolchain is only partly pinned** ([TOOLCHAIN_PINNING.md](TOOLCHAIN_PINNING.md)); **no update path** except a new
  installer run by hand.
* **Waveform viewer.** Its speed **was not measured on this build**. The recorded measurement is of the earlier commit
  `92c5735` (`docs/evidence/wave-perf-2026-11-30.json`): 5 % of the signals of a generated 2.33 GB trace loaded in 16 s
  against a target of 10 s; 14 later commits changed the viewer before `144b1e6`, among them how open traces share
  memory. The release folder's notes give the figure without saying this. Also: open traces can exceed the memory budget;
  failure times are read from log formats not confirmed with real runs; the FFT takes the largest peak as the
  fundamental; digital runs cannot be compared; FST files open in GTKWave; screen readers were not tried.
* **Window.** In the desktop app **Open the file** and some external links do nothing; a few texts name menus of the old
  window; each project starts from the new default layout once.
* **Carried over:** no service log file; a copied or moved project shows no saved runs; the uninstaller fix has not run in
  a real uninstall; one transient read error and one reset connection were each seen once (on 0.5.0-beta.1).
* **Not a tapeout tool.** A passing check means that one check passed on the recorded inputs; nothing here is signoff,
  certification or foundry or shuttle acceptance ([ENGINEERING_CAPABILITY.md](ENGINEERING_CAPABILITY.md)).
* **Not in the release notes: the window and the browser see two builds of the interface.** The copy inside the window is
  built for WebView2 (Chromium 105) and the copy the service serves for Safari 13, from the same source
  (`app/vite.config.ts`, unchanged since the alpha). The browser checks use the service's copy; the window's copy was
  rendered once in a headless browser (section 10.3) and never in a window.
* **Not in the release notes: a very short waveform tile is clipped** (under 160 px it should say so and does not; a test
  is marked as a known failure).
* **Not in the release notes: one browser test of dragging a panel border failed once** in a parallel run before the build
  and could not be made to fail again; the cause is not established.

## 6. Reproduction commands

Run from the repository root in PowerShell. They read and test; they install, sign and publish nothing, except the two
marked **writes**. For this candidate every one of them ran with `NANOMUCK_WSL_DISTRO` set to a distribution that
does not exist, private profile folders and no network, so that the owner's Linux environment was not used.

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
| [PROJECT_FORMAT_AND_UPGRADE_POLICY.md](PROJECT_FORMAT_AND_UPGRADE_POLICY.md) | The project schema, the service code, `tests/daemon/test_release_compat.py`; proposals are marked as proposals |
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

Answers of the cut, for the reviewer to confirm: tree clean and revision equal to the installer's (**yes**: `144b1e6`; the
tip adds only `docs/`); ledger current and claims within their class (**yes**); limitations in the release notes
(**in the corrected copy in `docs/`, all but the last three points of section 5; the release folder's copy also lacks the
terminal and Step Inspector commands, the personal data and the note that the waveform timing is of an earlier commit**);
release folder whole (**yes**, status COMPLETE; the PyInstaller source file and pthreads-win32 are on request and held by
nobody); go/no-go table filled (**yes**); no key, token or credential in the diff (**yes**: a pattern search of the lines
added from `fb2f85d` to `144b1e6`, repeated for the corrections, found only the repeated placeholder token of one test
harness, `app/e2e/wave-harness/measure.ts`, and the name of the token header in the file beside it, report
`diff-credential-scan.txt` `aa9d13799185033c` with the other evidence files); documents link correctly (**yes**, the
document tests pass); no personal data handed out (**no**: the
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

Classes: **S** from source (the worktree at `144b1e6`). **P** the packaged programs inspected as files after unpacking the
installer with 7-Zip, nothing run. **B** the installer **unpacked with 7-Zip and never installed**: its service on a spare
port with a private `LOCALAPPDATA`, the packaged web interface in headless Chromium, **no managed runtime and none of
its tools** (unlike class B of 0.5.0-beta.1). **R** the release tool. Every check ran on the development PC (Windows 11
Home, build 26300) with a WSL distribution name that does not exist; **none ran on a clean machine, by an independent
tester, in an installed app or in the desktop window, and no Nix, simulator or build tool ran** (only the KLayout
package inside the service, for the smoke test's microfabrication exports). Logs: `C:\sbw\beta2\logs`
(`gates-144b1e6`, `build-144b1e6`, `retest-144b1e6`); evidence files: `C:\sbw\beta2\evidence\144b1e6` (outside the
repository; first 16 hex digits of SHA-256); the scripts that ran them: `C:\sbw\beta2\tools`. The check list with ids is
[section 13 of the verification record](BETA_VERIFICATION.md#13-050-beta2-what-was-verified-on-its-installer-and-what-was-not).

### 10.1 The gates on the commit (class S; clean tree at `144b1e6`; this worktree's own `daemon/` first on the path)

| Gate | Result |
| --- | --- |
| `ruff check daemon tests scripts` | clean |
| `pytest tests -q` (the whole suite) | **2,764 passed, 101 skipped, 0 failed**. The strict evidence-ledger check was not part of this run: the ledger was behind at this commit (it did not yet list the waveform measurement) and was brought up to date with these documents |
| TypeScript, the two projects `tsc -b` builds (build info written outside the tree) | clean |
| `scripts/generate-themes.py --check` | current |
| `npx vitest run` | 235 files, **3,642 passed** |
| `npx vite build` | ok; the bundle carries `144b1e6`, not `-dirty` |
| `npx playwright test --workers=1` (every spec) | **163 passed, 7 skipped by the specs** (five need an EDA runtime or a verified distribution, one makes screenshots, one is the known failure of section 5), 0 failed, 11 min. Where a spec needs a ready runtime, a stand-in service that runs no tool provides it. An earlier run on `a4d7ec9` had one failure (a Windows file lock while a test removed report folders), fixed in `69dc66b` before the build commit |
| `cargo check`, `cargo test --release` (offline, locked) | ok; **41 passed, 0 failed, 1 ignored** |
| Again **after** these documents were written (the tree with them, only `docs/` changed): `pytest tests` with `NANOMUCK_LEDGER_STRICT=1`, and `ruff check daemon tests scripts` | **2,765 passed, 100 skipped, 0 failed** (the strict ledger check and the document tests included); ruff clean. The frontend, browser and Rust gates were not repeated: no file they read changed |
| Again **after the corrections** of 2026-11-30 (only `docs/` changed): the same two commands, and every relative link of the documents changed since `144b1e6` | **2,765 passed, 100 skipped, 0 failed**; ruff clean; no broken link. Logs in `C:\sbw\beta2\repair\logs`. The frontend, browser and Rust gates were not repeated, for the same reason |

### 10.2 The installer and what is inside it (classes S, P and R)

| Check | Result |
| --- | --- |
| Build | `scripts/build-windows.ps1 -Release` from the clean commit, offline, 137 s. Manifest: `releaseMode` true, `revision` `144b1e6`, `NotSigned`. Built without updater files (no signing key). The same three PyInstaller warnings as 0.5.0-beta.1 |
| Contents (7-Zip, 31 files) | `nanomuck.exe` (16,897,024 bytes), `nanomuckd.exe` (47,600,657), `uninstall.exe` (82,957), `LICENSE.txt`, `NOTICE.txt`, `THIRD_PARTY\SOURCE_OFFER.txt`, 17 licence texts and `SOURCES.json`, and the installer's own plug-ins (7). No test file |
| `nanomuckd.exe` against the build output | byte for byte (SHA-256 `af520a2c759f61122bd47d187d74bce416336d547eba25a70d690ba581f29408`) |
| `nanomuck.exe` against the build output | equal except **3 bytes** at one place: Tauri's package-type marker, `__TAURI_BUNDLE_TYPE_VAR_UNK` in the build output and `…_NSS` in the copy the bundler packs |
| Signature and version | `NotSigned`: installer, both programs, uninstaller, plug-ins. File version 0.5.0-beta.2 on the installer and `nanomuck.exe` |
| Legal files | 21 installed legal files equal their sources |
| Packaged contents (`package_check.py`, 21 of 21) | every project module and data file was collected from the release worktree; 586 data files equal their sources and are tracked (`revision.txt` is generated); every tracked file of the 23 packaged example folders and of the targets is inside; **no project test, fixture or browser-test stand-in** (the Tiny Tapeout templates' own test folders are product content); no runtime script with carriage returns; both interface copies equal fresh rebuilds of the commit; the shell holds the new `connect-src` (`ipc: http://ipc.localhost`) and the file names of the window's interface (report `package-check.json` `e8c7547f165c98a8`) |
| The shell's window-close and zoom commands (a byte search made after the retest: `package_check.py` has no such check, and the retest kept no record of one) | `plugin:window\|destroy` and `plugin:webview\|set_webview_zoom` occur once each in the shell (build output and unpacked) and not in the unpacked shell of 0.5.0-beta.1 (`shell_commands.py`, report `shell-commands.json` `006ea92afbb7347d`). The program holds the names; whether the window closes or zooms was not tried |
| Personal data in what would be handed out (a byte search made after the retest, `personal_data_scan.py`): the unpacked installer, every file and Python module of the service, the release folder with its archives member by member, and the window's built interface (which the shell holds compressed) | **Found** ([section 2](#blocker-personal-data-in-the-package)): the three files of the PWM example in the service; those three and `docs/CLAUDE_HANDOFF.md` in the source archive. Nothing else matched. The same in 0.5.0-beta.1 (reports `personal-data-scan.json` `e9f3f8acd936ac94`, `personal-data-scan-beta1.json` `4012f3bd530e13cc`) |
| The packaged example's evidence (`scripts/check-packaged-evidence.py`) | 95 files match; tapeout readiness stays false |
| Dependencies | the 156 npm packages the build used equal `package-lock.json`; the four SBOM component lists equal 0.5.0-beta.1's |
| Release folder | `make-release-assets.ps1`: exit 0, COMPLETE, 16 files, licence gate 0 findings (29 warnings), readiness audit passed; the 15 hashes of `SHA256SUMS.txt` verified twice (`Get-FileHash` and `sha256sum -c`); its notes and tester guide equal those of `144b1e6`; `SHA256SUMS.txt` is `c10610be40ba41a0` |

### 10.3 The unpacked installer's service and interface (class B, one row class S)

| Check | Result | Evidence |
| --- | --- | --- |
| Packaged smoke (a copy of `run-packaged-smoke.ps1` with this candidate's folders, and `scripts/smoke-installed.ps1` with `-ExpectVersion`, `-ExpectRevision`, `-InstallDir`) | **20 of 20**; the second script's 64 ok lines: health `0.5.0-beta.2` `144b1e6`, the bundled interface, 22 templates, the pinned target assets, process nodes, microfabrication exports, readiness with five parts and never *ready* without a runtime, the toolchain manifest, the inference lab, project lock, a foreign Origin and a non-loopback Host refused, 21 legal files, state written only under the temporary profile | `packaged-smoke-summary-*.json` `0223927b495584cf` |
| First screen of the packaged interface (headless window) | **15 pass**, 2 notes: title; status bar `nanomuckd 0.5.0-beta.2 · 144b1e6`; the window's own request reports `144b1e6`; no "different builds" warning; the banner *Blocked: Linux runtime (WSL2)* (expected without a distribution); Runtime setup, Setup readiness (five parts equal to the service's), Diagnostics and Settings, Updates read only; no console error, no failed request | `first-screen/…json` `ac8c951e83b0d9fb` |
| First screen of **the window's** interface copy, served by the service **from source** (class S) | **15 pass**, 2 notes | `window-interface-first-screen/…json` `723f20acf9f21332` |

### 10.4 Not run, and why

| Not run | Why | Who can |
| --- | --- | --- |
| Installing this installer, upgrading over 0.5.0-beta.1 (settings, projects, run records, layout), the uninstall and the `uninstall.exe` fix, `/S` | no installer is run by the release work | the owner |
| Anything in the desktop (WebView2) window: opening, closing with and without unsaved text, the content-security-policy fix, zoom, tab dragging, **Pop out**, picture export, display scaling, the redesigned window and the waveform viewer there | the app was not started (it would use the installed app's port) | the owner |
| Any simulator or build tool, or the managed Linux environment: tool detection in **Setup and health**, the LibreLane variables, the chip planner's core ports, the **Xschem preview**, the offline Nix reads in either setting, the setup step that keeps tool environments, a simulation, the Counter from RTL to GDSII, **Open evidence** on a new run, the layout viewer on a new layout ([the list](BETA_VERIFICATION.md#13-050-beta2-what-was-verified-on-its-installer-and-what-was-not)) | nothing may run there until the owner answers (decision 11) | the owner, or a verifier once allowed |
| On Linux, what the security fix changed in the terminal (the bridge started with `python3 -I -B`, the project's tools folder last in `PATH`, `sb-help`, `sb-ps` and `sb-where` with `-I`) and in the Step Inspector's eject and re-run commands (`PYTHONSAFEPATH=1`). The source test of the bridge starts it on Windows, where it stops for lack of `fcntl` | nothing may run in the managed Linux environment (decision 11) | the owner: section 2, condition 2, item 6 |
| Waveform loading and drawing times on this build (the recorded ones are of the earlier commit `92c5735`) | not part of this retest | the owner, or a repeat with `scripts/wave/perf.mjs` |
| A project or settings made by 0.5.0-beta.1 opened by this service, even without tools | not part of this retest; the project format did not change and run records gained one optional field (read from the code) | the owner, or a repeat |
| A clean machine: runtime setup from zero, a restart of Windows and the manual resume, a proxy, a full disk, virtualization off, a PC without WSL, a second Windows user, SmartScreen and Defender on a downloaded unsigned installer | no clean machine exists (Windows 11 Home has no Hyper-V host) | a VM host, or a tester |
| The hosted workflow on this commit (a class H result) | it needs a push, which is not authorised | the owner |
| Signing | no certificate or provider account; keys stay in release infrastructure | the owner |
| Counsel's review of the 14 copyleft decisions; the terms of Graphviz 16.0.0 inside the web interface (question 11 of [THIRD_PARTY.md](THIRD_PARTY.md)) | no lawyer has read them | the owner |
| The PyInstaller source file and a copy of pthreads-win32 2.9.1 for the source offer | the tool cannot download the first and nobody holds the second; the offer gives both on request | the owner |
| `npm audit` | it needs the network | the owner, or CI |
| Independent testers | none recruited | the owner |

### 10.5 Reproduce the unpacked-installer checks

```powershell
& "C:\Program Files\7-Zip\7z.exe" x NanoMuck_0.5.0-beta.2_x64-setup.exe -o<new empty folder> -y     # unpacks; installs nothing
# the service, on a spare port, with its own profile and never the owner's Linux environment (this process only):
$env:NANOMUCK_WSL_DISTRO = "NanoMuck-e2e-not-installed"
$env:LOCALAPPDATA = "<temp profile>"; $env:NANOMUCK_SETTINGS_DIR = "<temp profile>\settings"
Start-Process <folder>\nanomuckd.exe -ArgumentList '--port','8961' -WindowStyle Hidden
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\smoke-installed.ps1 -Daemon http://127.0.0.1:8961 -ProjectsDir <new folder> -InstallDir <folder> -ExpectVersion 0.5.0-beta.2 -ExpectRevision 144b1e6
node scripts/smoke-installed-gui.mjs --mode first-screen --url http://127.0.0.1:8961 --expect-version 0.5.0-beta.2 --expect-banner blocked --out <dir>
.venv\Scripts\python.exe scripts\check-packaged-evidence.py <folder>\nanomuckd.exe
```
