# Release candidate review of 0.5.0-beta.1 (owner package)

> **The name.** The program was called SiliconBench then. Only its name was changed in this record afterwards. The real files are
> `SiliconBench_<version>_x64-setup.exe`, `siliconbench.exe` and `siliconbenchd.exe`, the install folder was `%LOCALAPPDATA%\SiliconBench`,
> and the variables began with `SILICONBENCH_`. Sizes and checksums are those of the files with the old name.

Template written 2026-11-24 for checklist item QUAL-4 of the [LTS release checklist](LTS_RELEASE_CHECKLIST.md).
**This copy is filled for one candidate: NanoMuck 0.5.0-beta.1, installer `9c69ae27…785f`, built from `fb2f85d`**
(section 0; the checks are in section 10). Copy the file for each later candidate, fill the fields marked **fill**, and
give the copy to the owner.

> **Kept as written for 0.5.0-beta.1.** The next candidate, 0.5.0-beta.2, has its own filled copy:
> [RELEASE_CANDIDATE_REVIEW_0.5.0-beta.2.md](RELEASE_CANDIDATE_REVIEW_0.5.0-beta.2.md). Nothing below is evidence for it. 0.5.0-beta.1 has the
> security problem that 0.5.0-beta.2 fixes: opening someone else's project could run its code
> ([release notes](RELEASE_NOTES.md)). The service writes no log file in this build; 0.5.0-rc.1 writes one.

