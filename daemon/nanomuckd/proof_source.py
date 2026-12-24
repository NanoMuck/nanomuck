"""What Yosys reads in another way than a simulation, without a word: delays and data files.

``source.txt`` is the source after the preprocessor (``read_verilog -ppdump``): with the included
files and with every macro in place.
"""

from __future__ import annotations

import re
from collections.abc import Iterator
from dataclasses import dataclass

from nanomuckd.failures import Reason
from nanomuckd.proof_reason import UNCHECKED, listed

TOKEN = re.compile(r'"(?:\\.|[^"\\\n])*"|//[^\n]*|/\*.*?\*/|\(\*(?!\s*\))|\*\)'
                   r"|\\\S+|[$`]?[A-Za-z_][\w$]*|\d*\s*'[sS]?[bodhBODH]\s*[0-9a-fA-FxXzZ?_]+|\d[\w.]*"
                   r"|<=|##?|\S", re.DOTALL)
OPENS, CLOSES = {"begin", "fork", "case", "casex", "casez"}, {
    "end", "join", "join_any", "join_none", "endcase"}
# A # behind one of these words is a delay; behind any other name it gives parameters to a module.
TAKES_DELAY = {"assign", "wire", "tri", "tri0", "tri1", "triand", "trior", "wand", "wor", "uwire",
               "logic", "signed", "unsigned", "and", "nand", "or", "nor", "xor", "xnor", "not",
               "buf", "bufif0", "bufif1", "notif0", "notif1"}


# --- delays --------------------------------------------------------------------------------------

@dataclass(frozen=True)
class Token:
    text: str
    file: str | None
    line: int


def _tokens(dump: str) -> list[Token]:
    """The words of the source. ```file_push`` and ```file_pop`` stand where a file begins and
    ends."""
    found, files, begun = [], [], None
    file, line, block = None, 0, []

    def close() -> None:
        text = re.sub(r"@\s*\(\s*\*\s*\)", "@*", "\n".join(block))
        at, number = 0, begun or 0
        for match in TOKEN.finditer(text):
            number += text.count("\n", at, match.start())
            at = match.start()
            if not match[0].startswith(("//", "/*")):
                found.append(Token(match[0], file, number))
        block.clear()

    for row in dump.split("\n"):
        if row.startswith("`file_push "):
            close()
            files.append((file, line))
            file, line, begun = row.partition(" ")[2].strip().strip('"'), 0, 1
        elif row.startswith("`file_pop"):
            close()
            file, line = files.pop() if files else (None, 0)
            begun = line
            continue
        elif file is not None:
            block.append(row)
        line += 1
    return found


class _Blocks:
    """The end of a statement, to know which # stands in which block."""

    def __init__(self, tokens: list[Token]):
        self.words = [token.text for token in tokens]

    def closed(self, at: int) -> int:
        """Behind the bracket that opens at ``at``."""
        depth = 0
        while at < len(self.words):
            depth += self.words[at] in "([{"
            depth -= self.words[at] in ")]}"
            at += 1
            if not depth:
                break
        return at

    def end(self, at: int) -> int:
        """Behind the statement that begins at ``at``."""
        words = self.words
        while at < len(words):
            word = words[at]
            if word in OPENS:
                depth = 0
                while at < len(words):
                    depth += (words[at] in OPENS) - (words[at] in CLOSES)
                    at += 1
                    if not depth:
                        break
                return at
            if word == "if":
                at = self.end(self.closed(at + 1))
                return self.end(at + 1) if words[at:at + 1] == ["else"] else at
            if word in ("for", "while", "repeat", "foreach", "wait"):
                at = self.closed(at + 1)
            elif word in ("#", "@"):
                at = self.closed(at + 1) if words[at + 1:at + 2] == ["("] else at + 2
            elif word in ("forever", "unique", "unique0", "priority"):
                at += 1
            elif word == "(*" and "*)" in words[at:]:
                at = words.index("*)", at) + 1
            elif words[at + 1:at + 2] == [":"]:
                at += 2
            else:
                break
        while at < len(words) and words[at] != ";":
            at = self.closed(at) if words[at] in ("(", "[", "{") else at + 1
        return at + 1


