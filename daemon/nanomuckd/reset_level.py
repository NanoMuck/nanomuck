"""At which level a reset is on, as the source of a module says it.

A test that holds a circuit at the wrong level lets it work during the "reset" and stops it when the
values are looked at. So the answer is a fact only where the language itself has the level: at the
edge beside the clock, as in ``always @(posedge clk or negedge rst_n)``, when nothing else in the
module says the opposite.

Everything else is a guess, and the test says so. What the branches of an ``if`` on the pin do is a
good hint, but no proof: ``if (!rst_n) mode <= pins; else ready <= 1;`` takes pins in its reset. A
signal that gets a constant in one branch and works in the other one shows where the reset is. When
no signal does, the edge beside the clock is the hint, as long as its block can ask for the pin, by
its name or with a macro, and no other edge says the opposite. Without such an edge, or when two
signals say the opposite, the name decides.
"""

from __future__ import annotations

import re
from bisect import bisect_left

from nanomuckd.design_hierarchy import KEYWORDS, TOKEN, _balanced
from nanomuckd.module_header import Header, Word, _words
from nanomuckd.port_timing import is_reset

EDGES = re.compile(r"\b(pos|neg)edge\s+([A-Za-z_][\w$]*)")
# Names of a reset that works at 0: rst_n, rst_ni, rst_n_pin, rst_b, aresetn, nrst, i_nrst.
LOW_NAME = re.compile(r"_n(?:_|i?$)|_b$|(?:rst|reset|clr|clear|set)n(?:_|i?$)"
                      r"|(?:^|_)n_?(?:rst|reset)", re.I)
# A number that is 0 or 1: 1'b0, 32'd1, '0, 1. Its size stands in front.
NUMBER = r"((?:\d*'(?:[sS]?[bBoOdDhH])?)?)[0_]*([01])"
# What an "if" can ask about a pin alone, all without spaces and brackets.
ASKED = rf"[!~]*(?:{NUMBER}[=!]==?)?[!~]*{{0}}(?:[=!]==?{NUMBER})?"
BLOCKS = {"begin": ({"end"}, {"begin"}), "fork": ({"join", "join_any", "join_none"}, {"fork"}),
          **dict.fromkeys(("case", "casez", "casex"), ({"endcase"}, {"case", "casez", "casex"}))}
LOOPS = {"for", "while", "repeat", "foreach"}
CASES = {"case", "casez", "casex"}
STRING = re.compile(r'"(?:\\.|[^"\\])*"')
ENUM = re.compile(r"\benum\b[^{};]*\{([^{}]*)\}")
FOR = re.compile(r"\bfor\s*\(\s*(?:\w+\s+)*(\w+)\s*=(?:[^()]|\([^()]*\))*\)")   # and its variable
INDEX = r"\[(?:[^\[\]]|\[[^\[\]]*\])*\]"
# A signal at the beginning of a statement, what gives it a value, and this value.
WRITES = re.compile(
    r"(?:(?<=[;:)])|(?<=@\*)|(?<=\bbegin)|(?<=\bend)|(?<=\belse)|(?<=\balways_comb))"
    rf"\s*(?::\s*\w+\s)?\s*(\{{[^{{}}]*\}}|[A-Za-z_][\w$]*(?:\s*\.\s*\w+|\s*{INDEX})*)"
    r"\s*(\+\+|--|<<<?=|>>>?=|[-+*/%&|^]=|<?=(?!=))([^;]*)")
DELAY = re.compile(r"\A\s*#\s*(?:\([^()]*\)|[`\w.$]+)")
# A macro can stand for everything, and $random is no constant.
UNSURE = re.compile(r"`|\$(?!(?:clog2|signed|unsigned|bits)\b)")


def names(written: str, words: set[str] = KEYWORDS) -> list[str]:
    """The names that a piece of the source needs from its module: no word of the language, no
    macro, no $function, nothing of a package and no member of something else."""
    tokens = [match for match in TOKEN.finditer(written) if match.lastgroup != "ws"]
    found = []
    for index, token in enumerate(tokens):
        before = tokens[index - 1][0] if index else ""
        behind = tokens[index + 1][0] if index + 1 < len(tokens) else ""
        beside = written[token.start() - 1:token.start()]   # $clog2, 10ns, 1.5e3
        if token.lastgroup == "id" and token[0] not in words and behind != "::" \
                and before not in {"::", ".", "'"} and beside != "$" and not beside.isalnum():
            found.append(token[0])
    return found


def _on(asked: re.Match[str] | None) -> int | None:
    """The level of the pin at which this is true; None when it is not read here. Between single
    bits every "!", "~" and 0 turns the answer round, wherever the brackets stand. Beside a wide
    number a "~" turns all the bits, so ``~rst == 1`` is never true."""
    if not asked:
        return None
    size, bit, other, last = asked.groups()
    wide = any(one and one != "'" and not one.startswith("1'") or one == ""
               for one in (size, other))
    if wide and "~" in asked[0]:
        return None
    return (1 + asked[0].count("!") + asked[0].count("~") + (bit, last).count("0")) % 2


def _behind(words: list[Word], at: int) -> int:
    """The place behind the statement that begins at ``at``, with its else."""
    while at < len(words):
        word = words[at].text
        if word in {"unique", "unique0", "priority"}:
            at += 1
        elif word in BLOCKS:
            (closes, opens), depth = BLOCKS[word], 0
            for index in range(at, len(words)):
                depth += (words[index].text in opens) - (words[index].text in closes)
                if not depth:
                    named = [one.text for one in words[index + 1:index + 2]] == [":"]
                    return min(index + (3 if named else 1), len(words))   # end : name
            break
        elif word in LOOPS | {"if"} and [one.text for one in words[at + 1:at + 2]] == ["("]:
            end = _behind(words, _balanced(words, at + 1))
            if word != "if" or end >= len(words) or words[end].text != "else":
                return end
            at = end + 1
        else:
            depth = 0
            for index in range(at, len(words)):
                depth += (words[index].text in "([{") - (words[index].text in ")]}")
                if words[index].text == ";" and depth <= 0:
                    return index + 1
            break
    return len(words)


