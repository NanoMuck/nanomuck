"""The blocks of a design as they stand in its text, and what Yosys makes of them without a word.

Yosys makes gates out of each block. For most blocks that is the same as what a simulation does. It
is not the same when a list behind @ is not complete, when one block sets a signal with both = and
<=, or when a function reads a signal that is not its own. Yosys says nothing then, so the parsed
text is looked at here (``read_verilog -dump_ast1``, in ``source.txt``). The rule is turned around:
only the kinds of lines and marks that are known here count for a proof, and each other one is a
doubt.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Iterator
from dataclasses import dataclass, field

from nanomuckd.failures import Reason
from nanomuckd.proof_reason import UNCHECKED, listed

BEGIN, END = "Dumping AST before simplification:", "--- END OF AST DUMP ---"
ROW = re.compile(r"^( *)AST_(\w+) <(.*?):(\d+)\.(\d+)-(\d+)\.(\d+)>(.*)$")
MARK = re.compile(r"^( *)ATTR (\S+):$")
NAME = re.compile(r" str='((?:[^']|'(?! |$))*)'")
# What is the same in a simulation and in the gates that Yosys makes.
KNOWN = set("""module package import interface modport modportmember interfaceport interfaceporttype
    wire memory wiretype typedef enum enum_item struct union struct_item parameter localparam
    defparam paraset genvar range multirange none constant realvalue identifier prefix argument
    cell celltype cellarray primitive assign always initial block assign_eq assign_le
    case cond condx condz default for while repeat genfor genif gencase genblock function task
    fcall tcall posedge negedge edge assert assume cover
    to_bits to_signed to_unsigned selfsz cast_size concat replicate ternary
    bit_not bit_and bit_or bit_xor bit_xnor reduce_and reduce_or reduce_xor reduce_xnor reduce_bool
    shift_left shift_right shift_sleft shift_sright lt le eq ne eqx nex ge gt add sub mul div mod
    pow pos neg logic_and logic_or logic_not""".split())
PLAIN = {
    "live": ("a proof looks at a number of steps, and this rule waits without an end",
             "Say in the rule after how many steps it has to come."),
    "fair": ("a proof looks at a number of steps, and this line waits without an end",
             "Say in the line after how many steps it has to come."),
    "dpi_function": ("a proof cannot look into a function that is written in C",
                     "Leave such a function in the testbench.")}
# Marks (* ... *) that change nothing in a proof, or only make it stricter: those of Yosys, and
# those with which people talk to the tools of a chip or a board.
MARKS = set("""always_comb always_ff always_latch promoted_if full_case parallel_case enum_type reg
    wildcard_port_conns defaultvalue whitebox keep keep_hierarchy dont_touch mem2reg src top
    anyconst anyseq gclk
    ram_style rom_style ramstyle romstyle ram_block rom_block syn_ramstyle syn_romstyle syn_keep
    syn_preserve syn_noprune syn_encoding syn_maxfan syn_useioff syn_global_buffers preserve
    noprune multstyle use_dsp use_dsp48 mark_debug async_reg iob loc package_pin max_fanout
    fsm_encoding shreg_extract srl_style register_balancing equivalent_register_removal
    altera_attribute chip_pin direct_enable useioff io_buffer_type clock_buffer_type buffer_type
    extract_enable extract_reset direct_reset autopipeline_group keep_equivalent_registers
    single_bit_vector defaultnettype""".split())
STEPS = {"posedge", "negedge"}
LOOPS = {"for", "while", "repeat"}
RULES = {"assert", "assume", "cover"}


@dataclass
class Node:
    kind: str
    file: str
    line: int
    spot: str  # "4.3-4.35"
    name: str
    more: str  # what else stands in its row
    parts: list[Node] = field(default_factory=list)
    marks: list[str] = field(default_factory=list)

    @property
    def place(self) -> str:
        return f"{self.file}:{self.spot}"

    def all(self) -> Iterator[Node]:
        yield self
        for part in self.parts:
            yield from part.all()

    def written(self) -> str:
        """The same for two places in the text that mean the same."""
        value = re.search(r"\bbits='(\w*)'", self.more)
        return (f"{self.kind} {self.name} {value[1] if value else ''}"
                f"({','.join(part.written() for part in self.parts)})")


@dataclass
class Block:
    """An ``always`` or ``initial`` block."""

    node: Node
    clocked: bool
    now: set[str]  # what it sets with =
    late: set[str]  # and with <=


@dataclass
class Tree:
    doubts: list[Reason] = field(default_factory=list)
    blocks: dict[str, Block] = field(default_factory=dict)  # by its place
    loops: set[str] = field(default_factory=set)  # the places of names that only count loops
    rules: list[Node] = field(default_factory=list)  # each assert, assume and cover
    memories: set[str] = field(default_factory=set)  # their places
    chosen: dict[tuple[str, str], list[Node]] = field(default_factory=dict)  # see below

    def by_name(self, name: str, place: str) -> bool:
        """Whether each ``name[...]`` in this line ("lamps.sv:4") has only one name in it."""
        return all(node.kind in ("identifier", "constant") and not node.parts
                   for node in self.chosen.get((name, place), [Node("", "", 0, "", "", "")]))


def modules(dump: str) -> list[Node]:
    """The parsed modules in what ``read_verilog -dump_ast1`` wrote."""
    found: list[Node] = []
    above: list[tuple[int, Node]] = []
    inside, mark = False, None
    for row in dump.split("\n"):
        if row in (BEGIN, END):
            inside, mark = row == BEGIN, None
            above.clear()
            continue
        if not inside:
            continue
        if match := MARK.match(row):
            mark = len(match[1])
            owner = next((node for depth, node in reversed(above) if depth < mark), None)
            if owner is not None:
                owner.marks.append(match[2].lstrip("\\"))
            continue
        if not (match := ROW.match(row)):
            continue
        depth = len(match[1])
        if mark is not None and depth > mark:  # the value of a mark
            continue
        mark = None
        named = NAME.search(match[8])
        node = Node(match[2].lower(), match[3], int(match[4]),
                    f"{match[4]}.{match[5]}-{match[6]}.{match[7]}", named[1] if named else "",
                    match[8])
        while above and above[-1][0] >= depth:
            above.pop()
        if above:
            above[-1][1].parts.append(node)
        else:
            found.append(node)
        above.append((depth, node))
    return found


def _doubt(node: Node, why: str, hint: str) -> Reason:
    return Reason(f"Not checked, because {why}.", node.file, node.line, hint=hint,
                  category=UNCHECKED)


def _plain(names: Iterable[str]) -> str:
    return listed(sorted({name.removeprefix("\\") for name in names}))


def _first(name: str) -> str:
    """The signal of which this is a part: ``\\bus.valid`` is a part of ``\\bus``."""
    return name.partition(".")[0]


def _meet(names: set[str], others: set[str]) -> set[str]:
    """The names that both have, also when one has only a part of a signal."""
    return {name for name in names for other in others
            if name == other or name.startswith(f"{other}.") or other.startswith(f"{name}.")}


class _Uses:
    """What a statement reads and sets. A task counts with what it does to other signals."""

    def __init__(self, module: _Module, node: Node):
        self.module = module
        self.reads: dict[tuple[str, str], Node] = {}  # by its name and its place in the signal
        self.now: dict[str, Node] = {}
        self.late: dict[str, Node] = {}
        self.own: set[str] = set()  # declared inside
        self.calls: list[Node] = []
        self.twice: Node | None = None  # one signal two times on the left side
        self._walk(node)

    def _walk(self, node: Node) -> None:
        kind = node.kind
        if kind in ("assign_eq", "assign_le", "assign") and len(node.parts) >= 2:
            self._sets(node.parts[0], self.late if kind == "assign_le" else self.now)
            for part in node.parts[1:]:
                self._walk(part)
        elif kind in ("wire", "memory"):
            self.own.add(node.name)
        elif kind in ("identifier", "prefix"):
            if node.name:
                self.reads.setdefault((node.name, ",".join(
                    part.written() for part in node.parts)), node)
            for part in node.parts:
                self._walk(part)
        elif kind in ("fcall", "tcall") and node.name.startswith(("\\$", "$")):
            loads = node.name.lstrip("\\") in ("$readmemh", "$readmemb")
            for at, part in enumerate(node.parts):
                if loads and at == 1:
                    self._sets(part, self.now)
                elif kind == "fcall":  # a task of the simulator only prints
                    self._walk(part)
        elif kind in ("fcall", "tcall"):
            self.calls.append(node)
            ways = self.module.ways(node.name)
            for at, part in enumerate(node.parts):
                way = ways[at] if at < len(ways) else "input"
                if way != "input":
                    self._sets(part, self.now)
                if way != "output":
                    self._walk(part)
        else:
            for part in node.parts:
                self._walk(part)

    def _sets(self, node: Node, into: dict[str, Node]) -> None:
        targets = [node]
        written = []
        while targets:
            target = targets.pop()
            if target.kind == "concat":
                targets += target.parts
                continue
            if target.name:
                into.setdefault(target.name, target)
                written.append(target.written())
            for part in target.parts:
                self._walk(part)
        if len(set(written)) < len(written):
            self.twice = self.twice or node

    def names(self) -> set[str]:
        return {name for name, _ in self.reads}


class _Module:
    def __init__(self, node: Node):
        self.node = node
        self.bodies = {part.name: part for part in node.all() if part.kind in ("function", "task")}
        constant = {part.name for part in node.all() if part.kind in (
            "parameter", "localparam", "genvar", "enum_item")}
        constant |= {f"\\{name.rpartition('::')[2]}" for name in constant if "::" in name}
        self.constant = constant - {part.name for part in node.all()
                                    if part.kind in ("wire", "memory")}
        self._others: dict[str, tuple[set[str], set[str], set[str]]] = {}

    def ways(self, name: str) -> list[str]:
        """The direction of each argument of a function or a task."""
        body = self.bodies.get(name)
        ports = [] if body is None else [
            (int(match[1]), "output" if " output" in part.more and " input" not in part.more
             else "inout" if " output" in part.more else "input")
            for part in body.parts if part.kind == "wire"
            and (match := re.search(r"\bport=(\d+)", part.more))]
        return [way for _, way in sorted(ports)]

    def others(self, name: str) -> tuple[set[str], set[str], set[str]]:
        """What a function or a task does to signals that are not its own: reads them, sets them
        with =, and with <=."""
        if name not in self._others:
            self._others[name] = (set(), set(), set())  # for one that calls itself
            if name in self.bodies:
                body = self.bodies[name]
                uses = _Uses(self, Node("block", body.file, body.line, body.spot, "", "",
                                        body.parts))
                reads, now, late = uses.names(), {*uses.now}, {*uses.late}
                for call in uses.calls:
                    more = self.others(call.name)
                    reads, now, late = reads | more[0], now | more[1], late | more[2]
                own = uses.own | self.constant | {name}
                self._others[name] = tuple({  # type: ignore[assignment]
                    signal for signal in signals if _first(signal) not in own}
                    for signals in (reads, now, late))
        return self._others[name]


def look(dump: str) -> Tree:
    tree = Tree()
    found = modules(dump)
    if not any(node.kind == "module" for node in found):
        tree.doubts.append(Reason(
            "Not checked, because this check could not read back what the tool made of the text of "
            "the design.", category=UNCHECKED,
            hint="This says nothing about your design. Run the check again."))
        return tree
    for node in found:
        module = _Module(node)
        tree.doubts += _strange(node)
        for reason in (*_blocks(module, tree), *_wires(module)):
            tree.doubts.append(reason)
        tree.loops |= _counters(node)
        tree.rules += [part for part in node.all() if part.kind in RULES]
        tree.memories |= {part.place for part in node.all() if part.kind == "memory"}
        for part in node.all():
            if part.kind == "identifier" and part.parts and len(part.parts[0].parts) == 1:
                tree.chosen.setdefault((part.name, f"{part.file}:{part.line}"), []).append(
                    part.parts[0].parts[0])
    return tree


def _strange(module: Node) -> Iterator[Reason]:
    """The first line and the first mark that are not known here."""
    for node in module.all():
        if node.kind in KNOWN:
            continue
        why, hint = PLAIN.get(node.kind, (
            f"this check does not know what the tool makes of this line ({node.kind})",
            "Write it with plain registers and assign lines."))
        yield _doubt(node, why, hint)
        break
    for node in module.all():
        if mark := next((mark for mark in node.marks if mark.lower() not in MARKS), None):
            yield _doubt(node, f"this check does not know what the mark (* {mark} *) does to the "
                         "design, and a simulation ignores it", "Take this mark out of the design.")
            break


def _blocks(module: _Module, tree: Tree) -> Iterator[Reason]:
    for node in module.node.all():
        if node.kind not in ("always", "initial"):
            continue
        events = [part for part in node.parts if part.kind in STEPS | {"edge"}]
        body = Node("block", node.file, node.line, node.spot, "", "",
                    [part for part in node.parts if part not in events])
        uses = _Uses(module, body)
        extra = [(call, module.others(call.name)) for call in uses.calls]
        now = {*uses.now}.union(*(more[1] for _, more in extra))
        late = {*uses.late}.union(*(more[2] for _, more in extra))
        clocked = any(event.kind in STEPS for event in events)
        tree.blocks[node.place] = Block(node, clocked, {_first(name) for name in now},
                                        {_first(name) for name in late})
        if both := _meet(now, late):
            place = next((uses.now[name] for name in both if name in uses.now), node)
            yield _doubt(place, f"one block sets {_plain(both)} with = and with <=. A simulation "
                         "carries out a line with <= at the end, and the tool takes the lines in "
                         "their order",
                         "Use only <= in a block with a clock, and only = in all other blocks.")
        if uses.twice:
            yield _doubt(uses.twice, "one signal stands two times on the left side of a line",
                         "Write each signal only once there.")
        if node.kind == "initial" or clocked:
            if clocked and any(event.kind == "edge" for event in events):
                yield _doubt(node, "the list behind @ has a signal with posedge or negedge and one "
                             "without", "Use posedge or negedge for each signal in this list, or "
                             "for none.")
            continue
        yield from _wakes(module, node, events, uses, extra, now)


def _wakes(module: _Module, node: Node, events: list[Node], uses: _Uses,
           extra: list[tuple[Node, tuple[set[str], set[str], set[str]]]],
           now: set[str]) -> Iterator[Reason]:
    """A block without a clock works again when a signal behind its @ changes. Yosys makes gates of
    it, as if every signal that it reads stood there."""
    own = module.constant | uses.own | {_first(name) for name in now} | {*module.bodies}
    needs = {key: place for key, place in uses.reads.items() if _first(key[0]) not in own}
    hidden = {name: call for call, more in extra for name in more[0] if _first(name) not in own}
    if events:
        listened = _Uses(module, Node("block", node.file, node.line, node.spot, "", "", [
            part for event in events for part in event.parts if part.kind == "identifier"])).reads
        whole = {name for name, part in listened if not part}
        if "\\$global_clock" in whole:
            return
        missing = {name: place for (name, part), place in needs.items()
                   if (name, part) not in listened and name not in whole
                   and _first(name) not in whole} | {
            name: call for name, call in hidden.items() if _first(name) not in whole}
        if missing:
            heard = _plain(name for name, _ in listened).replace(" and ", " or ")
            heard = heard or "another signal"
            yield _doubt(node, f"this block works only when {heard} changes, but it also uses "
                         f"{_plain(missing)}. A simulation keeps the old value then, and the tool "
                         "does not", "For a register write always @(posedge clk). For a block "
                         "without a clock write always @*.")
        return
    comb = bool({"always_comb", "always_latch"} & {*node.marks})
    if comb:  # it also sees what a function reads, but not what a task reads
        hidden = {name: call for name, call in hidden.items() if call.kind == "tcall"}
    if late := {name: call for name, call in hidden.items()
                if name not in {name for name, _ in needs}}:
        yield _hidden(late)
    elif not comb and not needs and (uses.now or uses.late):
        yield _doubt(node, "this block reads nothing, so always @* never starts it in a simulation",
                     "Write assign for a value that never changes, or always_comb.")


def _hidden(names: dict[str, Node]) -> Reason:
    call = next(iter(names.values()))
    kind = "task" if call.kind == "tcall" else "function"
    return _doubt(call, f"the {kind} {_plain([call.name])} uses {_plain(names)}, and this signal "
                  "is not one of its inputs. A simulation does not start this line again when only "
                  "this signal changes", f"Give the signal to the {kind} as an input.")


def _wires(module: _Module) -> Iterator[Reason]:
    """The lines outside of all blocks: assign, and what goes into another module."""
    def lines(node: Node) -> Iterator[Node]:
        for part in node.parts:
            if part.kind in ("assign", "cell", "primitive", "cellarray"):
                yield part
            elif part.kind in ("genfor", "genif", "gencase", "genblock", "cond", "default"):
                yield from lines(part)

    for line in lines(module.node):
        uses = _Uses(module, line)
        seen = uses.names() | module.constant
        hidden = {name: call for call in uses.calls for name in module.others(call.name)[0]
                  if name not in seen and _first(name) not in seen}
        if hidden:
            yield _hidden(hidden)
        if uses.twice and line.kind == "assign":
            yield _doubt(uses.twice, "one signal stands two times on the left side of a line",
                         "Write each signal only once there.")


def _counters(module: Node) -> set[str]:
    """The places of names that stand only inside of the loops that begin with them. Each loop is
    unrolled, so nobody reads such a name later, also when several blocks use the same one."""
    used: dict[str, bool] = {}

    def walk(node: Node, counting: frozenset[str]) -> None:
        if node.kind == "for" and node.parts and node.parts[0].kind == "assign_eq":
            counting |= {node.parts[0].parts[0].name}
        if node.kind == "identifier":
            used[node.name] = used.get(node.name, True) and node.name in counting
        for part in node.parts:
            walk(part, counting)

    walk(module, frozenset())
    return {part.place for part in module.all()
            if part.kind == "wire" and used.get(part.name) and " port=" not in part.more}


def left_out(tree: Tree, seen: Iterable[str]) -> str | None:
    """``seen``: the places of the rules that came into the design. Yosys says nothing about a rule
    in a module that nobody uses."""
    there = {place.rpartition("-")[0] for places in seen for place in places.split("|")}
    away = [rule for rule in tree.rules if rule.kind != "assume"
            and rule.place.rpartition("-")[0] not in there]
    if not away:
        return None
    file = away[0].file
    places = [f"line {rule.line}" if rule.file == file else f"{rule.file}, line {rule.line}"
              for rule in away]
    rules, them, stand, are = ("This rule", "it", "stands", "is") if len(places) == 1 else (
        "These rules", "them", "stand", "are")
    return (f"{rules} {are} not part of the proof: {file}, {listed(places)}. {rules} {stand} in a "
            f"module that your design does not use, or a generate line leaves {them} out.")
