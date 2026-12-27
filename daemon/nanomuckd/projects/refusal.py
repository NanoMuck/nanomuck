"""Why a project file is refused, in words.

The schema checker prints the value it refuses, and that can be the whole project. These sentences
name the place and what is missing there. They never print a group of settings or a list.
"""

from __future__ import annotations

import re
from typing import Any

from jsonschema import ValidationError

from nanomuckd.clock_net import and_so_on
from nanomuckd.number_text import NumberText, with_point

# The parts of a project by the titles they have in Project settings.
PARTS = {"design": "RTL inputs", "simulation": "Digital simulation", "asic": "Digital ASIC build"}
KINDS = {"string": "text", "number": "a number", "integer": "a whole number",
         "boolean": "true or false", "array": "a list", "object": "a group of settings",
         "null": "null"}
FORMS = ("Random steps", "10u", "v(out)", "top", "vin", "NAME", "ui[0]", "input_PAD[0]",
         "+LEN=20", "new")
# Settings that go by the name of a port, and what the port gets there.
BY_PORT = {"ioDelays": "The times are", "inputDomains": "The clock is"}
LONGEST = 80  # characters of a value that a message repeats
LISTED = 9  # a refusal names what is known at a place that has no more settings than this


def refusal(error: ValidationError, descriptor: Any) -> str:
    """"<place>: <what is wrong>" for the first problem of a project file."""
    error = _innermost(error)
    said = words(error) if error.validator != "additionalProperties" else _unknown(
        error, f"{_known(error)}The project may have been saved with a newer version of NanoMuck. "
        "Open it with that version, or correct the name")
    return f"{_place(error, descriptor)}: {said}"


def _innermost(error: ValidationError) -> ValidationError:
    """Of several kinds of one setting (a "normal" or a "uniform" spread), the problem of the kind
    that the project names. Other choices keep their own error."""
    if error.validator != "oneOf" or not isinstance(error.instance, dict):
        return error
    for index, (tag, word) in enumerate(_kinds(error.validator_value)):
        if error.instance.get(tag) == word:
            inner = [item for item in error.context if item.schema_path[0] == index]
            return inner[0] if inner else error
    return error


def _kinds(branches: list[dict]) -> list[tuple[str, Any]]:
    """The setting that tells the branches apart, and its word in each one."""
    return [(name, rule["const"]) for branch in branches
            for name, rule in branch.get("properties", {}).items() if "const" in rule]


def _place(error: ValidationError, descriptor: Any) -> str:
    """"analog.checks.0 (Settled)": an entry of a list also by its name."""
    said = []
    for part in error.absolute_path:
        descriptor = descriptor[part]
        name = descriptor.get("name") if isinstance(descriptor, dict) else None
        said.append(f"{part} ({name[:LONGEST]})" if isinstance(part, int)
                    and isinstance(name, str) else str(part))
    return ".".join(said) or "project"


def _quoted(names: list[str], last: str = "and") -> str:
    words = [f'"{name}"' for name in names]
    return f" {last} ".join([", ".join(words[:-1]), words[-1]] if len(words) > 1 else words)


def _cut(text: str) -> str:
    return f'"{text[:LONGEST]}{"..." if len(text) > LONGEST else ""}"'


def _known(error: ValidationError) -> str:
    """What can stand where an unknown name stands: the file of a memory at a block, for example."""
    names = list(error.schema["properties"])
    return f"Known here: {_quoted(names)}. " if len(names) <= LISTED else ""


def _unknown(error: ValidationError, todo: str) -> str:
    """The settings that the schema does not know. ``todo`` ends with the word for their name."""
    names = [_cut(name) for name in error.instance if name not in error.schema["properties"]]
    several = len(names) > 1
    return (f"{and_so_on(names, 3)} {'are' if several else 'is'} not known here. "
            f"{todo}{'s' * several}.")


def _ways(branches: list[dict], instance: dict) -> str:
    """What is missing, when a setting can be given in more than one way."""
    ways = [branch["required"] for branch in branches if "required" in branch]
    missing = [[name for name in way if name not in instance] for way in ways]
    if not all(missing):
        return "It needs " + ", or ".join(map(_quoted, ways)) + ", and not both."
    begun = [left for way, left in zip(ways, missing, strict=True) if len(left) < len(way)]
    return "It needs " + ", or ".join(map(_quoted, begun or missing)) + "."


