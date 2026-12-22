from __future__ import annotations

import re
from pathlib import PurePosixPath

from nanomuckd.models import ProjectInfo
from nanomuckd.projects import ProjectError, ProjectService


def signal_name(signal: str) -> str:
    signal = re.sub(r"\s+\[[^]]+\]$", "", signal.strip())
    analog = re.fullmatch(r"(?:mag\()?([vViI])\(([^()]+)\)\)?", signal)
    if analog:
        signal = analog[2]
    else:
        signal = signal.rsplit(".", 1)[-1]
    if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_.:+\-\[\]]{0,127}", signal):
        raise ProjectError("Select a supported named signal or net")
    return signal


def probe_references(project: ProjectInfo, projects: ProjectService, signal: str) -> dict:
    name = signal_name(signal)
    pattern = re.compile(rf"(?<![A-Za-z0-9_$]){re.escape(name)}(?![A-Za-z0-9_$])", re.I)
    references = []
    files = [item.path for item in projects.list_files(project.root) if item.kind == "file"]
    latest = projects.latest_synthesis(project.root)
    if latest:
        files.append(latest.path)
    for relative in files:
        path = projects._inside_root(project.root, relative)
        if (
            path.suffix.lower() not in {".sv", ".v", ".spice", ".cir", ".sch", ".mag"}
            or path.stat().st_size > 10_000_000
        ):
            continue
        for index, line in enumerate(
            path.read_text(encoding="utf-8", errors="replace").splitlines(), 1
        ):
            if not pattern.search(line):
                continue
            native = None
            if (
                path.suffix.lower() == ".mag"
                and line.startswith(("rlabel ", "flabel ", "label "))
                and line.split()[-1] == name
            ):
                native = "magic"
            if path.suffix.lower() == ".sch" and re.search(
                rf"\blab={re.escape(name)}(?:\s|\}}|$)", line, re.I
            ):
                native = "xschem"
            references.append(
                {"path": relative, "line": index, "text": line[:500], "nativeTool": native}
            )
            if len(references) >= 200:
                break
        if len(references) >= 200:
            break
    return {
        "signal": signal,
        "net": name,
        "references": references,
        "mapping": "exact-name references",
        "note": (
            "Synthesis may rename or remove RTL nets; exact references do not "
            "imply equivalence through optimization."
        ),
    }


def native_probe_script(tool: str, control_path: str) -> str:
    if tool not in {"xschem", "magic"}:
        raise ProjectError("Live native probing supports Xschem and Magic")
    # Paths come from generated relative paths, never user Tcl code.
    command = (
        "xschem hilight_netname $net" if tool == "xschem" else "findlabel $net; select net; redraw"
    )
    selection = (
        "set selected [xschem selected_wire]"
        if tool == "xschem"
        else "set selected {}; foreach label [lindex [what -list] 1] "
        "{lappend selected [lindex $label 0]}"
    )
    return (
        f"set sb_probe_file [file join [file dirname [info script]] "
        f"{{{PurePosixPath(control_path).name}}}]\n"
        "set sb_selection_file [file rootname $sb_probe_file].selected\n"
        "set sb_probe_last {}\n"
        "set sb_selection_last {}\n"
        "proc sb_probe_poll {} {\n"
        "  global sb_probe_file sb_probe_last sb_selection_last sb_selection_file\n"
        "  if {[file exists $sb_probe_file]} {\n"
        "    set handle [open $sb_probe_file r]\n"
        "    set net [string trim [read $handle]]\n"
        "    close $handle\n"
        "    if {$net ne {} && $net ne $sb_probe_last} {\n"
        "      set sb_probe_last $net\n"
        f'      if {{[catch {{{command}}} reason]}} {{puts "SB_PROBE_ERROR=$reason"}} '
        'else {puts "SB_PROBE_READY=$net"}\n'
        "    }\n"
        "  }\n"
        f"  if {{![catch {{{selection}}}]}} {{\n"
        "    set selected [lsort -unique $selected]\n"
        "    if {$selected ne $sb_selection_last} {\n"
        "      set sb_selection_last $selected\n"
        "      set handle [open $sb_selection_file.tmp w]\n"
        "      puts $handle [join $selected \\n]\n"
        "      close $handle\n"
        "      file rename -force $sb_selection_file.tmp $sb_selection_file\n"
        "      puts SB_SELECTION_CLEAR\n"
        "      foreach net $selected {puts \"SB_SELECTION=$net\"}\n"
        "      flush stdout\n"
        "    }\n"
        "  }\n"
        "  after 300 sb_probe_poll\n"
        "}\n"
        "after 1000 sb_probe_poll\n"
    )
