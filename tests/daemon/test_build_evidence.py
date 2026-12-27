"""Fail-closed build acceptance (build_evidence.py). Test doubles, not EDA evidence."""

from __future__ import annotations

import json
import shutil
from pathlib import Path

import pytest
from librelane_evidence import write_build_evidence
from nanomuckd.build_evidence import (
    early_timing,
    evaluate,
    recheck_constraints,
    replace_checks,
    step_performed,
    stopped_early,
)
from nanomuckd.models import BuildCheck
from nanomuckd.targets import wafer_space


def check(evidence, check_id: str) -> BuildCheck:
    return next(item for item in evidence.checks if item.id == check_id)


def test_complete_passing_evidence_is_accepted(tmp_path: Path) -> None:
    write_build_evidence(tmp_path)
    (tmp_path / "resolved.json").write_text('{"SIGNOFF_SDC_FILE": "dir::top.sdc"}')
    evidence = evaluate(tmp_path)
    assert evidence.accepted
    assert {item.status for item in evidence.checks} == {"passed"}


def test_skipped_check_blocks_acceptance(tmp_path: Path) -> None:
    write_build_evidence(tmp_path, omit=("design__lvs_error__count",))
    # LibreLane leaves a skipped step's directory without COMMANDS or a log.
    lvs = tmp_path / "70-netgen-lvs"
    lvs.mkdir()
    (lvs / "config.json").write_text("{}")
    evidence = evaluate(tmp_path)
    assert not evidence.accepted
    lvs_check = check(evidence, "lvs")
    assert lvs_check.status == "missing" and lvs_check.blocking
    assert "skipped or disabled" in lvs_check.detail and lvs_check.step == lvs.name
    assert not step_performed(lvs)


def test_missing_metrics_file_is_not_a_pass(tmp_path: Path) -> None:
    evidence = evaluate(tmp_path)
    assert not evidence.accepted
    assert all(item.status == "missing" for item in evidence.checks if item.required)


def test_disabled_error_switch_does_not_hide_findings(tmp_path: Path) -> None:
    # The user set ERROR_ON_MAGIC_DRC=False, so LibreLane exited 0 with findings.
    write_build_evidence(tmp_path, magic__drc_error__count=3)
    (tmp_path / "resolved.json").write_text(json.dumps({"ERROR_ON_MAGIC_DRC": False}))
    evidence = evaluate(tmp_path)
    assert not evidence.accepted and check(evidence, "magic_drc").status == "failed"


def test_klayout_drc_and_antenna_are_reviewed_like_librelane_defaults(tmp_path: Path) -> None:
    write_build_evidence(tmp_path, klayout__drc_error__count=2, route__antenna_violation__count=1)
    evidence = evaluate(tmp_path)
    assert evidence.accepted
    assert check(evidence, "klayout_drc").status == "review"
    assert check(evidence, "antenna").status == "review"


def test_setup_is_judged_at_librelane_violation_corners(tmp_path: Path) -> None:
    write_build_evidence(tmp_path, **{
        "timing__setup__ws": -0.2,
        "timing__setup__ws__corner:nom_tt_025C_1v80": 0.3,
        "timing__setup__ws__corner:nom_ss_100C_1v60": -0.2,
    })
    evidence = evaluate(tmp_path)
    setup = check(evidence, "setup")
    assert evidence.accepted and setup.status == "review"
    assert "nom_ss_100C_1v60" in setup.detail
    (tmp_path / "resolved.json").write_text(json.dumps({"SETUP_VIOLATION_CORNERS": ["*ss*"]}))
    evidence = evaluate(tmp_path)
    assert not evidence.accepted and check(evidence, "setup").status == "failed"


def test_hold_checks_every_corner_by_default(tmp_path: Path) -> None:
    write_build_evidence(tmp_path, **{
        "timing__hold__ws__corner:nom_tt_025C_1v80": 0.1,
        "timing__hold__ws__corner:nom_ff_n40C_1v95": -0.05,
    })
    assert check(evaluate(tmp_path), "hold").status == "failed"


REGISTERS = "design__instance__count__class:sequential_cell"
GATES = "design__instance__count__class:multi_input_combinational_cell"


