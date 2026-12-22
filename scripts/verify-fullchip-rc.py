"""Run the flattened extracted transistor circuit with its actual PWM logic."""

import argparse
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


async def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--corner", choices=("tt", "ss", "ff"), default="tt")
    parser.add_argument("--temperature", type=float, default=27)
    parser.add_argument("--voltage", type=float, default=1.8)
    parser.add_argument("--stop-us", type=float, default=6.4)
    parser.add_argument("--report", default="fullchip-rc-performance.json")
    args = parser.parse_args()
    if not (
        1.6 <= args.voltage <= 1.95
        and -40 <= args.temperature <= 125
        and 6.4 <= args.stop_us <= 1000
    ):
        parser.error("Conditions exceed this demo's verification envelope")
    if Path(args.report).name != args.report or not args.report.endswith(".json"):
        parser.error("Report must be a JSON filename, not a path")
    os.environ["NANOMUCK_PDK_ROOT"] = (
        "/home/siliconbench/.local/share/siliconbench/ttsky26d-pdk"
    )
    runtime = detect_runtime()
    version = await runtime.tool_version("/usr/bin/ngspice")
    if not version or "ngspice-42" not in version:
        raise RuntimeError("This pinned SKY130 diode profile requires ngspice 42")
    source = ROOT / "layout/combined/fullchip-rc.spice"
    text = source.read_text()
    header = re.search(r"(?im)^\.subckt full_flat ([^\n]*(?:\n\+[^\n]*)*)", text)
    if header is None or not re.search(r"(?im)^R\S+ .* [1-9]", text):
        raise ValueError("Missing native full-chip RC circuit")
    ports = header.group(1).replace("\n+", " ").split()
    if len(ports) != 53:
        raise ValueError("Unexpected full-chip interface")
    mapping = {
        "VDPWR": "VDD",
        "clk": "CLK",
        "rst_n": "RST",
        "ena": "VDD",
        "ui_in[3]": "VDD",
        "ua[0]": "VOUT",
        "ua[1]": "FILTER",
        "uo_out[0]": "PWM",
    }
    # The OTA uses W=2/4 um, L=0.5 um; reject other digital-cell geometries.
    # Bind every terminal monitor to the exact extracted device instance.
    analog_devices = []
    for line in text.splitlines():
        words = line.split()
        if (
            len(words) >= 6
            and words[0].startswith("X")
            and words[5].startswith(("sky130_fd_pr__nfet", "sky130_fd_pr__pfet"))
            and "l=0.5" in words
            and ("w=2" in words or "w=4" in words)
        ):
            analog_devices.append(
                {
                    "instance": words[0],
                    "model": words[5],
                    "terminals": dict(zip("dgsb", words[1:5], strict=True)),
                }
            )
    if len(analog_devices) != 6:
        raise ValueError("Expected exactly six native analog OTA devices")
    signals = [
        "v(CLK)",
        "v(RST)",
        "v(PWM)",
        "v(FILTER)",
        "v(PADOUT)",
        "i(VDD)",
        "v(VOUT)",
        "v(PADMON)",
    ]
    signals.extend(
        sorted(
            {
                f"v(xchip.{node})"
                for device in analog_devices
                for node in device["terminals"].values()
            }
        )
    )
    bench = (
        "* Full extracted transistor/RC chip, half duty, worst specified pad RC\n"
        + text
        + "\n.save "
        + " ".join(signals)
        + "\n"
        + "\n.options method=gear maxord=2\n.control\nset num_threads=1\n.endc\n"
        + f".temp {args.temperature}\nVDD VDD 0 {args.voltage}\n"
        + f"VCLK CLKDRV 0 PULSE(0 {args.voltage} 0 1n 1n 49n 100n)\nRCLK CLKDRV CLK 50\n"
        + f"VRST RSTDRV 0 PULSE(0 {args.voltage} 150n 1n 1n 2m 4m)\nRRST RSTDRV RST 50\n"
        + "RPAD VOUT PADOUT 500\nCPAD PADOUT 0 5p\n"
        + "RMON FILTER PADMON 500\nCMON PADMON 0 5p\nXCHIP "
        + " ".join(mapping.get(port, "0") for port in ports)
        + " full_flat\n"
    )
    projects = ProjectService()
    project = projects.open(str(ROOT / "pwm-analog-chip.sbproj"))
    bench_path = ROOT / f".wafersmith/fullchip-rc-bench-{uuid4().hex[:10]}.cir"
    projects._atomic_write(bench_path, bench)
    project.descriptor["analog"]["netlist"] = bench_path.relative_to(ROOT).as_posix()
    project.descriptor["analog"]["corner"] = args.corner
    project.descriptor["analog"]["analysis"] = {
        "type": "transient",
        "step": "10n",
        "stop": f"{args.stop_us}u",
        "signals": signals,
    }
    job = Job(
        id=f"fullrc-{uuid4().hex[:10]}",
        projectRoot=project.root,
        projectName=project.descriptor["name"],
    )

    async def stage(name, command):
        print(name, flush=True)

    last_progress = 0.0

    async def log(line):
        nonlocal last_progress
        if any(word in line.lower() for word in ("error", "failed", "warning")) or (
            time.monotonic() - last_progress > 10
        ):
            print(line, flush=True)
            last_progress = time.monotonic()

    report_path = ROOT / "layout/combined" / args.report
    projects._atomic_write(
        report_path,
        json.dumps(
            {
                "status": "running",
                "corner": args.corner,
                "temperatureC": args.temperature,
                "voltageV": args.voltage,
                "stopS": args.stop_us * 1e-6,
                "readyForTapeout": False,
                "sourceSha256": hashlib.sha256(source.read_bytes()).hexdigest(),
            },
            indent=2,
        )
        + "\n",
    )
    artifacts = await NgSpiceAdapter(runtime, projects, executable="/usr/bin/ngspice").run(
        job, project, asyncio.Event(), stage, log
    )
    waveform = next(a.path for a in artifacts if a.name == "waveforms.csv")
    with (ROOT / waveform).open() as stream:
        rows = list(csv.DictReader(stream))
    if not rows or float(rows[-1]["time"]) < args.stop_us * 1e-6 * 0.999:
        raise RuntimeError("Simulation stopped before the requested end time")
    pwm = [float(row["v(PWM)"]) for row in rows]
    rising = [
        float(b["time"])
        for a, b in zip(rows, rows[1:], strict=False)
        if float(a["v(PWM)"]) < args.voltage / 2 <= float(b["v(PWM)"])
    ]
    report = {
        "simulator": version,
        "pdkRevision": "0536d02d875c8f67dd7cca3902ac457e62f20005",
        "sourceSha256": hashlib.sha256(source.read_bytes()).hexdigest(),
        "scope": __doc__,
        "status": "completed",
        "corner": args.corner,
        "temperatureC": args.temperature,
        "voltageV": args.voltage,
        "stopS": args.stop_us * 1e-6,
        "padResistanceOhm": 500,
        "padCapacitanceF": 5e-12,
        "samples": len(rows),
        "pwmMinV": min(pwm),
        "pwmMaxV": max(pwm),
        "pwmRisingTimesS": rising,
        "waveform": waveform,
        "readyForTapeout": False,
        "instrumentationVersion": 2,
        "analogDevices": analog_devices,
    }
    projects._atomic_write(report_path, json.dumps(report, indent=2) + "\n")
    print(json.dumps(report), flush=True)


if __name__ == "__main__":
    asyncio.run(main())
