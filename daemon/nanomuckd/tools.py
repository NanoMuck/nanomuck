from __future__ import annotations

import asyncio
import posixpath
import re
import secrets
import socket
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass, replace
from pathlib import Path
from urllib.parse import quote
from uuid import uuid4

from nanomuckd import magic_parts, pdks
from nanomuckd.adapters.verilator import not_ready
from nanomuckd.cross_probe import native_probe_script, signal_name
from nanomuckd.design_suite import suite_name, tool_title
from nanomuckd.models import ToolLaunch, ToolLaunchRequest
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.projects.project_file import project_files
from nanomuckd.runtime import Runtime
from nanomuckd.runtime.suite import suite_scope

EXTENSIONS = {
    "xschem": {".sch", ".sym"},
    "magic": {".mag", ".gds", ".lef", ".tcl"},
    "klayout": {".gds", ".gds2", ".oas", ".lef"},
    "openroad": {".odb"},
    "yosys": {".v"},
    "gtkwave": {".vcd", ".fst"},
}
# A layout above this size (in bytes) opens in KLayout with its top level: all levels take too long.
ALL_LEVELS_LIMIT = 200_000_000
# The first lines of a Magic layout: "magic", then "tech <technology>".
MAGIC_TECHNOLOGY = re.compile(r"\s*magic\s*\n\s*tech\s+(\S+)")
# Magic leaves it to a window manager to give the keys to the window in use. The embedded display
# has none: Magic's console took every key, and no shortcut (z, v, u, d ...) reached the drawing.
# Here the drawing under the mouse, and the form field or the console that is clicked, get them.
# The console lives in another interpreter; ``tkcon main`` takes the command for it as one word.
MAGIC_KEYS = (
    "catch {\n"
    "  bind all <Enter> {+if {[string match *.magic %W]} {focus -force %W}}\n"
    "  bind all <Button> {+if {[string match *.magic %W]} {focus -force %W}}\n"
    "  bind Entry <Button-1> {+focus -force %W}\n"
    "}\n"
    "catch {tkcon main {bind TkConsole <Button-1> {+focus -force %W}}}\n"
)
# Without a window manager the console lies where Tk puts it, under the drawing. It gets the strip
# below. Its text counts its size in letters until "setgrid" is off.
MAGIC_CONSOLE = (
    "catch {{tkcon main {{\n"
    "  catch {{$::tkcon::PRIV(console) configure -setgrid 0}}\n"
    "  wm geometry . ={width}x{height}+0+{top}\n"
    "}}}}\n"
)
# A bare ``writeall force`` writes every part Magic has seen: parts that were never read in full
# with rounded coordinates, and the parts of the process kit into the kit. Here it writes what was
# changed, one part per call, because a call without a name is the bare one again. Magic looks a
# command up under the word that calls it: the real one keeps its name, in another namespace.
# Only with the word "list" does Magic give the place of a part back; without it, Magic prints it.
# ``writeall`` without a word asks about every changed part, and File > Save calls it. ``save``
# without a name writes the part that is open or edited in place, also a part that is locked. So
# both wait while a part of the kit is open or changed, and "writeall force" writes the others.
MAGIC_SAVE = r"""namespace eval ::sb_magic {
  proc in_kit {file} {
    set kit [file dirname [file normalize [file join $::env(PDK_ROOT) x]]]/
    set file [file normalize $file]
    return [expr {[string equal -length [string length $kit] $kit $file] ||
                  [string match */libs.ref/* $file]}]
  }
  proc owner {name} {
    set file [cellname list filepath $name]
    if {$file eq {} || [catch {in_kit $file} kit]} {return unknown}
    return [expr {$kit ? {kit} : {project}}]
  }
  proc of_kit {names} {
    set found 0
    foreach name [lsort -unique $names] {
      if {[owner $name] eq {kit}} {
        puts "$name belongs to the process kit, so it is not written."
        set found 1
      }
    }
    if {$found} {
      puts {Type "writeall force" to write your own changed parts.}
      ask_for_own
    }
    return $found
  }
  # The messages stand in the text window, which the drawing hides: without this box File > Save
  # seems to do nothing. It holds up nobody, so a script goes on.
  proc ask_for_own {} {
    if {![llength [info commands ::winfo]]} return
    catch {
      catch {destroy .sb_kit}
      toplevel .sb_kit
      wm title .sb_kit {Nothing saved yet}
      label .sb_kit.text -justify left -wraplength 420 -padx 16 -pady 12 -text "This drawing uses\
          a part of the process kit, and NanoMuck never writes into the kit. Your own changed parts\
          can be saved without it."
      button .sb_kit.own -text {Save my parts} -command {destroy .sb_kit; writeall force}
      button .sb_kit.no -text Cancel -command {destroy .sb_kit}
      pack .sb_kit.text -side top
      pack .sb_kit.no .sb_kit.own -side right -padx 8 -pady 8
      raise .sb_kit
    }
  }
  proc save_one {words} {
    if {![llength $words]} {
      if {[of_kit [concat [cellname list modified] [cellname list window]]]} return
    } elseif {![catch {in_kit [lindex $words 0]} kit] && $kit} {
      puts "[lindex $words 0] lies in the process kit, so it is not written."
      return
    }
    return [namespace eval ::sb_magic [list save {*}$words]]
  }
  proc save_all {words} {
    set how [lindex $words 0]
    set asks 1
    foreach word {force modified} {
      if {$how ne {} && [string equal -nocase -length [string length $how] $how $word]} {
        set asks 0
      }
    }
    if {$asks} {
      if {[of_kit [cellname list modified]]} return
      return [namespace eval ::sb_magic [list writeall {*}$words]]
    }
    set names [lrange $words 1 end]
    if {![llength $names]} {set names [cellname list modified]}
    if {![llength $names]} {puts {Nothing was changed, so nothing was written.}}
    foreach name $names {
      switch [owner $name] {
        project {namespace eval ::sb_magic [list writeall $how $name]}
        kit {puts "$name belongs to the process kit, so it is not written."}
        default {
          puts "NanoMuck could not find out where $name belongs, so it is not written.\
                Choose File > Save to decide about it."
        }
      }
    }
  }
}
if {[catch {
  namespace eval ::magic {}
  foreach {command ours} {writeall save_all save save_one} {
    set from ::$command
    if {[llength [info commands ::magic::$command]]} {set from ::magic::$command}
    rename $from ::sb_magic::$command
    proc ::magic::$command {args} "::sb_magic::$ours \$args"
    proc ::$command {args} "::sb_magic::$ours \$args"
  }
}]} {
  puts {Save with File > Save. "writeall force" writes every part, also those you did not change.}
}
"""


