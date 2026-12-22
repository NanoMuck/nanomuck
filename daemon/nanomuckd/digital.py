"""Structural digital review and native STA report navigation; not CDC signoff."""

from __future__ import annotations

import hashlib
import re
from pathlib import Path

from nanomuckd.cdc import start_values
from nanomuckd.job_records import read_record, readable


def structural_review(module, config=None):
    config = config or {}
    cells = module.get("cells", {})
    registers = {}
    domains = {}
    unsupported = []
    ports = module.get("ports", {})
    configuration_findings = []
    for port, domain in config.get("inputDomains", {}).items():
        if ports.get(port, {}).get("direction") != "input":
            configuration_findings.append(f"Domain declaration is not an input: {port}")
            continue
        if domain == "async":
            clock = (f"async:{port}",)
        elif ports.get(domain, {}).get("direction") == "input" and len(ports[domain]["bits"]) == 1:
            clock = tuple(ports[domain]["bits"])
        else:
            configuration_findings.append(f"Unknown clock domain {domain} for {port}")
            continue
        for bit in ports[port]["bits"]:
            if isinstance(bit, int):
                domains.setdefault(bit, set()).add(clock)
    for name, cell in cells.items():
        kind = cell["type"]
        if "dff" in kind.lower():
            connections = cell["connections"]
            clock = tuple(connections.get("CLK", []))
            if not clock or "D" not in connections or "Q" not in connections:
                unsupported.append(name)
                continue
            registers[name] = (clock, cell)
            for bit in connections["Q"]:
                if isinstance(bit, int):
                    domains.setdefault(bit, set()).add(clock)
        elif kind.startswith("$") and kind not in {"$assert", "$assume", "$cover"}:
            if any(token in kind.lower() for token in ("latch", "mem", "ff")):
                unsupported.append(name)
        elif not kind.startswith("$"):
            unsupported.append(name)
    # Propagate launching clock domains through combinational fan-in to a fixed point.
    for _ in range(len(cells) + 1):
        changed = False
        for name, cell in cells.items():
            if name in registers or name in unsupported:
                continue
            incoming = set()
            for port, direction in cell.get("port_directions", {}).items():
                if direction == "input":
                    for bit in cell["connections"][port]:
                        incoming.update(domains.get(bit, set()))
            for port, direction in cell.get("port_directions", {}).items():
                if direction == "output":
                    for bit in cell["connections"][port]:
                        if isinstance(bit, int):
                            previous = domains.setdefault(bit, set())
                            if not incoming.issubset(previous):
                                previous.update(incoming)
                                changed = True
        if not changed:
            break
    crossings, resets = [], []
    for name, (clock, cell) in registers.items():
        launching = set()
        for bit in cell["connections"]["D"]:
            launching.update(domains.get(bit, set()))
        foreign = launching - {clock}
        if foreign:
            crossings.append(
                {
                    "cell": name,
                    "destinationClockBits": list(clock),
                    "sourceClockBits": [list(c) for c in sorted(foreign, key=repr)],
                    "source": cell.get("attributes", {}).get("src"),
                    "status": "review_required",
                }
            )
        for port in ("ARST", "SRST"):
            if port in cell["connections"]:
                resets.append(
                    {
                        "cell": name,
                        "kind": port,
                        "bits": cell["connections"][port],
                        "clockBits": list(clock),
                        "releaseSynchronization": "not_proven",
                    }
                )
    synchronizers = []
    for crossing in crossings:
        first = crossing["cell"]
        clock, cell = registers[first]
        q = cell["connections"]["Q"]
        consumers = [
            name
            for name, item in cells.items()
            if any(
                bit in q
                for port, direction in item.get("port_directions", {}).items()
                if direction == "input"
                for bit in item["connections"][port]
            )
        ]
        second = [
            name
            for name in consumers
            if name in registers
            and registers[name][0] == clock
            and registers[name][1]["connections"]["D"] == q
        ]
        if len(q) == 1 and len(consumers) == 1 and len(second) == 1:
            synchronizers.append(
                {
                    "firstStage": first,
                    "secondStage": second[0],
                    "status": "candidate_not_qualified",
                    "reason": "Two-stage single-bit chain with no first-stage fanout; "
                    "requires physical MTBF, reset and protocol review",
                }
            )
            crossing["synchronizerCandidate"] = second[0]
    reset_synchronizers = []
    for first, (clock, cell) in registers.items():
        connections = cell["connections"]
        if connections.get("D") != ["1"] or len(connections["Q"]) != 1 or "ARST" not in connections:
            continue
        consumers = [
            name
            for name, item in cells.items()
            if any(
                bit in connections["Q"]
                for port, direction in item.get("port_directions", {}).items()
                if direction == "input"
                for bit in item["connections"][port]
            )
        ]
        if len(consumers) != 1 or consumers[0] not in registers:
            continue
        second = consumers[0]
        second_clock, second_cell = registers[second]
        second_connections = second_cell["connections"]
        if (
            second_clock != clock
            or second_connections.get("D") != connections["Q"]
            or second_connections.get("ARST") != connections["ARST"]
            or cell.get("parameters") != second_cell.get("parameters")
        ):
            continue
        reset_synchronizers.append(
            {
                "firstStage": first,
                "secondStage": second,
                "clockBits": list(clock),
                "releaseBits": second_connections["Q"],
                "status": "candidate_not_qualified",
            }
        )
    return {
        "scope": "Structural register-to-register CDC and reset inventory",
        "status": "review_required",
        "qualified": False,
        "registerCount": len(registers),
        "registerBitCount": sum(len(cell["connections"]["Q"]) for _, cell in registers.values()),
        "clockDomains": [list(c) for c in sorted({c for c, _ in registers.values()}, key=repr)],
        "crossings": crossings,
        "synchronizerCandidates": synchronizers,
        "resetSynchronizerCandidates": reset_synchronizers,
        "qualificationRequirements": [
            "Clock frequency and asynchronous toggle-rate assumptions",
            "Characterized synchronizer metastability parameters and required MTBF",
            "Physical synchronizer placement and recovery/removal timing",
            "Protocol, reconvergence, multi-bit coherency and reset sequencing verification",
        ],
        "resets": resets,
        "startValues": start_values(module),
        "unsupportedCells": unsupported,
        "configurationFindings": configuration_findings,
        "declaredInputDomains": config.get("inputDomains", {}),
        "unclassifiedInputs": [
            name
            for name, port in ports.items()
            if port["direction"] == "input"
            and name not in config.get("inputDomains", {})
            and tuple(port["bits"]) not in {c for c, _ in registers.values()}
        ],
        "limitations": [
            "Unclassified external inputs have no proven domain relationship",
            "No metastability, reconvergence, handshake or reset-release proof",
            "Synchronizer patterns are not automatically waived",
        ],
    }


