"""Verilator gets a default timescale only when sources mix declared and undeclared ones."""

from __future__ import annotations

from pathlib import Path

from nanomuckd.adapters.verilator import default_timescale


def _file(tmp_path: Path, name: str, text: str) -> Path:
    path = tmp_path / name
    path.write_text(text, encoding="utf-8")
    return path


def test_mixed_sources_inherit_the_first_declared_timescale(tmp_path: Path) -> None:
    rtl = _file(tmp_path, "rtl.v", "`default_nettype none\nmodule m; endmodule\n")
    tb = _file(tmp_path, "tb.sv", "`timescale 1 ns / 1ps\nmodule tb; endmodule\n")
    other = _file(tmp_path, "o.sv", "`timescale 10ps/1ps\nmodule o; endmodule\n")
    assert default_timescale([rtl, tb, other]) == "1ns/1ps"


def test_uniform_sources_are_left_alone(tmp_path: Path) -> None:
    plain = [_file(tmp_path, f"{n}.v", "module m; endmodule\n") for n in "ab"]
    assert default_timescale(plain) is None
    declared = [_file(tmp_path, f"{n}.sv", "`timescale 1ns/1ps\nmodule m; endmodule\n")
                for n in "cd"]
    assert default_timescale(declared) is None
    commented = _file(tmp_path, "e.v", "// `timescale 1ns/1ps is not used here\nmodule m;\n")
    assert default_timescale([commented, plain[0]]) is None
