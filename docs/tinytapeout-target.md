# Tiny Tapeout SKY130: analog template notes

> For a **digital** design, use the maintained target profile in
> [TINYTAPEOUT.md](TINYTAPEOUT.md): local pre-flight build with Tiny Tapeout's own
> configuration, profile checks and a repository export. This page covers the analog
> template used by the PWM learning lab.

NanoMuck's recommended first manufacturing target is Tiny Tapeout SKY130.
It matches the current SKY130A examples and supports analog and mixed-signal
custom GDS submissions. This identifies a platform, not a reserved shuttle slot.

Use the official [SKY analog template](https://github.com/TinyTapeout/ttsky-analog-template)
and [analog specifications](https://tinytapeout.com/specs/analog/). Preserve its
license and attribution. NanoMuck does not submit designs or purchase slots.

For a simple 1.8 V design, start with the official 1x2 analog DEF template.
Do not substitute the existing standalone OTA/PWM layout for this template.
The template's pin locations and shapes must remain unchanged. The documented
rules require sequential analog pins starting at ua[0], no metal5 in user layout,
unused digital outputs tied low, and met4 power stripes satisfying the official
width and boundary requirements. Check the live specification before submission.

Learning progression:

1. Simulate and characterize the standalone OTA and Tiny8 examples.
2. Copy the official submission template into a separate project with its notices.
3. Integrate the analog macro and digital wrapper into that physical boundary.
4. Run the template's actual prechecks, DRC/LVS, parasitic simulation and target CI.
5. Retain the exact tool/PDK/template revisions, reports and final GDS/LEF hashes.
6. Only submit after every target check passes and the selected shuttle accepts it.

For `signoff`, set target to `Tiny Tapeout SKY130`, ruleReference to the official
analog-specification URL, and include the exact template revision in your project
documentation. Configure the real native checks with explicit required IDs.
Do not use echo commands as signoff evidence. The current examples are still
standalone learning blocks, not completed Tiny Tapeout submissions.

The [FAQ](https://tinytapeout.com/faq/) explains template licensing and why the
PDK must match the selected shuttle. Pricing and availability require a live
check in Tiny Tapeout's submission application; neither is guaranteed here.
