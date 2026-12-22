# Maintenance policy for the first LTS release (proposal)

Date 2026-11-24. Checklist item QUAL-2 of the [LTS release checklist](LTS_RELEASE_CHECKLIST.md); decision 6 of
its [section 7](LTS_RELEASE_CHECKLIST.md#7-decisions-the-owner-must-make) ("who staffs the 12 months of
critical fixes") is what this document asks the owner to take.

> **This is a proposal, not a commitment.** Nothing in it binds anyone until the owner accepts it and names
> who does the work (section 8). Today the project has **one** maintainer, the
> project is "founder-led" ([GOVERNANCE.md](../GOVERNANCE.md)), no signing identity exists, no clean-machine lab
> exists and no tester has been recruited ([LTS_RELEASE_CHECKLIST.md](LTS_RELEASE_CHECKLIST.md#4-re-estimate)).
> A promise of response times that one person cannot keep would be worse than a promise of nothing, so the
> proposal comes with a smaller alternative (section 8, decision 1). The current alpha carries **no support
> promise of any kind** ([SUPPORT_MATRIX.md](SUPPORT_MATRIX.md)). **No version has a support period today**, the release
> candidates included. Whether there will be one, and how long, is the owner's decision.

## 1. What is proposed

For **12 months from the day the owner publishes the LTS release**, the team ships **critical fixes** to that release line
as patch releases, for the platforms the [support matrix](SUPPORT_MATRIX.md) lists as *supported* on that day. Nothing
else is promised: no features, no fixes for preview or exploratory features, no support for unsupported platforms,
no help with a design.

The end date is written on the release page on the day of release and does not move unless the owner decides to
extend it.

## 2. Words used

| Term | Meaning |
| --- | --- |
| **LTS release** | The first release the owner publishes after every gate in [section 6 of the checklist](LTS_RELEASE_CHECKLIST.md#6-gono-go-table-filled-at-each-checkpoint) is green and the [release candidate review](RELEASE_CANDIDATE_REVIEW.md) is signed. Not before. |
| **LTS line** | The LTS release and the patch releases made from it. A patch release changes defects only. |
| **Patch release** | A new installer of the app and its background service as one pair, built from a tag by CI, published by the owner. |
| **Toolchain bundle** | One tested set of tools and PDKs ([TOOLCHAIN_PINNING.md](TOOLCHAIN_PINNING.md)). |
| **Toolchain channel** | How far a bundle has been promoted: LTS, Preview or Custom. |

## 3. What "critical" means

A defect is **critical** when any one of these is true, in a supported feature on a supported platform:

1. **It loses or damages your work**: a project, a recorded run, a toolchain lock, or the managed Linux environment.
2. **It breaks the local trust boundary**: a web page or another program can make the app run something or read
   something it should not ([SECURITY.md](../SECURITY.md); the guard is `daemon/nanomuckd/trust.py`). A vulnerability
   in an upstream tool is reported upstream and is critical here only when it can be exploited **through** NanoMuck.
3. **It says something false about a result.** The app shows *Ready*, *passed* or *accepted* when its own checks did
   not pass (for example ONBOARD-001, which showed Ready before the tools were verified). Honest reporting is the
   product; this is critical even though no data is lost.
4. **It makes a supported workflow impossible with no workaround**: the app cannot be installed, cannot start, or
   cannot complete the benchmark journey (set up, build a GDSII, diagnose a failed run, share a project that
   reproduces) on a supported machine.
5. **The pinned toolchain can no longer be provisioned** because something it pins disappeared upstream (a package
   removed from the archive, a download or a cache gone), so a supported machine cannot be set up at all.

Not critical: a cosmetic or wording fault, slowness short of unusable, a missing feature, anything in a preview or
exploratory feature, an unsupported platform, a defect only an upstream tool has, and a result a design earns or
does not earn (a failed timing check is the tool working).

| Severity | Typical example | Target (section 8, decision 1) |
| --- | --- | --- |
| **S1 critical** | data loss; a false pass; a trust-boundary bypass; cannot install or start | acknowledge in 5 working days; a fix, or a published mitigation, in 30 days |
| **S2 high** | a supported workflow works but is badly impaired, with a workaround | acknowledge in 5 working days; fixed in the next patch release, within 60 days |
| **S3 normal** | a defect with a clear workaround | next minor release; no date |
| **S4 low** | cosmetic, wording, minor | backlog; no date |

[SECURITY.md](../SECURITY.md) promises no reply time today. The times above are a **proposal**: they would hold only if the
staffing in section 8 exists and the owner accepts them.

## 4. What every fix must pass before it is published

A patch release is built and reviewed the way this repository already prepares a candidate, and published only by the
owner:

1. **A regression test** that fails without the fix.
2. **The whole suite and the packaging guards** (`tests/daemon`, the frontend tests, `scripts/alpha-readiness.py`),
   and the release build in release mode: it refuses a tree with uncommitted changes (`scripts/build-windows.ps1`).
3. **The evidence ledger regenerated** (`python scripts/evidence_ledger.py`), and the **release candidate review**
   ([RELEASE_CANDIDATE_REVIEW.md](RELEASE_CANDIDATE_REVIEW.md)) filled in for the patch release, saying at which evidence
   class each claim stands. A patch release is verified at the strongest class that exists on the day (today: S) and
   says so; it never claims more than the lab has shown.
4. **Release files**: the installer, `SHA256SUMS.txt`, the build manifest with its signature status, the SBOMs, and
   release notes that name each fix with its severity. They are made with `scripts/make-release-assets.ps1` and
   published as a whole folder. They are made in the public copy, never in the private repository. The workflow `.github/workflows/windows-installer.yml` only makes an unsigned test build, by hand.
5. **The owner's approval** to publish, recorded in the review. Nothing is published, signed or tagged without it.

## 5. How fixes reach users

| Path | State today | Notes |
| --- | --- | --- |
| **Patch release of the app and service** | works by hand | The user runs the new installer; it asks before it stops a running service. **No release has an updater** and none updates itself: UPD-1 to UPD-4 are open checklist items, and the checklist says UPD-4 (recovery from a failed update) must pass before any automatic install is enabled |
| **Toolchain fix** (a tool or PDK) | **not in any release** | The model exists ([TOOLCHAIN_PINNING.md](TOOLCHAIN_PINNING.md)): a new bundle is a new manifest on the LTS channel, never an edit of a released one. The scheduled upstream audit (TC-6), the promotion gate with maintainer approval (TC-7), staged install (TC-4) and channels in the IDE (TC-3) are open checklist items. Until they are done and tested, a toolchain fix is a new provisioning script in a patch release, and a project locked to the old bundle is **refused with named options**, never silently moved |
| **Security fix** | by hand | Reported privately, fixed privately, released as a patch release with an advisory; reporters credited unless they ask otherwise ([SECURITY.md](../SECURITY.md)) |

The project format and the lock format are frozen inside the line, so a patch release never makes a project unreadable
([PROJECT_FORMAT_AND_UPGRADE_POLICY.md](PROJECT_FORMAT_AND_UPGRADE_POLICY.md)); and rolling back to the previous patch
release is the by-hand procedure in [ROLLBACK_AND_RECOVERY.md](ROLLBACK_AND_RECOVERY.md).

## 6. End of life

* The end date is on the release page from day one.
* The owner announces the end **at least 90 days before** it: on the release page, in the supported-versions table
  of [SECURITY.md](../SECURITY.md) and in the README.
* On the end date the line stops receiving fixes, including security fixes. Its downloads and documentation stay,
  marked unsupported. Projects keep opening in later releases under the project format rules.
* If the people who maintain the line can no longer do so, the owner announces the early end **at least 30 days**
  before it takes effect and says what users should move to.

## 7. Reporting

* **Security.** `SECURITY.md` sends reporters to GitHub's private vulnerability reporting (**Security → Report a
  vulnerability**) on the public repository of the project. The owner has to switch that setting on when the repository is
  made, and a test report has to arrive: **neither has happened yet**.
* **Protected branches.** GitHub offers them for public repositories without a paid plan. They are not set up yet, so an approval in
  the release review ([RELEASE_CANDIDATE_REVIEW.md](RELEASE_CANDIDATE_REVIEW.md)) is the only gate today, and it is a human one.
* **Everything else.** The issue templates (`.github/ISSUE_TEMPLATE`) ask for the version, the platform, the steps and
  the job log.
* **Triage.** A proposed weekly look at every open S1 and S2 item; the people who do it are decision 1.

## 8. Decisions the owner must make

Each decision has a **default if nobody decides**. The default is always the smaller promise.

| # | Decision | Needed because | Default if undecided |
| --- | --- | --- | --- |
| 1 | **Who staffs the 12 months.** At least a primary release owner, a backup who can also publish, and a named security contact. How many hours a week that is has **not been estimated**: the checklist estimates the build-out (about 234 engineer-days) and not the upkeep. Choose **option A** (the targets in section 3) or **option B** (best effort, no response targets, stated on the release page) | One person cannot honour section 3's targets across holidays and illness | Option B |
| 2 | **Where users get releases.** Decided on 2026-12-19: the release page of a public repository in a GitHub organisation of the project's own. The owner makes the organisation; nothing is published before the owner says so | A fix nobody can download is not shipped | Decided |
| 3 | **How a vulnerability is reported, and whether branches can be protected.** Decided on 2026-12-19: GitHub's private vulnerability reporting on that repository. To do by the owner: switch it on, send a test report, protect the main branch | There is no other private channel | Decided; not set up yet |
| 4 | **A signing identity** (checklist INS-2) | Every patch release is unsigned without it; Windows warns on each | Patch releases are unsigned and say `NotSigned` |
| 5 | **A clean-machine lab** (INS-4) | A patch cannot be verified at class C without clean images | Patch releases are verified at the strongest class that exists (S) and say so |
| 6 | **Who reviews the upstream audit** (TC-6, TC-7) once it exists | A toolchain fix needs a human promotion decision | No toolchain channel; toolchain fixes wait for the next release |
| 7 | **KLayout (GPL-3.0-or-later) in the installer** (decision 4 of the checklist). Decided on 2026-12-19: follow the GPL. The finished service program is offered as a whole under GPL-3.0-or-later with its complete source beside every installer; our own source stays Apache-2.0. A lawyer has not looked at it | Each patch release redistributes what the installer carries | Decided; legal advice still advised |
| 8 | **The LTS date and the version name** | The 12 months start on that day | The window does not start |

## 9. What users can rely on today

Nothing under this policy: there is no LTS release. The published prerelease (0.4.0-alpha.4) and the source
(0.5.0-rc.7, an unsigned release candidate for Windows) are experimental and were never tested on a clean machine or by an independent tester. They come with no
support promise ([SECURITY.md](../SECURITY.md), [ALPHA_TESTER_GUIDE.md](ALPHA_TESTER_GUIDE.md)).
