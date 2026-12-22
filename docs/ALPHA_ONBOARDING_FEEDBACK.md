# Fresh-install onboarding fixes

Recorded from the user's Windows alpha.4 installation test on 2026-10-13.
These are next-update requirements, not implemented features.

## ONBOARD-001: Runtime Ready shown before tools are ready

Priority: high. Status: **fixed in 0.5.0-beta.1, from source only** (checklist INS-1: *Ready* needs a completed
run or a passing Verify, and the five parts are shown separately; not tried on a clean machine).

Observed: Runtime Setup showed Ready and a full progress bar with the message
"The managed NanoMuck WSL2 distribution is installed", while tool indicators
were unavailable. A subsequent machine check found state `installing_toolchain`,
active `provision-eda.sh --sky130 --full` and Nix package downloads. The selected
distribution location was `D:\NanoMuck`. The screenshot and machine check
were taken at different times; the precise transition causing the premature
label still needs reproduction.

Expected: distinguish WSL installed, toolchain installing, PDK installing,
verification in progress, partially configured and ready. Distribution existence
alone must not mean the requested toolchain is ready. Show per-component status,
current work and recent progress without requiring users to read technical logs.

Acceptance checks:

- A fresh distribution with no EDA packages never reports full runtime Ready.
- During downloads the view shows installation progress and disables duplicate
  provisioning requests, with a clear explanation.
- Readiness reflects the user's selected tool/PDK combination, not a hardcoded
  requirement that every possible tool must exist.
- Missing, failed and unverified components are distinguishable. Retry/resume
  and detailed diagnostics are available without restarting successful steps.
- The status updates consistently after app restart and after backend reconnect.

## ONBOARD-002: First-launch configuration is hidden in Settings

Priority: high. Status: open (not built in 0.5.0-beta.1: the setup readiness banner and panel, the Repair
button and the [first-run guide](user-guide/FIRST_RUN.md) stand in for the wizard).

Observed: after installing the desktop application, the user had to search
Settings to discover runtime setup. There was no clear guided first-use path.

Expected: on first launch, offer a guided configuration wizard automatically.
Do not automatically install tools, elevate privileges or change machine settings.
Offer Configure now and Skip for now; skipping leaves a visible Setup incomplete
action and contextual explanations for unavailable build actions.

Wizard scope:

1. Choose a design focus: digital, analog, mixed-signal or explore examples.
2. Detect existing runtimes and explain reuse versus creating a managed runtime.
3. Select WSL storage location and show available space and known download/storage
   requirements; distinguish estimates from guaranteed sizes.
4. Choose supported tool combinations and PDKs, versions and paths where supported.
   Explain unsupported version combinations rather than silently accepting them.
5. Review downloads, licensing requirements and any elevation/restart needs before
   explicitly starting installation.
6. Display installation and verification per component; offer recovery on failure.
7. After success, offer a beginner example and a guided simulate/view-results path.

Acceptance checks:

- Clean desktop/profile installation opens the wizard without visiting Settings.
- Wizard resumes interrupted setup and does not repeat completed installations.
- A configured returning user is not forced through onboarding again.
- Configuration remains accessible from a prominent Setup action and Settings.
- Cancel/skip causes no provisioning; errors retain the selected configuration.
- Automated tests cover fresh, skipped, installing, failed, resumed and ready states.
- A packaged Windows clean-install test verifies the actual first-launch experience.

## Implementation boundary

Do not interrupt the user's ongoing runtime installation to implement these fixes.
Preserve projects, historical outputs and the backed-up environment. Include these
items in the next release's onboarding test matrix and document the behavior
change only after implementation and verification.
