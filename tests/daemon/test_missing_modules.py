"""A module that is used and that no listed file has is said before a run (start_checks.py), and two
faults that no simulator says: an output that its module lets go and reads again, and a signal that
two "assign" set."""

from __future__ import annotations

import json
import re
from collections import Counter
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from nanomuckd.app import app
from nanomuckd.start_checks import (
    DESIGN,
    PROOF,
    before_build,
    before_start,
    findings,
    near,
    open_points,
)
from test_start_checks import CPU, cpu, files_of, simulation  # noqa: F401 - a fixture

COUNT = "module count (input clk, output reg q);\n  always @(posedge clk) q <= ~q;\nendmodule\n"
USES = CPU.replace("  rom u_rom", "  {} u_count (.clk(clk), .q());\n  rom u_rom")


def missing(found) -> list[tuple]:
    return [(one.reason.message, one.reason.file, one.reason.line, one.reason.severity)
            for one in found if "has the module" in one.reason.message]


@pytest.mark.parametrize("tool", ["verilator", "icarus"])
def test_a_name_that_is_nearly_right_is_answered_with_the_right_one(cpu, tool) -> None:  # noqa: F811
    project, projects, write = cpu
    write(**{"src/simple_cpu.v": USES.format("cuont") + COUNT})
    [found] = simulation(project, projects, tool)
    assert missing([found]) == [("No file on the list has the module cuont.", "src/simple_cpu.v", 9,
                                 "error")]
    assert found.reason.hint == "Did you mean count? It stands in src/simple_cpu.v."
    assert before_start(project, projects, files_of(project), tool, DESIGN,
                        "small_cpu") == found.reason


def test_a_file_that_no_list_names_is_offered(cpu) -> None:  # noqa: F811
    project, projects, write = cpu
    write(**{"src/simple_cpu.v": USES.format("count"), "src/count.v": COUNT})
    [found] = simulation(project, projects)
    assert found.reason.hint == (
        "It is in src/count.v, which the project does not use yet. Add it and run again.")
    assert found.offer == {"useFile": "src/count.v", "useFor": "design"}
    said = before_build(project, projects)
    assert said.startswith("src/simple_cpu.v, line 9: No file on the list has the module count.")
    assert "It is in src/count.v" in said
    write(**{"rtl/count.v": COUNT})
    [found] = simulation(project, projects)
    assert "in 2 files that the project does not use yet" in found.reason.hint and not found.offer


def test_a_module_of_the_test_bench_is_missing_only_for_the_chip(cpu) -> None:  # noqa: F811
    project, projects, write = cpu
    write(**{"src/simple_cpu.v": USES.format("count"), "tb/count.v": COUNT})
    project.descriptor["design"]["testbenches"].append("tb/count.v")
    assert missing(simulation(project, projects)) == []
    [found] = findings(project, projects, files_of(project), "chip", DESIGN, "small_cpu")
    assert "listed only as a test bench" in found.reason.hint


def test_no_name_is_near(cpu) -> None:  # noqa: F811
    project, projects, write = cpu
    write(**{"src/simple_cpu.v": USES.format("divider")})
    [found] = simulation(project, projects)
    assert found.reason.hint.startswith("Compare the name with the one behind the word module.")
    write(**{"src/simple_cpu.v": USES.format("SB_IO")})
    [found] = simulation(project, projects)
    assert found.reason.hint.startswith("This looks like a part of an FPGA")
    assert (near("vga_patern", ["vga_pattern", "vga_timing"]), near("a", ["b"]), near("a", ["a"])
            ) == ("vga_pattern", None, None)


def test_neither_the_test_nor_a_module_around_it_can_be_meant(cpu) -> None:  # noqa: F811
    project, projects, write = cpu
    write(**{"src/simple_cpu.v": CPU.replace("rom u_rom", "small_cpus u ();\n  rom u_rom")})
    [found] = simulation(project, projects)
    assert found.reason.hint.startswith("Compare the name with the one behind the word module.")
    write(**{"src/simple_cpu.v": CPU, "tb/cpu_test.sv":
             "module small_cpu_tb;\n  smal_cpu_tb dut ();\n  initial #10 $finish;\nendmodule\n"
             "module other_tb;\n  small_cpu dut ();\n  initial #10 $finish;\nendmodule\n"})
    [found] = simulation(project, projects)
    assert found.reason.hint == "Did you mean small_cpu? It stands in src/simple_cpu.v."


