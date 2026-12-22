#!/usr/bin/env python
"""Milestone 3 acceptance: the quantised inference lab (examples/inference-mac), with real tools.

Starts a real nanomuckd, creates the project from the shipped ``inference-mac`` template
through the product's own route, and then drives only the product's HTTP API, the way the IDE
does. The script never edits an example file and never runs an EDA tool itself; the one program
it starts besides the daemon is the host's Python, to write the generated files into a folder
outside the project and compare their bytes with the ones the managed runtime's Python wrote:

 1. the lab opens: descriptor present, no errors or warnings, three stages, six presets, two
    scripts, and nothing is reported as verified before the first run;
 2. for every preset (baseline, narrow, serial, weight-ram, stress, wide), then stage 2 (the
    quantised MAC) and the baseline again: apply it, run the ``vectors`` script, run the
    Verilator simulation, and require mismatches 0, params_match true, cycles equal to
    ROWS * (COLS / LANES) + 1 and the load cycles of the weight RAM (144), and a lab summary
    that says verified for exactly that parameter set and is not stale;
 3. Yosys statistics for generic, iCE40 and xc7 on the baseline (cells and full provenance);
 4. negative controls through the same user path: change one expected constant (and, as a
    second control, one weight of the ROM): the simulation must fail with a first mismatch, the
    summary must say failed and stale where it should, and re-running the ``vectors`` script
    must restore the files byte for byte and the simulation must pass again;
 5. the ASIC pipeline (simulate, then LibreLane on SKY130A, design top ``mv_accel``) with the
    baseline: per-stage states, metrics, tool and PDK versions, the GDS checksum, and the layout
    read back through the viewer API. Acceptance here means the LibreLane build checks only;
    a shuttle precheck is not applicable and external acceptance is never inferred. When the
    shipped settings fail only on setup timing, the cause is recorded (quoted from the run's
    own evidence), the clock period is changed once, by the reported slack plus a margin, and
    the run is repeated once: the evidence labels it "rerun with asic.clock.periodNs=..." and
    keeps the first run's record (``--no-asic-rerun`` turns the rerun off);
 6. the FPGA handoff ZIP and what it says about FPGA place and route and timing;
 7. stop the daemon, start a new one, reopen the project: the lab summary, the pipeline record
    and the failed negative-control jobs are the same.

Every step is a named check printed PASS or FAIL. A failing check stops the script (fail fast),
except the check that judges the wording of the handoff export, which does not change what later
steps measure: it is recorded, the run goes on, and the exit status is still 1.

It needs the managed WSL runtime (Verilator, Yosys, LibreLane, sky130A; see docs/RTL_TO_GDS.md).
The whole run took about 20 minutes on a 24-core machine (LibreLane's build about 16 of them, a
second build only if the first fails on setup timing). From the repository root (Windows):

    .venv\\Scripts\\python.exe scripts\\verify_inference_lab.py --workdir <new folder> \\
        [--port 8813] [--evidence docs/evidence/inference-lab-accelerator.json] \\
        [--skip-asic] [--skip-failure] [--presets baseline,narrow,...] [--no-asic-rerun]

``--skip-asic`` and ``--skip-failure`` (the negative controls) and a shorter ``--presets`` list
shorten a run for development; the evidence then says what was skipped and is not acceptance
evidence (point ``--evidence`` somewhere else for such a run). The evidence JSON has every local
path replaced by <local>. Exit status 0 means every check that ran passed.
"""

from __future__ import annotations

import argparse
import fnmatch
import getpass
import hashlib
import json
import math
import os
import platform
import re
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from datetime import UTC, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CHECKS: list[dict] = []
OBSERVATIONS: list[dict] = []
SOFT_FAILURES: list[str] = []
ACTIVE_PIPELINE: list[str] = []   # the pipeline run being waited for, so an abort can cancel it
MARKER = ".nanomuck-verify-m3"
GENERATED = ("generated/vectors.svh", "generated/weights.svh", "generated/expected_counts.svh",
             "generated/reference-report.json")
PRESET_ORDER = ("baseline", "narrow", "serial", "weight-ram", "stress", "wide")
BUILD_STAGES = ("rtl_checks", "synthesis", "floorplan", "placement", "cts", "routing", "timing",
                "physical", "gds")
SYNTH_TARGETS = ("generic", "ice40", "xc7")
PIPELINE_TIMEOUT = 90 * 60


def check(name: str, ok: bool, detail: str = "", *, fatal: bool = True) -> None:
    """One named check. Details are kept for failures only: a passing detail can carry paths."""
    CHECKS.append({"check": name, "passed": bool(ok), "detail": "" if ok else detail})
    print(f"  [{'PASS' if ok else 'FAIL'}] {name}" + (f": {detail}" if detail and not ok else ""),
          flush=True)
    if not ok:
        if fatal:
            raise AssertionError(f"{name}: {detail}")
        SOFT_FAILURES.append(name)


def observe(code: str, text: str) -> None:
    """Something the run noticed that is not a pass/fail check (for the report and the evidence)."""
    OBSERVATIONS.append({"id": code, "text": text})
    print(f"  [NOTE] {code}: {text}", flush=True)


def sha256_file(path: Path) -> str | None:
    try:
        return hashlib.sha256(path.read_bytes()).hexdigest()
    except OSError:
        return None


def short(value: object, limit: int = 600) -> str:
    text = value if isinstance(value, str) else json.dumps(value, default=str)
    return text if len(text) <= limit else text[:limit] + "..."


def parse_time(value: object) -> datetime | None:
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00")) if value else None
    except ValueError:
        return None


def job_seconds(job: dict) -> float | None:
    start, end = parse_time(job.get("startedAt")), parse_time(job.get("completedAt"))
    return round((end - start).total_seconds(), 1) if start and end else None


