"""Structural digital review and native STA report navigation; not CDC signoff."""

from __future__ import annotations

import hashlib
import re
from pathlib import Path

from nanomuckd import corner_table, slow_path, wire_view
from nanomuckd.cdc import start_values, without_reset
from nanomuckd.clock_net import AT_ONCE, WHY, ClockNet, and_so_on, memory_report
from nanomuckd.constraints import timing_text
from nanomuckd.freshness import FILES_CHANGED, OTHER_INPUTS, changed_files, staleness
from nanomuckd.job_records import read_record, readable
from nanomuckd.timing_check import clock_of, is_check, out_of_date, part_run, slow_corner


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

    net = ClockNet(module)
    # A register that an output shows has two names, and its own is the one in the source.
    own_names = _net_names({"netnames": {name: item for name, item in module.get(
        "netnames", {}).items() if name not in module.get("ports", {})}})

    def register(cell):
        bits = cell["connections"]["Q"]
        return next((own_names[bit] for bit in bits if bit in own_names), name_of(bits))

    def called(clock):
        return name_of(clock) or f"net {clock[0]}"

    def origin(clock):
        if isinstance(clock[0], str) and clock[0].startswith("async:"):
            return f"from the input {clock[0][6:]}, which belongs to no clock"
        return f"from the clock {name}" if (name := name_of(clock)) else "from another clock"

    cells = module.get("cells", {})
    registers = {}
    domains = {}
    not_read = net.not_read(name_of)
    unsupported = [item["cell"] for item in not_read]
    skipped = set(unsupported)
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
        if "dff" in cell["type"].lower() and name not in skipped:
            connections = cell["connections"]
            clock = tuple(connections["CLK"])
            registers[name] = (clock, cell)
            for bit in connections["Q"]:
                if isinstance(bit, int):
                    domains.setdefault(bit, set()).add(clock)
    # A memory: its ports with a clock work as registers. What it holds belongs to the clocks that
    # write it: a mark with its name goes with it to the registers that take it over.
    memory_ports, marks = [], set()
    for memory in net.memories:
        if not memory.understood:
            continue
        mark = (f"memory:{memory.name}",)
        marks.add(mark)
        for port in memory.reads:
            for bit in port.data if port.clock is not None else ():
                if isinstance(bit, int):
                    domains.setdefault(bit, set()).add((port.clock,))
        memory_ports += [(memory, mark, port, True) for port in memory.writes]
        memory_ports += [(memory, mark, port, False) for port in memory.reads]

    def launching(bits):
        return set().union(*(domains.get(bit, ()) for bit in bits))

    def arrive(bits, incoming):
        """Whether these domains are new for one of the nets."""
        new = [bit for bit in bits
               if isinstance(bit, int) and not incoming <= domains.setdefault(bit, set())]
        for bit in new:
            domains[bit].update(incoming)
        return bool(new)

    # Propagate launching clock domains through combinational fan-in to a fixed point.
    for _ in range(len(cells) + 1):
        changed = False
        for name, cell in cells.items():
            if name in registers or name in skipped or cell["type"].startswith("$mem"):
                continue
            directions = cell.get("port_directions", {}).items()
            incoming = launching(bit for port, direction in directions if direction == "input"
                                 for bit in cell["connections"][port])
            for port, direction in directions:
                if direction == "output":
                    changed = arrive(cell["connections"][port], incoming) or changed
        for _memory, mark, port, _writes in memory_ports:
            if port.data and port.clock is None:
                changed = arrive(port.data, launching(port.inputs) | {mark}) or changed
        if not changed:
            break
    crossings, resets, readers = [], [], {}

    def take_over(clock, incoming, reader):
        """The clocks from which a register of ``clock`` takes a value, without its own. What comes
        out of a memory is noted for the memory."""
        for mark in incoming & marks:
            readers.setdefault((mark[0][7:], clock), set()).add(reader)
        return incoming - {clock} - marks

    def crossing(name, clock, foreign, source, signal, **more):
        return {
            "cell": name,
            "destinationClockBits": list(clock),
            "sourceClockBits": [list(c) for c in sorted(foreign, key=repr)],
            "source": source,
            "status": "review_required",
            "signal": signal,
            "clock": name_of(clock),
            "from": sorted(origin(c) for c in foreign),
            **more,
        }

    ports_of = {}
    for memory, _mark, port, writes in memory_ports:
        if port.clock is None:
            continue
        clock = (port.clock,)
        reader = name_of(port.data) or f"memory {memory.name}"
        if not writes:
            readers.setdefault((memory.name, clock), set()).add(reader)
        foreign = take_over(clock, launching(port.inputs), reader)
        ports_of.setdefault((memory.name, clock, writes), (memory, reader, set()))[2].update(
            foreign)
        if any(isinstance(bit, int) for bit in port.reset):
            resets.append({
                "cell": memory.name, "kind": "ARST", "bits": list(port.reset),
                "nets": tuple(bit for bit in port.reset if isinstance(bit, int)),
                "clockBits": list(clock), "releaseSynchronization": "not_proven",
                "reset": name_of(port.reset), "source": memory.src})
    for (name, clock, writes), (memory, reader, foreign) in ports_of.items():
        if foreign:
            crossings.append(crossing(name, clock, foreign, memory.src,
                                      f"The memory {name}" if writes else reader, memory=name))
    for name, (clock, cell) in registers.items():
        q = cell["connections"]["Q"]
        reader = register(cell) or name
        foreign = take_over(clock, launching(cell["connections"]["D"]), reader)
        if foreign:
            crossings.append(crossing(name, clock, foreign,
                                      cell.get("attributes", {}).get("src"), register(cell)))
        # A word of a memory that resets the register is taken over, too: at once.
        take_over(clock, launching(bit for port in (*AT_ONCE, "AD")
                                   for bit in cell["connections"].get(port, ())), reader)
        nets = tuple(bit for port in AT_ONCE for bit in cell["connections"].get(port, ())
                     if isinstance(bit, int))
        for port in (*AT_ONCE, "SRST"):
            if port in cell["connections"]:
                resets.append(
                    {
                        "nets": nets if port != "SRST" else (),
                        "cell": name,
                        "register": reader,
                        "kind": port,
                        "bits": cell["connections"][port],
                        "clockBits": list(clock),
                        "releaseSynchronization": "not_proven",
                        "reset": name_of(cell["connections"][port]),
                        "source": cell.get("attributes", {}).get("src"),
                    }
                )
    synchronizers, links = [], []
    for item in crossings:
        clock, cell = registers.get(item["cell"], (None, None))
        if cell is None or item.get("memory"):
            item["why"] = "memory"
            continue
        behind, second, faults, shown = [], set(), set(), set()
        for d, q in zip(cell["connections"]["D"], cell["connections"]["Q"], strict=True):
            away = launching([d]) - {clock}
            if not away:
                continue
            source, selects = net.way(d)
            follows, fault, seen = net.second(q, lambda name, here=clock: registers.get(
                name, (None,))[0] == here)
            plain = away == domains.get(source) and len(away) == 1 and (
                source not in net.driver or net.driver[source][0] in registers
            ) and launching(selects) <= {clock}
            faults |= {fault if plain else "logic"} - {None}
            second.add(follows if plain else None)
            shown |= seen
            behind.append(source)
        item["bits"] = len(behind)
        item["why"] = next((fault for fault in WHY if fault in faults), "shown" if shown else None)
        if item["why"] == "shown":
            item["shownBy"] = sorted(shown)
            item["second"] = and_so_on(sorted({register(cells[name]) for name in second}))
        if len(second) != 1 or None in second:
            continue
        (second,) = second
        item["gray"] = net.gray(behind)
        if not shown:
            item["synchronizerCandidate"] = second
            synchronizers.append(
                {
                    "firstStage": item["cell"],
                    "secondStage": second,
                    "bits": len(behind),
                    "status": "candidate_not_qualified",
                    "reason": "Two-stage single-bit chain with no first-stage fanout; "
                    "requires physical MTBF, reset and protocol review" if len(behind) == 1 else
                    f"Two-stage chain of {len(behind)} bits with no first-stage fanout; requires "
                    "Gray code or a handshake, physical MTBF, reset and protocol review",
                }
            )
        links += [{"signal": name_of(behind) or item["signal"], "from": called(tuple(source)),
                   "to": called(clock), "bits": len(behind), "gray": item["gray"]}
                  for source in item["sourceClockBits"]]
    choosers = {}
    for memory, _mark, port, writes in memory_ports:
        if not writes and port.clock is None:
            choosers.setdefault(memory.name, set()).update(
                clock for clock in launching(port.inputs) if not isinstance(clock[0], str))
    memories, between = memory_report(
        net.memories, readers, lambda bit: (bit,), called, links, choosers)
    # Two or more registers in a row that bring the end of a reset to their clock, and for each
    # reset whether it ends in step with the clock of its register: clock_net.py judges both.
    reset_synchronizers = [
        {
            "firstStage": first,
            "secondStage": second,
            "clockBits": list(registers[first][0]),
            "releaseBits": [cells[name]["connections"]["Q"][at] for name, at in behind],
            "status": "candidate_not_qualified",
        }
        for (first, _), *behind in net.reset_synchronisers for second, _ in behind[:1]
    ]
    ends = {(item.cell, item.nets): item.kind for item in net.resets()}
    for item in resets:
        item["ends"] = ends.get((item["cell"], item.pop("nets")), "step")
        item["inStep"] = item["ends"] == "step"
        item["clock"] = name_of(item["clockBits"])
    clocks = {c for c, _ in registers.values()} | {
        (port.clock,) for _, _, port, _ in memory_ports if port.clock is not None}
    unclassified = [
        name
        for name, port in ports.items()
        if port["direction"] == "input"
        and name not in config.get("inputDomains", {})
        and tuple(port["bits"]) not in clocks
    ]
    # With one clock there is one answer to propose. It is no finding: only the person knows if an
    # input is a button. An asynchronous reset is a question of its own.
    clock_names = sorted(called(clock) for clock in clocks)
    asynchronous = {bit for item in resets if item["kind"] != "SRST" for bit in item["bits"]}
    one = clock_names[0] if len(clock_names) == 1 else None
    proposed = {name: one for name in unclassified if not asynchronous & set(ports[name]["bits"])
                } if ports.get(one, {}).get("direction") == "input" else {}
    return {
        "scope": "Structural register-to-register CDC and reset inventory",
        "status": "review_required",
        "qualified": False,
        "registerCount": len(registers),
        "registerBitCount": sum(len(cell["connections"]["Q"]) for _, cell in registers.values()),
        "clockDomains": [list(c) for c in sorted(clocks, key=repr)],
        "clocks": clock_names,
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
        "withoutReset": without_reset(module),
        "memories": memories,
        "memoryCrossings": between,
        "notRead": not_read,
        "unsupportedCells": unsupported,
        "configurationFindings": configuration_findings,
        "declaredInputDomains": config.get("inputDomains", {}),
        "unclassifiedInputs": unclassified,
        "proposedInputDomains": proposed,
        "limitations": [
            "Unclassified external inputs have no proven domain relationship",
            "No metastability, reconvergence, handshake or reset-release proof",
            "No proof that a word of a memory between two clocks is read only after it was written",
            "Synchronizer patterns are not automatically waived",
        ],
    }


