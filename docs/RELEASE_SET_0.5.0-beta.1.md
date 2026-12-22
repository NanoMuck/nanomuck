# What is in 0.5.0-beta.1, and what is not

Written 2026-11-24 for the first Windows release, an **unsigned beta** (the owner's decision of the same day).
The release notes say what users get ([RELEASE_NOTES.md](RELEASE_NOTES.md)); this file says how the set of files
was chosen, what was left out and why, and what the cut changed. Nothing here was pushed, tagged, signed or
published: that is the owner's step.

## How the set was chosen

* **Starting point.** The last commit (`02aed21`) plus a working tree of about 670 changed or new paths from
  several engineers and agents (the interface work of Codex, the milestone work and the long-term-support
  work of Claude, six agents of a second wave). Every path was classified one by one.
* **Rule.** A path is **in** when it is complete and passes its tests in a *clean checkout of the branch*
  (checked out from git, no untracked files, only the heavy caches linked). It is **out** when it is
  unfinished roadmap work, an agent's private scratch, or live output. Nothing in the set is a feature
  without a passing test; a file that failed its tests or did not typecheck stayed out.
* **How the commit was made.** With git plumbing and a temporary index, on a new branch (`release/windows-beta`):
  the working tree, its index and `main` were not touched, so every left-out file is still where its author
  left it, ready for a later commit when it is finished.

## Left out, and why

Counts are the paths of the working tree at the cut (modified and new alike). The two files of the first row
are *in* the commit with their **committed content**: only their new hunks are left out.

| Paths | Files | Why they are out |
| --- | --- | --- |
| `app/src/components/MicrofabricationPanel.tsx`, `app/src/components/MicrofabricationDesigner.tsx` (new hunks only) | 2 | Their new hunks wire the heater, nanowire, measurement and process-editor screens below into the microfabrication workspace. The workspace stays as committed |
| `app/src/components/{HeaterPanel,FieldViewer,NanowirePanel}*`, `app/src/ide/heater*`, `app/src/api/femClient.ts`, `app/src/components/heater.css`, `app/e2e/heater.spec.ts` | 11 | Heater, field and nanowire screens: they need the unfinished solver and the nanowire router, which is not wired into the service. One heater test also failed under load |
| `app/src/components/{MeasurementsPanel,ProcessEditor}*`, `MicrofabCharts.tsx`, `MicrofabricationDesigner.test.tsx`, `microfabData.css`, `app/src/ide/microfabData*`, `app/src/api/microfabClient.ts`, `app/e2e/microfab-data.spec.ts` | 12 | The measurement and structured process-editor screens are only reachable through the workspace above, and their browser tests also exercise the nanowire router. Their *services* are in (see below) |
| `daemon/nanomuckd/microfab_fem/**`, `microfab_fem_api.py`, `runtime/fem/`, `scripts/setup-fem-env.*`, `tests/daemon/test_microfab_fem*.py`, `docs/THIN_FILM_HEATER.md` | 13 | The microheater finite-element solver: unfinished (its isolated solver environment was never completed) |
| `daemon/nanomuckd/microfab_nano.py`, `microfab_nano_api.py`, `tests/daemon/test_microfab_nano.py`, `docs/NANOWIRE_STUDY.md` | 4 | The nanowire study: its tests import the unfinished solver package, and its router is not wired |
| `examples/neuromorphic/**`, `tests/daemon/test_neuromorphic_analog.py`, `docs/NEUROMORPHIC.md` | 5 | The analog LIF example: unfinished, not registered as a template, 22 of its tests failed |
| `app/src/learning/course/**` | 31 | The NAND course foundation (judges, mutation tooling, evidence v2): unfinished; the typecheck is red in it |
| `app/src/learning/run/**` | 24 | The sandboxed runner for learner code: unfinished; 22 of its tests failed |
| `app/src/learning/vm/**` | 15 | The stack VM, translator and OS of the course: unfinished |
| `app/src/learning/jack/**` | 29 | The Jack compiler: unfinished |
| `app/src/learning/golden/**` | 12 | The independent golden check of the course engines: unfinished |
| The folders `course`, `vm` and `jack` of the test solutions for the labs | 29 | Fixtures of the unfinished course, VM and Jack work |
| `examples/pwm-analog-chip/layout/combined/*.json` | 8 | Live PVT matrix state (modified and new files alike): never committed |
| `app/zz-ide-agent.playwright.config.ts`, `app/e2e/zz-ide-visual.spec.ts`, `test-results/`, `scripts/agent-briefs/**` | 15 | An agent's private scratch: a probe configuration, a visual probe, test output and workflow scripts |

**210 paths are out; the rest are in.** The nanowire, heater, neuromorphic and course work, and the measurement
screens, are roadmap items (see [SUPPORT_MATRIX.md](SUPPORT_MATRIX.md) for what exists today).

## In

* **The product as the owner's team built it**: the structured workspace of Codex (workflow navigation, status
  view, docking, results and run review), the digital, analog and design-suite work, and every tracked
  modification that passes.
