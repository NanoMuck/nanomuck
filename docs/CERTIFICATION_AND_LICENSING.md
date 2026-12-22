# Licensing, certification and trust: the path for NanoMuck

This is a planning document, not legal advice. Items that need a lawyer or an
external body are marked **(external)**. Statements about outside programs
reflect what we know as of October 2026. Verify them before acting.

## 1. What "certified" can honestly mean for an open EDA IDE

No body certifies an IDE as able to "make working chips". Users and partners can
rely on a mix of five things:

| Kind of trust | What it proves | Relevant program |
| --- | --- | --- |
| Software supply chain | Releases are the source we published, unmodified | Code signing, SLSA provenance, SBOM, OpenSSF Scorecard |
| Project hygiene | The project follows recognised security and process practice | OpenSSF Best Practices badge (passing → silver → gold) |
| License compliance | We honour every upstream license we ship | OpenChain ISO/IEC 5230; SPDX/REUSE |
| Security process | We handle vulnerabilities responsibly | `SECURITY.md`, ISO/IEC 18974 (OpenChain security assurance), EU CRA obligations |
| Silicon outcome | Designs made with it pass a foundry or shuttle's checks | Shuttle precheck acceptance; published tapeout records; PDK-provider recognition |

Safety-critical tool qualification (ISO 26262 tool confidence levels, DO-254
tool assessment, IEC 61508) is a later possibility. It is a process done **per
user project** with a qualification kit, not a badge for the tool itself. Section 6
covers it.

## 2. License

### Current state

All NanoMuck code is **Apache-2.0** (root `LICENSE`, `pyproject.toml`,
`src-tauri/Cargo.toml`). Upstream PDK-derived files keep their own Apache-2.0
headers and are listed in `NOTICE`.

### Options compared

| | Apache-2.0 (current) | GPL-3.0-or-later (KiCad) | MPL-2.0 |
| --- | --- | --- | --- |
| Can companies embed and ship closed forks? | Yes | Only if they publish source | File-level copyleft |
| Explicit patent grant | Yes | Yes | Yes |
| Fit with the EDA stack (LibreLane, SKY130 PDK Apache-2.0; OpenROAD BSD-3; Yosys ISC) | Same family | Compatible one way (Apache code can go into GPL-3 projects, not the reverse) | Compatible |
| Foundry/PDK-vendor comfort | Highest | Lower | Medium |
| Protection against proprietary capture | Low (rely on trademark and community) | High | Medium |

**Recommendation: keep Apache-2.0**, and protect the project through the
trademark (section 4) and governance (see [GOVERNANCE.md](../GOVERNANCE.md)) rather
than copyleft. The reasons:

* The silicon stack we integrate is permissive.
* Foundries and PDK vendors are the partners who decide whether open silicon
  scales, and they are far more comfortable with a permissive license.
* KiCad's GPL works because KiCad *is* the engine. NanoMuck is an
  integration layer whose value is adoption.

This is the most consequential decision to confirm before the first outside
contribution. Relicensing later needs every contributor's consent.

### Contributions

* Use the **Developer Certificate of Origin** (`Signed-off-by:` on every commit),
  as the Linux kernel, LibreLane and many LF projects do. It is lighter than a
  CLA and does not deter contributors.
* A CLA would let a steward relicense later. Adopt one only if a foundation host
  requires it. **(external decision)**
* Some code in this repository was produced with AI assistance under human
  direction and review. Record this in commit trailers. Have counsel confirm the
  copyright position before any commercial licensing. **(external)**

### What the installer redistributes

The Windows installer ships NanoMuck itself and the parts that it is built
with. Some of them are under the GPL, above all the KLayout Python package
(GPL-3.0-or-later) inside the service program. So the finished service program is
offered under GPL-3.0-or-later as a whole, while our own source stays under the
Apache License 2.0. Each release carries the source of these parts, a written
offer, the licence texts and a list of all parts (SBOM):
[THIRD_PARTY.md](THIRD_PARTY.md) has the details and the open questions for a
lawyer.