def constraints_draft(module, clock, config=None):
    config = config or {}
    ports = module.get("ports", {})
    findings = []
    lines = ["# DRAFT ONLY: review I/O delays, clock uncertainty and domain relationships."]
    if not clock:
        findings.append("No clock configured in asic.clock")
    else:
        port = clock["port"]
        if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", port):
            findings.append("Clock port needs manual Tcl quoting; no SDC generated")
        elif ports.get(port, {}).get("direction") != "input":
            findings.append("Configured clock is not a top-level input")
        else:
            lines.append(
                f"create_clock -name {port} -period {clock['periodNs']:g} [get_ports {{{port}}}]"
            )
            for check in ("setup", "hold"):
                if check in config.get("uncertaintyNs", {}):
                    lines.append(
                        f"set_clock_uncertainty -{check} "
                        f"{config['uncertaintyNs'][check]:g} [get_clocks {{{port}}}]"
                    )
            for name, budget in config.get("ioDelays", {}).items():
                direction = ports.get(name, {}).get("direction")
                if (
                    not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", name)
                    or direction not in {"input", "output"}
                    or name == port
                ):
                    findings.append(
                        f"Cannot constrain unknown, bidirectional or clock port: {name}"
                    )
                    continue
                for limit in ("min", "max"):
                    lines.append(
                        f"set_{direction}_delay -{limit} {budget[limit + 'Ns']:g} "
                        f"-clock [get_clocks {{{port}}}] [get_ports {{{name}}}]"
                    )
    findings.extend(
        [
            "Input/output delay budgets must be provided by the interface owner",
            "No automatic false paths or multicycle exceptions were added",
        ]
    )
    findings.extend(
        f"No delay budget declared for {name}"
        for name, specification in ports.items()
        if specification["direction"] in {"input", "output"}
        and name != (clock or {}).get("port")
        and name not in config.get("ioDelays", {})
    )
    return {
        "scope": "Clock and declared I/O budget assistance, not timing closure",
        "status": "draft",
        "ports": ports,
        "findings": findings,
    }, "\n".join(lines) + "\n"


def timing_paths(text):
    paths = []
    active = None
    for number, line in enumerate(text.splitlines(), 1):
        if line.startswith("Startpoint:"):
            active = {"startpoint": line.split(":", 1)[1].strip(), "line": number}
            paths.append(active)
        elif active and line.startswith("Endpoint:"):
            active["endpoint"] = line.split(":", 1)[1].strip()
        elif active and "slack" in line.lower():
            match = re.search(r"([-+]?\d+(?:\.\d+)?)\s+slack", line, re.I)
            if match:
                active["slackNs"] = float(match[1])
        if active and "slackNs" not in active:
            match = re.fullmatch(r"\s+([A-Za-z_][A-Za-z0-9_./:\[\]$-]*) \(net\)\s*", line)
            if match:
                names = active.setdefault("nets", [])
                if match[1] not in names:
                    names.append(match[1])
    return paths


def timing_inventory(project, projects):
    root = Path(project.root)
    fingerprint = projects.input_fingerprint(project)
    reports = []
    for job_path in (root / ".wafersmith/runs").glob("*/job.json"):
        job = read_record(job_path)
        if job is None or not readable(job):
            continue
        if job.get("kind") != "asic_flow" or job.get("projectRoot") != project.root:
            continue
        for path in sorted(job_path.parent.rglob("*.rpt")):
            relative = path.relative_to(root).as_posix()
            safe = projects._inside_root(project.root, relative)
            if safe.stat().st_size > 4_000_000:
                continue
            content = safe.read_bytes()
            paths = timing_paths(content.decode(errors="replace"))
            if paths:
                reports.append(
                    {
                        "path": relative,
                        "jobId": job["id"],
                        "current": job.get("inputFingerprint") == fingerprint,
                        "sha256": hashlib.sha256(content).hexdigest(),
                        "paths": paths[:100],
                        "database": next(
                            (
                                p.relative_to(root).as_posix()
                                for p in sorted(job_path.parent.rglob("*.odb"))
                                if "/final/odb/" in p.as_posix()
                            ),
                            None,
                        ),
                    }
                )
            if len(reports) >= 100:
                return {"reports": reports, "truncated": True}
    return {"reports": reports, "truncated": False}
