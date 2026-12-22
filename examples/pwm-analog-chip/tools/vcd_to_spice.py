"""Turn a simulated PWM bit into both SPICE sources used by this example.

Usage from the project directory: python tools/vcd_to_spice.py PATH/TO/pwm4.vcd
The script updates only the marked VPWM blocks in the two bench files.
"""

from __future__ import annotations

import re
import sys
from decimal import Decimal
from pathlib import Path

TIMESCALE = {
    "fs": Decimal("1e-15"),
    "ps": Decimal("1e-12"),
    "ns": Decimal("1e-9"),
    "us": Decimal("1e-6"),
}
BEGIN = "* BEGIN AUTO PWM"
END = "* END AUTO PWM"


def parse_pwm_vcd(source: str) -> list[tuple[Decimal, int]]:
    match = re.search(r"\$timescale\s+(\d+)\s*(fs|ps|ns|us)\s+\$end", source)
    if not match:
        raise ValueError("VCD timescale is missing or unsupported")
    tick_seconds = Decimal(match.group(1)) * TIMESCALE[match.group(2)]
    declarations = re.findall(r"\$var\s+\w+\s+1\s+(\S+)\s+pwm_out\b", source)
    if not declarations:
        raise ValueError("VCD has no one-bit pwm_out signal")
    symbol = declarations[0]
    tick = 0
    samples: list[tuple[Decimal, int]] = []
    for line in source.splitlines():
        line = line.strip()
        if line.startswith("#"):
            tick = int(line[1:])
        elif len(line) > 1 and line[0] in "01" and line[1:] == symbol:
            sample = (tick_seconds * tick, int(line[0]))
            if samples and samples[-1][0] == sample[0]:
                samples[-1] = sample
            elif not samples or samples[-1][1] != sample[1]:
                samples.append(sample)
    if not samples or samples[0][0] != 0:
        raise ValueError("VCD must define pwm_out at time zero")
    return samples


def voltage_source(samples: list[tuple[Decimal, int]]) -> str:
    points = [(Decimal(0), Decimal("1.8") * samples[0][1])]
    previous = samples[0][1]
    for time, value in samples[1:]:
        if value == previous:
            continue
        before = time - Decimal("1e-12")
        if before > points[-1][0]:
            points.append((before, Decimal("1.8") * previous))
        points.append((time, Decimal("1.8") * value))
        previous = value
    lines = ["VPWM PWM 0 PWL("]
    lines.extend(f"+ {time} {voltage}" for time, voltage in points)
    lines.append("+ )")
    return "\n".join(lines)


def update_netlist(vcd: Path, netlist: Path) -> int:
    samples = parse_pwm_vcd(vcd.read_text(encoding="utf-8"))
    source = netlist.read_text(encoding="utf-8")
    pattern = re.compile(r"(?<=\n)(\* BEGIN AUTO PWM[^\n]*\n).*?(\* END AUTO PWM)", re.S)
    if len(pattern.findall(source)) != 1:
        raise ValueError("Analog netlist must have one marked PWM source block")
    replacement = rf"\g<1>{voltage_source(samples)}\n\g<2>"
    updated = pattern.sub(replacement, source)
    temporary = netlist.with_suffix(".cir.tmp")
    temporary.write_text(updated, encoding="utf-8", newline="\n")
    temporary.replace(netlist)
    return len(samples)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("Usage: python tools/vcd_to_spice.py PATH/TO/pwm4.vcd")
    root = Path(__file__).resolve().parents[1]
    count = update_netlist(Path(sys.argv[1]), root / "analog" / "pwm_rc_ota.cir")
    update_netlist(Path(sys.argv[1]), root / "tb" / "postlayout_pwm.cir")
    print(f"Transferred {count} PWM edges into both analog benches")
