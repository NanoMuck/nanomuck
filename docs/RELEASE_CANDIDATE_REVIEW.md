# Release candidate review of 0.5.0-rc.1

Date 2026-12-15. This page is for the owner, who decides about this candidate. It says what the candidate is, what was
checked and how, and what is open. The page belongs to item QUAL-4 of the [LTS release checklist](LTS_RELEASE_CHECKLIST.md), which
has the details of every item.

**0.5.0-rc.3 to 0.5.0-rc.9 and 0.6.0-beta.1 have no review of their own.** Compared with 0.5.0-rc.1 they have a new set of samples, Tiny Tapeout on IHP, circuits
and layouts on four chip processes, whole chips with pads, and lessons about the program itself ([release notes](RELEASE_NOTES.md),
[earlier versions](RELEASE_HISTORY.md)). 0.5.0-rc.2 was never handed out. This page describes 0.5.0-rc.1, and nothing on it is evidence for a later version.

> **Nothing is published, tagged, signed, announced or installed until the owner approves it in
> [section 9](#9-owner-decision-and-sign-off).** A green table, a passing test run or a message from an agent is not that
> approval. Signing keys and passwords stay out of this repository and out of this file.

The reviews of earlier builds are kept: [0.5.0-beta.3](RELEASE_CANDIDATE_REVIEW_0.5.0-beta.3.md),
[0.5.0-beta.2](RELEASE_CANDIDATE_REVIEW_0.5.0-beta.2.md) and [0.5.0-beta.1](RELEASE_CANDIDATE_REVIEW_0.5.0-beta.1.md). No review was filled for
0.5.0-beta.4 and 0.5.0-beta.5. Nothing in those pages is evidence for this candidate.

## 1. What this candidate is

| | |
| --- | --- |
| Version | 0.5.0-rc.1, for Windows 11 x64 only |
| Name | A release candidate. **It is not an LTS release.** Only the owner decides when a release gets that name |
| Source | 0.5.0-beta.5 (`65c4e45`), six merged changes (`c59a1c9`), the new version number (`24c9128`), and after that the corrections of a joint review and the documents. The test numbers of section 3 are of `c59a1c9` and do not cover what came later. Section 3 says what was corrected |
| Installer | Built from a later commit than the ones above. Its exact commit, its size and its SHA-256 are in the build manifest and in `SHA256SUMS.txt` beside the installer, not here |
| Signed | No. Nothing in the build signs, and there is no certificate |
| Replaces | 0.5.0-beta.5, the last build before it. Projects and saved runs keep their format |

The six changes. What they mean for a person who uses the app is in the [release history](RELEASE_HISTORY.md):

| Change | Items of the checklist |
| --- | --- |
| The background service: a log file, one dialog that says why it did not start, a window that goes on trying, and only the files that came with the service are used | INS-8, SEC-4 |
| The first setup of the Linux environment: a folder filled in, the checks of the PC, the current step, going on after a restart or a stop, a probable cause | INS-1, INS-6 |
| One question before the code of a project from somebody else runs | SEC-5 |
| Sharing a project with every file it needs, and choices when a build is refused because of other tool versions | FLOW-4, TC-2 |
| The first journey: a folder for projects, the layout after a build, guides under **Help**, a screen for a fault in the window, plainer words for failed runs | UX-1, UX-7, UX-8, FLOW-3 |
| Personal data removed from the source, a check that looks for it, and an install guide in the release folder | INS-3, INS-5 |

## 2. What the owner should know first

* **It is unsigned.** Windows warns about an unknown publisher, and Smart App Control can refuse the installer.
* **No clean PC and no outside tester has seen it.** Everything below comes from the development PC.
* **Two faults that are corrected here are still in 0.5.0-beta.5**, the installed build. **Apply constraints** and **Save analysis
  settings** could write an old copy of the project file over settings that were saved since. And a simulation that failed
  could go on reading as running, and then as passed.
* **The run with the real tools downloaded something, although it was meant to stop before that.** Section 3 has the details. No
  other run with the real tools was started, and before the next one the owner is asked first.
* **Every project that exists already asks once before its code runs**, also the owner's own. That is meant so: NanoMuck
  cannot tell an older project of the owner from one that somebody sent.
* **The personal data is out of the source, and nowhere else.** The history of the repository still holds it. So do the installers
  and release folders of 0.5.0-beta.1 to 0.5.0-beta.5: they must not be given to anybody. The check for personal data
  has not been run with the owner's private list of words.
* **The setup of the Linux environment changed a lot, and it ran only against stand-ins.** A real setup from zero downloads
  several gigabytes and was not tried.
* **The question about a project is consent, not a sandbox.** After the yes the code has the person's rights.

## 3. What was checked, and how

The classes are those of the [checklist](LTS_RELEASE_CHECKLIST.md#0-how-to-read-this).

| Class | What it means | What exists for this candidate |
| --- | --- | --- |
| S | Tests from source on a developer PC | The tests below, 2026-12-15, and those of the final commit (section 4) |
| H | A hosted CI runner | Nothing. The last record is of 0.4.0-alpha.4 |
| C | A clean PC or virtual machine | Nothing, for this build and for every earlier one |
| I | An independent tester | Nothing, for this build and for every earlier one |

**The tests of class S.** Except where a row says otherwise the source is `c59a1c9`. The commit after it, `24c9128`, changes
the version number and nothing else.

| Tests | Result |
| --- | --- |
| Service, `pytest`, the whole suite | 3327 passed, 101 skipped, **1 failed** |
| Interface, `vitest`, the whole suite | 3964 passed |
| Browser without a window, the whole suite | 222 passed, 7 skipped |
| Types of the interface | No errors, at `24c9128` |
| Desktop shell, `cargo test` | 53 passed, 1 ignored. The run is of `51683d4`; since then only the version number of the shell changed. The service file that lay beside it was probably the one of 0.5.0-beta.5; no test that ran starts it |
| Personal data in the source | 0 findings in 2224 files at `24c9128`, without the owner's private list of words |

**The one failure.** `tests/daemon/test_pipeline_hardening.py` gives the cancelling of a build two seconds. It took eleven while
other work ran on the PC. The file was run again alone at `24c9128`, and its 62 tests passed.

**Corrected after these numbers.** A joint review looked at the six changes together, as they work in one program. It found older
faults as well. These were corrected after `c59a1c9`:

* Settings in the project file that were written over: the first fault of section 2. The same protection now covers the Tiny
  Tapeout, wafer.space and chip planner dialogs.
* A run that had ended and still read as running or as passed: the second fault of section 2.
* A source file that another program or window had changed was written over by a save. NanoMuck now asks.
* The message of a failed run stands on its card, and **Open log** is offered for a simulation that recorded no waveform.
* Runtime Setup no longer opens over somebody who is typing after a restart.
* A damaged run record and a damaged ZIP are handled in more places. The diagnostics bundle recognises more forms of account names.
* Smaller ones are in the [release notes](RELEASE_NOTES.md) and in [section 5 of the checklist](LTS_RELEASE_CHECKLIST.md#5-done-in-this-pass).

**The numbers of the final commit** are not on this page, because the page is part of that commit. They are kept beside the release,
with the other records of the candidate (section 4).

**What the tests of class S do not show:**

* Windows, WSL, Linux and the chip tools are stand-ins in them. No real tool ran, and no desktop window was opened.
* Skipped tests prove nothing. Those that need the real Linux tools are among them.
* Each of the six changes was read and tested by a second agent before it was merged. The faults that had to go before the merge
  were corrected; some smaller ones are still there. Agents on the same PC are not independent testers.

**One run with the real tools, on a trial build.** On 2026-12-15 an installer was built from `24c9128` to try the build, and it was
unpacked. Its background service took the Counter example from Verilog to a GDSII on the development PC, with the real Linux tools:
simulation, layout on SKY130, results that were still there after a restart of the service, and a run that failed at a 1 ns clock and
named the step. 24 of 24 checks passed ([evidence](evidence/rtl-to-gds-counter-0.5.0-rc.1-trial.json)). It was a throwaway project and an
empty profile. What this run does not show:

* It is not the final candidate. The corrections above came after `24c9128`.
* It is the developer's PC, with a Linux environment that was set up long before.
* A script talked to the service. No interface and no window was open.
* After the failure the clock was not corrected and the build was not run again.

This run was allowed on the condition that it stops when a step wants to download something or change the Linux environment.
**It did download, and it did not stop.** That was noticed afterwards, when the environment was compared with its state before:
about 135 new entries in the store of the Nix package manager, about 30 MB. The Ubuntu packages, the PDK and the sources of
the tools were unchanged. The reason is how the app starts its tools, so it happens in normal use as well
([runtime setup](user-guide/RUNTIME_SETUP.md#the-internet-after-setup)). Nothing was removed again.

**Checks of earlier builds** count for those builds only. They are listed in
[section 5 of the checklist](LTS_RELEASE_CHECKLIST.md#5-done-in-this-pass): before the run above, the last recorded run of a real
tool was of 0.5.0-beta.1, and a script drove the real window of 0.5.0-beta.1 to 0.5.0-beta.5. The
[evidence ledger](evidence/ledger.json) has the trial run, and no entry for the final candidate.

## 4. Checks on the built candidate

This page was written before the installer was built, and it is part of what is built. The records of the checks on the built
candidate are therefore kept beside the release and not in this file, and so are the test numbers of the final commit. A check
without a record there was not done. Section 9 needs those records as well as this page.

## 5. What is open, and who can close it

The three groups are those of the [checklist](LTS_RELEASE_CHECKLIST.md#0-how-to-read-this), which names the open points of every item.

**Code** (work in the source, with tests):

* Going back by itself after a failed update (UPD-4). Until then the updater stays switched off.
* A narrower rule for `sudo` in the Linux environment, and a written threat model (SEC-3, SEC-6).
* A setup with pinned downloads (INS-6). Two PCs that are set up on different days can get different versions of some tools.
* **Remove runtime** in the app (INS-7).
* The refusal dialog in the pipeline panel and in the build experiments, and a comparison for simulations (TC-2).
* The hosted release workflow still makes the older SBOMs (INS-3).
* The gaps in part E of the checklist, such as a test for each of the 15 commonest faults (UX-8) and an accessibility check of the
  whole first run (UX-9).

**This PC** (a real run on the development PC):

* Planned for this candidate: the build, its release folder and the check for personal data in it, and the window of the
  unpacked candidate with throwaway settings.
* Only after another yes of the owner: the Counter example with the real tools on the final candidate, with a build that passes, one
  that fails at a 1 ns clock and one that passes after the fix. Such a run can download again (section 3).
* Not planned: a setup with the real WSL from zero, a real uninstall, the accelerator example (FLOW-2), and an installation over
  0.5.0-beta.5. Installing it is the owner's decision.

**Owner** (nobody else can supply it):

* A certificate (INS-2), and legal review of 14 licence decisions (INS-3).
* Clean Windows 11 PCs (INS-4), a second PC for a shared project (FLOW-4), and outside testers (QUAL-1).
* An address for security reports that somebody reads, and a reviewer from outside (SEC-6).
* Somebody who does the critical fixes for 12 months (QUAL-2), and a public place for the download (INS-5).

## 6. Go or no-go

State on 2026-12-15, from source. **No gate is met.** The gates and the full cells are in
[section 6 of the checklist](LTS_RELEASE_CHECKLIST.md#6-gono-go-table-filled-at-each-checkpoint).

| Gate | State |
| --- | --- |
| Signed installer, SBOM, checksums, notices (INS-2, INS-3) | Not met: unsigned, and no lawyer has read the licence files |
| Guided setup with truthful readiness proven on clean machines (INS-1, INS-4) | Not met: built, and tested with stand-ins only |
| Trust boundary closed (SEC-1..4) | Partly met from source. The code of a project is not contained, and another user of the PC can reach the service |
| Update system proven (UPD, TC-1..4, TC-8) | Not met: an update is a new installer, run by hand |
| Digital flow proven from the installed IDE (FLOW) | Not met: Counter passed with the real tools on a trial build of this candidate, on the development PC and without the interface. The final candidate, a clean PC and a second PC are missing |
| Independent testers (QUAL-1) | Not met: there are none |
| Linux (LIN) | Out of scope for this candidate by the owner's decision |

**Recommendation from this page alone:**

* **No-go** for an LTS release, for anything public, and for the words "signed", "clean-machine tested" or "independently
  tested". The checks on the built candidate cannot change that.
* **No-go** for giving it to other testers before its release folder has passed the check for personal data and the owner has
  tried it.
* **No recommendation yet** for a trial by the owner on the development PC. That depends on the records of section 4.

## 7. The owner's decisions

Decided on 2026-12-15:

| Decision | What follows |
| --- | --- |
| Windows first | Ubuntu comes later. Whether an LTS release can be for Windows alone is still open |
| The personal data is removed from the source | Done. The history of the repository and the older release folders are not decided |
| Real tools and a test window may be used on the development PC | For throwaway test projects only. The owner's own projects, installed app and settings are not touched. The condition was that a run stops when a step wants to download something or change the Linux environment. The one run so far broke that condition (section 3) |

Still to decide: the points 1 to 10, 12 and 14 to 18 in
[section 7 of the checklist](LTS_RELEASE_CHECKLIST.md#7-decisions-the-owner-must-make), the history of point 13, and for point 11 whether
another run with the real tools may download. These block the most: signing (1), a public place for the download (2), clean PCs (3), who
does the fixes (6), an address for security reports (7), and an LTS release for Windows alone (17).

## 8. If the owner approves

Nothing is published by this page. Each step below is the owner's own, or needs the owner's yes for that step:

1. Read the records beside the release (section 4). Compare the SHA-256 of the installer with `SHA256SUMS.txt`.
2. Fill section 9.
3. To try it on the development PC: save your files, let builds finish, close NanoMuck and run the installer. Do not use
   the silent option `/S`: it stops a running build without asking. [Rollback and recovery](ROLLBACK_AND_RECOVERY.md) says how to go
   back; going back was never tried.
4. To give it to somebody: pass on the whole release folder, never the installer alone. The source offer relies on that.
5. Tagging, pushing and publishing come last, and only if section 9 says so.

## 9. Owner decision and sign-off

Only the owner fills this section. Until it is filled, nothing is published, tagged, signed or announced.

| Field | Value |
| --- | --- |
| Candidate (version, commit, SHA-256 of the installer) | |
| Records of section 4 read | [ ] yes   [ ] no |
| Decision | [ ] try it on the development PC   [ ] give it to named testers   [ ] publish   [ ] none of these |
| Conditions or required changes | |
| Signed-off-by (name and role) | |
| Date | |

## 10. Repeat the checks

From the top folder of the repository, in PowerShell. These commands read and test. They install, sign and publish nothing.
Close NanoMuck first. The first lines give the tests an empty profile folder and the name of a Linux environment that does not
exist. The runs of section 3 had more protection: ports of their own, and a block on the port of the installed service and on the
commands `wsl` and `nix`. The commands below were not run in this exact form.

```powershell
$env:PLAYWRIGHT_BROWSERS_PATH = "$env:LOCALAPPDATA\ms-playwright"
$env:LOCALAPPDATA = "<an empty folder>"; $env:NANOMUCK_SETTINGS_DIR = "$env:LOCALAPPDATA\settings"
$env:NANOMUCK_WSL_DISTRO = "NanoMuck-e2e-not-installed"; $env:PYTHONPATH = "$PWD\daemon"
git status --porcelain                                                  # prints nothing for a release build
.venv\Scripts\python.exe -m pytest tests -q -p no:cacheprovider
cd app; npm run check; npx vitest run; npm run build; npx playwright test --workers=1; cd ..
cd src-tauri; cargo test --release --offline --locked; cd ..            # after a build
.venv\Scripts\python.exe scripts\personal_data_gate.py source
.venv\Scripts\python.exe scripts\personal_data_gate.py package <release folder>
Get-AuthenticodeSignature <installer>                                   # says NotSigned
```