@pytest.mark.parametrize("text", [
    "and g (w, clk, clk);",                                     # a gate of the language
    "sky130_fd_sc_hd__inv_1 u (.A(clk), .Y());",                # a cell of a library
    "BUFx2_ASAP7_75t_R u_b (.A(clk), .Y());",
    "RM_IHPSG13_1P_256x8_c3_bm_bist u_m (.A_CLK(clk));",        # a memory of a library
    "fakeram7_256x32 u_m (.clk(clk));", "bondpad_70x70 u_p (.pad(clk));",
    "\\$_DFF_P_  u_f (.C(clk), .D(clk), .Q());",                # a cell of Yosys
    "\\rom u_r2 (.a(3'd0), .d());",                             # another way to write rom
    "`ifdef SYSTEMVERILOG\n  gone u (.a(clk));\n`endif",        # a tool can define it itself
    "`ifndef verilator\n  gone u (.a(clk));\n`endif",
    "`define PART(n) \\\n  gone n (.a(clk)); \\\n  gone n``2 (.a(clk));\n",   # used nowhere
    "specify\n  (clk => out) = 1;\n  endspecify", "default disable iff (clk);",
    "property low (x);\n  @(posedge clk) x;\n  endproperty\n  assert property (low (clk));",
    "nand #2 (weak0, weak1) g (w, clk, clk);", "(* keep *) rom u_k (.a(3'd0), .d());",
    "`define WHEN if (0) begin\n  `WHEN gone u (.a(clk)); end",
    "`define SOME if (0)\n  `SOME gone u (.a(clk));",
    "generate if (0) begin gone u (.a(clk)); end endgenerate",  # built only in some cases
    "`ifdef OTHER\n  gone u (.a(clk));\n`endif",
    "`define PART gone\n  `PART u (.a(clk));",                  # what a macro names is not known
    "/* gone u (.a(clk)); */",
    "function f; input a; f = a; endfunction\n  wire v = f(clk);",
    "initial begin : part  $display(\"gone u (x);\"); end",
])
def test_what_is_not_certain_stops_no_run(cpu, text) -> None:  # noqa: F811
    project, projects, write = cpu
    write(**{"src/simple_cpu.v": CPU.replace("  rom u_rom", f"  {text}\n  rom u_rom")})
    for tool in ("verilator", "icarus", "chip"):
        assert before_start(project, projects, files_of(project), tool, DESIGN, "small_cpu") is None


def test_a_text_that_takes_all_names_away_stops_no_run(cpu) -> None:  # noqa: F811
    """The module is there: `undefineall is a directive of SystemVerilog that nothing here reads."""
    project, projects, write = cpu
    write(**{"src/simple_cpu.v": USES.format("count"),
             "src/part.v": f"`define FAST\n`undefineall\n`ifndef FAST\n{COUNT}`endif\n"})
    project.descriptor["design"]["sources"].append("src/part.v")
    for tool in ("verilator", "icarus", "chip"):
        assert findings(project, projects, files_of(project), tool, DESIGN, "small_cpu") == []
    assert before_build(project, projects) is None


def test_a_part_that_is_built_in_some_cases_is_a_warning(cpu) -> None:  # noqa: F811
    project, projects, write = cpu
    write(**{"src/simple_cpu.v": CPU.replace(
        "  rom u_rom", "  parameter FAST = 0;\n  generate if (FAST) begin gone u (.a(clk)); end "
        "endgenerate\n  rom u_rom")})
    [found] = simulation(project, projects)
    assert missing([found]) == [(
        "No file on the list has the module gone. This part is built only in some cases, so the "
        "run starts all the same.", "src/simple_cpu.v", 10, "warning")]


def test_a_macro_that_is_whole_hides_no_missing_module(cpu) -> None:  # noqa: F811
    project, projects, write = cpu
    write(**{"src/simple_cpu.v": "`define CHECK(c) if (!(c)) $display(\"no\")\n"
             "`define FF(q, d) \\\n  always @(posedge clk) begin q <= d; end\n"
             + USES.format("gone")})
    assert missing(simulation(project, projects)) == [
        ("No file on the list has the module gone.", "src/simple_cpu.v", 12, "error")]


LEFT_OUT = ("No file on the list has the module count. In {} the module stands in a part that this "
            "run leaves out.")
OUT_OF_IT = " Take it out of that part, or use it only in a part of the same kind."


def give(*names: str) -> str:
    """The way through the settings while no switch is set. The field is written as JSON."""
    new = ", ".join(f'"{name}": "1"' for name in names)
    return (" If every run should have this part: in Project settings, RTL inputs, tick Switches "
            f"for `ifdef and write {{{new}}} in place of {{}}.")


