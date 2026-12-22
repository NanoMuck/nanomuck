"""The foundry's own KLayout rules for a hand-drawn layout: design rules, and for IHP also LVS.

Both commands run in the folder of the run and name every file without a folder: KLayout resolves
a relative report name against the folder of the layout, not against the working folder.
A deck that wrote nothing, or a report without a single rule, is a failure and never "0 findings".
"""

from __future__ import annotations

import re
import shutil
import xml.etree.ElementTree as ET
from collections import Counter
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path

from nanomuckd import pdks
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.runtime import Runtime

LAYOUT = "layout.gds"
MARKERS = "drc.lyrdb"
LVS_REPORT = "klayout-lvs.lvsdb"
LVS_REFERENCE = "klayout-reference.cir"
SHOWN = 3  # rules in one sentence; drc.json has all of them
MOSFET = re.compile(r"sg13_[lh]v_[np]mos", re.I)


@dataclass(frozen=True)
class Findings:
    rules: int  # rules that the deck lists in its report, found or not
    found: list[dict]  # {"rule", "description", "count"}

    @property
    def count(self) -> int:
        return sum(item["count"] for item in self.found)


def drc_command(pdk: str, runtime: Runtime, run_dir: Path, cell: str) -> tuple[list[str], str]:
    """The command of LibreLane's KLayout.DRC step for ``layout.gds`` in ``run_dir``, and the name
    of the rule deck. GF180MCU's kit has no deck, so the pinned one is copied into the run."""
    profile = pdks.NODES[pdk]
    deck = pdks.physical_files(pdk, runtime).get("KLayout DRC rules")
    switches = profile.physical.drc_switches
    name = deck.rsplit("/", 1)[-1] if deck else ""
    if deck is None:
        folder, manifest = pdks.verified_asset(profile.klayout_drc_asset)
        shutil.copytree(folder, run_dir / "klayout-drc", dirs_exist_ok=True)
        runset = next(file for file in manifest["files"] if "/" not in file)
        deck, switches = f"klayout-drc/{runset}", manifest["defines"]
        source = manifest["source"]
        name = f"{source['repository']}@{source['commit'][:7]}"
    return _command(pdk, deck, {"input": LAYOUT, "topcell": cell, "report": MARKERS,
                                **switches}), name


def lvs_command(pdk: str, runtime: Runtime, cell: str) -> list[str]:
    """IHP's comparison of ``layout.gds`` with ``klayout-reference.cir`` (see ``lvs_reference``).
    The report is always named, because the deck's own default name does not work."""
    return _command(pdk, pdks.physical_files(pdk, runtime)["KLayout LVS rules"], {
        "input": LAYOUT, "topcell": cell, "schematic": LVS_REFERENCE, "report": LVS_REPORT,
        "target_netlist": "klayout-extracted.cir", "run_mode": "deep"})


def _command(pdk: str, deck: str, switches: dict[str, str]) -> list[str]:
    words = [word for name, value in switches.items() for word in ("-rd", f"{name}={value}")]
    return pdks.tool_command(pdk, "klayout", "-b", "-zz", "-r", deck, *words)


def read_findings(report: Path, cell: str) -> Findings:
    """What a design-rule run of KLayout wrote into its marker file."""
    try:
        database = ET.parse(report).getroot()
    except (OSError, ET.ParseError) as error:
        raise SimulationFailed("The foundry's KLayout design rules wrote no readable report, so "
                               "nothing is known about them; see klayout-drc.log") from error
    rules = {(item.findtext("name") or "").strip("'"): (item.findtext("description") or "").strip()
             for item in database.iter("category") if item.find("name") is not None}
    checked = (database.findtext("top-cell") or "").strip("'")
    if not rules or checked != cell:
        raise SimulationFailed(
            f"The foundry's KLayout design rules checked cell '{checked}' with {len(rules)} rules, "
            f"which proves nothing about {cell}; see klayout-drc.log")
    counts = Counter((item.findtext("category") or "").strip("'") for item in database.iter("item"))
    return Findings(len(rules), [{"rule": rule, "description": rules.get(rule, ""), "count": count}
                                 for rule, count in counts.most_common()])


def named(findings: list[dict]) -> str:
    """" (rule x2, other rule x1)": the first rules of a list, for one sentence."""
    if not findings:
        return ""
    shown = ", ".join(f"{item['rule']} x{item['count']}" for item in findings[:SHOWN])
    return f" ({shown}{', ...' if len(findings) > SHOWN else ''})"


def lvs_reference(text: str, reference_cell: str, cell: str) -> str | None:
    """The reference circuit as IHP's KLayout rules read it, or None when that is not possible.

    In a circuit for ngspice and Netgen a transistor is a call, ``XMN d g s b sg13_lv_nmos ...``.
    IHP's deck (rule_decks/custom_reader.lvs) knows it only as ``MN d g s b sg13_lv_nmos ...``.
    Other devices have another number of pins there, so they are not rewritten. KLayout compares
    cells of the same name, so the top cell gets the name of the layout.
    """
    lines = re.sub(r"\r?\n[ \t]*\+", " ", text).splitlines()
    own = {words[1].lower() for words in map(str.split, lines)
           if len(words) > 1 and words[0].lower() == ".subckt"}
    result = []
    for line in lines:
        words = line.split()
        if words[:1] and words[0][0] in "xX":
            called = [word for word in re.sub(r"\s*=\s*", "=", line).split() if "=" not in word][-1]
            if MOSFET.fullmatch(called):
                name = words[0][1:]
                name = name if name[:1] in {"m", "M"} else f"M{name}"
                line = " ".join([name, *words[1:]])
            elif called.lower() not in own:
                return None
        elif (words[:1] and words[0].lower() == ".subckt"
                and words[1].lower() == reference_cell.lower()):
            line = " ".join([words[0], cell, *words[2:]])
        result.append(line)
    return "\n".join(result) + "\n"


def lvs_problem(run_dir: Path, log: Iterable[str]) -> str | None:
    """Why IHP's KLayout comparison is no match, or None. A match needs its report and its words."""
    report = run_dir / LVS_REPORT
    lines = list(log)
    if any("Netlists don't match" in line for line in lines):
        return "the circuits do not match; see klayout-lvs.log"
    if not report.is_file() or not report.stat().st_size:
        return "it wrote no report; see klayout-lvs.log"
    if not any("Netlists match" in line for line in lines):
        return "it did not say that the circuits match; see klayout-lvs.log"
    return None
