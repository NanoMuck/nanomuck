import importlib.util
from pathlib import Path

path = Path(__file__).resolve().parents[2] / "scripts/audit-pdk-reliability.py"
spec = importlib.util.spec_from_file_location("pdk_reliability", path)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def test_cell_names_are_not_aging_models(tmp_path):
    (tmp_path / "sky130_fd_sc_hd__fahcin_1.mag").write_text("full adder")
    (tmp_path / "sky130_ef_io__analog_esd_pad.mag").write_text("native cell")
    result = module.inventory(tmp_path)
    assert not result["qualificationCandidates"]
    assert len(result["esdCellResources"]) == 1
    assert not result["qualified"]


def test_candidate_deck_is_not_automatically_approved(tmp_path):
    (tmp_path / "aging_bti.model").write_text("unapproved model")
    result = module.inventory(tmp_path)
    assert len(result["qualificationCandidates"]) == 1
    assert not result["qualified"]
    assert not result["readyForTapeout"]
