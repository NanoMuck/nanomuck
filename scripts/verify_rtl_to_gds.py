#!/usr/bin/env python
"""Milestone 1 acceptance: a fresh Counter example, source to GDSII, with real tools.

Starts a real nanomuckd, creates the Counter project from the shipped template, then drives
the product's own HTTP API:

 1. create timing constraints from the design's real ports (Yosys elaboration) and use them;
 2. run the pipeline (Verilator simulation, then the LibreLane Classic build) and wait;
 3. read the pipeline record and check what a user would see: every stage ran, the build is
    accepted, the three outcomes are distinct, the exact tool and PDK versions are recorded, the
    GDS exists and its shapes can be read through the viewer API with the PDK's layer names;
 4. stop the daemon, start a new one, reopen the project and check the same record comes back
    (results survive a restart);
 5. useful failure case: a 1 ns clock fails timing; the record names the step, quotes LibreLane,
    offers the fix, and still reopens after another restart.

It needs the managed WSL runtime (see docs/RTL_TO_GDS.md) and takes about 3 minutes. Usage
(from the repository root, Windows):

    .venv\\Scripts\\python.exe scripts\\verify_rtl_to_gds.py --workdir <new folder> \\
        [--port 8811] [--evidence docs/evidence/rtl-to-gds.json] [--skip-failure]

To check a PACKAGED service instead of the source (for example the nanomuckd.exe taken out of an
installer), add --daemon-exe <path> --profile <empty folder>: it then runs that executable with its
state in the profile, started with its output on the null device as the desktop shell starts it.

The result of a successful run is written as JSON evidence (tool versions, stage states,
metrics, GDS checksum). Exit status 0 means every check passed.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import UTC, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CHECKS: list[dict] = []
MARKER = ".nanomuck-verify-rtl"


def check(name: str, ok: bool, detail: str = "") -> None:
    # Details are kept for failures only: a passing detail can carry local paths.
    CHECKS.append({"check": name, "passed": bool(ok), "detail": "" if ok else detail})
    print(f"  [{'PASS' if ok else 'FAIL'}] {name}" + (f": {detail}" if detail and not ok else ""))
    if not ok:
        raise AssertionError(f"{name}: {detail}")


class Daemon:
    def __init__(self, port: int, exe: Path | None = None, profile: Path | None = None) -> None:
        self.port = port
        # A packaged nanomuckd.exe (installer or build) instead of the source, and the isolated
        # LOCALAPPDATA of either: nothing of the person's is read or written.
        self.exe = exe
        self.profile = profile
        self.process: subprocess.Popen | None = None

    @property
    def base(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    def start(self) -> None:
        env = {**os.environ}
        cwd = ROOT
        if self.profile is not None:
            self.profile.mkdir(parents=True, exist_ok=True)
            env["LOCALAPPDATA"] = str(self.profile)
            env["NANOMUCK_SETTINGS_DIR"] = str(self.profile / "settings")
        if self.exe is not None:
            # The packaged service, started the way the desktop shell starts it
            # (its output on the null device).
            if self.profile is not None:
                cwd = self.profile
            command = [str(self.exe), "--port", str(self.port)]
        else:
            env["PYTHONPATH"] = str(ROOT / "daemon")
            python = ROOT / ".venv" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
            command = [str(python), "-m", "nanomuckd", "--port", str(self.port)]
        self.process = subprocess.Popen(command, cwd=cwd, env=env,
                                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(120):
            try:
                self.get("/api/v1/health")
                return
            except (urllib.error.URLError, OSError):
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
        self.process.wait(timeout=30)
        self.process = None

    def request(self, method: str, path: str, body: dict | None = None) -> dict:
        data = json.dumps(body).encode() if body is not None else None
        request = urllib.request.Request(self.base + path, data=data, method=method,
                                         headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(request, timeout=300) as response:
                text = response.read().decode()
                return json.loads(text) if text else {}
        except urllib.error.HTTPError as error:
            detail = error.read().decode(errors="replace")
            raise RuntimeError(f"{method} {path} -> {error.code}: {detail}") from error

    def get(self, route: str, /, **query: str) -> dict:
        suffix = ("?" + urllib.parse.urlencode(query)) if query else ""
        return self.request("GET", route + suffix)

    def post(self, path: str, body: dict) -> dict:
        return self.request("POST", path, body)


TRANSIENT_READ_ERRORS: list[str] = []


def wait_for_pipeline(daemon: Daemon, descriptor: str, run_id: str, timeout: int) -> dict:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            record = daemon.get(f"/api/v1/pipelines/{run_id}", descriptorPath=descriptor)
        except RuntimeError as error:
            # A poll that lands while the runtime's scratch folder of the build is being
            # removed (the build has just ended) is answered with HTTP 400 and a raw
            # WinError 3. It is counted, and reported in the evidence, never hidden; the
            # next poll reads the finished record.
            text = str(error)
            if " -> 400:" in text and "WinError 3" in text and len(TRANSIENT_READ_ERRORS) < 5:
                TRANSIENT_READ_ERRORS.append(str(error)[:400])
                time.sleep(1)
                continue
            raise
        manifest = record.get("manifest") or {}
        if manifest.get("status") not in {"running", None}:
            return record
        time.sleep(3)
    raise TimeoutError(f"pipeline {run_id} did not finish in {timeout} s")


def summarize(record: dict) -> dict:
    return {
        "stages": {s["id"]: s["state"] for s in record["stages"]},
        "outcomes": {o["id"]: o["state"] for o in record["outcomes"]},
        "gdsSha256": (record.get("gds") or {}).get("sha256"),
        "tools": record["tools"],
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--workdir", required=True,
                        help="a new folder with a short path outside the repository; "
                             "the script empties it")
    parser.add_argument("--port", type=int, default=8811)
    parser.add_argument("--evidence", default=str(ROOT / "docs" / "evidence" /
                                                  "rtl-to-gds-counter.json"))
    parser.add_argument("--skip-failure", action="store_true")
    parser.add_argument("--daemon-exe", default=None, help=(
        "run a PACKAGED nanomuckd.exe (the one inside an installer, or a build) instead of the "
        "source service; give --profile too, so it keeps its state in a folder of its own"))
    parser.add_argument("--profile", default=None, help=(
        "an empty folder used as LOCALAPPDATA and settings folder of the service; the source "
        "service gets one in the work folder by default"))
    args = parser.parse_args()
    if args.daemon_exe and not Path(args.daemon_exe).is_file():
        parser.error(f"--daemon-exe {args.daemon_exe}: no such file")
    if args.daemon_exe and not args.profile:
        parser.error("--daemon-exe needs --profile, so that nothing of the person's "
                     "is read or written")

    workdir = Path(args.workdir)
    if workdir.exists() and any(workdir.iterdir()) and not (workdir / MARKER).is_file():
        parser.error(f"{workdir} is not empty and was not made by this script: give a new folder")
    shutil.rmtree(workdir, ignore_errors=True)
    workdir.mkdir(parents=True)
    (workdir / MARKER).write_text("Made by scripts/verify_rtl_to_gds.py; safe to delete.\n")
    exe = Path(args.daemon_exe) if args.daemon_exe else None
    profile = Path(args.profile) if args.profile else (workdir / "profile").resolve()
    daemon = Daemon(args.port, exe, profile)
    evidence: dict = {"date": datetime.now(UTC).strftime("%Y-%m-%d"), "example": "counter",
                      "checks": CHECKS}
    if exe is not None:
        import hashlib
        evidence["service"] = {"kind": "packaged nanomuckd.exe, isolated profile",
                               "sha256": hashlib.sha256(exe.read_bytes()).hexdigest()}
    else:
        evidence["service"] = {"kind": "source (python -m nanomuckd)"}
    try:
        print("Starting nanomuckd and creating the Counter project")
        daemon.start()
        health = daemon.get("/api/v1/health")
        evidence["daemon"] = health.get("version")
        project = daemon.post("/api/v1/projects", {"parentPath": str(workdir), "name": "rtl",
                                                   "template": "counter"})
        descriptor = project["descriptorPath"]
        daemon.post("/api/v1/projects/open", {"descriptorPath": descriptor})

        print("1. Constraints from the design's real ports")
        # The sample has a timing file. Take it away: this step is about making one.
        plain = json.loads(Path(descriptor).read_text(encoding="utf-8"))
        without = json.loads(json.dumps(plain))
        del without["asic"]["sdc"]
        daemon.request("PUT", "/api/v1/projects/settings", {
            "descriptorPath": descriptor, "expectedDescriptor": plain, "descriptor": without})
        (workdir / "rtl" / "constraints" / "counter.sdc").unlink()
        created = daemon.post("/api/v1/projects/sdc-template", {"descriptorPath": descriptor})
        sdc = (workdir / "rtl" / created["path"]).read_text(encoding="utf-8")
        check("constraints file written and used", "create_clock" in sdc and created["ports"] > 0,
              created["path"])

        print("2. Pipeline: simulate, then the full build")
        started = daemon.post("/api/v1/pipelines", {"descriptorPath": descriptor,
                                                    "simulate": True})
        record = wait_for_pipeline(daemon, descriptor, started["id"], 1800)
        manifest = record["manifest"]
        check("pipeline finished", manifest["status"] == "succeeded", str(manifest))
        stages = {s["id"]: s for s in record["stages"]}
        outcomes = {o["id"]: o for o in record["outcomes"]}
        check("simulation ran and passed", stages["simulation"]["state"] == "passed")
        check("every build stage ran", all(
            stages[s]["state"] in {"passed", "review"} for s in
            ("rtl_checks", "synthesis", "floorplan", "placement", "cts", "routing", "timing",
             "physical", "gds")), json.dumps({k: v["state"] for k, v in stages.items()}))
        check("constraints are no longer the generic ones",
              stages["inputs"]["state"] in {"passed", "review"} and
              any(c["id"] == "constraints" and c["status"] == "passed"
                  for c in stages["inputs"]["checks"]),
              json.dumps(stages["inputs"]["checks"]))
        check("build checks accepted", outcomes["build"]["state"] in {"passed", "review"},
              outcomes["build"]["detail"])
        check("no shuttle target: precheck not applicable",
              outcomes["target"]["state"] == "not_applicable")
        check("external acceptance never inferred",
              outcomes["external"]["state"] == "not_established")
        tools = record["tools"]
        check("exact tool and PDK versions recorded with the run",
              all(key in tools for key in ("librelane", "yosys", "openroad", "klayout", "magic",
                                           "netgen", "pdk", "verilator")), json.dumps(tools))
        check("artifacts belong to their stages",
              all(stages[s]["artifacts"] for s in ("synthesis", "routing", "timing", "gds")))
        gds = record["gds"]
        check("a real GDS exists", gds and gds["bytes"] > 10_000 and gds["sha256"], str(gds))

        print("3. The actual layout, through the viewer API")
        info = daemon.get("/api/v1/gds/info", descriptorPath=descriptor, path=gds["path"])
        names = {layer["name"] for layer in info["layers"]}
        check("PDK layer names", info["palette"] == "pdk" and "met1.drawing" in names,
              str(sorted(names)[:6]))
        x0, y0, x1, y1 = info["bboxUm"]
        window = daemon.get("/api/v1/gds/window", descriptorPath=descriptor, path=gds["path"],
                            x0=x0, y0=y0, x1=x1, y1=y1)
        check("shapes are readable from the final GDS", window["shapes"] > 1000 and
              not window["truncated"], f"{window['shapes']} shapes")
        evidence["layout"] = {"top": info["top"], "bboxUm": info["bboxUm"],
                              "layers": len(info["layers"]), "shapes": window["shapes"]}
        before = summarize(record)
        evidence["passing"] = {**before, "jobs": record["jobs"],
                               "stageSeconds": {s["id"]: s["seconds"] for s in record["stages"]},
                               "metrics": {s["id"]: s["metrics"] for s in record["stages"]
                                           if s["metrics"]},
                               "technology": {k: record["technology"].get(k) for k in
                                              ("pdk", "scl", "flow", "title", "recordedPdk")}}

        print("4. Restart the daemon: the results must come back")
        daemon.stop()
        daemon.start()
        daemon.post("/api/v1/projects/open", {"descriptorPath": descriptor})
        runs = daemon.get("/api/v1/pipelines", descriptorPath=descriptor)["runs"]
        check("the run is listed after a restart", any(r["id"] == started["id"] for r in runs))
        reopened = daemon.get(f"/api/v1/pipelines/{started['id']}", descriptorPath=descriptor)
        check("same stages, outcomes, GDS checksum and tool versions after a restart",
              summarize(reopened) == before, json.dumps(summarize(reopened)))
        job = daemon.get(f"/api/v1/jobs/{record['jobs']['build']}")
        check("the build job and its artifacts reload", job["status"] == "succeeded" and
              any(a["name"].endswith(".gds") for a in job["artifacts"]))

        if not args.skip_failure:
            print("5. Failure case: a 1 ns clock")
            current = daemon.get("/api/v1/projects/overview", descriptorPath=descriptor)
            descriptor_data = json.loads(Path(descriptor).read_text(encoding="utf-8"))
            changed = json.loads(json.dumps(descriptor_data))
            changed["asic"]["clock"]["periodNs"] = 1.0
            daemon.request("PUT", "/api/v1/projects/settings", {
                "descriptorPath": descriptor, "expectedDescriptor": descriptor_data,
                "descriptor": changed})
            # The constraints file, not the descriptor, carries the clock the flow times.
            sdc_path = workdir / "rtl" / created["path"]
            daemon.request("PUT", "/api/v1/projects/file", {
                "root": project["root"], "path": created["path"],
                "content": sdc_path.read_text(encoding="utf-8").replace(
                    "-period 10", "-period 1")})
            check("the constraints now ask for a 1 ns clock",
                  "-period 1 " in sdc_path.read_text(encoding="utf-8"))
            failed_start = daemon.post("/api/v1/pipelines", {"descriptorPath": descriptor,
                                                             "simulate": False})
            failed = wait_for_pipeline(daemon, descriptor, failed_start["id"], 1800)
            fstages = {s["id"]: s for s in failed["stages"]}
            check("the run failed and says where", failed["manifest"]["status"] == "failed" and
                  fstages["timing"]["state"] == "failed", failed["manifest"]["status"])
            check("it names the step and quotes LibreLane",
                  "setupviolations" in fstages["timing"]["detail"].replace(" ", "") and
                  "Setup violations found" in fstages["timing"]["detail"],
                  fstages["timing"]["detail"])
            check("it offers what to try next", "clock period" in (fstages["timing"]["hint"] or ""))
            check("the build outcome is failed, the other outcomes are untouched",
                  {o["id"]: o["state"] for o in failed["outcomes"]} ==
                  {"build": "failed", "target": "not_applicable", "external": "not_established"})
            check("the earlier run still reopens unchanged",
                  summarize(daemon.get(f"/api/v1/pipelines/{started['id']}",
                                       descriptorPath=descriptor))["gdsSha256"]
                  == before["gdsSha256"])
            stale = daemon.get(f"/api/v1/pipelines/{started['id']}",
                               descriptorPath=descriptor)["stale"]
            check("the older passing run is now marked stale (files or settings changed)",
                  bool(stale) and "changed since" in stale, str(stale))
            daemon.stop()
            daemon.start()
            daemon.post("/api/v1/projects/open", {"descriptorPath": descriptor})
            again = daemon.get(f"/api/v1/pipelines/{failed_start['id']}",
                               descriptorPath=descriptor)
            check("the failure also reopens after a restart",
                  summarize(again) == summarize(failed) and
                  {s["id"]: s["state"] for s in again["stages"]}["timing"] == "failed")
            evidence["failure"] = {**summarize(failed), "timingDetail": fstages["timing"]["detail"],
                                   "timingHint": fstages["timing"]["hint"],
                                   "clockNs": 1.0, "unused": current.get("name")}
            evidence["failure"].pop("unused")
        evidence["result"] = "passed"
        return 0
    except Exception as error:  # noqa: BLE001 - report and fail the run
        evidence["result"] = "failed"
        evidence["error"] = str(error)
        print(f"FAILED: {error}")
        return 1
    finally:
        daemon.stop()
        evidence["transientReadErrors"] = len(TRANSIENT_READ_ERRORS)
        if TRANSIENT_READ_ERRORS:
            evidence["transientReadErrorFirst"] = TRANSIENT_READ_ERRORS[0]
        out = Path(args.evidence)
        out.parent.mkdir(parents=True, exist_ok=True)
        text = json.dumps(evidence, indent=2)
        # Evidence is committed: never carry the machine's directory layout.
        extra = [str(path) for path in (profile, exe.parent if exe else None) if path is not None]
        for local in (str(workdir), str(ROOT), *extra):
            text = text.replace(json.dumps(local)[1:-1], "<local>")
        out.write_text(text + "\n", encoding="utf-8")
        print(f"Evidence written to {out}")


if __name__ == "__main__":
    sys.exit(main())
