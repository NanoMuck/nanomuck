"""The cells that Yosys makes of a design, and which of them a proof may judge.

The rule is turned around here too: only a cell that does the same as the text in a simulation, or
that leaves the choice to the solver, is known. Each other one is a doubt. Two things are added to
the design: an address behind the last word of a memory reads any value and writes anywhere or
nowhere, and the one clock of a design with an asynchronous reset ticks so slowly that the reset can
come and go between two edges.
"""

from __future__ import annotations

import re
from collections.abc import Iterator
from dataclasses import dataclass
from typing import Any

from nanomuckd.failures import Reason
from nanomuckd.proof_design import Netlist, number, place
from nanomuckd.proof_reason import UNCHECKED, listed

KNOWN = set("""$not $pos $neg $buf $and $or $xor $xnor $reduce_and $reduce_or $reduce_xor
    $reduce_xnor $reduce_bool $logic_not $logic_and $logic_or $shl $shr $sshl $sshr $shift $shiftx
    $lt $le $eq $ne $eqx $nex $ge $gt $add $sub $mul $div $mod $divfloor $modfloor $pow $mux $pmux
    $dff $adff $dlatch $ff $memrd $memrd_v2 $memwr $memwr_v2 $meminit $meminit_v2
    $check $assert $assume $cover $anyseq $anyconst $initstate
    $print $scopeinfo""".split())  # the last two are what $display writes, and names
SET_AND_RESET = {"$dffsr", "$dffsre", "$sr", "$dlatchsr"}
LOADED = {"$aldff", "$aldffe", "$adlatch"}
FOR_ALL = {"$allconst", "$allseq"}
ASKING = {"$eqx", "$nex"}  # === and !==
# What is behind the end of a memory. ``any`` is a free value, or x in a design that asks for x.
HELP = r"""
module nanomuck_any #(parameter WIDTH = 1) (output [WIDTH-1:0] any);
`ifdef ASKS
  assign any = {WIDTH{1'bx}};
`else
  \$anyseq #(.WIDTH(WIDTH)) chosen (.Y(any));
`endif
endmodule
module nanomuck_read #(parameter FIRST = 0, LAST = 0, ABITS = 1, WIDTH = 1)
                      (input [ABITS-1:0] ADDR, input [WIDTH-1:0] GOT, output [WIDTH-1:0] DATA);
  wire [WIDTH-1:0] any;
  nanomuck_any #(.WIDTH(WIDTH)) free (.any(any));
  assign DATA = ADDR >= FIRST && ADDR <= LAST ? GOT : any;
endmodule
module nanomuck_write #(parameter FIRST = 0, LAST = 0, ABITS = 1, WIDTH = 1)
                       (input [ABITS-1:0] ADDR, input [WIDTH-1:0] ASKED, output [WIDTH-1:0] EN);
  wire any;
  \$anyseq #(.WIDTH(1)) chosen (.Y(any));
  assign EN = (ADDR >= FIRST && ADDR <= LAST) || any === 1'b1 ? ASKED : {WIDTH{1'b0}};
endmodule
module nanomuck_clock #(parameter STEPS = 2, RISES = 1) (output clk);
  (* init = STEPS *) wire [7:0] left;
  wire [7:0] next = left == 0 || left > STEPS ? STEPS - 1 : left - 1;
  \$ff #(.WIDTH(8)) kept (.D(next), .Q(left));
  assign clk = (left == 0) == RISES;
endmodule
"""


def _named(net: Netlist, cell: dict[str, Any]) -> str:
    return next((net.names[bit].partition("[")[0] for bit in cell["connections"].get("Q", [])
                 if bit in net.names), "a register")


