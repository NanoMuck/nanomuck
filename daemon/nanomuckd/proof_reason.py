"""Why a proof with Yosys did not succeed, in a sentence with its place.

A run without a result ends in one of three ways, and they mean different things for the person who
wrote the rule. ``Job.errorDetails.category`` says which one:

``rule_broken``  the solver found a case that breaks a rule: a fault of the design or of the rule
``not_decided``  the time or the number of steps was not enough: nothing is wrong, nothing is sure
``not_checked``  the tool could not read or handle the design: this says nothing about the design

Only the words are made here: whether a check has passed is decided from the tool's own lines in
``adapters/formal.py`` and ``adapters/digital.py``.
"""

from __future__ import annotations

import re
from collections.abc import Collection
from dataclasses import replace

from nanomuckd import counterexample
from nanomuckd.failures import Reason

BROKEN, UNDECIDED, UNCHECKED = "rule_broken", "not_decided", "not_checked"
SETTINGS = "settings.digitalVerification"
# "src/a.sv:3: ERROR: syntax error"; the words can also stand behind a half line of a table, because
# they come from another output of the tool.
ERROR = re.compile(r"^(?P<before>.*?)(?::(?P<line>\d{1,9}): )?ERROR: (?P<said>.+)$")
PLACE = re.compile(r"(?P<file>[^\s:$]+\.s?vh?):(?P<line>\d{1,9})\b")
NO_CELL = re.compile(r"Failed to import cell (?P<name>\S+) \(type (?P<type>\S+)\) to SAT database")
TWO_STARTS = re.compile(r"Conflicting initialization values for \\?(\S+?)\.?$")
# What the tool says about lines that a beginner can write in another way: where, what, what to do.
IN_WORDS = {
    r"incompatible mix of lookahead and non-lookahead IDs": (
        "the tool cannot read this block: one line sets several signals at once with { } on the "
        "left side, and another line sets one bit of the same signal at a place that changes.",
        "Write one line for each signal: a <= ...; b <= ...; in the place of {a, b} <= ...;"),
    r"Cannot add procedural (?:assertion|assumption|cover\w*) `\\?(?P<name>[^']+)'": (
        "the rule {name} stands in a generate loop, so the same name comes several times.",
        "Take the name and its colon away: assert (...); in the place of {name}: assert (...);"),
    r"unexpected TOK_IMPORT": (
        "the tool reads import only above the module.",
        "Move the line with import above the word module."),
}
NO_RULE = "selection contains 0 elements"
MESSAGE_CHARS = 400


def listed(names: Collection[str], most: int = 6) -> str:
    """"a", "a and b", "a, b and c"; of a long list only the first ones."""
    shown = [*names][:most]
    if len(names) > most:
        shown.append(f"{len(names) - most} more")
    return " and ".join([", ".join(shown[:-1]), shown[-1]] if len(shown) > 1 else shown)


def smaller(has_memory: bool) -> str:
    return "make the design smaller for the proof: " + (
        "fewer words in a memory, or narrower numbers" if has_memory else
        "narrower numbers, or leave a part of it out")


def tool_error(lines: Collection[str], names: Collection[str]) -> Reason | None:
    """What stopped Yosys, with the file and line when it names one."""
    match = next((match for line in lines if (match := ERROR.match(line))), None)
    if match is None:
        return None
    said = match["said"].strip()[:MESSAGE_CHARS]
    file, line = None, None
    if match["line"]:
        # A name with a space is one of the files of the run; else the last word is the name.
        file = next((name for name in sorted(names, key=len, reverse=True)
                     if match["before"].endswith(name)), (match["before"].split() or [""])[-1])
        file, line = file or None, int(match["line"])
    elif place := PLACE.search(said):
        file, line = place["file"], int(place["line"])
    if twice := TWO_STARTS.search(said):
        return Reason(f"Not checked, because the design gives {twice[1]} two different start "
                      "values. Keep only one of them.", file, line, category=UNCHECKED)
    for text, (why, what) in IN_WORDS.items():
        if hit := re.search(text, said):
            name = hit.groupdict().get("name") or ""
            return Reason(f"Not checked, because {why.replace('{name}', name)}", file, line,
                          category=UNCHECKED, hint=what.replace("{name}", name))
    hint = ("Nothing is known about your design yet. Correct what the tool names, then run the "
            "check again.")
    if cell := NO_CELL.search(said):
        said = f"its solver cannot calculate with {cell['name']} (type {cell['type']})."
        hint = ("This is a limit of the tool and no fault of your design. Leave this part out of "
                "the check, or describe it with plain registers.")
    elif "syntax error" in said:
        hint = None  # the line itself says more (failures.with_syntax_hint)
    return Reason(f"Not checked, because the tool stopped: {said}", file, line, hint=hint,
                  category=UNCHECKED)