@pytest.mark.parametrize("own_file", [False, True])
@pytest.mark.parametrize("before,behind,tools,where", [
    ("`ifdef FAST", "`endif", ("verilator", "icarus", "chip"),
     "It stands behind `ifdef FAST in line {0}." + OUT_OF_IT + give("FAST")),
    ("`ifndef SYNTHESIS", "`endif", ("chip",),
     "It stands behind `ifndef SYNTHESIS in line {0}." + OUT_OF_IT),
    ("// synopsys translate_off", "// synopsys translate_on", ("chip",),
     "It stands between translate_off and translate_on, which a chip build skips." + OUT_OF_IT),
    # A name that belongs to a tool is none to give, and it hides nothing from a chip build.
    ("`ifdef YOSYS\n`ifdef SIM", "`endif\n`endif", ("verilator", "icarus", "chip"),
     ("It stands behind `ifdef YOSYS in line {0} and `ifdef SIM in line {1}." + OUT_OF_IT,
      "It stands behind `ifdef SIM in line {1}." + OUT_OF_IT + give("SIM"))),
    ("`ifdef FAST\n`ifdef SMALL", "`endif\n`endif", ("verilator", "icarus", "chip"),
     "It stands behind `ifdef FAST in line {0} and `ifdef SMALL in line {1}." + OUT_OF_IT
     + give("FAST", "SMALL")),
    ("`ifndef SYNTHESIS\n`else\n`ifdef FAST", "`endif\n`endif",
     ("verilator", "icarus", "chip"),
     ("The `ifdef or `ifndef around it decides." + OUT_OF_IT,
      "It stands behind `ifdef FAST in line {2}." + OUT_OF_IT + give("FAST"))),
    # The guard of a file is met, and so is what the file defines itself.
    ("`ifndef PART_V\n`define PART_V\n`ifdef FAST", "`endif\n`endif",
     ("verilator", "icarus", "chip"),
     "It stands behind `ifdef FAST in line {2}." + OUT_OF_IT + give("FAST")),
    ("`define SMALL\n`ifdef SMALL\n`ifdef FAST", "`endif\n`endif",
     ("verilator", "icarus", "chip"),
     "It stands behind `ifdef FAST in line {2}." + OUT_OF_IT + give("FAST")),
])
def test_a_module_that_stands_only_in_a_part_that_the_run_leaves_out_is_missing(
        cpu, before, behind, tools, where, own_file) -> None:  # noqa: F811
    """The design uses it in every case, so the run is refused, with the line that hides it."""
    project, projects, write = cpu
    text = f"{before}\n{COUNT}{behind}\n"
    home = "src/part.v" if own_file else "src/simple_cpu.v"
    write(**{"src/simple_cpu.v": USES.format("count") + text * (not own_file)})
    if own_file:
        write(**{"src/part.v": text})
        project.descriptor["design"]["sources"].append("src/part.v")
    first = 1 if own_file else 12
    for tool in ("verilator", "icarus", "chip"):
        found = findings(project, projects, files_of(project), tool, DESIGN, "small_cpu")
        assert missing(found) == ([(LEFT_OUT.format(home), "src/simple_cpu.v", 9, "error")]
                                  if tool in tools else []), tool
        if tool in tools:
            said = where if isinstance(where, str) else where[tool == "chip"]
            assert found[0].reason.hint == re.sub(
                r"\{(\d)\}", lambda line: str(first + int(line[1])), said)
    assert (before_build(project, projects) or "").startswith(
        "src/simple_cpu.v, line 9: No file on the list has the module count.")


def typed(hint: str, switches: dict | None) -> dict:
    """What stands in the field when a person does what the hint says. Without a switch there is
    only a box to tick, and behind it {}."""
    assert ("tick Switches for `ifdef" in hint) == (switches is None)
    shown = json.dumps(switches or {}, indent=2)   # as the window shows it
    if new := re.search(r"write (\{.+\}) in place of \{\}", hint):
        assert shown == "{}"
        return json.loads(new[1])
    more = re.search(r"add a comma and (.+) in front of the last \}", hint)
    end = shown.rindex("}")
    return json.loads(f"{shown[:end]}, {more[1]}{shown[end:]}")


