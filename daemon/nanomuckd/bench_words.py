"""What a test bench says about itself, from the lines that it printed.

A simulator ends with 0 when a test prints FAIL and goes on to its $finish. ``said`` reads those
lines for ``run_verdict``. A wrong red is as bad as a wrong green, so a line that can mean both
gets the answer "unsure", and one that names only a signal called fail or error gets none. A last
line with such a word that nobody can judge is never green (``said``).
Whether a $fatal was reached is never read here: the simulator says that with its exit code.
``can_stop`` answers only whether the test had a way to say so.

This file imports nothing of the service at its top, so that ``run_verdict`` can use it.
"""

from __future__ import annotations

import hashlib
import re
from collections.abc import Collection, Iterable
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any

LINES_KEPT = 5000            # jobs/manager.py keeps only the last ones of a log
REPEATED = "[nanomuck] The test printed a long log."     # the compiler's lines stand below it
_CLOSE = r"\s*(?:$|[.,;:!)(\-])"
_WORDS = re.compile(r"pass|fail|err|ok|succe|mismatch|wrong|bad|correct|match|right|good|fine"
                    r"|time-?d?\s?-?out|unexpected|0\s+(?:test|check|case|vector|compar)", re.I)
_COLOUR = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]")
_CLOCK = r"(?:(?:sim\s*)?(?:time|t)\s*[=:]?\s*)?@?\s*\d[\d.]*\s*(?:[fpnum]?s)?"
_STAMP = re.compile(
    rf"^(?:[\[(]\s*{_CLOCK}\s*[\])]\s*:?|{_CLOCK}\s*:(?=\s)|@?\d[\d.]*\s*[fpnum]?s\b\s*[,\-]?"
    r"|@?\d+\s+(?-i:(?=(?:ERROR|FAIL|FAILED|PASS|PASSED)\b\s*[:\-(A-Za-z]))"
    r"(?!\w+\s+(?:of|out|in|and|tests?|checks?|cases?|vectors?)\b))\s*", re.I)
# What Icarus says of an $error or a failed assert. It goes on, where Verilator stops with an error.
_ICARUS = re.compile(r"^ERROR: (?:[A-Za-z]:)?[^:]*\.[A-Za-z0-9]{1,8}:\d{1,9}:")

# How the simulators end by themselves, as adapters/verilator.py knows it: no word of the test.
_CLOSING = re.compile(r"\s*(?:- \S+:\d+: Verilog \$finish|- S i m u l a t i o n|- Verilator:"
                      r"|(?:\S+:\d+: )?\$finish called|\Z)")

_BAD = r"(?:errors?|errs?|failures?|failed|fails?|mismatch(?:es)?|wrong|bad)"
_KIND = r"(?:tests?|checks?|cases?|vectors?|assertions?|comparisons?|compares?)"
_KINDS = r"(?:tests|checks|cases|vectors|assertions|comparisons|compares)"
_TEST = rf"(?:{_KIND}|test\s?bench|bench|tb|simulation|suite|verification)"
_UNLESS = (r"(?:not|never|no|none|cannot|can't|didn't|must|should|will|would|could|may|if|when"
           r"|whether|until|unless|before|without|to|expect(?:s|ed)?|wants?)")
_SOLVED = re.compile(r"\s+(?:\w+\s+)?(?:corrected|injected|inserted|forced|fixed|repaired|expected"
                     r"|on purpose)\b", re.I)
_AS_PLANNED = re.compile(r"\b(?:as (?:expected|planned|intended|wanted)|on purpose|intended"
                         r"|intentional|injected)\b|\(expected\)", re.I)
_SIGNAL = (r"(?:flags?|signals?|pins?|leds?|bits?|wires?|ports?|interrupts?|is|was|goes|went|stays"
           r"|rises|falls|asserted|cleared|high|low|mode|rate|injected|inserted|injection|detection"
           r"|detected|recovery|handling)")
_MORE_SIGNAL = (r"(?:corrections?|corrected|response|margin|codes?|status|state|registers?|count"
                r"|counters?|path|cases?|tests?|frames?|packets?|checking|reporting|budget|output"
                r"|input|signall?ing|set|should|must|will|free)")
# "3 errors", "0 of 12 tests failed"; "errors: 3", "ERROR count = 0", "Failed tests: 0"
_BEFORE = re.compile(rf"(?<![\w.$:'\-])(\d+)(?:\s*(?:of|/|out\s+of)\s*\d+)?\s+"
                     rf"(?:(?:{_KIND}|total|data|were|are|have|has)\s+){{0,3}}({_BAD})\b", re.I)
