"""Guided chip project: the seven stages from idea to bring-up, computed from real state.

Each stage reports ``done``, ``todo``, ``blocked``, ``not_applicable`` or ``ready`` with the
evidence it used and the IDE action that moves it forward. Nothing here runs tools; it reads
the project descriptor and the recorded jobs. A stage is ``done`` only when a successful
result exists for the *current* design files and the *current* settings that result depends
on (see freshness.py). An export counts only if it came from the current accepted build and
is unmodified. Bring-up is physical work NanoMuck cannot observe, so it is never
``done``: it becomes ``ready`` once its procedure exists.
"""

from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any

from nanomuckd.corner_table import missed, missed_said, named
from nanomuckd.freshness import staleness
from nanomuckd.job_records import readable
from nanomuckd.models import ProjectInfo
from nanomuckd.project_tests import several
from nanomuckd.projects import ProjectService
from nanomuckd.run_verdict import bench_files, current_run, is_open, verdict
from nanomuckd.targets import tinytapeout as tt
from nanomuckd.targets import tt_github, wafer_space
from nanomuckd.targets.tt_export import export_status
from nanomuckd.targets.tt_repo_checks import CHECKS, export_record
from nanomuckd.tests_row import one_row, runs_of
from nanomuckd.timing_check import corner_slacks, final_metrics, late, part_run, slow_corner
from nanomuckd.timing_file import clock_source

# Runs that share the ``digital_verification`` kind and check nothing about the design: a tool
# version install (app.py) and the inference lab's script and synthesis runs (inference_api.py).
SUPPORT_PREFIXES = ("install-", "script-", "synth-")
# The parts of Project settings that hold what stage 2 asks for, as the window names them.
SECTIONS = {"design": "RTL inputs", "asic": "Digital ASIC build", "chip": "Chip finishing"}
# A part of the project that is worked on without Verilog: what its file is, the kind of run that
# tests it, and what that is called.
WITHOUT_VERILOG = {"analog": ("circuit", "analog_simulation", "SPICE simulation"),
                   "layout": ("drawing", "layout_verification", "layout check")}


def support_run(job: dict[str, Any]) -> bool:
    return (job.get("kind") == "digital_verification"
            and str(job.get("id", "")).startswith(SUPPORT_PREFIXES))


def chip_build(job: dict[str, Any]) -> bool:
    """Whether this run builds the project's own chip: not a part of it (one step, one block) and
    not a candidate of an experiment."""
    return (job.get("kind") == "asic_flow" and not part_run(job) and not job.get("experiment")
            and not (job.get("runOptions") or {}).get("block"))


def _jobs(project: ProjectInfo, damaged: list[str] | None = None) -> list[dict[str, Any]]:
    """The project's saved job records, newest first, with their logs (so not read_record, whose
    remembered copies have none). A record that cannot be read never stops a project from opening:
    it is left alone and left out, and the name of its run folder is added to ``damaged``."""
    runs = Path(project.root) / ".wafersmith" / "runs"
    found, left_out, refused = [], [], []

    def read(path: Path) -> None:
        try:
            job = json.loads(path.read_text(encoding="utf-8"))
        except (ValueError, RecursionError):
            job = None
        if not isinstance(job, dict) or not isinstance(job.get("id"), str):
            left_out.append(path.parent.name)
        elif job.get("projectRoot") == project.root:
            if readable(job):
                found.append(job)
            else:
                left_out.append(path.parent.name)

    for path in runs.glob("*/job.json") if runs.is_dir() else []:
        try:
            read(path)
        except OSError:
            refused.append(path)
    if refused:  # Windows refuses to read a file in the moment a running build replaces it
        time.sleep(0.02)
    for path in refused:
        try:
            read(path)
        except FileNotFoundError:
            continue  # the run was deleted meanwhile
        except OSError:
            left_out.append(path.parent.name)
    if damaged is not None:
        damaged.extend(left_out)
    return sorted(found, key=lambda job: str(job.get("createdAt") or ""), reverse=True)