@pytest.mark.parametrize("switches", [None, {}, {"OTHER": "3"}, {"OTHER": "3", "MORE": "8'd1"}])
@pytest.mark.parametrize("lacks", [["FAST"], ["FAST", "TINY"]])
def test_the_way_out_through_the_settings_is_one(cpu, lacks, switches) -> None:  # noqa: F811
    """What the hint says is typed, saved and opened again, and then the run has the module."""
    project, projects, write = cpu
    conditions = "".join(f"`ifdef {name}\n" for name in ("SMALL", *lacks))
    write(**{"src/cfg.vh": "`define SMALL\n", "src/simple_cpu.v": USES.format("count"),
             "src/part.v": f'`include "cfg.vh"\n{conditions}{COUNT}' + "`endif\n" * 3})
    design = project.descriptor["design"]
    design["sources"].append("src/part.v")
    if switches is not None:
        design["defines"] = switches
    path = project.descriptorPath
    project = projects.save_settings(path, projects.open(path).descriptor, project.descriptor)
    for tool in ("verilator", "icarus", "chip"):
        [found] = findings(project, projects, files_of(project), tool, DESIGN, "small_cpu")
        # The settings file has the other name already.
        assert found.reason.hint.startswith("It stands behind `ifdef FAST in line 3")
        given = typed(found.reason.hint, switches)
        assert given == {**(switches or {}), **dict.fromkeys(lacks, "1")}
    after = {**project.descriptor, "design": {**project.descriptor["design"], "defines": given}}
    projects.save_settings(path, project.descriptor, after)
    project = projects.open(path)
    for tool in ("verilator", "icarus", "chip"):
        assert findings(project, projects, files_of(project), tool, DESIGN, "small_cpu") == []
    assert before_build(project, projects) is None and open_points(project, projects) == []


def test_the_same_names_are_tried_once_in_a_check(cpu, monkeypatch) -> None:  # noqa: F811
    """A large design is read for each try, and all its modules can stand behind one name."""
    from nanomuckd import start_checks

    project, projects, write = cpu
    behind = {f"part{at}": ("`ifdef FAST\n`ifdef TINY\n" if at > 6 else "`ifdef TINY\n`ifdef FAST\n"
                            if at > 4 else "`ifdef FAST\n") for at in range(9)}
    write(**{f"src/{name}.v": COUNT.replace("count", name).join([lines, "`endif\n" * lines.count(
        "\n")]) for name, lines in behind.items()},
        **{"src/simple_cpu.v": CPU.replace("  rom u_rom", "".join(
            f"  {name} u_{name} (.clk(clk), .q());\n" for name in behind) + "  rom u_rom")})
    project.descriptor["design"]["sources"] += [f"src/{name}.v" for name in behind]
    tries, cleaned = Counter(), Counter()
    order, vague = start_checks._in_order, start_checks._vague   # noqa: SLF001

    def in_order(*given):
        tries[frozenset({"FAST", "TINY"} & given[4])] += 1
        return order(*given)

    def looked(bare, tool):
        cleaned[bare] += 1
        return vague(bare, tool)

    monkeypatch.setattr(start_checks, "_in_order", in_order)
    monkeypatch.setattr(start_checks, "_vague", looked)
    found = findings(project, projects, files_of(project), "verilator", DESIGN, "small_cpu")
    # Without a name: the quick look at the beginning.
    assert tries == {frozenset(): 1, frozenset({"FAST"}): 1, frozenset({"FAST", "TINY"}): 1}
    assert max(cleaned.values()) == 2   # each file: once for the run, once for all tries
    assert [one.reason.hint.endswith(give("FAST")) for one in found] == [True] * 5 + [False] * 4
    assert [one.reason.hint.endswith(give("TINY", "FAST")) for one in found] == [
        False] * 5 + [True] * 2 + [False] * 2
    assert all(one.reason.hint.endswith(give("FAST", "TINY")) for one in found[7:])


def test_a_left_out_module_that_is_perhaps_not_needed_is_a_warning(cpu) -> None:  # noqa: F811
    project, projects, write = cpu
    write(**{"src/simple_cpu.v": CPU.replace(
        "  rom u_rom", "  generate if (0) begin count u (.clk(clk), .q()); end endgenerate\n"
        "  rom u_rom") + f"`ifdef FAST\n{COUNT}`endif\n"})
    [found] = findings(project, projects, files_of(project), "verilator", DESIGN, "small_cpu")
    assert missing([found]) == [(
        "No file on the list has the module count. This part is built only in some cases, so the "
        "run starts all the same. In src/simple_cpu.v the module stands in a part that this run "
        "leaves out.", "src/simple_cpu.v", 9, "warning")]