def test_a_slack_of_1e39_is_not_a_pass(tmp_path: Path) -> None:
    """OpenSTA writes 1e39 when it timed no path. That was green: "slack 1000000043329398... ns"."""
    for worst in (1e39, int(1e39), float("inf")):
        write_build_evidence(tmp_path, **{REGISTERS: 42, "timing__setup__ws": worst,
                                          "timing__hold__ws": worst})
        evidence = evaluate(tmp_path)
        assert not evidence.accepted
        for kind in ("setup", "hold"):
            found = check(evidence, kind)
            assert found.status == "missing" and found.blocking and found.value is None
            assert found.detail.startswith(f"No path was timed, so nothing is known about {kind}.")
            assert "clock port in Project settings" in found.detail
            assert "0000" not in found.detail and "inf" not in found.detail
    # The same for each corner by its name, as a real build records them.
    write_build_evidence(tmp_path, **{f"timing__setup__ws__corner:{corner}": 1e39
                                      for corner in ("nom_tt_025C_5v00", "max_ss_125C_4v50")})
    assert check(evaluate(tmp_path), "setup").status == "missing"


def test_without_a_count_of_the_registers_nothing_timed_stays_missing(tmp_path: Path) -> None:
    write_build_evidence(tmp_path, timing__setup__ws=1e39)
    assert check(evaluate(tmp_path), "setup").status == "missing"
    # A memory or an own block can hold registers that are not counted.
    write_build_evidence(tmp_path, **{GATES: 5, "design__instance__count__class:macro": 1})
    assert check(evaluate(tmp_path), "setup").status == "missing"


def test_a_design_without_registers_can_be_accepted_by_a_person(tmp_path: Path) -> None:
    """The tools count only the kinds of cells that a design has: no line means none."""
    write_build_evidence(tmp_path, **{GATES: 5, "timing__setup__ws": 1e39,
                                      "timing__hold__ws": 1e39})
    evidence = evaluate(tmp_path)
    setup = check(evidence, "setup")
    assert evidence.accepted and setup.status == "review" and setup.value is None
    assert setup.detail == "This design has no registers, so there is no path to time."
    write_build_evidence(tmp_path, **{REGISTERS: 0})
    assert check(evaluate(tmp_path), "setup").status == "review"
    # The count itself needs a step that ran, like every other result.
    for state in tmp_path.glob("*/state_out.json"):
        metrics = json.loads(state.read_text())["metrics"]
        metrics.pop(GATES, None)
        state.write_text(json.dumps({"metrics": metrics}))
    assert check(evaluate(tmp_path), "setup").status == "missing"


def test_the_frame_of_a_wafer_space_chip_holds_no_registers(tmp_path: Path) -> None:
    """The cells of a real build with one own block: the frame alone brings five macros."""
    macros = "design__instance__count__class:macro"
    frame = {f"gf180mcu_ws_ip__{name}": {"instances": {name: {}}, "lib": {"*": [f"{name}.lib"]}}
             for name in ("qrcode_id", "shuttle_id", "project_id", "marker", "logo")}
    own = {"rtest": {"instances": {"i_chip_core.u_rtest": {}}, "lib": {}}}
    ram = {"gf180mcu_fd_ip_sram__sram512x8m8wm1": {
        "instances": {"i_chip_core.u_ram": {}}, "lib": {"*_tt_025C_5v00": ["ram.lib"]}}}

    def setup(count: int, placed: object, *, frame_known: bool = True) -> BuildCheck:
        write_build_evidence(tmp_path, **{
            macros: count, GATES: 264, "timing__setup__ws": 1e39, "timing__hold__ws": 1e39,
            "design__instance__count__class:input_output_pad": 42})
        (tmp_path / "resolved.json").write_text(json.dumps({"MACROS": placed}))
        exempt = wafer_space.exemption_of(tmp_path) if frame_known else None
        return check(evaluate(tmp_path, exempt=exempt), "setup")

    gates = setup(5, frame)
    assert gates.status == "review" and gates.value is None
    assert gates.detail == "This design has no registers, so there is no path to time."
    with_block = setup(6, {**frame, **own})
    assert with_block.status == "review"
    assert with_block.detail == (
        "This design has no registers outside its own block rtest, so there is no path to time. "
        "rtest has no timing file, so nothing is known about the timing inside it.")
    # A memory holds registers, and so can a macro that nobody can name.
    timed_block = {"rtest": {**own["rtest"], "lib": {"*": ["rtest.lib"]}}}
    for count, placed in ((6, {**frame, **ram}), (6, {**frame, **timed_block}),
                          (7, {**frame, **own}), (5, {}), (5, "damaged"),
                          (5, {**frame, "rtest": "damaged"})):
        assert setup(count, placed).status == "missing", placed
    assert setup(5, frame, frame_known=False).status == "missing"


