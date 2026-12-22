import pytest
from nanomuckd.cross_probe import native_probe_script, signal_name
from nanomuckd.projects import ProjectError


def test_signal_normalization():
    assert signal_name("TOP.cpu.count [7:0]") == "count"
    assert signal_name("v(VOUT)") == "VOUT"
    assert signal_name("mag(v(VOUT))") == "VOUT"


@pytest.mark.parametrize("signal", ["foo;exec bad", "$net", "[exec bad]", ""])
def test_probe_rejects_code(signal):
    with pytest.raises(ProjectError):
        signal_name(signal)


def test_native_probe_is_not_eval():
    script = native_probe_script("xschem", ".wafersmith/embedded/test.focus")
    assert "xschem hilight_netname $net" in script
    assert "eval" not in script
    with pytest.raises(ProjectError):
        native_probe_script("openroad", "unused")