def constraints_draft(module, clock, config=None, top="", pdk=None, scl=None, overrides=None):
    """The timing file of the table in Project settings, as a draft, and what it leaves out."""
    ports = module.get("ports", {})
    made = timing_text(top, {name: {**port, "width": len(port["bits"])}
                             for name, port in ports.items()}, clock, config, pdk=pdk, scl=scl,
                       overrides=overrides)
    findings = [
        *([made.clock] if made.clock else []),
        *(f"Cannot constrain unknown, bidirectional or clock port: {name}"
          for name in made.strange),
        "Input/output delay budgets must be provided by the interface owner",
        "No automatic false paths or multicycle exceptions were added",
        *(f"No delay budget declared for {name}" for name in made.without),
    ]
    return {
        "scope": "Clock and declared I/O budget assistance, not timing closure",
        "status": "draft",
        "ports": ports,
        "findings": findings,
    }, ("# DRAFT ONLY: review I/O delays, clock uncertainty and domain relationships.\n"
        + made.text)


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
    return not (job.get("experiment") or part_run(job) or options.get("block"))


def timing_inventory(project, projects):
    """The timing paths of the newest build that has them after layout, the worst one first.

    ``check`` has those of a run that stopped before the layout, in the same shape: of the newest
    one, and only when no build with paths came after it. They are an estimate beside the paths of a
    build and never take their place. ``slow`` says what can be done about a case that is too slow
    in an accepted build, ``clock`` where the period of the next build is written. ``corners`` is
    the table of every case that the step of these paths looked at, ``wires`` what wire_view.py says
    about the wires over a limit."""
    root = Path(project.root)
    files_now = projects.input_fingerprint(project)
    builds, checks = [], []
    for job_path in (root / ".wafersmith/runs").glob("*/job.json"):
        job = read_record(job_path)
        if job is None or not readable(job):
            continue
        if job.get("kind") != "asic_flow" or job.get("projectRoot") != project.root:
            continue
        found = (str(job.get("createdAt") or ""), job_path, job)
        if _whole(job):
            builds.append(found)
        elif is_check(root, job):
            checks.append(found)
    for found in (builds, checks):
        found.sort(key=lambda build: (build[0], build[1].as_posix()), reverse=True)
    answer = _of_builds(root, project, projects, files_now, builds)
    since = (answer["build"] or {}).get("createdAt") or ""
    answer["check"] = _of_checks(root, project, projects, files_now,
                                 [check for check in checks if check[0] > since])
    shown = answer["build"] or {}
    answer["slow"] = next((slow_corner(project, job) for _, _, job in builds
                           if shown.get("accepted") and job["id"] == shown["id"]), None)
    answer["clock"] = clock_of(project)
    answer["wires"] = wire_view.describe(project, (job for _, _, job in builds), shown.get("id"))
    return answer