def test_a_checked_corner_without_a_path_is_named(tmp_path: Path) -> None:
    prefix = "timing__hold__ws__corner:"
    write_build_evidence(tmp_path, **{REGISTERS: 42, f"{prefix}nom_tt_025C_5v00": 0.4,
                                      f"{prefix}max_ss_n40C_4v50": 1e39})
    evidence = evaluate(tmp_path)
    hold = check(evidence, "hold")
    assert evidence.accepted and hold.status == "review" and hold.value == 0.4
    assert hold.detail.endswith("Not timed: max_ss_n40C_4v50.")
    # A corner that is late stays a failure, and the one without a path is still named.
    write_build_evidence(tmp_path, **{f"{prefix}nom_tt_025C_5v00": -0.4})
    hold = check(evaluate(tmp_path), "hold")
    assert hold.status == "failed" and hold.detail.endswith("Not timed: max_ss_n40C_4v50.")
    # A corner that the policy does not check is named and changes nothing.
    prefix = "timing__setup__ws__corner:"
    write_build_evidence(tmp_path, **{f"{prefix}nom_tt_025C_5v00": 2.0,
                                      f"{prefix}max_ss_n40C_4v50": 1e39})
    setup = check(evaluate(tmp_path), "setup")
    assert setup.status == "passed"
    assert setup.detail == ("Worst setup slack 2.000 ns at nom_tt_025C_5v00. "
                            "Not timed: max_ss_n40C_4v50.")
    # None of the checked corners has a path: a number of another corner does not stand for it.
    write_build_evidence(tmp_path, **{f"{prefix}nom_tt_025C_5v00": 1e39,
                                      f"{prefix}max_ss_n40C_4v50": 2.0})
    setup = check(evaluate(tmp_path), "setup")
    assert setup.status == "missing" and "at the checked corners, *tt*" in setup.detail


def test_result_points_at_the_step_that_produced_it(tmp_path: Path) -> None:
    write_build_evidence(tmp_path)
    (tmp_path / "90-openroad-checkantennas-1").mkdir()  # a later repeat that changed nothing
    antenna = check(evaluate(tmp_path), "antenna")
    assert antenna.status == "passed" and antenna.step.endswith("-openroad-checkantennas")


def test_passing_metrics_without_executed_steps_are_not_proof(tmp_path: Path) -> None:
    """Regression: metrics kept, every recorded command removed, must not be accepted."""
    write_build_evidence(tmp_path)
    for commands in tmp_path.glob("*/COMMANDS"):
        commands.unlink()
    evidence = evaluate(tmp_path)
    assert not evidence.accepted
    required = [item for item in evidence.checks if item.required]
    assert required and all(item.status == "missing" for item in required)
    assert "no executed command" in check(evidence, "lvs").detail


def test_metrics_without_any_producing_step_are_not_proof(tmp_path: Path) -> None:
    (tmp_path / "final").mkdir()
    from librelane_evidence import PASSING_METRICS
    (tmp_path / "final" / "metrics.json").write_text(json.dumps(PASSING_METRICS))
    evidence = evaluate(tmp_path)
    assert not evidence.accepted
    assert "no executed step recorded" in check(evidence, "magic_drc").detail


def test_final_value_must_match_its_producer(tmp_path: Path) -> None:
    write_build_evidence(tmp_path)
    metrics = json.loads((tmp_path / "final" / "metrics.json").read_text())
    metrics["design__lvs_error__count"] = 0
    lvs = next(tmp_path.glob("*-netgen-lvs"))
    state = json.loads((lvs / "state_out.json").read_text())
    state["metrics"]["design__lvs_error__count"] = 4  # the tool found 4 errors
    (lvs / "state_out.json").write_text(json.dumps(state))
    lvs_check = check(evaluate(tmp_path), "lvs")
    assert lvs_check.status == "missing" and "differs" in lvs_check.detail