def delays(dump: str) -> tuple[list[Reason], list[str]]:
    """Yosys leaves out every #. Behind <= in a block with a clock (q <= #1 d) that changes nothing
    in a proof, which looks at whole clock cycles: only a note says it. With any other one a
    simulation can do something else."""
    tokens = _tokens(dump)
    blocks, words = _Blocks(tokens), [token.text for token in tokens]
    inside: dict[int, str] = {}  # what kind of block a # stands in
    at = 0
    while at < len(words):
        word, end = words[at], at + 1
        if word in ("initial", "final", "always", "always_ff", "always_comb", "always_latch"):
            end = blocks.end(at + 1)
            head = words[at + 1:blocks.closed(at + 2)] if words[at + 1:at + 2] == ["@"] else []
            kind = word if word in ("initial", "final") else (
                "clock" if {"posedge", "negedge"} & set(head) else "always")
        elif word == "task":
            end = words.index("endtask", at) if "endtask" in words[at:] else len(words)
            kind = "task"
        if end > at + 1:
            inside.update(dict.fromkeys(
                (place for place in range(at, end) if words[place:place + 1] == ["#"]), kind))
        at = end
    bad, small = [], []
    for place, word in enumerate(words):
        if word != "#":
            continue
        before = words[place - 1] if place else ""
        if place in inside:
            fine = inside[place] == "clock" and before == "<="
        elif before in TAKES_DELAY or before in ("]", ")"):
            fine = False
        else:
            continue
        (small if fine else bad).append(place)

    def written(place: int) -> str:
        end = blocks.closed(place + 1) if words[place + 1:place + 2] == ["("] else place + 2
        return "".join(words[place:end])

    reasons = []
    if bad:
        first = bad[0]
        token = tokens[first]
        start = inside.get(first) in ("initial", "task")
        reasons.append(Reason(
            f"Not checked, because a proof knows no time and leaves out {written(first)}. What "
            "comes before and after it would happen at the same moment.", token.file, token.line,
            category=UNCHECKED, hint=(
                "Leave such lines in the testbench. For a reset at the start make the reset an "
                "input, and write in the proof: initial assume (rst);" if start else
                "Take the delay out of the design. A chip does not have it either.")))
    notes = []
    if small:
        token = tokens[small[0]]
        more = f" and {len(small) - 1} more such delays" if small[1:] else ""
        notes.append(f"The proof leaves out {written(small[0])} in {token.file}, line "
                     f"{token.line}{more}. It looks at whole clock cycles and knows no time.")
    if "specify" in words:
        token = tokens[words.index("specify")]
        notes.append(f"The proof leaves out the times in the specify block in {token.file}, line "
                     f"{token.line}. It looks at whole clock cycles and knows no time.")
    return reasons, notes


def never_read(dump: str) -> list[Reason]:
    """Two words that Yosys reads without a message and then does not carry out."""
    tokens = _tokens(dump)
    found = []
    for at, token in enumerate(tokens):
        following = tokens[at + 1].text if at + 1 < len(tokens) else ""
        if token.text == "bind" and (following[:1] == "\\" or following[:1].isidentifier()):
            found.append(Reason(
                "Not checked, because the tool leaves out the line with bind, and with it all "
                "rules that it brings into the design.", token.file, token.line,
                category=UNCHECKED, hint="Put the module with the rules into the design like any "
                "other part, for example: rules r (clk, n);"))
        elif token.text == "always" and following not in ("@", "@*", "#"):
            found.append(Reason(
                "Not checked, because this block has no @ behind always. A simulation repeats it "
                "without an end, and the tool makes gates of it.", token.file, token.line,
                category=UNCHECKED, hint="Write always @(posedge clk) for a register, or "
                "always @* for logic without a clock."))
    return found


