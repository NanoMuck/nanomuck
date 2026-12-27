"""Structural CDC/reset check on real Yosys JSON (fixtures/cdc, regenerate with elaborate.sh)."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from types import SimpleNamespace

import pytest
from nanomuckd.adapters.librelane import LibreLaneAdapter
from nanomuckd.cdc import analyze, analyze_netlist, start_verdict, verdict

FIXTURES = Path(__file__).parent / "fixtures" / "cdc"


def _report(module: str) -> dict:
    return analyze_netlist(json.loads((FIXTURES / f"{module}.json").read_text()), module)


def test_single_clock_domain_passes() -> None:
    report = _report("single")
    assert report["clocks"] == ["clk"] and report["crossings"] == []
    assert verdict(report)[0] == "passed"


def test_unsynchronised_crossing_fails_and_names_the_registers() -> None:
    report = _report("unsynced")
    assert report["clocks"] == ["clk_a", "clk_b"]
    [crossing] = report["crossings"]
    assert crossing["to"] == "q" and crossing["from"] == ["a"] and not crossing["synchronised"]
    status, detail = verdict(report)
    assert status == "failed" and "q (clk_b) from a (clk_a)" in detail


def test_two_flop_synchroniser_passes() -> None:
    report = _report("synced")
    [crossing] = report["crossings"]
    assert crossing["synchronised"] and crossing["to"] == "s1"
    assert verdict(report)[0] == "passed"


def test_async_reset_from_an_input_is_reviewed() -> None:
    report = _report("asyncreset")
    assert report["resets"] == [{"register": "q", "clock": "clk", "kind": "pin",
                                 "inputs": ["rst_n"], "from": [], "fromClock": []}]
    status, detail = verdict(report)
    assert status == "review"
    assert "1 register(s) reset asynchronously straight from input rst_n: q. This" in detail


def test_multi_bit_synchronised_crossing_needs_review() -> None:
    report = _report("synced")
    report["crossings"] = report["crossings"] * 4
    assert verdict(report)[0] == "review"


def test_unknown_top_is_an_error() -> None:
    with pytest.raises(ValueError, match="No module"):
        analyze_netlist({"modules": {}}, "missing")


def _netlist(module: str) -> dict:
    return json.loads((FIXTURES / f"{module}.json").read_text())


def test_a_register_with_a_start_value_and_no_reset_is_named() -> None:
    """The netlist of a real project for an FPGA board (startvalues.json): five registers begin
    with ``reg x = 0``, and nothing in the project resets them."""
    report = analyze_netlist(_netlist("startvalues"), "top")
    found = {item["register"]: item for item in report["startValues"]}
    assert set(found) == {"slow", "light", "see", "u_bright.step", "u_bright.now"}
    assert found["light"] == {"register": "light", "value": "00000001", "file": "rtl/top.v",
                              "line": 10, "maybe": False}
    assert start_verdict(report) == ("review", (
        "5 registers get their start value only in an FPGA: light, see, slow, u_bright.now and "
        "1 more. In the chip they start at random. Add a reset. The first is in rtl/top.v, "
        "line 10."))


def _with_start_value(select: list | None = None) -> dict:
    """The counter of single.v with ``q = 0``; ``select``: the bit that chooses the zero."""
    netlist = _netlist("single")
    module = netlist["modules"]["single"]
    module["netnames"]["q"]["attributes"]["init"] = "0000"
    if select:
        module["cells"]["$procmux$7"]["connections"]["S"] = select
    return netlist


def test_a_register_with_a_synchronous_reset_is_not() -> None:
    report = analyze_netlist(_with_start_value(), "single")
    assert report["startValues"] == []
    assert start_verdict(report)[0] == "passed"


def test_a_counter_that_begins_again_by_itself_has_no_reset() -> None:
    """``if (count == 9) count <= 0``: the zero is chosen by the register itself."""
    [found] = analyze_netlist(_with_start_value([5]), "single")["startValues"]
    assert found["register"] == "q" and found["maybe"] is False


def test_a_counter_with_its_end_and_its_reset_in_one_condition_is_only_maybe_without() -> None:
    """``if (!rst_n || q == 9) q <= 0``: an input chooses the zero too, so it can be a reset."""
    netlist = _with_start_value([95])
    netlist["modules"]["single"]["cells"]["either"] = {
        "type": "$logic_or", "port_directions": {"A": "input", "B": "input", "Y": "output"},
        "connections": {"A": [3], "B": [5], "Y": [95]}}
    [found] = analyze_netlist(netlist, "single")["startValues"]
    assert found["maybe"] is True


def test_a_zero_that_another_register_chooses_is_only_perhaps_a_reset() -> None:
    netlist = _with_start_value([90])
    netlist["modules"]["single"]["cells"]["other"] = {
        "type": "$dff", "port_directions": {"CLK": "input", "D": "input", "Q": "output"},
        "connections": {"CLK": [2], "D": [3], "Q": [90]}}
    report = analyze_netlist(netlist, "single")
    assert [item["maybe"] for item in report["startValues"]] == [True]
    assert "q (maybe)" in start_verdict(report)[1]
    # The first two stages of a reset that is brought to the clock drive more than one register.
    cells = netlist["modules"]["single"]["cells"]
    cells["second"] = {**cells["$procmux$7"], "connections": {
        **cells["$procmux$7"]["connections"], "Y": [91, 92, 93, 94]}}
    assert analyze_netlist(netlist, "single")["startValues"] == []


def test_an_input_that_only_switches_a_register_on_is_no_reset() -> None:
    """``if (start) busy <= 1``: the constant is not the start value, so nothing brings it back."""
    netlist = _with_start_value()
    assert analyze_netlist(netlist, "single")["startValues"] == []
    netlist["modules"]["single"]["netnames"]["q"]["attributes"]["init"] = "0001"
    [found] = analyze_netlist(netlist, "single")["startValues"]
    assert (found["register"], found["maybe"]) == ("q", True)
    # Bits without a start value do not count.
    netlist["modules"]["single"]["netnames"]["q"]["attributes"]["init"] = "xxx0"
    assert analyze_netlist(netlist, "single")["startValues"] == []


def test_a_memory_with_start_contents_that_is_written_is_named_and_a_table_is_not() -> None:
    netlist = _netlist("single")
    cells = netlist["modules"]["single"]["cells"]
    named = {"parameters": {"MEMID": "\\regs"}, "attributes": {"src": "rtl/cpu.v:12.3-12.9"}}
    cells["init"] = {"type": "$meminit_v2", "connections": {"DATA": ["0", "0"]}, **named}
    assert analyze_netlist(netlist, "single")["startValues"] == []
    cells["write"] = {"type": "$memwr_v2", "connections": {"DATA": [3, 5]}, **named}
    report = analyze_netlist(netlist, "single")
    assert report["startValues"] == [{"register": "memory regs", "value": "", "file": "rtl/cpu.v",
                                      "line": 12, "maybe": False}]
    assert "memory regs" in start_verdict(report)[1]
    # A port that writes constants can be the loop of a reset.
    cells["clear"] = {"type": "$memwr_v2", "connections": {"DATA": ["0", "0"]}, **named}
    assert analyze_netlist(netlist, "single")["startValues"][0]["maybe"] is True


@pytest.mark.parametrize("port", ["ARST", "SRST", "ALOAD"])
def test_a_register_with_a_reset_pin_is_not(port: str) -> None:
    netlist = _with_start_value([5])
    flop = netlist["modules"]["single"]["cells"]["$procdff$9"]
    flop["connections"][port], flop["port_directions"][port] = [3], "input"
    assert analyze_netlist(netlist, "single")["startValues"] == []


def test_an_undefined_start_value_is_none() -> None:
    netlist = _with_start_value([5])
    netlist["modules"]["single"]["netnames"]["q"]["attributes"]["init"] = "xxxx"
    assert analyze_netlist(netlist, "single")["startValues"] == []


@pytest.mark.asyncio
async def test_yosys_ends_with_the_signal_of_the_caller(tmp_path: Path) -> None:
    class Runtime:
        async def run(self, command, cwd, on_output, cancel):
            heard.append(cancel)
            return SimpleNamespace(returncode=-1)

    (tmp_path / "top.v").write_text("module top; endmodule\n", encoding="utf-8")
    descriptor = {"design": {"top": "top", "sources": ["top.v"]}}
    heard, stop = [], asyncio.Event()
    for given in ([stop], []):  # a build that somebody can stop, and a check of its own
        with pytest.raises(ValueError, match="could not elaborate"):
            await analyze(tmp_path, descriptor, Runtime(), Path.write_text, *given)
    assert heard[0] is stop and heard[1] is not stop and not heard[1].is_set()


@pytest.mark.asyncio
async def test_a_build_has_a_check_for_the_start_values(monkeypatch) -> None:
    async def analyze(*_args) -> dict:
        return analyze_netlist(_netlist("startvalues"), "top")

    adapter = SimpleNamespace(runtime=None, projects=SimpleNamespace(_atomic_write=None))
    project = SimpleNamespace(root=".", descriptor={})
    monkeypatch.setattr("nanomuckd.cdc.analyze", analyze)
    checks = await LibreLaneAdapter._clock_checks(adapter, project)
    assert checks["cdc"].status == "passed"
    assert checks["start_values"].status == "review" and checks["start_values"].required
    assert "5 registers" in checks["start_values"].detail

    async def refused(*_args) -> dict:
        raise ValueError("Yosys could not read it")

    monkeypatch.setattr("nanomuckd.cdc.analyze", refused)
    assert {name: check.status for name, check in
            (await LibreLaneAdapter._clock_checks(adapter, project)).items()} == {"cdc": "missing"}
