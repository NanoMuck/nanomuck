"""The foundry's KLayout rules on a hand-drawn layout: commands, reports and IHP's comparison.

fixtures/klayout/sky130-inverter.lyrdb is the report of a real run (19 December 2026, the SKY130
inverter: no finding). IHP's comparison was not run yet: its two sentences were read in the deck
(sg13g2.lvs at commit c4b8b4e, sg13cmos5l.lvs at e73adb4).
"""

from __future__ import annotations

from pathlib import Path

import pytest
from nanomuckd.adapters import klayout_checks
from nanomuckd.adapters.verilator import SimulationFailed

RECORDED = Path(__file__).parent / "fixtures" / "klayout" / "sky130-inverter.lyrdb"
REFERENCE = """* An inverter.
.subckt my_inv A Y VDD VSS
XMP Y A VDD VDD sg13_lv_pmos
+ w=1u l=0.13u ng = 1 m=1
X0 Y A VSS VSS sg13_lv_nmos w=0.5u l=0.13u
.ends my_inv
"""


class Kits:
    def default_pdk_root(self) -> str:
        return "/pdk"


def markers(tmp_path: Path, text: str) -> Path:
    path = tmp_path / klayout_checks.MARKERS
    path.write_text(text, encoding="utf-8")
    return path


def report(top: str = "sky130_inv", categories: str = "<category><name>m1.1</name></category>",
           items: str = "") -> str:
    return (f"<report-database><top-cell>{top}</top-cell><categories>{categories}</categories>"
            f"<items>{items}</items></report-database>")


def test_the_recorded_clean_report_has_244_rules_and_no_finding() -> None:
    result = klayout_checks.read_findings(RECORDED, "sky130_inv")
    assert (result.rules, result.count, result.found) == (244, 0, [])


def test_findings_are_counted_per_rule_with_the_rules_own_words(tmp_path: Path) -> None:
    text = RECORDED.read_text(encoding="utf-8")
    items = "".join(f"<item><category>'{name}'</category><cell>sky130_inv</cell></item>"
                    for name in ("nwell.1", "dnwell.2", "nwell.1"))
    assert text.count("<items>") == 1
    result = klayout_checks.read_findings(
        markers(tmp_path, text.replace("<items>", f"<items>{items}")), "sky130_inv")
    assert (result.rules, result.count) == (244, 3)
    assert result.found == [
        {"rule": "nwell.1", "description": "nwell.1 : min. nwell width : 0.84um", "count": 2},
        {"rule": "dnwell.2", "description": "dnwell.2 : min. dnwell spacing : 6.3um", "count": 1}]
    assert klayout_checks.named(result.found) == " (nwell.1 x2, dnwell.2 x1)"
    assert klayout_checks.named([]) == ""


@pytest.mark.parametrize(("text", "words"), [
    (None, "wrote no readable report"),
    ("", "wrote no readable report"),
    ("<report-database><top-cell>", "wrote no readable report"),
    (report(categories=""), "with 0 rules"),
    (report(top=""), "checked cell ''"),
    (report(top="another"), "checked cell 'another'"),
])
def test_a_deck_that_checked_nothing_is_a_failure_and_not_zero(
    tmp_path: Path, text: str | None, words: str
) -> None:
    path = tmp_path / klayout_checks.MARKERS if text is None else markers(tmp_path, text)
    with pytest.raises(SimulationFailed, match=words):
        klayout_checks.read_findings(path, "sky130_inv")


def test_the_pinned_deck_is_checked_and_copied_whole(tmp_path: Path, monkeypatch) -> None:
    command, name = klayout_checks.drc_command("gf180mcuD", Kits(), tmp_path, "inverter")
    assert command[:5] == ["klayout", "-b", "-zz", "-r", "klayout-drc/gf180mcu.drc"]
    assert set(command[6::2]) == {
        "input=layout.gds", "topcell=inverter", "report=drc.lyrdb", "feol=true", "beol=true",
        "offgrid=true", "run_mode=deep", "metal_top=11K", "metal_level=5LM", "mim_option=B"}
    assert (tmp_path / "klayout-drc" / "rule_decks" / "metal1.drc").is_file()
    assert name == "https://github.com/wafer-space/gf180mcu@ac7d869"

    def changed(_relative: str):
        raise ValueError("Pinned PDK asset changed or missing: gf180mcu.drc")

    monkeypatch.setattr(klayout_checks.pdks, "verified_asset", changed)
    with pytest.raises(ValueError, match="changed or missing"):
        klayout_checks.drc_command("gf180mcuD", Kits(), tmp_path / "second", "inverter")


def test_a_transistor_is_written_as_ihps_deck_reads_it() -> None:
    text = klayout_checks.lvs_reference(REFERENCE, "my_inv", "inverter")
    assert text is not None and text.splitlines() == [
        "* An inverter.", ".subckt inverter A Y VDD VSS",
        "MP Y A VDD VDD sg13_lv_pmos w=1u l=0.13u ng = 1 m=1",
        "M0 Y A VSS VSS sg13_lv_nmos w=0.5u l=0.13u", ".ends my_inv"]


def test_calls_of_own_subcircuits_stay_and_other_devices_stop_it() -> None:
    both = (f"{REFERENCE}.subckt two A Y VDD VSS\nX1 A n VDD VSS my_inv\n"
            "X2 n Y VDD VSS my_inv\n.ends\n")
    text = klayout_checks.lvs_reference(both, "two", "two")
    assert text is not None and "X1 A n VDD VSS my_inv" in text
    resistor = REFERENCE.replace(".ends", "XR1 A Y VSS rppd w=0.5u l=1u\n.ends")
    assert klayout_checks.lvs_reference(resistor, "my_inv", "inverter") is None


@pytest.mark.parametrize(("written", "log", "problem"), [
    ("#%lvsdb", ["INFO : Congratulations! Netlists match."], None),
    ("#%lvsdb", ["ERROR : Netlists don't match"], "the circuits do not match"),
    ("#%lvsdb", ["Netlists match.", "ERROR : Netlists don't match"], "the circuits do not match"),
    ("#%lvsdb", [], "did not say that the circuits match"),
    ("", ["INFO : Congratulations! Netlists match."], "wrote no report"),
    (None, ["INFO : Congratulations! Netlists match."], "wrote no report"),
])
def test_ihps_comparison_needs_its_report_and_its_words(
    tmp_path: Path, written: str | None, log: list[str], problem: str | None
) -> None:
    if written is not None:
        (tmp_path / klayout_checks.LVS_REPORT).write_text(written, encoding="utf-8")
    found = klayout_checks.lvs_problem(tmp_path, log)
    assert found is None if problem is None else found is not None and problem in found