@pytest.mark.parametrize("text", [
    f"`ifndef COUNT_V\n`define COUNT_V\n{COUNT}`endif\n", f"`ifndef FAST\n{COUNT}`endif\n",
    f"`ifdef OTHER\n`else\n{COUNT}`endif\n",
    f"// synopsys translate_off\nmodule left;\nendmodule\n// synopsys translate_on\n{COUNT}",
    # The name comes from the file with the settings of the design.
    f'`include "config.vh"\n`ifdef FAST\n{COUNT}`endif\n',
    f'`include "config.vh"\n`ifndef SLOW\n{COUNT}`else\nmodule other;\nendmodule\n`endif\n'])
def test_a_condition_around_a_module_that_is_there_keeps_the_quick_look(
        cpu, text, monkeypatch) -> None:  # noqa: F811
    from nanomuckd import start_checks

    project, projects, write = cpu
    write(**{"src/simple_cpu.v": USES.format("count"), "src/part.v": text,
             "src/config.vh": "`ifndef CONFIG\n`define CONFIG\n`define FAST\n`endif\n"})
    project.descriptor["design"]["sources"].append("src/part.v")
    monkeypatch.setattr(start_checks, "read_files", lambda *_: pytest.fail("taken apart"))
    for top in ("", "`ifdef USE_POWER_PINS\n// VPWR\n`endif\n"):   # the top has a condition, too
        write(**{"src/simple_cpu.v": top + USES.format("count")})
        for tool in ("verilator", "icarus", "chip"):
            assert findings(project, projects, files_of(project), tool, DESIGN, "small_cpu") == []


@pytest.mark.parametrize("part,settings", [
    # The name is defined behind the place that asks for it, or taken away before it. Then the
    # settings do not help either, and nothing says so.
    (f"`ifdef FAST\n{COUNT}`endif\n`define FAST\n", True),
    (f'`include "config.vh"\n`undef FAST\n`ifdef FAST\n{COUNT}`endif\n', False),
    (f'`ifdef FAST\n{COUNT}`endif\n`include "config.vh"\n', True),
    (f'`ifdef NEVER\n`include "config.vh"\n`endif\n`ifdef FAST\n{COUNT}`endif\n', True),
])
def test_the_quick_look_reads_the_files_in_their_order(cpu, part, settings) -> None:  # noqa: F811
    project, projects, write = cpu
    write(**{"src/simple_cpu.v": USES.format("count"), "src/config.vh": "`define FAST\n",
             "src/part.v": part})
    project.descriptor["design"]["sources"].append("src/part.v")
    for tool in ("verilator", "icarus", "chip"):
        [found] = findings(project, projects, files_of(project), tool, DESIGN, "small_cpu")
        assert found.reason.severity == "error" and "`ifdef FAST in line" in found.reason.hint
        assert found.reason.hint.endswith(give("FAST")) == settings, tool


def test_a_name_that_another_file_defines_can_leave_a_module_out(cpu) -> None:  # noqa: F811
    project, projects, write = cpu
    write(**{"src/simple_cpu.v": "`define FAST\n" + USES.format("count"),
             "src/part.v": f"`ifndef FAST\n{COUNT}`endif\n"})
    project.descriptor["design"]["sources"].append("src/part.v")
    [found] = findings(project, projects, files_of(project), "icarus", DESIGN, "small_cpu")
    assert missing([found])[0][3] == "error"
    write(**{"src/part.v": f"`ifdef FAST\n{COUNT}`endif\n"})   # and it can bring one in
    assert findings(project, projects, files_of(project), "icarus", DESIGN, "small_cpu") == []


def test_a_module_that_stands_twice_makes_no_run_stop(cpu) -> None:  # noqa: F811
    """Verilator takes the first text, and Icarus says itself that there are two."""
    project, projects, write = cpu
    write(**{"src/simple_cpu.v": CPU + USES[USES.index("module small_cpu"):].format("gone")})
    [found] = simulation(project, projects)
    assert missing([found]) == [(
        "No file on the list has the module gone. Another module, small_cpu, stands twice, and it "
        "depends on it whether this one is needed, so the run starts all the same.",
        "src/simple_cpu.v", 12, "warning")]
    write(**{"src/simple_cpu.v": USES.format("gone") + COUNT + COUNT})   # that one decides nothing
    assert [one[3] for one in missing(simulation(project, projects))] == ["error"]


