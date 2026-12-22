# Governance

NanoMuck is at an early, founder-led stage. This document says how decisions
are made now and how that changes as the community grows. Its aim is a neutral,
long-lived project, in the way KiCad and the open-silicon tool projects are run.

## Roles

* **Users**: anyone using NanoMuck. They shape the project through issues
  and discussions.
* **Contributors**: anyone with a merged change (code, docs, examples, tests,
  translations, design).
* **Maintainers**: contributors with merge rights for one or more areas
  (desktop app, daemon/adapters, runtime/provisioning, PDK and chip flows,
  docs). They are listed in `.github/CODEOWNERS` once they agree to be named.
* **Project lead**: currently the founder. Breaks ties and holds
  the trademark in trust until it moves to a foundation or fiscal host.

## How decisions are made

1. **Everyday changes** go through pull requests. Each PR needs one maintainer
   approval and green CI. Maintainers do not merge their own non-trivial PRs.
2. **Significant changes** need a short design proposal as an issue labelled
   `rfc`, open for at least 7 days. Examples: new adapters or PDKs, project
   format changes, public API changes, new runtime dependencies, licensing
   questions.
3. Decisions aim for **lazy consensus**. If consensus fails, maintainers vote
   (simple majority). The project lead breaks ties.
4. The rules in [CONTRIBUTING.md](CONTRIBUTING.md#design-rules) cannot be waived
   by a single PR. These include: never invent tool output, keep projects portable,
   and keep parsing in the daemon.

## Becoming a maintainer

After sustained, high-quality contributions in an area (typically several months),
an existing maintainer nominates the contributor. They become a maintainer if no
other maintainer objects within 7 days. Inactive maintainers (no activity for 12
months) move to emeritus status.

## Transition plan

* When there are **three or more maintainers from at least two organisations**, a
  Technical Steering Committee replaces the project lead's tie-break.
* The trademark and project assets move to a neutral host (fiscal host or
  foundation). See
  [docs/CERTIFICATION_AND_LICENSING.md](docs/CERTIFICATION_AND_LICENSING.md#7-home-for-the-project).
* Commercial support or hosted offerings by any company, including one founded by
  maintainers, must not gate features of the open-source project.

## Code of conduct

All spaces follow the [Code of Conduct](CODE_OF_CONDUCT.md).