_AFTER = re.compile(rf"\b({_BAD})\b(\s*(?:count(?:er)?|cnt|total|found|seen|number)\b"
                    rf"|\s+{_KINDS}\b)?"
                    r"\s*(=|:|is\b|are\b)?\s*(\d+)(?![\w.])", re.I)
_NONE = re.compile(r"\b(?:no|zero|without(?:\s+any)?)\s+(?:\w+\s+)?"
                   r"(?:errors|failures|mismatch(?:es)?|fails|differences|problems)\b"
                   rf"|\b(?:none\s+of\s+(?:the\s+|all\s+)?{_KIND}|no\s+{_KIND}|nothing)\s+"
                   r"(?:has\s+|have\s+)?failed\s*(?:$|[.!,;])", re.I)
# "Failed cases: none"
_NONE_AFTER = re.compile(rf"\b(fail(?:ed|ures?|s|ing)?|errors)(?:\s+(?:{_KINDS}|count))?\s*[:=]\s*"
                         r"(?:none|zero|nil)\b", re.I)
_EXPECTS = re.compile(r"\b(?:expect\w*|wants?|wanted|should\s+be)\s*:?\s*$", re.I)
_GOES_ON = re.compile(r"\s*(?:$|[.,;:!)|/(\-]|\d|(?:in|at|of|out|found|seen|and|with|were|was|so"
                      r"|during|after|reported|occurred|total|warnings?|pass(?:ed)?|skip(?:ped)?)"
                      r"\b)", re.I)
_ALL_OF = re.compile(rf"\s*(?:of|/|out\s+of)\s*\d+(?:{_CLOSE}|\s+{_KIND}\b)", re.I)
_NOTHING = re.compile(rf"(?<![\w.])0\s+{_KIND}\b(?!\s+(?:{_BAD}|with|had)\b)"
                      r"|(?<!\d )\bPASS(?:ED)?\s*:?\s*0(?![\w.])"
                      r"|\bpass(?:ed)?(?:\s+count\s*[:=]?|\s*:)\s*0(?![\w.])", re.I)
# In "PASS 12 FAIL 0" the 12 belongs to the word before it.
_TAKEN = re.compile(r"\b(?:(?<!\d )(?:pass(?:ed)?|skip(?:ped)?)(?:\s+count)?\s*[:=]?|total|tests?"
                    r"|checks?)\s*$", re.I)
# What stands before a 0 that counts one word: "with 0 error", "12 pass 0 fail", "42 checks, 0
# wrong". Behind another word it is a value or a number of a case: "sum=0 ERROR", "case 0 fail".
_COUNTS = re.compile(
    rf"(?:\d\s+(?:pass(?:ed)?|ok|good|right|correct|skip(?:ped)?|run|warnings?|{_KINDS})"
    r"(?:\s+and)?"
    r"|\b(?:with|found|had|total|summary|finished|done|completed?|ended|simulation)\s*:?"
    r"|\bthere\s+(?:is|are|was|were))\s*$", re.I)
_MARK = re.compile(r"[A-Za-z)]\s*[,;(|/\-]\s*$")
_COUNTS_FAILED = re.compile(rf"\b(?:pass(?:ed)?|results?|total|run|{_KINDS})\b", re.I)
# "Test failed: 0, expected 5": this 0 is what came out.
_COMPARES = re.compile(r"\b(?:got|exp(?:ected)?|expects|instead|should|wants?|wanted)\b|[!<>=]=|<>",
                       re.I)

_FAIL = re.compile(r"^(?:FAIL(?:ED|URES?|S)?|[Ff]ail(?:ed|ure)?)\b")
_FAIL_LATER = re.compile(rf"\bFAIL(?:ED|URES?|S)?\b(?={_CLOSE})(?!\s*[:=]?\s*\d+(?![\w.]))")
_TEST_FAILED = re.compile(rf"\b{_TEST}\b[^.;:]*?\bfail(?:ed|s|ures?)?\b(?={_CLOSE}|\s+(?:at|with|in"
                          r"|after|on|because|for|due)\b)", re.I)
_NAMED_FAILED = re.compile(rf":\s*(?:has\s+|is\s+)?fail(?:ed|ure|s)?\b(?={_CLOSE}|\s+(?:at|with|in"
                           r"|after|on|because|for|due)\b)", re.I)
