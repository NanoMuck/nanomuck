# Unified workbench

Open a project and use **Overview** to inspect its evidence, then follow the workflow
navigator. The navigator offers ASIC implementation and layout verification only when
those workflows are configured. Target review/export appears only for a selected target.

## Results and split views

**Results library** lists the recorded outputs of every project run below their run. Search by name, path,
run ID or workflow; filter waveforms, layouts, netlists and reports. Open an artifact in
the existing viewer, or choose **Split →** to keep it beside the current design or native
workspace. The split-width slider adjusts the two panes. Close split removes the second
pane. **Design focus** hides the library and split; **Review workspace** opens results and
the Problems dock. These are workspace presets, not arbitrary drag-and-drop docking.

Per-project output tabs (up to twelve), library visibility, pinned output and split ratio
are stored locally and restored on reopening. Only run IDs and artifact references are
stored, never unsaved source content. Deleted runs cannot be restored. The library also
shows failed/cancelled runs and their last 100 recorded log lines. Outputs in the library
are historical: use Overview for freshness, and do not interpret a file's existence as
a passing check.

## Problems, parameters and comparison

The Problems dock collects RTL findings, target settings, ASIC checks, stale results,
failed/cancelled analog, digital verification, CACE, Monte Carlo, extraction and target
check jobs, and native-session failures. Report navigation is available for recorded
jobs; precise source/geometry locations require structured output from the tool and are
not guessed from arbitrary log text.

Project build settings remain the shared schema-driven parameter editor. Modified
sections show a rerun notice before applying. Units are shown for explicitly unit-named
fields, schema defaults only when supplied, and LibreLane variables retain their actual
catalogue defaults and units. Device geometry stays in native tools, not a duplicate
editor. Applying validates the project but never starts a workflow.

**Runs → vs previous** compares ASIC settings/files, recorded timing, area, cell count,
utilization, wirelength, DRC count and check statuses. Missing measurements remain missing;
deltas do not imply improvement. Arbitrary analog measurement comparison is not yet
included in this ASIC comparison endpoint; experiment results retain their own comparison.

## Selection and native sessions

Waveform and supported native net selections feed a common Selected indicator and the
existing cross-probe resolver. Select the indicator to reopen references, or clear it.
Exact native highlighting remains dependent on each tool's existing bridge. This does
not implement universal synchronized selection or exact STA-path highlighting.

Failed or exited native sessions offer an explicit new-session action. Unsaved native
edits cannot be recovered; sessions are never silently restarted. Saved files remain in
the project. Build identity and tool versions are accessible from the workspace; an API
version mismatch is shown as a warning. Packaged desktop verification is separate from
frontend/daemon integration tests.
