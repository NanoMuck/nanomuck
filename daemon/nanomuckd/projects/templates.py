"""The example projects: what New project offers, and what stays in the source.

Every example is a folder of ``examples/``. ``RELEASE`` is offered and is packed into the
installed app. ``SOURCE_ONLY`` examples are kept as test material: a service that runs from the
source accepts them, the installed app says that they are not part of it. A project that somebody
made from one of them opens as before, because a project is a copy and does not need its example.

The same samples stand in ``app/src/templates.ts`` (names and descriptions of the create card),
``scripts/build-windows.ps1`` and ``pyproject.toml`` (what is packed).
tests/daemon/test_packaging.py fails when one of them differs from this list.
"""

from __future__ import annotations

# id -> (folder below examples/, project file in it), in the order and the areas of the create card
RELEASE: dict[str, tuple[str, str]] = {
    # Start
    "empty": ("empty", "empty.sbproj"),
    # Digital
    "counter": ("counter", "counter.sbproj"),
    "digital-fifo": ("digital-learning/digital-fifo", "digital-fifo.sbproj"),
    # Analog
    "rc-transient": ("rc-transient", "rc-transient.sbproj"),
    "sky130-ota": ("sky130-ota", "sky130-ota.sbproj"),
    # Mixed signal
    "pwm-analog-lab": ("pwm-analog-lab", "pwm-analog-lab.sbproj"),
    "sine-dac": ("sine-dac", "sine-dac.sbproj"),
    # Thin film
    "microfabrication-process": ("microfabrication-process", "Process Exploration.sbproj"),
    "optical-filter": ("optical-filter", "optical-filter.sbproj"),
    # MEMS and nano
    "pressure-sensor": ("pressure-sensor", "pressure-sensor.sbproj"),
    "nanowire-sensor": ("nanowire-sensor", "nanowire-sensor.sbproj"),
    # Processors
    "ttihp-mcu": ("ttihp-mcu", "ttihp-mcu.sbproj"),
    "tiny8-processor": ("tiny8-processor", "tiny8-processor.sbproj"),
    # AI hardware
    "inference-mac": ("inference-mac", "inference-mac.sbproj"),
    "build-experiment": ("build-experiment", "build-experiment.sbproj"),
    # Process nodes
    "gf180-node": ("gf180-node", "gf180-node.sbproj"),
    "ihp-node": ("ihp-node", "ihp-node.sbproj"),
    # Tape-out
    "ttihp-counter": ("ttihp-counter", "ttihp-counter.sbproj"),
    "ttihp-uart": ("ttihp-uart", "ttihp-uart.sbproj"),
    # Whole chips
    "ws-chip": ("ws-chip", "ws-chip.sbproj"),
    "mcu-chip": ("mcu-chip", "mcu-chip.sbproj"),
}

SOURCE_ONLY: dict[str, tuple[str, str]] = {
    "digital-verification": ("digital-verification", "digital-verification.sbproj"),
    "digital-mux": ("digital-learning/digital-mux", "digital-mux.sbproj"),
    "digital-alu": ("digital-learning/digital-alu", "digital-alu.sbproj"),
    "digital-pwm": ("digital-learning/digital-pwm", "digital-pwm.sbproj"),
    "digital-traffic": ("digital-learning/digital-traffic", "digital-traffic.sbproj"),
    "digital-uart": ("digital-learning/digital-uart", "digital-uart.sbproj"),
    "sky130-cmos-inverter": ("sky130-cmos-inverter", "sky130-cmos-inverter.sbproj"),
    "sky130-inverter": ("sky130-inverter", "sky130-inverter.sbproj"),
    "pwm-analog-chip": ("pwm-analog-chip", "pwm-analog-chip.sbproj"),
    "chip-padframe": ("chip-padframe", "chip-padframe.sbproj"),
    "multi-block": ("multi-block", "multi-block.sbproj"),
    "chip-blocks": ("chip-blocks", "chip-blocks.sbproj"),
    "tt-counter": ("tt-counter", "tt-counter.sbproj"),
    "ttgf-counter": ("ttgf-counter", "ttgf-counter.sbproj"),
    "riscv-ooo": ("riscv-ooo", "riscv-ooo.sbproj"),
    "asap7-counter": ("asap7-counter", "asap7-counter.sbproj"),
}

TEMPLATES = RELEASE | SOURCE_ONLY

# A project from one of these gets the ending of older versions: the sample brings a script that
# looks for its project file itself, knows only that ending, and goes on without the parameters of
# the project when it finds none (inference-mac: ref/gen_vectors.py, project_state).
KEEPS_OLD_ENDING = frozenset({"inference-mac"})