def strange(net: Netlist) -> Iterator[Reason]:
    """The first cell of each kind that a proof cannot judge."""
    told = set()
    for cell in net.cells.values():
        kind = cell["type"]
        silent = kind.startswith("$memwr") and not number(
            cell["parameters"].get("CLK_ENABLE", 1))
        floats = kind in ASKING and "z" in (*cell["connections"]["A"], *cell["connections"]["B"])
        if kind in KNOWN and not silent and not floats or kind in told:
            continue
        told.add(kind)
        file, line = place(cell)
        if silent:
            why = f"the memory {_memory(cell)} is written in a block without a clock"
            hint = "Write a memory only in a block with a clock: always @(posedge clk)."
        elif floats:
            why = "this line asks for z, and the solver knows no z: it takes it as x"
            hint = "Ask for the signal that lets go of the wire, for example if (!on) ..."
        elif kind in LOADED:
            why = (f"{_named(net, cell)} takes a value that can change without its clock. In a "
                   "simulation it takes this value once, when the signal behind @ comes. The gates "
                   "follow it all the time")
            hint = ("In the part for the reset give each register a constant, for example "
                    "q <= 0; and take over all other values at the clock edge.")
        elif kind in SET_AND_RESET:
            why = (f"{_named(net, cell)} has a set and a reset without a clock. When both are on "
                   "and one of them ends, a simulation and the gates do not do the same")
            hint = "Keep only one of them behind @, and do the other one at the clock edge."
        elif kind in FOR_ALL:
            why = f"the solver of this check cannot use {kind}"
            hint = "Use $anyconst or $anyseq, or make it an input."
        elif kind.startswith("$") and not kind.startswith("$paramod"):
            why = f"this check does not know what the tool makes of this line (cell {kind})"
            hint = "Write it with plain registers and assign lines."
        else:
            # With parameters it is $paramod\part\W=8 or $paramod$1f0c\part\W=8.
            name = kind.split("\\")[1] if kind.startswith("$paramod") else kind
            why = (f"nobody knows what the module {name} does. It is a black box: the tool "
                   "leaves out what stands in it, also the rules")
            hint = f"Give the check the file with the contents of {name}, without a blackbox mark."
        yield Reason(f"Not checked, because {why}.", file, line, hint=hint, category=UNCHECKED)


def _memory(cell: dict[str, Any]) -> str:
    return str(cell["parameters"].get("MEMID", "")).removeprefix("\\")


# --- a part of a signal at a place that changes --------------------------------------------------

Range = tuple[int, int]


def _range(net: Netlist, bits: list[Any], signed: bool, deep: int = 0) -> Range:
    """The lowest and the highest number that these bits can be. A sum, a difference or a product
    counts as it is before it would be cut to its bits: -1 stays below 0."""
    if signed:
        while len(bits) > 1 and bits[-1] == bits[-2] and bits[-1] not in ("0", "1"):
            bits = bits[:-1]
    else:
        while len(bits) > 1 and bits[-1] == "0":
            bits = bits[:-1]
    if signed and bits[-1] == "0":
        return _range(net, bits[:-1] or ["0"], False, deep)
    names = {net.maker.get(bit) for bit in bits}
    name = names.pop() if len(names) == 1 and bits[0] not in net.names else None
    if name and deep < 64:
        cell = net.cells[name]
        nets, given = cell["connections"], cell["parameters"]
        if nets.get("Y", [])[:len(bits)] == bits:
            def side(port: str) -> Range:
                return _range(net, nets[port], bool(number(given.get(f"{port}_SIGNED", 0))),
                              deep + 1)

            kind = cell["type"]
            if kind in ("$add", "$sub", "$mul"):
                (a, b), (c, d) = side("A"), side("B")
                if kind == "$add":
                    return a + c, b + d
                if kind == "$sub":
                    return a - d, b - c
                corners = (a * c, a * d, b * c, b * d)
                return min(corners), max(corners)
            if kind == "$mux":
                (a, b), (c, d) = side("A"), side("B")
                return min(a, c), max(b, d)
    low = sum(1 << at for at, bit in enumerate(bits) if bit == "1")
    high = sum(1 << at for at, bit in enumerate(bits) if bit != "0")
    if signed and bits[-1] != "0":
        top = 1 << (len(bits) - 1)
        return low % top - top, high % top if bits[-1] != "1" else high - 2 * top
    return low, high


def low_places(net: Netlist) -> Iterator[Reason]:
    """``o[y -: 2] = v;`` with y = 0 sets o[0] in a simulation. Yosys leaves out the whole part when
    it begins below the first bit."""
    for cell in net.cells.values():
        nets = cell["connections"]
        if cell["type"] != "$shift" or len(nets["A"]) < 2 or not {*nets["A"]} <= {"0", "1"}:
            continue
        turned = net.cells.get(net.maker.get(nets["B"][0], ""))
        known = turned is not None and turned["type"] == "$neg" and (
            turned["connections"]["Y"] == nets["B"])
        if known and _range(net, turned["connections"]["A"], True)[0] >= 0:
            continue
        file, line = place(cell)
        yield Reason(
            "Not checked, because this line sets a part of a signal at a place that changes, and "
            "this place can be below the first bit. A simulation sets the bits that are there, and "
            "the tool leaves out all of them.", file, line, category=UNCHECKED,
            hint="Count the place so that it cannot be below 0, for example o[8 * n +: 8], or set "
                 "each bit in a line of its own.")
        return


