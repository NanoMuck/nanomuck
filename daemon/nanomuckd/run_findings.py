"""Read-only historical run review. Tool warnings never establish signoff status."""

from __future__ import annotations

import json
import mmap
import re
import xml.etree.ElementTree as ET
from collections.abc import Callable, Iterator
from pathlib import Path

from nanomuckd.adapters import known_messages
from nanomuckd.flow_steps import is_readable_file
from nanomuckd.models import Job

# A signal may be called "error": "\\error" and "receiver.error" (Yosys) or "error (net)" (OpenSTA)
# are names in a list, not messages. With a colon behind it the word counts in any case.
WARNING = re.compile(
    r"(?:(?:(?<![\\.])\b|\b(?=\w+\s*:))(WARNING|ERROR|FATAL)\b(?! \(net\))"
    r"|%(Warning|Error)(?:-[A-Z0-9_]+)?)(?:\s*[:\]])?\s*(.*)",
    re.I,
)
# What may differ between two lines of one kind: text in quotes, and words with a digit, a path or
# an underscore. The code of a message ("EST-0026]") belongs to the kind.
NAMES = re.compile(r"\"[^\"]*\"|(?<!\w)'[^']*'|(?<!\S)(?!\S+-\d+\])\S*[\d_/\\$]\S*")
# Magic, Netgen and Yosys say at the top of a log which version they are.
OWN_VERSION = re.compile(
    r"(?m)^ ?(?:(?P<magic>Magic \d+\.\d+ revision \d+)|(?P<netgen>Netgen [\d.]+) compiled"
    r"|(?P<yosys>Yosys [\d.]+) )"
)
RUNTIME_TOOLS = ("yosys", "openroad", "klayout", "magic", "netgen")
MAX_LOG_BYTES = 8_000_000  # Magic writes 2.5 MB about the metal fill of one whole chip
# The timing tool writes up to 41 MB per log of a whole chip, and 515 MB in all logs together. A
# longer log is read in pieces, and only the pieces that can hold a message are taken apart.
MAX_SCAN_BYTES = 256_000_000
MAX_SCAN_TOTAL = 2_000_000_000
MESSAGE_WORDS = re.compile(rb"warning|error|fatal")
MAX_FILES = 1500
MAX_EVENTS = 5000
MAX_ALIKE = 20  # different lines of one kind in a step, before they share one record


def _versions(job: Job, lines: list[str], path: str) -> dict[str, str]:
    """The tool versions that count for one log: what the tool says itself, then the record."""
    # A target's precheck brings tools of its own versions, which the run does not record.
    versions = {} if "-precheck/" in path else dict(job.toolVersions)
    if versions.get("target", "").startswith("wafer-space-"):
        # So does a whole build for wafer.space. The record names the tools of the runtime, which
        # did not run here. The commit of LibreLane is right, and it fixes all the others.
        for tool in RUNTIME_TOOLS:
            versions.pop(tool, None)
    if said := OWN_VERSION.search("\n".join(lines[:12])):
        tool = said.lastgroup
        versions[tool] = re.sub(r"^Magic (\S+) revision ", r"\1.", said[tool])
    return versions


def _pieces(path: Path, limit: int) -> Iterator[tuple[list[str], int, int, int]]:
    """The parts of a long log that may hold a message: (lines, first, last, number).

    The messages are in ``lines[first:last]``, and ``lines[first]`` is line ``number`` + 1 of the
    log. The other lines are the neighbours that a known message is compared with. A last line
    that ``limit`` cuts in two is left out: it would look like another message."""
    after = max((len(entry.after) for entry in known_messages.KNOWN), default=0)
    with path.open("rb") as handle, mmap.mmap(handle.fileno(), 0, access=mmap.ACCESS_READ) as log:
        stop = len(log) if len(log) <= limit else log.rfind(b"\n", 0, limit) + 1
        start = number = 0
        while start < stop:
            end = min(start + MAX_LOG_BYTES, stop)
            if end < stop:
                end = log.rfind(b"\n", start, end) + 1 or end
            piece = log[start:end]
            if MESSAGE_WORDS.search(piece.lower()):
                before = log.rfind(b"\n", 0, start - 1) + 1 if start else 0
                further = end
                for _ in range(after):
                    further = log.find(b"\n", further, end + MAX_LOG_BYTES) + 1 or len(log)
                above, own, below = (
                    part.decode("utf-8", errors="replace").splitlines()
                    for part in (log[before:start], piece, log[end:further])
                )
                yield [*above, *own, *below], len(above), len(above) + len(own), number
            number += piece.count(b"\n")
            start = end


