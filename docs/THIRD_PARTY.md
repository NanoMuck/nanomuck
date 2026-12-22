# Third-party components: what ships, what is provisioned, and the licence gate

Checklist item INS-3 ([LTS_RELEASE_CHECKLIST.md](LTS_RELEASE_CHECKLIST.md)). Written 2026-11-23, updated
2026-11-24 for the 0.5.0-beta.1 candidate (section 1.1 says what changed; section 8 is what the owner and
counsel still have to do before the release is public). 0.5.0-beta.2 adds, removes and updates no package
(`package-lock.json`, `src-tauri/Cargo.lock` and the Python dependencies differ from the beta.1 candidate
only in the version), so the entries below apply to it; the release folder tool writes the SBOMs of the
exact commit. 0.5.0-beta.3 changes no package either: the same files differ from 0.5.0-beta.2 only in the
version. Nor do 0.5.0-beta.4, 0.5.0-beta.5, 0.5.0-rc.1, 0.5.0-rc.2 and 0.5.0-rc.3: the same dependency lists and lock files, with the version changed.

**0.5.0-rc.4 changes what ships** (2026-12-19). The service program no longer holds pywebview, pythonnet, clr-loader and what
they brought along (the Microsoft WebView2 and .NET files, `cryptography`, pywin32), and no longer holds the web interface.
`THIRD_PARTY/policy.json` lists these parts under `notShipped`, and the gate fails when one of them is packed. The installer
brings the licence files of all components along (`third-party-licences.zip`), and the release folder holds five source
archives. The counts below that name an older build stay as the record of that build; the numbers of 0.5.0-rc.4 are in the
report of the gate, `sbom-gate-report.json`, in its release folder.

Companion files: [NOTICE](../NOTICE), [THIRD_PARTY/](../THIRD_PARTY/) (licence texts, the source
offer, the policy), [scripts/sbom/](../scripts/sbom/), [scripts/make-release-assets.ps1](../scripts/make-release-assets.ps1)
(the release folder), `tests/daemon/test_sbom.py`.

## What this does and does not establish

Evidence class **S** (source, one developer machine). Established, with the commands below:

* what the PyInstaller bundle of this repository's daemon really contains (read from PyInstaller's
  own analysis output and, for the real build on this machine, checked against the archive inside
  `nanomuckd.exe`);
* which components of that bundle, of the Rust shell and of the installer are under copyleft
  licences, and what the project does about each (`THIRD_PARTY/policy.json`);
* that a gate fails when bundle, SBOM, licences and decisions disagree.

**Not** established, and nothing here says otherwise:

* that the installer's licensing is in order. That judgement is counsel's, and every decision in
  the policy is `counselReview: pending`. The gate prints `complianceClaimAllowed: false` and never
  the word "compliant";
* that a hosted CI run or a clean machine produces the same lists (evidence class H and C). The
  comparison below used the build directory and executable of a local build (13 October 2026,
  daemon `0.4.0a5`), not a CI build of today's tree;
* anything about the installer a user downloads: the published alpha.4 prerelease was not opened;
* the licence terms of several groups of files that no package describes (the end of section 1).

## 1. Shipped and provisioned

| Part | What it is | Inventoried by | Count on this machine |
| --- | --- | --- | --- |
| `nanomuckd.exe` | the daemon, one file, built by PyInstaller (`scripts/build-windows.ps1`) | `bundle_sbom.py --toc` | 43 components: 39 Python distributions, CPython, OpenSSL and libffi DLLs, the Microsoft C runtime; 189 native files with SHA-256 in the 0.5.0-beta.1 build (233 in the 13 October build, which packed 44 more Microsoft runtime DLLs); 193 embedded components |
| `nanomuck.exe` | the Tauri shell (Rust) | `cargo_sbom.py` | 288 crates for `x86_64-pc-windows-msvc` (normal dependencies only; 246 before the updater plugin, section 1.1) |
| the NSIS installer | stub and plug-ins (zlib licence), LZMA module (CPL-1.0) | `cargo_sbom.py`, from `THIRD_PARTY/installer-components.json` | 2 parts |
| the web interface | the npm packages that Vite bundles into `app/dist`, which the shell carries (until 0.5.0-rc.3 the daemon carried a second copy; production dependencies only; the build tools are not shipped) | `npm_sbom.py`, from `package-lock.json` | 19 packages: 15 MIT, 1 ISC, and 3 offered under two licences (`dompurify`: MPL-2.0 OR Apache-2.0; the two Tauri packages: Apache-2.0 and MIT) |
| provisioned into the user's WSL runtime, not in the installer | LibreLane, Yosys, OpenROAD, KLayout, Magic, Netgen, Verilator, Icarus, ngspice, Xschem, CACE, PDKs and a few helpers | `tool_inventory.py`, from `THIRD_PARTY/provisioned-components.json` and `runtime/toolchains/*.json` | 18 components, 10 with a version (from the toolchain manifest) |

`bundle_sbom.py --toc` replaces the release workflow's whole-environment SBOM for the daemon. That
one lists what is installed in `.venv`: 58 distributions on this machine (the project itself among
them), of which 18 others are not in the bundle (`ruff`, `httpx`, `pytest-asyncio`, `mcp`, `pefile`,
`pip`, ...); and it lists nothing that PyInstaller adds on its own (CPython, OpenSSL, libffi, the
Microsoft runtime, the bootloader, 233 native files).
The npm production packages used to be left to the workflow's `cyclonedx-npm` step; `npm_sbom.py` now
reads them from `package-lock.json`, so the release folder holds all four lists. Not inventoried by any
tool here: the Nix flake and apt closures behind the provisioned tools, and the third-party files that
sit in this repository (NOTICE lists them; the SBOM counts them as NanoMuck itself).

