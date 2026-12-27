"""The proof of the rules of a design with the SAT solver of Yosys.

``read.ys`` reads the design. Its clocks decide how the proof is made (proof_design.py): with one
clock a step of the solver is one clock edge, with several clocks it is a moment in which every
clock can change or stay. Whatever Yosys leaves out or warns of, and what is not known to be
harmless, makes "Not checked" the best answer (proof_warnings.py). ``check.ys`` gives a free value
to everything that nobody knows, and prepares the rules. The memories are measured here, before
anything is made of them. ``proof.ys`` makes registers out of them, because the solver knows no
memory. ``steps-2.ys`` and the next ones ask if the rules hold for 2 steps, 4, 8 and so on, each
question from the first step on: when the time is over, the last answer says how long they hold.
``reach-1.ys`` and the next ones ask which states can come up at all in so many steps: those of the
cover lines, and the ``if`` around each rule. A rule whose case never came up holds, but nothing was
tested.
"""

from __future__ import annotations

import asyncio
import json
import re
from collections.abc import Awaitable, Callable, Collection
from dataclasses import dataclass, field, replace
from pathlib import Path
from time import monotonic
from typing import Any

from nanomuckd import (
    counterexample,
    proof_blocks,
    proof_cells,
    proof_design,
    proof_files,
    proof_reason,
    proof_source,
    proof_tree,
    proof_warnings,
)
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.counterexample import Memory, Rule
from nanomuckd.failures import Reason, sentence
from nanomuckd.proof_cells import End
from nanomuckd.proof_design import Look, Netlist

READ_SECONDS = 300  # for reading the design
QUESTION_SECONDS = 60  # for one answer of the solver
PROOF_SECONDS = 300  # for the whole proof
REACH_SECONDS = 120  # for all cover lines and conditions together
REACH_QUESTIONS = 40
LATER_STEPS = 32  # so far behind the depth the assumptions have to let a proof for all time run
# Measured with Yosys 0.62: 8,192 bits need 1.4 GB for two steps, 16,384 bits 2.6 GB.
MEMORY_BITS = 16_384
CLAUSES = 8_000_000  # of one question, about 310 bytes each: 2.5 GB
RULE_TEXT = 90
# A product, a quotient or a remainder in a rule: one such rule of a processor kept the solver from
# its answer at step 15, and without it 40 steps took a minute.
HARD = re.compile(r"(?<![(*/])\*(?![)*/])|(?<![*/])/(?![*/])|%")

HOLDS, BROKEN = "SAT proof finished - no model found: SUCCESS!", "- model found: FAIL!"
PROVEN_FOREVER = "Induction step proven: SUCCESS!"
BASE_CASE = re.compile(r"Base case for induction length (\d+) proven")
PROBLEM = re.compile(r"(?:\[(base case|induction step) \d+\] )?Solving problem with \d+ variables "
                     r"and (\d+) clauses")
TOO_LATE = "the time was over"
TOO_LARGE = "the question became too large for the solver"
# proof_design.set_twice finds these itself, also those of which Yosys says nothing. This is for one
# that it does not see: the solver takes only the ways on which all agree.
TWO_DRIVERS = re.compile(r"Warning: (?:multiple conflicting drivers for \S+?\.\\?(?P<one>[^\s:]+)"
                         r"|Driver-driver conflict for \\?(?P<two>\S+) "
                         r"|Drivers conflicting with a constant)")
LOOP = "Warning: found logic loop in module"
RULE_CELLS = ("$check", "$assert", "$assume", "$cover")
# What the solver says for each step and each rule: thousands of lines, all of them in native.log.
ROUTINE = re.compile(r"\s*(?:Import(?:ed)? |Setting up time step |Final constraint equation"
                     r"|<suppressed |\[(?:base case|induction step) \d+\] Solving )")