* **Milestone 1**: the RTL to GDS pipeline record and the in-IDE layout viewer.
* **Milestone 3**: the quantised inference lab (service, screen, `examples/inference-mac` as it is in the tree).
* **The long-term-support work**: the trust boundary (`trust.py`), setup readiness, the toolchain manifest and
  project lock, the SBOM tools and `THIRD_PARTY`, `NOTICE`, the evidence scripts and records, and the documents.
* **The second wave**: the review fixes of milestones 1 and 3, the staged install engine and channels API
  (engine only: the real-runtime backend refuses to install), the app and service update system (settings and
  checks; the build carries a placeholder key and address, so it cannot look for updates), the per-launch
  access token and attach check behind a flag that is **off**, the repair plan, the redacted diagnostics bundle
  and copy-as-command, and the support documents with the evidence ledger.
* **Tested engines that no screen uses yet**: the gate-level HDL engine and the Hack machine of the NAND course
  (`app/src/learning/{hdl,machine}`) and the spike-raster viewer.
* **Services without a screen**: material property facts, measurement import and comparison, deterministic
  review packages of the microfabrication lab.

## What the cut changed in shared files

* **Version identity 0.5.0-beta.1** (`0.5.0b1` for Python) in `package.json`, `app/package.json`, both entries
  of `package-lock.json`, `pyproject.toml`, `src-tauri/Cargo.toml`, the `nanomuck` entry of
  `src-tauri/Cargo.lock`, `src-tauri/tauri.conf.json` and `daemon/nanomuckd/__init__.py`; and the human-facing
  statements (README, SECURITY.md table, ROADMAP, ARCHITECTURE, the support documents).
* **`vite` 8.3.0 to 8.3.8**, pinned exactly, because `npm audit --audit-level=high` failed on 8.3.0 (an advisory
  range of 8.3.0 to 8.3.2). The lock file moved `rolldown` 1.2.9 to 1.2.19 and its platform bindings,
  `postcss` 8.5.28 to 8.5.33, `nanoid` 3.3.19 to 3.3.20, `@oxc-project/types` 0.150.0 to 0.156.0 and
  added the WebAssembly fallback packages of `rolldown` (`@emnapi/*`, `@napi-rs/wasm-runtime`,
  `@tybys/wasm-util`, `tslib`). Two moderate and two low advisories remain (`vitest` 5.0.1 through
  `@vitest/mocker`, and `dompurify` through `monaco-editor`); they do not fail the gate.
* **The lab's step card** (`app/src/ide/inferenceLab.ts`) says which corners a setup slack is about, calls the
  area the instance area (with the standard-cell area when known) and shows a build marked accepted with no
  recorded check result as *review*; its tests changed with it.
* **Browser tests**: non-waiting counts became web-first assertions (`inference-lab.spec.ts`,
  `readiness.spec.ts`, `diagnostics.spec.ts`).
* **Documents**: the new vocabulary of the pipeline record and the lab summary (`RTL_TO_GDS.md`,
  `INFERENCE_LAB.md`), the release notes, the tester guide, this file, and notes where a document described a
  screen or a module that is out (`MICROFABRICATION.md`, `THIN_FILM_COUPONS.md`, `LOCAL_TRUST.md`,
  `THIRD_PARTY.md`).
* **The installer**: `windows-installer.yml` titles a tag that contains `beta` "NanoMuck *tag* — Windows
  beta (unsigned)" (alpha tags keep their title) and tells the smoke test where the application was installed;
  `smoke-installed.ps1` checks that the installed legal texts equal their sources;
  `src-tauri/tauri.conf.json` ships `NOTICE.txt`, `LICENSE.txt`, `THIRD_PARTY/SOURCE_OFFER.txt` and
  `THIRD_PARTY/licenses/` next to the application.

## Open at the cut

* **`examples/inference-mac/README.md`** quotes older Yosys estimate figures (6,643 generic cells, 3,674 for
  iCE40, 1,692 for xc7). The measured ones (6,642, 3,542, 1,746, and the LibreLane paragraph) are in
  [INFERENCE_LAB.md](INFERENCE_LAB.md). The corrected README exists but could not be applied by the cut (a
  permission rule denies edits under `examples/`).
* **Licences.** The source offer in `THIRD_PARTY/SOURCE_OFFER.txt` no longer has owner fields: it says that the
  source files travel with the installer as release files, and that anyone who did not get them can ask through
  the issue tracker. That is true only for a release published **with** those files, which
  `scripts/make-release-assets.ps1` collects into one folder. The installer built before this text was merged
  carries an earlier draft of the offer, so the candidate must be rebuilt from the final commit. Every decision
  about the bundled copyleft packages (the KLayout Python package, GPL-3.0-or-later, among them) is still waiting
  for counsel; the owner's list is section 8 of [THIRD_PARTY.md](THIRD_PARTY.md).
* **Nothing is signed**, no clean machine or independent tester has used the build, and the desktop shell code
  that is new in this release (the access token, the update commands, the updater plugin) has never created a
  window in a packaged app: the first installed-app smoke test decides whether it stays.