def _corner_slacks(project: ProjectInfo, build: dict[str, Any]) -> dict[str, dict[str, float]]:
    """The worst setup and hold slack of every corner, from the metrics file of the finished build
    (the job record keeps only a few totals)."""
    return corner_slacks(final_metrics(project.root, build))


def _why(project: ProjectInfo, build: dict[str, Any]) -> str | None:
    """The failed build in the words the overview and Problems use for it."""
    if build.get("status") == "cancelled":
        return build.get("error")
    from nanomuckd.overview import build_failure  # imports this module
    return build_failure(Path(project.root), build)[1]


def wafer_space_build(project: ProjectInfo, projects: ProjectService) -> dict[str, Any]:
    """The latest full build of a wafer.space project: acceptance, freshness, per-corner
    timing (every corner, not only the ones the template requires), the official precheck
    and the GDS to submit."""
    build = current_run(job for job in _jobs(project) if chip_build(job))
    if build is None:
        return {"state": "none", "detail": "No build yet."}
    stale = staleness(build, project.descriptor, projects.input_fingerprint(project))
    evidence = build.get("buildEvidence") or {}
    checks = evidence.get("checks") or []
    accepted = bool(build.get("status") == "succeeded" and evidence.get("accepted")
                    and stale is None)
    precheck = next((check for check in checks if check["id"] == "ws_precheck"), None)
    result: dict[str, Any] = {
        "job": build["id"], "status": build.get("status"), "error": build.get("error"),
        "accepted": accepted, "stale": stale, "createdAt": build.get("createdAt"),
        "precheck": precheck,
        "checks": [{key: check.get(key) for key in ("id", "label", "status", "detail")}
                   for check in checks],
        "timing": _corner_slacks(project, build),
    }
    if accepted and (found := missed(build)):
        result["missed"] = missed_said(found)
    if accepted and precheck and precheck["status"] == "passed":
        result["gds"] = (f".wafersmith/runs/{build['id']}/design/runs/{build['id']}/final/"
                         f"gds/{wafer_space.TOP}.gds")
    result["state"] = ("ready" if "gds" in result else "accepted" if accepted else
                       "stale" if stale else "running" if build.get("status") in {
                           "queued", "running"} else "failed")
    return result


def _stage(number: int, title: str, status: str, detail: str, action: str | None = None,
           evidence: str | None = None, section: str | None = None) -> dict[str, Any]:
    """``section`` is the part of Project settings that the action opens."""
    return {"number": number, "title": title, "status": status, "detail": detail,
            "action": action, "evidence": evidence, "section": section}


def _not_passed(run: dict[str, Any] | None, test: str, reason: str | None,
                project: ProjectInfo) -> str | None:
    """Why the newest run of one kind does not finish the step of the tests; None: it passed on the
    present files. ``reason``: why it is out of date."""
    if run is None:
        return f"No {test} has run yet."
    if run.get("status") in {"queued", "running"}:
        return f"The {test} is running."
    if run.get("status") != "succeeded":
        return f"The latest {test} did not pass."
    said = verdict(run, Path(project.root), bench_files(project.descriptor))
    if said and said.state != "passed":
        return said.detail
    checked = said is None or said.checked
    if reason:
        return f"The last {'passing ' if checked else ''}{test} is out of date: {reason}."
    return None if checked else said.detail.replace(
        "The simulation finished.", f"The latest {test} finished.", 1)