def crashed(texts: dict[str, str]) -> Reason | None:
    """Yosys 0.62 falls over while it reads a memory that is called like its module."""
    for file, text in texts.items():
        text = re.sub(r"//[^\n]*|/\*.*?\*/", lambda gone: "\n" * gone[0].count("\n"), text,
                      flags=re.DOTALL)
        for module in re.finditer(r"\bmodule\s+(?:automatic\s+)?(\w+)", text):
            end = text.find("endmodule", module.end())
            memory = re.search(rf"\b(?:reg|logic|bit)\b[^;()]*?(?<![\w$.]){module[1]}\s*\[",
                               text[module.end():end if end >= 0 else None])
            if memory:
                line = text.count("\n", 0, module.end() + memory.end()) + 1
                return Reason(
                    f"Not checked, because the memory {module[1]} has the same name as its module, "
                    "and the tool breaks off there.", file, line, category=UNCHECKED,
                    hint=f"Give the memory another name, for example {module[1]}_words.")
    return None


# --- data files ----------------------------------------------------------------------------------

DIGITS = {"h": (4, re.compile(r"[0-9a-fxz?_]+")), "b": (1, re.compile(r"[01xz?_]+"))}
LOADS = {"$readmemh", "$readmemb"}
STORE = re.compile(r"^  memory (?:width (?P<width>\d+) )?size (?P<size>\d+)"
                   r"(?: offset (?P<offset>\d+))? (?P<name>\S+)$")
SOURCE = re.compile(r'attribute \\src "([^"|]+?):(\d+)\.(\d+)-')
NUMBER = re.compile(r"(?:(\d+)')?(\S+)")
Words = dict[int, str]


def opened(made: str) -> list[str]:
    """The files that Yosys has read, from what ``yosys -E`` wrote."""
    names = re.split(r"(?<!\\)\s+", made.partition(":")[2])
    return [name.replace("\\ ", " ").strip('"') for name in names if name]


def not_seen(name: str) -> Reason:
    return Reason(f"Not checked, because the design reads the file {name}, and this check cannot "
                  "look into it.", category=UNCHECKED,
                  hint="Put the file into the project, and write its name without a folder outside "
                       "of the project.")


@dataclass(frozen=True)
class Store:
    name: str
    width: int
    first: int
    last: int


@dataclass
class Fill:
    """A cell that gives start values to some words of a memory."""

    order: int
    first: int
    words: list[str]
    start: int  # its lines in the design
    end: int
    loads: bool  # it is from a data file
    place: tuple[str, int, int]  # the line in the source, and the place in it


def _words(text: str, kind: str) -> list[int | str] | None:
    """The words of a data file, and a number for each @. None: this is no such file."""
    size, allowed = DIGITS[kind]
    text = re.sub(r"/\*.*?\*/|//[^\n]*", " ", text, flags=re.DOTALL).lower()
    found: list[int | str] = []
    for word in text.split():
        if re.fullmatch(r"@[0-9a-f]+", word):
            found.append(int(word[1:], 16))
        elif allowed.fullmatch(word) and word.strip("_"):
            digits = word.replace("_", "").replace("?", "z")
            found.append("".join(digit * size if digit in "xz" else f"{int(digit, 16):0{size}b}"
                                 for digit in digits))
        else:
            return None
    return found


def _as_wide(bits: str, width: int) -> str:
    return bits.rjust(width, bits[0] if bits[0] in "xz" else "0")[-width:]


def _loaded(words: list[int | str], store: Store, step: int) -> tuple[list[tuple[int, str]], Words,
                                                                     bool]:
    """What Yosys takes from the file, what a simulation takes, and if every place exists. Yosys
    stops as soon as it has set the last word of the memory."""
    at = store.first if step > 0 else store.last
    first, full, done, inside = [], {}, False, True
    for word in words:
        if isinstance(word, int):
            at = word
            inside = inside and store.first <= at <= store.last
            continue
        if store.first <= at <= store.last:
            full[at] = _as_wide(word, store.width)
        if not done:
            first.append((at, _as_wide(word, store.width)))
        at += step
        done = done or (at > store.last if step > 0 else at < store.first)
    return first, full, inside


def _number(written: str, width: int = 32) -> str:
    """The bits of a number as Yosys writes it."""
    match = NUMBER.fullmatch(written)
    if match[1]:
        return match[2].rjust(width, "0")
    return f"{int(match[2]) & 0xffffffff:0{width}b}"[-width:]


