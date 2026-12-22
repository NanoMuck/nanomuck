"""Characterize actual top-layout capacitances, not an ideal RC schematic.

Digital macro internals are separately verified. PWM drive here is an ideal
test stimulus at the core's 10MHz/16 frequency; this is not transistor cosim
or a full distributed-RC/power-grid signoff certificate.
"""

import asyncio
import csv
import hashlib
import json
import os
import re
import time
from pathlib import Path
from uuid import uuid4

from nanomuckd.adapters import NgSpiceAdapter
from nanomuckd.models import Job
from nanomuckd.projects import ProjectService
from nanomuckd.runtime import detect_runtime

ROOT = Path(__file__).resolve().parents[1] / "examples/pwm-analog-chip"


def make_bench(extracted: str, temperature: int) -> str:
    blocks = re.findall(r"(?ims)^\.subckt\s+(\S+).*?^\.ends[^\n]*", extracted)
    if "extracted_top" not in blocks or "pwm4" not in blocks:
        raise ValueError("Expected the native top and explicit digital boundary")
    selected = re.findall(r"(?ims)^\.subckt\s+(?:extracted_top|pwm4)\b.*?^\.ends[^\n]*", extracted)
    header = re.search(r"(?im)^\.subckt extracted_top ([^\n]*(?:\n\+[^\n]*)*)", extracted)
    ports = header.group(1).replace("\n+", " ").split()
    mapping = {
        "VGND": "0",
        "VDPWR": "VDD",
        "ua[0]": "VOUT",
        "ua[1]": "FILTER",
        "uo_out[0]": "PWM",
        "clk": "0",
    }
    if len(ports) != 53:
        raise ValueError(f"Expected 53 official pins, got {len(ports)}")
    return (
        "* Extracted-capacitance corner characterization; ideal digital stimulus\n"
        + "\n".join(selected)
        + "\n.options method=gear maxord=2\n.control\nset num_threads=1\n.endc\n"
        + f".temp {temperature}\nVDD VDD 0 1.8\n"
        + "VPWM PWM 0 PULSE(0 1.8 12n 1n 1n 800n 1.6u)\n"
        + "CLOAD VOUT 0 100f\n"
        + "XCHIP "
        + " ".join(mapping.get(p, "0") for p in ports)
        + " extracted_top\n"
    )


async def main():
    os.environ["NANOMUCK_PDK_ROOT"] = (
        "/home/siliconbench/.local/share/siliconbench/ttsky26d-pdk"
    )
    runtime = detect_runtime()
    version = await runtime.tool_version("/usr/bin/ngspice")
    if not version or "ngspice-42" not in version:
        raise RuntimeError("This pinned SKY130 diode profile requires ngspice 42")
    source = ROOT / "layout/combined/extracted-capacitance.spice"
    extracted = source.read_text()
    projects = ProjectService()
    report_path = ROOT / "layout/combined/extracted-performance.json"
    # Invalidate old evidence before launching: a failed rerun must never leave
    # a previous layout's successful characterization looking current.
    projects._atomic_write(
        report_path,
        json.dumps(
            {
                "status": "incomplete",
                "sourceSha256": hashlib.sha256(source.read_bytes()).hexdigest(),
                "corners": [],
                "readyForTapeout": False,
            },
            indent=2,
        )
        + "\n",
    )
    project = projects.open(str(ROOT / "pwm-analog-chip.sbproj"))
    project.descriptor["analog"]["analysis"] = {
        "type": "transient",
        "step": "10n",
        "stop": "60u",
        "signals": ["v(PWM)", "v(FILTER)", "v(VOUT)", "i(VDD)"],
    }
    results = []

    async def stage(name, command):
        pass

    last_progress = 0.0

    async def log(line):
        nonlocal last_progress
        if "error" in line.lower() or (time.monotonic() - last_progress > 10):
            print(line, flush=True)
            last_progress = time.monotonic()

    for corner in ("tt", "ss", "ff"):
        for temperature in (-40, 27, 125):
            bench = ROOT / ".wafersmith" / f"extracted-{corner}-{temperature}.cir"
            projects._atomic_write(bench, make_bench(extracted, temperature))
            project.descriptor["analog"]["netlist"] = bench.relative_to(ROOT).as_posix()
            project.descriptor["analog"]["corner"] = corner
            job = Job(
                id=f"pex-{corner}-{temperature}-{uuid4().hex[:8]}",
                projectRoot=project.root,
                projectName=project.descriptor["name"],
            )
            artifacts = await NgSpiceAdapter(runtime, projects, executable="/usr/bin/ngspice").run(
                job, project, asyncio.Event(), stage, log
            )
            waveform = next(a.path for a in artifacts if a.name == "waveforms.csv")
            with (ROOT / waveform).open() as stream:
                rows = list(csv.DictReader(stream))
            if not rows or float(rows[-1]["time"]) < 60e-6 * 0.999:
                raise RuntimeError("Simulation stopped before the requested end time")
            # Evaluate ten complete periods after startup. Time weighting avoids
            # bias from ngspice's adaptive sampling around digital edges.
            data = [r for r in rows if float(r["time"]) >= 44e-6]
            duration = float(data[-1]["time"]) - float(data[0]["time"])

            def average(key, data=data, duration=duration):
                return (
                    sum(
                        (float(a[key]) + float(b[key])) / 2 * (float(b["time"]) - float(a["time"]))
                        for a, b in zip(data, data[1:], strict=False)
                    )
                    / duration
                )

            output = [float(r["v(VOUT)"]) for r in data]
            result = {
                "corner": corner,
                "temperatureC": temperature,
                "outputMeanV": average("v(VOUT)"),
                "outputRippleV": max(output) - min(output),
                "supplyMeanA": -average("i(VDD)"),
                "waveform": waveform,
                "samples": len(rows),
            }
            results.append(result)
            projects._atomic_write(
                report_path,
                json.dumps(
                    {
                        "status": "incomplete",
                        "sourceSha256": hashlib.sha256(source.read_bytes()).hexdigest(),
                        "corners": results,
                        "readyForTapeout": False,
                    },
                    indent=2,
                )
                + "\n",
            )
            print(json.dumps(result), flush=True)
    report = {
        "simulator": version,
        "pdkRevision": "0536d02d875c8f67dd7cca3902ac457e62f20005",
        "status": "completed",
        "scope": __doc__,
        "sourceSha256": hashlib.sha256(source.read_bytes()).hexdigest(),
        "supplyV": 1.8,
        "loadF": 100e-15,
        "pwmPeriodS": 1.6e-6,
        "parasitics": (
            "Native capacitance and coupling >0.1fF; macro overlap adjustment disabled "
            "for explicit digital black box; not distributed resistance"
        ),
        "corners": results,
        "readyForTapeout": False,
    }
    projects._atomic_write(
        ROOT / "layout/combined/extracted-performance.json", json.dumps(report, indent=2) + "\n"
    )


if __name__ == "__main__":
    asyncio.run(main())