def test_the_reason_of_a_doubt_is_the_one_that_makes_it(cpu) -> None:  # noqa: F811
    """A module that stands twice elsewhere has nothing to do with a part under a condition."""
    project, projects, write = cpu
    twice = "module helper;\n  {}\nendmodule\nmodule helper;\nendmodule\n"
    some = "This part is built only in some cases"
    named = "Another module, helper, stands twice"
    for body, rest, said in (
            ("generate if (0) begin : g\n  gone u ();\n  end endgenerate\n  helper h ();",
             twice.format("rom r (.a(3'd0), .d());"), some),
            # Only through the one that stands twice.
            ("helper h ();", "module helper;\nendmodule\nmodule helper;\n  inner i ();\n"
             "endmodule\nmodule inner;\n  gone u ();\nendmodule\n", named),
            # Through one that is placed under a condition, beside the one that stands twice.
            ("generate if (0) begin : g\n  inner i ();\n  end endgenerate\n  helper h ();",
             twice.format("rom r (.a(3'd0), .d());")
             + "module inner;\n  gone u ();\nendmodule\n", some)):
        write(**{"src/simple_cpu.v": CPU.replace("  rom u_rom", f"  {body}\n  rom u_rom") + rest})
        [found] = simulation(project, projects)
        assert missing([found])[0][3] == "warning" and said in found.reason.message, body


def test_a_cell_of_a_library_does_not_end_the_quick_look(cpu, monkeypatch) -> None:  # noqa: F811
    from nanomuckd import start_checks

    project, projects, write = cpu
    write(**{"src/simple_cpu.v": USES.format("sky130_fd_sc_hd__buf_1"), "src/none.v": ""})
    monkeypatch.setattr(start_checks, "read_files", lambda *_: pytest.fail("taken apart"))
    for files in (files_of(project), files_of(project, "src/none.v")):
        assert before_start(project, projects, files, "verilator", DESIGN, "small_cpu") is None
    project.descriptor["blocks"] = {"analog_part": {}}
    write(**{"src/simple_cpu.v": USES.format("analog_part")})
    assert before_start(project, projects, files_of(project), "chip", DESIGN, "small_cpu") is None


def test_what_a_tool_finds_by_itself_is_not_missing(cpu) -> None:  # noqa: F811
    """Verilator looks for a file with the name of the module, and a build gets its blocks and the
    models of its settings."""
    project, projects, write = cpu
    write(**{"src/simple_cpu.v": USES.format("count"), "count.v": COUNT})
    assert missing(simulation(project, projects)) == []
    assert len(missing(simulation(project, projects, "icarus"))) == 1
    # A file that is found in this way can bring more modules.
    write(**{"src/simple_cpu.v": USES.format("count").replace(
        "  rom u_rom", "  ticker u_t ();\n  rom u_rom")})
    assert [one[0] for one in missing(simulation(project, projects))] == [
        "No file on the list has the module ticker."]
    write(**{"count.v": COUNT + "module ticker;\nendmodule\n"})
    assert missing(simulation(project, projects)) == []
    (Path(project.root) / "count.v").unlink()
    # The folder of a header is an include folder, too, without standing on the list.
    write(**{"src/simple_cpu.v": '`include "defs.vh"\n' + USES.format("count"),
             "src/defs.vh": "`define WIDTH 8\n", "src/count.v": COUNT})
    assert missing(simulation(project, projects)) == []
    assert before_start(project, projects, files_of(project), "verilator", DESIGN,
                        "small_cpu") is None
    assert len(missing(simulation(project, projects, "icarus"))) == 1
    write(**{"src/simple_cpu.v": USES.format("analog_part")})
    chip = files_of(project), "chip", DESIGN, "small_cpu"
    assert len(missing(findings(project, projects, *chip))) == 1
    project.descriptor["blocks"] = {"analog_part": {}}
    assert missing(findings(project, projects, *chip)) == []
    del project.descriptor["blocks"]
    project.descriptor["target"] = {"kind": "waferspace", "blocks": [{"cell": "analog_part"}]}
    assert missing(findings(project, projects, *chip)) == []
    del project.descriptor["target"]
    project.descriptor["asic"]["overrides"] = {"EXTRA_VERILOG_MODELS": ["models/part.v"]}
    assert missing(findings(project, projects, *chip)) == []


def test_a_module_that_nothing_uses_is_not_looked_through(cpu) -> None:  # noqa: F811
    project, projects, write = cpu
    write(**{"src/simple_cpu.v": CPU + "module left (input a);\n  gone u (.a(a));\nendmodule\n"})
    assert simulation(project, projects) == []


def test_a_proof_says_it_itself(cpu) -> None:  # noqa: F811
    project, projects, write = cpu
    write(**{"src/simple_cpu.v": USES.format("gone")})
    assert findings(project, projects, files_of(project), "proof", PROOF, "small_cpu") == []