def test_timing_needs_executed_post_route_sta(tmp_path: Path) -> None:
    write_build_evidence(tmp_path)
    sta = next(tmp_path.glob("*-openroad-stapostpnr"))
    (sta / "COMMANDS").unlink()
    assert check(evaluate(tmp_path), "setup").status == "missing"


def test_incomplete_full_geometry_window_is_not_clean() -> None:
    """Regression: a window that began but never ended must not read as clean."""
    from nanomuckd.chip.ring_proof import parse_recheck

    head = ["SBSTYLE drc(full)", "SBSCALE 0.005"]
    window = ["SBWIN 0 BEGIN", "SBWIN 0 RULE nwell.4", "SBWIN 0 BOX 0 0 200 400", "SBWIN 0 END"]
    pad = [line.replace("SBWIN", "SBPAD") for line in window]
    assert parse_recheck([*head, "SBWIN 0 BEGIN"], 1, 0, {}) is None
    assert parse_recheck([*head, *window, "SBWIN 1 BEGIN"], 2, 0, {}) is None
    assert parse_recheck([*head, *window], 1, 1, {}) is None  # the pad alone is missing
    assert parse_recheck([], 0, 0, {}) is None
    # Magic's default rules do not know nwell.4: silence about it would prove nothing.
    assert parse_recheck(["SBSTYLE drc(fast)", head[1], *window], 1, 0, {}) is None
    chip, alone = parse_recheck([*head, *window, *pad], 1, 1, {})
    assert chip[0].rules == alone[0].rules == {"nwell.4": [(0.0, 0.0, 1.0, 2.0)]}


def test_an_empty_cell_after_a_failed_read_proves_nothing() -> None:
    """Magic makes a new cell when it cannot read the layout, and finds no fault in it."""
    from nanomuckd.chip.ring_proof import parse_recheck

    head = ["SBSTYLE drc(full)", "SBSCALE 0.005"]
    window = ["SBWIN 0 BEGIN", "SBWIN 0 END"]
    sizes = {"chip_top": (100.0, 200.0)}
    full, empty = "SBCELL chip_top 0 0 20000 40000", "SBCELL chip_top 0 0 1 1"
    assert parse_recheck([*head, full, *window], 1, 0, sizes) is not None
    for lines in ([empty], [], ["SBCELL chip_top"], ["SBCELL other 0 0 20000 40000"]):
        assert parse_recheck([*head, *lines, *window], 1, 0, sizes) is None, lines


def test_the_rails_of_an_analog_pad_are_followed_too() -> None:
    """Its LEF has the supply pins without USE POWER; the other pads of the ring name them."""
    from nanomuckd.chip.lef import parse_lef
    from nanomuckd.chip.ring_proof import rail_names, rail_pins

    pin = "PIN {0}\n {1} PORT\n LAYER met4 ;\n RECT 0 0 2 2 ;\n END\n END {0}\n"
    macro = "MACRO {0}\n CLASS PAD ;\n SIZE 80 BY 200 ;\n {1}END {0}\n"
    macros = parse_lef("VERSION 5.8 ;\n"
                       + macro.format("power", pin.format("VDDIO", "USE POWER ;\n")
                                      + pin.format("VDDIO_PAD", "USE POWER ;\n"))
                       + macro.format("analog", pin.format("VDDIO", "") + pin.format("P_CORE", "")
                                      + pin.format("VDDIO_PAD", ""))
                       + "END LIBRARY\n")
    names = rail_names(macros.values())
    assert names == {"VDDIO"}
    assert [name for name, *_ in rail_pins(macros["analog"], names)] == ["VDDIO"]


