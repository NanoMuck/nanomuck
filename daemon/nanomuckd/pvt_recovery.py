"""Select narrowly scoped retries without treating simulator execution as signoff."""

import shutil


def preserve_waveform(source, target):
    """A resumed passing case may already reference its canonical waveform."""
    if target.exists() and source.samefile(target):
        return
    shutil.copyfile(source, target)


def export_retry_cases(matrix, expected_hash, cases, read_log):
    if matrix.get("sourceSha256") != expected_hash:
        raise ValueError("PVT inputs changed; export-only recovery cannot reuse this batch")
    if matrix.get("status") not in {"failed", "passed"}:
        raise ValueError("PVT batch is not terminal; wait for its owner")
    recorded = matrix.get("cases", {})
    if set(recorded) != {case["id"] for case in cases}:
        raise ValueError("Incomplete PVT batch; use the full resumable runner")
    selected = []
    for case in cases:
        entry = recorded[case["id"]]
        if entry.get("status") != "failed":
            continue
        if "are the same file" in entry.get("error", ""):
            selected.append(case)
            continue
        log = read_log(case["id"])
        if (
            "PPerror: syntax error" in log
            and "ngspice completed without producing waveform data" in log
        ):
            selected.append(case)
    return selected