# The solver knows no memory, so its words become registers. Without -keepdc a word that no file
# fills becomes a value of the tool's choice, and a rule that it breaks counts as proven.
MEMORY_TO_REGISTERS = "memory_map -formal\nopt -keepdc -fast\n"
# An unknown value (x) is a free one. As x it would switch off the rule or the assumption whose
# condition it is. Only a comparison that asks for x itself (=== 1'bx) keeps it, and a memory until
# it is made of registers.
UNKNOWN_IS_FREE = """\
setattr -set xprop_decoder 1 t:$eqx t:$nex t:$mem*
setundef -undriven -anyseq
"""
# These cells give x too, or, when the solver knows no x, a value that nobody has asked for: a place
# behind the end of a vector, a division by zero, and two branches of a unique case at once. In a
# design that asks for x (ASKS) they give x.
FREE_CELLS = "t:$shiftx t:$div t:$mod t:$divfloor t:$modfloor t:$pmux"
# An input that is always 0 can have no bit at all, so each gets one more.
_TWO_INPUTS = r"""
  parameter A_SIGNED = 0, B_SIGNED = 0, A_WIDTH = 1, B_WIDTH = 1, Y_WIDTH = 1;
  input [A_WIDTH-1:0] A; input [B_WIDTH-1:0] B; output [Y_WIDTH-1:0] Y;
  wire [A_WIDTH:0] a = A_WIDTH ? {A_SIGNED ? A[A_WIDTH-1] : 1'b0, A} : 1'b0;
  wire [B_WIDTH:0] b = B_WIDTH ? {B_SIGNED ? B[B_WIDTH-1] : 1'b0, B} : 1'b0;
  wire [Y_WIDTH-1:0] known, any;
`ifdef ASKS
  assign any = {Y_WIDTH{1'bx}};
`else
  \$anyseq #(.WIDTH(Y_WIDTH)) chosen (.Y(any));
`endif"""
FREE_PLACE = rf"""(* techmap_celltype = "$shiftx" *)
module free_place (A, B, Y);{_TWO_INPUTS}
  wire [Y_WIDTH-1:0] inside;
  \$shift #(.A_SIGNED(0), .B_SIGNED(B_SIGNED), .A_WIDTH(A_WIDTH+1), .B_WIDTH(B_WIDTH+1),
            .Y_WIDTH(Y_WIDTH)) found (.A(a), .B(b), .Y(known)),
                              place (.A({{1'b0, {{A_WIDTH{{1'b1}}}}}}), .B(b), .Y(inside));
  assign Y = (known & inside) | (any & ~inside);
endmodule
"""
FREE_DIVISION = rf"""(* techmap_celltype = "$KIND" *)
module free_KIND (A, B, Y);{_TWO_INPUTS}
  \$KIND #(.A_SIGNED(A_SIGNED), .B_SIGNED(B_SIGNED), .A_WIDTH(A_WIDTH+1), .B_WIDTH(B_WIDTH+1),
           .Y_WIDTH(Y_WIDTH)) divided (.A(a), .B(b), .Y(known));
  assign Y = b == 0 ? any : known;
endmodule
"""
FREE_BRANCH = r"""(* techmap_celltype = "$pmux" *)
module free_branch (A, B, S, Y);
  parameter WIDTH = 1, S_WIDTH = 1;
  input [WIDTH-1:0] A; input [WIDTH*S_WIDTH-1:0] B; input [S_WIDTH-1:0] S;
  output [WIDTH-1:0] Y;
  wire [WIDTH-1:0] known, any;
`ifdef ASKS
  assign any = {WIDTH{1'bx}};
`else
  \$anyseq #(.WIDTH(WIDTH)) chosen (.Y(any));
`endif
  \$pmux #(.WIDTH(WIDTH), .S_WIDTH(S_WIDTH)) one (.A(A), .B(B), .S(S), .Y(known));
  wire [S_WIDTH:0] before = {before[S_WIDTH-1:0] | S, 1'b0};
  assign Y = |(before[S_WIDTH-1:0] & S) ? any : known;
endmodule
"""
# In a design that asks for x a value of the solver's own choice could be x too.
CHOICES = "t:$anyseq t:$anyconst"
CHOICE = r"""(* techmap_celltype = "$anyseq $anyconst" *)
module known_choice (Y);
  parameter WIDTH = 1;
  parameter _TECHMAP_CELLTYPE_ = "";
  output [WIDTH-1:0] Y;
  wire [WIDTH-1:0] any;
  generate if (_TECHMAP_CELLTYPE_ == "$anyseq") \$anyseq #(.WIDTH(WIDTH)) chosen (.Y(any));
  else \$anyconst #(.WIDTH(WIDTH)) chosen (.Y(any)); endgenerate
  genvar at;
  generate for (at = 0; at < WIDTH; at = at + 1) begin : each
    assign Y[at] = any[at] === 1'b1;
  end endgenerate
endmodule
"""
FREE = FREE_PLACE + FREE_BRANCH + "".join(
    FREE_DIVISION.replace("KIND", kind) for kind in ("div", "mod", "divfloor", "modfloor"))
# What still gives x, such as gates in a circle, must hide nothing: a rule counts when nobody knows
# if its condition is true, and an assumption ends no way when nobody knows if it holds.
UNKNOWN_COUNTS = r"""(* techmap_celltype = "$assert" *)
module rule_unknown (input A, input EN);
  \$assert _TECHMAP_REPLACE_ (.A(A), .EN(EN !== 1'b0));
endmodule
(* techmap_celltype = "$assume" *)
module assume_unknown (input A, input EN);
  \$assume _TECHMAP_REPLACE_ (.A(A !== 1'b0), .EN(EN === 1'b1));
endmodule
"""
# An induction leaves out a step that looks like an earlier one, and it knows no first step. With a
# register that is 1 only there, the first step looks like no other one.
FIRST_STEP = r"""(* techmap_celltype = "$initstate" *)
module first_step (output Y);
  (* init = 1'b1 *) wire first;
  \$ff #(.WIDTH(1)) _TECHMAP_REPLACE_ (.D(1'b0), .Q(first));
  assign Y = first;
endmodule
"""
# In a question about 8 steps every assumption has to hold for all 8, and a rule that breaks in
# step 5 on a way that an assumption ends in step 6 would count as proven. So the solver may end
# each way: from then on no rule and no assumption counts. The first rule keeps this for all. In a
# design that asks for x the choice itself could be x, and then nobody knows what counts: x is no.
UNTIL_THE_END = r"""(* techmap_celltype = "$assert" *)
module rule_until (input A, input EN);
  wire _TECHMAP_REPLACE_.over;
`ifdef FIRST
  (* init = 1'b0 *) wire before;
  wire now;
  \$anyseq #(.WIDTH(1)) chosen (.Y(now));
  \$ff #(.WIDTH(1)) kept (.D(_TECHMAP_REPLACE_.over), .Q(before));
  assign _TECHMAP_REPLACE_.over = before | (now === 1'b1);
`endif
  \$assert _TECHMAP_REPLACE_ (.A(A), .EN(EN & ~_TECHMAP_REPLACE_.over));
endmodule
(* techmap_celltype = "$assume" *)
module assume_until (input A, input EN);
  wire _TECHMAP_REPLACE_.over;
  \$assume _TECHMAP_REPLACE_ (.A(A), .EN(EN & ~_TECHMAP_REPLACE_.over));
endmodule
"""
# A point is 1 one step after the state of a cover line was there, or the ``if`` around a rule was
# true. An unknown value (x) is no hit, and what an assumption does not surely allow cannot come up.
# Here too the solver may end each way (over), else an assumption about the step behind the last one
# would hide what came up in the last one. An assumption with a clock is judged one step after its
# edge, and it can exclude a state without a clock before this edge: so for a point without a clock
# it counts for one step more (BEFORE). With points of both kinds one answer shows only one kind.
POINTS = r"""`ifdef SPLIT
`define WIRES wire _TECHMAP_REPLACE_.over, _TECHMAP_REPLACE_.before, _TECHMAP_REPLACE_.late;
`ifdef CLOCKED
`define COUNTS (!_TECHMAP_REPLACE_.over && !_TECHMAP_REPLACE_.late)
`define HOLDS !(_TECHMAP_REPLACE_.late ? _TECHMAP_REPLACE_.before : _TECHMAP_REPLACE_.over)
`else
`define COUNTS (!_TECHMAP_REPLACE_.over && _TECHMAP_REPLACE_.late)
`define HOLDS !_TECHMAP_REPLACE_.over
`endif
`elsif ENDS
`define WIRES wire _TECHMAP_REPLACE_.over, _TECHMAP_REPLACE_.before;
`define COUNTS !_TECHMAP_REPLACE_.over
`ifdef BEFORE
`define HOLDS !_TECHMAP_REPLACE_.before
`else
`define HOLDS !_TECHMAP_REPLACE_.over
`endif
`else
`define WIRES
`define COUNTS 1'b1
`define HOLDS 1'b1
`endif
(* techmap_celltype = "$cover" *)
module cover_point (input A, input EN);
  `WIRES
  (* keep *) (* init = 1'b0 *) wire _TECHMAP_REPLACE_.hit;
  \$ff #(.WIDTH(1)) kept (.D(A === 1'b1 && EN === 1'b1 && `COUNTS), .Q(_TECHMAP_REPLACE_.hit));
endmodule
(* techmap_celltype = "$assert" *)
module rule_point (input A, input EN);
  `WIRES
  (* keep *) (* init = 1'b0 *) wire _TECHMAP_REPLACE_.hit;
  \$ff #(.WIDTH(1)) kept (.D(EN === 1'b1 && `COUNTS), .Q(_TECHMAP_REPLACE_.hit));
endmodule
(* techmap_celltype = "$assume" *)
module assume_known (input A, input EN);
  `WIRES
`ifdef FIRST
  (* init = 1'b0 *) wire before;
  wire now;
  \$anyseq #(.WIDTH(1)) chosen (.Y(now));
`ifdef SPLIT
  wire kind;
  \$anyconst #(.WIDTH(1)) chosen_kind (.Y(kind));
  assign _TECHMAP_REPLACE_.late = kind === 1'b1;
`endif
  \$ff #(.WIDTH(1)) kept (.D(_TECHMAP_REPLACE_.over), .Q(before));
  assign _TECHMAP_REPLACE_.before = before, _TECHMAP_REPLACE_.over = before | (now === 1'b1);
`endif
  \$assume _TECHMAP_REPLACE_ (.A(A === 1'b1), .EN(EN !== 1'b0 && `HOLDS));
endmodule
"""