The EDA tools and the PDK are **downloaded and built from upstream** by the
provisioning scripts inside the user's WSL distribution, and by Nix there when a
tool starts later
([details](user-guide/RUNTIME_SETUP.md#the-internet-after-setup)), so
NanoMuck does not redistribute them today.

If we ever ship a prebuilt runtime image, we take on that image's license
obligations. That includes source offers for GPL components (KLayout, Xschem,
Netgen, Icarus Verilog) and LGPL/Artistic terms for Verilator. Before that
happens:

* add SPDX headers and a REUSE-compliant tree;
* make a list of parts (SBOM) for the runtime image too, as the installer has one;
* extend the written offer and the source files of a release to that image.

## 3. Release integrity

1. **Code signing (Windows).** An unsigned NSIS installer triggers SmartScreen
   warnings and blocks enterprise and university deployment. Options:
   * **SignPath Foundation**: free code signing for qualifying OSS projects. It
     requires a public repo and CI-built releases. **(external application)**
   * **Microsoft Trusted Signing** (Azure): low-cost, identity-validated
     signing. It requires an eligible individual or organisation. **(external)**
   * A standard OV/EV certificate from a CA, which costs more.
   * Recommended: start with SignPath once the repo is public.
2. **macOS (future):** Apple Developer ID plus notarization.
3. **Linux:** signed checksums. Distribute through Flathub if Flatpak is adopted.
4. **Provenance:** build releases only in GitHub Actions, attach SLSA build
   provenance (GitHub artifact attestations), and publish SHA-256 sums. The 0.3.0
   installer was built locally (SHA-256 `A15A435D…C319`), which is acceptable for a
   private preview but not for public releases.
5. **Auto-update:** use the Tauri updater with signed manifests only.

## 4. Name and trademark

* Run a clearance search on "NanoMuck" (USPTO, EUIPO, WIPO Global Brand
  Database, and the Indian trademark registry) before public launch. Check the
  software and semiconductor classes (9 and 42). **(external)**
* If it is clear, file in the main jurisdictions. Later, transfer the mark to the
  foundation or fiscal host so no individual or company controls the brand.
  KiCad's mark followed this pattern after it joined the Linux Foundation.
* Write a trademark policy: forks are welcome, but must not call themselves
  NanoMuck or imply endorsement.

## 5. Security and regulatory baseline

* `SECURITY.md` with a private reporting channel and a disclosure timeline. `SECURITY.md`
  sends reporters to GitHub's private vulnerability reporting. **Open:** the owner has to switch it on in the public
  repository, and no reply time is promised.
* **OpenSSF Best Practices badge**: self-assessment at bestpractices.dev. "Passing"
  is achievable once the repo is public with CI, tests, a vulnerability process
  and signed releases. Target 0.8.
* **OpenSSF Scorecard** GitHub Action on the public repo.
* **EU Cyber Resilience Act (CRA).** Free, non-commercial OSS development is
  largely out of scope. A foundation acting as an *open-source software
  steward* has lighter obligations: a security policy, cooperation with
  authorities, and vulnerability handling. Any company selling NanoMuck
  support or a paid edition becomes a *manufacturer*, with full obligations.
  Reporting duties apply from September 2026 and the main obligations from
  December 2027. Plan the commercial structure with this in mind. **(external)**
* Daemon threat model: localhost-only binding, origin-checked WebSockets,
  per-session terminal tokens and project path containment exist today. They
  need a written threat model and an external review before 1.0.

## 6. Silicon-side credibility

This matters most for "making it big".

1. **Shuttle acceptance.** The strongest trust signal is a design taped out with
   NanoMuck that passes a shuttle's precheck, with the full run bundle
   (inputs, tool versions, logs, hashes) published. SKY130 open shuttles changed
   after the efabless wind-down in 2025. Current open-silicon routes to evaluate
   include:
   * Tiny Tapeout, multi-PDK;
   * IHP SG13G2 open MPW runs;
   * GF180MCU community runs (for example wafer.space);
   * any successor SKY130 programme.

   Verify each provider's current status before planning. **(external)**
2. **PDK provider relationships.** Ask IHP, GlobalFoundries (GF180MCU open
   PDK), SkyWater and the open_pdks maintainers to review the PDK integration.
   Seek listing as a supported flow front end. **(external)**
3. **Upstream alignment.** LibreLane is a FOSSi Foundation project. Contribute
   fixes upstream (for example the chip-flow pad-site and corner issues found
   here) instead of carrying patches.
4. **Reproducible evidence.** Every release ships a public "evidence run" per
   example (DRC/LVS/STA reports, tool versions, hashes) so users can compare.

### Tool qualification (long term)

ISO 26262-8 §11 and DO-254 accept open tools when the *user* qualifies them for
their use case. NanoMuck can make that practical by providing:

* a tool-use and failure-mode analysis;
* a qualification test suite with known-answer designs;
* pinned, reproducible runtimes;
* exported provenance.

This is a candidate commercial offering (a "qualification kit"), as for other
open tools. It is not a claim the tool makes on its own behalf.

## 7. Home for the project

| Option | What it gives | Fit |
| --- | --- | --- |
| Stay independent with a fiscal host (Open Source Collective, Software Freedom Conservancy) | Bank account, donations, legal holder for the trademark | Good first step |
| **FOSSi Foundation** | Home of LibreLane and an open-silicon community; events (Latch-Up, ORConf) | Strong cultural fit |
| **CHIPS Alliance** (Linux Foundation) | Industry members, existing EDA projects (for example Verilator) | Good once industry partners join |
| Linux Foundation project (KiCad route) | Trademark stewardship, neutrality, funding structures | Larger scale; requires traction |

Suggested path:

1. Go public under Apache-2.0 with DCO and a fiscal host.
2. Present at an open-silicon event.
3. Apply to FOSSi or CHIPS Alliance once there are outside maintainers and a
   taped-out reference design.

## 8. Checklist to go public

- [x] Apache-2.0 license, NOTICE with third-party attributions
- [x] CONTRIBUTING, CODE_OF_CONDUCT, GOVERNANCE, SECURITY, ROADMAP
- [x] CI for frontend, daemon and Tauri on Linux
- [ ] Confirm license choice (section 2) and adopt DCO enforcement (GitHub DCO app)
- [ ] Trademark clearance search
- [x] Scrub absolute local paths from committed evidence (`examples/pwm-analog-chip/layout/combined/fullchip-pvt.json`, `core-em-native.log`, `density.log`) and from one working paper of the developers. On 2026-12-15 the private folder prefix in three evidence files was replaced and their fingerprints recomputed. No measured value was changed and no tool was run again. `scripts/personal_data_gate.py` keeps such text out (it runs with the tests and over every release folder that `scripts/release_assets.py` makes; the workflow `windows-installer.yml`, which starts only by hand and makes an unsigned test build, makes its own folder and does not use it yet). The Git history of the private repository still holds the old text, so the public repository starts with one new commit that has no history
- [x] Windows CI job (pytest) and a release workflow that builds the installer on a clean runner and runs a fresh-machine install test (`windows-installer.yml`)
- [ ] Code-sign the installer in that workflow
- [x] SBOM generation in the release workflow (CycloneDX for the daemon environment and the app's npm tree, plus SHA256SUMS)
- [ ] SPDX headers / REUSE lint
- [ ] OpenSSF Scorecard action; Best Practices self-assessment
- [x] Fix the seam DRC of the pad-ring example, the Counter Chip Lab (the ring was inside out; fixed and checked). The example is in the source (`examples/chip-padframe`) and no longer offered for new projects
