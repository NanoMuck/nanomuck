# Support matrix

Date 2026-12-15, updated 2026-12-19. Source: version 0.6.0-beta.1, the beta for Windows. This is checklist item QUAL-2 (and INS-5) of the
[LTS release checklist](LTS_RELEASE_CHECKLIST.md). On 2026-12-15 the rows were compared with the code of 0.5.0-rc.1. On 2026-12-19 the rows about
process nodes, chip builds, circuits, layouts, samples and microfabrication were brought up to date with the runs of that day (one
developer PC, from source, without the window; [what was run on each process](PDKS.md#evidence)). The other rows were not checked again. No
tool was run and no window was opened to write this page: the evidence is that of the records named in each row ([release notes](RELEASE_NOTES.md)).

> **Status.** A draft of what the first LTS release would support. **No row is a promise today.** The
> maintenance policy that would back a promise is still a proposal
> ([MAINTENANCE_POLICY.md](MAINTENANCE_POLICY.md)), no LTS release exists, nothing is signed, and no
> clean-machine (class C) or independent-tester (class I) evidence has been recorded for any row.
> Where a row says *supported* it names the level the LTS would promise once the missing evidence
> exists. Anything that could not be read in the repository is marked *not yet verified*.

## 1. How to read it

| Level | What it means |
| --- | --- |
| **Supported** | An LTS gate in the [checklist](LTS_RELEASE_CHECKLIST.md) or a policy in this folder covers it, and the evidence that gate asks for exists (today that is source evidence, class S, only). A defect found in it would be fixed under the maintenance policy once that policy is accepted. |
| **Supported (target)** | The same, but the gate also asks for clean-machine or independent evidence (class C or I), which **does not exist yet**. The first LTS could not promise this row today. |
| **Preview** | Works from source with real tools and has recorded evidence, but no LTS gate covers it. It may change between releases; fixes are best effort. |
| **Exploratory** | Learning or research material. Results are not checked against a foundry or a lab. No promise of any kind. |
| **Planned** | Not built, or not packaged. A checklist item names the work. |
| **Unsupported** | Not evaluated, or known not to work. Do not expect help. |

The evidence classes are those of the checklist ([section 0](LTS_RELEASE_CHECKLIST.md#0-how-to-read-this)).
The column named *Evidence class* says what has been **recorded**, never what is true everywhere.

| Class | Meaning | Allows saying |
| --- | --- | --- |
| **S** | Source: tests or verification scripts on a developer machine or CI from source | "Verified from source" |
| **H** | Hosted CI runner (carries developer tools; not a clean user machine) | "Passed on a hosted runner" |
| **C** | Clean machine or VM on a named image, no developer tools, unattended | "Clean-machine tested on that image" |
| **I** | An independent tester on their own machine | "Independently tested" |
| none | Nothing recorded | nothing |

The ledger of recorded results, by exact build, platform and toolchain, is
[evidence/ledger.json](evidence/ledger.json) (see [RELEASE_CANDIDATE_REVIEW.md](RELEASE_CANDIDATE_REVIEW.md)).
None of its entries is of class H, C or I. The newest is the Counter from simulation to layout on 2026-12-19, with the source of
0.5.0-rc.3. The newest of a packaged build is of a trial build of 0.5.0-rc.1, made from commit `24c9128` before the last corrections. There is none of a
built 0.5.0-rc.3 and none of 0.5.0-rc.4 or later. The other runs of 2026-12-19 are not in it. Some rows below also name a check that was made on the
developer PC with a packaged or installed build. That PC is not a clean machine, so such a check is written in the last
column and gives no class.

## 2. Operating systems and editions

The product's own PC check ([FIRST_RUN.md](user-guide/FIRST_RUN.md)) already says part of this to the user;
the *What the product says* column quotes it, with the line that says it.

**This candidate is for Windows only.** The Ubuntu row says what is planned for later: no Linux package exists.

| System | Level | Evidence class | What the product says | Missing for the level |
| --- | --- | --- | --- | --- |
| Windows 11 Home x64 | Supported (target) | S. The developer PC is Windows 11 Home Single Language, build 26300: all five readiness parts read Ready from source ([FIRST_RUN.md](user-guide/FIRST_RUN.md#what-has-and-has-not-been-checked)) | "Windows 11 on a 64-bit PC is the system this release is tested on." (`daemon/nanomuckd/readiness.py:1128`) | A fresh Home machine, unattended (INS-4); independent testers (QUAL-1) |
| Windows 11 Pro x64 | Supported (target) | none. No Pro machine has run anything. The hosted CI runner (class H, below) is not a Pro machine (GitHub's `windows-latest` is a Windows Server image: recalled, not verified here) | The same sentence is shown for Pro | A fresh Pro machine (INS-4); independent testers (QUAL-1) |
| Windows 11 Enterprise or Education x64 | Unsupported | none | The same sentence is shown: the PC check only singles out Windows Server. That wording is broader than the evidence | Not evaluated. Adding them needs their own evidence |
| Windows 10 22H2 x64 | Planned | none | "Windows 10 is not a tested system for this release; Windows 11 is." (`daemon/nanomuckd/readiness.py:1124`). It adds that WSL2 itself runs there | A fresh Windows 10 22H2 machine (INS-4). **Check with Microsoft before promoting this row**: Windows 10 was announced to reach end of support on 14 October 2025 (recalled, not verified here), and supporting an operating system whose vendor no longer patches it is an owner decision |
| Windows 10 before version 2004 (build 19041) | Unsupported | none | Blocked: "WSL's installer needs Windows 10 version 2004" (`daemon/nanomuckd/readiness.py:1108`) | Not planned |
| Windows on ARM64 | Unsupported | none | "built and tested for 64-bit Intel and AMD PCs (x64) only" (`daemon/nanomuckd/readiness.py:1114`) | Not planned |
| Windows Server | Unsupported | none | "Windows Server is not a tested system for this release." (`daemon/nanomuckd/readiness.py:1119`) | Not planned |
| Ubuntu 24.04 LTS x64 | Planned | none for the product. The repository's CI builds and tests the daemon on Ubuntu runners (`.github/workflows/ci.yml`); its results were not read for this document | Linux "runs from source with user-provided tools" ([README.md](../README.md#install)). `LinuxRuntime` runs tools found on `PATH` (`daemon/nanomuckd/runtime/linux.py`) | Later, by the owner's decision of 2026-12-15 (Windows first). Package, packaged daemon, native provisioning, WebKitGTK tests, updates: items LIN-1 to LIN-6 |
| Other Linux (Ubuntu 22.04, Fedora, Debian and others) | Unsupported | none | not stated | Not planned for the first LTS |
| macOS | Unsupported | none | "not supported yet" ([README.md](../README.md#install)) | Not planned for the first LTS |
| WSL1, or WSL2 distributions other than the managed `NanoMuck` one | Unsupported | none | Setup creates its own distribution as WSL2; it never changes another one, nor the default WSL version of the PC ([RUNTIME_SETUP.md](user-guide/RUNTIME_SETUP.md)) | Not planned |

One hosted-runner result exists and is class H, for version 0.4.0-alpha.4 only: the installer was
installed silently on a hosted Windows runner, its daemon API and bundled UI were smoke-tested, and
uninstall kept the project folders. It is recorded in
[ALPHA_COMPLETION_STATUS.md](ALPHA_COMPLETION_STATUS.md). On 2026-11-24 the GitHub API (read-only) confirmed
that the run named there (38407702648) finished with `success` on the commit of the tag, and that the
prerelease is published (not a draft); the run's own logs were not re-read for this document, and the result is
**not in the evidence ledger** (the ledger reads files under `docs/evidence`, and a CI run is not one). That runner
has no WSL and runs no EDA tool, and its image is not a clean user machine.

## 3. Hardware and environment

Every number below is either a threshold in the product's PC check or a measurement, and the
*Derived from* column says which. None was measured on a clean machine.

| Need | Minimum | Recommended | Derived from | Evidence class |
| --- | --- | --- | --- | --- |
| Processor | x64 (Intel or AMD). No speed or core count | not stated | The PC check singles out the processor type only (`daemon/nanomuckd/readiness.py:1114`). The builds that were timed ran on one machine with 24 threads: an earlier form of the Counter in about 62 s, today's Counter in 208 s, the microcontroller tile in 1,114 s with other runs beside it, the RISC-V die in about 8.5 h ([RTL_TO_GDS.md](RTL_TO_GDS.md), [RISC-V tutorial](../examples/riscv-ooo/README.md)). *Not yet verified* on any smaller processor | S (one machine) |
| Hardware virtualization | on (Intel VT-x or AMD SVM) | on | WSL2 cannot start without it; the PC check blocks when it is off and no hypervisor runs (`daemon/nanomuckd/readiness.py:1164`). A blocked check does not forbid setup: the person can tick **Install anyway** | S (logic tested against fakes; read on one PC) |
| Free disk for the Linux environment | 20 GB on a local NTFS drive, and 5 GB besides that on the drive of Windows (2 GB when WSL is there already). One drive for both: 25 GB | 40 GB | The managed distribution's virtual disk measured 16.2 GB (installability audit) and 17.6 GB (read again on 2026-11-23), rounded up. The peak while setup downloads was **never measured**, so 20 GB can still run out. The RISC-V tutorial asks for about 20 GB more (`daemon/nanomuckd/readiness.py:108-129`, `daemon/nanomuckd/runtime/drives.py:28`, [FIRST_RUN.md](user-guide/FIRST_RUN.md#how-much-disk-space-is-enough)) | S (one machine) |
| Memory | no hard minimum. 8 GB available to WSL for the large tutorial design | 16 GB installed with the default WSL setting | WSL gets half the installed memory unless `.wslconfig` says otherwise; the PC check warns below 8 GB (`daemon/nanomuckd/readiness.py:132`, `:1288`). The Counter was built with 7.6 GB visible to WSL on a 15.4 GB PC (installability audit). *Not yet verified* below that | S (one machine) |
| Screen | a window of 820 x 600 pixels | 1280 x 800 | The shell's minimum window size and default (`src-tauri/tauri.conf.json:16-19`). The start screen was not checked below about 800 pixels wide ([FIRST_RUN.md](user-guide/FIRST_RUN.md#what-has-and-has-not-been-checked)) | S |
| Where the Linux disk goes | a local NTFS folder, empty, path of at most 200 characters, not a drive root and not on a network drive. A removable drive gives a warning | the folder that Runtime Setup fills in: `%LOCALAPPDATA%\NanoMuck-Linux`, or a short folder on a drive with more room. It is outside the folder of the app | The PC check's rules (`daemon/nanomuckd/readiness.py:131`, `:1181`, `:1185`, `:1190`, `:1197`, `:1209`, `:1213`) | S |
| Where projects go | a path under 260 characters including every file the build adds | the folder that is filled in: `NanoMuck` in your home folder, made with the first project. When a path gets too long, a short folder such as `C:\chips` | Project creation refuses 260 or more characters (`daemon/nanomuckd/projects/service.py:240-247`); builds add depth ([ALPHA_RELEASE_CHECKLIST.md](ALPHA_RELEASE_CHECKLIST.md)) | S |
| Network | internet access during setup, and afterwards too. The download size of setup was never recorded | not stated | Setup downloads Ubuntu, packages, the Nix toolchain and the PDK; the hosts are listed in [FIRST_RUN.md](user-guide/FIRST_RUN.md#proxies-and-restricted-networks). After setup most tools still start through Nix, which can download small things: about 30 MB in the one run that was measured ([RUNTIME_SETUP.md](user-guide/RUNTIME_SETUP.md#the-internet-after-setup)). **What a run does without internet was not measured.** Not tested behind a proxy | none |
| Permissions | Windows administrator approval once, if WSL is not turned on yet; a restart may follow. When another account approves, setup stops and changes nothing, because the Linux environment belongs to one account | not stated | `runtime/windows/setup-wsl.ps1:176-199`, `:234-238` | S (tested with stand-ins for Windows and WSL) |
| Installer | a download of about 53 MB, about 65 MB installed (per user, no administrator). Those are the sizes of 0.5.0-beta.5; the size of this release is in the manifest beside its installer | not stated | 1 MB is a million bytes here. The installers of 0.5.0-beta.1 to 0.5.0-beta.5 are 52,751,987 to 53,335,174 bytes; the installed files of 0.5.0-beta.5 on the developer PC add up to 64.9 million bytes. Windows lists them as 63,358 KB, because it counts 1,024 bytes as one KB. The published 0.4.0-alpha.4 installer is 46,558,662 bytes (the release's asset list, read with the GitHub API on 2026-11-24). `installMode` is `currentUser` (`src-tauri/tauri.conf.json:46`) | S |
| WebView2 | present, or Internet access during the installation: the installer looks for it and, when it is missing, downloads it from Microsoft | not stated | `webviewInstallMode` is `downloadBootstrapper` (`src-tauri/tauri.conf.json:44`). That was Tauri's default all along; it is written down since 2026-12-15. The installer stops when the download fails. WebView2 was present on the developer PC (version 157, installability audit), so this path was never taken: *not yet verified* on a PC without it (checklist item INS-10) | none |
| Time to a ready toolchain | about 6 minutes from a PC that already had WSL turned on | not stated | One run on one PC, from file timestamps ([FIRST_RUN.md](user-guide/FIRST_RUN.md#what-you-need)). A first install, or one that needs a restart, takes longer | S (n=1) |

## 4. What setup changes on the PC

Nothing of this is new, but a support document should say it in one place.

* WSL is turned on if it is not (administrator approval, possibly a restart) and updated, and a private Ubuntu 24.04
  called `NanoMuck` is created as WSL2 in the folder you chose. The default WSL version of the PC is not changed,
  and another distribution is never changed or removed ([RUNTIME_SETUP.md](user-guide/RUNTIME_SETUP.md)).
* Inside that distribution: an 8 GB swap file, a systemd out-of-memory policy, the user `siliconbench`
  with **passwordless sudo**, the Nix package manager and the tool sources under `/opt/siliconbench`
  (`runtime/windows/provision-eda.sh`). WSL mounts the Windows drives, so jobs are **not contained**: the code of a project
  can read and change your Windows files. Before anything of a project runs that this version did not make here from a
  template, NanoMuck asks once for each folder (section 6). Say yes only to a project from somebody you trust
  ([SECURITY.md](../SECURITY.md)). Narrowing this is item SEC-3.
* After setup, starting a tool can add small downloads to the Nix store of that distribution
  ([the internet after setup](user-guide/RUNTIME_SETUP.md#the-internet-after-setup)).
* The installer puts the app under `%LOCALAPPDATA%\NanoMuck` for the current user; uninstalling it
  keeps your projects, their run history, the `NanoMuck` distribution and its tools
  ([RELEASE_NOTES.md](RELEASE_NOTES.md)). Details of what to back up are in
  [ROLLBACK_AND_RECOVERY.md](ROLLBACK_AND_RECOVERY.md).

## 5. The pinned toolchain and the PDKs

The toolchain bundle is described in [TOOLCHAIN_PINNING.md](TOOLCHAIN_PINNING.md). The candidate is
`runtime/toolchains/lts-candidate.json`: id `lts-2026.1-candidate`, status **candidate** (valid and linked
to evidence; **nobody has promoted it**), made by `scripts/make-toolchain-manifest.py` from the managed
runtime of the developer PC, base `Ubuntu-24.04`, runtime layout generation 1. Its only evidence is
`docs/evidence/rtl-to-gds-counter.json`, class S.

| Tool | Version | Immutable pin (what makes it exact) | Prints its own revision | Evidence class |
| --- | --- | --- | --- | --- |
| LibreLane | 3.0.14 | commit `f24e0ea5db22...` (the tag `3.0.14` can move; the commit cannot) | yes | S: the version line printed in the ledger entry `rtl-to-gds-counter` |
| Yosys | 0.62 | the LibreLane commit's flake lock; revision `7326bb7d6641` | yes | S: the same entry |
| OpenROAD | `dcf36133a369...` | the LibreLane commit's flake lock | yes | S: the same entry |
| KLayout | 0.30.7 | the LibreLane commit's flake lock | no | S: the same entry |
| Magic | 8.3.623 | the LibreLane commit's flake lock | no | S: the same entry |
| Netgen | 1.5.316 | the LibreLane commit's flake lock | no | S: the same entry |
| Verilator | 5.020 (Ubuntu package 5.020-1) | SHA-256 of the `.deb` the archive served, `bb74ca8c32c7...` | no | S: the same entry |

| PDK | Pinned revision | Status in `daemon/nanomuckd/pdks.py` | In the LTS candidate bundle | Evidence class |
| --- | --- | --- | --- | --- |
| `sky130A` (SkyWater SKY130) | `8afc8346a57f` (full `8afc8346a57fe1ab7934ba5a6056ea8b43078e71`) | verified, every domain | yes, with the Counter evidence | S: the ledger entry `rtl-to-gds-counter` |
| `gf180mcuD` (GF180MCU, variant D) | `54435919abff` (full `54435919abffb937387ec956209f9cf5fd2dfbee`) | verified (digital, analog); layout, mixed signal and chip assembly experimental | no; a download of 583 MB | S: [PDKS.md](PDKS.md#evidence); not in the ledger |
| `ihp-sg13g2` (IHP SG13G2) | `c4b8b4e5e7a0` (full `c4b8b4e5e7a05f375cca3815d51b3a37721fbf5c`) | verified (digital, analog); layout and mixed signal experimental; chip assembly unsupported | no; a download of 407 MB | S: [PDKS.md](PDKS.md#evidence); not in the ledger |
| `ihp-sg13cmos5l` (IHP SG13CMOS5L) | `e73adb404573` (full `e73adb4045731ddec21634146d536380057f6a26`), with its own LibreLane 3.1.0rc1 (`ad205bb27222`) | experimental: digital verified; circuits and layout experimental; mixed signal and chip assembly unsupported | no; the first build downloads it | S: [TINYTAPEOUT.md](TINYTAPEOUT.md#reference-result-ihp), [PDKS.md](PDKS.md#evidence); not in the ledger |
| `asap7` (predictive, learning only) | none for the PDK; the ORFS flow is pinned at `a0baaef` | learning: no foundry makes it | no | S: [PDKS.md](PDKS.md); not in the ledger |

What the bundle does **not** pin, so a second machine provisioned later can differ (all listed in
[TOOLCHAIN_PINNING.md](TOOLCHAIN_PINNING.md#the-candidate-and-what-could-not-be-read)):

* the Nix installer is fetched live and unhashed, and Ubuntu's packages are not pinned. Setup compares the commit of
  LibreLane with the recorded one and stops when it differs. Verilator comes from Ubuntu: setup only warns when it is not
  5.020 (checklist item INS-6);
* no Nix store path is recorded: the closure follows from the flake lock;
* Xschem, ngspice, CACE (pinned to commit `d71c8da5f8d8` in the provisioning script), Icarus Verilog and the
  display bridge are provisioned by the same script but are not part of the bundle, so no evidence covers
  their versions. Setup can end without Xschem, ngspice and CACE: it then says that digital design is ready and that
  analog projects will not run yet.

The bundle manifest is inside the installers: the services of the unpacked 0.5.0-beta.2 and 0.5.0-beta.3 listed one manifest
and none that was invalid, on the developer PC (release reviews of [0.5.0-beta.2](RELEASE_CANDIDATE_REVIEW_0.5.0-beta.2.md)
and [0.5.0-beta.3](RELEASE_CANDIDATE_REVIEW_0.5.0-beta.3.md)). The published 0.4.0-alpha.4 was made before that: it knows no bundle.

## 6. Features by support level

*Level* is what the LTS would promise. *Evidence class* is what exists. A feature marked **Supported** or
**Supported (target)** is covered by an acceptance test in the checklist or by a policy in this folder; the others
are not.

| Feature | Level | Evidence class | Evidence and limits |
| --- | --- | --- | --- |
| Truthful readiness: app, service, runtime, tools and PDK shown separately | Supported (target) | S | Checklist INS-1, `tests/daemon/test_readiness.py` and browser tests on real services; the real service read all five parts Ready on the developer PC. After a restart that setup asked for, Runtime Setup opens once by itself, or is offered in a message when the person is typing or has a dialog open; a person still chooses **Resume setup**. Not built: a step-by-step wizard. Clean-machine cases (reboot, virtualization off, proxy, full disk) are not checked ([FIRST_RUN.md](user-guide/FIRST_RUN.md)) |
| Managed WSL2 runtime setup | Supported (target) | S | Two scripts (`runtime/windows/setup-wsl.ps1`, `runtime/windows/provision-eda.sh`). They go on after a stop, do not ask for the same restart again when WSL still fails after it (Windows can still need another one), and name the step that failed and a probable cause. **The changed scripts ran only against stand-ins for WSL and Linux**, and no setup from zero is recorded with any 0.5.0 build. A proxy and a full disk were not tested. The toolchain is only partly pinned (section 5) |
| Windows installer (NSIS, per user, unsigned) | Supported (target) | S, H | Class H for 0.4.0-alpha.4 (section 2). 0.5.0-beta.1 to 0.5.0-beta.5 were built and installed on the developer PC, each later one over the one before, which is not a clean machine (class C has no record). All of them are `NotSigned`. Signing (INS-2) is open, so Windows will warn about the publisher, and Smart App Control can refuse the file. The installer asks you to close an open NanoMuck window and asks before it stops the service. The question about the window and the way back to an older version were never tried with a built installer. A missing WebView2 is downloaded by the installer; that was never tried (INS-10). Steps for a stranger: [INSTALL.md](user-guide/INSTALL.md) |
| Project create, open, edit, save, and the format of the project file | Supported | S | Schema `schemas/project.schema.json`, tests `tests/daemon/test_projects.py` and `tests/daemon/test_release_compat.py` (18 descriptors written by an earlier release still open). 0.5.0-rc.4 offers 20 samples and no longer offers 16 older ones; a project that was made from one of those stays an ordinary project. Policy: [PROJECT_FORMAT_AND_UPGRADE_POLICY.md](PROJECT_FORMAT_AND_UPGRADE_POLICY.md) |
| Toolchain bundles and the project lock (`nanomuck.lock.json`) | Supported (target) | S | [TOOLCHAIN_PINNING.md](TOOLCHAIN_PINNING.md): one installed bundle. The service compares a project's lock with the installed tools before a run and refuses a difference. A new SKY130A project gets a lock only when the service has just read the installed tools. **File → Share project…** records the versions of an existing project when you click **Record them now**. A refused ASIC build opens a dialog with the choices; the pipeline panel and the build experiments still show the refusal as text. A simulation is not compared with the lock. Adding, updating or restoring another bundle exists as an engine that was tested against a stand-in; the real runtime cannot do it (TC-3, TC-4) |
| Local trust boundary (Host and Origin guard on every route) | Supported | S | `tests/daemon/test_trust_boundary.py` enumerates every route. By default **not a defence against another local user**: a per-launch access token (SEC-2, SEC-4) is built behind a flag that is off, and nothing of it ran in a packaged app ([LOCAL_TRUST.md](LOCAL_TRUST.md)) |
| One question before a project's code runs | Supported | S | Checklist SEC-5, `tests/daemon/test_project_trust.py`. A project that this version did not make here from a template runs nothing until the person says yes, once for each folder. That includes the person's own projects from an older version, an imported RTL folder and a copied or moved project ([Trusting a project](user-guide/WORKSPACE.md#trusting-a-project)). A terminal that the person opens is their own shell and does not ask. **This is consent, not a sandbox:** after the yes the code has your rights and can change your Windows files ([SECURITY.md](../SECURITY.md)). Tested from source with stand-ins for the tools; not yet seen in the desktop window |
| Simulation of RTL (Verilator, Icarus) and the waveform viewer | Supported (target) | S | The Counter simulation passes in the recorded run (ledger entry `rtl-to-gds-counter`); it is part of the FLOW-1 journey, which has no class C run. Icarus was run against the Counter in an earlier checkpoint ([ALPHA_COMPLETION_STATUS.md](ALPHA_COMPLETION_STATUS.md)). The viewer was rebuilt in 0.5.0-beta.2 and read saved runs in the window of later betas; the trial build of 0.5.0-rc.1 simulated the Counter on the developer PC. On 2026-12-19 the eight digital samples passed there from source, in Verilator and in Icarus, the inference MAC in Verilator only; no simulation is recorded with a built 0.5.0-rc.3. Nobody has used the viewer with a screen reader |
| Digital RTL to GDSII, SKY130A, Counter example, with fail-closed build acceptance | Supported (target) | S | Ledger entry `rtl-to-gds-counter`: 24 of 24 checks, 2026-11-23, version 0.4.0-alpha.5, source evidence on one developer PC (FLOW-1, FLOW-3). With 0.5.0-beta.1 it also ran on that PC from the installed app and from the packaged service ([BETA_VERIFICATION.md](BETA_VERIFICATION.md)). On 2026-12-15 the packaged service of a trial build of 0.5.0-rc.1 passed the same 24 checks on that PC, without the interface (ledger entry `rtl-to-gds-counter-0.5.0-rc.1-trial`). On 2026-12-19 the Counter with its new reset and its own timing file was built there from source: accepted, 15 of 15 checks passed, and the same 24 checks passed with the source of 0.5.0-rc.3 (ledger entry `rtl-to-gds-counter-0.5.0-rc.3`). **No run with real tools is recorded for a built 0.5.0-rc.3, for a clean PC or for a second machine** (FLOW-4). A passing build is build acceptance, not foundry or shuttle acceptance |
| Diagnosing a failed run (the failing step named, the tool's own words quoted, what to try) | Supported (target) | S | The 1 ns clock failure in the Counter entries of the ledger names the step and quotes LibreLane; **Open evidence** opens the report at that line ([OPEN_EVIDENCE.md](user-guide/OPEN_EVIDENCE.md)). Five failed runs are walked through in a headless browser, each with one click from the Overview to its cause: a syntax error, a failing testbench, a clock that is too fast, a lint error and a tool that was killed (`app/e2e/first-journey.spec.ts`). Only the clock failure is a copy of a real run; the other records were written by a script. See [TROUBLESHOOTING.md](TROUBLESHOOTING.md) |
| Sharing a project: portable ZIP bundle with checksums, imported into a new folder | Supported (target) | S | The files that the project is known to need are ticked, the toolchain lock among them, and one that is missing or unticked is named in a warning. **The list cannot be complete** (a script can open a file whose name it puts together while it runs), so look at the other project files once. Every template was shared and imported again from source (`tests/daemon/test_declared_files.py`), and one of them in a headless browser too (`app/e2e/share.spec.ts`). Recorded runs never travel. The receiver is asked once before the project's code runs (SEC-5). **All of this was on one PC: reproduction on a second machine is untested (FLOW-4).** The rules are in [PROJECT_FORMAT_AND_UPGRADE_POLICY.md](PROJECT_FORMAT_AND_UPGRADE_POLICY.md#6-sharing-a-project-so-another-user-can-reproduce-it) |
| Earlier runs of a copied or moved project | Preview | S | Shown read-only and counted nowhere, since 0.5.0-beta.3 ([T-52](TROUBLESHOOTING.md#t-52-the-runs-of-a-copied-or-moved-project-do-not-count)). Also read in the window of two installed builds on the developer PC: the picture of a layout did not show in 0.5.0-beta.3, and every check passed in 0.5.0-beta.4 |
| Inference accelerator example (`inference-mac`) through the same journey | Preview | S | FLOW-2: 229 of 230 checks on 2026-11-23 with 0.4.0-alpha.5. The one failure was a sentence; it is corrected and the run was not repeated, so the ledger says failed. Since then the chip build of this sample is the small unit: on 2026-12-19 it was accepted from source, 15 of 15 checks passed. That was the build alone, not this journey |
| Tiny Tapeout (ttsky26d, ttgf26c, ttihp27a) and wafer.space (GF180MCU Run 3) local prechecks and exports | Preview | S | Documented in [TINYTAPEOUT.md](TINYTAPEOUT.md) and [WAFER_SPACE.md](WAFER_SPACE.md); not in the ledger. On 2026-12-19 three tiles for ttihp27a were built from source and accepted (counter, UART, RISC-V microcontroller), the microcontroller passed the official precheck, 10 of 10, and the exported repositories of all three passed their own checks on that PC. The deadlines of ttsky26d and ttgf26c have passed, so there is no sample for them in the New project list any more. Nothing was submitted. The shuttle's own acceptance is shown as a separate result and is never inferred |
| Circuits and layouts on SKY130A (Xschem, ngspice with limits on the curves, Monte Carlo, CACE, Magic, the foundry's rules in KLayout, Netgen) | Preview | S | The samples RC low-pass, SKY130 Op-Amp, PWM to Analog Lab and Sine DAC Lab ([ANALOG_WORKBENCH.md](user-guide/ANALOG_WORKBENCH.md)). On 2026-12-19 the curves of all four met their limits from source, and CACE passed for the first two. The layouts of the last three passed both rule sets and the comparison, and their extracted circuits met the same limits. The analog tools are outside the pinned bundle |
| GF180MCU-D, IHP SG13G2 and IHP SG13CMOS5L: chip builds, circuits, random variation, layout checks | Preview | S | What was run on each one, and what was not, is in [PDKS.md](PDKS.md#evidence): for circuits and layouts an inverter, single devices and a pair of transistors, no larger circuit. The resistor `rhigh` of SG13G2 reads 11 % too high in the pinned kit. Not in the ledger; not in the bundle |
| Embedded native tools (Xschem, Magic, KLayout, OpenROAD, GTKWave) in a Native tab | Preview | S | One embedded session at a time; unsaved native edits cannot be recovered; the packaged window needs a visual check. They start with the files of the project's own process since 0.5.0-rc.3; Magic was used with GF180MCU in its real window on 2026-12-22 ([PDKS.md](PDKS.md#evidence)); Xschem and KLayout with GF180MCU, and all three with the IHP kits, were tested with stand-ins and not yet seen in the real programs |
| Terminal in the runtime | Preview | S | `daemon/nanomuckd/terminals.py`; at most 8 terminals ([SECURITY.md](../SECURITY.md)) |
| Learn: NAND logic labs (single-bit combinational circuits) | Preview | S | Runs in the app without a runtime ([RELEASE_NOTES.md](RELEASE_NOTES.md)); not synthesis, not fabrication |
| Learn: the twelve-project NAND-to-computer course | Planned | none | Not in this release: the gate-level HDL engine and the Hack machine are in the source, tested and connected to no screen; the rest is unfinished ([what was left out of 0.5.0-beta.1](RELEASE_SET_0.5.0-beta.1.md)) |
| Mixed signal (PWM to Analog Lab, Sine DAC Lab), full-chip PVT sweep, power-on-reset study | Exploratory | S | One way only: the recorded edges of the digital run drive the circuit. Both samples met their limits on 2026-12-19. The sweep and the study belong to the example `pwm-analog-chip`, which is in the source and no longer in the New project list; the study records that the POR candidate fails its own reset-voltage spec at some corners ([POR.md](POR.md)) |
| RISC-V out-of-order tutorial (whole GF180 die) | Exploratory | S | One run of about 8.5 h on one machine ([riscv-ooo README](../examples/riscv-ooo/README.md)). The example is in the source and no longer in the New project list |
| ASAP7 learning flow | Exploratory | S | Predictive node, never accepted for fabrication ([PDKS.md](PDKS.md#asap7-learning-only)). The example is in the source and no longer in the New project list |
| Thin films, micro- and nanotechnology: resistor, coupon, and the workbench with calculators, process pictures, mask patterns, run cards and evaluation | Exploratory | S | `fabricationApproved` is always false; not a lab process ([MICROFABRICATION.md](MICROFABRICATION.md), [the workbench](mnt/README.md)). Textbook formulas with stated limits; the values in the four samples are for teaching, and the measurements in three of them are made up. No lab and no expert has checked them |
| Learn the IDE: 18 lessons in the window | Preview | S | Written from the source of the window; each name in a lesson is compared with the code that draws it (`app/src/learning/ideLessons.test.ts`). Nobody has gone through them yet to see where a beginner stops ([LEARNING.md](user-guide/LEARNING.md)) |
| Neuromorphic examples | Planned | none | Not in this release; only a viewer for spike data is in the source, and no screen uses it ([what was left out of 0.5.0-beta.1](RELEASE_SET_0.5.0-beta.1.md)) |
| Optional AI text review through an endpoint you provide | Exploratory | S | Sends only the files you select, to the endpoint you type; the key is kept in memory ([DESIGN_SUITE.md](user-guide/DESIGN_SUITE.md)) |
| Native Linux install and packages | Planned | none | LIN-1 to LIN-6, after the Windows candidate (the owner's decision of 2026-12-15) |
| App updates (a signed updater), rollback to the previous version, installing another toolchain bundle | Planned | none | Today an update is a new installer, and going back was never tried ([ROLLBACK_AND_RECOVERY.md](ROLLBACK_AND_RECOVERY.md)). An updater is in the app and **switched off**: `src-tauri/tauri.conf.json` holds a placeholder key and an `.invalid` address, so a build can neither look for an update nor verify one (UPD-1 to UPD-3, tested from source, [UPDATES.md](UPDATES.md)). Going back after a failed update is not built (UPD-4). Installing another bundle is an engine only (TC-3 to TC-5) |
| Repair plan and a redacted diagnostics bundle | Preview | S | Checklist INS-8, described in [TROUBLESHOOTING_TOOLS.md](user-guide/TROUBLESHOOTING_TOOLS.md): tested from source; the real service answered a plan and a preview on one PC, and no repair was run against a real stuck distribution |
| Help when the background service does not start | Preview | S | One dialog names the reason, the window goes on trying, and the service writes `%LOCALAPPDATA%\NanoMuck\logs\nanomuckd.log` ([LOCAL_TRUST.md](LOCAL_TRUST.md), section 12). The dialog has never been seen on a screen, and no installed app has written the log yet |
| Installation or work without internet | Unsupported | none | Setup needs the network. What a run does without it after setup was not measured ([RUNTIME_SETUP.md](user-guide/RUNTIME_SETUP.md#the-internet-after-setup)) |

## 7. Explicitly unsupported

* Any claim that a result is **tapeout-ready, certified, signed off or accepted by a foundry or shuttle**.
  A passing check means that one check passed on the recorded inputs ([ENGINEERING_CAPABILITY.md](ENGINEERING_CAPABILITY.md)).
* Running without hardware virtualization, on a network drive, on a removable drive, in a drive root, or
  in a path of 260 characters or more.
* A 32-bit or ARM64 PC, Windows Server, macOS, and every Linux other than Ubuntu 24.04 (which is only planned).
* VHDL, encrypted or vendor IP, a bitstream or board flow, and GPU acceleration ([FPGA_TO_ASIC.md](FPGA_TO_ASIC.md),
  [BUILD_PERFORMANCE.md](BUILD_PERFORMANCE.md)).
* Other versions of the pinned tools than the bundle's: a run is refused when the project's lock names other tools
  than the installed ones. The dialog of a refused ASIC build can allow **one** run with this PC's tools. Its result is
  recorded as custom and unverified ([TOOLCHAIN_PINNING.md](TOOLCHAIN_PINNING.md#7-custom-combinations)).
* Automatic update and installation from a store. New versions are on the release page of the project; you install them yourself
  ([INSTALL.md](user-guide/INSTALL.md)).
* Calling the installer or any build "signed", "clean-machine tested" or "independently tested". None of
  these is true today.

## 8. What moves a row up

| To claim | Needs | Checklist items |
| --- | --- | --- |
| A statement that a row was tested on a clean machine, naming the image (not claimable today) | Three consecutive unattended passes on that image, with the package SHA-256, the daemon health answer and the doctor output | INS-4, then the class C ledger entries |
| A statement that a row was tested by an independent tester (not claimable today) | Signed-off tester reports with build, platform, toolchain and test case, one with the tester's own design | QUAL-1 |
| A statement that the installer is signed (not claimable today) | An Authenticode signature that verifies, checked by CI | INS-2 |
| "Reproducible on a second machine" | A bundle exported on one machine and rerun on another with the same recorded versions | FLOW-4 |
| "Supported on Ubuntu 24.04" | The Linux packages and native provisioning, then the same journey on a clean Ubuntu | LIN-1 to LIN-6 |
| A promise of fixes for 12 months | The maintenance policy accepted and staffed by the owner | [MAINTENANCE_POLICY.md](MAINTENANCE_POLICY.md) |

## 9. Verify it yourself

```powershell
# the pinned toolchain and the evidence it links
.venv\Scripts\python.exe scripts\make-toolchain-manifest.py --check runtime\toolchains\lts-candidate.json
# the evidence ledger is current, valid and holds no local path
.venv\Scripts\python.exe scripts\evidence_ledger.py --check
# the PC check rules and the toolchain model, from source
.venv\Scripts\python.exe -m pytest tests\daemon\test_readiness.py tests\daemon\test_toolchains.py -q -p no:cacheprovider
```

The documents in this folder are checked by `tests/daemon/test_evidence_ledger.py`: every link resolves, every
`file:line` reference names a file and a line that exist, a message quoted beside a reference is still within a few
lines of it, the numbers and pins in this matrix equal the ones in the code and in the candidate manifest, and the
version statements agree with the build.