def test_a_place_in_the_chip_is_found_again_in_the_pad_alone() -> None:
    from nanomuckd.chip.drc_scope import ROTATED, Footprint, _transform
    from nanomuckd.chip.lef import LefMacro
    from nanomuckd.chip.ring_proof import covered, merged, to_cell

    macro = LefMacro("pad", width=75.0, height=198.0)
    for orientation in ("N", "S", "E", "W", "FN", "FS", "FE", "FW"):
        width, height = (198.0, 75.0) if orientation in ROTATED else (75.0, 198.0)
        pad = Footprint("p", "pad", 100.0, 50.0, 100.0 + width, 50.0 + height, orientation)
        ax, ay = _transform(10.0, 20.0, 75.0, 198.0, orientation)
        bx, by = _transform(12.0, 25.0, 75.0, 198.0, orientation)
        box = (100 + min(ax, bx), 50 + min(ay, by), 100 + max(ax, bx), 50 + max(ay, by))
        assert to_cell(box, pad, macro) == pytest.approx((10.0, 20.0, 12.0, 25.0)), orientation
    assert covered((0, 0, 4, 1), [(0, 0, 2, 1), (2, 0, 4, 1)])  # cut into other tiles
    assert not covered((0, 0, 4, 1), [(0, 0, 2, 1), (3, 0, 4, 1)])
    assert not covered((0, 0, 4, 1), [])
    assert merged([(0, 0, 1, 1), (5, 5, 6, 6), (1, 1, 5, 5)]) == [(0, 0, 6, 6)]


def test_chip_records_seal_ring_and_fill_honestly(tmp_path: Path) -> None:
    write_build_evidence(tmp_path)
    (tmp_path / "63-klayout-sealring").mkdir()
    (tmp_path / "63-klayout-sealring" / "config.json").write_text("{}")
    chip_drc = {"magic_drc": BuildCheck(id="magic_drc", label="Magic DRC", status="passed")}
    evidence = evaluate(tmp_path, chip_drc)
    assert check(evidence, "seal_ring").status == "not_performed"
    assert check(evidence, "metal_fill").status == "not_performed"
    assert evidence.accepted  # build acceptance; submission profiles will require them


def test_composite_step_counts_as_performed_through_its_sub_steps(tmp_path: Path) -> None:
    composite = tmp_path / "41-openroad-repairantennas"
    (composite / "2-openroad-checkantennas").mkdir(parents=True)
    assert not step_performed(composite)
    (composite / "2-openroad-checkantennas" / "COMMANDS").write_text("openroad\n")
    assert step_performed(composite)


def test_chip_density_is_required_when_a_runset_is_configured(tmp_path: Path) -> None:
    write_build_evidence(tmp_path)
    (tmp_path / "resolved.json").write_text(json.dumps({"KLAYOUT_DENSITY_RUNSET": "deck"}))
    chip_drc = {"magic_drc": BuildCheck(id="magic_drc", label="Magic DRC", status="passed")}
    evidence = evaluate(tmp_path, chip_drc)
    assert check(evidence, "density").status == "missing" and not evidence.accepted
    write_build_evidence(tmp_path, klayout__density_error__count=0)
    step = next(tmp_path.glob("*-openroad-stapostpnr"))  # any executed producer works
    state = json.loads((step / "state_out.json").read_text())
    assert state["metrics"]["klayout__density_error__count"] == 0
    assert check(evaluate(tmp_path, chip_drc), "density").status == "passed"
    write_build_evidence(tmp_path, klayout__density_error__count=6)
    assert check(evaluate(tmp_path, chip_drc), "density").status == "failed"


def test_recheck_recomputes_only_the_constraint_check(tmp_path: Path) -> None:
    from nanomuckd.build_evidence import recheck_constraints
    from nanomuckd.models import BuildCheck, BuildEvidence

    sta = tmp_path / "54-openroad-stapostpnr"
    (sta / "nom_tt").mkdir(parents=True)
    (sta / "COMMANDS").write_text("sta", encoding="utf-8")
    (sta / "nom_tt" / "checks.rpt").write_text(
        "===========================================================================\n"
        "report_checks -unconstrained\n"
        "check_setup -verbose\n"
        "Warning: There are 2 unconstrained endpoints.\n"
        "  bidir_PAD[10]\n  bidir_PAD[11]\n", encoding="utf-8")
    (tmp_path / "resolved.json").write_text('{"PNR_SDC_FILE": "chip_top.sdc"}', encoding="utf-8")
    previous = BuildEvidence(accepted=False, policy="p", checks=[
        BuildCheck(id="magic_drc", label="Magic DRC", status="passed", detail="0 findings."),
        BuildCheck(id="constraints", label="Timing constraints", status="failed", detail="old")])
    strict = recheck_constraints(tmp_path, previous)
    assert not strict.accepted and strict.checks[0] == previous.checks[0]
    tied = recheck_constraints(tmp_path, previous,
                               lambda what, item: "tied off" if item.startswith("bidir") else None)
    assert tied.accepted and tied.checks[0] == previous.checks[0]
    assert tied.checks[1].status == "passed" and "Re-checked" in tied.checks[1].detail