# The end of a line of values: "a=1 b=1 sum=0 ERROR", "expected 1, got 0, wrong".
_VALUES_BAD = re.compile(
    r"(?:=|\bgot\b\s*:?)\s*[\w'.+\-]+\s*[,;:|)\-]*\s+(?:is\s+)?"
    r"(?:(fail(?:ed|ure|s)?)|error|mismatch|wrong|bad|incorrect)\b(?!\s*:?\s*(?:0|none)\b)"
    r"(?=\s*(?:$|[.!,;:(*<|\-]|(?:exp|expected|wants?|wanted|got|at|should|instead)\b))", re.I)
# What the design does, not the test: "failed login -> alarm on", "Failed attempts counter = 3".
_FAILED_THING = re.compile(rf"^[Ff]ailed\s+(?!{_KIND}\b)[a-z]\w*(?:\s+\w+){{0,3}}\s*"
                           r"(?:->|=>|=(?!=))")
# No test is named, so the design can have done it: "reset failed", "the output is wrong".
_PERHAPS_BAD = re.compile(r"\bfailed\s*(?:[.!]*$|:)|\b(?:wrong|incorrect|not\s+correct)\s*[.!]*$"
                          r"|\b(?:do|does|did)\s+not\s+match\b", re.I)
_DENIED = re.compile(r"\b(?:nothing|none|no|never|what|if|when|whether|must|should|as)\b", re.I)
_ERROR = re.compile(r"^(?:ERROR|[Ee]rror)\b")
_ERROR_LATER = re.compile(r"\bERROR\s*:\s*(?!\d+\s*$)(?!(?i:none|no|ok|-)\b)\S")
_VALUE = re.compile(r"\s*:?\s*[-+]?\d[\d.]*\s*(?:%|lsb|ppm|m?v|[um]?a|[fpnum]?s|db|percent|hz"
                    r"|cycles?|deg\w*)?\s*$", re.I)
_NOT_PASSED = re.compile(r"\b(?:not|never|n't)\s+(?:\w+\s+)?pass(?:ed)?\b|n't\s+pass\b", re.I)
_NONE_PASSED = re.compile(
    rf"\b(?:not\s+(?:all|every)|none|no|nothing)\s+(?:(?:of\s+)?(?:the\s+|all\s+)?{_KIND}\s+)?"
    r"(?:has\s+|have\s+)?pass(?:ed)?\s*(?:$|[.!,;(])|(?:^|[:=\-]\s*)not\s+passed\s*[.!]*$"
    r"|^not\s+ok\b|(?<!if )(?<!or )(?<!when )\bnot\s+ok\s*[.!]*$", re.I)
_ODD = re.compile(
    r"^(?:MISMATCH|TIME-?\s?OUT|WRONG|INCORRECT|UNEXPECTED)\b(?!\s*=)(?!\s+(?:TEST|CASE|FLAG|COUNTER"
    r"|IS)\b)|^(?i:mismatch|time-?\s?out|timed out|wrong|incorrect|unexpected)\b"
    r"(?=\s*(?:$|[:!])|\s+(?i:at|after|in|on|while|when|waiting)\b)")

_PASS = re.compile(r"\bPASS(?:ED|ES)?\b(?!\s*=)(?!\s*:?\s*0(?![\w.]))(?!-\w)")
_PASS_SOFT = re.compile(rf"^pass(?:ed)?\b(?!\s*:?\s*[01]\s*$)(?!-\w)(?={_CLOSE})"
                        rf"|(?:\b(?:{_TEST}|all|every\w*)\b[^.;:]*?|:\s*)\bpass(?:ed|es)?\b"
                        rf"(?!-\w)(?={_CLOSE}|\s+(?:with|in|after|at)\b)", re.I)
_SUCCESS = re.compile(rf"\bSUCCESS(?:FUL|FULLY)?\b|^Success\b|\b(?i:{_TEST})\b[^.;]*"
                      r"\b(?i:success(?:ful|fully)?)\b")
_FINE = re.compile(rf"^OK(?:\s*[:.!,]|\s*$)|\b(?i:{_TEST}|all|everything)(?:\s+(?i:is|are))?\s+"
                   r"(?i:ok|okay)\b\s*(?:$|[.,!])|\.\.+\s*OK\s*$"
                   r"|\b(?i:all|every\w*)\b[^.;]*\b(?i:match(?:es|ed)?|correct|right|fine|good)\b"
                   r"\s*(?:$|[.,!])")