class Daemon:
    def __init__(self, port: int, log_directory: Path) -> None:
        self.port = port
        self.log_directory = log_directory
        # The service's own settings folder: nothing of the person's is read or written.
        self.profile = (log_directory / "profile").resolve()
        self.process: subprocess.Popen | None = None
        self.starts = 0

    @property
    def base(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    def alive(self) -> bool:
        try:
            self.raw("GET", "/api/v1/health")
            return True
        except (urllib.error.URLError, OSError):
            return False

    def start(self) -> None:
        if self.alive():
            raise RuntimeError(f"Something already answers on port {self.port}: stop that daemon "
                               "first, this run must talk to its own")
        self.profile.mkdir(parents=True, exist_ok=True)
        env = {**os.environ, "PYTHONPATH": str(ROOT / "daemon"),
               "LOCALAPPDATA": str(self.profile),
               "NANOMUCK_SETTINGS_DIR": str(self.profile / "settings")}
        python = ROOT / ".venv" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
        if not python.is_file():
            python = Path(sys.executable)
        self.starts += 1
        log = open(self.log_directory / f"daemon-{self.starts}.log", "wb")  # noqa: SIM115
        self.process = subprocess.Popen(
            [str(python), "-m", "nanomuckd", "--port", str(self.port)], cwd=ROOT, env=env,
            stdout=log, stderr=subprocess.STDOUT)
        for _ in range(120):
            if self.process.poll() is not None:
                raise RuntimeError("nanomuckd exited at start; see its daemon log in the "
                                   "work folder")
            if self.alive():
                return
            time.sleep(0.5)
        raise RuntimeError("nanomuckd did not start")

    def stop(self) -> None:
        if self.process is None:
            return
        if os.name == "nt":
            subprocess.run(["taskkill", "/PID", str(self.process.pid), "/T", "/F"],
                           capture_output=True, check=False)
        else:
            self.process.terminate()
        try:
            self.process.wait(timeout=30)
        except subprocess.TimeoutExpired:
            self.process.kill()
        self.process = None

    def raw(self, method: str, path: str, body: dict | None = None) -> tuple[int, str]:
        data = json.dumps(body).encode() if body is not None else None
        request = urllib.request.Request(self.base + path, data=data, method=method,
                                         headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(request, timeout=300) as response:
                return response.status, response.read().decode()
        except urllib.error.HTTPError as error:
            return error.code, error.read().decode(errors="replace")

    def request(self, method: str, path: str, body: dict | None = None) -> dict:
        status, text = self.raw(method, path, body)
        if status >= 400:
            raise RuntimeError(f"{method} {path.split('?')[0]} -> {status}: {text[:1500]}")
        return json.loads(text) if text else {}

    def get(self, route: str, /, **query: str) -> dict:
        suffix = ("?" + urllib.parse.urlencode(query)) if query else ""
        return self.request("GET", route + suffix)

    def get_text(self, route: str, /, **query: str) -> str:
        suffix = ("?" + urllib.parse.urlencode(query)) if query else ""
        status, text = self.raw("GET", route + suffix)
        if status >= 400:
            raise RuntimeError(f"GET {route} -> {status}: {text[:1500]}")
        return text

    def post(self, path: str, body: dict) -> dict:
        return self.request("POST", path, body)

    def wait_job(self, job_id: str, timeout: int = 900) -> dict:
        deadline = time.time() + timeout
        while time.time() < deadline:
            job = self.get(f"/api/v1/jobs/{job_id}")
            if job["status"] not in {"queued", "running"}:
                return job
            time.sleep(0.5)
        raise TimeoutError(f"job {job_id} did not finish in {timeout} s")

    def artifact_json(self, job: dict, name: str) -> dict | None:
        found = next((a["path"] for a in job.get("artifacts", []) if a["name"] == name), None)
        if found is None:
            return None
        return self.get(f"/api/v1/jobs/{job['id']}/artifacts/{urllib.parse.quote(found)}")


class Lab:
    """The project under test and the product's last answer about it."""

    def __init__(self, daemon: Daemon, workdir: Path) -> None:
        self.daemon = daemon
        self.workdir = workdir
        self.info: dict = {}
        self.jobs: dict[str, str] = {}   # job id -> role, for the restart comparison
        self.lab: dict = {}

    @property
    def root(self) -> Path:
        return Path(self.info["root"])

    @property
    def descriptor(self) -> str:
        return self.info["descriptorPath"]

    def summary(self) -> dict:
        return self.daemon.get("/api/v1/inference/summary", descriptorPath=self.descriptor)

    def overview(self) -> dict:
        return self.daemon.get("/api/v1/projects/overview", descriptorPath=self.descriptor)

    def apply(self, stage: str, values: dict) -> dict:
        """Apply a stage with values, the way the IDE does: with its last copy of the project."""
        self.info = self.daemon.post("/api/v1/inference/apply", {
            "descriptorPath": self.descriptor, "stage": stage, "values": values,
            "expectedDescriptor": self.info["descriptor"]})
        return self.info

    def run_script(self, script_id: str, role: str) -> tuple[dict, dict]:
        entry = next(item for item in self.lab["descriptor"]["scripts"] if item["id"] == script_id)
        started = self.daemon.post("/api/v1/scripts/run", {
            "descriptorPath": self.descriptor, "script": entry["path"],
            "args": entry.get("args", []), "timeoutSeconds": entry.get("timeoutSeconds", 60)})
        self.jobs[started["id"]] = role
        job = self.daemon.wait_job(started["id"], 300)
        manifest = self.daemon.artifact_json(job, "script-manifest.json") or {}
        return job, manifest

    def simulate(self, role: str) -> dict:
        started = self.daemon.post("/api/v1/simulations", {"descriptorPath": self.descriptor,
                                                           "engine": "verilator"})
        self.jobs[started["id"]] = role
        return self.daemon.wait_job(started["id"], 900)

    def synthesise(self, target: str, role: str) -> tuple[dict, dict | None]:
        started = self.daemon.post("/api/v1/engineering/synth-stats", {
            "descriptorPath": self.descriptor, "target": target})
        self.jobs[started["id"]] = role
        job = self.daemon.wait_job(started["id"], 600)
        return job, self.daemon.artifact_json(job, "synth-stat.json")

    def generated_hashes(self) -> dict[str, str | None]:
        return {name: sha256_file(self.root / name) for name in GENERATED}

    def read_project_file(self, relative: str) -> str:
        return self.daemon.get_text("/api/v1/projects/file", root=str(self.root), path=relative)

    def write_project_file(self, relative: str, content: str) -> None:
        status, text = self.daemon.raw("PUT", "/api/v1/projects/file", {
            "root": str(self.root), "path": relative, "content": content})
        if status != 204:
            raise RuntimeError(f"PUT {relative} -> {status}: {text[:500]}")


def simulation_row(summary: dict) -> dict:
    return next(row for row in summary["verified"] if row["target"] == "simulation")


def not_verified(summary: dict) -> bool:
    return simulation_row(summary)["status"] != "verified"


def defines_of(info: dict) -> dict[str, int]:
    return {name: int(value) for name, value in (info["descriptor"]["design"]
                                                 .get("defines") or {}).items()}


# ----------------------------------------------------------------------------------------------
# 1. the lab opens
# ----------------------------------------------------------------------------------------------

def step_open(lab: Lab, evidence: dict) -> None:
    daemon = lab.daemon
    print("1. The lab opens", flush=True)
    created = daemon.post("/api/v1/projects", {"parentPath": str(lab.workdir), "name": "lab",
                                               "template": "inference-mac"})
    lab.info = daemon.post("/api/v1/projects/open", {"descriptorPath": created["descriptorPath"]})
    lab.lab = daemon.get("/api/v1/inference/lab", descriptorPath=lab.descriptor)
    descriptor = lab.lab["descriptor"] or {}
    check("1. the project is created from the inference-mac template through the product",
          (lab.root / "ai" / "inference-lab.json").is_file() and (lab.root / "ref"
                                                                  / "gen_vectors.py").is_file())
    check("1. the lab descriptor is present with no errors and no warnings",
          lab.lab["present"] is True and lab.lab["errors"] == [] and lab.lab["warnings"] == [],
          short({"errors": lab.lab["errors"], "warnings": lab.lab["warnings"]}))
    stage_ids = [stage["id"] for stage in descriptor["stages"]]
    check("1. stages are mac, qmac, mv_accel", stage_ids == ["mac", "qmac", "mv_accel"],
          str(stage_ids))
    preset_ids = [preset["id"] for preset in descriptor["presets"]]
    check("1. six presets", sorted(preset_ids) == sorted(PRESET_ORDER) and len(preset_ids) == 6,
          str(preset_ids))
    script_ids = [script["id"] for script in descriptor["scripts"]]
    check("1. two scripts (vectors, verify-model)", script_ids == ["vectors", "verify-model"],
          str(script_ids))
    check("1. the project starts at stage 1 (the original MAC)", lab.lab["stage"] == "mac",
          str(lab.lab["stage"]))
    summary = lab.summary()
    check("1. nothing is verified before any run",
          all(row["status"] != "verified" for row in summary["verified"])
          and summary["simulation"]["jobId"] is None and summary["asic"] is None
          and summary["resources"] == [], short(summary["verified"]))
    evidence["lab"] = {
        "present": True, "stages": stage_ids, "presets": preset_ids, "scripts": script_ids,
        "labSha256": lab.lab["sha256"], "parameters": len(descriptor["parameters"]),
        "rules": [rule["id"] for rule in descriptor["rules"]],
        "summaryBeforeAnyRun": {"verifiedRows": {row["target"]: row["status"]
                                                 for row in summary["verified"]}},
    }

    # The lab refuses what it must refuse, naming the parameter, and writes nothing.
    bad = {"descriptorPath": lab.descriptor, "stage": "mv_accel", "values": {"SB_LANES": 5}}
    checked = daemon.post("/api/v1/inference/check", bad)
    check("1. the live check refuses SB_LANES=5 and names the rule",
          checked["ok"] is False and "SB_LANES" in short(checked["errors"], 2000)
          and "divide" in short(checked["errors"], 2000), short(checked))
    status, text = daemon.raw("POST", "/api/v1/inference/apply",
                              {**bad, "expectedDescriptor": lab.info["descriptor"]})
    check("1. apply refuses SB_LANES=5 with a 400 that names the parameter",
          status == 400 and "SB_LANES" in text and "divide" in text, f"{status} {text[:300]}")
    check("1. a refused apply writes nothing",
          daemon.post("/api/v1/projects/open", {"descriptorPath": lab.descriptor})["descriptor"]
          == lab.info["descriptor"])

    # Stage 1 keeps passing its own bench through the product.
    job = lab.simulate("stage-1 simulation")
    check("1. stage 1 (the original MAC bench) still passes", job["status"] == "succeeded"
          and any("PASS: portable signed MAC" in line for line in job["logs"]),
          short(job["logs"][-6:]))
    evidence["lab"]["stage1Simulation"] = {"job": job["id"], "status": job["status"],
                                           "seconds": job_seconds(job)}


# ----------------------------------------------------------------------------------------------
# 2. presets: apply, vectors, simulate, summary
# ----------------------------------------------------------------------------------------------

def expect_result(tag: str, values: dict, result: dict, report: dict) -> dict:
    """The documented formulas against what the bench measured; returns the numbers kept."""
    rows, cols, lanes = values["SB_ROWS"], values["SB_COLS"], values["SB_LANES"]
    formula = rows * (cols // lanes) + 1
    load = rows * cols if values["SB_WEIGHT_MEM"] else 0
    check(f"{tag}: mismatches 0 and the parameters match",
          result.get("mismatches") == 0 and result.get("params_match") is True
          and "first_mismatch" not in result, short(result))
    check(f"{tag}: the bench was compiled with the applied parameters",
          all(result["params"].get(name) == value for name, value in values.items()),
          short({"bench": result.get("params"), "applied": values}))
    check(f"{tag}: cycles per inference {result['cycles_per_inference']} = ROWS*(COLS/LANES)+1 "
          f"= {formula}",
          result["cycles_per_inference"] == formula
          and result["predicted_cycles_per_inference"] == formula, short(result))
    check(f"{tag}: load cycles {load}", result["load_cycles"] == load
          and (load == 144 if values["SB_WEIGHT_MEM"] else load == 0), short(result))
    check(f"{tag}: total cycles = load + vectors * (COLS + 1 + cycles)",
          result["total_cycles"] == load + result["vectors"] * (cols + 1 + formula)
          and result["input_cycles_per_vector"] == cols, short(result))
    check(f"{tag}: the reference report predicts the same cycles",
          report["predicted"]["cyclesPerInference"] == formula
          and report["predicted"]["loadCycles"] == load
          and report["predicted"]["totalCycles"] == result["total_cycles"],
          short(report["predicted"]))
    check(f"{tag}: vectors and images equal the reference's",
          result["vectors"] == report["vectors"] and result["images"] == report["images"] == 24,
          f"{result['vectors']} vs {report['vectors']}")
    events = report["expectedEvents"]["mv_accel"]
    check(f"{tag}: overflow and saturation counters equal the expected events",
          (result["ovf"], result["sat"]) == (events["ovf"], events["sat"])
          == (result["expected_ovf"], result["expected_sat"]),
          short({"rtl": [result["ovf"], result["sat"]], "expected": events}))
    check(f"{tag}: the RTL classifies the 24 images exactly like the quantised reference",
          result["rtlAccuracy"] == {"correct": report["accuracy"]["quantised"]["correct"],
                                    "total": 24}, short(result["rtlAccuracy"]))
    return {
        "vectors": result["vectors"], "images": result["images"],
        "cyclesPerInference": result["cycles_per_inference"],
        "predictedCyclesPerInference": formula, "loadCycles": result["load_cycles"],
        "totalCycles": result["total_cycles"], "ovf": result["ovf"], "sat": result["sat"],
        "expectedOvf": result["expected_ovf"], "expectedSat": result["expected_sat"],
        "rtlAccuracy": result["rtlAccuracy"],
        "referenceAccuracy": {"float": report["accuracy"]["float"],
                              "quantised": report["accuracy"]["quantised"]},
    }


def host_generation(lab: Lab, wanted: dict[str, str | None]) -> dict:
    """The host's Python writes the four files into a folder outside the project (``--out``);
    they must be the very bytes the managed runtime's Python wrote into the project."""
    out = lab.workdir / "host-generated"
    shutil.rmtree(out, ignore_errors=True)
    done = subprocess.run(
        [sys.executable, "-I", "-B", "ref/gen_vectors.py", "--out", str(out)], cwd=lab.root,
        capture_output=True, text=True, timeout=180, check=False)
    hashes = {name: sha256_file(out / Path(name).name) for name in GENERATED}
    return {"exitCode": done.returncode, "identical": done.returncode == 0 and hashes == wanted,
            "hostSha256": hashes, "runtimeSha256": wanted, "stderr": done.stderr[-300:]}


def compare_with_shipped(lab: Lab, shipped: dict[str, str]) -> None:
    """The files the baseline preset generates against the ones the template ships. The
    accelerator's part must be identical. The quantised MAC's section follows an explicit
    accumulator width (the preset writes SB_ACC_BITS=20), so it may legitimately differ."""
    now = {name: (lab.root / name).read_text("utf-8") for name in GENERATED}
    marker = "// ---- stage 3 (mv_accel)"

    def accelerator_part(texts: dict[str, str]) -> tuple:
        head, _, tail = texts["generated/vectors.svh"].partition(marker)
        generated_for = [line for line in head.splitlines()
                         if line.startswith("localparam int SB_GEN_MV_")]
        return (generated_for, tail, texts["generated/weights.svh"],
                [line for line in texts["generated/expected_counts.svh"].splitlines()
                 if "SB_EXP_MV_" in line])

    differing = [name for name in GENERATED if now[name] != shipped[name]]
    check("2.baseline: the accelerator's part of the generated files (stage-3 vectors, weight "
          "ROM, expected counts) equals the template's shipped files byte for byte",
          marker in shipped["generated/vectors.svh"]
          and accelerator_part(now) == accelerator_part(shipped), short(differing))
    if differing:
        def number(text: str, name: str) -> str:
            found = re.search(rf"localparam int {name} = (\d+);", text)
            return found.group(1) if found else "?"

        observe("baseline-preset-vs-shipped-files",
                f"after the baseline preset the vectors script writes {', '.join(differing)} "
                "differently from the template's shipped files, but only in the stage-2 (qmac) "
                "section: the preset writes SB_ACC_BITS=20 and an explicit accumulator width "
                "also reaches the stage-2 vectors (its own default is 24), so SB_GEN_Q_ACC_BITS "
                f"goes {number(shipped['generated/vectors.svh'], 'SB_GEN_Q_ACC_BITS')} -> "
                f"{number(now['generated/vectors.svh'], 'SB_GEN_Q_ACC_BITS')} and SB_EXP_Q_OVF "
                f"{number(shipped['generated/expected_counts.svh'], 'SB_EXP_Q_OVF')} -> "
                f"{number(now['generated/expected_counts.svh'], 'SB_EXP_Q_OVF')}. The "
                "accelerator's part is identical.")


def run_preset(lab: Lab, preset: dict, *, run: str, first: bool = False) -> dict:
    daemon = lab.daemon
    preset_id = preset["id"]
    tag = f"2.{preset_id}" if run == "first" else f"2.{preset_id} ({run})"
    print(f"2. Preset {preset_id} ({run})", flush=True)
    values = dict(preset["values"])
    stale_view = lab.info["descriptor"]
    before = lab.summary()

    applied = lab.apply(preset["stage"], values)
    defines = defines_of(applied)
    check(f"{tag}: apply writes the preset's values, the design top and the bench",
          all(defines.get(name) == value for name, value in values.items())
          and applied["descriptor"]["design"]["top"] == "mv_accel"
          and applied["descriptor"]["simulation"]["top"] == "mv_accel_tb", short(defines))
    after_apply = lab.summary()
    if before["simulation"]["jobId"]:
        check(f"{tag}: the earlier result is not presented as verified for the new settings",
              not_verified(after_apply), short(simulation_row(after_apply)))
    all_values = {**{"SB_ROWS": defines["SB_ROWS"], "SB_COLS": defines["SB_COLS"]}, **values}
    check(f"{tag}: the summary reports the applied parameter set",
          after_apply["stage"] == "mv_accel"
          and all(after_apply["params"].get(name) == value for name, value in all_values.items()),
          short(after_apply["params"]))
    if first:
        status, text = lab.daemon.raw("POST", "/api/v1/inference/apply", {
            "descriptorPath": lab.descriptor, "stage": "mv_accel", "values": {"SB_SHIFT": 3},
            "expectedDescriptor": stale_view})
        check("2. apply refuses a stale view of the project and writes nothing",
              status == 400 and "changed on disk" in text and defines_of(
                  daemon.post("/api/v1/projects/open", {"descriptorPath": lab.descriptor})
              ) == defines, f"{status} {text[:300]}")

    shipped = {name: (lab.root / name).read_text("utf-8") for name in GENERATED}
    script_job, manifest = lab.run_script("vectors", f"vectors {preset_id} {run}")
    check(f"{tag}: the vectors script succeeds in the managed runtime",
          script_job["status"] == "succeeded" and manifest.get("exitCode") == 0,
          short(script_job.get("error")))
    after_vectors = lab.generated_hashes()
    report = json.loads((lab.root / "generated" / "reference-report.json").read_text("utf-8"))
    check(f"{tag}: the reference report is for the applied parameters, with its recorded hashes",
          all(report["params"].get(name) == value for name, value in all_values.items())
          and all(sha256_file(lab.root / name) == digest
                  for name, digest in report["files"].items()),
          short(report["params"]))
    reference_now = lab.summary()["reference"]
    check(f"{tag}: the summary says the reference belongs to the applied parameters",
          reference_now["paramsMatch"] is True, short(reference_now["paramsMatch"]))
    host = host_generation(lab, after_vectors)
    check(f"{tag}: host Python {platform.python_version()} writes exactly the same four files "
          f"as the managed runtime's Python ({script_job.get('toolVersions', {}).get('python3')})",
          host["identical"], short(host))
    if first:
        compare_with_shipped(lab, shipped)
        again_job, again = lab.run_script("vectors", f"vectors {preset_id} second run")
        check("2.baseline: running the vectors script a second time changes no file "
              "(byte-identical)", again_job["status"] == "succeeded"
              and again["files"]["changed"] == [] and lab.generated_hashes() == after_vectors,
              short(again["files"]))

    job = lab.simulate(f"simulation {preset_id} {run}")
    check(f"{tag}: the Verilator simulation job succeeds", job["status"] == "succeeded",
          short({"error": job.get("error"), "log": job["logs"][-8:]}))
    result = daemon.artifact_json(job, "sb-result.json")
    check(f"{tag}: the bench left sb-result.json", isinstance(result, dict)
          and result.get("bench") == "mv_accel_tb", short(result))
    numbers = expect_result(tag, all_values, result, report)
    if preset_id == "stress":
        check(f"{tag}: the stress preset overflows the accumulator and saturates outputs",
              result["ovf"] > 0 and result["sat"] > 0, f"ovf {result['ovf']} sat {result['sat']}")
    summary = lab.summary()
    row = simulation_row(summary)
    check(f"{tag}: the summary says verified, for this job and this parameter set, not stale",
          row["status"] == "verified" and "0 mismatches" in row["detail"]
          and summary["simulation"]["jobId"] == job["id"]
          and summary["simulation"]["status"] == "succeeded"
          and summary["simulation"]["stale"] is False
          and summary["simulation"]["paramsMatch"] is True
          and summary["simulation"]["result"]["params"] == result["params"]
          and all(summary["params"].get(name) == value for name, value in all_values.items()),
          short({"row": row, "simulation": {k: v for k, v in summary["simulation"].items()
                                            if k != "result"}}))
    entry = {
        "preset": preset_id, "run": run, "values": values, "simulationJob": job["id"],
        "simulationSeconds": job_seconds(job), "vectorsJob": script_job["id"],
        "vectorsSeconds": job_seconds(script_job),
        "runtimePython": script_job.get("toolVersions", {}).get("python3"),
        "hostPython": platform.python_version(), "hostBytesEqualRuntimeBytes": host["identical"],
        "verilator": job.get("toolVersions", {}).get("verilator"),
        **numbers,
        "summary": {"verifiedRow": row, "stale": summary["simulation"]["stale"],
                    "paramsMatch": summary["simulation"]["paramsMatch"]},
        "generatedSha256": after_vectors,
        "generatedChangedByScript": [item["path"] for item in manifest["files"]["changed"]],
    }
    if preset_id != "baseline":
        synth_job, data = lab.synthesise("generic", f"synthesis generic {preset_id} {run}")
        check(f"{tag}: the Yosys generic estimate runs", synth_job["status"] == "succeeded"
              and data is not None and data["cells"] > 0, short(synth_job.get("error")))
        entry["genericCells"] = data["cells"]
        entry["genericFlipFlops"] = data["summary"]["flipFlops"]
    return entry


STAGE2_VALUES = {"SB_DATA_BITS": 8, "SB_ACC_BITS": 24, "SB_SHIFT": 9, "SB_ROUND": 1, "SB_SAT": 1,
                 "SB_OUT_BITS": 8}


def run_qmac(lab: Lab) -> dict:
    """Stage 2, the quantised MAC, at its documented defaults: apply, generate, simulate."""
    daemon = lab.daemon
    print("2. Stage 2: the quantised MAC (qmac)", flush=True)
    applied = lab.apply("qmac", dict(STAGE2_VALUES))
    defines = defines_of(applied)
    check("2.qmac: apply writes stage 2's six parameters, the top qmac and the bench qmac_tb, and "
          "removes the accelerator-only parameters",
          defines == STAGE2_VALUES and applied["descriptor"]["design"]["top"] == "qmac"
          and applied["descriptor"]["simulation"]["top"] == "qmac_tb", short(defines))
    script_job, manifest = lab.run_script("vectors", "vectors qmac")
    check("2.qmac: the vectors script succeeds in the managed runtime",
          script_job["status"] == "succeeded" and manifest.get("exitCode") == 0,
          short(script_job.get("error")))
    report = json.loads((lab.root / "generated" / "reference-report.json").read_text("utf-8"))
    check("2.qmac: the reference report is for stage 2 and its recorded hashes match the files",
          report["stage"] == "qmac" and "SB_LANES" not in report["params"]
          and all(report["params"].get(name) == value for name, value in STAGE2_VALUES.items())
          and all(sha256_file(lab.root / name) == digest
                  for name, digest in report["files"].items()), short(report["params"]))
    host = host_generation(lab, lab.generated_hashes())
    check(f"2.qmac: host Python {platform.python_version()} writes exactly the same four files "
          "as the managed runtime's Python", host["identical"], short(host))
    job = lab.simulate("simulation qmac")
    check("2.qmac: the Verilator simulation job succeeds", job["status"] == "succeeded",
          short({"error": job.get("error"), "log": job["logs"][-8:]}))
    result = daemon.artifact_json(job, "sb-result.json")
    check("2.qmac: mismatches 0, the parameters match and the bench is qmac_tb",
          isinstance(result, dict) and result.get("bench") == "qmac_tb"
          and result.get("mismatches") == 0 and result.get("params_match") is True
          and "first_mismatch" not in result and result["params"] == STAGE2_VALUES, short(result))
    events = report["expectedEvents"]["qmac"]
    check("2.qmac: 26 streams, 267 terms and 300 cycles as documented, equal to the report's "
          "prediction",
          (result["vectors"], result["terms"], result["total_cycles"]) == (26, 267, 300)
          and result["total_cycles"] == report["predicted"]["totalCycles"]
          and result["vectors"] == report["vectorCounts"]["qmac"]["streams"]
          and result["terms"] == report["vectorCounts"]["qmac"]["terms"], short(result))
    check("2.qmac: overflow and saturation counters equal the expected events",
          (result["ovf"], result["sat"]) == (events["ovf"], events["sat"])
          == (result["expected_ovf"], result["expected_sat"]),
          short({"rtl": [result["ovf"], result["sat"]], "expected": events}))
    summary = lab.summary()
    row = simulation_row(summary)
    check("2.qmac: the summary says verified for stage 2, this job and these parameters, not stale",
          summary["stage"] == "qmac" and row["status"] == "verified"
          and "0 mismatches" in row["detail"] and summary["simulation"]["jobId"] == job["id"]
          and summary["simulation"]["stale"] is False
          and summary["simulation"]["paramsMatch"] is True and summary["params"] == STAGE2_VALUES,
          short({"row": row, "params": summary["params"]}))
    return {
        "stage": "qmac", "values": STAGE2_VALUES, "simulationJob": job["id"],
        "simulationSeconds": job_seconds(job), "vectorsJob": script_job["id"],
        "streams": result["vectors"], "terms": result["terms"],
        "totalCycles": result["total_cycles"],
        "ovf": result["ovf"], "sat": result["sat"], "expectedOvf": result["expected_ovf"],
        "expectedSat": result["expected_sat"], "mismatches": result["mismatches"],
        "summary": {"verifiedRow": row, "stale": summary["simulation"]["stale"]},
    }


def step_presets(lab: Lab, evidence: dict, preset_ids: list[str]) -> None:
    presets = {item["id"]: item for item in lab.lab["descriptor"]["presets"]}
    runs = []
    for index, preset_id in enumerate(preset_ids):
        runs.append(run_preset(lab, presets[preset_id], run="first", first=index == 0))
    evidence["stage2"] = run_qmac(lab)
    runs.append(run_preset(lab, presets["baseline"], run="restored"))
    first = next(item for item in runs if item["preset"] == "baseline")
    last = runs[-1]
    check("2.baseline: applying it again (after the other presets and stage 2) reproduces the "
          "files and numbers exactly",
          first["generatedSha256"] == last["generatedSha256"]
          and first["totalCycles"] == last["totalCycles"]
          and first["rtlAccuracy"] == last["rtlAccuracy"],
          short([first["generatedSha256"], last["generatedSha256"]]))
    evidence["presets"] = runs
    print("  baseline is applied and verified for the steps that follow", flush=True)


# ----------------------------------------------------------------------------------------------
# 3. Yosys statistics
# ----------------------------------------------------------------------------------------------

def step_synthesis(lab: Lab, evidence: dict) -> None:
    print("3. Yosys statistics on the baseline", flush=True)
    defines = {name: str(value) for name, value in defines_of(lab.info).items()}
    numbers = {}
    for target in SYNTH_TARGETS:
        job, data = lab.synthesise(target, f"synthesis {target} baseline")
        tag = f"3.{target}"
        check(f"{tag}: the Yosys job succeeds", job["status"] == "succeeded",
              short({"error": job.get("error"), "log": job["logs"][-6:]}))
        provenance = data["provenance"]
        check(f"{tag}: cells and an estimate scope are recorded",
              data["cells"] > 0 and data["scope"] == "estimate" and data["top"] == "mv_accel"
              and data["summary"]["flipFlops"] > 0, short({k: v for k, v in data.items()
                                                            if k != "provenance"}, 800))
        check(f"{tag}: provenance has tool, version, command, defines, include folders and "
              "source hashes",
              provenance["tool"] == "Yosys" and "Yosys" in (provenance["version"] or "")
              and "read_verilog" in provenance["command"]
              and "hierarchy -check -top mv_accel" in provenance["command"]
              and all(f"-D{name}={value}" in provenance["command"]
                      for name, value in defines.items())
              and provenance["defines"] == defines
              and provenance["includeDirs"] == ["src", "generated"]
              and provenance["ranAt"] and provenance["notIncluded"],
              short(provenance, 900))
        hashes = provenance["sourceHashes"]
        check(f"{tag}: the recorded source hashes are those of the files on disk",
              {"src/mv_accel.sv", "src/sb_requant.sv", "src/sb_params.svh",
               "generated/weights.svh", "generated/vectors.svh"} <= set(hashes)
              and all(sha256_file(lab.root / name) == digest for name, digest in hashes.items()),
              short(hashes, 500))
        numbers[target] = {
            "job": job["id"], "seconds": job_seconds(job), "cells": data["cells"],
            "byType": data["byType"], "summary": data["summary"], "synthesis": provenance[
                "synthesis"], "mapping": provenance["mapping"], "yosys": provenance["version"],
            "command": provenance["command"], "defines": provenance["defines"],
            "sourceHashes": hashes, "ranAt": provenance["ranAt"],
            "notIncluded": provenance["notIncluded"],
        }
    summary = lab.summary()
    rows = {row["target"]: row for row in summary["verified"]}
    check("3. the summary lists the three estimates as estimates, not stale",
          all(rows[f"synthesis-{target}"]["status"] == "estimate" for target in SYNTH_TARGETS)
          and {item["target"] for item in summary["resources"]} >= set(SYNTH_TARGETS)
          and not any(item["stale"] for item in summary["resources"]), short(
              {name: row["status"] for name, row in rows.items()}))
    evidence["synthesis"] = numbers


# ----------------------------------------------------------------------------------------------
# 4. negative controls
# ----------------------------------------------------------------------------------------------

def mutate_expected_count(text: str) -> tuple[str, dict]:
    match = re.search(r"(localparam int SB_EXP_MV_SAT = )(\d+)(;)", text)
    assert match, "generated/expected_counts.svh has no SB_EXP_MV_SAT"
    value = int(match.group(2))
    return (text[:match.start(2)] + str(value + 1) + text[match.end(2):],
            {"constant": "SB_EXP_MV_SAT", "from": value, "to": value + 1,
             "expectField": "sat_count", "expectVector": -1, "expectExpected": value + 1,
             "expectActual": value})


def mutate_weight(text: str) -> tuple[str, dict]:
    match = re.search(r"(\b0: sb_weight_rom = )(-?\d+)(;)", text)
    assert match, "generated/weights.svh has no weight 0"
    value = int(match.group(2))
    new = value + 1 if value < 127 else value - 1
    return (text[:match.start(2)] + str(new) + text[match.end(2):],
            {"constant": "weight[0]", "from": value, "to": new, "expectField": "acc[0]"})


def negative_control(lab: Lab, name: str, relative: str, mutate) -> dict:
    daemon = lab.daemon
    tag = f"4.{name}"
    print(f"4. Negative control: {name} ({relative})", flush=True)
    original = lab.generated_hashes()
    passing = lab.summary()["simulation"]["jobId"]
    text = lab.read_project_file(relative)
    changed, plan = mutate(text)
    lab.write_project_file(relative, changed)
    now = lab.generated_hashes()
    check(f"{tag}: exactly one generated file changed on disk",
          [file for file in GENERATED if now[file] != original[file]] == [relative],
          short({file: [original[file], now[file]] for file in GENERATED}))
    summary = lab.summary()
    check(f"{tag}: the earlier passing run is marked stale and not verified",
          summary["simulation"]["jobId"] == passing and summary["simulation"]["stale"] is True
          and "design files changed" in str(summary["simulation"]["staleReason"])
          and not_verified(summary), short(summary["simulation"]))
    overview = next(item for item in lab.overview()["results"] if item["kind"] == "simulation")
    check(f"{tag}: the project overview also calls that run stale",
          overview["state"] == "stale" and overview["job"] == passing, short(overview))

    job = lab.simulate(f"simulation failing {name}")
    result = daemon.artifact_json(job, "sb-result.json")
    check(f"{tag}: the simulation FAILS", job["status"] == "failed"
          and "Simulation failed" in (job.get("error") or ""),
          short({"status": job["status"], "error": job.get("error")}))
    check(f"{tag}: sb-result.json shows mismatches >= 1 and a first mismatch",
          isinstance(result, dict) and result["mismatches"] >= 1
          and isinstance(result.get("first_mismatch"), dict) and result["params_match"] is True,
          short(result))
    first = result["first_mismatch"]
    if "expectVector" in plan:
        check(f"{tag}: the first mismatch is the changed constant",
              first == {"vector": plan["expectVector"], "field": plan["expectField"],
                        "expected": plan["expectExpected"], "actual": plan["expectActual"]},
              short(first))
    else:
        check(f"{tag}: the first mismatch is an accumulator of row 0 (the changed weight's row)",
              first["field"] == plan["expectField"] and first["vector"] >= 0, short(first))
    logs = job["logs"]
    check(f"{tag}: the log has the FAIL line and exactly one SB_RESULT line before $fatal",
          any(line.startswith("FAIL:") for line in logs)
          and len([line for line in logs if line.startswith("SB_RESULT ")]) == 1, short(logs[-5:]))
    failed = lab.summary()
    check(f"{tag}: the summary says failed (not verified) and names the first mismatch",
          failed["simulation"]["status"] == "failed" and failed["simulation"]["jobId"] == job["id"]
          and failed["simulation"]["stale"] is False and not_verified(failed)
          and failed["simulation"]["result"]["first_mismatch"] == first,
          short({"simulation": failed["simulation"], "row": simulation_row(failed)}))
    if "detail" not in simulation_row(failed) or "mismatch" not in simulation_row(failed)["detail"]:
        observe("summary-row-detail",
                f"after the failing {name} run the 'verified' row for the simulation says "
                f"'{short(simulation_row(failed)['detail'], 140)}': it does not name the "
                "mismatch; the first mismatch is in simulation.result.first_mismatch only")

    script_job, manifest = lab.run_script("vectors", f"vectors fixing {name}")
    check(f"{tag}: re-running the vectors script succeeds", script_job["status"] == "succeeded",
          short(script_job.get("error")))
    restored = lab.generated_hashes()
    check(f"{tag}: the script restores every generated file byte for byte", restored == original,
          short({file: [original[file], restored[file]] for file in GENERATED
                 if restored[file] != original[file]}))
    fixed = next((item for item in manifest["files"]["changed"] if item["path"] == relative), None)
    check(f"{tag}: the script manifest records the file going from the changed bytes back",
          fixed is not None and fixed["change"] == "modified"
          and fixed["beforeSha256"] == now[relative] and fixed["sha256"] == original[relative],
          short(manifest["files"]))
    waiting = lab.summary()
    check(f"{tag}: before the new simulation nothing is presented as verified",
          not_verified(waiting), short(simulation_row(waiting)))
    again = lab.simulate(f"simulation fixed {name}")
    check(f"{tag}: the simulation passes again", again["status"] == "succeeded",
          short({"error": again.get("error"), "log": again["logs"][-6:]}))
    final = lab.summary()
    check(f"{tag}: the summary says verified again, fresh, for the same parameters",
          simulation_row(final)["status"] == "verified" and final["simulation"]["stale"] is False
          and final["simulation"]["jobId"] == again["id"]
          and final["simulation"]["paramsMatch"] is True,
          short({"row": simulation_row(final), "simulation": final["simulation"]["jobId"]}))
    return {
        "file": relative, "change": {k: v for k, v in plan.items() if not k.startswith("expect")},
        "mutatedSha256": now[relative], "originalSha256": original[relative],
        "passingJobBefore": passing, "failingJob": job["id"], "failingStatus": job["status"],
        "failingError": job.get("error"), "mismatches": result["mismatches"],
        "firstMismatch": first,
        "summaryAfterEdit": {"stale": True, "reason": summary["simulation"]["staleReason"]},
        "summaryAfterFailure": {"status": failed["simulation"]["status"],
                                "verifiedRow": simulation_row(failed)},
        "fixScriptJob": script_job["id"], "bytesRestored": True, "passingJobAfter": again["id"],
        "summaryAfterFix": {"verifiedRow": simulation_row(final),
                            "stale": final["simulation"]["stale"]},
    }


def step_negative_controls(lab: Lab, evidence: dict) -> None:
    evidence["negativeControl"] = {
        "expectedConstant": negative_control(lab, "expected-constant",
                                             "generated/expected_counts.svh",
                                             mutate_expected_count),
        "romWeight": negative_control(lab, "rom-weight", "generated/weights.svh", mutate_weight),
    }


# ----------------------------------------------------------------------------------------------
# 5. the ASIC pipeline
# ----------------------------------------------------------------------------------------------

def wait_for_pipeline(lab: Lab, run_id: str, timeout: int) -> dict:
    """Poll the pipeline record until the run is over; a run that outlasts the timeout is
    cancelled (a LibreLane run must never be left behind on this machine)."""
    daemon = lab.daemon
    started = time.time()
    deadline = started + timeout
    beat = 0.0
    errors = 0
    while time.time() < deadline:
        try:
            record = daemon.get(f"/api/v1/pipelines/{run_id}", descriptorPath=lab.descriptor)
            errors = 0
        except RuntimeError as error:  # one failed poll is not a failed build
            errors += 1
            if errors >= 5:
                raise
            print(f"    (poll failed, trying again: {short(str(error), 160)})", flush=True)
            time.sleep(5)
            continue
        manifest = record.get("manifest") or {}
        if manifest.get("status") not in {"running", None}:
            return record
        if time.time() - beat >= 60:
            beat = time.time()
            build = manifest.get("asicJobId")
            detail = ""
            if build:
                job = daemon.get(f"/api/v1/jobs/{build}")
                detail = f", build stage {job['stage']} ({round(job['progress'] * 100)} %)"
            print(f"    ... {round(time.time() - started)} s, phase "
                  f"{manifest.get('phase')}{detail}", flush=True)
        time.sleep(5)
    cancel_pipeline(daemon, run_id, lab.descriptor)
    raise TimeoutError(f"pipeline {run_id} did not finish in {timeout} s (it was cancelled)")


def cancel_pipeline(daemon: Daemon, run_id: str, descriptor: str) -> None:
    """Best effort: ask the daemon to stop a pipeline run and give it a moment to do so."""
    try:
        daemon.post(f"/api/v1/pipelines/{run_id}/cancel", {})
        for _ in range(24):
            time.sleep(5)
            manifest = daemon.get(f"/api/v1/pipelines/{run_id}",
                                  descriptorPath=descriptor).get("manifest") or {}
            if manifest.get("status") != "running":
                break
    except (RuntimeError, OSError):
        pass


def run_pipeline(lab: Lab, role: str) -> tuple[dict, float]:
    """One pipeline run (the project's simulation, then its LibreLane build): the final record
    and the wall-clock seconds it took. Its jobs are registered for the restart comparison."""
    started = lab.daemon.post("/api/v1/pipelines", {"descriptorPath": lab.descriptor,
                                                    "simulate": True})
    ACTIVE_PIPELINE[:] = [started["id"], lab.descriptor]
    began = time.time()
    record = wait_for_pipeline(lab, started["id"], PIPELINE_TIMEOUT)
    ACTIVE_PIPELINE.clear()
    for job_id, label in ((record["jobs"]["build"], role),
                          (record["jobs"]["simulation"], f"pipeline simulation ({role})")):
        if job_id:
            lab.jobs[job_id] = label
    return record, round(time.time() - began, 1)


def stage_view(stage: dict) -> dict:
    return {"state": stage["state"], "seconds": stage["seconds"],
            "detail": short(stage.get("detail") or "", 300),
            "metrics": {m["key"]: m["value"] for m in stage["metrics"]},
            "checks": {c["id"]: c["status"] for c in stage["checks"]}}


def asic_record_summary(lab: Lab, record: dict) -> dict:
    """What a user can read about one pipeline run, for the evidence."""
    daemon = lab.daemon
    build_id = record["jobs"]["build"]
    job = daemon.get(f"/api/v1/jobs/{build_id}") if build_id else {}
    evidence = job.get("buildEvidence") or {}
    config = {}
    if job.get("generatedConfig"):
        try:
            config = json.loads(lab.read_project_file(job["generatedConfig"]))
        except (RuntimeError, ValueError):
            config = {}
    gds = record.get("gds") or {}
    return {
        "pipeline": record["id"], "status": record["status"],
        "manifestStatus": (record.get("manifest") or {}).get("status"),
        "manifestError": (record.get("manifest") or {}).get("error"),
        "jobs": record["jobs"], "buildSeconds": job_seconds(job) if job else None,
        "stages": {stage["id"]: stage_view(stage) for stage in record["stages"]},
        "outcomes": {o["id"]: {"state": o["state"], "detail": short(o.get("detail") or "", 400)}
                     for o in record["outcomes"]},
        "tools": record["tools"],
        "technology": {k: record["technology"].get(k) for k in
                       ("pdk", "scl", "flow", "title", "recordedPdk")},
        "gds": {"name": Path(gds["path"]).name, "bytes": gds.get("bytes"),
                "sha256": gds.get("sha256")} if gds else None,
        "jobMetrics": job.get("metrics"),
        "buildChecks": [{"id": c["id"], "label": c["label"], "status": c["status"],
                         "required": c["required"], "value": c.get("value"),
                         "detail": short(c.get("detail") or "", 260)}
                        for c in evidence.get("checks", [])],
        "accepted": evidence.get("accepted"), "acceptancePolicy": evidence.get("policy"),
        "config": {key: config.get(key) for key in (
            "DESIGN_NAME", "CLOCK_PORT", "CLOCK_PERIOD", "PDK", "STD_CELL_LIBRARY",
            "VERILOG_FILES", "VERILOG_INCLUDE_DIRS", "SYNTH_DEFINES", "FP_SIZING", "DIE_AREA")
            if key in config},
    }


def failure_cause(record: dict) -> dict:
    """Why a pipeline run failed, quoted from the record: stage, detail, hint, failing checks."""
    failing = [stage for stage in record["stages"] if stage["state"] == "failed"]
    checks = [{"stage": stage["id"], "id": item["id"], "status": item["status"],
               "detail": item["detail"], "hint": item.get("hint")}
              for stage in record["stages"] for item in stage["checks"]
              if item["required"] and item["status"] in {"failed", "missing"}]
    return {"manifestError": (record.get("manifest") or {}).get("error"),
            "failedStages": [{"stage": stage["id"], "detail": stage.get("detail"),
                              "hint": stage.get("hint")} for stage in failing],
            "failedChecks": checks}


def setup_slack(record: dict) -> float | None:
    """The worst setup slack the build reported, in ns (None when it did not report one)."""
    for stage in record["stages"]:
        for item in stage["checks"]:
            if item["id"] == "setup" and isinstance(item.get("value"), int | float):
                return float(item["value"])
        for metric in stage["metrics"]:
            if metric["key"] == "timing__setup__ws":
                return float(metric["value"])
    return None


def resolved_config(lab: Lab, record: dict) -> dict:
    """The configuration LibreLane resolved for a run (its resolved.json, listed among the gds
    stage's artifacts); empty when the run left none."""
    gds_stage = next(item for item in record["stages"] if item["id"] == "gds")
    artifact = next((item for item in gds_stage["artifacts"] if item["name"] == "resolved.json"),
                    None)
    if artifact is None:
        return {}
    try:
        return json.loads(lab.read_project_file(artifact["path"]))
    except (RuntimeError, ValueError):
        return {}


def corner_slacks(lab: Lab, record: dict) -> dict:
    """The worst setup and hold slack per corner (ns), read from the last timing-stage step that
    saved a state, and the corners LibreLane's checker judges (the wildcards of the run's
    SETUP_VIOLATION_CORNERS or TIMING_VIOLATION_CORNERS): a setup violation in a judged corner
    fails the run, one in any other corner is only a warning."""
    stage = next(item for item in record["stages"] if item["id"] == "timing")
    found: dict[str, dict[str, float]] = {"setup": {}, "hold": {}}
    for step in reversed([item for item in stage["steps"] if item["state"] == "completed"]):
        try:
            state = json.loads(lab.read_project_file(f"{step['directory']}/state_out.json"))
        except (RuntimeError, ValueError):
            continue
        metrics = state.get("metrics", {}) if isinstance(state, dict) else {}
        for kind in found:
            prefix = f"timing__{kind}__ws__corner:"
            found[kind] = {key[len(prefix):]: float(value) for key, value in metrics.items()
                           if key.startswith(prefix) and isinstance(value, int | float)}
        if found["setup"]:
            break
    resolved = resolved_config(lab, record)
    wildcards = (resolved.get("SETUP_VIOLATION_CORNERS") or resolved.get("TIMING_VIOLATION_CORNERS")
                 or [])
    judged = {corner: slack for corner, slack in found["setup"].items()
              if any(fnmatch.fnmatchcase(corner, wildcard) for wildcard in wildcards)}
    return {"setupByCorner": found["setup"], "holdByCorner": found["hold"],
            "judgedWildcards": wildcards, "judgedSetupByCorner": judged,
            "judgedWorstSetup": min(judged.values()) if judged else None}


FINAL_METRIC_KEYS = (
    "design__die__area", "design__core__area", "design__die__bbox", "design__instance__area",
    "design__instance__area__stdcell", "design__instance__count",
    "design__instance__count__stdcell", "design__instance__utilization__stdcell", "design__io",
    "route__wirelength", "route__vias",
    "clock__skew__worst_setup", "clock__skew__worst_hold", "timing__setup__ws",
    "timing__setup__tns", "timing__setup_vio__count", "timing__hold__ws",
    "timing__hold_vio__count", "design__max_slew_violation__count",
    "design__max_cap_violation__count", "design__max_fanout_violation__count", "power__total",
    "power__internal__total", "power__switching__total", "power__leakage__total",
    "route__drc_errors", "magic__drc_error__count", "klayout__drc_error__count",
    "design__lvs_error__count", "design__xor_difference__count", "route__antenna_violation__count",
    "ir__drop__worst", "design__lint_error__count", "design__lint_warning__count",
    "design__inferred_latch__count", "flow__errors__count", "flow__warnings__count")


def final_metrics(lab: Lab, record: dict) -> dict:
    """Selected numbers of the run's final/metrics.json (listed among the gds stage's artifacts)."""
    gds_stage = next(item for item in record["stages"] if item["id"] == "gds")
    artifact = next((item for item in gds_stage["artifacts"] if item["name"] == "metrics.json"),
                    None)
    if artifact is None:
        return {}
    try:
        metrics = json.loads(lab.read_project_file(artifact["path"]))
    except (RuntimeError, ValueError):
        return {}
    return {key: metrics[key] for key in FINAL_METRIC_KEYS if key in metrics}


def only_setup_timing_failed(record: dict) -> bool:
    """True when the run failed and the only thing that failed is setup timing: the only failing
    stage is the timing stage, and the only step that did not finish (LibreLane's checkers
    record their errors and let the flow run on) is the setup-violations checker. Hold, slew,
    DRC, LVS or any other failing step means a longer clock period is not the whole answer."""
    failed = [stage for stage in record["stages"] if stage["state"] == "failed"]
    if {stage["id"] for stage in failed} != {"timing"}:
        return False
    open_steps = [step for stage in record["stages"] for step in stage["steps"]
                  if step["state"] in {"failed", "incomplete", "cancelled", "interrupted"}]
    failing_checks = [item for stage in record["stages"] for item in stage["checks"]
                      if item["required"] and item["status"] in {"failed", "missing"}]
    return (bool(open_steps)
            and all(re.sub(r"-\d+$", "", step["slug"]).lower() == "checker-setupviolations"
                    for step in open_steps)
            and all(item["id"] == "setup" for item in failing_checks))


def check_accepted_record(lab: Lab, record: dict, tag: str) -> dict:
    daemon = lab.daemon
    manifest = record["manifest"]
    stages = {stage["id"]: stage for stage in record["stages"]}
    outcomes = {item["id"]: item for item in record["outcomes"]}
    check(f"{tag}: the pipeline finished and succeeded", manifest["status"] == "succeeded",
          short(failure_cause(record), 1500))
    check(f"{tag}: the simulation stage ran and passed", stages["simulation"]["state"] == "passed",
          short(stages["simulation"]))
    check(f"{tag}: every build stage ran",
          all(stages[stage]["state"] in {"passed", "review"} for stage in BUILD_STAGES),
          json.dumps({k: v["state"] for k, v in stages.items()}))
    check(f"{tag}: build checks accepted (passed, or accepted with items to review)",
          outcomes["build"]["state"] in {"passed", "review"}, outcomes["build"]["detail"])
    check(f"{tag}: no shuttle target, so the precheck is not applicable",
          outcomes["target"]["state"] == "not_applicable", outcomes["target"]["state"])
    check(f"{tag}: external acceptance is never inferred",
          outcomes["external"]["state"] == "not_established", outcomes["external"]["state"])
    tools = record["tools"]
    check(f"{tag}: exact tool and PDK versions are recorded with the run",
          all(tools.get(key) for key in ("librelane", "yosys", "openroad", "klayout", "magic",
                                         "netgen", "pdk", "verilator")), json.dumps(tools))
    check(f"{tag}: artifacts belong to their stages",
          all(stages[stage]["artifacts"] for stage in ("synthesis", "routing", "timing", "gds")))
    gds = record["gds"]
    check(f"{tag}: a real GDS exists", bool(gds) and gds["bytes"] > 10_000 and gds["sha256"],
          str(gds))
    # What LibreLane itself resolved: the applied parameters must have reached the flow.
    resolved = resolved_config(lab, record)
    applied = {f"{name}={value}" for name, value in defines_of(lab.info).items()}
    given = {str(item).removeprefix("-D")
             for item in (resolved.get("VERILOG_DEFINES") or resolved.get("SYNTH_DEFINES") or [])}
    clock = lab.info["descriptor"]["asic"]["clock"]
    check(f"{tag}: LibreLane resolved the applied parameters as defines, the design top and the "
          "clock", bool(resolved) and given == applied
          and resolved.get("DESIGN_NAME") == "mv_accel"
          and resolved.get("CLOCK_PORT") == clock["port"]
          and resolved.get("CLOCK_PERIOD") == clock["periodNs"],
          short({"resolved.json": bool(resolved), "defines": sorted(given),
                 "applied": sorted(applied), "top": resolved.get("DESIGN_NAME"),
                 "clock": [resolved.get("CLOCK_PORT"), resolved.get("CLOCK_PERIOD")]}, 900))
    info = daemon.get("/api/v1/gds/info", descriptorPath=lab.descriptor, path=gds["path"])
    names = {layer["name"] for layer in info["layers"]}
    check(f"{tag}: the layout is read back with the PDK's layer names, top mv_accel",
          info["palette"] == "pdk" and "met1.drawing" in names and info["top"] == "mv_accel",
          short({"top": info["top"], "palette": info["palette"], "layers": sorted(names)[:6]}))
    x0, y0, x1, y1 = info["bboxUm"]
    window = daemon.get("/api/v1/gds/window", descriptorPath=lab.descriptor, path=gds["path"],
                        x0=x0, y0=y0, x1=x1, y1=y1)
    check(f"{tag}: shapes are readable from the final GDS", window["shapes"] > 1000,
          f"{window['shapes']} shapes")
    summary = lab.summary()
    asic = summary["asic"]
    row = next(item for item in summary["verified"] if item["target"] == "asic")
    check(f"{tag}: the lab summary says the build checks accepted this run (and only that)",
          asic is not None and asic["jobId"] == record["jobs"]["build"] and asic["accepted"] is True
          and asic["status"] == "succeeded" and asic["stale"] is False
          and row["status"] == "verified" and "build checks only" in row["detail"]
          and "not a tapeout" in row["detail"], short({"asic": asic, "row": row}))
    librelane = [item for item in summary["resources"] if item["target"] not in SYNTH_TARGETS]
    check(f"{tag}: the lab shows LibreLane's own cell count and area for SKY130A",
          bool(librelane) and librelane[0]["cells"] and librelane[0]["areaUm2"]
          and librelane[0]["provenance"]["tool"] == "Yosys", short(librelane, 500))
    result = asic_record_summary(lab, record)
    result["resolvedByLibreLane"] = {key: resolved.get(key) for key in (
        "DESIGN_NAME", "VERILOG_DEFINES", "CLOCK_PORT", "CLOCK_PERIOD", "PDK", "STD_CELL_LIBRARY",
        "FP_SIZING", "FP_CORE_UTIL", "DIE_AREA", "PL_TARGET_DENSITY_PCT",
        "TIMING_VIOLATION_CORNERS", "SETUP_VIOLATION_CORNERS") if key in resolved}
    slacks = corner_slacks(lab, record)
    result["slackByCorner"] = slacks
    result["finalMetrics"] = final_metrics(lab, record)
    result["layout"] = {"top": info["top"], "bboxUm": info["bboxUm"], "layers": len(info["layers"]),
                        "shapes": window["shapes"], "truncated": window["truncated"]}
    result["labSummary"] = {"asic": asic, "row": row, "synthesisStat": [
        {k: v for k, v in item.items() if k not in {"provenance", "byType"}}
        for item in librelane]}
    # Things a reader of "accepted" must not miss (recorded, not failed: the policy is LibreLane's).
    unjudged = {corner: slack for corner, slack in slacks["setupByCorner"].items()
                if corner not in slacks["judgedSetupByCorner"] and slack < 0}
    if unjudged:
        worst = min(unjudged, key=lambda corner: unjudged[corner])
        observe("asic-setup-fails-at-unjudged-corners",
                f"accepted, yet setup slack is negative at {len(unjudged)} corner(s) that "
                f"LibreLane's default policy for this PDK does not judge "
                f"({', '.join(slacks['judgedWildcards'])} only): worst {unjudged[worst]:.2f} ns at "
                f"{worst} while the judged corners are met (worst "
                f"{slacks['judgedWorstSetup']:.2f} ns). The lab's summary row for the ASIC says: "
                f"\"{row['detail']}\"")
    metrics = result["finalMetrics"]
    if metrics.get("design__instance__area") == metrics.get("design__core__area"):
        observe("asic-summary-area-is-the-filled-core",
                f"the lab summary's ASIC area ({asic['areaUm2']} um^2) is the instance area after "
                "filler insertion, which equals the core area; the standard cells themselves "
                f"cover {metrics.get('design__instance__area__stdcell')} um^2 and the synthesised "
                f"netlist {librelane[0]['areaUm2']} um^2")
    return result


def step_asic(lab: Lab, evidence: dict, args: argparse.Namespace) -> str:
    daemon = lab.daemon
    print("5. ASIC: simulate, then LibreLane on SKY130A (this takes a while)", flush=True)
    asic: dict = {"scope": "LibreLane build checks only: not a shuttle precheck, not signoff, "
                           "not external acceptance"}
    evidence["asic"] = asic
    record, seconds = run_pipeline(lab, "asic build")
    asic["wallSeconds"] = seconds
    final_id = record["id"]
    if (record["manifest"] or {}).get("status") != "succeeded":
        cause = failure_cause(record)
        slacks = corner_slacks(lab, record)
        asic["firstRun"] = {**asic_record_summary(lab, record), "cause": cause,
                            "slackByCorner": slacks, "label": "shipped settings",
                            "wallSeconds": seconds}
        print(f"    the build did not succeed: {short(cause, 1500)}", flush=True)
        print(f"    setup slack by corner: {short(slacks, 900)}", flush=True)
        # The slack of the corners the checker judges (the others only warn); else the worst.
        slack = slacks["judgedWorstSetup"]
        if slack is None:
            slack = setup_slack(record)
        if not (only_setup_timing_failed(record) and slack is not None and slack < 0
                and not args.no_asic_rerun):
            check("5. the ASIC pipeline succeeded with the shipped settings", False,
                  "the cause, quoted from the run's own record: " + short(cause, 1800))
        period = float(lab.info["descriptor"]["asic"]["clock"]["periodNs"])
        path_ns = period - slack   # the slowest path's delay in the corners that are judged
        new_period = float(math.ceil(path_ns * 1.1))
        change = {"asic.clock.periodNs": {"from": period, "to": new_period},
                  "reason": f"only setup timing failed: the worst setup slack in the corners the "
                            f"checker judges ({', '.join(slacks['judgedSetupByCorner']) or 'all'})"
                            f" was {slack} ns at {period:g} ns, so the slowest path needs about "
                            f"{path_ns:g} ns; the new period adds 10 % and rounds up to a whole "
                            "ns. It is not proven to be the smallest period that passes: the run "
                            "is repeated once."}
        print(f"    rerun with asic.clock.periodNs {period:g} -> {new_period:g}", flush=True)
        changed = json.loads(json.dumps(lab.info["descriptor"]))
        changed["asic"]["clock"]["periodNs"] = new_period
        lab.info = daemon.request("PUT", "/api/v1/projects/settings", {
            "descriptorPath": lab.descriptor, "expectedDescriptor": lab.info["descriptor"],
            "descriptor": changed})
        asic["change"] = change
        asic["label"] = f"rerun with asic.clock.periodNs={new_period:g} (shipped {period:g})"
        record, seconds = run_pipeline(lab, "asic build (rerun)")
        asic["rerunWallSeconds"] = seconds
        final_id = record["id"]
        if (record["manifest"] or {}).get("status") != "succeeded":
            cause = failure_cause(record)
            asic["rerun"] = {**asic_record_summary(lab, record), "cause": cause,
                             "label": asic["label"], "wallSeconds": seconds}
            check(f"5. the ASIC pipeline succeeded in the {asic['label']}", False,
                  "the cause, quoted from the run's own record: " + short(cause, 1800))
    else:
        asic["label"] = "shipped settings, first run"
    asic.update(check_accepted_record(lab, record, "5"))
    asic["pipelineId"] = final_id
    asic["acceptedWithShippedSettings"] = "change" not in asic
    review = [c for c in asic["buildChecks"] if c["status"] == "review"]
    if review:
        observe("asic-review-items", "accepted with items to review: " + "; ".join(
            f"{c['label']} ({short(c['detail'], 120)})" for c in review))
    inputs = next(stage for stage in record["stages"] if stage["id"] == "inputs")
    if inputs["state"] == "review":
        observe("asic-no-constraints", "the project has no constraints file, so the 'inputs' "
                f"stage is a review item: {short(inputs['detail'], 200)}")
    return final_id


# ----------------------------------------------------------------------------------------------
# 6. the FPGA handoff
# ----------------------------------------------------------------------------------------------

def step_handoff(lab: Lab, evidence: dict) -> None:
    daemon = lab.daemon
    print("6. FPGA handoff", flush=True)
    written = daemon.post("/api/v1/projects/handoff", {"descriptorPath": lab.descriptor})
    archive = lab.root / written["path"]
    check("6. the handoff ZIP is written inside the project, its checksum is reported",
          archive.is_file() and sha256_file(archive) == written["sha256"]
          and written["readyForTapeout"] is False, short(written))
    with zipfile.ZipFile(archive) as zipped:
        names = zipped.namelist()
        guide = zipped.read("NANOMUCK-HANDOFF.md").decode("utf-8")
        manifest_text = zipped.read("wafersmith-handoff-manifest.json").decode("utf-8")
        contents = {name: hashlib.sha256(zipped.read(name)).hexdigest() for name in names}
    manifest = json.loads(manifest_text)
    check("6. the ZIP carries the sources, the project file, the guide and the manifest",
          {"src/mv_accel.sv", "src/sb_requant.sv", "src/sb_params.svh", "tb/mv_accel_tb.sv",
           "generated/vectors.svh", "generated/weights.svh", "model/weights.json",
           "NANOMUCK-HANDOFF.md", "wafersmith-handoff-manifest.json"} <= set(names)
          and any(name.endswith(".sbproj") for name in names), str(names))
    check("6. the manifest hashes equal the files in the ZIP and the files in the project",
          all(contents[name] == digest and sha256_file(lab.root / name) == digest
              for name, digest in manifest["sha256"].items()) and len(manifest["sha256"]) == len(
                  names) - 2, short(manifest["sha256"], 400))
    check("6. the handoff says it is not a tapeout certificate (readyForTapeout false)",
          manifest["readyForTapeout"] is False and manifest["review"]["readyForTapeout"] is False
          and "not a bitstream or a tapeout certificate" in guide)
    platforms = {item["name"]: item["support"] for item in manifest["review"]["platforms"]}
    flat_guide = " ".join(guide.split())   # the guide wraps its lines; compare the sentences
    check("6. the ZIP says no FPGA flow ran: its guide and its platform table state that there is "
          "no FPGA build, place-and-route or board integration",
          "does not yet build/program FPGA boards or run Vivado, Quartus, nextpnr" in flat_guide
          and "no build/program integration" in platforms.get("Vivado / Quartus / nextpnr", ""),
          short({"guide": [line for line in guide.splitlines() if "nextpnr" in line],
                 "platforms": platforms}, 900))
    findings = manifest["review"]["findings"]
    counts: dict[str, int] = {}
    for item in findings:
        key = f"{item['severity']}/{item['code']}"
        counts[key] = counts.get(key, 0) + 1
    vendor = [item for item in findings if item["code"] == "vendor-ip"]
    macros = sorted({m for item in vendor for m in re.findall(
        r"\bSB_[A-Z0-9_]+\b", (lab.root / (item["path"] or "")).read_text("utf-8").splitlines()[
            item["line"] - 1] if item["path"] and item["line"] else "")})
    if vendor:
        observe("handoff-vendor-ip-false-positives",
                f"the portability scan inside the handoff flags {len(vendor)} lines of the lab's "
                f"own files as 'Possible FPGA-specific primitive/IP' ({', '.join(macros[:6])}"
                "...): its vendor pattern treats every SB_ name (the iCE40 primitive prefix) as "
                "a primitive, and every lab parameter starts with SB_")
    text = (guide + "\n" + manifest_text).lower()
    mentions = {"not performed": "not performed" in text,
                "place and route": bool(re.search(r"place[- ]and[- ]route", text)),
                "timing": "timing" in text}
    # The two statements the lab itself makes (docs/INFERENCE_LAB.md): labelled in the ZIP too?
    check("6. the handoff states that FPGA place and route and timing are 'not performed'",
          all(mentions.values()), "the ZIP's guide and manifest say: "
          + short([line for line in guide.splitlines() if "FPGA" in line or "nextpnr" in line], 500)
          + f" ; wording present: {mentions}", fatal=False)
    row = next(item for item in lab.summary()["verified"] if item["target"] == "fpga")
    check("6. the lab summary labels FPGA place and route and timing closure 'not performed'",
          row["status"] == "not_performed" and "place and route" in row["detail"]
          and "timing closure" in row["detail"] and "not performed" in row["detail"], short(row))
    evidence["handoff"] = {
        "path": Path(written["path"]).name, "sha256": written["sha256"], "files": written["files"],
        "readyForTapeout": written["readyForTapeout"], "zipEntries": sorted(names),
        "reviewStatus": manifest["review"]["status"], "findingCounts": counts,
        "wordingInZip": mentions,
        "guideStatesNoFpgaFlow": "does not yet build/program FPGA boards or run Vivado, "
                                 "Quartus, nextpnr" in flat_guide,
        "guideSentence": next((sentence.strip() + "." for sentence in flat_guide.split(". ")
                               if "nextpnr" in sentence), None),
        "labSummaryFpgaRow": row,
    }


# ----------------------------------------------------------------------------------------------
# 7. restart
# ----------------------------------------------------------------------------------------------

def pipeline_view(record: dict) -> dict:
    return {"stages": {s["id"]: [s["state"], s["seconds"]] for s in record["stages"]},
            "outcomes": {o["id"]: [o["state"], o["detail"]] for o in record["outcomes"]},
            "gdsSha256": (record.get("gds") or {}).get("sha256"), "tools": record["tools"],
            "jobs": record["jobs"], "status": record["status"],
            "manifest": (record.get("manifest") or {}).get("status")}


def snapshot(lab: Lab, pipeline_id: str | None) -> dict:
    daemon = lab.daemon
    jobs = {}
    for job_id in lab.jobs:
        job = daemon.get(f"/api/v1/jobs/{job_id}")
        jobs[job_id] = {"status": job["status"], "error": job.get("error"),
                        "artifacts": [a["name"] for a in job["artifacts"]]}
    snap = {"summary": lab.summary(), "jobs": jobs}
    if pipeline_id:
        record = daemon.get(f"/api/v1/pipelines/{pipeline_id}", descriptorPath=lab.descriptor)
        snap["pipeline"] = pipeline_view(record)
        snap["fullRecord"] = record
    return snap


def step_restart(lab: Lab, evidence: dict, pipeline_id: str | None) -> None:
    daemon = lab.daemon
    print("7. Restart the daemon: the results must come back", flush=True)
    before = snapshot(lab, pipeline_id)
    daemon.stop()
    daemon.start()
    lab.info = daemon.post("/api/v1/projects/open", {"descriptorPath": lab.descriptor})
    after = snapshot(lab, pipeline_id)
    check("7. the lab summary is unchanged after a restart (same verified rows, results, "
          "resources and ASIC block)", after["summary"] == before["summary"], short(
              [key for key in before["summary"] if before["summary"][key]
               != after["summary"][key]]))
    if pipeline_id:
        runs = daemon.get("/api/v1/pipelines", descriptorPath=lab.descriptor)["runs"]
        check("7. the pipeline run is listed again",
              any(item["id"] == pipeline_id for item in runs))
        check("7. the pipeline record is unchanged: stages, outcomes, GDS checksum, tool versions",
              after["pipeline"] == before["pipeline"], short(
                  [key for key in before["pipeline"]
                   if before["pipeline"][key] != after["pipeline"][key]]))
    failed = {job_id: item for job_id, item in after["jobs"].items()
              if lab.jobs[job_id].startswith("simulation failing")}
    check("7. the failed negative-control jobs are still listed, as failed",
          len(failed) == (2 if "negativeControl" in evidence else 0)
          and all(item["status"] == "failed" for item in failed.values())
          and all(job_id in {j["id"] for j in daemon.request("GET", "/api/v1/jobs")}
                  for job_id in failed), short(failed))
    check("7. every job recorded in this run has the same status and artifacts after a restart",
          after["jobs"] == before["jobs"], short(
              [job_id for job_id in before["jobs"] if before["jobs"][job_id]
               != after["jobs"].get(job_id)]))
    evidence["restart"] = {
        "daemonStarts": daemon.starts, "summaryUnchanged": True,
        "verifiedRows": {row["target"]: row["status"] for row in after["summary"]["verified"]},
        "pipelineUnchanged": pipeline_id is not None,
        "pipelineRecordIdentical": ("fullRecord" in before and pipeline_id is not None
                                    and before.get("fullRecord") == after.get("fullRecord")),
        "gdsSha256": (after.get("pipeline") or {}).get("gdsSha256"),
        "failedNegativeControlJobs": sorted(failed),
        "jobsChecked": len(after["jobs"]),
    }


# ----------------------------------------------------------------------------------------------
# main
# ----------------------------------------------------------------------------------------------

def prepare_workdir(path: Path) -> None:
    """Empty the work folder, but only one this script made (or an empty one)."""
    resolved = path.resolve()
    unsafe = (len(resolved.parts) < 3 or resolved == ROOT or ROOT in resolved.parents
              or resolved in ROOT.parents or resolved == Path.home().resolve()
              or resolved in Path.home().resolve().parents)
    if unsafe:
        raise SystemExit(f"Refusing to use {resolved} as the work folder")
    if resolved.exists() and any(resolved.iterdir()) and not (resolved / MARKER).exists():
        if not (resolved / "explore").exists():
            raise SystemExit(f"{resolved} is not empty and was not made by this script; use an "
                             "empty folder or a new one")
    shutil.rmtree(resolved, ignore_errors=True)
    resolved.mkdir(parents=True)
    (resolved / MARKER).write_text("Made by scripts/verify_inference_lab.py; safe to delete.\n")


def remove_runtime_scratch(lab: Lab) -> None:
    """Remove the Verilator object folders this run's own simulation jobs left in the managed
    runtime's /tmp (the repository's native tests do the same). Best effort, never fatal."""
    folders = [f"/tmp/nanomuck-{job_id}-obj" for job_id, role in lab.jobs.items()
               if "simulation" in role and re.fullmatch(r"sim-[0-9a-f]+", job_id)]
    if not folders or not shutil.which("wsl.exe"):
        return
    try:
        subprocess.run(["wsl.exe", "--distribution", "NanoMuck", "--user", "siliconbench",
                        "--exec", "rm", "-rf", *folders], check=False, capture_output=True,
                       timeout=120)
        print(f"Removed {len(folders)} simulation object folder(s) from the runtime's /tmp",
              flush=True)
    except (OSError, subprocess.SubprocessError):
        pass


def scrubber(workdir: Path):
    """A function that replaces this machine's paths and user name in any text."""
    forms: set[str] = set()
    for base in (workdir.resolve(), ROOT):
        text = str(base)
        forms.update({text, base.as_posix(), text.replace("\\", "\\\\")})
        posix = base.as_posix()
        if len(posix) > 2 and posix[1] == ":":
            forms.add("/mnt/" + posix[0].lower() + posix[2:])
    patterns = [re.compile(re.escape(form), re.IGNORECASE) for form in
                sorted(forms, key=len, reverse=True)]
    home = Path.home()
    home_forms = {str(home), home.as_posix(), str(home).replace("\\", "\\\\")}
    home_patterns = [re.compile(re.escape(form), re.IGNORECASE) for form in
                     sorted(home_forms, key=len, reverse=True)]
    user = re.compile(rf"\b{re.escape(getpass.getuser())}\b", re.IGNORECASE)

    def scrub(value):
        if isinstance(value, str):
            for pattern in patterns:
                value = pattern.sub("<local>", value)
            for pattern in home_patterns:
                value = pattern.sub("<home>", value)
            return user.sub("<user>", value)
        if isinstance(value, list):
            return [scrub(item) for item in value]
        if isinstance(value, dict):
            return {scrub(key): scrub(item) for key, item in value.items()}
        return value

    return scrub


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--workdir", required=True,
                        help="a new folder with a short path outside the repository; "
                             "the script empties it")
    parser.add_argument("--port", type=int, default=8813)
    parser.add_argument("--evidence", default=str(ROOT / "docs" / "evidence" /
                                                  "inference-lab-accelerator.json"))
    parser.add_argument("--skip-asic", action="store_true",
                        help="skip step 5 (LibreLane); the evidence says so")
    parser.add_argument("--skip-failure", action="store_true",
                        help="skip step 4 (the negative controls); the evidence says so")
    parser.add_argument("--presets", default=",".join(PRESET_ORDER),
                        help="comma-separated preset ids to run, in order (baseline first)")
    parser.add_argument("--no-asic-rerun", action="store_true",
                        help="do not repeat the ASIC run when the shipped settings fail only on "
                             "setup timing (by default the clock period is changed once, by the "
                             "reported slack plus a margin, and the run is repeated once; the "
                             "evidence labels it 'rerun with asic.clock.periodNs=...')")
    args = parser.parse_args()
    preset_ids = [item for item in args.presets.split(",") if item]
    if not preset_ids or preset_ids[0] != "baseline" or set(preset_ids) - set(PRESET_ORDER):
        raise SystemExit("--presets must start with baseline and use known preset ids")
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):   # a redirected Windows console is not UTF-8
            stream.reconfigure(encoding="utf-8", errors="replace")

    workdir = Path(args.workdir)
    prepare_workdir(workdir)
    daemon = Daemon(args.port, workdir)
    lab = Lab(daemon, workdir.resolve())
    began = time.time()
    skipped = [name for name, flag in (("asic", args.skip_asic),
                                       ("negative-controls", args.skip_failure)) if flag]
    if args.presets != ",".join(PRESET_ORDER):
        skipped.append(f"presets (ran only {args.presets})")
    evidence: dict = {
        "date": datetime.now(UTC).strftime("%Y-%m-%d"), "script": "scripts/verify_inference_lab.py",
        "example": "inference-mac (created from the template through POST /api/v1/projects)",
        "command": "python scripts/verify_inference_lab.py " + " ".join(sys.argv[1:]),
        "host": {"platform": platform.platform(), "python": platform.python_version()},
        "skipped": skipped, "checks": CHECKS, "observations": OBSERVATIONS,
    }
    pipeline_id = None
    try:
        print("Starting nanomuckd and creating the project from the inference-mac template",
              flush=True)
        daemon.start()
        health = daemon.get("/api/v1/health")
        evidence["daemon"] = {"version": health.get("version"), "revision": health.get("revision")}
        step_open(lab, evidence)
        step_presets(lab, evidence, preset_ids)
        step_synthesis(lab, evidence)
        if not args.skip_failure:
            step_negative_controls(lab, evidence)
        if not args.skip_asic:
            pipeline_id = step_asic(lab, evidence, args)
        step_handoff(lab, evidence)
        step_restart(lab, evidence, pipeline_id)
        evidence["versions"] = {
            "verilator": evidence["presets"][0]["verilator"],
            "yosys": evidence["synthesis"]["generic"]["yosys"],
            "runtimePython": evidence["presets"][0]["runtimePython"],
            **({"toolsFromPipeline": evidence["asic"]["tools"]} if "asic" in evidence else {}),
        }
        failed = bool(SOFT_FAILURES)
        evidence["result"] = ("failed" if failed else "partial" if skipped else "passed")
        if failed:
            evidence["failedChecks"] = list(SOFT_FAILURES)
            print(f"FAILED checks (the run went on): {SOFT_FAILURES}", flush=True)
        if skipped:
            print(f"PARTIAL RUN: skipped {skipped}: this is not acceptance evidence", flush=True)
        return 1 if failed else 0
    except Exception as error:  # noqa: BLE001 - report and fail the run
        evidence["result"] = "failed"
        evidence["error"] = str(error)
        if SOFT_FAILURES:
            evidence["failedChecks"] = list(SOFT_FAILURES)
        print(f"FAILED: {error}", flush=True)
        return 1
    finally:
        if ACTIVE_PIPELINE:   # an abort must not leave a LibreLane run behind
            print("Cancelling the pipeline run that is still active", flush=True)
            cancel_pipeline(daemon, ACTIVE_PIPELINE[0], ACTIVE_PIPELINE[1])
        daemon.stop()
        remove_runtime_scratch(lab)
        evidence["durationSeconds"] = round(time.time() - began)
        evidence["checksPassed"] = sum(1 for item in CHECKS if item["passed"])
        evidence["checksRun"] = len(CHECKS)
        out = Path(args.evidence)
        out.parent.mkdir(parents=True, exist_ok=True)
        # Evidence is committed: never carry the machine's directory layout or user name.
        text = json.dumps(scrubber(workdir)(evidence), indent=2)
        out.write_text(text + "\n", encoding="utf-8")
        print(f"{evidence['checksPassed']} of {evidence['checksRun']} checks passed. "
              f"Evidence written to {out}", flush=True)


if __name__ == "__main__":
    sys.exit(main())