def of_equivalence(lines: Collection[str], names: Collection[str]) -> Reason | None:
    if match := re.search(r"Found (\d+) unproven \$equiv", "\n".join(lines)):
        count = int(match[1])
        return Reason(
            f"Not proven equal: {count} compared signal{'s' if count > 1 else ''} can differ or "
            "could not be decided. The lines with 'Unproven' in the log name them.")
    return tool_error(lines, names)


def of_formal(lines: Collection[str], names: Collection[str], *, top: str, depth: int, held: int,
              induction: bool, found: list[counterexample.Rule], wave: str,
              late: str | None = None, has_memory: bool = False) -> Reason:
    """``held``: for so many steps the solver has proven the rules. ``found``: the rules, and
    ``wave`` the counterexample as the run wrote it. ``late``: why the run was stopped before its
    end."""
    log = re.sub(r"ERROR: .*\n?", "", "\n".join(lines))
    stopped = tool_error(lines, names)
    if re.search(r"SAT proof finished - model found: FAIL!|model found for base case: FAIL!", log):
        return _broken(found, wave)
    if late or "SAT solver: TIMEOUT!" in log:
        return undecided(depth, held, late or "the time was over", induction, has_memory)
    if stopped and "proof did fail" in stopped.message:
        if not induction:
            return _broken(found, wave)
        return Reason(
            f"Not proven for all time: induction over {_steps(depth)} is not enough. No broken "
            f"case was found{f', and the rules hold for {_steps(held)}' if held else ''}.",
            hint="Allow more clock steps, or add a rule that says which values the registers can "
                 "have.", action=SETTINGS, category=UNDECIDED)
    if stopped and NO_RULE in stopped.message:
        return Reason(f"{top} has no rule, so nothing was checked. Write one with assert.",
                      action=SETTINGS, category=UNCHECKED)
    if stopped:
        return stopped
    if held:
        return undecided(depth, held, "the tool ended without an answer", induction, has_memory)
    return Reason("Not checked, because the tool ended without an answer.",
                  hint="This says nothing about your design. Run the check again. If it ends the "
                       f"same way, {smaller(has_memory)}.", category=UNCHECKED)


def no_case(assumed: list[counterexample.Rule]) -> Reason:
    """Rules that nothing can break, because the assumptions allow no case at all."""
    first = next((rule for rule in assumed if rule.file and rule.line), None)
    others = counterexample.places(assumed, first.file)[1:] if first else []
    more = f" Look at {', '.join(others)} too." if others else ""
    return Reason("Not checked, because the assumptions exclude every case. Make the assume lines "
                  f"weaker.{more}", first and first.file, first and first.line,
                  category=UNCHECKED)


def clock_stops(clocks: list[str], steps: int, assumed: list[counterexample.Rule]) -> Reason:
    """The assumptions allow a case, but only one in which these clocks stand still."""
    first = next((rule for rule in assumed if rule.file and rule.line), None)
    named = f"the clock{'s' * (len(clocks) > 1)} {listed(clocks)}"
    return Reason(f"Not checked, because the assume lines do not let {named} tick {steps} "
                  f"time{'s' * (steps != 1)}. They stop it, or they make it slower than the proof "
                  "can follow. Make them weaker.", first and first.file, first and first.line,
                  category=UNCHECKED)


def ends_later(steps: int, assumed: list[counterexample.Rule]) -> Reason:
    """The rules hold only because the assume lines let nothing go on."""
    first = next((rule for rule in assumed if rule.file and rule.line), None)
    return Reason("Not proven for all time, because the assume lines let no case run for "
                  f"{_steps(steps)}. Behind their end nothing can break a rule.",
                  first and first.file, first and first.line, category=UNCHECKED,
                  hint="Make the assume lines weaker, or set the kind of proof to bounded.")


def maybe_ends(steps: int) -> str:
    return (f"It is not known if the assume lines let the design run for {_steps(steps)}: the time "
            "was over. If they stop it, nothing can break a rule behind this point.")


def beside(doubt: Reason) -> str:
    """What a doubt says when a rule is broken: that is the result, and this comes beside it."""
    said = doubt.message.removeprefix("Not checked, because ")
    return f"Look at this too{f' ({doubt.file}, line {doubt.line})' if doubt.line else ''}: {said}"


def maybe_no_case(depth: int) -> Reason:
    return Reason(f"Not decided for {_steps(depth)}: the rules hold, but it is not known if the "
                  "assumptions allow any case.",
                  hint="Take fewer clock steps, or make the assume lines simpler.",
                  action=SETTINGS, category=UNDECIDED)