### What was found, from the files

* **KLayout is in the installer.** `pyproject.toml` depends on the `klayout` Python package
  (0.30.12, `License: GPL-3.0-or-later`, licence file read in the wheel's dist-info), the daemon
  imports `klayout.db` at module level in four modules (`gds_view`, `microfabrication_coupon`,
  `microfabrication_coupon_project`, `microfabrication_device`; `app.py` imports two of them, so it
  loads whenever the daemon starts) and inside a function in `microfab_fem.problem` (that package is not in the
  0.5.0-beta.1 release set), and the build
  passes `--collect-all klayout` to PyInstaller. (`chip/finishing.py` only holds KLayout scripts as
  text that run inside the runtime.) NOTICE named KLayout only among the tools that NanoMuck
  installers do not redistribute, with the licence GPL-2.0-or-later: the bundled package was missing
  from it and the licence was wrong (it is GPL-3.0-or-later). Both are corrected; the provisioned
  KLayout program and the bundled Python package are now told apart.
* **An LGPL library is inside the klayout wheel.** `klayout/pthreadVCE2.dll` carries the version
  resource `POSIX Threads for Windows LPGL`, 2.9.1, `Open Source Software community LGPL`;
  KLayout's core module `_tl` imports it. The wheel also carries libcurl 7.61.0-DEV (2018), Expat
  2.2.6, libpng 1.6.37 (with its seven test programs) and zlib 1.2.11, and holds no licence text for
  any of them. They are listed under `klayout` in the SBOM from the policy's `embeddedThirdParty`,
  with how each was identified and `stated` as the licence status. The libcurl release is eight
  years old; its security status is not a licence matter and is not assessed here.
* **PyInstaller.** Its bootloader (`runw.exe`) and loader files are GPL-2.0-or-later with the
  Bootloader Exception; its runtime hooks, and the one runtime hook of `pyinstaller-hooks-contrib`
  that the builds up to 0.5.0-rc.3 packed, are Apache-2.0. The package metadata of hooks-contrib says GPLv2 and Apache; a
  policy override reads the licence file and applies Apache-2.0 only while every bundled file of
  that package is under `rthooks/`.
* **Dev tools in the bundle.** Three `_pytest` modules and 128 files of `setuptools` are packed:
  `anyio` imports `_pytest.outcomes`, and PyInstaller follows it. The environment-closure mode
  cannot predict such things; only the TOC reading can.
* **Hidden in a vendored copy.** `setuptools` vendors `autocommand` 2.2.2 under LGPL-3.0. PyInstaller
  does not pack it today; a policy entry (`files: setuptools/_vendor/autocommand/*`) makes a build
  that does pack it fail the gate until it has a decision.
* **Rust.** Five crates are MPL-2.0 (`cssparser`, `cssparser-macros`, `dtoa-short`, `option-ext`,
  `selectors`) and one installer part is CPL-1.0 (the NSIS LZMA module). Eleven crates ship no
  licence file in their package (`alloc-stdlib`, `defmt-parser`, `selectors`, the five `unic-*`
  crates and the three `webview2-com*` crates; `selectors`' MPL-2.0 text is taken from its sibling
  `cssparser`); no crate's licence field is unknown.
* **The installer carried no legal text when this was first written (2026-11-23).** `tauri.conf.json`
  bundled only `nanomuckd.exe` as a resource, and the NSIS script `tauri build` generated says
  `!define LICENSE ""` (no licence page). That changed for 0.5.0-beta.1 (section 1.1): the resources now
  include the legal files. There is still no licence page in the installer.

### 1.1 What changed for 0.5.0-beta.1 (read on 2026-11-24)

Compared with the state of the first INS-3 work (the 13 October local build and `Cargo.lock` of commit
`02aed21`), for the candidate at commit `41c49dc` (branch `release/windows-beta`). Everything below was read
from files on this PC: the crate sources in the local Cargo registry (`cargo metadata --locked --offline`,
nothing downloaded), the PyInstaller analysis of the beta build, and the repository.

* **Rust crates: 246 became 288.** `tauri-plugin-updater` 2.12.0 (the in-app updater, UPD-1) and 41 crates
  it needs (an HTTP client, a TLS stack, an archive reader and a signature checker) joined the shell's
  closure. The access-token work added `getrandom` 0.3 and `sha2` 0.10 as direct dependencies of the shell,
  but both were already in the lock through `tauri`, so they added no code; the only new `getrandom` is
  0.2.17, which `ring` brings. This build has no update key and no update address, so the updater cannot
  check for or install anything, but its code is in `nanomuck.exe`.
* **None of the 42 is copyleft.** Each crate's whole source tree was read for licence files, `SPDX-License-Identifier`
  lines and mentions of GPL, LGPL, MPL, CPL, EPL, CC, CDLA, Unicode, OpenSSL, SSLeay and advertising clauses:
  nothing but the licences below. No MPL-2.0, LGPL, CPL, Unicode-licence, font or data licence, and no new
  decision in `THIRD_PARTY/policy.json` was needed (the gate agrees: section 4). Where a crate has more than one
  notice, the policy records it (`embeddedThirdParty`, no `decision` because nothing is copyleft) and the text is copied, byte for byte,
  into `THIRD_PARTY/licenses/` (`SOURCES.json`):

  | Crates | Licence (`Cargo.toml`) | What the crate source holds | What was done |
  | --- | --- | --- | --- |
  | `ring` 0.17.14 | Apache-2.0 AND ISC | `LICENSE` (only an index), `LICENSE-BoringSSL` (Apache-2.0 text plus the Go and Chromium licences of BoringSSL's support code, which the file says is not compiled in), `LICENSE-other-bits` (ISC), `third_party/fiat/LICENSE` (Apache-2.0, fiat-crypto), `src/polyfill/once_cell/LICENSE-{APACHE,MIT}`; `src/polyfill/slice.rs` carries an MIT notice with no holder named. No OpenSSL-licence or SSLeay-licence text (no advertising clause) | three policy entries (`boringssl`, `fiat-crypto`, `once_cell`); six texts copied; NOTICE names the mixture |
  | `minisign-verify` 0.2.5 | MIT | `LICENSE` holds two notices: Frank Denis, and for `src/crypto` (derived from rust-crypto) a second permission notice of Graydon Hoare and the Mozilla Foundation, in MIT wording although the file calls it ISC | policy entry `rust-crypto`; text copied; NOTICE names it |
  | `atomic-waker` 1.1.2 | Apache-2.0 OR MIT | `LICENSE-THIRD-PARTY`: the notices of code taken from futures-rs and Tokio (same two licences) | text copied |
  | `rustls` 0.23.46, `hyper-rustls` 0.27.10 | Apache-2.0 OR ISC OR MIT | `LICENSE-APACHE`, `LICENSE-ISC`, `LICENSE-MIT` | none needed: permissive |
  | `rustls-webpki` 0.103.17, `untrusted` 0.9.0 | ISC | one ISC-style file each; the `rustls-webpki` file mentions `third-party/chromium`, a folder the published crate does not contain | none needed |
  | `subtle` 2.6.1 | BSD-3-Clause | `LICENSE` | none needed |
  | `sync_wrapper` 1.0.2 | Apache-2.0 | `LICENSE` | none needed |
  | `tauri-plugin-updater` 2.12.0 | Apache-2.0 OR MIT | `LICENSE_APACHE-2.0`, `LICENSE_MIT`, `LICENSE.spdx` | none needed |
  | 14 crates: `http-body`, `http-body-util`, `hyper`, `hyper-util`, `slab`, `tokio-util`, `tower`, `tower-http`, `tower-layer`, `tower-service`, `try-lock`, `want`, `zip` (and `minisign-verify` above) | MIT | one MIT `LICENSE` each | none needed |
  | 20 crates: `futures-{channel,core,io,macro,sink,task,util}` 0.3.34, `getrandom` 0.2.17, `httparse`, `ipnet`, `reqwest`, `rustls-pki-types`, `rustls-platform-verifier`, `tempfile`, `tokio-rustls`, `windows-registry`, `windows-result`, `windows-strings`, `zeroize` (and `atomic-waker` above) | MIT OR Apache-2.0 | `LICENSE-APACHE` and `LICENSE-MIT` (`license-apache-2.0`, `license-mit` for the three `windows-*`) | none needed |

  `rustls-platform-verifier` checks certificates with the operating system on Windows, so no certificate-bundle
  crate (the `webpki-roots` kind, whose data is under MPL-2.0 or CDLA-Permissive-2.0) is in the closure. The
  notice duty of the permissive crates is met by `third-party-licences.zip`, which the build collects from the
  crate sources and installs with the program since 0.5.0-rc.4. Whether that form is enough is question 10.
* **Python: no new third-party package.** The daemon gained modules (readiness, repair, diagnostics,
  toolchains, trust and token checks, updates, the pipeline record, the evidence ledger and others), but
  `pyproject.toml` lists the same runtime dependencies, and PyInstaller's analysis of the beta build names the
  same 43 components as the 13 October build. The one difference is not about licences: the October build
  packed 47 Microsoft runtime DLLs, the beta build 3 (`MSVCP140.dll`, `VCRUNTIME140.dll`, `VCRUNTIME140_1.dll`;
  the 44 `api-ms-win-core-*` forwarders are not packed; Windows 11 provides them).
* **npm: no new production package.** The production dependencies of `app/package.json` are the same
  (React, Monaco, xterm.js, dockview, viz.js, lucide-react and the Tauri API); the cut changed `vite`, a build
  tool that is not shipped. `npm ls` is not reliable in a worktree that links `node_modules`, so the release folder's
  `sbom-app.cdx.json` is generated from `package-lock.json` (`scripts/sbom/npm_sbom.py`, standard library only).
  It follows `dependencies`, `optionalDependencies` and required `peerDependencies` from the web interface
  down, never `devDependencies`, and finds 19 packages, which agree with npm's own flags in the lock file (the
  entries that are not marked `dev`); every one names a licence, none is copyleft. One is offered under two
  licences, `dompurify` 3.4.16 (MPL-2.0 OR Apache-2.0, a Monaco dependency): the licence gate takes the cheaper
  side of an `OR`, so it needs no decision; the SBOM records both.
  **One package hides another licence: `@viz-js/viz` 3.30.0** (MIT, the wrapper's) is Graphviz 16.0.0 and
  Expat 2.8.4 compiled to WebAssembly (`package.json`: "WebAssembly build of Graphviz"; `lib/provenance.json`
  records both source tarballs and their SHA-256). `SynthesisSchematic.tsx` imports it, and the beta build's
  `app/dist/assets/viz-*.js` (1.36 MB) holds it. The package has no licence file.
  Since 0.5.0-rc.4 the licence of 16.0.0 is read from its source archive (Eclipse Public License 2.0), the texts of both
  ship with the installer, both source archives are files of the release, and only the window holds the interface. Question 11 is
  what a lawyer should confirm.
* **Legal files are in the installer now.** `src-tauri/tauri.conf.json` `bundle.resources` installs
  `NOTICE.txt`, `LICENSE.txt`, `THIRD_PARTY/SOURCE_OFFER.txt` and the folder `THIRD_PARTY/licenses/` next to
  the application, and `scripts/smoke-installed.ps1 -InstallDir` compares each installed file with its source.
  The licence folder held 17 texts and `SOURCES.json` then, and 24 in 0.5.0-rc.4. **The installer built from `41c49dc` carries the earlier,
  unfinished offer; the candidate must be rebuilt after the text in this folder is merged**, and the
  smoke test run on that build. (Done on 2026-11-24: the candidate built from `fb2f85d` carries the finished offer, and the
  smoke test on the unpacked installer found 21 installed legal files equal to their sources:
  [RELEASE_CANDIDATE_REVIEW_0.5.0-beta.1.md](RELEASE_CANDIDATE_REVIEW_0.5.0-beta.1.md), section 10.)

### Licence status that is not established (shown, not hidden)

Each is an `embeddedThirdParty` entry with status `unverified`, or a component whose SBOM licence is
`NOASSERTION`; the gate reports each as a warning:

* the provisioned Netgen, ngspice, OpenVAF-reloaded, ASAP7 and the Ubuntu GUI helper packages.

Where a licence was read from a file, the SBOM says so (`licence-source`): metadata field, PEP 639
expression, trove classifier, the text of a licence file (`clr_loader`, MIT), a reviewed policy
override, or a rule row in `THIRD_PARTY/runtime-components.json` with `licenceStatus`
(`verified-from-file`, `stated`). NSIS's licence terms were read in the `COPYING` of the NSIS 3.11 the
Tauri tool cache holds.

## 2. The tools

The generators and the gate are standard-library Python (`--from-environment` also needs `packaging`,
which pip brings), read-only, deterministic (sorted, no clock; a timestamp only with `--timestamp`) and never
execute what they read (PyInstaller's TOC is parsed with `ast.literal_eval`).

```powershell
# the real bundle: PyInstaller's analysis, proven against the executable
.venv\Scripts\python scripts\sbom\bundle_sbom.py --toc work\pyinstaller\nanomuckd `
    --exe src-tauri\resources\nanomuckd.exe --licence-dir dist-release\licenses `
    --output dist-release\sbom-daemon.cdx.json

# no build here: the dependency closure of pyproject.toml's runtime dependencies (a prediction)
.venv\Scripts\python scripts\sbom\bundle_sbom.py --from-environment `
    --output docs\evidence\sbom-daemon-environment.cdx.json

# the Rust shell and the installer's own parts (cargo metadata --locked --offline; no cargo-cyclonedx)
.venv\Scripts\python scripts\sbom\cargo_sbom.py --save-metadata work\cargo-metadata.json `
    --licence-dir dist-release\licenses --output dist-release\sbom-shell.cdx.json

# the npm production packages of the web interface, from package-lock.json (no npm, node_modules or network)
.venv\Scripts\python scripts\sbom\npm_sbom.py --output dist-release\sbom-app.cdx.json

# what is provisioned, not shipped (versions from runtime\toolchains\*.json when they exist)
.venv\Scripts\python scripts\sbom\tool_inventory.py --output dist-release\sbom-provisioned.cdx.json

# the gate
.venv\Scripts\python scripts\sbom\check_bundle_vs_sbom.py `
    --sbom dist-release\sbom-daemon.cdx.json --sbom dist-release\sbom-shell.cdx.json `
    --sbom dist-release\sbom-provisioned.cdx.json `
    --toc work\pyinstaller\nanomuckd --exe src-tauri\resources\nanomuckd.exe `
    --cargo-metadata work\cargo-metadata.json --cargo-lock src-tauri\Cargo.lock `
    --report dist-release\sbom-gate-report.json

# all of the above and the source files, in one release folder (after scripts\build-windows.ps1 -Release,
# on the same clean commit); -SourceFolder is the folder with the source archives that SOURCES.json pins
pwsh -NoProfile -File scripts\make-release-assets.ps1 -SourceFolder <folder with the five source archives>
```

`npm_sbom.py` reads `package-lock.json` only. From the web interface (`app`) it follows `dependencies`,
`optionalDependencies` and required `peerDependencies` the way Node resolves them (the nearest
`node_modules` going up), leaves out an optional package that the lock file limits to other systems, and
takes each licence from the lock file (`NOASSERTION` when it names none, never guessed), with the integrity
hash and the registry address. With `--licence-dir` it also copies the licence files of the packages that are
installed at the versions the lock file names.

`scripts\make-release-assets.ps1` (it runs `scripts/release_assets.py`) writes the release folder: the
installer with its checksum and build manifest, the four SBOMs and the gate report, the source archive of
the commit (a `git archive`, the same bytes on every run), the licence bundle, the notes and the tester guide,
`readiness.json`, `SHA256SUMS.txt` and `RELEASE_ASSETS.md`, which says what each file is and whether the
folder is whole. It refuses a tree with uncommitted changes, an installer that its build manifest does not
describe and a folder that is not empty, and it builds, signs, tags, pushes and publishes nothing. It
downloads nothing. The source archives are handed over with `-SourceFolder`; each is used only if its name, size and SHA-256 equal
a pin in `THIRD_PARTY/licenses/SOURCES.json`, and any other file is refused. Exit codes: 0 complete, 1 written but a check failed, 2 refused,
3 written but not ready to publish. The wrapper runs under `pwsh` and under Windows PowerShell 5.1 (on this PC,
which has only 5.1 and a policy that blocks local scripts: `powershell -NoProfile -ExecutionPolicy Bypass -File
scripts\make-release-assets.ps1 ...`; a refused run was checked there and exits 2).

`bundle_sbom.py` assigns every packed file to its distribution through the RECORD files of the
site-packages the build used (fake paths in a TOC are fine: only the part below `site-packages` is
used), to CPython, to a named runtime DLL set (`THIRD_PARTY/runtime-components.json`) or to the
application. A file that belongs to nothing is reported and fails the gate.
Each component carries `name`, `version`, a percent-encoded `purl`, the SPDX licence (normalised: see
`NORMALISATION` in `tests/daemon/test_sbom.py`; `NOASSERTION` when unknown, never guessed), the
SHA-256 of its native files (and of the wheel with `--wheel-hashes`, a JSON or pip-requirements file),
nested `file` components for the native libraries, the components that wheels list in their own SBOMs
(PEP 770), and `nanomuck:` properties that say where each fact came from. Exit codes of the
generators: 0 written, 2 the inputs do not allow a truthful document.

`--from-environment` resolves the closure with `importlib.metadata` for `--target win32|linux`
(requirement markers evaluated for that platform), never includes dev extras unless `--extra` asks,
and adds the interpreter and PyInstaller's bootloader as `assumed`. It cannot see what PyInstaller
packs because something imports it (`cryptography`, `pywin32`, `setuptools`, `_pytest`, the OpenSSL
and Microsoft runtime DLLs): on this machine it lists 33 components where the real bundle has 43.

## 3. The gate

`check_bundle_vs_sbom.py` reads the bundle independently of the SBOM (TOC, optionally the executable,
and `cargo metadata`) and compares. It fails (exit 1) for:

| Finding | Meaning |
| --- | --- |
| `component-missing-from-sbom` | something is in the bundle and no SBOM lists it |
| `sbom-component-not-in-bundle` | an SBOM lists a component that is not in the bundle (the whole-venv SBOM) |
| `version-mismatch` | the SBOM and the bundle disagree on the version |
| `licence-missing`, `licence-unknown` | a bundled component has no licence, or `NOASSERTION` |
| `copyleft-without-decision` | GPL, LGPL, AGPL, MPL, EPL, EUPL, CC-BY-SA, CDDL, CPL, OSL or SSPL family (after taking the cheaper side of `OR`) and no decision in `THIRD_PARTY/policy.json`; includes components listed inside a wheel's own SBOM and libraries the policy found inside a wheel |
| `decision-contradicts-bundle` | the decision says `separate-process` or `replace` for something that is in the bundle |
| `decision-file-missing` | a `ship-with-source-offer` decision names a licence text or source offer that does not exist |
| `unattributed-bundle-file` | a packed file belongs to no component |
| `exe-mismatch` | the TOC does not describe the executable (stale build directory) |
| `embedded-component-missing-from-sbom` | the policy identifies code inside a bundled package and the SBOM does not list it: regenerate |
| `counsel-rejected` | a decision was rejected |
| `policy-invalid`, `sbom-invalid` | the policy or an SBOM is malformed |

Warnings (exit stays 0): `counsel-review-pending`, `decision-file-incomplete` (a file the decisions
name still contains `OWNER-TO-SET`), `embedded-licence-unverified`, `licence-override-used`,
`licence-inferred-from-text`, `nested-licence-unknown`, `licence-unknown-provisioned`, and a
provisioned copyleft tool without a decision. Provisioned components are exempt from the bundle
comparison.

`--require-counsel` turns the counsel and owner-field warnings into failures: that is the check for
a release that is not a prerelease. Exit codes: 0 passed, 1 findings, 2 unusable input. The JSON
report (`--report`, or `--json`) lists the findings, the warnings, every copyleft component with its
decision, and `legal` (`counselReviewComplete`, `pendingCounselReview`, `complianceClaimAllowed:
false`).

Limits of what these tools can see. A component's licence is its package's unless the policy says
otherwise. Code that a native file links statically and that nothing declares (libraries compiled
into one of KLayout's 24 MB DLLs, for example) is invisible unless someone found it and wrote an
`embeddedThirdParty` entry, as was done for the files the klayout wheel ships next to its modules.
A pure-Python library vendored inside a package is attributed to that package; only the vendored
copies the policy names (`autocommand`) are watched. The TOC lists what PyInstaller's analysis found:
modules loaded dynamically at run time that the analysis missed are in neither the bundle nor the SBOM.

The policy file has three lists: `decisions` (component, ecosystem, version globs, `decision` one of
`ship-with-source-offer`, `separate-process`, `replace`, `rationale`, `licenceTexts`, `sourceOffer`,
`counselReview`), `licenceOverrides` (a licence read from evidence, optionally `whenOnly` a file
pattern) and `embeddedThirdParty` (code inside a package that no metadata lists, with its evidence
and status). To add a dependency: run the generators and the gate; for an unknown licence read its
licence file and add an override with the evidence; for copyleft add a decision, the licence text
under `THIRD_PARTY/licenses/` (copied from the package, hash and origin in `SOURCES.json`) and a NOTICE
line (`tests/daemon/test_sbom.py` checks that NOTICE names every shipped component the policy decides).

## 4. Real results on this machine

Run on 2026-11-23, the Python 3.13.15 `.venv` of this repository, cargo 1.98, and the local build
of 13 October 2026 (`work/pyinstaller/nanomuckd`, `src-tauri/resources/nanomuckd.exe`).

| Run | Result |
| --- | --- |
| `bundle_sbom.py --from-environment` | 33 components, 311 nested; licence unknown 0; copyleft: `klayout 0.30.12` (GPL-3.0-or-later), `pyinstaller 6.22.3` (GPL-2.0-or-later WITH Bootloader-exception, assumed) |
| `bundle_sbom.py --toc ... --exe ...` | 43 components, 426 nested; `exe-matches-toc: true`; licence unknown 0; unattributed files 0; same two copyleft components (hooks-contrib resolves to Apache-2.0 by the override) |
| `bundle_sbom.py --toc ... --licence-dir ...` | 54 licence files copied from the installed dist-info directories (and CPython's `LICENSE.txt`) for 39 of the 40 Python-side components; `proxy_tools 0.1.0` (MIT by its metadata) ships none |
| `cargo_sbom.py` | 246 crates and 2 installer parts; licence unknown 0; MPL-2.0: 5; CPL-1.0: 1; with `--licence-dir`, licence files for 235 of the 246 crates |
| `tool_inventory.py` | 18 components; licence not established: asap7, netgen, ngspice, openvaf-reloaded, ubuntu-gui-helper-packages |
| `check_bundle_vs_sbom.py` on the three SBOMs, the TOC, the executable and `cargo metadata` | passed: 0 findings, 30 warnings (14 counsel pending), 15 copyleft entries with decisions (the table in the report) |
| the same with `--require-counsel` | **failed**, as it must today: 15 findings (14 decisions pending counsel, the offer's open `OWNER-TO-SET` fields) |
| the same with a decision deleted, a component dropped from the SBOM and `ruff` added to it | failed: `copyleft-without-decision` (klayout), `component-missing-from-sbom` (cryptography), `sbom-component-not-in-bundle` (ruff) |

Of the 233 native files in the bundle, 163 equal the SHA-256 that the RECORD of the wheel they came
from lists (the SBOM property `record-hash-matches`, `true` on each, the PyInstaller bootloader
among them); none differs; the other 70 are the runtime's own DLLs (CPython 20, Microsoft runtime 47,
OpenSSL 2, libffi 1), which no wheel's RECORD lists.

The generated documents validate against the CycloneDX 1.5 JSON schema of
`@cyclonedx/cyclonedx-library` 10.3.0 (0 errors on all four documents above). The three schema
files are vendored byte for byte under `tests/daemon/fixtures/sbom/schema/` (NOTICE lists them), so
the test suite validates offline; `validate_bom()` in `sbomlib.py` is the tools' own structural
check and runs on every document they write.

`docs/evidence/sbom-daemon-environment.cdx.json` is the checked-in environment SBOM. It has no local
path and no clock; regenerate it with the command in section 2 and the file is byte-identical.

**Run of 2026-11-24 on the beta installer.** `scripts/make-release-assets.ps1` on the installer built
from `41c49dc` (release mode, unsigned) and the build directories it left behind, with the tools of a later
commit of this branch, so the folder's own status reads "not ready to publish" (the tools did not run in the
commit the installer came from; the folder that is published is made after the rebuild, section 8). The SBOMs
describe the build directories, not the installer file, which is checked only against its build manifest:

| Run | Result |
| --- | --- |
| the release folder | 16 files in under 6 seconds: installer, its checksum and build manifest, four SBOMs, the gate report, the source archive (8.6 MB), the KLayout source file (4.6 MB, handed over with `-KlayoutSource`, nothing downloaded), the licence bundle (1.2 MB), `readiness.json`, the notes, the tester guide, `SHA256SUMS.txt` (every line checked with `sha256sum -c`) and `RELEASE_ASSETS.md`. A second run into another folder gave 16 of 16 byte-identical files |
| daemon SBOM | 43 components and 382 nested files and embedded components (189 native files with SHA-256, 193 embedded); licence unknown 0; unattributed files 0; copyleft: `klayout` 0.30.12 and `pyinstaller` 6.22.3 |
| Rust SBOM | 288 crates and 2 installer parts; licence unknown 0; licence files copied for 277 of the 288 crates (the other 11 ship none) |
| npm SBOM | 19 packages; licence unknown 0; copyleft 0; licence files copied for 18 of the 19 (`@viz-js/viz` ships none) |
| gate | passed: 0 findings, 29 warnings (14 counsel pending), 15 copyleft entries with decisions |
| gate with `--require-counsel` | **failed**, as it must today: 14 findings, all `counsel-review-pending`; the offer's owner fields are gone, so none remains for them |
| readiness audit (`scripts/alpha-readiness.py`) | every check passed; it does not approve a release |

## 5. Obligations: met, not met, needing counsel

| Obligation | State |
| --- | --- |
| NOTICE states what the installer contains | corrected on 2026-11-23 (KLayout bundled, GPL-3.0-or-later, the libraries inside it, PyInstaller, the Microsoft files, the Rust MPL crates, NSIS) and extended on 2026-11-24 (the updater crates, `ring`'s mixture, `minisign-verify`, ISC); the existing correct statements are kept. Installed as `NOTICE.txt` by builds that contain the 2026-11-24 text (section 1.1) |
| Licence texts for the copyleft components and the composite notices | in `THIRD_PARTY/licenses/`, 24 texts in 0.5.0-rc.4, each a byte-for-byte copy of a file in an installed package, tool cache or crate (`SOURCES.json`, checked by SHA-256). Installed with the application (`bundle.resources`); the installer built from `41c49dc` has the first nine |
| Licence texts and notices for the permissive components | the build copies them from its own packages into `third-party-licences.zip`, which the installer contains since 0.5.0-rc.4; `scripts/make-release-assets.ps1` also puts the same file next to the installer as `nanomuck-<version>-third-party-licences.zip`. Whether that is enough is question 10 |
| An offer of corresponding source | **written without owner fields on 2026-11-24** (`THIRD_PARTY/SOURCE_OFFER.txt`): for a tester beta the source travels with the installer as release files: `nanomuck-<version>-source.zip` and the source of KLayout, PyInstaller, Graphviz, Expat and pthreads-win32, each pinned by address and SHA-256 in `SOURCES.json`. There is a three-year written offer through the issue tracker for anyone who did not get them. **It becomes true only when a release is published with those files** (the tool in section 2 makes the folder, and stops when a pinned source is not of the version in the build). No lawyer has read it |
| How to build the daemon from the source | written (offer section 4: the CI commands, and the three `git` commands that turn the source archive into the committed tree the build script wants). Python dependencies are version ranges, not pins: the exact versions of an installer are in its SBOM. The commands were not run from the archive on a second machine |
| An SBOM that matches the bundle | built and tested from source; `scripts/make-release-assets.ps1` writes the four SBOMs and the gate report into the release folder; hosted CI proof (class H) pending on the workflow change below |
| The combined work | **counsel** (question 1) |
| Whether the offer and its three years are enough | **counsel** (question 2) |

## 6. Open questions for counsel

1. **GPL-3.0-or-later KLayout inside the one-file service program.** The program holds KLayout
   (GPL-3.0-or-later, imported in-process by five modules) and also NanoMuck's own code
   (Apache-2.0), MIT, BSD, PSF and Apache-2.0 packages. The owner decided on 2026-12-19 to *comply*: the
   finished `nanomuckd.exe` is offered as a whole under GPL-3.0-or-later, with the source for all of it
   beside the installer. Apache-2.0 code may go into a GPL-3.0 work, so the project's own licence stays
   Apache-2.0. The shell (`nanomuck.exe`) is a separate program that talks to the service over a local
   socket and is offered under Apache-2.0. The other two ways, to run KLayout as a separate program or to
   replace it, stay open for later. A lawyer should confirm both points: the combination, and that the shell is separate.
2. **The offer.** The offer (`THIRD_PARTY/SOURCE_OFFER.txt`) puts the source next to the installer
   as release files, which is the GPLv3 section 6(d) shape ("from the same place"), and adds a
   three-year written offer through the public issue tracker (the 6(b) shape) for anyone who did not get
   them. Is that enough? Is a pointer to upstream releases enough for the permissive parts and for NSIS and
   the crates, or must NanoMuck keep its own copies of those too?
3. **LGPL pthreads-win32 inside a one-file executable.** The DLL is a separate file that KLayout
   loads, but PyInstaller's one-file mode unpacks it to a temporary directory at every launch, so a
   user cannot replace it without rebuilding. Does that meet LGPL-2.1 section 6? A one-directory
   build (also wanted for Linux, audit item L2) would put it in the install folder.
4. **Which LGPL?** The DLL says "LGPL"; version 2.1 and "or later" are upstream's published terms,
   not read from the wheel.
5. **PyInstaller Bootloader Exception.** Does it cover the loader files and the way the one-file
   executable embeds them? The exception is in `COPYING.txt`.
6. **MPL-2.0 crates and the CPL-1.0 LZMA module.** Are the crate archives of crates.io (with the
   SHA-256 in `Cargo.lock`) and NSIS's published source a sufficient "Source Code Form" and
   statement of how to obtain it, for unmodified code? The installer would need to carry that text.
7. **Microsoft redistributables.** The Visual C++ runtime DLLs come from the python.org build, whose
   `LICENSE.txt` says they are Microsoft Distributable Code under conditions (primary functionality,
   recipient terms, notices). Are they met? Their terms are Microsoft's and are not in the repository.
8. **Files whose terms nobody read.** Netgen, ngspice, OpenVAF-reloaded, ASAP7 and the Ubuntu helper packages, which the program
   installs and does not carry. Reading them needs the packages' own licence files (network). (The Microsoft WebView2 and .NET files
   and the OpenSSL inside `cryptography` are no longer part of the program since 0.5.0-rc.4.)
9. **"Not redistributed".** The provisioning scripts download and build GPL, LGPL and MPL tools onto
   the user's machine from their upstream projects. Is that outside NanoMuck's distribution, as
   NOTICE says?
10. **Notice duties for permissive code.** The installer ships MIT, BSD, ISC, Apache and PSF code in 189
    native files, thousands of Python modules and 288 Rust crates. The installer carries `NOTICE.txt`,
    the reviewed texts and, since 0.5.0-rc.4, the licence files of each crate and package as `third-party-licences.zip`. Is
    that the form wanted?
11. **Graphviz inside the web interface.** `@viz-js/viz` carries Graphviz 16.0.0 and Expat 2.8.4 as WebAssembly in the
    built interface, with no licence text in the package (section 1.1). Since 0.5.0-rc.4 the licence is read: the file
    `COPYING` of the Graphviz 16.0.0 source archive is the Eclipse Public License 2.0, and nothing in it names a secondary
    licence. Its text, the text of Expat and both source archives ship with the release, and NOTICE says that we give
    no warranty in the name of its authors. The EPL 2.0 without a secondary licence is commonly held not to fit
    together with the GPL, so **the interface is no longer packed into the service program**, which is under the
    GPL; it is only in the shell. A lawyer should confirm that this is enough.

## 7. Proposed workflow change (patch description)

Status on 2026-11-24: hunk **b** was applied by the release cut (`bundle.resources` now installs
`NOTICE.txt`, `LICENSE.txt`, `THIRD_PARTY/SOURCE_OFFER.txt` and `THIRD_PARTY/licenses/`; the generated
`resources/legal` folder of hunk a, with the full licence bundle, was not). What hunk **a**
wanted is done in another form since 0.5.0-rc.4: `scripts/build-windows.ps1` packs the licence files of all components into
`third-party-licences.zip`, and the installer brings it along. Hunks **c** and **d** are not applied. The local
equivalent of hunk **d** exists: `scripts/make-release-assets.ps1` writes the SBOMs, the gate report and the
checksums into one folder (section 2). Nothing below was run in CI.

**a. `scripts/build-windows.ps1`**, after the check that `nanomuckd.exe` was created and before
`npm run tauri -- build`, so the installer carries the legal files of the build it is made from:

```powershell
$Legal = Join-Path $Resources 'legal'
if (Test-Path -LiteralPath $Legal) { Remove-Item -LiteralPath $Legal -Recurse -Force }
& $Python (Join-Path $RepoRoot 'scripts\sbom\bundle_sbom.py') `
    --toc (Join-Path $RepoRoot 'work\pyinstaller\nanomuckd') --exe $DaemonOutput `
    --licence-dir (Join-Path $Legal 'licenses') --output (Join-Path $Legal 'sbom-daemon.cdx.json')
if ($LASTEXITCODE -ne 0) { throw "The daemon SBOM could not be built from PyInstaller's analysis" }
Copy-Item -LiteralPath (Join-Path $RepoRoot 'NOTICE'), (Join-Path $RepoRoot 'LICENSE'),
    (Join-Path $RepoRoot 'THIRD_PARTY\SOURCE_OFFER.txt') -Destination $Legal
Copy-Item -LiteralPath (Join-Path $RepoRoot 'THIRD_PARTY\licenses') `
    -Destination (Join-Path $Legal 'reviewed-licenses') -Recurse
```

**b. `src-tauri/tauri.conf.json`**, `bundle.resources`: add the folder so the installer puts it next
to the executables (`"resources/legal": "legal"`; the map form takes a directory on both sides, to be
confirmed by a build). Option for the owner: `bundle.windows.nsis.licenseFile` to show a licence page.

**c. `.gitignore`**: add `src-tauri/resources/legal/` (generated, like `nanomuckd.exe`).

**d. `.github/workflows/windows-installer.yml`**, step "SBOMs and checksums": replace the
`cyclonedx_py environment .venv` lines (and the `pip install cyclonedx-bom` before them) with:

```yaml
          # the daemon SBOM from PyInstaller's analysis of THIS build, proven against the executable
          .venv\Scripts\python scripts\sbom\bundle_sbom.py --toc work\pyinstaller\nanomuckd --exe src-tauri\resources\nanomuckd.exe --licence-dir dist-release\licenses --output dist-release\sbom-daemon.cdx.json
          if ($LASTEXITCODE -ne 0) { throw "Daemon bundle SBOM failed" }
          .venv\Scripts\python scripts\sbom\cargo_sbom.py --save-metadata work\cargo-metadata.json --licence-dir dist-release\licenses --output dist-release\sbom-shell.cdx.json
          if ($LASTEXITCODE -ne 0) { throw "Shell SBOM failed" }
          .venv\Scripts\python scripts\sbom\tool_inventory.py --output dist-release\sbom-provisioned.cdx.json
          if ($LASTEXITCODE -ne 0) { throw "Provisioned-tools inventory failed" }
          .venv\Scripts\python scripts\sbom\check_bundle_vs_sbom.py --sbom dist-release\sbom-daemon.cdx.json --sbom dist-release\sbom-shell.cdx.json --sbom dist-release\sbom-provisioned.cdx.json --toc work\pyinstaller\nanomuckd --exe src-tauri\resources\nanomuckd.exe --cargo-metadata work\cargo-metadata.json --cargo-lock src-tauri\Cargo.lock --report dist-release\sbom-gate-report.json
          if ($LASTEXITCODE -ne 0) { throw "Licence gate failed: see sbom-gate-report.json" }
```

Keep the `npx @cyclonedx/cyclonedx-npm --omit dev` step. `cargo metadata` runs after the build, so
the crate cache is warm for `--offline`. For a tag that is not a prerelease add `--require-counsel`
to the gate: it then fails while any decision is pending counsel or the offer still has open fields.
The pull-request check needs no change: `tests/daemon/test_sbom.py` runs in the daemon suite and
includes the environment closure against the policy.

## 8. Before this is public

The owner's items need a decision or an account; the counsel items need a lawyer. The tools do none of this.

**Owner**

- [ ] Make the GitHub organisation and the public repository, with its issue tracker on: the offer, `SECURITY.md` and
  the issue template name that address.
- [ ] Publish the **whole release folder**, not only the installer: the offer says that the source files travel with it.
- [ ] Keep the release files reachable for three years after the last distribution of this version (the period of the offer).
- [x] Decision 4 of the checklist: follow the GPL for the finished service program (2026-12-19).
- [x] The five third-party source archives (KLayout, PyInstaller, pthreads-win32, Graphviz, Expat) were downloaded with the owner's permission
  (KLayout's `klayout-0.30.12.tar.gz`, 4,562,753 bytes, SHA-256
  `1f89f7019c3603f8763eefc2e75f57fc89360acbc6fdb70aa8c4410a14c67bbd`,
  on 2026-11-24, the others on 2026-12-19), compared with their pins in `THIRD_PARTY/licenses/SOURCES.json`, and are files of the release.

**Counsel** (the gate with `--require-counsel` fails until each is `approved` in `THIRD_PARTY/policy.json`;
on 2026-11-24 it reports 14 findings, all `counsel-review-pending`)

- [ ] Section 6, questions 1 and 2 first. Question 1 is the one that matters: whether one executable that
  contains GPL-3.0-or-later KLayout and Apache-2.0 code may be conveyed on these terms, and whether the shell
  is a separate program.
- [ ] Whether the offer text and its three years are enough (question 2).
- [ ] pthreads-win32 in a one-file executable (question 3), the PyInstaller exception (5), the MPL and CPL
  items (6), the Microsoft redistributables (7) and the notice duties (10).
- [ ] The files whose terms nobody read (question 8). The WebView2 and .NET files are gone: the packages that brought them are no
  longer part of the program.
- [ ] Graphviz beside, and no longer inside, the GPL program (question 11).

## 9. What is left

* **Class H**: apply the workflow change, run it on a hosted runner, read the gate report there.
* **Class C**: install the produced installer on a clean machine and confirm the legal folder is
  where the NSIS script puts it. Nothing was installed on a clean machine.
* **Owner**: decision 4 of the checklist and section 8.
* **Counsel**: section 6. Until then the status of INS-3 is *built*, not *done*.