# --- behind the last word of a memory ------------------------------------------------------------

@dataclass(frozen=True)
class End:
    name: str
    first: int
    last: int

    @property
    def title(self) -> str:
        size = self.last - self.first + 1
        return f"{self.name} ({size} word{'s' * (size > 1)})"


def goes_past(low: int, high: int, end: End) -> bool:
    """A place between the last word and the next power of two has any value already."""
    size = end.last - end.first + 1
    return low < end.first or high - end.first >= 1 << (size - 1).bit_length()


def ends(net: Netlist, memories: dict[str, dict[str, Any]]) -> dict[str, End]:
    """By their cells: the reads and writes whose address can name more words than there are. Yosys
    leaves out the upper bits of such an address and begins again at the first word."""
    found = {}
    for title, cell in net.cells.items():
        name = _memory(cell)
        if not cell["type"].startswith(("$memrd", "$memwr")) or name not in memories:
            continue
        first, size = (int(memories[name][key]) for key in ("start_offset", "size"))
        end = End(name, first, first + size - 1)
        bits = cell["connections"]["ADDR"]
        if goes_past(sum((bit == "1") << at for at, bit in enumerate(bits)),
                     sum((bit != "0") << at for at, bit in enumerate(bits)), end):
            found[title] = end
    return found


def ends_note(found: dict[str, End]) -> str:
    wide = list(dict.fromkeys(end.title for end in found.values()))
    return (f"An address can go past the last word of {listed(wide)}. In this proof such a read "
            "gives any value, and such a write changes any word or none. A simulation reads x and "
            "writes nothing.")


def with_help(design: str, past: dict[str, End], clock: tuple[str, int, int] | None) -> str:
    """The flat design with the modules of HELP. ``clock``: its name, its edge (1: rising) and the
    steps of the solver from one edge to the next."""
    rows, out, wires, added = design.split("\n"), [], [], []
    end, given = None, {}
    for row in rows:
        if row.startswith("  cell "):
            _, kind, title = row.split()
            end, given = past.get(title), {}
            port, wanted = ("DATA", "read") if kind.startswith("$memrd") else ("EN", "write")
        elif end is not None and row.startswith(("    parameter ", "    connect ")):
            words = row.split(" ", 6)
            given[words[5]] = words[6]
            if words[5] == f"\\{port}" and words[4] == "connect":
                name = f"$nanomuck$past${len(wires)}"
                wires.append((name, ""))
                row = f"    connect \\{port} {name}"
        elif end is not None and row == "  end":
            name, width = wires[-1][0], given["\\WIDTH"]
            wires[-1] = (name, width)
            inner, outer = ("GOT", "DATA") if wanted == "read" else ("EN", "ASKED")
            added += [f"  cell \\nanomuck_{wanted} {name}$end",
                      f"    parameter \\FIRST {end.first}", f"    parameter \\LAST {end.last}",
                      f"    parameter \\ABITS {given[chr(92) + 'ABITS']}",
                      f"    parameter \\WIDTH {width}",
                      f"    connect \\ADDR {given[chr(92) + 'ADDR']}",
                      f"    connect \\{inner} {name}",
                      f"    connect \\{outer} {given[chr(92) + port]}", "  end"]
            end = None
        elif clock and re.fullmatch(rf"  wire input \d+ {re.escape(chr(92) + clock[0])}", row):
            row = row.replace(" input ", " output ")
            added += ["  cell \\nanomuck_clock $nanomuck$clock",
                      f"    parameter \\STEPS {clock[2]}", f"    parameter \\RISES {clock[1]}",
                      f"    connect \\clk \\{clock[0]}", "  end"]
        out.append(row)
    if not added:
        return design
    first = next(at for at, row in enumerate(out) if row.startswith("module "))
    last = next(at for at, row in enumerate(out) if row == "end" and at > first)
    return "\n".join([*out[:first + 1], *(f"  wire width {width} {name}" for name, width in wires),
                      *out[first + 1:last], *added, *out[last:]])