def _mask_rules(path: Path) -> list[dict]:
    """The rules of an exported mask set as checks. Its record holds them, not the job."""
    if path.stat().st_size > MAX_LOG_BYTES:
        raise ValueError("the record is too long to read")
    found = []
    for rule in json.loads(path.read_text(encoding="utf-8"))["checks"]:
        value, count = rule.get("requiredUm"), rule["count"]
        least = "" if value is None else f" at least {value:g} µm"
        layers = " and ".join(filter(None, (rule["layer"], rule.get("other"))))
        not_run = rule["status"] == "not_run"
        found.append(
            {
                "id": str(rule["id"]),
                "label": f"{rule['id']}: {rule['kind']}{least} on {layers}",
                "status": "not_performed" if not_run else rule["status"],
                "required": False,
                "value": None,
                "detail": ("" if not_run else f"{count} finding{'s' * (count != 1)}. ")
                + rule.get("detail", ""),
                "step": None,
            }
        )
    return found


def review_run(job: Job) -> dict:
    root = Path(job.projectRoot).resolve()
    run = root / ".wafersmith" / "runs" / job.id
    records: dict[tuple, dict] = {}
    kinds: dict[tuple, list[tuple]] = {}  # the keys of the records of one kind
    holds: dict[Callable, bool] = {}  # the conditions of known messages, each asked once
    unlisted = 0
    snapshots = []
    reports = []
    markers = []
    omitted = []
    checked = scanned = 0

    def rel(path: Path) -> str:
        return path.relative_to(root).as_posix()

    # The command line that the job manager writes into its own log ("-Wno-fatal") is no message.
    own_lines = {f"$ {' '.join(command)}" for command in job.commands}

    def copied(path: Path) -> set[str]:
        """The lines of the steps of a precheck, which its own log (the screen) repeats."""
        if path.name != "precheck.log":
            return set()
        found: set[str] = set()
        for log in sorted(path.parent.glob("out/runs/*/*/*.log"))[:MAX_FILES]:
            if not log.is_symlink() and is_readable_file(log):
                with log.open(encoding="utf-8", errors="replace") as handle:  # all of it: the
                    found.update(line.strip() for line in handle)  # screen repeats its end too
        return found

    def record(
        lines: list[str],
        index: int,
        step: str,
        path: str | None,
        versions: dict[str, str],
        skipped: int = 0,
    ) -> None:
        nonlocal unlisted
        match = WARNING.search(lines[index])
        message = lines[index].strip()
        if not match or (path is None and message in own_lines):
            return
        severity = "warning" if (match[1] or match[2]).lower() == "warning" else "error"
        numbered = re.fullmatch(r"\d+-(.+?)(?:-\d+)?", step)
        known = known_messages.find(
            lines, index, numbered[1] if numbered else job.kind, versions, job.id
        )
        if known and known.only_if:
            if known.only_if not in holds:
                try:
                    holds[known.only_if] = known.only_if(run, snapshots)
                except (OSError, ValueError):  # a file of the run that nobody can read
                    holds[known.only_if] = False
            if not holds[known.only_if]:
                known = None
        # Some tools print one message thousands of times, each with another number or name. The
        # lines of a known text share one record from the start. Open lines have their own records
        # until there are too many of a kind. The first line stays as the example, with its place
        # in the log, and the number of lines stays true.
        kind = (step, severity, known or NAMES.sub("#", message))
        key = (*kind, message)
        alike = kinds.setdefault(kind, [])
        first = records[alike[0]] if alike else None
        if key in records:
            records[key]["occurrences"] += 1
        elif first and (known or first.get("alike") or len(alike) == MAX_ALIKE):
            first["occurrences"] += 1 + sum(
                records.pop(other)["occurrences"] for other in alike[1:]
            )
            first["alike"] = True  # the lines counted here differ in numbers or names
            del alike[1:]
        elif known or len(records) < MAX_EVENTS:
            records[key] = {
                "severity": severity,
                "message": message,
                "step": step,
                "path": path,
                "line": index + 1 + skipped,
                "occurrences": 1,
            }
            alike.append(key)
        else:
            unlisted += 1

    # Only the job's own directory, including nested target-precheck steps. Never
    # traverse symlinks to another project or arbitrary path.
    paths = []
    if run.is_dir():
        for path in run.rglob("*"):
            if path.is_symlink() or not is_readable_file(path):
                continue
            try:
                path.resolve().relative_to(run.resolve())
            except ValueError:
                continue
            if path.name in {"state_out.json", "metrics.json"} or path.suffix in {
                ".log",
                ".rpt",
                ".lyrdb",
            }:
                paths.append(path)
    paths.sort()
    # The logs come last: the condition of a known message may ask for the metrics of the run.
    for path in sorted(paths[:MAX_FILES], key=lambda path: path.suffix == ".log"):
        step = path.parent.name
        # Locate the closest numbered step, including corner subdirectories.
        for parent in path.parents:
            if re.match(r"^\d+-", parent.name):
                step = parent.name
                break
            if parent == run:
                break
        try:
            size = path.stat().st_size
            if path.suffix in {".rpt", ".lyrdb"}:
                reports.append({"name": path.name, "path": rel(path), "step": step, "bytes": size})
                if path.suffix == ".lyrdb":
                    if size > 64_000_000:
                        omitted.append(f"{rel(path)}: marker report exceeds 64 MB scan limit")
                    else:
                        total = 0
                        try:
                            for _, item in ET.iterparse(path, events=("end",)):
                                if item.tag != "item":
                                    continue
                                total += 1
                                if len(markers) < MAX_EVENTS:
                                    markers.append(
                                        {
                                            "rule": (
                                                item.findtext("category") or "Unspecified"
                                            ).strip("'"),
                                            "cell": item.findtext("cell") or "",
                                            "geometry": item.findtext("values/value") or "",
                                            "step": step,
                                            "path": rel(path),
                                        }
                                    )
                                item.clear()
                            reports[-1]["markerCount"] = total
                            if total and len(markers) >= MAX_EVENTS:
                                omitted.append(
                                    f"{rel(path)}: markers limited to {MAX_EVENTS} displayed items"
                                )
                        except ET.ParseError as error:
                            omitted.append(f"{rel(path)}: invalid marker XML: {error}")
                continue
            if path.suffix == ".json":
                if size > MAX_LOG_BYTES:
                    omitted.append(rel(path))
                    continue
                data = json.loads(path.read_text(encoding="utf-8"))
                if not isinstance(data, dict):
                    omitted.append(f"{rel(path)}: expected a metric object")
                    continue
                metrics = data.get("metrics", {}) if path.name == "state_out.json" else data
                if isinstance(metrics, dict):
                    snapshots.append({"step": step, "path": rel(path), "metrics": metrics})
                continue
            with path.open("rb") as handle:
                data = handle.read(MAX_LOG_BYTES)
            checked += 1
            scanned += size
            name = rel(path)
            again = copied(path)
            if size <= MAX_LOG_BYTES:
                lines = data.decode("utf-8", errors="replace").splitlines()
                versions = _versions(job, lines, name)
                parts = iter([(lines, 0, len(lines), 0)])
            else:
                top = data[:100_000].decode("utf-8", errors="replace").splitlines()
                versions = _versions(job, top, name)
                limit = MAX_SCAN_BYTES if scanned <= MAX_SCAN_TOTAL else MAX_LOG_BYTES
                if size > limit:
                    read, whole = limit // 1_000_000, size // 1_000_000
                    omitted.append(f"{name}: the first {read} of {whole} MB were read")
                parts = _pieces(path, limit)
            for lines, first, last, number in parts:
                for index in range(first, last):
                    if lines[index].strip() not in again:
                        record(lines, index, step, name, versions, number - first)
        except (OSError, ValueError, TypeError) as error:
            omitted.append(f"{rel(path)}: {error}")
    if len(paths) > MAX_FILES:
        omitted.append(f"{len(paths) - MAX_FILES} additional files exceeded the review scan limit")
    if not checked:
        for index in range(len(job.logs)):
            record(job.logs, index, "Recorded job log", None, job.toolVersions)
    if unlisted:
        omitted.append(
            f"Warning/event limit reached: {unlisted} more lines are not in the list; inspect the "
            "linked logs for additional events"
        )
    events, known_lines = [], []
    for (_, _, kind, _), item in records.items():
        if isinstance(kind, known_messages.KnownMessage):
            del item["severity"]  # the word in the line says nothing about this run
            known_lines.append({"id": kind.id, "explanation": kind.explanation, **item})
        else:
            events.append(item)
    from nanomuckd.run_evidence import index

    checks = job.buildEvidence.model_dump()["checks"] if job.buildEvidence else []
    record = run / "maskset.json"
    if job.kind == "microfabrication" and is_readable_file(record) and not record.is_symlink():
        try:
            checks = _mask_rules(record)
        except (OSError, ValueError, TypeError, KeyError, AttributeError) as error:
            omitted.append(f"{rel(record)}: {error}")
    return {
        "jobId": job.id,
        "status": job.status,
        "checks": checks,
        # The findings an evidence report can be opened for (see run_evidence.py).
        "findings": index(job),
        "events": events,
        "knownMessages": known_lines,
        "snapshots": snapshots,
        "reports": reports,
        "markers": markers,
        "coverage": {
            "logsScanned": checked,
            "limitedFiles": omitted,
            "note": "Checks are recorded evidence. Events are tool messages, not "
            "independently verified violations. Metrics are per-step snapshots, not additive "
            "counts. No checks are rerun.",
        },
    }