> **Nothing is published, tagged, signed, announced or installed until the owner approves it in
> [section 9](#9-owner-decision-and-sign-off).** A green table, a passing test run or a message from an agent is
> not that approval. Signing keys and publication credentials stay in the approved release infrastructure and never
> appear in this repository or in this file.
>
> **State on 2026-11-24 (the cut): one candidate exists.** The owner decided to ship the first Windows release as an
> **unsigned beta, 0.5.0-beta.1**, so that people can start using it. It was built from a clean commit, tested unpacked
> and collected into a release folder; **nothing was pushed, tagged, signed, published or installed by the work that
> produced it.** The recommendation is a **go for a supervised beta** on the conditions of section 2, and still a
> **no-go** for anything signed, public, unsupervised or LTS: the gates that need a clean machine, a signature, counsel
> or an independent tester are open, and the beta says so ([RELEASE_NOTES.md](RELEASE_NOTES.md); what is in it and what
> is not: [RELEASE_SET_0.5.0-beta.1.md](RELEASE_SET_0.5.0-beta.1.md)). Publishing is a separate step that only the owner takes.

## 0. This candidate at a glance

| | |
| --- | --- |
| Installer | `C:\sbw\dist-release-0.5.0-beta.1\NanoMuck_0.5.0-beta.1_x64-setup.exe`, 52,751,987 bytes, in the release folder next to its checksums (the build output, identical, is `C:\sbw\rc-cut\src-tauri\target\release\bundle\nsis\NanoMuck_0.5.0-beta.1_x64-setup.exe`) |
| SHA-256 | `9c69ae27995a633b217e579c11579704d038f09abd5f407650822457015c785f`, equal to the build manifest, the `.sha256` file and `SHA256SUMS.txt` |
| Built from | `fb2f85d8c7fe59fe0fd0dda40e1f9139f28f31b9` on `release/windows-beta`: clean tree, `scripts/build-windows.ps1 -Release`, 160 s, local only |
| Branch tip | the commit that holds this review (`git rev-parse release/windows-beta`). **Between the build commit and the tip only `docs/` and `scripts/` changed** (`git diff --stat fb2f85d..release/windows-beta` shows nothing under `daemon/`, `app/`, `src-tauri/`, `THIRD_PARTY/` or `examples/`), so the tip builds the same program; the revision the installer reports is `fb2f85d` |
| Signed | **No.** Authenticode `NotSigned` on the installer and on both programs inside it |
| Release folder | `C:\sbw\dist-release-0.5.0-beta.1`: 16 files (installer, its SHA-256 and build manifest, `SHA256SUMS.txt`, four SBOMs, the licence gate's report, the source of the exact commit, KLayout's source, the licence bundle, release notes, tester guide, readiness audit, `RELEASE_ASSETS.md`). Status **COMPLETE**; every hash verified. Hand out the whole folder, never the installer alone: the source offer relies on it |
| Go or no-go | **GO for a supervised, unsigned Windows beta** to named testers, on the conditions in section 2. **NO-GO** for a public or unsupervised release, for the words "signed", "clean-machine tested" or "independently tested", and for the LTS |
| Not run | an upgrade over an installed build and the uninstall of this candidate (it was installed once, fresh, after the cut: section 10.6), a clean machine, runtime setup from zero, a second user, hosted CI (needs a push), signing, counsel's review. Section 10.4 lists all of it |

**The demo sequence** (about three minutes; the exact clicks are in [BETA_DEMO.md](BETA_DEMO.md)): **open Counter → inspect a failed
run → jump to the timing report → open the successful GDSII.**

1. *Open Counter*: start screen, template **Counter**, a short folder such as `C:\chips`, **Create project**.
2. *Inspect a failed run*: with the 1 ns clock built beforehand, open **Problems** (`Ctrl+Shift+M`): the failed build is listed with its stage; **Run review** lists the same findings.
3. *Jump to the timing report*: choose **Open evidence**. The report of that exact saved run opens at the `slack (VIOLATED)` line (line 43 of `max.rpt` in the worst corner), under a header with the saved run's name, the failing stage (Timing & power analysis, step `Checker.SetupViolations`), LibreLane's own message and the clock constraint (`create_clock -name clk -period 1 [get_ports clk]`, `counter.sdc` line 7). Nothing is rerun. **Maximize the report tile before recording**: in the default layout it is narrow.
4. *Open the successful GDSII*: **Implement → RTL to GDS pipeline → View layout** on the passing run: 31 layers with the process's own names, drawn.

`scripts/smoke-installed-evidence.mjs` performed exactly this on the unpacked installer's service, with real builds, a restart and a
new window in the middle: **65 checks passed** (section 10.3). It is a headless browser, not the desktop window. After the cut the same
click path ran in the installed app's real window, on saved runs (section 10.6: 61 of 61).

**What the owner would run** (text only; nothing here was run, and nothing is authorised until section 9 says so):

```powershell
# Look first: what is on the branch, and that only documents and scripts follow the build commit
git log --oneline 41c49dc..release/windows-beta
git diff --stat fb2f85d..release/windows-beta
Get-FileHash C:\sbw\dist-release-0.5.0-beta.1\NanoMuck_0.5.0-beta.1_x64-setup.exe -Algorithm SHA256   # must print 9c69ae27...785f

# 1. Install this tested installer on this PC, per user, no administrator (the owner's decision; add /S for silent):
C:\sbw\dist-release-0.5.0-beta.1\NanoMuck_0.5.0-beta.1_x64-setup.exe

# 2. Push the branch and let the hosted runner build, install and smoke-test (class H; it builds ITS OWN installer, not byte-identical to this one):
git push -u origin release/windows-beta
gh workflow run windows-installer.yml --ref release/windows-beta
gh run list --workflow windows-installer.yml --limit 1        # then: gh run watch <id>

# 3. Tag the commit that was built and tested (recommended: the BUILD commit, so the tag's source is the source of the tested installer),
#    and push the tag. The name must be v + the version in src-tauri/tauri.conf.json. A pushed tag cannot be moved. The workflow then
#    makes a DRAFT prerelease; nothing is public until you publish that draft.
git tag -a v0.5.0-beta.1 fb2f85d8c7fe59fe0fd0dda40e1f9139f28f31b9 -m "NanoMuck 0.5.0-beta.1 (Windows beta, unsigned)"
git push origin v0.5.0-beta.1
```

## 1. The candidate

| Field | Value |
| --- | --- |
| Release name and version | **NanoMuck 0.5.0-beta.1** (Windows x64, unsigned beta). The version identity is held equal across the package manifests, the lock files, the Tauri configuration and the daemon by `test_every_version_identity_matches` in `tests/daemon/test_packaging.py` |
| Source revision, and whether the tree is clean | `fb2f85d8c7fe59fe0fd0dda40e1f9139f28f31b9` on `release/windows-beta`. `git status --porcelain` printed nothing before the build, after it and after every test run (release builds refuse a dirty tree). The main working tree, with its roughly 300 uncommitted files from several engineers, was **not touched**: the branches were merged in a worktree of their own (no merge conflict) |
| Installer file and SHA-256 | `NanoMuck_0.5.0-beta.1_x64-setup.exe`, 52,751,987 bytes, SHA-256 `9c69ae27995a633b217e579c11579704d038f09abd5f407650822457015c785f`: recomputed, and equal to the `.sha256` file, the build manifest and `SHA256SUMS.txt` of the release folder |
| Signature status | **`NotSigned`** for the installer and for `nanomuck.exe` and `nanomuckd.exe` inside it (`Get-AuthenticodeSignature`); nothing signs (INS-2) |
| SBOMs and notices | `C:\sbw\dist-release-0.5.0-beta.1`, written by `scripts/make-release-assets.ps1` from this clean commit: status **COMPLETE**, 16 files, four SBOMs (service bundle, Rust crates, web interface, provisioned tools; CycloneDX 1.5), the licence gate's report (**0 findings, 29 warnings**), the source of the exact commit, KLayout 0.30.12's source, the licence bundle and `SHA256SUMS.txt` (verified with `sha256sum -c`). NOTICE and the finished source offer (**no open fields**) are inside **this** installer: 21 legal files, each equal to its source. The first build, from `41c49dc`, carried the earlier draft offer, which is why this one was rebuilt. Counsel has read none of it ([THIRD_PARTY.md](THIRD_PARTY.md)) |
| CI runs | **None.** Nothing is pushed, so no hosted run exists (class H is empty). A push or a tag starts `windows-installer`, which builds its **own** installer; it will not be byte-identical to this one |
| Toolchain bundle | `lts-2026.1-candidate`, status *candidate*, **not promoted**. One manifest is packaged in this installer (the packaged smoke lists 1 manifest, 0 invalid) |
| Evidence ledger | `docs/evidence/ledger.json`: `scripts/evidence_ledger.py --check` prints *current (3 entries)*. **It has no entry for this candidate's retest**: that evidence is in `C:\sbw\rc-evidence\cut-fb2f85d`, outside the repository (section 10 lists its files and hashes) |
| Support matrix and policies | [SUPPORT_MATRIX.md](SUPPORT_MATRIX.md), [PROJECT_FORMAT_AND_UPGRADE_POLICY.md](PROJECT_FORMAT_AND_UPGRADE_POLICY.md), [ROLLBACK_AND_RECOVERY.md](ROLLBACK_AND_RECOVERY.md), [TROUBLESHOOTING.md](TROUBLESHOOTING.md), [MAINTENANCE_POLICY.md](MAINTENANCE_POLICY.md) |

## 2. Go or no-go

The table is the one in [section 6 of the checklist](LTS_RELEASE_CHECKLIST.md#6-gono-go-table-filled-at-each-checkpoint).
**State today** was copied on 2026-11-24 from the checklist, which is the authority, and where a row of the checklist's
section 2 had moved on and the go/no-go table had not (the trust boundary), the newer fact is added and said so;
**State at this candidate** is for the reviewer.

| Gate | Beta | LTS | State today | State at this candidate (0.5.0-beta.1, `fb2f85d`) |
| --- | --- | --- | --- | --- |
| Signed installer, SBOM, checksums, notices (INS-2, INS-3) | required | required | **no-go**: nothing is signed; SBOMs, notices and the source offer are written and a tool collects the release folder, counsel review and the owner's items are open | **Not met as written** (unsigned on purpose; counsel has read nothing). For a supervised beta: SBOMs, notices, the finished source offer and checksums exist, are inside the installer or the complete release folder, and the owner accepts the open licence questions for named testers (decision 4, section 4) |
| Guided setup with truthful readiness proven on clean machines (INS-1, INS-4) | required | required | **no-go**: readiness built and verified from source (class S); no clean machine exists | **Not met** (no clean machine). Readiness read all five parts Ready on the unpacked service and the first-run path is in the guides; runtime setup from zero, a restart of Windows, a proxy and a PC without WSL were not run |
| Trust boundary closed (SEC-1..4) | required | required (SEC-5, SEC-6 too) | SEC-1 done; SEC-2 and SEC-4 built behind a flag that is off by default ([LOCAL_TRUST.md](LOCAL_TRUST.md)); the rest open | Unchanged: SEC-1 done; SEC-2 and SEC-4 behind a flag that is off; the rest open. The service refused a foreign Origin and a non-loopback Host in the packaged smoke |
| Update system proven (UPD, TC-1..4, TC-8) | pins and manual update | full | **no-go**: pins and the lock built (S); no updater, no staged install | Pins and the lock built (S); manual update only: this build has no update key and no address, so it cannot look for an update. That is what the beta column asks for |
| Digital flow proven from the installed IDE (FLOW) | Counter | Counter and accelerator, two machines | source evidence only | **Counter met on the unpacked installer's service** (class B, development PC): 24 of 24 at API level and 65 of 65 in the window with real tools, a restart and a reopen. Then **installed on the development PC and driven through its real window** (section 10.6): the same saved-run path, 61 of 61 checks, with a restart in the middle. A build started from that window was not repeated for this build (the owner's own installed run was of the first build) |
| Independent testers (QUAL-1) | supervised testers | independent on both platforms | **no-go**: none recruited | **Not met**: none recruited. The supervised beta is the step that would produce them |
| Linux (LIN) | not required | required | **no-go**: no package | Not required for the beta; no-go for the LTS |

**Recommendation on 2026-11-24: GO for a supervised, unsigned Windows beta, 0.5.0-beta.1, to named testers, on the conditions
below. NO-GO for a public or unsupervised release, for a "signed", "clean-machine tested" or "independently tested" claim, and for
the LTS.** The reasons: every gate that runs from source is green on the exact commit (section 10.1); the product does its one job
(Counter from RTL to a real GDSII, and the way back from a failed run to the report that explains it) on the final installer's service
with real tools; the beta says what was not checked; and a supervised group is exactly what produces the clean-machine and tester
evidence that is missing.

**Conditions for the supervised beta** (they are what makes the open gates acceptable):

1. Give a tester the **whole release folder**, never the installer alone (the source offer relies on it), and only named people.
2. Be present for the **first install** of each tester: the SmartScreen warning and the hash check, Runtime setup (WSL, the tools,
   a possible restart of Windows that must be resumed by hand) have never run on a clean machine.
3. Check after the first install that NanoMuck is in the Start menu or on the Desktop (the tester guide says where else to start it)
   and, at the first uninstall, whether an `uninstall.exe` is left: the Start Menu fix ran in a real install (section 10.6); the `uninstall.exe` fix has not run in a real uninstall.
4. Ask for the **diagnostics bundle** with every report: the service writes no log file of its own in this beta.
5. The owner accepts, for named testers only, the open licence questions (bundled GPL-3.0-or-later KLayout with an offer of source;
   Graphviz inside the web interface) until counsel has read them (decision 4, section 4); nothing in this release says they are met.

**Blockers for anything beyond that** (none is a blocker of the supervised beta): signing (INS-2); a clean machine (INS-4); counsel
(14 decisions pending); a public place for the release files (the repository is private); the PyInstaller source file and a copy of
pthreads-win32, which the source offer promises on request and nobody holds; independent testers (QUAL-1); the hosted CI run.

### Items the gates depend on

Fill the last two columns from the checklist's section 2 and the ledger. The class is the one the checklist's
acceptance test names; a claim may use only what its class proves.

| Item | Class required | Status at review (fill) | Evidence (fill) |
| --- | --- | --- | --- |
| INS-1 truthful readiness | S, then C | built (S); re-read on the unpacked service (B): five parts Ready, no false Setup banner; class C open | section 10.3 (first screen, packaged smoke); [FIRST_RUN.md](user-guide/FIRST_RUN.md) |
| INS-2 code signing | H, C | **blocked**: no certificate or provider account | `NotSigned` on all three files (section 10.2) |
| INS-3 licence closure and SBOM | H | built (S): complete release folder, gate 0 findings, finished offer inside the installer; **counsel pending (14 decisions)**; hosted gate run not done | section 10.2; [THIRD_PARTY.md](THIRD_PARTY.md) section 8 |
| INS-4 clean-machine lab | C | **blocked**: no clean-machine host | none |
| INS-5 support matrix, version and doc drift | S | built (S) | [SUPPORT_MATRIX.md](SUPPORT_MATRIX.md); `test_every_version_identity_matches` passes |
| SEC-1 to SEC-6 trust boundary, threat model, reporting channel | S, C, H | SEC-1 done; SEC-2 and SEC-4 built behind a flag that is off; SEC-3, SEC-5, SEC-6 open | [LOCAL_TRUST.md](LOCAL_TRUST.md) |
| UPD-1 to UPD-4 update system | S, then C | built as settings and checks (S) with no key and no address; UPD-4 open | [UPDATES.md](UPDATES.md) |
| TC-1, TC-2 manifest and project lock | S | built (S); one manifest packaged | [TOOLCHAIN_PINNING.md](TOOLCHAIN_PINNING.md) |
| TC-3 to TC-8 channels, staged install, upstream audit, promotion gate, update release tests | S, H, C | engine and API only (S); no screen and no working install; TC-6, TC-7 open | [TOOLCHAIN_PINNING.md](TOOLCHAIN_PINNING.md) |
| FLOW-1 to FLOW-5 digital flow journey | S now, C later | Counter: class B on the final installer's service, plus the owner's own run in the first installed build (class A); FLOW-2 on the final installer and FLOW-4 on a second machine open | section 10.3 |
| QUAL-1 independent testers | I | **blocked**: none recruited | none |
| QUAL-2 support documents | S | built (S) | the five documents of section 7; their tests pass |
| QUAL-3 evidence ledger | S | built (S); **no entry for this candidate yet** | `evidence_ledger.py --check`: current |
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

Snapshot of 2026-11-24 (regenerate it for a real candidate; do not reuse these rows):

| Test case | Result | Class | App build | Platform | Toolchain | Date | Evidence (SHA-256) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `inference-lab-accelerator` | failed (229/230) | S | 0.4.0-alpha.5 @ 02aed21 (dirty state not recorded) | Windows 11 build 10.0.26300, edition not recorded | unpinned; 7 tool version(s); sky130A open_pdks 8afc8346a57f (matches the LibreLane pin) | 2026-11-23 | `docs/evidence/inference-lab-accelerator.json` 89bb49bbc516 |
| `rtl-to-gds-counter` | passed (24/24) | S | 0.4.0-alpha.5 (dirty state not recorded) | not recorded | bundle not recorded; 7 tool version(s); sky130A open_pdks 8afc8346a57f (matches the LibreLane pin) | 2026-11-23 | `docs/evidence/rtl-to-gds-counter.json` 3c578cd0d5c7 |

At this candidate the ledger holds three entries: the two above and `installed-beta-journey-0.5.0-beta.1` (the verification of the
**first** build, `41c49dc`, added by the cut; its result is not a single pass or fail, see [BETA_VERIFICATION.md](BETA_VERIFICATION.md)).
`evidence_ledger.py --check` prints *current*. The retest of the final installer (section 10) is **not** in it.

What the ledger says it **cannot** support (computed from its entries):

* No entry has evidence class C: nothing supports saying the product was tested on a clean machine.
* No entry has evidence class I: nothing supports saying an independent tester completed the workflow.
* No entry has evidence class H: no hosted-CI result is recorded in the ledger. (A hosted-runner install and smoke
  test of 0.4.0-alpha.4 is described in [ALPHA_COMPLETION_STATUS.md](ALPHA_COMPLETION_STATUS.md); it is not machine-readable
  evidence and is not in the ledger.)
* One entry has result failed (the inference accelerator example, item FLOW-2, is in progress).
* One entry does not record the platform it ran on, one does not record the app revision, and **neither says whether
  the app build was clean or dirty**.
* No entry ran against a pinned toolchain bundle (each is unpinned, or does not say).

## 4. Open decisions for the owner

From the [checklist](LTS_RELEASE_CHECKLIST.md#7-decisions-the-owner-must-make) and
[MAINTENANCE_POLICY.md](MAINTENANCE_POLICY.md#8-decisions-the-owner-must-make). Record the decision and the date.
**At this candidate none of the ten is recorded as decided** (the owner's choice to ship an unsigned beta settles only that the
first release goes out unsigned). Decisions 4, 9 and 10 matter first for named testers: KLayout and Graphviz (counsel), where the
release files are kept for the three years of the offer, and how a tester reaches the issue tracker of a private repository.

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

## 5. Known limitations

Carry these into the release notes unchanged unless a gate has closed them.

* **Unsigned.** Windows will warn about an unknown publisher. A matching checksum shows the file is the one CI built,
  not who published it.
* **No clean-machine and no independent evidence.** Every result is source evidence (class S) from one developer
  PC (Windows 11 Home), apart from a hosted-runner install test of 0.4.0-alpha.4.
* **The toolchain is only partly pinned.** The Nix installer is fetched live and apt packages other than Verilator are
  not pinned; the candidate bundle is not promoted, and no installer was built with it
  ([TOOLCHAIN_PINNING.md](TOOLCHAIN_PINNING.md)).
* **No update path.** A new version is a new installer run by hand; there is no staged toolchain install, no rollback
  of the toolchain ([ROLLBACK_AND_RECOVERY.md](ROLLBACK_AND_RECOVERY.md)).
* **Local trust.** By default any process of any local user can use the service (an optional access token is built
  behind a flag that is off: [LOCAL_TRUST.md](LOCAL_TRUST.md)); jobs run with passwordless sudo inside the WSL
  distribution and can read your Windows files; a shared project's scripts are untrusted and there is no trust prompt
  ([SECURITY.md](../SECURITY.md)).
* **Project history does not travel.** Recorded runs are listed only for the folder they were made in, and the share
  list does not preselect the toolchain lock ([PROJECT_FORMAT_AND_UPGRADE_POLICY.md](PROJECT_FORMAT_AND_UPGRADE_POLICY.md)).
* **Reproduction on a second machine is untested**, and a byte-identical GDS is not claimed (FLOW-4).
* **Platform scope.** Windows 11 x64 only; Windows 10 22H2 and Ubuntu 24.04 are planned; the PC check calls any
  non-server Windows 11 edition "tested" although only Home was exercised ([SUPPORT_MATRIX.md](SUPPORT_MATRIX.md)).
* **Not a tapeout tool.** A passing check means that one check passed on the recorded inputs; nothing here is signoff,
  certification or foundry or shuttle acceptance ([ENGINEERING_CAPABILITY.md](ENGINEERING_CAPABILITY.md)).
* **An uninstall check for one case is missing.** Whether uninstalling the app leaves a Linux disk folder that sits inside the
  app's install folder untouched has not been verified ([ROLLBACK_AND_RECOVERY.md](ROLLBACK_AND_RECOVERY.md#5-what-to-back-up-and-where)).
* **Found by the verification of the first build and carried into the release notes** ([BETA_VERIFICATION.md](BETA_VERIFICATION.md)):
  the installed app starts the service with its output discarded, so **no service log file is written** (the guides now say so and
  point to the diagnostics bundle); a project copied or moved to another folder shows **no saved runs**; one transient read error
  while a build record is read at the instant the build ends.
* **One of the two installer fixes was never run for real.** The Start Menu shortcut now sits directly under `Programs` (WSLg removed a
  shortcut placed in `Programs\NanoMuck` in a measurement), and that **worked in the real install of section 10.6**. The other
  fix, a leftover `uninstall.exe` moved out of the install folder, compiles and is tested in source but was not run in an uninstall of
  this build: the owner has not asked for one. The tester guide says where else to start the app.
* **A blocked internal call at every launch** (found in the installed app's real window, section 10.6). Twice per launch the console
  reports that the content security policy blocks `http://ipc.localhost/update_support`: the page's `connect-src` names only itself and the
  service. Nothing visible broke in any check that ran; whether the Updates screen reads the shell correctly was not checked in the real
  window. The fix (`ipc: http://ipc.localhost` in `connect-src`, `src-tauri/tauri.conf.json`) needs a rebuild and is **not in this candidate**.
* **Layout of the window.** The window remembers its tiles. With many tiles open a new one can be narrow: in a test the layout viewer
  sat in a 160 px wide tile and its layer list had no height. A fresh layout is not always fine: in the installed app's real window at its default size (1280 x 800) the viewer opened in a 324 x 242 px
  tile and its layer list had no height until the tile was maximized (the demo guide says how). Not new in this release.
* **One reset connection, cause not established.** The first attempt of the first-chip journey on the unpacked final service stopped
  after 59 s when the script's own HTTP client was reset while polling a run; three later runs of the same service (24 of 24 at API
  level, 17 of 17 and 13 of 13 in the window, 65 of 65) did not reproduce it. Suspected: a keep-alive connection closed by the
  service at the moment of use; the script now asks again. It is listed so that a tester who sees a one-off failed request knows it
  has been seen once.
* **Not a desktop-window result.** Every UI check of this candidate drove a headless browser against the service in the unpacked
  installer. The Rust shell of this build (unchanged since the first build, where the owner's own install showed it opening a
  window and starting the service) was not started.

## 6. Reproduction commands

Run from the repository root in PowerShell. They read and test; they install, sign and publish nothing, except the one
marked **builds**, which writes an installer to disk and must run only on a clean committed tree.

```powershell
git status --porcelain                                                  # must print nothing for a release build
git rev-parse HEAD
.venv\Scripts\python.exe -m pytest tests\daemon -q -p no:cacheprovider  # the daemon suite
.venv\Scripts\python.exe -m ruff check daemon tests
cd app; npx vitest run; cd ..                                           # the frontend suite
.venv\Scripts\python.exe scripts\make-toolchain-manifest.py --check runtime\toolchains\lts-candidate.json
.venv\Scripts\python.exe scripts\evidence_ledger.py --check
$env:NANOMUCK_LEDGER_STRICT = "1"; .venv\Scripts\python.exe -m pytest tests\daemon\test_evidence_ledger.py -q -p no:cacheprovider
.venv\Scripts\python.exe scripts\verify_rtl_to_gds.py                   # the Counter journey; needs the managed runtime, about 3 minutes; rewrites docs/evidence/rtl-to-gds-counter.json
pwsh -NoProfile -File scripts\build-windows.ps1 -Release                # BUILDS an installer; refuses a dirty tree
pwsh -NoProfile -File scripts\make-release-assets.ps1                   # writes the release folder (SBOMs, source, licences, checksums); reads, builds nothing
.venv\Scripts\python.exe scripts\alpha-readiness.py --installer <installer> --checksums <SHA256SUMS.txt>
Get-AuthenticodeSignature <installer>
```

Run for this candidate on 2026-11-24 (section 10 has the results): everything in the block above, with `powershell.exe` (Windows
PowerShell 5.1) in place of `pwsh`, which this PC does not have, and the per-process `-ExecutionPolicy Bypass` where the machine's
policy blocks a repository script. `verify_rtl_to_gds.py` was pointed at the unpacked installer's service and at an evidence file of its
own (`--daemon-exe`, `--profile`, `--workdir`, `--evidence`), so the tracked `docs/evidence` was not rewritten. Also run: the full
Playwright suite (`cd app; npx playwright test --workers=1`), `npm audit --audit-level=high`, `cargo check --release` and
`cargo test --release` in `src-tauri` (they need the packaged service in `src-tauri/resources`, so after the build), and the
installer unpacked with 7-Zip ([BETA_VERIFICATION.md](BETA_VERIFICATION.md) section 10). **Not run at the cut** (an install followed: section 10.6): the installer itself, any
signature check beyond `Get-AuthenticodeSignature`, and the hosted workflow.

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

Answers of the cut, for the reviewer to confirm: tree clean and revision equal to the installer's (**yes**: `fb2f85d`; the tip adds
only `docs/` and `scripts/`); ledger current and claims within their class (**yes**, but it has no entry for this candidate, and no
text says "clean-machine tested" or "independently tested"); limitations carried into the release notes (**yes**, section 5);
release folder whole (**yes**, status COMPLETE; the PyInstaller source file and pthreads-win32 are on request and held by nobody);
go/no-go table filled (**yes**); no key, token or credential in the diff (**yes**: a scan of every added line since `41c49dc` found
none); documents link correctly (**yes**, the document tests pass).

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

Classes: **S** source, on the development PC. **B** the installer **unpacked with 7-Zip and never installed**: its service on a spare
port with an isolated `LOCALAPPDATA`, the bundled web interface in headless Chromium, real tools in the managed WSL runtime. **R** the
release tool. **Every check ran on the development PC** (Windows 11 Home, build 26300, which already had the managed WSL runtime);
**none ran on a clean machine, none by an independent tester, and, apart from section 10.6, none in an installed app or in the desktop window.** Logs:
`C:\sbw\logs\cut2` to `cut5`; evidence files: `C:\sbw\rc-evidence\cut-fb2f85d` (outside the repository; first 16 hex digits of SHA-256).

### 10.1 The gates on the commit (class S; clean tree at `fb2f85d`; this worktree's own `daemon/` first on the path)

| Gate | Result |
| --- | --- |
| `ruff check daemon tests` | clean (`scripts` as well, after the scripts-only commit) |
| `pytest tests -q` (the whole suite) | **2,508 passed, 99 skipped, 0 failed**, 2 min 41 s. A first run on the commit before had one failure, the Open evidence fixture checked out with CRLF on this PC; fixed in `fb2f85d` by pinning that fixture's bytes (`.gitattributes`) |
| `npx tsc -b --pretty false` | clean |
| `npx vite build` | ok |
| `npm audit --audit-level=high` | exit 0; 4 findings below the threshold (2 low, 2 moderate) |
| `npx vitest run` | 105 files, **2,227 passed** |
| `npx playwright test --workers=1` (every spec, port 8799) | **70 passed**, 4.3 min |
| `cargo check --release`, `cargo test --release` in `src-tauri` | ok; **41 passed, 0 failed, 1 ignored** (the test that needs the venv's service) |
| `scripts/alpha-readiness.py` (run by the release tool, with the installer and its checksums) | 11 checks passed (version alignment, clean source, six documents, installer exists, checksum matches); `releaseApproved` is false and six manual gates remain, as designed |

### 10.2 The installer and what is inside it (class S and R)

| Check | Result |
| --- | --- |
| Build | `scripts/build-windows.ps1 -Release` from the clean commit, 160 s. Manifest: `releaseMode` true, `revision` `fb2f85d`, `NotSigned` |
| Contents (7-Zip, 31 entries) | `nanomuck.exe` (16,642,048 bytes), `nanomuckd.exe` (47,295,012), `uninstall.exe` (82,957), `LICENSE.txt`, `NOTICE.txt`, `THIRD_PARTY\SOURCE_OFFER.txt`, 17 licence texts and `SOURCES.json`, and the installer's own plug-ins (7) |
| `nanomuckd.exe` against the build output | byte for byte (SHA-256 `b1fbdf0a549ef5fed7733b973e18ad179937be984ddcee7799db695993c3c261`) |
| `nanomuck.exe` against the build output | equal except **3 bytes**: Tauri's package-type marker, `__TAURI_BUNDLE_TYPE_VAR_UNK` in the build output and `…_NSS` in the copy the bundler packs. Patching only that marker in the build output reproduces the installer's copy byte for byte (SHA-256 `969c0f0596e2…0b91`) |
| Signature | `NotSigned`: the installer, `nanomuck.exe`, `nanomuckd.exe` |
| Legal files | 21 installed legal files equal their sources (NOTICE, LICENSE, the offer, 17 licence texts and `SOURCES.json`); the offer has no open field |
| Release folder | `make-release-assets.ps1`: exit 0, COMPLETE, 16 files, licence gate 0 findings (29 warnings), readiness audit passed, `sha256sum -c` all OK |

### 10.3 The unpacked installer's service and window (class B)

| Check | Result | Evidence |
| --- | --- | --- |
| Packaged smoke (`run-packaged-smoke.ps1` and `scripts/smoke-installed.ps1`) | **19 of 19**; the second script's 62 ok lines: health `0.5.0-beta.1` `fb2f85d`, the bundled UI, readiness with five components Ready, 22 templates, the pinned target assets, the toolchain manifest, the inference lab, project lock, a foreign Origin and a non-loopback Host refused, 21 legal files | `packaged-smoke-summary-*.json` `8ba15dca1852f986` |
| First screen (headless window) | **14 pass**, 2 notes: title, version badge `0.5.0-beta.1`, status bar `nanomuckd 0.5.0-beta.1 · fb2f85d`, no "different builds" warning, no Setup banner (the five parts read Ready), Runtime setup, Updates, Diagnostics (read only) | `first-screen/…json` `8d63af37e1a5b602` |
| Counter at API level (`verify_rtl_to_gds.py --daemon-exe`) | **24 of 24**: constraints from the ports, pipeline (simulate, build), stages, three separate outcomes, GDS viewer, the same after a restart, the 1 ns failure (names the step, quotes LibreLane, offers a fix), the earlier run marked stale, the failure reopens after a restart | `rtl-to-gds-counter-packaged.json` `f3928c5c136b89fb` |
| First-chip journey in the window | **17 pass**, 3 notes: Counter created, Verilator simulation and waveform, RTL to GDS in 1 min 11 s with eleven stages, three separate answers and tool versions, the real GDS (31 layers, drawn, zoom works). The **first attempt stopped after 59 s** with a reset connection in the script's own client (section 5); the repeat passed | `journey3/…json` `a51ed4e7ad105fd3`; first attempt `journey/…json` `93daf7337b44a332` |
| Reopen in a new window after a restart | **13 pass**: the same run, stages, outcomes and GDS checksum, and no job started | `reopen3/…json` `c0cb5873478afa10` |
| **The demo sequence: Open evidence** (`scripts/smoke-installed-evidence.mjs`) | **65 pass, 0 fail**, 1 note, 0 console errors, 0 failed requests, 303 s, real builds. The Counter is created in the window; RTL to GDS from the pipeline panel passes (75 s); the clock is set to 1 ns in the constraints and the settings; the same run fails (75 s) in Timing & power analysis. **Open evidence from Problems, from Run review and from the failed stage** each opens `55-openroad-stapostpnr/max_ss_100C_1v60/max.rpt` of that run with **line 43, `-2.787961 slack (VIOLATED)`, highlighted and in view**, under a header that names the saved run, the stage (`Checker.SetupViolations`), quotes LibreLane's message and shows the constraint (`create_clock -name clk -period 1 [get_ports clk]`, `counter.sdc` line 7). Around each click the list of jobs, every file of the saved runs (2,105) and the processes the service started did **not change**; only the stage that failed carries the action. The service is then stopped and started again and a new window opened: the same answer, the same line 43, nothing started. The clock is put back, the successful build runs from the panel (80 s), its layout opens (31 layers, 46,506 colours, the run's own `counter.gds`), and the failed run still gives its evidence | folder evidence-demo-2, file evidence-demo.json `0efdd13dc7c90d95`, and five screenshots |
| The same, first run | 61 pass, 1 fail: the layer list had no height because the viewer sat in a 160 px wide tile left by the crowd of tiles in that window (section 5). The script now opens a window of its own for the layout; the repeat above passed | folder evidence-demo, file evidence-demo.json `bb3685a182d3b337` |
| An alpha-made project in the final service (`step6_alpha_in_beta.py`) | **30 of 31**. The miss is the file count (910 against the 909 of the manifest): the folder holds the **known** waveform cache `counter.view.vcd` that an earlier UI session wrote. The 909 original files were hashed again and are **identical**, none missing | `upgrade-safety-api.json` `41246abc4df197fb` |

The unchanged parts of the first build's verification (the owner's own install, use and uninstall, class A; the upgrade from 0.4.0-alpha.5
that kept both state files byte-identical; section 5 to 8 of [BETA_VERIFICATION.md](BETA_VERIFICATION.md)) are **carried, not repeated**:
the shell's source and the service's project, run-record, readiness and upgrade code did not change.

### 10.4 Not run, and why

| Not run | Why | Who can |
| --- | --- | --- |
| An upgrade over an installed alpha or beta **by this installer**, the uninstall, and the `uninstall.exe` fix | The one install of section 10.6 was a fresh per-user install; nothing was installed over it and the owner has not asked for an uninstall | the owner |
| A build started from the installed app's window with this build, and the owner's own project in it | the real-window checks of section 10.6 read saved runs; the builds themselves ran in the unpacked service (section 10.3) | the owner, or a repeat |
| A clean machine: Runtime setup from zero (WSL, the private distribution, tools and PDK, a restart of Windows and the manual resume, a proxy, a full disk, virtualization off), a PC without WSL, a second Windows user, SmartScreen and Defender on a downloaded unsigned installer | no clean machine exists (Windows 11 Home has no Hyper-V host) | a VM host, or a tester |
| The hosted workflow on this commit (a class H result) | it needs a push, which is not authorised | the owner |
| Signing | no certificate or provider account; keys stay in release infrastructure | the owner |
| Counsel's review of the 14 copyleft decisions; the terms of Graphviz 16.0.0 inside the web interface (question 11) | no lawyer has read them | the owner |
| The PyInstaller source file and a copy of pthreads-win32 2.9.1 for the source offer | the tool cannot download the first and nobody holds the second; the offer gives both on request | the owner |
| Independent testers | none recruited | the owner |

### 10.5 Reproduce the unpacked-installer checks

```powershell
& "C:\Program Files\7-Zip\7z.exe" x NanoMuck_0.5.0-beta.1_x64-setup.exe -o<new empty folder> -y     # unpacks; installs nothing
# the service, on a spare port, with its own profile (this process only):
$env:LOCALAPPDATA = "<temp profile>"; $env:NANOMUCK_SETTINGS_DIR = "<temp profile>\settings"
Start-Process <folder>\nanomuckd.exe -ArgumentList '--port','8871' -WindowStyle Hidden
node scripts/smoke-installed-gui.mjs --mode first-screen --url http://127.0.0.1:8871 --expect-version 0.5.0-beta.1 --out <dir>
.venv\Scripts\python.exe scripts\verify_rtl_to_gds.py --daemon-exe <folder>\nanomuckd.exe --profile <empty folder> --workdir <new folder> --port 8842 --evidence <file>
node scripts/smoke-installed-evidence.mjs --daemon-exe <folder>\nanomuckd.exe --profile <empty folder> --project-parent <short folder> --out <dir> --expect-version 0.5.0-beta.1 --expect-revision fb2f85d
```

### 10.6 Installed on the development PC, and its real window (after the cut)

On 2026-11-24 at 12:36, with the owner's yes in chat ("Yes, install it"), the installer was run once on the development PC (`/S`, per user,
no administrator) and the installed app was driven through its real window over the DevTools protocol (`scripts/smoke-installed-evidence.mjs`
in its desktop mode). **Class W: the installed desktop app, development PC, no clean machine, no independent tester.** The first-screen
check ran in the owner's own WebView2 profile and read only; the demo runs used throw-away WebView2 and settings folders, so the owner's
settings were not touched. Evidence: `C:\sbw\rc-evidence\real-window-fb2f85d`.

