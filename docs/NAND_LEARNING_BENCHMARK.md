# Learning benchmark: from NAND to the NanoMuck workflow

This is a beginner usability/regression benchmark, not an official Nand2Tetris
implementation, an EDA performance score or fabrication qualification. The course
roadmap uses original guidance; the full course remains in the authors' official tools.

## What a newcomer should be able to demonstrate

| Checkpoint | Observable outcome | Evidence boundary |
| --- | --- | --- |
| Explore | Toggle all NAND input pairs and predict each output | Actual local scalar logic evaluation |
| Debug | Try a wrong circuit, inspect a differing row and trace a chosen wire | No completed course solutions supplied |
| Build | Complete the six original gate/addition labs | Current full truth-table checks, not imported pass flags |
| Recover | Export, reload, import and download a current HDL draft | Local and official tools have separate storage |
| Orient | Navigate the eight IDE missions in a narrow or docked workspace | Mission navigation never implies verified completion |
| Verify RTL | Create Counter, read its testbench, save and explicitly simulate | Verilator/runtime needed, teaching HDL is not RTL |
| Inspect implementation | Explicitly build, then open netlist, reports and native layout | Use recorded outputs; no need to rebuild to inspect |
| Review | Reopen historical findings and export them | Review scan coverage and raw reports too |
| Branch out | Use RC, SKY130 inverter and PWM examples for analog/mixed-signal practice | Project/tool prerequisites apply; separate from course |
| Handoff | Explain remaining target-specific manufacturing requirements | No inferred tapeout readiness |

## Automated baseline

- Frontend tests exercise real engine values, stale prediction invalidation, actual
  selected-net connections, dependency invalidation, damaged storage and tool navigation.
- Browser tests cover source edits, failed rows, backups/reload, wire diagrams and real
  Results navigation, plus narrow-window and narrow-tile layouts.
- Production build/type checking must pass.
- No learning test initiates synthesis, provisioning or a native EDA session.

Run `npm test`, `npm run build`, then
`npm --workspace app run e2e -- --grep "NAND|learning journey"`.

## Manual alpha acceptance still required

Have a new learner attempt each checkpoint without verbal help. Record confusing labels,
time to first correct explanation, recovery mistakes and unreachable controls. Test both
themes, keyboard-only use and the packaged Windows app. Separately verify WSL onboarding,
actual simulation/build artifacts, native viewers and official embedded-tool behavior.
Passing browser tests is not evidence these desktop/runtime checkpoints passed.

Remaining larger scope: local buses/sequential logic/full computer execution, a deliberate
teaching-HDL-to-RTL bridge, measured engineering-mission completion and target-qualified
chip checks. None are implied by this onboarding benchmark.