def test_problems_lists_a_missing_module_once_with_the_way_out(tmp_path: Path) -> None:
    """The index of the design, the check before a run and the message of a run are one entry."""
    client = TestClient(app)
    made = client.post("/api/v1/projects", json={"parentPath": str(tmp_path), "name": "Lab",
                                                 "template": "counter"}).json()
    root, path = Path(made["root"]), made["descriptorPath"]

    def rows() -> list[dict]:
        body = client.get("/api/v1/projects/overview", params={"descriptorPath": path}).json()
        return [one for one in body["problems"] if "ticker" in one["message"]]

    source = root / "src" / "counter.sv"
    text = source.read_text(encoding="utf-8")
    source.write_text(text.replace("endmodule", "  ticker u (.clk(clk));\nendmodule"),
                      encoding="utf-8")
    [row] = rows()
    assert (row["severity"], row["file"], row["action"]) == ("error", "src/counter.sv", "open.file")
    assert row["hint"].startswith("Compare the name with the one behind")
    (root / "src" / "ticker.v").write_text("module ticker (input clk);\nendmodule\n", "utf-8")
    [row] = rows()
    assert (row["useFile"], row["useFor"]) == ("src/ticker.v", "design")


# ---- an output that is let go and read again


SDA = """module i2c (input clk, output {} sda, output scl);
  reg low, got;
  {}
  assign scl = low ? 1'b0 : 1'bz;
endmodule
"""
READ = "assign sda = low ? 1'b0 : 1'bz;\n  always @(posedge clk) got <= sda;"


def read_back(project, projects) -> list[dict]:
    return [point for point in open_points(project, projects) if "lets it go" in point["message"]]


@pytest.mark.parametrize("kind,body", [
    ("", READ), ("wire", READ), ("reg", READ.replace("assign sda =", "always @* sda =")),
    ("", READ.replace("got <= sda;", "if (sda) got <= 1;")),
    ("", READ.replace("1'bz", "8'bzzzz_zzzz")),
])
def test_an_output_that_is_let_go_and_read_again_has_to_be_inout(cpu, kind, body) -> None:  # noqa: F811
    project, projects, write = cpu
    write(**{"src/i2c.v": SDA.format(kind, body)})
    project.descriptor["design"] = {"top": "i2c", "sources": ["src/i2c.v"], "testbenches": []}
    [point] = read_back(project, projects)
    assert point == {
        "severity": "warning", "file": "src/i2c.v", "line": 1, "action": "open.file",
        "message": "sda is an output, but i2c lets it go (z) and reads it again.",
        "hint": "Declare it as inout. Then the module can read what another chip puts on this "
                "wire."}


@pytest.mark.parametrize("body", [
    "assign sda = low ? 1'b0 : 1'bz;",                                          # never read
    "assign sda = low;\n  always @(posedge clk) got <= sda;",                   # never let go
    READ.replace("got <= sda;", "got <= clk;  // sda"),
    "wire held;\n  pad p (.sda(held));\n  assign sda = low ? 1'b0 : 1'bz;",     # a pin of a part
])
def test_other_outputs_are_no_finding(cpu, body) -> None:  # noqa: F811
    project, projects, write = cpu
    write(**{"src/i2c.v": SDA.format("", body) + "module pad (output sda);\nendmodule\n"})
    project.descriptor["design"] = {"top": "i2c", "sources": ["src/i2c.v"], "testbenches": []}
    assert read_back(project, projects) == []


def test_an_inout_is_right(cpu) -> None:  # noqa: F811
    project, projects, write = cpu
    write(**{"src/i2c.v": SDA.format("", READ).replace("output  sda", "inout sda")})
    project.descriptor["design"] = {"top": "i2c", "sources": ["src/i2c.v"], "testbenches": []}
    assert read_back(project, projects) == []


# ---- a signal that two "assign" set


M = """module m (input clk, input s, input [3:0] a, output [3:0] q);
{}
endmodule
"""


def two_values(project, projects, write, body) -> list[dict]:
    write(**{"rtl/m.v": M.format(body) + "module pad (input a, output y);\nendmodule\n"
             "module n (output q);\n  assign q = 0;\nendmodule\n"})
    project.descriptor["design"] = {"top": "m", "sources": ["rtl/m.v"], "testbenches": []}
    return [point for point in open_points(project, projects)
            if "assign lines" in point["message"]]