def _signal(written: str) -> str:
    """A signal without spaces and without an index that is no plain number: ``m`` of ``m[i]``. The
    bits and the members that are named stay, because each of them can do something else."""
    return re.sub(INDEX, lambda found: "" if re.search(r"[A-Za-z_`]", found[0]) else found[0],
                  re.sub(r"\s", "", written))


class _Body:
    """The body of a module, and what gives its signals a value."""

    def __init__(self, read: Header) -> None:
        text = re.sub(r"\s+", " ", STRING.sub('""', read.body))   # a long gap costs nothing
        self.constants = {one.name for one in read.parameters} | {*FOR.findall(text)}
        for listed in ENUM.findall(text):
            self.constants.update(names(re.sub(r"=[^,]*", "", listed)))
        self.text = FOR.sub("for ()", text)
        self.words = _words(self.text)
        # Each value: where it stands, the signal that gets it, and whether it can change.
        self.values = [(one.start(1), _signal(one[1]),
                        one[2] not in {"=", "<="} or not self._fixed(one[3]))
                       for one in WRITES.finditer(self.text)]
        self.places = [place for place, _, _ in self.values]

    def _fixed(self, value: str) -> bool:
        value = DELAY.sub("", value)
        return {*names(value)} <= self.constants and not UNSURE.search(value)

    def _asks(self, at: int) -> bool:
        """Whether something there decides what is done: a case, or an "if" that names a signal."""
        words = self.words
        return words[at].text in CASES or [one.text for one in words[at:at + 2]] == [
            "if", "("] and not self._fixed(
                self.text[words[at].end:words[_balanced(words, at + 1) - 1].end])

    def _in(self, start: int, end: int) -> list[tuple[int, str, bool]]:
        if start >= end:
            return []
        first, last = self.words[start].start, self.words[end - 1].end
        return self.values[bisect_left(self.places, first):bisect_left(self.places, last)]

    def gets(self, start: int, end: int) -> tuple[set[str], set[str]]:
        """The signals that get only constants in these words, and those that work there: they get
        a value that can change, or something decides whether they get it."""
        values, at = self._in(start, end), start
        works = {signal for _, signal, moves in values if moves}
        while at < end:
            behind = at + 1
            if self._asks(at):
                behind = min(_behind(self.words, at), end)
                works |= {signal for _, signal, _ in self._in(at, behind)}
            at = behind
        return {signal for _, signal, _ in values} - works, works


def level(name: str, read: Header) -> tuple[int, str]:
    """The level at which a reset is on, and what the test says about it: nothing when the level is
    a fact, else that it is a guess."""
    body, asks = _Body(read), re.compile(ASKED.format(re.escape(name)))
    words, worked = body.words, set[str]()
    sure, hint, said, doubt = set[int](), set[int](), set[int](), set[int]()
    until = front = 0   # the end of a block with the edge; the first word that ``worked`` has not
    for at in range(len(words) - 1):
        if words[at].text in {"always", "always_ff", "always_comb", "always_latch"}:
            worked, front, until = set(), at, 0
            if [one.text for one in words[at + 1:at + 3]] == ["@", "("]:
                events = _balanced(words, at + 2)
                edges = EDGES.findall(body.text[words[at].start:words[events - 1].end])
                mine = {int(way == "pos") for way, pin in edges if pin == name}
                behind = _behind(words, events) if mine else 0
                # A clock stands beside it, and the block reads the pin: else it only starts it.
                beside = any(pin != name and not is_reset(pin) for _, pin in edges)
                if beside and any(one.text == name for one in words[events:behind]):
                    sure, until = sure | mine, behind
                elif beside and any(one.kind == "macro" for one in words[events:behind]):
                    hint |= mine   # the macro can ask for the pin, and nobody sees it
        if (words[at].text, words[at + 1].text) != ("if", "("):
            continue
        then = _balanced(words, at + 1)
        on = _on(asks.fullmatch("".join(one.text for one in words[at + 1:then]
                                        if one.text not in {"(", ")"})))
        if on is None:
            if {*names(body.text[words[at + 1].start:words[then - 1].end])} == {name}:
                doubt |= {0, 1}   # it asks for this pin alone, and nobody knows for which level
            continue
        end = _behind(words, then)
        fixed, works = body.gets(then, end)
        if end < len(words) and words[end].text == "else":
            others, other = body.gets(end + 1, _behind(words, end + 1))
            here = {on for _ in fixed & other} | {1 - on for _ in others & works}
        else:   # the lines in front of it are the other branch
            worked |= body.gets(front, at)[1]
            here, front = {on for _ in fixed & worked}, end
        said |= here
        if at < until:   # with this edge people ask for the level that the edge has
            doubt |= here or {on}
    every = {int(way == "pos") for way, pin in EDGES.findall(body.text) if pin == name}
    if len(sure) == 1 and every | said | doubt == sure:
        return sure.pop(), ""
    if not said and len(sure | hint) == 1 and every == sure | hint:
        said = sure | hint
    named = int(not LOW_NAME.search(name))
    if len(said) != 1 or named in said:
        return named, "guessed"
    return 1 - named, f"guessed: the code says {1 - named}, but the name says {named}"