def _fills(rows: list[str]) -> dict[str, list[Fill]]:
    found: dict[str, list[Fill]] = {}
    at = 0
    while at < len(rows):
        if not rows[at].startswith("  cell $meminit"):
            at += 1
            continue
        end = rows.index("  end", at)
        given = {parts[1]: parts[2] for row in rows[at + 1:end]
                 if len(parts := row.split(None, 2)) == 3 and parts[0] in ("parameter", "connect")}
        width, count = int(given["\\WIDTH"]), int(given["\\WORDS"])
        # Of a line in an initial block only the place counts here: its value can still be a wire.
        # The table of a case with many entries has no EN: it comes from no file.
        loads = not given.get("\\EN", "$").startswith("$")
        bits = _number(given["\\DATA"], width * count) if loads else ""
        begin = at
        while rows[begin - 1].startswith("  attribute "):
            begin -= 1
        source = SOURCE.search("\n".join(rows[begin:at]))
        found.setdefault(given["\\MEMID"].strip('"').replace("\\\\", "\\"), []).append(Fill(
            int(given["\\PRIORITY"]), int(_number(given["\\ADDR"]), 2) if loads else 0,
            [bits[len(bits) - width * (word + 1):len(bits) - width * word]
             for word in range(count if loads else 0)], begin, end + 1, loads,
            (source[1], int(source[2]), int(source[3])) if source else ("", 0, 0)))
        at = end + 1
    return {name: sorted(cells, key=lambda cell: cell.order) for name, cells in found.items()}


def in_file_order(design: str, files: dict[str, str]) -> tuple[str, list[Reason]]:
    """The design with the start values of its memories as a simulation sets them. ``files``: the
    text of each file that Yosys has read beside the sources. Yosys reads two things in another way.
    It stops at the last word of a memory, so what a file with an @ says behind it is lost. And it
    loads a file before everything else, also when a loop above that line clears the memory."""
    rows, doubts = design.split("\n"), []
    stores = {}
    for match in filter(None, map(STORE.match, rows)):
        first = int(match["offset"] or 0)
        stores[match["name"]] = Store(match["name"], int(match["width"] or 1), first,
                                      first + int(match["size"]) - 1)
    fills, instead = _fills(rows), {}
    for name, text in files.items():
        read = [words for kind in DIGITS if (words := _words(text, kind)) is not None]
        if "@" not in text or not read:
            continue
        used = outside = False
        for store in stores.values():
            hit = _find(store, fills.get(store.name, []), read)
            if hit is None:
                continue
            cells, full, inside = hit
            used, outside = True, outside or not inside
            if full is not None:
                instead |= {cell.start: {} for cell in cells} | {cells[0].start: full}
        if not used or outside:
            doubts.append(Reason(
                f"Not checked, because {name} "
                + ("names a word that the memory does not have." if outside else
                   "names its words in an order (@) that the tool reads in another way."),
                name, category=UNCHECKED, hint="Write the words in the file from the first one to "
                "the last one, each word once."))
    orders = {}
    for name, cells in fills.items():
        order = _in_source_order(cells)
        if order is None:
            plain = name.removeprefix("\\")
            doubts.append(Reason(
                f"Not checked, because the memory {plain} gets its start values from a data file "
                "and from other lines in an order that the tool cannot follow.",
                cells[0].place[0] or None, cells[0].place[1] or None, category=UNCHECKED,
                hint="Set the words first, and load the file in a line below."))
        elif order != cells:
            orders |= {cell.start: number for number, cell in enumerate(order, 1)}
    if not instead and not orders:
        return design, doubts
    of_cell = {cell.start: (stores[name], cell) for name, cells in fills.items() for cell in cells
               if name in stores}
    out, at = [], 0
    while at < len(rows):
        if at not in of_cell:
            out.append(rows[at])
            at += 1
            continue
        store, cell = of_cell[at]
        order = orders.get(at, cell.order)
        if at in instead:
            out += _filled(store, instead[at], order, rows[at])
        else:
            out += [re.sub(r"^(    parameter \\PRIORITY )\d+$", rf"\g<1>{order}", row)
                    for row in rows[at:cell.end]]
        at = cell.end
    return "\n".join(out), doubts