def test_a_signal_with_two_assigns_is_said_because_no_simulator_does(cpu) -> None:  # noqa: F811
    project, projects, write = cpu
    [point] = two_values(project, projects, write, "  assign q = a;\n  assign q = 4'd3;")
    assert point == {
        "severity": "warning", "file": "rtl/m.v", "line": 3, "action": "open.file",
        "message": "q gets its value from 2 assign lines in m: lines 2 and 3. Where the values "
                   "differ, q has no clear value: Icarus shows x, and Verilator, which knows only "
                   "0 and 1, shows no x.",
        "hint": "Keep one of them. To choose between two values, write one line, for example "
                "assign q = choose ? a : b;"}
    [point] = two_values(project, projects, write, "`ifndef FAST\n  wire w = a[0];\n`endif\n"
                         "  assign #1 q = a, w2 = 0;\n  always @(posedge clk) begin end\n"
                         "  assign q = {4{w}};\n  assign q = ~a;")
    assert point["line"] == 8 and "3 assign lines in m: lines 5, 7 and 8." in point["message"]
    # The ? of a choice behind a number is no z.
    for one in ("a==4'd1?4'd2:4'd0", "a == 4'sd1?a:4'd0", "a==1?'d1:'d0"):
        [point] = two_values(project, projects, write,
                             f"  assign q = {one};\n  assign q = ~a;")
        assert "lines 2 and 3." in point["message"], one


@pytest.mark.parametrize("body", [
    "assign q = s ? a : 4'bz;\n  assign q = s ? 4'bzzzz : ~a;",               # let go in turn
    "assign q = s ? a : 4'bz_zzz;\n  assign q = clk ? ~a : 4'bzz_zz;",
    "assign q = s ? a : 4'b????;\n  assign q = clk ? ~a : 4'b????;",         # ? is z, too
    "assign q = s ? a : 4'dz;\n  assign q = clk ? ~a : 4'd?;",
    "assign q = 4'bzz00;\n  assign q = 4'b11zz;",                             # two bits each
    "`define OFF 4'bz\n  assign q = s ? a : `OFF;\n  assign q = clk ? ~a : `OFF;",
    "`define OFF 4'bz\n  wire [3:0] off = `OFF;\n  assign q = s ? a : off;\n"
    "  assign q = clk ? ~a : off;",
    "wire [3:0] b;\n  assign b = s ? a : 'z;\n  assign q = b;\n  assign q = ~a;",
    "wire y1, y2, w;\n  pad u1 (.a(s), .y(y1));\n  pad u2 (.a(s), .y(y2));\n"
    "  assign w = y1;\n  assign w = y2;",                                     # perhaps pads
    "`ifdef FAST\n  assign q = a;\n`else\n  assign q = ~a;\n`endif",
    "`ifndef FAST\n  assign q = a;\n`endif\n`ifndef SLOW\n  assign q = ~a;\n`endif",
    "generate if (1) assign q = a; else assign q = ~a; endgenerate",
    "generate if (1) begin : x assign q = a; end\n"
    "  if (0) begin : y assign q = ~a; end endgenerate",
    "if (1) begin\n  assign q = a;\n  end else begin\n  assign q = ~a;\n  end",
    "genvar i;\n  for (i = 0; i < 4; i = i + 1) begin : g\n  wire w;\n  assign w = a[i];\n"
    "  assign q[i] = w;\n  end\n  wire w;\n  assign w = s;",
    "assign q[1:0] = a[1:0];\n  assign q[3:2] = 0;",                          # two parts of it
    "wand both;\n  assign both = s;\n  assign both = clk;\n  assign q = a;",  # made for this
    "assign (weak1, weak0) q = 4'd0;\n  assign q = a;",                      # a weak value
    "assign q = a;\n  // assign q = ~a;\n  /* assign q = 0; */",
    "assign q = a;\n  assign q = a;",                                        # never x
    "`define SET(n) \\\n  assign n = a; \\\n  assign n = 0;\n  assign q = a;",
    "reg r;\n  always @* begin\n  assign r = s;\n  assign r = clk;\n  end",
])
def test_two_assigns_that_can_be_right_are_no_finding(cpu, body) -> None:  # noqa: F811
    project, projects, write = cpu
    assert two_values(project, projects, write, "  " + body) == []


def test_no_sample_project_misses_a_module() -> None:
    from nanomuckd.app import projects

    for path in sorted((Path(__file__).parents[2] / "examples").glob("*/*.sbproj")):
        saved = json.loads(path.read_text(encoding="utf-8"))
        if saved.get("design"):
            points = open_points(projects.open(str(path)), projects)
            assert [one["message"] for one in points if "has the module" in one["message"]
                    or "lets it go" in one["message"] or "assign lines" in one["message"]
                    ] == [], path.name