@dataclass
class Outcome:
    report: dict[str, Any]
    reason: Reason | None  # None: proven


@dataclass
class Reached:
    """What can come up within some steps."""

    possible: bool | None = None  # the assumptions allow a case; None: not decided
    seen: set[str] = field(default_factory=set)  # the cells whose point was 1
    settled: bool = False  # the others cannot come up
    stands: list[str] = field(default_factory=list)  # clocks that the assumptions stop
    slow: list[str] = field(default_factory=list)  # and those that they only make slower


@dataclass
class Answer:
    """What the solver said about the rules."""

    code: int
    lines: list[str]
    frames: int = 0  # for so many steps of the solver they hold
    held: int = 0  # and for so many clock edges
    late: str | None = None  # why the solver was stopped before its answer
    proven: bool = False  # for all that was asked

    @property
    def is_broken(self) -> bool:
        return any(BROKEN in line for line in self.lines)


@dataclass
class Proof:
    """One run. ``folder`` is the folder of the run in ``root``."""

    runtime: Any
    root: Path
    folder: Path
    write: Callable[[Path, str], None]
    cancel: asyncio.Event
    on_stage: Callable[[str, list[str] | None], Awaitable[None]]
    on_log: Callable[[str], Awaitable[None]]
    log: list[str] = field(default_factory=list)  # everything that the tools said
    ask: str = "-set-def-inputs -set-assumes"  # without the first one the solver knows no x
    asks_for_x: bool = False
    strict: bool = False  # UNKNOWN_COUNTS
    x_is_left: bool = False  # the design asks for x, or gates in a circle can still give it
    look: Look = field(default_factory=Look)  # the clocks
    net: Netlist = field(init=False)  # and the cells of the design
    outputs: dict[str, set[str]] = field(default_factory=dict)  # of each type of cell
    past: dict[str, End] = field(default_factory=dict)  # what reads and writes behind a memory
    counters: set[str] = field(default_factory=set)  # the places of names that only count loops
    doubts: list[Reason] = field(default_factory=list)  # why it can not be "Proven"

    def _name(self, name: str) -> str:
        return f'"{(self.folder / name).relative_to(self.root).as_posix()}"'

    def _read(self, name: str) -> str:
        path = self.folder / name
        return path.read_text(encoding="utf-8", errors="replace") if path.is_file() else ""

    def _frames(self, steps: int) -> int:
        return self.look.frames(steps)

    def _steps(self, frames: int) -> int:
        return self.look.steps(frames)

    async def _yosys(self, name: str, script: str, seconds: float,
                     heard: Callable[[str], bool] = lambda _line: True,
                     options: tuple[str, ...] = (), quiet: bool = False,
                     at: Callable[[str], str | None] = lambda _line: None
                     ) -> tuple[int, list[str], bool]:
        """Exit code, lines, and whether this run was stopped here: its time was over, or ``heard``
        wanted no more. The solver watches its own time, but not the time to write the question.
        ``at``: where the proof is when the tool says this line."""
        path = self.folder / name
        self.write(path, script)
        command = ["yosys", "-Q", "-T", *options, "-s", path.relative_to(self.root).as_posix()]
        await self.on_stage("formal", command)
        lines: list[str] = []
        stop = asyncio.Event()

        async def capture(line: str) -> None:
            lines.append(line)
            if not quiet and not ROUTINE.match(line):
                await self.on_log(line)
            if here := at(line):
                await self._now(here)
            if not heard(line):
                stop.set()

        async def watch() -> None:
            try:
                await asyncio.wait_for(self.cancel.wait(), seconds)
            except TimeoutError:
                pass
            stop.set()

        watcher = asyncio.create_task(watch())
        try:
            result = await self.runtime.run(command, self.root, capture, stop)
        finally:
            watcher.cancel()
        self.log += [f"$ {' '.join(command)}", *lines]
        return result.returncode, lines, result.cancelled

    async def _now(self, what: str) -> None:
        """Where the proof is. The window shows the last of these lines (ide/proofProgress.ts)."""
        await self.on_log(f"[nanomuck] Now: {what}")

    async def run(self, config: dict[str, Any], read: str,
                  names: Collection[str]) -> Outcome | None:
        """``read``: the command that reads the sources, ``names``. None: somebody cancelled."""
        try:
            return await self._run(config, read, names)
        finally:  # what one step left for the next one; the scripts make it again
            made = [self.folder / name for name in ("cells.txt", "source.txt", "files.txt")]
            for path in (*self.folder.glob("*.il"), *self.folder.glob("reach-*.vcd"), *made):
                path.unlink(missing_ok=True)

    async def _run(self, config: dict[str, Any], read: str,
                   names: Collection[str]) -> Outcome | None:
        top, depth = config["top"], config["depth"]
        induction = config.get("mode", "bounded") == "induction"
        lower = await self._can_lower()
        if self.cancel.is_set():
            return None
        report = {
            "scope": "Temporal induction under declared harness assumptions" if induction else
                     f"Bounded assertions through {depth} clock edges; not an unbounded proof",
            "depth": depth, "mode": "induction" if induction else "bounded",
            "assumptionsSatisfiable": None,
            "assumptions": "The assume lines, and the start values that the design gives its "
                           "registers and memories; a register without one can have any value",
            "severalClocks": bool(config.get("multiclock")),
            "clocks": [], "slowClocks": [], "notes": [],
            "clockModel": "Every clock edge is one step, and nothing takes any time",
        }
        said = {"top": top, "depth": depth, "induction": induction}
        await self._now("reading the design")
        ended = await self._design(read, top, bool(config.get("multiclock")), report)
        if self.cancel.is_set():
            return None
        if ended is not None:
            return await self._unread(report, *ended, names, said)
        twice, design = self._set_twice()
        clock = self.look.alone and (*self.look.alone, self.look.between)
        self.write(self.folder / "read.il", counterexample.for_the_next_script(
            proof_cells.with_help(design, self.past, clock)))
        self.write(self.folder / "free.v", FREE)
        if self.asks_for_x:
            self.write(self.folder / "choice.v", CHOICE)
        asks = " -D ASKS" * self.asks_for_x
        help_ = ""
        if clock or self.past:
            self.write(self.folder / "help.v", proof_cells.HELP)
            help_ = f"read_verilog -icells -sv{asks} {self._name('help.v')}\n"
        # The free values come before any other pass: what makes a design smaller also chooses the
        # unknown ones. A rule in a clocked block can only be lowered when its clock has become
        # logic. What the design prints with $display is nothing for a solver.
        code, lines, stopped = await self._yosys("check.ys", (
            f"read_rtlil {self._name('read.il')}\n"
            f"{help_}"
            # Without this the memories with start values in an initial block cannot be read. It
            # chooses no value.
            "opt_clean\n"
            + self._free()
            + (f"techmap -max_iter 1 -map {self._name('choice.v')} {CHOICES}\n" if asks else "")
            + f"techmap -max_iter 1{asks} -map {self._name('free.v')} {FREE_CELLS}\n"
            f"prep -top {top} -flatten\n"
            f"tee -q -o {self._name('starts.txt')} dump a:init\n"
            f"{'clk2fflogic' if self.look.several or clock else 'async2sync'}\n"
            + ("chformal -lower\n" if lower else "")
            + "delete */t:$print\n"
            f"tee -q -o {self._name('rules.txt')} dump t:$assert t:$assume t:$cover x:*\n"
            f"tee -q -o {self._name('memories.txt')} dump t:$mem*\n"
            "select -assert-min 1 t:$assert\nselect *\n"
            f"write_rtlil {self._name('design.il')}\n"), READ_SECONDS)
        if self.cancel.is_set():
            return None
        memories = self._memories()
        report["memories"] = [
            {"name": item.title, "file": item.file, "line": item.line, "words": item.words,
             "bits": item.bits} for item in memories]
        made = {f"{rule.name}_EN" for rules in self._rules().values() for rule in rules}
        report["startValues"] = [
            item for item in counterexample.starts(self._read("starts.txt"))
            if item["name"] not in made] + [
            {"name": item.name, "file": item.file, "line": item.line}
            for item in memories if item.starts]
        twice += [match["one"] or match["two"] or "a signal" for line in lines
                  if (match := TWO_DRIVERS.search(line))] if not twice else []
        if twice:
            return self._end(report, code, 0, proof_reason.set_twice(twice, design))
        if stopped or code:
            return await self._unread(report, code, lines, stopped, names, said)
        self.doubts += proof_warnings.unknown(lines)
        if sum(item.bits for item in memories) > MEMORY_BITS:
            return self._end(report, code, 0, proof_reason.too_large(memories, MEMORY_BITS))
        if memories:
            await self.on_log("[nanomuck] The solver knows no memory. For the proof each word of "
                              f"{', '.join(item.title for item in memories)} becomes a register.")
        self._hand_over("design.il")
        return await self._prove(report, names, said, bool(memories))

    def _free(self) -> str:
        """A design that asks for an unknown value itself (r === 1'bx) has to get it."""
        return "" if self.asks_for_x else UNKNOWN_IS_FREE

    async def _design(self, read: str, top: str, ticked: bool,
                      report: dict[str, Any]) -> tuple[int, list[str], bool] | None:
        """Reads the design and looks at what it is made of. None: that went well."""
        flat = (f"proc -noopt\nflatten\nwrite_rtlil {self._name('read.il')}\n"
                f"write_json {self._name('cells.txt')}\n")
        words = read.replace("read_verilog ", "read_verilog -ppdump -dump_ast1 -no_dump_ptr ", 1)
        code, lines, stopped = await self._yosys("read.ys", (
            f"{read}\nhierarchy -check -top {top}\nwrite_rtlil {self._name('blocks.il')}\n{flat}"
            f"design -reset\ntee -q -o {self._name('source.txt')} {words}\n"),
            READ_SECONDS, options=("-E", (self.folder / "files.txt").relative_to(
                self.root).as_posix()))
        if self.cancel.is_set() or stopped or code:
            return code, lines, stopped
        self.doubts += proof_warnings.unknown(lines)
        gone = proof_warnings.made_of_registers(lines)
        self._look(top, ticked)
        blocks = self._read("blocks.il")
        if self.look.splits:
            self.write(self.folder / "blocks.il", counterexample.for_the_next_script(
                proof_design.split_rules(blocks)))
            code, lines, stopped = await self._yosys("blocks.ys", (
                f"read_rtlil {self._name('blocks.il')}\n{flat}"), READ_SECONDS)
            if self.cancel.is_set() or stopped or code:
                return code, lines, stopped
            self._look(top, ticked)
        source = self._read("source.txt")
        tree = proof_tree.look(source)
        self.counters = tree.loops
        parts = proof_blocks.modules(blocks, self.outputs)
        late, notes = proof_source.delays(source)
        self.doubts += [
            *self.look.doubts, *late, *proof_source.loaded_under_condition(source),
            *proof_source.never_read(source), *tree.doubts,
            *proof_blocks.of_blocks(parts, tree.blocks, proof_design.latches(lines)),
            *proof_cells.strange(self.net), *proof_cells.low_places(self.net),
            *proof_blocks.races(self.net, proof_design.registers(lines), parts, tree.blocks,
                                tree.loops)]
        still = proof_blocks.kept(parts)
        if gone or tree.memories - still:
            wide = read.replace("read_verilog ", "read_verilog -nomem2reg ", 1)
            # An error here is not one of the design: Yosys has read it above.
            code, more, stopped = await self._yosys("wide.ys", (
                f"{wide}\nhierarchy -check -top {top}\nwrite_rtlil {self._name('wide.il')}\n"),
                READ_SECONDS, quiet=True)
            if self.cancel.is_set() or stopped:
                return code, more, stopped
            if code:
                self.doubts += proof_blocks.nobody_knows_the_end(parts, tree)
            else:
                self.doubts += proof_blocks.past_the_end(
                    proof_blocks.modules(self._read("wide.il"), self.outputs), gone, still)
        if self.past:
            notes.insert(0, proof_cells.ends_note(self.past))
        if away := proof_tree.left_out(tree, [
                cell.get("attributes", {}).get("src", "") for cell in self.net.cells.values()
                if cell["type"] in RULE_CELLS]):
            notes.append(away)
        report.update(severalClocks=self.look.several, clocks=self.look.clocks,
                      notes=[*self.look.notes, *notes])
        if self.look.several:
            report["clockModel"] = ("Every clock ticks at its own time, and nothing takes any time."
                                    " The steps are clock edges; edges of several clocks at one "
                                    "moment are one step")
        for note in report["notes"]:
            await self.on_log(f"[nanomuck] {note}")
        return None

    def _look(self, top: str, ticked: bool) -> None:
        modules = json.loads(self._read("cells.txt"))["modules"]
        module = modules.get(top) or next(iter(modules.values()))
        self.outputs = {cell["type"]: {port for port, way in cell.get("port_directions", {}).items()
                                       if way != "input"} for cell in module["cells"].values()}
        self.net = proof_design.Netlist(module)
        self.look = proof_design.look(module, ticked)
        self.past = proof_cells.ends(self.net, module.get("memories", {}))
        self.asks_for_x = any(cell["type"] in proof_cells.ASKING
                              for cell in self.net.cells.values())

    def _set_twice(self) -> tuple[list[str], str]:
        """The signals that two parts of the design set, and the design for the next script, with
        the contents of the data files as a simulation loads them."""
        files, own = {}, self.folder.relative_to(self.root).as_posix()
        for name in proof_source.opened(self._read("files.txt")):
            if name.startswith(f"{own}/"):
                continue
            try:
                files[name] = (self.root / name).read_text(encoding="utf-8", errors="replace")
            except OSError:
                self.doubts.append(proof_source.not_seen(name))
        design, doubts = proof_source.in_file_order(self._read("read.il"), files)
        self.doubts += doubts
        return proof_design.set_twice(design, self.outputs, self.counters)

    async def _unread(self, report: dict[str, Any], code: int, lines: list[str], stopped: bool,
                      names: Collection[str], said: dict[str, Any]) -> Outcome:
        reason = proof_reason.too_slow(READ_SECONDS) if stopped else None
        if any("terminate called" in line for line in lines):
            reason = proof_source.crashed({
                name: (self.root / name).read_text(encoding="utf-8", errors="replace")
                for name in names if (self.root / name).is_file()})
        reason = reason or await asyncio.to_thread(proof_files.missing, self.root, names, lines)
        return self._end(report, code, 0, reason or proof_reason.of_formal(
            lines, names, **said, held=0, found=self._rules()["assert"], wave=""))

    def _hand_over(self, name: str) -> None:
        self.write(self.folder / name, counterexample.for_the_next_script(self._read(name)))

    async def _can_lower(self) -> bool:
        lines: list[str] = []

        async def capture(line: str) -> None:
            lines.append(line)

        command = ["yosys", "-Q", "-T", "-p", "help chformal"]
        await self.on_stage("capabilities", command)
        result = await self.runtime.run(command, self.root, capture, self.cancel)
        if result.returncode and not result.cancelled:
            raise SimulationFailed("Could not determine Yosys formal capabilities")
        return "-lower" in "\n".join(lines)

    def _memories(self) -> list[Memory]:
        path = self.folder / "memories.txt"
        if not path.is_file():
            return []
        with path.open(encoding="utf-8", errors="replace") as lines:
            return counterexample.memories(lines)

    def _rules(self) -> dict[str, list[Rule]]:
        """The rules, assumptions and cover lines."""
        dump = self._read("rules.txt")
        return {kind: counterexample.rules(dump, kind) for kind in ("assert", "assume", "cover")}

    async def _prove(self, report: dict[str, Any], names: Collection[str], said: dict[str, Any],
                     has_memory: bool) -> Outcome | None:
        depth, induction = said["depth"], said["induction"]
        end = monotonic() + PROOF_SECONDS
        self.write(self.folder / "first.v", FIRST_STEP)
        code, lines, stopped = await self._yosys("proof.ys", (
            f"read_rtlil {self._name('design.il')}\n"
            + (MEMORY_TO_REGISTERS if has_memory else "") + self._free()
            + (f"techmap -map {self._name('first.v')} t:$initstate\n" if induction else "")
            + "dffunmap\nopt_clean\ncheck\n"
            f"tee -q -o {self._name('rules.txt')} dump t:$assert t:$assume t:$cover x:*\n"
            f"write_rtlil {self._name('proof.il')}\n"), PROOF_SECONDS)
        if self.cancel.is_set():
            return None
        found = self._rules()
        self.write(self.folder / "unknown.v", UNKNOWN_COUNTS)
        circle = any(LOOP in line for line in lines)
        self.x_is_left = circle or self.asks_for_x
        if self.asks_for_x:
            self.strict = True
        elif has_memory and not circle:
            self.ask = "-set-assumes"  # with x the question would be three times as large
        else:  # each register begins with any 0 or 1, but not with x
            self.strict, self.ask = True, f"-set-init-def -set-def-formal {self.ask}"
        answer = (Answer(code, lines, late=TOO_LATE if stopped else None) if code or stopped
                  else await self._forever(depth, end - monotonic()) if induction
                  else await self._for_steps(depth, found, end))
        if self.cancel.is_set():
            return None
        proven, held = answer.proven, answer.held
        reason = None if proven else proof_reason.of_formal(
            answer.lines, names, **said, held=held, found=found["assert"],
            wave=self._read("counterexample.vcd"), late=answer.late, has_memory=has_memory)
        self.doubts += proof_warnings.unknown([*lines, *answer.lines])
        for doubt in self.doubts:
            await self.on_log(f"[nanomuck] {sentence(doubt)}")
        if self.doubts and reason and reason.category == proof_reason.BROKEN:
            report["notes"] += [proof_reason.beside(doubt) for doubt in self.doubts]
        elif self.doubts:
            # Also when the solver stopped: a doubt says what to change in the design.
            stopped_by = [reason] if reason and reason.category == proof_reason.UNCHECKED else []
            proven, held, reason = False, 0, self.doubts[0]
            report["notes"] += [proof_reason.beside(doubt)
                                for doubt in (*self.doubts[1:], *stopped_by)]
        # Within the steps that are proven: a broken or an unread design has other things to say.
        steps = depth if proven else held if reason.category == proof_reason.UNDECIDED else 0
        reached = await self._reach(steps, found) if steps else Reached()
        if self.cancel.is_set():
            return None
        report["assumptionsSatisfiable"] = True if (
            reason and reason.category == proof_reason.BROKEN) else reached.possible
        if (reason and reason.category == proof_reason.UNDECIDED and not induction
                and answer.late != TOO_LARGE):
            reason = proof_reason.with_hard_rules(reason, held, [
                rule for rule in found["assert"] if HARD.search(self._text(rule) or "")])
        if reason and reason.category == proof_reason.UNDECIDED:
            reason = replace(reason, message=_so_far(reason.message, held))
        if proven and induction and found["assume"] and reached.possible:
            # An induction is content with a way that ends a few steps behind its last question.
            later = depth + LATER_STEPS
            if (goes_on := await self._possible(later, found["assume"], Reached())) is None:
                report["notes"].append(proof_reason.maybe_ends(later))
            elif not goes_on:
                proven, held, reason = False, 0, proof_reason.ends_later(later, found["assume"])
        if self.cancel.is_set():
            return None
        if steps and reached.possible is False:
            proven, held, reason = False, 0, (
                proof_reason.clock_stops(reached.stands, steps, found["assume"]) if reached.stands
                else proof_reason.no_case(found["assume"]))
        elif proven and reached.possible is None:
            proven, reason = False, proof_reason.maybe_no_case(depth)
        report["slowClocks"] = reached.slow
        self._lists(report, found, reached, steps, proven, reason)
        return Outcome({**report, "exitCode": answer.code,
                        "holdsForSteps": depth if proven else held,
                        "solverSteps": self._frames(depth)},
                       None) if proven else self._end({**report, "solverSteps": (
                           answer.frames if held or reason.category == proof_reason.BROKEN else 0)},
                                                      answer.code, held, reason)

    async def _sat(self, name: str, way: str, seconds: float,
                   heard: Callable[[str], bool], until: str = "",
                   at: Callable[[str], str | None] = lambda _line: None
                   ) -> tuple[int, list[str], bool]:
        """Asks if the rules hold. A counterexample shows the names of the design and what the
        rules are made of."""
        return await self._yosys(f"{name}.ys", (
            f"read_rtlil {self._name('proof.il')}\nchformal -cover -remove\nopt_clean\n"
            "select -set shown t:$assert %x:+[A,EN] t:$assert %d w:* w:$* %d %u\n"
            + (f"techmap -max_iter 1 -map {self._name('unknown.v')} t:$assert t:$assume\n"
               if self.strict else "")
            + f"{until}sat {way} {self.ask} -prove-asserts -verify -timeout {QUESTION_SECONDS} "
            f"-show-ports -show @shown -dump_vcd {self._name('counterexample.vcd')}\n"),
            seconds, heard, at=at)

    async def _forever(self, depth: int, seconds: float) -> Answer:
        """An induction begins at any step, and a register is 0 or 1 there. Only a design that asks
        for x itself could tell the difference, so there it begins with x too. Without x in the
        solver both ways are the same."""
        held, sizes = 0, {}

        def heard(line: str) -> bool:
            nonlocal held
            if match := BASE_CASE.search(line):
                held = int(match[1])
            elif match := PROBLEM.search(line):
                sizes[match[1]] = int(match[2])
            return sum(sizes.values()) <= CLAUSES

        def at(line: str) -> str | None:
            match = BASE_CASE.search(line)
            steps = self._steps(int(match[1])) if match else 0
            return (f"looking for a proof for all time with {steps} of at most {_count(depth)}"
                    if steps else None)

        await self._now(f"looking for a proof for all time with at most {_count(depth)}")
        way = ("-tempinduct" if self.asks_for_x or self.ask == "-set-assumes"
               else "-tempinduct-def")
        code, lines, stopped = await self._sat(
            "forever", f"{way} -maxsteps {self._frames(depth)}", seconds, heard, at=at)
        large = sum(sizes.values()) > CLAUSES
        return Answer(code, lines, held, self._steps(held),
                      TOO_LARGE if large else TOO_LATE if stopped else None,
                      not code and not stopped and any(PROVEN_FOREVER in line for line in lines))

    def _until(self, found: dict[str, list[Rule]]) -> str:
        """Lets the solver end each way (UNTIL_THE_END). Without an assumption there is no need."""
        if not found["assume"]:
            return ""
        self.write(self.folder / "until.v", UNTIL_THE_END)
        first, *others = [rule.cell for rule in found["assert"] + found["assume"]]
        way = f"techmap -max_iter 1 -map {self._name('until.v')}"
        return (f"{way} -D FIRST c:{first}\n{way} t:$assert t:$assume %u c:{first} %d\n"
                + "".join(f"connect -set {cell}.over {first}.over\n" for cell in others))

    async def _for_steps(self, depth: int, found: dict[str, list[Rule]], end: float) -> Answer:
        """Asks about 2 steps of the solver, 4, 8 and so on. One question about all steps is much
        easier for it than one for each. When the rules do not hold, or the time is over, it asks
        about the steps in between: so the counterexample is as short as it can be."""
        until, last = self._until(found), self._frames(depth)
        good, bad, sizes = 1, last + 1, {}  # they hold for good steps, and not (or unknown) for bad
        answer = Answer(0, [])
        while bad - good > 1:
            steps = min(2 * good, last) if bad > last else (good + bad) // 2
            left = end - monotonic()
            if (room := _room(sizes)) <= good or left <= 0:
                if not answer.is_broken:
                    answer = Answer(answer.code, [], late=TOO_LATE if left <= 0 else TOO_LARGE)
                break
            steps = min(steps, room)

            def heard(line: str, steps: int = steps) -> bool:
                if match := PROBLEM.search(line):
                    sizes[steps] = int(match[2])
                return sizes.get(steps, 0) <= CLAUSES

            if asked := self._steps(steps):
                await self._now(f"checking step{f's 1 to {asked}' if asked > 1 else ' 1'} of "
                                f"{depth}")
            code, lines, stopped = await self._sat(
                f"steps-{steps}", f"-seq {steps}", left, heard, until)
            if self.cancel.is_set():
                break
            if not code and not stopped and any(HOLDS in line for line in lines):
                good = steps
                if held := self._steps(steps):
                    await self.on_log(f"[nanomuck] The rules hold for {_count(held)}.")
                continue
            bad, now = steps, Answer(code, lines, late=TOO_LARGE if (
                sizes.get(steps, 0) > CLAUSES) else TOO_LATE if stopped else None)
            if not now.is_broken and not now.late and "TIMEOUT!" not in "\n".join(lines):
                # the tool stopped for another reason
                return replace(now, frames=good, held=self._steps(good))
            if now.is_broken or not answer.is_broken:
                answer = now
            if not answer.is_broken and bad - good <= max(1, good // 8):
                break  # near enough: each of these questions can take a minute
        return replace(answer, frames=good, held=self._steps(good), proven=good == last)

    async def _reach(self, steps: int, found: dict[str, list[Rule]]) -> Reached:
        """Each answer shows one way through the design, and it settles every point on this way."""
        told, end = Reached(), monotonic() + REACH_SECONDS
        await self._now("checking which rules and cover lines come up")
        self.write(self.folder / "points.v", POINTS)
        told.possible = await self._possible(steps, found["assume"], told)
        if not told.possible:
            return told
        left = [point for point in found["assert"] + found["cover"]
                if point.kind == "cover" or point.enable != "1'1"]
        for number in range(1, REACH_QUESTIONS + 1):
            if not left or monotonic() >= end:
                break
            nets = "".join(f" -prove {point.cell}.hit 0 -show {point.cell}.hit" for point in left)
            answer = await self._question(
                f"reach-{number}", self._points(found), self._frames(steps) + 1,
                f"{nets} -dump_vcd {self._name(f'reach-{number}.vcd')}", end - monotonic())
            if self.cancel.is_set() or answer is None:
                break
            if not answer:
                told.settled = True
                break
            seen = counterexample.shown([f"{point.cell}.hit" for point in left],
                                        self._read(f"reach-{number}.vcd"))
            told.seen |= {name.removesuffix(".hit") for name in seen}
            if not seen:
                break
            left = [point for point in left if point.cell not in told.seen]
        return told

    async def _possible(self, steps: int, assumed: list[Rule], told: Reached) -> bool | None:
        """Whether the assumptions allow a case that comes to the last step. With several clocks the
        clocks could stand still in it, and the proof would be about nothing: so one of them has to
        tick at every step, and each of the others at least once."""
        if not assumed:
            return True
        frames = self._frames(steps)
        plain = f"techmap -max_iter 1 -map {self._name('points.v')} t:$assert t:$assume t:$cover\n"
        possible = await self._question("assumptions", plain, frames, " -show-ports",
                                        QUESTION_SECONDS * 2)
        if not possible or not self.look.several:
            return possible
        for number, (clock, edge) in enumerate(self.look.ticking, 1):
            always = "".join(
                f" -set-at {frame} {clock} {edge if frame % self.look.between == 0 else 1 - edge}"
                for frame in range(1, frames + 1))
            once = f" -set-at 1 {clock} {1 - edge} -prove {clock} {1 - edge}"
            for asked, clocks in ((always, told.slow), (once, told.stands)):
                possible = await self._question(f"reach-clock-{number}", plain, frames,
                                                f"{asked} -show-ports", QUESTION_SECONDS * 2)
                if possible is None:
                    return None
                if possible:
                    break
                clocks.append(clock)
        if len(told.slow) == len(self.look.ticking):
            told.stands = told.stands or told.slow
        return not told.stands

    def _points(self, found: dict[str, list[Rule]]) -> str:
        """Makes a point of each rule and cover line (POINTS)."""
        way = f"techmap -max_iter 1 -map {self._name('points.v')}"
        if not found["assume"]:
            return f"{way} t:$assert t:$cover\n"
        assumed, points = [rule.cell for rule in found["assume"]], [
            rule.cell for rule in found["assert"] + found["cover"]]
        clocked = self.look.clocked
        kinds = {cell in clocked for cell in points} if clocked & {*assumed} else {True}
        way += " -D ENDS" + " -D SPLIT" * (len(kinds) == 2)
        first, *others = [*assumed, *points]
        script = ""
        for option, cells in ((" -D FIRST", [first]), ("", others)):
            for has_clock in (True, False):
                named = [f"c:{cell}" for cell in cells if (cell in clocked) == has_clock]
                kind = " -D CLOCKED" * has_clock + " -D BEFORE" * (has_clock and kinds == {False})
                if named:
                    script += f"{way}{option}{kind} {' '.join(named)}\n"
        wires = ("over", "before", "late")[:1 + len(kinds)]
        return script + "".join(f"connect -set {cell}.{wire} {first}.{wire}\n"
                                for cell in others for wire in wires)

    async def _question(self, name: str, script: str, frames: int, asked: str,
                        seconds: float) -> bool | None:
        """Whether the solver finds a case for this. None: no answer. When nothing is unknown any
        more, a question without x finds the same and is three times as small."""
        ask = self.ask if self.x_is_left else "-set-assumes"
        _, lines, _ = await self._yosys(f"{name}.ys", (
            f"read_rtlil {self._name('proof.il')}\n{script}opt_clean\n"
            f"sat -seq {frames} {ask} -timeout {QUESTION_SECONDS}{asked}\n"), seconds)
        answer = re.search(r"SAT (?:proof|solving) finished - (no )?model found", "\n".join(lines))
        return None if answer is None else not answer[1]

    def _lists(self, report: dict[str, Any], found: dict[str, list[Rule]], reached: Reached,
               steps: int, proven: bool, reason: Reason | None) -> None:
        """Every line that the proof is about, with what is known of it."""
        broken = set()
        if reason and reason.category == proof_reason.BROKEN:
            hits = counterexample.broken(found["assert"], self._read("counterexample.vcd"))
            broken = {rule.cell for rule in hits}
        unread = reason is not None and reason.category == proof_reason.UNCHECKED

        def came(rule: Rule) -> bool | None:
            if not steps or not reached.possible:
                return None
            if rule.cell in reached.seen or (rule.kind == "assert" and rule.enable == "1'1"):
                return True
            return False if reached.settled else None

        def line(rule: Rule) -> dict[str, Any]:
            text = self._text(rule)
            if text and len(text) > RULE_TEXT:
                text = f"{text[:RULE_TEXT - 3]}..."
            return {"name": rule.name, "file": rule.file, "line": rule.line, "text": text}

        report["rules"] = [{**line(rule), "tried": came(rule), "result":
                            "proven" if proven else "broken" if rule.cell in broken else
                            "not_checked" if unread else "not_decided"} for rule in found["assert"]]
        report["assumed"] = [line(rule) for rule in found["assume"]]
        asked = steps if reached.possible else None
        said = {True: "reached", False: "not_reached", None: "not_decided"}
        report["covers"] = [{**line(rule), "withinSteps": asked,
                             "result": said[came(rule)] if asked else "not_checked"}
                            for rule in found["cover"]]

    def _text(self, rule: Rule) -> str | None:
        """The rule as it stands in the source, in one line."""
        path = self.root / (rule.file or "")
        if not rule.span or not rule.line or not path.is_file():
            return None
        start, last, end = rule.span
        rows = path.read_bytes().splitlines()[rule.line - 1:last]
        if not rows:
            return None
        rows[-1] = rows[-1][:end - 1]  # Yosys counts an umlaut as two
        rows[0] = rows[0][start - 1:]
        return " ".join(" ".join(row.decode("utf-8", "replace").partition("//")[0]
                                 for row in rows).split())

    def _end(self, report: dict[str, Any], code: int, held: int, reason: Reason) -> Outcome:
        if "rules" not in report:
            self._lists(report, self._rules(), Reached(), 0, False, reason)
        return Outcome({"solverSteps": 0, **report, "exitCode": code, "holdsForSteps": held,
                        "ending": reason.category}, reason)


def _room(sizes: dict[int, int]) -> int:
    """For so many steps the solver has room, judged by the questions before: each step adds about
    the same. The question is written to its end before the solver says how large it is."""
    if not sizes:
        return 2
    *before, last = sorted(sizes)
    step = ((sizes[last] - sizes[before[-1]]) / (last - before[-1]) if before
            else sizes[last] / last)
    return last + int((CLAUSES - sizes[last]) / max(step, 1))


def _so_far(message: str, held: int) -> str:
    """"The rules hold for 4 steps" sounds like a result. This says what is known, and what not."""
    first = "step" if held == 1 else _count(held)
    return message.replace(f"The rules hold for {_count(held)}.",
                           f"No mistake found in the first {first}. Not proven for more.")


def _count(steps: int) -> str:
    return f"{steps} step{'' if steps == 1 else 's'}"
