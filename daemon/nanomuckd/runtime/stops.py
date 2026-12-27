"""Why a setup stopped, read from the end of its log, and what to do before it can go on."""

from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import dataclass

from nanomuckd.runtime.drives import LINUX, DriveNeed, free_words, make_room

# The record keeps no step, only the words of the script (setup-wsl.ps1) with which a step failed.
# These steps work in Windows. All others run inside Linux and write to the Linux disk.
UBUNTU_STEP = "Downloading Ubuntu"
WINDOWS_STEPS = ("Installing Windows Subsystem for Linux", "Updating WSL", UBUNTU_STEP)
NAMED_STEP = re.compile(r"\S failed with")  # not "Setup process exited with code 1"
CAUSE_LINES = 20
SPACE = re.compile(r"no space left on device|not enough space|disk is full|0x80070070", re.I)
# A download that Nix tries once more has not failed.
RETRY = re.compile(r"retrying in", re.I)
# What the end of the setup log can tell about a step that failed: only what the message itself
# names. Anything else stays "not known", with the log below it. Name, message, meaning, way out.
CAUSES = (
    ("network-changed",
     re.compile(r"certificate (verif|problem|has expired)|self[- ]signed cert|local issuer cert|"
                r"proxy auth|code 407|0x80072f0d|0x80072f8f", re.I),
     "a proxy or security program on this network changes the connection.",
     "Try another network, or ask the person who runs this one."),
    # Not the local sockets of Nix and systemd, which say "connection refused" too.
    ("network",
     re.compile(r"^(?!.*(socket|to bus)).*(could not resolve|could not be resolved|"
                r"failure (in name resolution|resolving)|name or service not known|"
                r"network is unreachable|no route to host|connection (timed out|refused|reset)|"
                r"timeout was reached|operation timed out|"
                r"failed to connect|could ?n[o']t connect|"
                r"0x80072ee7|0x80072ee2|0x80072efd)", re.I),
     "the download server could not be reached.",
     "Check the internet connection. Another network can help."),
    ("virtualization",
     re.compile(r"0x80370102|0x80370114|HCS_E_HYPERV_NOT_INSTALLED", re.I),
     "virtualization is off.",
     "Turn on Intel VT-x or AMD SVM in this PC's firmware."),
    ("packed",
     re.compile(r"must be uncompressed and unencrypted|0xc03a001a", re.I),
     "Windows compresses or encrypts the folder of the Linux disk.",
     "Choose a folder that is not compressed and not encrypted."),
)
UNKNOWN_CAUSE = "The cause is not known. The log is below."
NO_LOG = "The cause is not known, and setup wrote no log."
AGAIN = ("Restart Windows, then try once more. If it stops here again, report it: search "
         "(Ctrl+Shift+P) for Diagnostics bundle for a bug report.")


@dataclass(frozen=True)
class Reason:
    kind: str
    why: str
    way_out: str | None = None
    line: str | None = None  # of the log

    @property
    def said(self) -> str:
        return f'{self.why} The log says: "{self.line}"' if self.line else self.why

    @property
    def full(self) -> str:
        """Everything in one text, for a place that has no list of what to do."""
        if not self.line:
            return self.why
        then = f"{self.way_out} Then choose" if self.way_out else "Choose"
        return f'{self.why} {then} Resume setup. The log says: "{self.line}"'


def why_it_stopped(logs: list[str], step: str = "",
                   drives: Callable[[], list[DriveNeed]] = list) -> Reason:
    """What the last lines of a failed setup log say about the cause, with the line itself.
    ``step``: the words with which it failed. ``drives``: what setup writes to, and its room."""
    lines = [line.strip() for line in logs if line.strip()][-CAUSE_LINES:]
    if not lines:
        return Reason("no-log", NO_LOG)
    for line in reversed(lines):
        if RETRY.search(line):
            continue
        shown = line if len(line) <= 200 else line[:200] + "..."
        if SPACE.search(line):
            return _no_space(step, drives(), shown)
        for kind, pattern, meaning, way_out in CAUSES:
            if pattern.search(line):
                return Reason(kind, f"Probably: {meaning}", way_out, shown)
    return Reason("unknown", UNKNOWN_CAUSE)


def _no_space(step: str, drives: list[DriveNeed], line: str) -> Reason:
    in_windows = step.startswith(WINDOWS_STEPS)
    if in_windows and not step.startswith(UBUNTU_STEP):
        drives = [drive for drive in drives if drive.uses[0][0] != LINUX]  # it wrote nothing there
    # Inside Linux the drive of its disk comes first; another one that is short can still be it.
    ordered = drives if in_windows else sorted(drives, key=lambda drive: not drive.linux)
    short = next((drive for drive in ordered if drive.short), None)
    if short is not None:
        return Reason("space", f"Probably: drive {short.letter} has too little free space "
                      f"({free_words(short.free or 0)}).", make_room(short), line)
    now = ", ".join(f"drive {drive.letter} has {free_words(drive.free)} free"
                    for drive in drives if drive.free is not None)
    said = ("Windows reported that there is no space" if in_windows else
            "Linux reported that there is no space" if NAMED_STEP.search(step) else
            "The log says that there was no space")  # which of the two is not known
    return Reason("space", said
                  + (f", although there is room now: {now}." if now else "."), None, line)