def _state_of(job, project, files_now):
    """Whether the run still speaks about the project, and what changed when it does not."""
    old = staleness(job, project.descriptor, files_now)
    if part_run(job):
        old = out_of_date(project, job, old)
    return {"id": job["id"], "createdAt": job.get("createdAt"), "status": job["status"],
            "current": old is None,
            "changed": None if old is None else "tools" if _only_tools(job, files_now)
            else "files" if old == FILES_CHANGED
            else "settings" if job.get("settingsDigest") else "unknown"}


def _of_checks(root, project, projects, files_now, checks):
    for _, job_path, job in checks:
        files, _final = _timing_files(job_path)
        state = _state_of(job, project, files_now)
        found = _timing_of(root, projects, project, job_path, job, files, state["current"])
        if not found["reports"] and not found["cut"]:
            continue
        phase = re.search(r"-openroad-sta(pre|mid|post)pnr/", files[0].as_posix())
        return {**found, "corners": corner_table.of_reports(files, job),
                "build": {**state, "accepted": None, "newest": job_path == checks[0][1],
                                   "final": False, "phase": phase[1] if phase else None}}
    return None


def _of_builds(root, project, projects, files_now, builds):
    early = None
    for _, job_path, job in builds:
        files, final = _timing_files(job_path)
        if not files or (early and not final):
            continue
        state = _state_of(job, project, files_now)
        found = _timing_of(root, projects, project, job_path, job, files, state["current"])
        if not found["reports"] and not found["cut"]:
            continue
        found["build"] = {**state, "accepted": (job.get("buildEvidence") or {}).get("accepted"),
                          "newest": job_path == builds[0][1], "final": final}
        found["corners"] = corner_table.of_reports(files, job)
        if final:
            return found
        early = found
    return early or {"reports": [], "truncated": False, "cut": [], "build": None, "corners": None,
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
    for lowest in worst.values():  # in the names of the source, where they are known
        if lowest and lowest["corner"]:
            report = root / lowest["report"]
            if named := slow_path.describe(report.parent.parent, lowest["corner"], report.name):
                lowest |= {"from": named["from"], "to": named["to"]}
    reports.sort(key=lambda item: (item["kind"] != "setup", item["slackNs"] is None,
                                   item["slackNs"] or 0, item["path"]))
    return {"reports": reports, "worst": worst, "cut": cut, "truncated": False}
