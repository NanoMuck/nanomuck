# Native full-chip PVT and reliability review

This verification uses the unchanged, flattened transistor circuit and native
distributed wiring RC of the PWM analog example. It does not replace the digital
core with an ideal PWM source. The separate extracted-capacitance report does
use an ideal source and must not be substituted for these results.

## Conditions and pass criteria

### Export-only recovery

If a native run finished but could not export an extracted bracketed bus node,
use `python scripts/verify-fullchip-pvt.py --retry-export-failures --wait-for-running-batch`.
This waits for the existing exclusive runner lock without stopping any simulator,
then retries only terminal cases with the known ngspice syntax/export failure.
The source hash and PDK revision must still match. Other failures are preserved,
and a partial/unknown batch is refused. Previously successful cases are not
scheduled again. Recovery reruns the settling checks and updates the reliability
review; it never changes a failure into a pass merely because a process exited.
The failed run had no raw waveform backup, so its long simulation cannot be
reconstructed from the progress log. Already-running old drivers may still fail
at export; newly launched drivers use quoted bracketed node names.

- Process: tt, ss, ff. Temperature: -40, 27, 125 C. Supply: 1.6, 1.8, 1.95 V.
  The Cartesian product contains 27 independent simulations.
- 10 MHz clock, half duty, 50-ohm clock/reset drivers, and a 500-ohm/5-pF
  external path on each analog pad. Pad loading is a conservative benchmark,
  not an extracted shuttle assembly.
- Each run starts from its own operating point/reset. Transient length is
  60 us, extended to 120/240 us only if it has not settled.
- Settling requires three consecutive 1.6-us PWM periods to agree within
  1 mV in output mean, minimum and maximum. Period boundaries are interpolated
  so differences in the simulator's adaptive step positions do not bias means.
- Functional checks require valid voltage-scaled logic levels and PWM period
  within 1%. Analog checks monitor all four terminals of six native OTA MOS
  devices and both analog pad branch currents. Missing monitoring cannot pass.
- Device voltage limits follow the public 1.8-V model envelope; pad current
  must remain at or below 4 mA. These are observed simulation checks, not
  lifetime limits or an ESD test.

Ngspice 42 is required by the pinned diode model conventions. The target PDK
revision is `0536d02d875c8f67dd7cca3902ac457e62f20005`. Global PDK files are
not modified. Only selected output vectors are retained; no circuit element
is removed to reduce memory consumption.

## Running and inspecting

From the repository, with its Python environment and `PYTHONPATH=daemon`:

```text
python scripts/verify-fullchip-pvt.py --jobs 3
python scripts/review-chip-reliability.py
```

The runner uses an exclusive lock, checkpoints after each case, and reuses
only completed, settled, stress-checked results with matching source and
waveform hashes. A failed case remains failed. Do not start a second runner.
After an interrupted runner, verify its process and its simulator children
have stopped before removing `layout/combined/pvt/runner.lock` and resuming.
Source/model or operating-condition changes require rerunning relevant tests.

Outputs under `examples/pwm-analog-chip/layout/combined/`:

- `fullchip-pvt.json`: batch state and per-case report fingerprints.
- `fullchip-pvt-*.json`: exact simulated conditions and checks.
- `pvt/*.csv`: preserved completed waveforms, viewable inside NanoMuck.
- `pvt/*.log`: native simulator output; previous attempts remain in the log.
- `reliability-review.json`: hash-checked timing and electrical evidence plus
  explicit qualification gaps.

`scripts/finalize-fullchip-pvt.py` can wait for an existing batch to terminate
and then refresh the reliability review. Failed and passed batches both get
a review; failure is not hidden or converted into acceptance.

## Native core DC current screen

The PDK audit now reads current-density rules embedded in the native technology
LEF, rather than searching filenames alone. The recorded rules include DC wire
limits and per-cut via limits with a 90 C junction-temperature comment. The audit
preserves the source hash and rule text in `pdk-reliability-resources.json`.

`scripts/native-core-em.tcl` replays the existing digital-core database and
parasitics in OpenROAD PDNSim with native EM current reporting. Then run:

```text
python scripts/review-native-core-em.py
python scripts/review-chip-reliability.py
```

The resulting `core-em-screen.json`, two `core-*-em.csv` files, and native log
preserve actual segment currents. This is a nominal, library-power-based DC
screen of the digital core only. It assumes the technology LEF declared wire
width is a lower bound and one weakest cut for via edges; it does not measure
each segment's geometry. The core replay uses its original library, while the
screen uses the target PDK's recorded rules. It is not target-library re-signoff.
Dynamic/RMS/peak currents, full-chip supply routing, temperature/lifetime
derating, and exact via geometry remain outside this screen.

No approved aging or assembled-chip HBM/CDM qualification package was located.
Do not replace those inputs with illustrative models or infer ESD qualification
from the presence of ESD-named cells. Provider-approved inputs and assembly
evidence are required before recording those qualifications as passed.

## Qualification boundary

The recorded nine-corner STA/IR evidence covers the digital physical macro.
Top-level functional transient tests do not constitute a full static timing
certificate. The stress sweep covers the analog devices, not every internal
standard-cell transistor. Supply power is not a per-wire/via current-density
analysis. ESD, latch-up, aging, package/shuttle PDN behavior, and lifetime
qualification require their own approved models, decks and mission profile.
All reports retain `readyForTapeout: false`.

The review can be completed with unresolved findings. It must not be described
as passed reliability qualification or shuttle acceptance. Refresh the native
verification manifest and rebuild the installer only after the changing batch
evidence has finished; do not bundle a running snapshot as final evidence.

Primary references:

- https://tinytapeout.com/specs/analog/
- https://github.com/google/skywater-pdk/blob/main/docs/rules/device-details.rst
- https://ngspice.sourceforge.io/docs/ngspice-42-manual.pdf