def _find(store: Store, cells: list[Fill],
          read: list[list[int | str]]) -> tuple[list[Fill], Words | None, bool] | None:
    """The cells of this memory that Yosys made from a file, what a simulation loads (None: the
    same), and if every place in the file exists. None: the file is not for this memory."""
    singles = [(cell, cell.first + at, word) for cell in cells if cell.loads
               for at, word in enumerate(cell.words)]
    for words in read:
        for step in (1, -1):
            first, full, inside = _loaded(words, store, step)
            for at in range(len(singles) - len(first) + 1 if first else 0):
                found = singles[at:at + len(first)]
                if [single[1:] for single in found] == first:
                    return (list({id(cell): cell for cell, *_ in found}.values()),
                            None if dict(first) == full else full, inside)
    return None


def _in_source_order(cells: list[Fill]) -> list[Fill] | None:
    """The cells in the order of their lines. Yosys has put what is from a data file first. None:
    a line above the file stands behind one below it, as in a loop."""
    loads, order = [cell for cell in cells if cell.loads], [
        cell for cell in cells if not cell.loads]
    if not order:
        return cells
    for cell in reversed(loads):
        above = [other.place < cell.place for other in order if not other.loads]
        if above != sorted(above, reverse=True) or any(
                other.place[0] != cell.place[0] for other in order):
            return None
        at = next((at for at, other in enumerate(order) if other.place >= cell.place), len(order))
        order.insert(at, cell)
    return order


def _filled(store: Store, full: Words, order: int, source: str) -> Iterator[str]:
    """Cells that set these words."""
    runs: list[list[int]] = []
    for at in sorted(full):
        if runs and runs[-1][-1] == at - 1:
            runs[-1].append(at)
        else:
            runs.append([at])
    name = store.name.replace("\\", "\\\\")
    for run in runs:
        bits = "".join(full[at] for at in reversed(run))
        yield from ([source] if source.startswith("  attribute ") else [])
        yield from (
            f"  cell $meminit_v2 $nanomuck$file${store.name.lstrip(chr(92))}${order}${run[0]}",
            f"    parameter \\WORDS {len(run)}", f'    parameter \\MEMID "{name}"',
            "    parameter \\ABITS 32", f"    parameter \\WIDTH {store.width}",
            f"    parameter \\PRIORITY {order}", f"    connect \\ADDR {run[0]}",
            f"    connect \\DATA {len(bits)}'{bits}",
            f"    connect \\EN {store.width}'{'1' * store.width}", "  end")


def loaded_under_condition(dump: str) -> list[Reason]:
    """Yosys loads a data file even when it stands behind an if that is false at the start. With
    parameters in this if it sees that, with a signal it does not."""
    tokens = _tokens(dump)
    words = [token.text for token in tokens]
    fixed = {name for at, word in enumerate(words)
             if word in ("parameter", "localparam", "genvar") for name in _named(words, at)}
    blocks, found = _Blocks(tokens), []
    for at, word in enumerate(words):
        if word not in ("if", "case", "casez", "casex", "while"):
            continue
        close = blocks.closed(at + 1)
        inside = {name for name in words[at + 2:close - 1] if re.match(r"\\|[A-Za-z_]", name)}
        if not inside - fixed or not LOADS & set(words[close:blocks.end(at)]):
            continue
        place = next(place for place in range(close, len(words)) if words[place] in LOADS)
        found.append(Reason(
            f"Not checked, because the design loads a data file only if {listed(sorted(inside))} "
            "says so. The proof would always load it.", tokens[place].file, tokens[place].line,
            category=UNCHECKED, hint="Use a parameter in this if, or load the file always."))
    return found[:1]


def _named(words: list[str], at: int) -> Iterator[str]:
    """The names that a line with ``parameter`` declares: those before a =, up to the ;."""
    depth = 0
    for place in range(at + 1, len(words) - 1):
        word = words[place]
        depth += (word in "([{") - (word in ")]}")
        if word == ";" or depth < 0:
            return
        if words[place + 1] == "=" and not depth:
            yield word