def _with_point(value: str) -> str | None:
    """The same number with a point, when a comma is all that is wrong with it."""
    try:
        point = with_point(value)
    except NumberText:
        return None
    return point if point != value and len(point) <= LONGEST else None


def _bits_of_a_port(error: ValidationError) -> str | None:
    """What to type for "din[*]" or "din[3]", where only the name of a whole port has a value."""
    given = BY_PORT.get(str(error.absolute_path[-1])) if error.absolute_path else None
    name = re.fullmatch(r"\s*([A-Za-z_]\w*)\s*\[.*", str(error.instance))
    if not given or not name or "propertyNames" not in error.absolute_schema_path:
        return None
    return (f'Write "{name[1]}" in place of "{str(error.instance)[:LONGEST]}". {given} for the '
            "whole port with all its bits.")


def words(error: ValidationError) -> str:
    """What is wrong with one value, as a sentence. The place is left to the caller."""
    value, rule = error.instance, error.validator_value
    text = _cut(value) if isinstance(value, str) else "This value"
    match error.validator:
        case "required" | "const":
            return error.message  # these name a setting, never its value
        case "additionalProperties":
            return _unknown(error, "Correct or remove the name")
        case "anyOf" if not error.absolute_path:  # a digital part, and nothing it can work on
            have = " and ".join(PARTS[name] for name in ("simulation", "asic") if name in value)
            return (f"{have} cannot work without {PARTS['design']}, and this project has none. "
                    f"Add {PARTS['design']} in Project settings.")
        case "anyOf" | "oneOf" if isinstance(value, dict):
            kinds = _kinds(rule)
            if kinds:
                return (f"{_quoted([kinds[0][0]])} must be "
                        f"{_quoted([word for _, word in kinds], 'or')}.")
            return _ways(rule, value)
        case "anyOf" | "oneOf":
            return f"It must be {KINDS['object']}."
        case "type":
            kinds = [rule] if isinstance(rule, str) else [
                kind for kind in rule if kind != "integer" or "number" not in rule]
            return f"It must be {' or '.join(KINDS[kind] for kind in kinds)}."
        case "enum":
            return f"{text} is not possible here. Use one of these: {', '.join(map(str, rule))}."
        case "dependentRequired":
            name, missing = next((name, left) for name, needs in rule.items() if name in value
                                 and (left := [need for need in needs if need not in value]))
            return f"{_quoted([name])} needs {_quoted(missing)} as well."
        case "not" if "at" in rule.get("required", ()):  # a measurement at one time or in a window
            return 'Use "at" alone, or "from" with "to" and a "statistic".'
        case "not" if isinstance(value, str):
            return (f'{text} is not a place inside the project folder. Write it from the project '
                    'folder on, for example src/top.sv, without ".." and without a drive.')
        case "pattern" if said := _bits_of_a_port(error):
            return said
        case "pattern":
            form = next((item for item in FORMS if re.search(rule, item)), None)
            point = _with_point(value)
            return f"{text} is not in the accepted form." + (
                f" Write the number with a point: {point}" if point and re.search(rule, point)
                else f" An example of this form: {form}" if form else "")
        case "minimum":
            return f"It must be at least {rule}."
        case "maximum":
            return f"It must be at most {rule}."
        case "exclusiveMinimum":
            return f"It must be more than {rule}."
        case "exclusiveMaximum":
            return f"It must be less than {rule}."
        case "minLength":
            return "It is empty." if not value else f"It needs at least {rule} characters."
        case "maxLength":
            return f"It is too long. It can have {rule} characters."
        case "minItems":
            return f"It needs at least {rule} entr{'y' if rule == 1 else 'ies'}."
        case "maxItems" | "maxProperties":
            return f"It has too many entries. It can have {rule}."
        case "items":
            return "It has too many entries."
        case "uniqueItems":
            return "It has the same entry twice."
    return "This value cannot be used here."
