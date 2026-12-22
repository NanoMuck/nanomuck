"""Structural digital review and native STA report navigation; not CDC signoff."""

from __future__ import annotations

import hashlib
import re
from pathlib import Path

from nanomuckd.cdc import start_values
from nanomuckd.freshness import FILES_CHANGED, OTHER_INPUTS, changed_files, staleness
from nanomuckd.job_records import read_record, readable


def _net_names(module):
    """The name in the source of each bit: a port before a signal, a short name before a long."""
    ports = module.get("ports", {})
    nets = {**{name: net for name, net in module.get("netnames", {}).items()
               if not net.get("hide_name")}, **ports}
    named = {}
    for name in sorted(nets, key=lambda name: (name not in ports, len(name), name)):
        for bit in nets[name]["bits"]:
            if isinstance(bit, int):
                named.setdefault(bit, name)
    return named


def structural_review(module, config=None):
    config = config or {}
    names = _net_names(module)

    def name_of(bits):
        return next((names[bit] for bit in bits if bit in names), None)

    def origin(clock):
        if isinstance(clock[0], str) and clock[0].startswith("async:"):
            return f"from the input {clock[0][6:]}, which belongs to no clock"
        return f"from the clock {name}" if (name := name_of(clock)) else "from another clock"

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
                    "signal": name_of(cell["connections"]["Q"]),
                    "clock": name_of(clock),
                    "from": sorted(origin(c) for c in foreign),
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
                        "reset": name_of(cell["connections"][port]),
                        "source": cell.get("attributes", {}).get("src"),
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


# A report of a big chip has 1,000 paths and 13 MB. The list shows 100 of them, from the first part;
# the worst path is looked for in the whole file, and only a file larger than this is named instead.
PATH_BYTES = 4_000_000
REPORT_BYTES = 64_000_000
_SLACK = re.compile(rb"^[ \t]*([-+]?\d+(?:\.\d+)?)[ \t]+slack", re.M | re.I)


def _worst_path(content):
    """The path with the smallest slack in the whole report, and its line."""
    lowest = min(_SLACK.finditer(content), key=lambda match: float(match[1]), default=None)
    start = content.rfind(b"Startpoint:", 0, lowest.start()) if lowest else -1
    if start < 0:
        return None
    (path,) = timing_paths(content[start:lowest.end()].decode(errors="replace")) or [None]
    return path and {**path, "line": content.count(b"\n", 0, start) + 1}


def _timing_files(job_path):
    """The setup and hold reports of the last timing step that a build finished, and whether that
    step came after layout. A step that was stopped has the reports of only some cases. A build that
    was not made by the usual steps gives all its reports."""
    files = sorted(job_path.parent.rglob("*.rpt"))
    steps, usual = {}, False
    for path in files:
        for parent in path.parents:
            step = re.fullmatch(r"(\d+)-openroad-sta(pre|mid|post)pnr", parent.name)
            usual = usual or bool(step)
            if (step and path.name in {"max.rpt", "min.rpt"}
                    and (parent / "state_out.json").is_file()):
                steps.setdefault((step[2] == "post", int(step[1])), []).append(path)
    if not steps:
        return [] if usual else files, False
    last = max(steps)
    return steps[last], last[0]


def _only_tools(job, files_now) -> bool:
    """Whether nothing but the tools is another one since this build: no source is to be blamed."""
    names = changed_files(job, files_now)
    return bool(names) and set(names) <= set(OTHER_INPUTS)


def _whole(job):
    """Whether this build is one of the chip itself: not of one block, not a candidate of an
    experiment, and not a run up to one step (the overview leaves out the same ones)."""
    options = job.get("runOptions") or {}
    return not (job.get("experiment") or job.get("stage") == "partial"
                or options.get("toStep") or options.get("block"))


def timing_inventory(project, projects):
    """The timing paths of the newest build that has them after layout, the worst one first."""
    root = Path(project.root)
    files_now = projects.input_fingerprint(project)
    builds = []
    for job_path in (root / ".wafersmith/runs").glob("*/job.json"):
        job = read_record(job_path)
        if job is None or not readable(job):
            continue
        if (job.get("kind") == "asic_flow" and job.get("projectRoot") == project.root
                and _whole(job)):
            builds.append((str(job.get("createdAt") or ""), job_path, job))
    builds.sort(key=lambda build: (build[0], build[1].as_posix()), reverse=True)
    early = None
    for _, job_path, job in builds:
        files, final = _timing_files(job_path)
        if not files or (early and not final):
            continue
        old = staleness(job, project.descriptor, files_now)
        found = _timing_of(root, projects, project, job_path, job, files, old is None)
        if not found["reports"] and not found["cut"]:
            continue
        found["build"] = {
            "id": job["id"], "createdAt": job.get("createdAt"), "status": job["status"],
            "current": old is None,
            "changed": None if old is None else "tools" if _only_tools(job, files_now)
            else "files" if old == FILES_CHANGED
            else "settings" if job.get("settingsDigest") else "unknown",
            "accepted": (job.get("buildEvidence") or {}).get("accepted"),
            "newest": job_path == builds[0][1], "final": final}
        if final:
            return found
        early = found
    return early or {"reports": [], "truncated": False, "cut": [], "build": None,
                     "worst": {"setup": None, "hold": None}}


def _timing_of(root, projects, project, job_path, job, files, current):
    reports, cut = [], []
    worst = {"setup": None, "hold": None}
    database = next((path.relative_to(root).as_posix()
                     for path in sorted(job_path.parent.rglob("*.odb"))
                     if "/final/odb/" in path.as_posix()), None)
    for path in files:
        if len(reports) >= 100:
            return {"reports": reports, "worst": worst, "cut": cut, "truncated": True}
        relative = path.relative_to(root).as_posix()
        safe = projects._inside_root(project.root, relative)
        size = safe.stat().st_size
        if size > REPORT_BYTES:
            cut.append(relative)
            continue
        content = safe.read_bytes()
        paths = timing_paths(content[:PATH_BYTES].decode(errors="replace"))
        if not paths:
            continue
        if size > PATH_BYTES:
            cut.append(relative)
        kind = {"max.rpt": "setup", "min.rpt": "hold"}.get(path.name)
        corner = path.parent.name if re.match(r"(min|nom|max)_", path.parent.name) else None
        lowest = _worst_path(content) if kind else None
        if lowest and (worst[kind] is None or lowest["slackNs"] < worst[kind]["slackNs"]):
            worst[kind] = {"report": relative, "corner": corner, **lowest}
        reports.append({
            "path": relative,
            "jobId": job["id"],
            "current": current,
            "sha256": hashlib.sha256(content).hexdigest(),
            "paths": paths[:100],
            "corner": corner,
            "kind": kind,
            "slackNs": lowest["slackNs"] if lowest else None,
            "database": database,
        })
    reports.sort(key=lambda item: (item["kind"] != "setup", item["slackNs"] is None,
                                   item["slackNs"] or 0, item["path"]))
    return {"reports": reports, "worst": worst, "cut": cut, "truncated": False}