def test_a_finding_that_reaches_out_of_a_pad_is_not_inside_it() -> None:
    """Its middle can be over the pad and its end over metal that the build made."""
    from nanomuckd.chip.drc_scope import Footprint, bucket_of_box

    pad = Footprint("p", "a_pad", 0.0, 0.0, 80.0, 198.0, "N")
    assert bucket_of_box((10.0, 150.0, 12.0, 160.0), [pad]) == "pad_interior"
    assert bucket_of_box((10.0, 150.0, 12.0, 240.0), [pad]) == "ring_seam"
    assert bucket_of_box((10.0, 300.0, 12.0, 340.0), [pad]) == "elsewhere"
    nan = float("nan")
    assert bucket_of_box((nan, nan, nan, nan), [pad]) == "elsewhere"


def stopped_run(run: Path) -> Path:
    """A build that LibreLane ended before its last steps: no final files."""
    write_build_evidence(run)
    (run / "final" / "metrics.json").unlink()
    for name in ("*-netgen-lvs", "*-magic-*", "*-klayout-*", "*-openroad-stapostpnr"):
        for step in run.glob(name):
            shutil.rmtree(step)
    return run


def test_checks_that_never_ran_are_not_missing(tmp_path: Path) -> None:
    evidence = evaluate(stopped_run(tmp_path), ended=2)
    assert not evidence.accepted and not any(item.blocking for item in evidence.checks)
    assert check(evidence, "power_grid").status == "passed"  # its step ran and had its result
    for check_id in ("lvs", "magic_drc", "setup", "hold", "constraints", "max_slew"):
        item = check(evidence, check_id)
        assert (item.status, item.detail) == (
            "not_performed", "The build stopped before this check.")
    assert stopped_early(evidence.model_dump())


def test_a_slack_from_before_the_routing_is_not_the_timing_of_a_stopped_build(
        tmp_path: Path) -> None:
    run = stopped_run(tmp_path)
    early = run / "30-openroad-stamidpnr"
    early.mkdir()
    (early / "COMMANDS").write_text("tool")
    (early / "state_out.json").write_text(json.dumps({"metrics": {"timing__hold__ws": 0.2}}))
    last = run / "55-openroad-stapostpnr"  # it began, and has no result
    last.mkdir()
    (last / "sta.log").write_text("reading")
    assert check(evaluate(run, ended=2), "hold").status == "not_performed"


def test_a_build_with_every_file_still_names_a_check_that_was_left_out(tmp_path: Path) -> None:
    write_build_evidence(tmp_path, omit=("design__lvs_error__count",))
    evidence = evaluate(tmp_path, ended=2)
    assert check(evidence, "lvs").status == "missing"
    write_build_evidence(tmp_path, design__lvs_error__count=0)
    whole = evaluate(tmp_path, ended=2)
    assert not whole.accepted and not any(item.blocking for item in whole.checks)


def test_a_check_again_never_accepts_a_stopped_build(tmp_path: Path) -> None:
    write_build_evidence(tmp_path)
    evidence = evaluate(tmp_path, ended=2)
    assert not recheck_constraints(tmp_path, evidence, ended=True).accepted
    rails = {"pad_rails": BuildCheck(id="pad_rails", label="Rails", status="passed")}
    assert not replace_checks(evidence, rails, ended=True).accepted
    assert replace_checks(evidence, rails).accepted
    early = evaluate(stopped_run(tmp_path), ended=2)
    again = recheck_constraints(tmp_path, early, ended=True)
    assert check(again, "constraints").status == "not_performed"


VIOLATORS = """
===========================================================================
Violator List
============================================================================
[hold in-reg] bidir_PAD[17] -> _135216_/D : -1.174
[hold in-reg] bidir_PAD[2] -> _135217_/D : -2.447
[hold in-reg] bidir_PAD[2] -> _135218_/D : -2.301
[setup reg-reg] _8394_/Q -> _7584_/RN : -3.980564
"""