def screen_and_window(request: ToolLaunchRequest) -> tuple[int, int, int, int]:
    """The private screen of a tool, as large as its place in the program, and the main window of
    the tool on it. Magic leaves room below for its console."""
    width, height = request.width, request.height
    if not width or not height:
        width, height = 1600, 1000
    if request.tool == "magic":
        return width, height, width, height - min(260, max(160, height * 21 // 100))
    return width, height, width - 30, height - 60


def validate_waveform_request(request: ToolLaunchRequest) -> None:
    if request.tool == "gtkwave":
        if not request.path:
            raise ProjectError("Select an existing VCD or FST waveform for GTKWave")
        if request.focus or request.focusNets or request.markers:
            raise ProjectError(
                "GTKWave signal cross-probing is not supported; select signals natively"
            )


def timing_net_script(library: str, nets: list[str]) -> str:
    """Highlight only exact reported net names; reject absent database objects. The database keeps
    the name of a bit with a backslash before each bracket: ``state\\[2\\]``."""
    if (
        not nets
        or len(nets) > 256
        or any(not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_./:\[\]$-]{0,255}", name) for name in nets)
    ):
        raise ProjectError("Unsupported native timing net name")
    if any(char in library for char in "{}\n\r"):
        raise ProjectError("Unsupported timing library path")
    names = " ".join("{" + name + "}" for name in dict.fromkeys(nets))
    return (
        f"read_liberty {{{library}}}\nset sb_nets {{{names}}}\n"
        "set sb_block [ord::get_db_block]\n"
        "set sb_found {}\n"
        "foreach sb_name $sb_nets {\n"
        "  set sb_net $sb_name\n"
        "  if {[$sb_block findNet $sb_net] eq {NULL}} {\n"
        "    set sb_net [string map {\\[ \\\\\\[ \\] \\\\\\]} $sb_name]\n  }\n"
        "  if {[$sb_block findNet $sb_net] eq {NULL}} {\n"
        "    puts SB_PROBE_ERROR=Reported_timing_net_absent:$sb_name\n"
        '    error "Reported timing net absent from database: $sb_name"\n  }\n'
        "  lappend sb_found $sb_net\n}\n"
        "gui::clear_highlights 1\nforeach sb_name $sb_nets sb_net $sb_found {\n"
        "  gui::highlight_net $sb_net 1\n"
        "  puts SB_TIMING_NET=$sb_name\n}\nputs SB_TIMING_PATH_READY\n"
    )


def _layout_technology(path: Path) -> str | None:
    """The technology a Magic layout file says it is drawn in."""
    with path.open(encoding="utf-8", errors="replace") as source:
        found = MAGIC_TECHNOLOGY.match(source.read(4096))
    return found[1] if found else None


def _named_nodes(request: ToolLaunchRequest, root: Path, projects: ProjectService) -> list[str]:
    """The process nodes the request and the project name, the one to use first."""
    names = [request.pdk] if request.pdk else []
    if request.tool in {"magic", "xschem"}:
        for path in project_files(root):
            descriptor = projects.open(str(path)).descriptor
            names += [descriptor[part]["pdk"] for part in ("layout", "analog", "asic")
                      if descriptor.get(part, {}).get("pdk")]
    return list(dict.fromkeys(names))


def process_node(request: ToolLaunchRequest, root: Path, relative: str | None,
                 projects: ProjectService) -> str | None:
    """The process node whose files the tool opens with, or None for a tool without one.

    A result of a chip build belongs to the node it was built for. Otherwise the request or the
    project names the node, and a Magic layout names its own technology. Magic cannot start
    without a technology: it takes SKY130, but only when nothing names another node.
    """
    built = pdks.node_of_output(root / relative, root) if relative else None
    if built:
        return built.id
    named = _named_nodes(request, root, projects)
    if request.tool != "magic":
        return named[0] if named else None
    if relative and relative.lower().endswith(".mag"):
        technology = _layout_technology(root / relative)
        drawn = next((node for node in pdks.NODES.values()
                      if node.physical and node.physical.magic_tech == technology), None)
        if technology and not drawn:
            raise ProjectError(f"{relative} is drawn in the Magic technology {technology}, and "
                               "NanoMuck has no process node for it.")
        if drawn and named and drawn.id not in named:
            other = pdks.node(named[0])
            raise ProjectError(
                f"{relative} is drawn for {drawn.title} (its second line says tech {technology}), "
                f"but the project uses {other.title if other else named[0]}. Layers of one "
                "process mean nothing in another: open a layout of the project's own process, "
                "or change the process in the project settings.")
        if drawn:
            return drawn.id
    return named[0] if named else "sky130A"


async def _present(node: pdks.Node, paths: list[str], runtime: Runtime) -> list[str]:
    for path in paths:
        if not await runtime.path_is_file(path):
            raise ProjectError(
                f"The {node.title} PDK is missing {path}. {pdks.install_hint(node)}")
    return paths


@dataclass(frozen=True)
class Start:
    """What a native tool opens with."""

    program: str  # its name, or a full path in the runtime
    pdk: str | None  # the process node
    root: str  # the folder with its kit (PDK_ROOT)
    files: list[str]  # the files of the kit that the tool starts with
    notice: str | None = None  # what to tell the person
    logs: tuple[str, ...] = ()  # the first lines of "Raw output"
    answered: bool = False  # the program has said its version already


async def magic_start(pdk: str | None, runtime: Runtime) -> Start:
    """The Magic of a process node, with the start-up file of its kit."""
    node = pdks.node(pdk) if pdk else None
    if node is None or node.physical is None:
        raise ProjectError(f"Magic cannot open a layout of {node.title if node else pdk}: "
                           "NanoMuck has no Magic files for this process.")
    magic = await pdks.magic_for(node.id, runtime)
    if not node.newer_magic or magic.program != node.newer_magic.program:
        await _present(node, [magic.configuration], runtime)
    return Start(magic.program, node.id, magic.root, [magic.configuration], magic.warning,
                 (f"[nanomuck] Magic {magic.version} for {node.title}",) if magic.version else (),
                 magic.version is not None)


async def tool_files(tool: str, pdk: str | None, runtime: Runtime) -> list[str]:
    """The files of the process node a drawing tool starts with, each checked to be there:
    Xschem's configuration, or KLayout's technology and layer names. Magic: ``magic_start``."""
    node = pdks.node(pdk) if pdk else None
    if tool == "klayout" and node and node.physical:
        files = pdks.physical_files(node.id, runtime)
        return await _present(
            node, [files["KLayout technology"], files["KLayout layer names"]], runtime)
    if tool == "xschem" and node and node.analog and node.analog.xschemrc:
        root = pdks.pdk_root(node.id, runtime)
        return await _present(node, [f"{root}/{node.id}/{node.analog.xschemrc}"], runtime)
    return []


async def node_files(request: ToolLaunchRequest, root: Path, relative: str | None,
                     projects: ProjectService, runtime: Runtime) -> Start:
    """The process node a tool opens with, the files it starts with, and what to tell the person.

    KLayout can show a finished layout without a process kit: the layers then have numbers and no
    names, and the person is told. A new drawing, and every other tool, needs the kit.
    """
    pdk = process_node(request, root, relative, projects)
    if request.tool == "magic":
        return await magic_start(pdk, runtime)
    notice = None
    try:
        files = await tool_files(request.tool, pdk, runtime)
        if not files and request.tool in {"klayout", "xschem", "gtkwave"}:
            pdk = None  # opened without a kit: the window must not name one
    except ProjectError as error:
        if request.tool != "klayout" or not relative:
            raise
        pdk, files = None, []
        notice = f"Opened without the layer names of the process. {error}"
    return Start(request.tool, pdk, pdks.pdk_root(pdk, runtime), files, notice)


@contextmanager
def project_tools(root: Path):
    """What the project asks for in Design suite counts for everything started in here."""
    with ExitStack() as scope:
        try:
            scope.enter_context(suite_scope(str(root)))
        except ProjectError:
            raise
        except ValueError as error:
            raise ProjectError(
                f"{suite_name(root)} cannot be read, so NanoMuck does not know which tools this "
                "project asks for. Repair the file, or delete it and choose the tools again under "
                f"Design suite. {error}") from error
        yield


async def with_program(request: ToolLaunchRequest, start: Start, relative: str | None,
                       runtime: Runtime, missing: str) -> Start:
    """``start`` with the program the project asks for, or the reason why it cannot be started."""
    tool = request.tool
    name, wish = tool_title(tool), runtime.project_wish(tool)
    node = pdks.node(start.pdk) if start.pdk else None
    if wish != "off" and node and node.toolchain and (
            tool == "magic" or tool == "openroad" and relative):
        return start if wish is None else replace(start, notice=(
            f"{node.title} always opens with the {name} of its own LibreLane. The one chosen "
            "under Design suite is not used here."))
    if start.answered:
        return start
    answer = await runtime.tool_answer(tool)
    if answer.state == "missing":
        raise ProjectError(f"{tool} {missing}")
    if answer.state != "ready":
        raise ProjectError(f"{not_ready(name, answer)} " + (
            "Try again." if answer.state == "no_answer" else "Change that under Design suite."))
    return replace(start, program=runtime.project_program(tool))


async def cell_library(pdk: str | None, scl: str | None, runtime: Runtime) -> str:
    """The timing file (Liberty) of a cell library at the typical corner of its process node."""
    node = pdks.node(pdk) if pdk else None
    if node is None or node.physical is None or not scl:
        raise ProjectError("This view needs a process node and its cell library. Choose them in "
                           "the project settings (asic.pdk and asic.scl).")
    path = node.physical.typical_liberty.get(scl)
    if path is None:
        raise ProjectError(f"{scl} is not a cell library of {node.title}. Its libraries: "
                           f"{', '.join(node.physical.typical_liberty)}.")
    return (await _present(
        node, [f"{pdks.pdk_root(node.id, runtime)}/{node.id}/{path}"], runtime))[0]


async def node_command(tool: str, pdk: str | None, command: list[str], root: Path,
                       runtime: Runtime, projects: ProjectService) -> list[str]:
    """``command`` with the tools of the process node. A node with its own toolchain is drawn with
    its own Magic, and its builds are databases that the runtime's OpenROAD is too old to read.
    Every other tool is the runtime's."""
    node = pdks.node(pdk) if pdk else None
    if node is None or node.toolchain is None or tool not in {"magic", "openroad"}:
        return command
    if not await pdks.own_toolchain_ready(node, runtime):
        raise ProjectError(
            f"{node.title} needs the {'Magic' if tool == 'magic' else 'OpenROAD'} of its own "
            f"LibreLane {node.toolchain.librelane}, which is not downloaded on this computer yet. "
            "The first ASIC build on this process downloads it.")
    script = root / ".wafersmith" / "tools" / pdks.OWN_TOOLCHAIN_SCRIPT
    script.parent.mkdir(parents=True, exist_ok=True)
    projects._atomic_write(  # noqa: SLF001
        script, pdks.own_toolchain_script().read_text(encoding="utf-8"))
    return pdks.own_toolchain_command(node, "exec", *command,
                                      script=script.relative_to(root).as_posix())


class InteractiveToolManager:
    def __init__(self, runtime: Runtime, projects: ProjectService) -> None:
        self.runtime = runtime
        self.projects = projects
        self._launches: dict[str, ToolLaunch] = {}
        self._tasks: dict[str, asyncio.Task[None]] = {}
        self._cancel: dict[str, asyncio.Event] = {}

    async def launch(self, request: ToolLaunchRequest) -> ToolLaunch:
        validate_waveform_request(request)
        if request.tool == "yosys":
            raise ProjectError("Use the embedded native gate view for Yosys schematics")
        root = Path(request.projectRoot).expanduser().resolve(strict=True)
        if not root.is_dir():
            raise ProjectError("Project root is not a directory")
        with project_tools(root):
            return await self._start(request, root)

    async def _start(self, request: ToolLaunchRequest, root: Path) -> ToolLaunch:
        relative: str | None = None
        if request.path:
            target = self.projects._inside_root(str(root), request.path)  # noqa: SLF001
            if not target.is_file():
                raise ProjectError("The selected tool input does not exist")
            if target.suffix.lower() not in EXTENSIONS[request.tool]:
                kind = target.suffix or "this file type"
                raise ProjectError(f"{request.tool} cannot open {kind}")
            relative = target.relative_to(root).as_posix()
        start = await node_files(request, root, relative, self.projects, self.runtime)
        start = await with_program(request, start, relative, self.runtime,
                                   "is not available in the selected runtime")
        launch_id = f"tool-{uuid4().hex[:12]}"
        folder, named, files = "", relative, start.files
        # The script of a node with its own tools counts every file from the main folder.
        if request.tool == "magic" and relative and files and not (
                start.pdk and pdks.NODES[start.pdk].toolchain):
            folder = magic_parts.start_folder(root, relative)
        if folder:
            begin = self._beside(root, launch_id, files[0], folder)
            named = Path(relative).name
            named = f"./{named}" if named.startswith("-") else named
            files = [posixpath.relpath(begin, folder), *files[1:]]
        command = self._command(request.tool, named, files, start.program)
        if start.files:  # the kits' start-up files look for themselves through these two
            command = ["env", f"PDK_ROOT={start.root}", f"PDK={start.pdk}", *command]
        if request.tool != "openroad" or relative:
            command = await node_command(request.tool, start.pdk, command, root, self.runtime,
                                         self.projects)
        launch = ToolLaunch(
            id=launch_id,
            tool=request.tool,
            status="starting",
            command=command,
            projectRoot=str(root),
            path=relative,
            pdk=start.pdk,
            logs=list(start.logs),
            error=start.notice,
        )
        cancel = asyncio.Event()
        self._launches[launch.id] = launch
        self._cancel[launch.id] = cancel
        self._tasks[launch.id] = asyncio.create_task(self._run(launch, root / folder, cancel))
        return launch.model_copy(deep=True)

    def _beside(self, root: Path, launch_id: str, kit_file: str, folder: str) -> str:
        begin = root / ".wafersmith" / "embedded" / f"{launch_id}.magicrc"
        begin.parent.mkdir(parents=True, exist_ok=True)
        self.projects._atomic_write(  # noqa: SLF001
            begin, magic_parts.start_file(kit_file, folder))
        return begin.relative_to(root).as_posix()

    def get(self, launch_id: str) -> ToolLaunch | None:
        launch = self._launches.get(launch_id)
        return launch.model_copy(deep=True) if launch else None

    async def cancel(self, launch_id: str) -> ToolLaunch | None:
        launch = self._launches.get(launch_id)
        if not launch:
            return None
        if launch.status in {"starting", "running"}:
            self._cancel[launch_id].set()
        return launch.model_copy(deep=True)

    @staticmethod
    def _command(tool: str, relative: str | None, files: list[str] | None = None,
                 program: str | None = None) -> list[str]:
        """``files`` and ``program``: those of ``Start``. No ``program``: the one of that name."""
        program = program or tool
        if tool == "xschem":
            return [program, *(["--rcfile", files[0]] if files else []),
                    *([relative] if relative else [])]
        if tool == "magic" and files:
            return [program, "-rcfile", files[0], *([relative] if relative else [])]
        if tool == "klayout":
            return [program, *(["-nn", files[0], "-l", files[1]] if files else []),
                    *([relative] if relative else [])]
        if tool == "gtkwave" and relative:
            return [program, f"./{relative}" if relative.startswith("-") else relative]
        if tool == "openroad":
            return [program, "-gui", *(["-db", relative] if relative else [])]
        raise ProjectError("Unsupported interactive tool or missing input")

    async def _run(self, launch: ToolLaunch, root: Path, cancel: asyncio.Event) -> None:
        launch.status = "running"

        async def on_output(line: str) -> None:
            launch.logs.append(line)
            if len(launch.logs) > 1000:
                del launch.logs[: len(launch.logs) - 1000]

        try:
            result = await self.runtime.run(launch.command, root, on_output, cancel)
            if result.cancelled:
                launch.status = "cancelled"
            elif result.returncode == 0:
                launch.status = "exited"
            else:
                launch.status = "failed"
                launch.error = f"{launch.tool} exited with code {result.returncode}"
        except (OSError, RuntimeError) as error:
            launch.status = "failed"
            launch.error = str(error)


class EmbeddedToolManager:
    """Run one real EDA GUI on a private WSL X display streamed into the IDE."""

    def __init__(self, runtime: Runtime, projects: ProjectService) -> None:
        self.runtime = runtime
        self.projects = projects
        self._launch: ToolLaunch | None = None
        self._task: asyncio.Task[None] | None = None
        self._cancel = asyncio.Event()
        self._root: Path | None = None
        self._notice: str | None = None
        self._starting = asyncio.Lock()

    @staticmethod
    def _free_local_port() -> int:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
            listener.bind(("127.0.0.1", 0))
            return int(listener.getsockname()[1])

    async def _session_addresses(self) -> tuple[int, int, int]:
        # A daemon restart may leave an earlier WSL GUI alive. Never reuse its
        # X display or fixed noVNC ports for a new, read-only inspection.
        for _ in range(32):
            display = 96 + secrets.randbelow(900)
            if not await self.runtime.path_is_file(f"/tmp/.X{display}-lock"):
                break
        else:
            raise ProjectError("No free native display is available in WSL")
        vnc_port = self._free_local_port()
        web_port = self._free_local_port()
        while web_port == vnc_port:
            web_port = self._free_local_port()
        return display, vnc_port, web_port

    async def launch(self, request: ToolLaunchRequest) -> ToolLaunch:
        """One start at a time: a start takes seconds until it is recorded, and of two at the same
        moment the first tool would run on with nobody able to reach it."""
        async with self._starting:
            root = Path(request.projectRoot).expanduser().resolve(strict=True)
            if not root.is_dir():
                raise ProjectError("Project root is not a directory")
            with project_tools(root):
                return await self._start(request, root)

    async def _start(self, request: ToolLaunchRequest, root: Path) -> ToolLaunch:
        validate_waveform_request(request)
        if self._launch and self._launch.status in {"starting", "running"}:
            raise ProjectError("Close the current embedded tool before opening another one")
        if self.runtime.status().type != "wsl" or self.runtime.status().status != "available":
            raise ProjectError("Embedded EDA tools require the managed WSL runtime")
        dependencies = (
            ("Xvfb", "/usr/bin/Xvfb"),
            ("x11vnc", "/usr/bin/x11vnc"),
            ("noVNC", "/usr/share/novnc/vnc.html"),
            ("websockify", "/usr/bin/websockify"),
            ("xdotool", "/usr/bin/xdotool"),
        )
        missing = [name for name, path in dependencies if not await self.runtime.path_is_file(path)]
        if missing:
            raise ProjectError(
                f"Embedded tool display is missing {', '.join(missing)}. "
                "Run the updated managed WSL setup to add it."
            )
        if request.tool == "yosys":
            for name, path in (("Graphviz", "/usr/bin/dot"), ("xdot", "/usr/bin/xdot")):
                if not await self.runtime.path_is_file(path):
                    raise ProjectError(f"Native Yosys view needs {name} in the managed WSL runtime")
            for name, value in (("cell library", request.scl), ("top module", request.top)):
                if not value or not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_$]*", value):
                    raise ProjectError(f"Choose a valid {name} for the native Yosys view")
            if request.focus and not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_$]*", request.focus):
                raise ProjectError("The chosen cell must be the name of an instance")
        relative: str | None = None
        if request.path:
            target = self.projects._inside_root(str(root), request.path)  # noqa: SLF001
            if not target.is_file() or target.suffix.lower() not in EXTENSIONS[request.tool]:
                raise ProjectError(f"{request.tool} cannot open the requested project file")
            if request.tool == "yosys" and not target.name.endswith(".nl.v"):
                raise ProjectError("Select a synthesized .nl.v netlist for native Yosys")
            relative = target.relative_to(root).as_posix()
        if request.tool == "yosys" and not relative:
            raise ProjectError("Select a synthesized .nl.v netlist for native Yosys")
        start = await node_files(request, root, relative, self.projects, self.runtime)
        start = await with_program(request, start, relative, self.runtime,
                                   "is not installed in the managed runtime")
        pdk, files = start.pdk, start.files
        if request.tool == "yosys":
            files = [await cell_library(pdk, request.scl, self.runtime)]
        source = (
            Path(__file__).resolve().parent / "resources" / "runtime" / "embedded-tool-session.sh"
        )
        if not source.is_file():
            source = (
                Path(__file__).resolve().parents[2]
                / "runtime"
                / "linux"
                / "embedded-tool-session.sh"
            )
        if not source.is_file():
            raise ProjectError("The embedded tool launcher is missing from this installation")
        if request.tool == "gtkwave" and not re.search(
            r"(?m)^\s*gtkwave\)", source.read_text(encoding="utf-8")
        ):
            raise ProjectError("GTKWave launcher is outdated; update the desktop build")
        launch_id = f"embed-{uuid4().hex[:12]}"
        display, vnc_port, web_port = await self._session_addresses()
        script = root / ".wafersmith" / "embedded" / f"{launch_id}.sh"
        script.parent.mkdir(parents=True, exist_ok=True)
        self.projects._atomic_write(script, source.read_text(encoding="utf-8"))  # noqa: SLF001
        probe_script = ""
        beside: list[str] = []
        width, height, window_width, window_height = screen_and_window(request)
        if request.tool in {"xschem", "magic"}:
            control = script.with_suffix(".focus")
            tcl = script.with_suffix(".tcl")
            if request.focus:
                self.projects._atomic_write(control, signal_name(request.focus))
            probe = native_probe_script(request.tool, control.relative_to(root).as_posix())
            if request.tool == "magic":
                # Magic goes on with its built-in layers when it cannot read a technology file:
                # ``get`` compares what it really loaded.
                probe += MAGIC_KEYS + MAGIC_CONSOLE.format(
                    width=width, height=height - window_height, top=window_height
                ) + MAGIC_SAVE + (
                    "after 1000 {catch {\n"
                    "  set sb_handle [open [file rootname $sb_probe_file].technology w]\n"
                    "  puts $sb_handle [tech name]\n"
                    "  close $sb_handle\n"
                    "}}\n"
                )
            self.projects._atomic_write(tcl, probe)  # noqa: SLF001
            probe_script = tcl.relative_to(root).as_posix()
            if request.tool == "magic" and relative and files:
                folder = magic_parts.start_folder(root, relative)
                if folder:
                    begin = script.with_suffix(".magicrc")
                    self.projects._atomic_write(  # noqa: SLF001
                        begin, magic_parts.start_file(files[0], folder))
                    beside = [folder, begin.relative_to(root).as_posix()]
        elif request.tool == "klayout" and request.focus:
            # Open the layout on one DRC finding: zoom box, marker database loaded.
            if not relative or not re.fullmatch(
                    r"-?\d+(\.\d+)?(,-?\d+(\.\d+)?){3}", request.focus):
                raise ProjectError("KLayout focus must be a GDS file and a box x1,y1,x2,y2")
            markers = None
            if request.markers:
                target = self.projects._inside_root(str(root), request.markers)  # noqa: SLF001
                if not target.is_file() or target.suffix.lower() not in {".lyrdb", ".xml"}:
                    raise ProjectError("Markers must be a KLayout .lyrdb report in the project")
                markers = target.relative_to(root).as_posix()
            from nanomuckd.drc_findings import klayout_focus_macro

            macro = script.with_suffix(".rb")
            self.projects._atomic_write(macro, klayout_focus_macro(  # noqa: SLF001
                relative, markers, [float(value) for value in request.focus.split(",")]))
            probe_script = macro.relative_to(root).as_posix()
        elif request.tool == "klayout":
            if relative and (root / relative).stat().st_size > ALL_LEVELS_LIMIT:
                start = replace(start, logs=(*start.logs, (
                    f"[nanomuck] {relative} is large, so KLayout first draws only its top level.")))
            else:
                from nanomuckd.drc_findings import klayout_start_macro

                macro = script.with_suffix(".rb")
                self.projects._atomic_write(macro, klayout_start_macro())  # noqa: SLF001
                probe_script = macro.relative_to(root).as_posix()
        elif request.tool == "openroad" and (request.focus or request.focusNets):
            # Treat pin names as Tcl data, never as executable Tcl or glob patterns.
            if request.focus and not re.fullmatch(
                r"[A-Za-z_][A-Za-z0-9_./:\[\]$-]{0,255}", request.focus
            ):
                raise ProjectError("Unsupported native timing pin name")
            if any(
                not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_./:\[\]$-]{0,255}", name)
                for name in request.focusNets
            ):
                raise ProjectError("Unsupported native timing net name")
            tcl = script.with_suffix(".tcl")
            library = await cell_library(pdk, request.scl, self.runtime)
            if request.focusNets:
                self.projects._atomic_write(tcl, timing_net_script(library, request.focusNets))
            else:
                self.projects._atomic_write(
                    tcl,
                    f"read_liberty {{{library}}}\nset sb_pin {{{request.focus}}}\n"
                    "if {[llength [get_pins -quiet $sb_pin]] == 0 && "
                    "[llength [get_pins -quiet ${sb_pin}/D]] > 0} {set sb_pin ${sb_pin}/D}\n"
                    "if {[llength [get_pins -quiet $sb_pin]] == 0 && "
                    "[llength [get_ports -quiet $sb_pin]] == 0} {\n"
                    "  puts {SB_PROBE_ERROR=Timing pin not found in this database}\n"
                    "} else {\n"
                    "  display_timing_cone $sb_pin -fanin\n"
                    "  puts SB_PROBE_READY=$sb_pin\n}\n",
                )
            probe_script = tcl.relative_to(root).as_posix()
        command = [
            "bash",
            script.relative_to(root).as_posix(),
            request.tool,
            relative or "",
            str(display),
            str(vnc_port),
            str(web_port),
            launch_id,
            request.scl or "",
            request.top or "",
            request.focus or "",
            probe_script,
            pdk or "",
            start.root,
            files[0] if files else "",
            files[1] if len(files) > 1 else "",
            start.program if start.program != request.tool else "",
            *map(str, (width, height, window_width, window_height)),
            *beside,
        ]
        if request.tool != "openroad" or relative:
            command = await node_command(request.tool, pdk, command, root, self.runtime,
                                         self.projects)
        self._launch = ToolLaunch(
            id=launch_id,
            tool=request.tool,
            status="starting",
            command=command,
            projectRoot=str(root),
            path=relative,
            pdk=pdk,
            logs=list(start.logs),
            error=start.notice,
        )
        self._notice = start.notice
        self._root = root
        self._cancel = asyncio.Event()
        self._task = asyncio.create_task(self._run(self._launch, root, self._cancel, web_port))
        return self._launch.model_copy(deep=True)

    def get(self, launch_id: str) -> ToolLaunch | None:
        if not self._launch or self._launch.id != launch_id:
            return None
        if self._root and self._launch.tool in {"xschem", "magic"}:
            selection = self._root / ".wafersmith" / "embedded" / f"{launch_id}.selected"
            try:
                if selection.is_file() and selection.stat().st_size <= 32768:
                    nets = selection.read_text(encoding="utf-8").splitlines()
                    self._launch.selectedNets = list(
                        dict.fromkeys(signal_name(net) for net in nets if net.strip())
                    )[:100]
            except (OSError, ProjectError, UnicodeError):
                self._launch.selectedNets = []
        if self._launch.tool == "magic" and self._launch.error in (None, self._notice):
            self._launch.error = self._wrong_technology(launch_id) or self._notice
        return self._launch.model_copy(deep=True)

    def _wrong_technology(self, launch_id: str) -> str | None:
        """Why the layers in the open Magic window are not those of the process, or None."""
        node = pdks.node(self._launch.pdk) if self._launch and self._launch.pdk else None
        if self._root is None or node is None or node.physical is None:
            return None
        report = self._root / ".wafersmith" / "embedded" / f"{launch_id}.technology"
        try:
            loaded = report.read_text(encoding="utf-8").strip()[:80]
        except (OSError, UnicodeError):
            return None  # not written yet
        if not loaded or loaded == node.physical.magic_tech:
            return None
        return (f"Magic loaded the technology {loaded} and not {node.physical.magic_tech}, so the "
                f"layers shown are not those of {node.title}. Do not draw or check in this window. "
                "Raw output shows what Magic printed.")

    def probe_net(self, launch_id: str, signal: str) -> ToolLaunch:
        launch = self.get(launch_id)
        if not launch or launch.status != "running" or launch.tool not in {"magic", "xschem"}:
            raise ProjectError("Open a native Xschem or Magic session before probing a net")
        target = self.projects._inside_root(
            launch.projectRoot, f".wafersmith/embedded/{launch_id}.focus"
        )
        self.projects._atomic_write(target, signal_name(signal))
        return launch

    async def stop(self, launch_id: str) -> ToolLaunch | None:
        launch = self._launch
        if not launch or launch.id != launch_id:
            return None
        if launch.status not in {"starting", "running"}:
            return launch.model_copy(deep=True)
        if self._root:
            pid_file = f"/tmp/nanomuck-embedded-{launch.id}.pid"
            await self.runtime.run(
                [
                    "bash",
                    "-lc",
                    'if test -f "$1"; then kill -TERM "$(cat "$1")"; fi',
                    "nanomuck",
                    pid_file,
                ],
                self._root,
                lambda _: asyncio.sleep(0),
                asyncio.Event(),
            )
        self._cancel.set()
        if self._task:
            try:
                await asyncio.wait_for(self._task, timeout=5)
            except TimeoutError:
                pass
        launch.status = "cancelled"
        launch.viewerUrl = None
        return launch.model_copy(deep=True)

    async def shutdown(self) -> None:
        if self._launch and self._launch.status in {"starting", "running"}:
            await self.stop(self._launch.id)

    async def _run(
        self, launch: ToolLaunch, root: Path, cancel: asyncio.Event, web_port: int
    ) -> None:
        async def on_output(line: str) -> None:
            if line.startswith("SB_EMBED_PASSWORD="):
                password = quote(line.partition("=")[2], safe="")
                launch.viewerUrl = (
                    f"http://127.0.0.1:{web_port}/vnc.html?"
                    f"autoconnect=1&resize=scale&password={password}"
                )
                return
            if line == "SB_EMBED_READY":
                launch.status = "running"
                return
            if line == "SB_SELECTION_CLEAR":
                launch.selectedNets = []
                return
            if line.startswith("SB_SELECTION="):
                try:
                    net = signal_name(line.partition("=")[2])
                except ProjectError:
                    return
                if net not in launch.selectedNets and len(launch.selectedNets) < 100:
                    launch.selectedNets.append(net)
                return
            if line.startswith("SB_PROBE_ERROR="):
                launch.error = line.partition("=")[2]
            if line.strip():
                launch.logs.append(line)
                if len(launch.logs) > 1000:
                    del launch.logs[: len(launch.logs) - 1000]

        try:
            result = await self.runtime.run(launch.command, root, on_output, cancel)
            if cancel.is_set() or result.cancelled:
                launch.status = "cancelled"
            elif result.returncode == 0:
                launch.status = "exited"
            else:
                launch.status = "failed"
                launch.error = f"{launch.tool} exited with code {result.returncode}"
            launch.viewerUrl = None
        except (OSError, RuntimeError) as error:
            launch.status = "failed"
            launch.error = str(error)
            launch.viewerUrl = None
