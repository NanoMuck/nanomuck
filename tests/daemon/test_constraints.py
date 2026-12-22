"""Timing-constraint completeness from OpenSTA check_setup (format captured from OpenROAD
dcf36133 on the Tiny Tapeout counter netlist with no clock and no I/O delays)."""

from __future__ import annotations

from pathlib import Path

from nanomuckd.build_evidence import _constraints, constraint_findings

HEADER = ("===========================================================================\n"
          "check_setup -verbose -unconstrained_endpoints -multiple_clock -no_clock "
          "-no_input_delay -loops -generated_clocks\n"
          "===========================================================================\n")
TABLE = "┏━━━━━━━━━━━━━━━━━━━━━━┳━━━━━━━━━━┓\n┃ Corner/Group ┃ Hold ┃\n"
FINDINGS = ("Warning: There are 18 input ports missing set_input_delay.\n"
            "  ena\n  rst_n\n  ui_in[0]\n"
            "Warning: There is 1 unclocked register/latch pin.\n  _090_/CLK\n"
            "Warning: There are 16 unconstrained endpoints.\n  uo_out[0]\n  _090_/D\n")
BEFORE = ("report_parasitic_annotation -report_unannotated\n"
          "Found 31 unannotated drivers.\n  clk\n")


def _run(tmp_path: Path, body: str, corners=("nom_tt_025C_1v80", "max_ss_100C_1v60")) -> Path:
    step = tmp_path / "55-openroad-stapostpnr"
    step.mkdir()
    (step / "COMMANDS").write_text("openroad sta.tcl", encoding="utf-8")  # executed
    for corner in corners:
        (step / corner).mkdir(parents=True)
        (step / corner / "checks.rpt").write_text(BEFORE + HEADER + body + TABLE,
                                                   encoding="utf-8")
    return step


def test_findings_are_parsed_with_their_items() -> None:
    findings = constraint_findings(BEFORE + HEADER + FINDINGS + TABLE)
    assert findings == [(18, "input ports missing set_input_delay", ["ena", "rst_n", "ui_in[0]"]),
                        (1, "unclocked register/latch pin", ["_090_/CLK"]),
                        (16, "unconstrained endpoints", ["uo_out[0]", "_090_/D"])]
    assert constraint_findings(BEFORE + HEADER + TABLE) == []
    assert constraint_findings("report_checks\n") is None


def test_incomplete_constraints_block_acceptance(tmp_path: Path) -> None:
    check = _constraints(tmp_path, {"PNR_SDC_FILE": "dir::top.sdc"}, _run(tmp_path, FINDINGS))
    assert check.status == "failed" and check.blocking and check.value == 35
    assert "16 unconstrained endpoints (e.g. uo_out[0], _090_/D)" in check.detail


def test_complete_project_constraints_pass(tmp_path: Path) -> None:
    check = _constraints(tmp_path, {"SIGNOFF_SDC_FILE": "/x/top.sdc"}, _run(tmp_path, ""))
    assert check.status == "passed" and "top.sdc" in check.detail


def test_default_constraints_are_flagged_for_review(tmp_path: Path) -> None:
    resolved = {"PNR_SDC_FILE": None, "CLOCK_PORT": "clk", "CLOCK_PERIOD": 20,
                "IO_DELAY_CONSTRAINT": 20}
    check = _constraints(tmp_path, resolved, _run(tmp_path, ""))
    assert check.status == "review" and not check.blocking
    assert "LibreLane's defaults" in check.detail and "20 % of the period" in check.detail


def test_missing_report_or_unexecuted_step_is_missing_evidence(tmp_path: Path) -> None:
    assert _constraints(tmp_path, {}, None).status == "missing"
    skipped = tmp_path / "56-openroad-stapostpnr"
    skipped.mkdir()
    assert "did not execute" in _constraints(tmp_path, {}, skipped).detail
    step = tmp_path / "55-openroad-stapostpnr" / "nom_tt_025C_1v80"
    step.mkdir(parents=True)
    (step.parent / "COMMANDS").write_text("openroad sta.tcl", encoding="utf-8")
    (step / "checks.rpt").write_text("report_checks\n", encoding="utf-8")
    assert _constraints(tmp_path, {}, step.parent).status == "missing"


def test_ir_drop_budget(tmp_path: Path) -> None:
    from librelane_evidence import write_build_evidence
    from nanomuckd.build_evidence import evaluate

    def ir(drop: float, worst: float):
        run = tmp_path / f"run-{drop}"
        write_build_evidence(run, ir__drop__worst=drop, ir__voltage__worst=worst)
        return next(check for check in evaluate(run).checks if check.id == "ir_drop")

    assert ir(0.0002, 1.7998).status == "passed"
    review = ir(0.135, 1.665)   # 7.5 % of 1.8 V
    assert review.status == "review" and "7.50 %" in review.detail
    failed = ir(0.27, 1.53)     # 15 %
    assert failed.status == "failed" and failed.blocking
    run = tmp_path / "no-ir"
    write_build_evidence(run, omit=("ir__drop__worst", "ir__voltage__worst"))
    missing = next(check for check in evaluate(run).checks if check.id == "ir_drop")
    assert missing.status == "review" and not missing.blocking