_PART = re.compile(r"(\d+)\s*(?:of|/|out\s+of)\s*(\d+)\s+(?:\w+\s+){0,2}pass(?:ed)?\b"
                   r"|\bpass(?:ed)?\b\s*:?\s*(\d+)\s*(?:of|/|out\s+of)\s*(\d+)"
                   rf"(?:\s*(?:$|[.,;)])|\s+{_KIND}\b)", re.I)


# A word that says something bad, and what makes it harmless: a 0, a measured value, a plan.
_BAD_WORD = re.compile(r"(?<![\w-])(?:fail(?:ed|s|ures?|ing)?|errors?|mismatch(?:es)?|wrong"
                       r"|incorrect)(?![\w-])", re.I)
_HARMLESS = re.compile(r"(?:(?:\s+\w+){0,4}\s*[:=]|\s+\w+)?\s*"
                       r"(?:0(?:\.0*)?(?![\w.])|(?:none|no|ok)\b)"
                       r"|\s*[:=]?\s*[-+]?\d+(?:\.\d+|\s*(?:%|[a-z]+)\s*$)", re.I)
_NO_BEFORE = re.compile(r"\b(?:0|no|zero|without|nothing)\s+(?:\w+\s+){0,2}$", re.I)


def _plain(line: str) -> str:
    """A line without its colours, its frame of stars, its time stamp and its brackets."""
    text = _COLOUR.sub("", line).strip(" \t\r*#=>!~+-|<_")
    text = _STAMP.sub("", text, count=1).lstrip(" *#=>!~+-|")
    text = text.replace("[", " ").replace("]", " ").strip()
    text = re.sub(r"(?i)\bpass\s*/\s*fail\b", " ", text)
    # TEST_PASSED and error_count are words; err_flag is the name of a signal and stays one.
    text = re.sub(r"(?i)(?<![a-z\d])(num|total|nr|no|n|number|all|tests?|sim|simulation|tb)_"
                  r"(?=err|fail|mismatch|pass|test)", r"\1 ", text)
    return re.sub(r"(?i)(?<=[a-z])_(?=(?:count|cnt|total)\b)", " ", text)


def _not_so(text: str, found: re.Match[str]) -> bool:
    """Whether the last word that was found is denied, or only wished for: "must FAIL"."""
    start = found.start() + re.search(r"\w*\W*$", found[0]).start()
    return bool(re.search(rf"\b{_UNLESS}\s*:?\s+(?:\w+\s+){{0,2}}$", text[:start], re.I))


def _counted(text: str, found: re.Match[str]) -> bool:
    """Whether the 0 of ``_BEFORE`` counts something. One word can also be the end of a line of
    values, "sum=0 ERROR": then the 0 is a value. Another number is bad news both ways."""
    word, front = found[2], text[:found.start()]
    if int(found[1]) or word.lower() in {"errors", "errs", "failures", "mismatches"}:
        return True
    if not front.strip():
        return word.lower() == "failed" or not word.isupper()
    if word.lower() == "failed" and not re.search(r"=\s*$", front) and (
            re.search(r"[,;:]\s*$", front) and _COUNTS_FAILED.search(front)):
        return True
    return bool(_COUNTS.search(front) or _MARK.search(front) and (
        front.isupper() or not word.isupper()))


def _zeros(text: str) -> set[int]:
    """Where the words end that are followed by their number, and it is 0: "Tests failed: 0". Not
    "case 3 failed: 0": this one is a failed test, and the 0 is what came out."""
    return {found.end(1) for found in _AFTER.finditer(text) if int(found[4]) == 0
            and _is_count(text, found) and not (
                found[1].lower() in {"failed", "fail", "fails"} and (
                    _COMPARES.search(text, found.end())
                    or re.search(rf"\b{_KIND}\s+\d+\s*$", text[:found.start()], re.I)))
            } | {found.end(1) for found in _NONE_AFTER.finditer(text)}