| Check | Result |
| --- | --- |
| Install | exit code 0 in 10 s; the uninstall entry reads 0.5.0-beta.1; the 24 files of the unpacked installer equal the installed files (SHA-256, each one); `runtime-setup.json` and `runtime-generation.json` byte-identical before and after (`39cd7bac...`, `6ccb8d3d...`); `NotSigned` |
| Shortcuts | a Start Menu shortcut directly under `Programs` and one on the Desktop; the two WSLg shortcuts in `Programs\NanoMuck` untouched: **the Start Menu fix works in a real install** |
| First screen, real window (`first-screen-2`) | title, badge 0.5.0-beta.1, status bar `nanomuckd 0.5.0-beta.1 · fb2f85d`, no "different builds" warning, connected, Runtime ready, no Setup banner, nothing clicked; console clean on the second look. The script's last step waited for a readiness dialog that the owner's saved layout shows as a docked panel: a script limit, not a product defect. The Updates section was not read |
| The demo path, real window (`demo-3`) | **61 pass, 0 fail**, 2 notes, 0 failed requests. **Open evidence from Problems, from Run review and from the failed stage** each opens `max.rpt` of the saved run with **line 43, `-2.787961 slack (VIOLATED)`, highlighted**, under the header (saved run, failing stage `Checker.SetupViolations`, LibreLane's message, `create_clock -name clk -period 1`); around each click the list of jobs (6) and every file of the saved runs (3,159) were unchanged and no tool process started. The app and its service were stopped and started again: the same answer and the same line 43. The successful run's own `counter.gds` opens (31 layers, 35,640 colours) |
| The same, earlier runs | `demo` 44 pass, 2 fail and `demo-2` 51 pass, 1 fail: script timing, not the product (the run list of the pipeline panel appears after the runs have loaded, and the layout viewer's layer list had no height in a small tile); the script now waits and maximizes |
| Console | 2 distinct messages per launch: the blocked `http://ipc.localhost/update_support` call (section 5) |
| Default window size | 1280 x 800: the layout viewer sat in a 324 x 242 px tile with a layer list of no height until the tile was **maximized** (Windows, then Maximize) |

The script's original headless mode was re-run on the unpacked service after the changes of this section: **61 pass, 0 fail**. A first
re-run had failed 2 checks on a connection reset in the script's own client right after the service restart; the script now repeats a GET
that fails at the network level.

The app is **left installed** (per user) and not running. Not repeated here: a build started from this window, the Updates screen, the
uninstall.