@pytest.mark.parametrize(("kind", "slack", "said"), [
    ("hold", -2.447, "2 pins change too early for the clock on 3 paths, worst bidir_PAD[2] "
                     "by 2.447 ns (Worst hold slack -2.447 ns at "),
    ("setup", -3.981, "1 path arrives too late for the clock, worst _8394_/Q to _7584_/RN by "
                      "3.981 ns (Worst setup slack -3.981 ns at "),
])
def test_a_timing_fault_names_count_and_worst_pin(tmp_path: Path, kind: str, slack: float,
                                                  said: str) -> None:
    corner = "nom_tt_025C_1v80"
    write_build_evidence(tmp_path, **{f"timing__{kind}__ws": slack,
                                      f"timing__{kind}__ws__corner:{corner}": slack})
    plain = check(evaluate(tmp_path), kind)
    assert plain.detail.startswith(f"Worst {kind} slack")
    folder = next(tmp_path.glob("*-openroad-stapostpnr")) / corner
    (folder / "violator_list.rpt").write_text(VIOLATORS, encoding="utf-8")
    assert check(evaluate(tmp_path), kind).detail == (
        said + f"{corner}, checked corners: {'*tt*' if kind == 'setup' else '*'}).")


def test_one_late_pin_before_many_registers_names_its_paths(tmp_path: Path) -> None:
    corner = "nom_tt_025C_1v80"
    write_build_evidence(tmp_path, **{"timing__setup__ws": -4.689,
                                      f"timing__setup__ws__corner:{corner}": -4.689})
    folder = next(tmp_path.glob("*-openroad-stapostpnr")) / corner
    (folder / "violator_list.rpt").write_text(VIOLATORS.split("[hold")[0] + "".join(
        f"[setup in-reg] enable -> _{n}_/D : -4.{689 - n}\n" for n in range(81)), encoding="utf-8")
    assert check(evaluate(tmp_path), "setup").detail.startswith(
        "1 pin arrives too late for the clock on 81 paths, worst enable by 4.689 ns (")


def test_a_timing_fault_without_the_list_has_the_number_of_the_metric(tmp_path: Path) -> None:
    corner = "nom_tt_025C_1v80"
    write_build_evidence(tmp_path, **{"timing__hold__ws": -0.5,
                                      f"timing__hold__ws__corner:{corner}": -0.5,
                                      f"timing__hold_vio__count__corner:{corner}": 9})
    assert check(evaluate(tmp_path), "hold").detail.startswith(
        "9 paths change too early for the clock (Worst hold slack -0.500 ns at ")


@pytest.mark.parametrize(("metrics", "settings"), [
    ({"timing__hold__ws__corner:nom_ff_n40C_1v95": -2.4}, {}),
    ({"timing__setup__ws__corner:nom_tt_025C_1v80": -0.3,
      "timing__setup__ws__corner:nom_ss_100C_1v60": -4.0}, {}),
    # Only at a corner that does not count: to look at in the end, and no early fault.
    ({"timing__setup__ws__corner:nom_ss_100C_1v60": -4.0}, {}),
    ({"timing__setup__ws__corner:nom_ss_100C_1v60": -4.0}, {"SETUP_VIOLATION_CORNERS": ["*ss*"]}),
    ({"timing__setup__ws__corner:nom_tt_025C_1v80": 1e39}, {}),  # no path was timed
    ({"timing__hold__ws": -0.5}, {}), ({}, {}),
])
def test_early_and_final_word_agree(tmp_path: Path, metrics: dict, settings: dict) -> None:
    write_build_evidence(tmp_path, **metrics)
    (tmp_path / "resolved.json").write_text(json.dumps(settings), encoding="utf-8")
    final = {item.id: item.detail for item in evaluate(tmp_path).checks
             if item.id in {"setup", "hold"} and item.status == "failed"}
    assert {item.id: item.detail for item in early_timing(tmp_path)} == final


def test_there_is_no_early_word_before_the_timing_step_has_ended(tmp_path: Path) -> None:
    assert early_timing(tmp_path) is None
    write_build_evidence(tmp_path, **{"timing__hold__ws__corner:nom_ff_n40C_1v95": -2.4})
    step = next(tmp_path.glob("*-openroad-stapostpnr"))
    saved = (step / "state_out.json").read_text(encoding="utf-8")
    (step / "state_out.json").write_text(saved[:40], encoding="utf-8")  # half written
    assert early_timing(tmp_path) is None
    (step / "state_out.json").unlink()
    assert early_timing(tmp_path) is None
    assert early_timing(tmp_path / "gone") is None