def _counts(text: str, zeros: set[int]) -> tuple[bool, bool, bool, bool]:
    """The numbers of failures, of errors, of what may be either, and whether one of them is 0."""
    failures = errors = False
    none = bool(_NONE_AFTER.search(text))
    perhaps = bool(re.match(r"0\s+FAIL\s*$", text))   # none has failed, or number 0?
    before = [found for found in _BEFORE.finditer(text) if not _TAKEN.search(text[:found.start()])
              and _counted(text, found)
              and not re.match(r"\s*[:=]\s*\d", text[found.end():])]
    ends = {found.end(2) for found in before}   # "0 errors 2 warnings" has no two errors
    for number, word, start, end in [
            *((found[1], found[2], found.start(), found.end()) for found in before),
            *((found[4], found[1], found.start(), found.end()) for found in _AFTER.finditer(text)
              if _is_count(text, found) and (found[3] or found.end(1) not in ends)
              and (int(found[4]) or found.end(1) in zeros))]:
        behind = text[end:]
        if _SOLVED.match(behind) or _EXPECTS.search(text[:start]):
            continue
        fails = word.lower().startswith("fail")
        if int(number) == 0:
            if fails and not _GOES_ON.match(behind):
                perhaps = True
            elif re.match(r"\s*(?:of|/|out\s+of)\s*\d", behind):
                none, perhaps = none or bool(_ALL_OF.match(behind)), (
                    perhaps or not _ALL_OF.match(behind))
            else:
                none = none or bool(_GOES_ON.match(behind)) or word.lower() in {"wrong", "bad"}
        elif re.match(r"\s+detected\b", behind, re.I):
            perhaps = True
        elif fails:
            failures = failures or bool(_GOES_ON.match(behind))
            errors = True
        elif word.lower().endswith("s") or _GOES_ON.match(behind):
            errors = True
    return failures, errors, perhaps, none or bool(
        (found := _NONE.search(text)) and not _EXPECTS.search(text[:found.start()]))


def _is_count(text: str, found: re.Match[str]) -> bool:
    """"errors: 3" counts, "error = 1" is a signal, and "FAIL = 0" counts beside "PASS = 4"."""
    word, counter, sign = found[1], found[2], found[3]
    # "Passed 9, failed 3"
    if not sign and word.lower() == "failed" and re.search(
            r"\bpass(?:ed)?\s*[:=]?\s*\d+\W*$", text[:found.start()], re.I):
        return True
    if counter or word.lower() in {"errors", "errs", "failures", "failed", "fails", "mismatches",
                                   "wrong"}:
        return bool(sign or counter or word.isupper() or word.lower().endswith("s"))
    if word.lower() != "fail" or word.islower():
        return False
    if sign == "=":
        return bool(re.search(r"\bPASS\s*=\s*[1-9]", text))
    return word.isupper() or bool(re.search(r"\bpass\b", text, re.I)) or int(found[4]) > 1