def too_slow(seconds: int) -> Reason:
    return Reason(f"Not checked, because the design was not read after {seconds // 60} minutes.",
                  hint="This says nothing about your design. To get an answer, "
                       f"{smaller(True)}.",
                  action=SETTINGS, category=UNCHECKED)


def undecided(depth: int, held: int, why: str, induction: bool = False,
              has_memory: bool = False) -> Reason:
    wished = "all time" if induction else _steps(depth)
    if not held:
        return Reason(f"Not decided for {wished}: {why} before anything was proven.",
                      hint="This is no fault of the design. To get an answer, take fewer clock "
                           f"steps, or {smaller(has_memory)}.",
                      action=SETTINGS, category=UNDECIDED)
    kind = "the kind of proof set to bounded and " if induction else ""
    return Reason(f"Not decided for {wished}: {why}. The rules hold for {_steps(held)}.",
                  hint=f"With {kind}{held} as the number of clock steps the proof comes to its "
                       f"end. To prove more, {smaller(has_memory)}.",
                  action=SETTINGS, category=UNDECIDED)


def with_hard_rules(reason: Reason, held: int, hard: list[counterexample.Rule]) -> Reason:
    """``hard``: the rules that multiply or divide. They are the usual cause, so they come first."""
    if not held or not hard:
        return reason
    named = ", ".join(counterexample.places(hard, reason.file))
    one = len(hard) == 1
    return replace(reason, hint=(
        f"With {held} as the number of clock steps the proof comes to its end. To get further, "
        f"leave out {'this rule' if one else 'these rules'} for once: {named}. "
        f"{'It multiplies or divides' if one else 'They multiply or divide'}, and that is the "
        "hardest thing for the solver."))


def set_twice(signals: list[str], design: str) -> Reason:
    """Two parts of the design set one signal. ``design``: as Yosys wrote it, for the place."""
    names = sorted(dict.fromkeys(signals), key=lambda name: name.startswith("$"))
    file, line = counterexample.place(design, names[0])
    if names[0].startswith("$"):  # Yosys sets a signal of its own then, and not that of the design
        match = PLACE.search(names[0])
        return Reason("Not checked, because the tool cannot read a line that has one bit at a "
                      "place that changes inside { } on its left side.",
                      match and match["file"], match and int(match["line"]), category=UNCHECKED,
                      hint="Write one line for each signal: b <= ...; a[y] <= ...; in the place "
                           "of {b, a[y]} <= ...;")
    others = f" The same with: {', '.join(names[1:6])}." if names[1:] else ""
    return Reason(f"Not checked, because two parts of the design set {names[0]}. A proof would "
                  f"look only at the cases in which both agree.{others}", file, line,
                  hint=f"Let only one always block, one assign or one output set {names[0]}.",
                  category=UNCHECKED)


def too_large(memories: Collection[counterexample.Memory], limit: int) -> Reason:
    """The solver keeps every bit of a memory for every step, so this is said before it starts."""
    first = max(memories, key=lambda item: item.bits)
    total = sum(item.bits for item in memories)
    others = f", and all memories together {total:,} bits" if len(memories) > 1 else ""
    return Reason(
        f"Not checked, because there is too much memory for a proof: {first.title} has "
        f"{first.words:,} words of {first.width} bit{'s' if first.width > 1 else ''}, that is "
        f"{first.bits:,} bits{others}. A proof takes at most {limit:,}.", first.file, first.line,
        hint="A case with many entries became this table. Give the case fewer entries for the "
             "proof, or leave the module with the table out of it." if first.is_table else
             "Make the number of words a parameter, and give the memory only a few words in the "
             "proof. The rules are the same for a small memory.", category=UNCHECKED)


def _steps(count: int) -> str:
    return f"{count} step{'' if count == 1 else 's'}"


def _broken(found: list[counterexample.Rule], wave: str) -> Reason:
    look = "Open the counterexample."
    hits = counterexample.broken(found, wave) or (found if len(found) == 1 else [])
    if hits:
        first = hits[0]
        rule = f"The rule {first.name}" if first.name else "This rule"
        others = ", ".join(counterexample.places(hits, first.file)[1:])
        more = f" Also broken: {others}." if others else ""
        return Reason(f"{rule} is broken.{more} {look}", first.file, first.line, category=BROKEN)
    if found:
        one_of = ", ".join(counterexample.places(found, found[0].file))
        return Reason(f"One of these rules is broken: {one_of}. {look}", found[0].file,
                      category=BROKEN)
    return Reason(f"A rule is broken. {look}", category=BROKEN)