def chip_guide(project: ProjectInfo, projects: ProjectService,
               tested: dict[str, Any] | None = None) -> dict[str, Any]:
    """``tested``: the row of the simulation (``tests_row.one_row``) of a project with several
    tests, when the caller has it."""
    descriptor = project.descriptor
    target = tt.target_of(descriptor)
    ws = wafer_space.target_of(descriptor)
    chip = descriptor.get("chip")
    jobs = _jobs(project)
    files_now = projects.input_fingerprint(project)

    def stale(job: dict) -> str | None:
        return staleness(job, descriptor, files_now)

    # After the last day a finished chip stays finished, but nothing says "hand it in".
    last_day = (tt.shuttle_of(descriptor).deadline if target else
                wafer_space.run_of(descriptor).deadline if ws else None)
    closed = tt.round_closed(last_day)

    stages = []
    # 1. Target
    if target:
        stages.append(_stage(1, "Choose a fabrication target", "done",
                             f"Tiny Tapeout {tt.shuttle_of(descriptor).title} shuttle "
                             f"{tt.shuttle_of(descriptor).shuttle}, "
                             f"{target.get('tiles', '1x1')} tile.", "tools.tinytapeout"))
    elif ws:
        run = wafer_space.run_of(descriptor)
        due = (f"this round closed on {run.deadline}"
               if closed else f"hand in by {run.deadline}")
        stages.append(_stage(1, "Choose a fabrication target", "done",
                             f"{run.title}, {ws.get('slot', '0p5x0p5')} slot ({due}; check "
                             "wafer.space for current dates).",
                             "tools.waferspace"))
    elif chip:
        stages.append(_stage(1, "Choose a fabrication target", "done",
                             "Custom SKY130 pad ring (no open shuttle currently accepts custom "
                             "pad rings; see docs/BRINGUP_COUNTER_CHIP.md).", "tools.chip"))
    else:
        stages.append(_stage(1, "Choose a fabrication target", "todo",
                             "No target yet. You can design, simulate and build a chip without "
                             "one. To have it made, start a new project from the example Tiny "
                             "Tapeout IHP Tile Lab, or add a target to this one.",
                             "tools.tinytapeout"))

    # A circuit or a drawing alone needs no testbench, no top module and no clock.
    other = None if any(map(descriptor.get, ("design", "simulation", "asic", "chip", "target"))) \
        else next((part for part in WITHOUT_VERILOG if descriptor.get(part)), None)
    thing, kind, test = WITHOUT_VERILOG.get(other or "", ("", "simulation", "simulation"))
    file = next((descriptor[other][key] for key in ("netlist", "schematic", "source")
                 if descriptor[other].get(key)), "") if other else ""

    # 2. Function, interfaces, clocks, supplies
    design = descriptor.get("design") or {}
    asic = descriptor.get("asic") or {}
    unset = []
    if not design.get("top"):
        unset.append(("the top module", "design"))
    if not (asic.get("clock") or {}).get("port"):
        unset.append(("the clock port", "asic"))
    if chip and not chip.get("resetPin"):
        unset.append(("the reset pin for the power-up check", "chip"))
    missing = [f"{what} (Project settings, part {SECTIONS[part]})" for what, part in unset]
    clock = clock_source(project) or {}   # the timing file counts where it sets the clock
    period = (f" at {clock['periodNs']:g} ns" if clock.get("periodNs") else
              f" ({clock['file']} sets its period)" if clock.get("line") else "")
    if target:
        missing += tt.info_errors(descriptor)
    # The service cannot see that somebody looked at what the project was made with, so it says so.
    stages.append(_stage(
        2, "Define function, interfaces, clocks and supplies", "done",
        f"Read from the project file: the {thing} {file}. Look whether this is your {thing}.",
        "tools.settings", section=other) if other else _stage(
        2, "Define function, interfaces, clocks and supplies",
        "todo" if missing else "done",
        ("Missing: " + "; ".join(missing) + ("" if missing[-1].endswith(".") else "."))
        if missing else
        f"Read from the project file: top module {design.get('top')}, clock port "
        f"{asic['clock']['port']}{period}" + (
            ", Tiny Tapeout tile interface" if target else
            ", wafer.space chip_core interface" if ws else
            ", pad plan in chip section" if chip else "") + ". Look whether this is your design.",
        "tools.settings" if unset or not target else "tools.tinytapeout",
        section=unset[0][1] if unset else None if target else "asic"))

    # 3. Design and test. A proof or a clock and reset review is no simulation: a passed review
    # after a failed simulation made this stage done. A project with a circuit beside its Verilog
    # has two kinds of test, and one of them never speaks for the other.
    tests = [] if other else runs_of(jobs, descriptor)   # a test that is gone has none
    runs = {name: current_run(tests[0][1] if tests and name == "simulation" else (
                job for job in jobs if job.get("kind") == name and not job.get("experiment")))
            for name in ((kind,) if other or not descriptor.get("analog") else
                         (kind, "analog_simulation"))}
    latest = runs[kind]
    bench = bool(descriptor.get("simulation") or other)
    if other and latest and latest.get("status") == "succeeded" and not stale(latest):
        stages.append(_stage(3, "Design and test the blocks", "done",
                             f"The latest {test} ended without an error, with the present files "
                             "and settings. Its result stands in the Overview.", "run.primary",
                             latest["id"]))
    elif not bench:
        stages.append(_stage(3, "Design and test the blocks", "todo",
                             "No testbench is set up yet. Name the file that tests your design in "
                             "Project settings, part Simulation.", "tools.settings",
                             latest["id"] if latest else None, "simulation"))
    else:
        names = {kind: test, "analog_simulation": "SPICE simulation"}
        lacks = {name: _not_passed(run, names[name], stale(run) if run else None, project)
                 for name, run in runs.items()}
        good = f"Latest {' and latest '.join(names[name] for name in runs)}"
        if several(descriptor):   # their one row speaks for the simulation
            if tested is None:
                from nanomuckd.overview import simulation_rows  # imports this module
                tested = one_row(simulation_rows(project, jobs, files_now))
            done = tested["state"] == "passed" and tested["checked"]
            lacks[kind] = None if done else tested["detail"]
            latest = runs[kind] = {"id": tested["job"], "status": tested["state"]} \
                if tested.get("job") else None
            good = " and the latest ".join([tested["detail"].removesuffix(" passed."), *(
                names[name] for name in runs if name != kind)])
        waits = [(name, runs[name], said) for name, said in lacks.items() if said]
        waits.sort(key=lambda item: (item[1] or {}).get("status") != "failed")   # it stops the most
        detail = " ".join(said for _name, _run, said in waits) or (
            f"{good} passed on the current sources and settings.")
        name, run, said = waits[0] if waits else (kind, latest, "")
        spice = name == "analog_simulation" and not other
        limits = spice and said.endswith("nothing was checked.")
        if limits:
            detail += (" Add one in Project settings, part Analog simulation, Limits on the "
                       "curves.")
        stages.append(_stage(3, "Design and test the blocks", "todo" if waits else "done",
                             f"{f'The {thing} is {file}. ' if other and not run else ''}{detail}",
                             "run.primary" if other else "tools.settings" if limits else
                             "tools.analog" if spice else "run.simulate",
                             run["id"] if run else None, "analog" if limits else None))

    # 4 and 5. Assemble and check (one ASIC build carries both)
    build = current_run(job for job in jobs if chip_build(job))
    build_stale = stale(build) if build else None
    accepted = bool(build and build.get("status") == "succeeded"
                    and (build.get("buildEvidence") or {}).get("accepted")
                    and build_stale is None)
    if target:
        stages.append(_stage(4, "Assemble the chip with validated pads and power",
                             "not_applicable", "Tiny Tapeout provides the pad ring, power, "
                             "power-on behaviour and seal ring.", None))
    elif ws:
        stages.append(_stage(4, "Assemble the chip with validated pads and power",
                             "done" if accepted else "todo",
                             "wafer.space's template supplies the gf180mcu_fd_io pad ring, seal "
                             "ring and ID cells; the accepted build of the current design checked "
                             "them, including the official precheck." if accepted else
                             "Build: the template's pad ring, seal ring and ID cells are "
                             "assembled and checked by the build.", "run.build",
                             build["id"] if build else None))
    elif chip:
        stages.append(_stage(4, "Assemble the chip with validated pads and power",
                             "done" if accepted else "todo",
                             "Pad orientation, seal ring, fill and power-up checks passed in "
                             "the accepted build of the current design and settings."
                             if accepted else
                             "Plan the pinout and build; assembly is verified by the build's "
                             "chip checks.", "tools.chip", build["id"] if build else None))
    else:
        stages.append(_stage(4, "Assemble the chip with validated pads and power", "blocked",
                             "Choose a target first.", None))
    if accepted:
        review = [check["label"] for check in build["buildEvidence"]["checks"]
                  if is_open(check)]
        said = "Build accepted on the current design and settings" + (
            f"; {len(review)} item(s) to review: " + named(review) if review else "")
        if completed := bool(missed(build)):
            said = ("Build completed on the current design and settings. Enforced checks passed. "
                    f"{len(review)} item{'s' * (len(review) != 1)} to review: "
                    + named(review))
        if slow := slow_corner(project, build):
            said += (f". {slow['late']} of {slow['cases']} cases are too slow for the clock, the "
                     f"worst ({slow['words']}) by {late(slow['slackNs'])}" if slow["late"] > 1 else
                     f". One case ({slow['words']}) is {late(slow['slackNs'])} too slow for the "
                     "clock")
        stages.append(_stage(5, "Run the required checks", "done",
                             said + "." * (completed or bool(slow) or not review), "run.steps",
                             build["id"]))
    elif other:
        stages.append(_stage(5, "Run the required checks", "blocked",
                             "The chip build of this guide is for digital designs, and this "
                             f"project has none. The checks of the {thing} stand in the Overview "
                             "and in Characterization & signoff."))
    elif not asic:
        stages.append(_stage(5, "Run the required checks", "todo",
                             "The chip build is not set up yet: choose the technology and the "
                             f"clock in Project settings, part {SECTIONS['asic']}.",
                             "tools.settings", section="asic"))
    else:
        detail = ("No complete build yet." if build is None else
                  f"The last build is out of date: {build_stale}." if build_stale else
                  f"Latest build not accepted: {_why(project, build) or 'see checklist'}")
        stages.append(_stage(5, "Run the required checks", "todo", detail, "run.build",
                             build["id"] if build else None))

    # 6. Submission package: only an unmodified export of the current accepted build counts
    github_ok = False
    if target:
        if accepted:
            archive, why = export_status(project, projects, build["id"])
            record = export_record(project, archive.removesuffix(".zip")) if archive else None
            checks = (record or {}).get("repoChecks")
            github = (record or {}).get("github")
            outcome = {name: ((checks or {}).get("checks", {}).get(name) or {}).get("status")
                       for name in CHECKS}
            failing = [name for name, result in outcome.items() if result != "passed"]
            not_run = [name for name in failing if outcome[name] != "failed"]
            if why:
                status, detail = "todo", f"Export needed: {why}."
            elif checks is None:
                status, detail = "todo", (f"Exported {archive}. Run the repository checks "
                                          "(test, gl_test, docs) before pushing it.")
            elif failing:
                failed = [name for name in failing if name not in not_run]
                status, detail = "todo", "Repository checks: " + "; ".join(
                    f"{', '.join(names)} {word}" for names, word in (
                        (failed, "failed"), (not_run, "did not run")) if names
                ) + ". See the check log."
            elif github:
                verified, github_detail = tt_github.verdict(github)
                github_ok = verified
                status = "done" if verified else "todo"
                detail = (f"Exported {archive}; local checks passed. {github_detail}"
                          + ("." if verified or closed else ". Fix it before submitting."))
            else:
                status, detail = "done", (f"Exported {archive}; its test, gl_test and docs "
                                          "checks passed locally." + (
                                              "" if closed else
                                              " Push it to a public GitHub repository, then "
                                              "check the official workflows "
                                              "(Find an action > Tiny Tapeout)."))
            if closed and not why and checks is not None and not failing:
                detail += (f" This round closed on {last_day}. Keep the export and look for the "
                           "next round on tinytapeout.com.")
            stages.append(_stage(6, "Export a submission package", status, detail,
                                 "tools.tinytapeout", archive))
        else:
            stages.append(_stage(6, "Export a submission package", "blocked",
                                 "Needs an accepted build of the current design and settings.",
                                 "tools.tinytapeout"))
    elif ws:
        precheck = next((check for check in (build or {}).get("buildEvidence", {}).get(
            "checks", []) if check["id"] == "ws_precheck"), None) if accepted else None
        if precheck and precheck["status"] == "passed":
            gds = f".wafersmith/runs/{build['id']}/design/runs/{build['id']}/final/gds/" \
                  f"{wafer_space.TOP}.gds"
            stages.append(_stage(6, "Export a submission package", "done",
                                 f"{gds} passed wafer.space's official precheck locally. This "
                                 f"round closed on {last_day}. Keep the file and look for the "
                                 "next round on wafer.space." if closed else
                                 f"Submit {gds} through wafer.space: it passed their official "
                                 "precheck locally. Their own review is authoritative.",
                                 "tools.waferspace", build["id"]))
        else:
            stages.append(_stage(6, "Export a submission package", "blocked",
                                 "Needs an accepted build that passed wafer.space's official "
                                 "precheck.", "tools.waferspace"))
    elif chip:
        stages.append(_stage(6, "Export a submission package", "blocked",
                             "No open shuttle accepts custom pad rings; a dedicated die slot "
                             "from a foundry or broker is needed.", None))
    else:
        stages.append(_stage(6, "Export a submission package", "blocked",
                             "Choose a target first.", None))

    # 7. Bring-up: physical work; never marked done by software
    if target:
        exported = stages[5]["status"] == "done"
        stages.append(_stage(7, "Follow a bring-up and test procedure",
                             "ready" if exported else "blocked",
                             "Procedure ready: docs/bringup.md in the export (Tiny Tapeout demo "
                             "board). Testing the returned chip is up to you; NanoMuck does "
                             "not track it." if exported else
                             "The procedure is generated with the export.", "tools.tinytapeout"))
    elif ws:
        submitted = stages[5]["status"] == "done"
        stages.append(_stage(7, "Follow a bring-up and test procedure",
                             "ready" if submitted else "blocked",
                             "Procedure: docs/WAFER_SPACE.md (supplies, reset and clock pads, "
                             "the chip-on-board option). Testing the returned chips is up to "
                             "you." if submitted else "Needs a precheck-clean build first.",
                             "tools.waferspace"))
    elif chip:
        stages.append(_stage(7, "Follow a bring-up and test procedure",
                             "ready" if accepted else "blocked",
                             "Procedure ready: docs/BRINGUP_COUNTER_CHIP.md (test board, supply "
                             "order from the power-up check). Testing is up to you."
                             if accepted else "Needs an accepted build first.", None))
    else:
        stages.append(_stage(7, "Follow a bring-up and test procedure", "blocked",
                             "Choose a target first.", None))

    # Without a target the design comes first: a factory is a question for a chip that exists. The
    # stages keep their places, only the mark waits.
    order = stages if target or ws or chip else stages[1:] + stages[:1]
    next_stage = next((stage for stage in order if stage["status"] == "todo"), None)
    ready = not closed and all(stage["status"] in {"done", "not_applicable"}
                               for stage in stages[:6])
    return {"stages": stages, "next": next_stage["number"] if next_stage else None,
            "readyToSubmit": ready, "githubVerified": github_ok}