@lru_cache(maxsize=4096)
def judged(line: str) -> str | None:
    """"fail", "error" (a later PASS can still take it back), "pass", "unsure" or None."""
    if not _WORDS.search(line):
        return None
    if _ICARUS.match(line):
        return "fail"
    text = _plain(line[:400])
    zeros = _zeros(text)
    failures, errors, perhaps, none = _counts(text, zeros)
    perhaps = perhaps or none and bool(re.search(r"\bfail\s*=\s*0*[1-9]", text, re.I))
    good = none or any(not _not_so(text, found) for rule in (
        _PASS, _PASS_SOFT, _SUCCESS, _FINE) for found in rule.finditer(text))
    if _NONE_PASSED.search(text):
        good, errors = False, True
    if _NOTHING.search(text):
        good, perhaps = False, perhaps or good or none
    for found in _PART.finditer(text):
        done, total = (int(number) for number in found.groups() if number)
        good, perhaps = (good or done == total), perhaps or done < total
        if done < total:
            good = False
    says_pass = bool(re.match(r"PASS(?:ED)?\b", text)) and good

    if (found := _FAIL.match(text)) and found.end() not in zeros:
        behind = text[found.end():]
        upper = found[0].isupper()
        if re.match(r"-\w", behind):
            return None
        if (sign := re.match(r"\s*([=:])\s*([01xz])\s*$", behind)) and (
                sign[1] == "=" or not upper):       # the value of a signal
            return "pass" if good and sign[1] == ":" and found[0].lower() != "fail" else (
                None if sign[2] == "0" or not upper and sign[1] == "=" else "unsure")
        if re.match(r"\s*=", behind) and not failures and not none:
            return "unsure" if upper else None
        if found[0].lower() in {"fail", "failure"} and re.match(rf"\s+{_SIGNAL}\b", behind, re.I):
            return "unsure" if upper else None
        if re.match(r"\s*:?\s*0\s*(?:errors?|of|/|out\s+of)\b", behind, re.I) or re.match(
                r"\s*:?\s*0(?![\w.])\s*(?:$|[.,;)]|pass)", behind, re.I):
            return "unsure" if perhaps or re.match(r"\s*:?\s*0\s*errors?\b", behind, re.I) else (
                "pass" if none else "unsure")
        if _FAILED_THING.match(text) and not _COMPARES.search(text) or re.match(
                rf"\s+{_KIND}\s*[:=]\s*0\s*$", behind, re.I):   # test number 0, or no test?
            return "unsure"
        return "unsure" if _AS_PLANNED.search(behind) else "fail"
    denied = [found.span() for found in _NONE.finditer(text)]
    if _NAMED_FAILED.search(text) and _AS_PLANNED.search(text):   # "Login: failed (expected)"
        return "unsure"
    later = [found for rule in (_FAIL_LATER, _TEST_FAILED, _NAMED_FAILED)
             for found in rule.finditer(text) if found.end() not in zeros
             and not any(start < found.end() <= end for start, end in denied)]
    # "0 of 12 tests failed" is counted above, and is no failed test.
    if none or perhaps:
        later = [found for found in later if not _BEFORE.search(text[:found.end()])]
    if failures or any(not _not_so(text, found) for found in later):
        return "unsure" if says_pass and not failures else "fail"
    if any(found.re is not _TEST_FAILED for found in later):   # "the check must FAIL"
        return "unsure"
    if found := _VALUES_BAD.search(text):
        return "unsure" if good or _AS_PLANNED.search(text) else "fail" if found[1] else "error"
    if lost := next((found for found in _BEFORE.finditer(text) if not _counted(text, found)
                     and not re.match(r"\s*[:=]\s*\d", text[found.end():])
                     and _GOES_ON.match(text[found.end():])), None):
        return "error" if lost[2].isupper() and lost.start() and not good else "unsure"

    if found := _ERROR.match(text):
        behind = text[found.end():]
        upper = found[0].isupper()
        counted = _AFTER.match(text) and _is_count(text, _AFTER.match(text))
        if not counted:
            if re.match(r"-\w|\s*=", behind) or re.match(r"\s*:?\s*(?:none|no|ok)\s*$", behind,
                                                         re.I):
                return None
            if _VALUE.match(behind):
                whole = re.match(r"\s*:?\s*([1-9]\d*)\s*$", behind)
                return "unsure" if whole and upper else None
            talks = re.match(r"\s*[:!]\s*\S", behind) or behind.strip() in {"", "."} or re.match(
                r"\s+(?:at|in|on|while|when|after|during|reading|writing|between)\b", behind, re.I)
            if not talks and (not upper or re.match(rf"\s+(?:{_SIGNAL}|{_MORE_SIGNAL})\b", behind,
                                                    re.I) or behind.isupper()):
                return None
            return "unsure" if _AS_PLANNED.search(behind) or not talks and not re.search(
                r"[a-z\d]", behind) else "error"
    if says_pass:
        return "unsure" if errors else "pass"
    if (found := _ERROR_LATER.search(text)) and not re.search(
            r"\b(?:NO|WITHOUT)\s+$", text[:found.start()], re.I):
        errors = True
    if (found := _NOT_PASSED.search(text)) and (re.search(rf"\b{_TEST}\b", text, re.I)
                                                or found[0].isupper()):
        errors = True
    if errors:
        return "unsure" if good or _AS_PLANNED.search(text) else "error"
    if perhaps or _ODD.match(text) or (
            not good and _PERHAPS_BAD.search(text) and not _DENIED.search(text)):
        return "unsure"
    return "pass" if good else None


@dataclass(frozen=True)
class Said:
    """"passed", "failed" or "unsure", and the line that says so. ``later`` is the pass that a
    test printed behind its error."""

    state: str
    line: str
    later: str = ""


