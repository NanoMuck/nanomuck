"""The timing file of the design inside, written again with the names of the pads of the chip."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from nanomuckd import app as service
from nanomuckd.chip.planner import librelane_config, plan_chip
from nanomuckd.chip.timing_names import offer, translate
from nanomuckd.constraints import chip_timing, sdc_template
from nanomuckd.project_trust import record_trust
from nanomuckd.timing_file import clock_lines
from test_chip_planner import LEF, PORTS, chip
from test_read_only_views import ViewRuntime, chip_project

INNER = ("# A file of a person\ncreate_clock -name clk -period 10 [get_ports clk]\n"
         "set_input_delay 2 -clock clk [get_ports {rst_n enable}] ;# from the board\n"
         "set_output_delay 2 -clock clk [get_ports {count[*]}]\n"
         "set_load 0.033 [get_ports {count[*]}]\n")


@pytest.fixture
def plan():
    return plan_chip(chip(), "counter", PORTS, LEF)


def written(plan, text: str = INNER) -> dict:
    return translate(text, plan, PORTS, 5, "sky130_fd_sc_hd__buf_16/X")


def test_every_name_becomes_the_one_of_its_pad(plan) -> None:
    pins = [pad.port for pad in plan.pads if pad.port]
    made = written(plan)
    assert not chip_timing("a.sdc", INNER, pins).used
    assert chip_timing("a.sdc", made["text"], pins).note is None   # the build uses it, no word
    assert "create_clock -name clk -period 10 [get_ports {clk_pad}]" in made["text"]
    assert "[get_ports {rst_n_pad enable_pad}] ;# from the board" in made["text"]
    assert clock_lines(made["text"])[0].period == 10


@pytest.mark.parametrize("line, made", [
    ("create_clock -period 10 [get_ports clk]",
     "create_clock -name clk -period 10 [get_ports {clk_pad}]"),
    ("create_clock [get_ports {clk}] \\\n  -period 10",
     "create_clock -name clk [get_ports {clk_pad}] \\\n  -period 10"),
    ("create_clock -period 10 [get_ports {clk enable}]",
     "create_clock -name clk -period 10 [get_ports {clk_pad enable_pad}]"),
    ("create_clock -period 10 -name main [get_ports clk]",
     "create_clock -period 10 -name main [get_ports {clk_pad}]"),
    ("create_clock -n main -period 10 [get_ports clk]",     # OpenSTA takes a shortened option
     "create_clock -n main -period 10 [get_ports {clk_pad}]"),
])
def test_a_clock_without_a_name_keeps_the_one_of_its_port(plan, line: str, made: str) -> None:
    """It would be called clk_pad, and then -clock clk and [get_clocks clk] find no clock: OpenSTA
    warns and leaves the times of the inputs and outputs out."""
    rest = ("\nset_clock_uncertainty 0.25 [get_clocks clk]\n"
            "set_input_delay 2 -clock clk [get_ports enable]\n")
    text = written(plan, line + rest)["text"]
    assert text.startswith(made + "\nset_clock_uncertainty 0.25 [get_clocks clk]\n")
    assert "set_input_delay 2 -clock clk [get_ports {enable_pad}]" in text


def test_a_clock_made_from_another_keeps_its_name_too(plan) -> None:
    line = "create_generated_clock -divide_by 2 {} -source [get_ports clk]\n"
    text = written(plan, INNER + line.format("[get_ports {count[0]}]"))["text"]
    assert ("create_generated_clock -name {count[0]} -divide_by 2 [get_ports {count0_pad}] "
            "-source [get_ports {clk_pad}]") in text


def test_a_port_without_a_pad_is_told_and_not_lost_in_silence(plan) -> None:
    made = written(plan)
    count = [pad.port for pad in plan.pads if pad.kind == "output"]
    assert count and f"set_output_delay 2 -clock clk [get_ports {{{' '.join(count)}}}]" in (
        made["text"])
    assert made["left"] == ["count[*] in: set_output_delay 2 -clock clk [get_ports {count[*]}]"]
    nowhere = written(plan, INNER + "set_false_path -to [get_ports {count[7]}]\n")
    assert nowhere["left"][-1] == "set_false_path -to [get_ports {count[7]}]"
    assert "# Not for the pads: set_false_path -to [get_ports {count[7]}]" in nowhere["text"]


def test_what_the_world_outside_does_comes_from_the_pads(plan) -> None:
    """The load of one small gate at a pad would make the chip look faster than it is."""
    made = written(plan)
    assert made["outside"]
    assert "# Not for the pads: set_load 0.033 [get_ports {count[*]}]" in made["text"]
    assert made["text"].endswith("set_driving_cell -lib_cell sky130_fd_sc_hd__buf_16 -pin X "
                                 "[all_inputs]\nset_load 5 [all_outputs]\n")


@pytest.mark.parametrize("text", [
    "create_clock -period 10 [get_ports $clk]\n",
    "create_clock -period 10 [get_ports c*]\n",
    "foreach p {clk} { create_clock -period 10 [get_ports $p] }\n",
    INNER + "set_false_path -from [get_pins u1/Q]\n",      # inside, it has another name here
    INNER + "set_max_delay 3 -from [all_registers]\n",
    "create_clock -period 10 [get_ports {osc}]\n",         # the clock comes in through no pad
    "create_clock -period 10 clk\nset_input_delay 2 -clock clk [get_ports enable]\n",
    "create_clock -period 10 [get_ports count]\n",         # called after which of its 8 wires?
])
def test_more_than_plain_names_is_left_to_the_person(plan, text: str) -> None:
    assert written(plan, text) is None


def test_the_offer_takes_a_free_name_and_the_values_of_the_chip(plan, tmp_path: Path) -> None:
    (tmp_path / "constraints").mkdir()
    file = tmp_path / "constraints" / "counter.sdc"
    template = sdc_template("counter", PORTS, "clk", 10, pdk="sky130A", scl="sky130_fd_sc_hd")
    file.write_text(template, encoding="utf-8")
    config = librelane_config(plan, chip(ioTiming={"outputLoadPf": 15}), "chip/generated")
    made = offer(str(tmp_path), "constraints/counter.sdc", plan, PORTS, config)
    assert made["path"] == f"constraints/{plan.top}.sdc" and made["from"].endswith("counter.sdc")
    assert "set_load 15 [all_outputs]" in made["text"]
    assert "set_max_transition 0.75 [current_design]" in made["text"]
    assert not list((tmp_path / "constraints").glob("chip*"))     # shown, not written
    (tmp_path / made["path"]).write_text(made["text"], encoding="utf-8")
    again = offer(str(tmp_path), "constraints/counter.sdc", plan, PORTS, config)
    assert again["path"] == f"constraints/{plan.top}_2.sdc"
    assert made["periodNs"] == 10
    file.write_text(INNER.replace("-period 10", "-period [expr 5*2]"), encoding="utf-8")
    assert offer(str(tmp_path), "constraints/counter.sdc", plan, PORTS, config)["periodNs"] is None
    file.write_text(template, encoding="utf-8")
    # Nothing to offer: the file names the pads already, or there is none.
    assert offer(str(tmp_path), made["path"], plan, PORTS, config) is None
    assert offer(str(tmp_path), None, plan, PORTS, config) is None
    assert offer(str(tmp_path), "constraints/gone.sdc", plan, PORTS, config) is None


def test_a_file_outside_the_project_is_never_shown(plan, tmp_path: Path) -> None:
    (tmp_path / "secret.sdc").write_text(INNER, encoding="utf-8")
    root = tmp_path / "project"
    root.mkdir()
    config = librelane_config(plan, chip(), "chip/generated")
    for name in ("../secret.sdc", str(tmp_path / "secret.sdc")):
        assert offer(str(root), name, plan, PORTS, config) is None


def test_the_planner_gets_the_text_and_nothing_is_written(tmp_path: Path, monkeypatch) -> None:
    project = chip_project(service.projects, tmp_path)   # its timing file names the inner ports
    record_trust(project.root, "asked")
    monkeypatch.setattr(service.librelane.chip, "runtime", ViewRuntime())
    monkeypatch.setattr(service.librelane.chip, "_lef", {})

    async def ports(*_args, **_options) -> dict:
        return PORTS

    monkeypatch.setattr(service.librelane.chip, "core_ports", ports)
    files = sorted((tmp_path / "Chip" / "constraints").iterdir())
    answer = TestClient(service.app).post("/api/v1/chip/plan", json={
        "descriptorPath": project.descriptorPath, "chip": project.descriptor["chip"]}).json()
    assert answer["valid"], answer["error"]
    made = answer["timingFile"]
    assert made["from"] == "constraints/counter.sdc" and "[get_ports {clk_pad}]" in made["text"]
    assert any("other names" in one for one in answer["plan"]["warnings"])   # the message stays
    assert sorted((tmp_path / "Chip" / "constraints").iterdir()) == files
    # Until it is written, the chip has the clock of the settings. After that the file counts.
    assert answer["clock"]["source"] == "settings"
    (tmp_path / "Chip" / made["path"]).write_text(made["text"], encoding="utf-8")
    descriptor = {**project.descriptor, "asic": {**project.descriptor["asic"], "sdc": made["path"]}}
    project = service.projects.save_settings(project.descriptorPath, project.descriptor, descriptor)
    answer = TestClient(service.app).post("/api/v1/chip/plan", json={
        "descriptorPath": project.descriptorPath, "chip": project.descriptor["chip"]}).json()
    assert answer["timingFile"] is None
    assert not any("other names" in one for one in answer["plan"]["warnings"])
    clock = answer["clock"]
    assert (clock["source"], clock["file"], clock["periodNs"]) == (
        "sdc", made["path"], made["periodNs"])


def test_a_chip_that_is_too_small_says_the_fault_and_the_size_apart(
        tmp_path: Path, monkeypatch) -> None:
    """The message of a build says "in Chip & pads". Inside that window it is no help."""
    project = chip_project(service.projects, tmp_path)
    record_trust(project.root, "asked")
    monkeypatch.setattr(service.librelane.chip, "runtime", ViewRuntime())
    monkeypatch.setattr(service.librelane.chip, "_lef", {})

    async def ports(*_args, **_options) -> dict:
        return PORTS

    monkeypatch.setattr(service.librelane.chip, "core_ports", ports)
    answer = TestClient(service.app).post("/api/v1/chip/plan", json={
        "descriptorPath": project.descriptorPath,
        "chip": {**project.descriptor["chip"], "dieArea": [0, 0, 500, 500]}}).json()
    assert answer["valid"] is False and answer["error"].startswith(answer["fault"])
    assert "Chip & pads" in answer["error"] and "Chip & pads" not in answer["fault"]
    assert answer["fault"].endswith(".") and "large enough" not in answer["fault"]
    width, height = answer["size"]
    assert f"{width:g} by {height:g} µm is large enough" in answer["error"]