def said(lines: Iterable[str]) -> Said | None:
    """What the lines say together; None when none of them speaks of the result. One FAIL is
    enough. An error may have been wanted by the test, so a pass behind it leaves both open. A last
    line with a bad word that cannot be judged leaves it open, too, and so does "Tests failed: 0"
    when none has passed."""
    first = last = None
    error, failed, nothing, end = "", False, "", ""
    for line in lines:
        end = end if _CLOSING.match(line) else line
        if not (answer := judged(line)):
            continue
        if answer == "unsure" and _NOTHING.search(_plain(line[:400])):
            nothing = nothing or line
        last = (answer, line)
        if answer in {"fail", "error"}:
            first, failed = first or line, failed or answer == "fail"
            error = error or line
    if last and (failed or last[0] == "error"):
        return Said("failed", first.strip())
    if error:
        return Said("unsure", error.strip(), last[1].strip())
    if end and judged(end) is None and _open_word(end):
        return Said("unsure", end.strip())
    if last is None:
        return None
    if nothing and last[0] == "pass" and not any(
            rule.search(_plain(last[1][:400])) for rule in (_PASS, _PASS_SOFT, _SUCCESS, _FINE)):
        return Said("unsure", nothing.strip(), last[1].strip())
    return Said("passed" if last[0] == "pass" else "unsure", last[1].strip())


def _open_word(line: str) -> bool:
    """Whether the line has a bad word, and neither a 0 nor a measured value or a plan with it."""
    text = _plain(line[:400])
    return not _NONE.search(text) and not _AS_PLANNED.search(text) and any(
        not _HARMLESS.match(text, found.end()) and not _NO_BEFORE.search(text[:found.start()])
        for found in _BAD_WORD.finditer(text))


def printed(job: dict[str, Any]) -> list[str] | None:
    """The lines of the test itself: those behind the command that ran it. None: they are not
    known, because the record has no log or the test never started."""
    logs, commands = job.get("logs") or [], job.get("commands") or []
    if len(commands) < 2 or not logs:
        return None
    command = "$ " + " ".join(map(str, commands[-1]))
    start = next((place for place, line in enumerate(logs) if line == command), None)
    if start is None and len(logs) < LINES_KEPT:
        return None
    end = next((place for place, line in enumerate(logs) if line.startswith(REPEATED)), len(logs))
    return [line for line in logs[0 if start is None else start + 1:end]
            if not line.startswith(("[nanomuck] ", "SB_RESULT "))]


@lru_cache(maxsize=256)
def _file(path: str, _changed: int, _size: int) -> tuple[str, str]:
    data = Path(path).read_bytes()
    return hashlib.sha256(data).hexdigest(), data.decode("utf-8", "replace")


def can_stop(root: Path, job: dict[str, Any], tests: Collection[str]) -> bool | None:
    """Whether the test of this run has a $fatal, $error, $stop or assert: one that ended without
    a word has passed only then. ``tests`` are the test files on the project's list. A check in the
    design is not the test's. None: the files are not the ones of the run any more."""
    from nanomuckd.blocks import TOOL_DEFINES
    from nanomuckd.design_hierarchy import MODULE, preprocess

    command = [str(word) for word in (job.get("commands") or [[]])[0]]
    recorded = job.get("inputFingerprint") or {}
    defines = {re.split(r"=", word.removeprefix("-D").removeprefix("+define+"))[0]
               for word in command if word.startswith(("-D", "+define+"))}
    defines |= next((names for tool, names in TOOL_DEFINES.items() if tool == (
        "icarus" if "iverilog" in command else "verilator")), set())
    texts: dict[str, str | None] = {}

    def text_of(name: str) -> str | None:
        if name not in texts:
            try:
                path = Path(root) / name
                found = path.stat()
                digest, text = _file(str(path), found.st_mtime_ns, found.st_size)
            except OSError:
                digest, text = "", ""
            texts[name] = text if digest == recorded.get(name) else None
        return texts[name]

    files = [name for name in command if name in recorded]
    read = [name for name in files if name in tests or any(
        found[1] == job.get("benchId") for found in MODULE.finditer(text_of(name) or ""))]
    known = bool(read)
    for name in read:                           # grows by what these files include
        if (text := text_of(name)) is None:
            known = False
            continue
        # The body of a macro stands below its name then, so it is read when the macro is.
        text = re.sub(r"(`define\s+\w+)(?:\([^)\n]*\))?[ \t]*", r"\1\n", text)
        text = preprocess(text, defines, lambda name, _line: name and read.extend(
            other for other in recorded if other not in read
            and (other == name or other.endswith(f"/{name}"))))
        text = re.sub(r'"(?:\\.|[^"\\\n])*"', '""', text)
        if re.search(r"\$(?:fatal|error|stop)\b|(?<![\w`$.])assert\b", text):
            return True
    return False if known else None
