"""Portable tool intent, private machine bindings and inert, verified project bundles."""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import json
import os
import re
import shutil
import stat
import tempfile
import threading
import unicodedata
import zlib
from pathlib import Path, PurePosixPath
from uuid import uuid4
from zipfile import ZIP_DEFLATED, BadZipFile, ZipFile

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from nanomuckd import earlier_name
from nanomuckd.default_folder import default_projects_folder
from nanomuckd.projects import ProjectError, service
from nanomuckd.projects.parent_folder import refuse_inside_project
from nanomuckd.projects.project_file import is_project_file
from nanomuckd.runtime.base import ToolAnswer

MANIFEST = "nanomuck-suite.json"
BUNDLE = "nanomuck-bundle.json"
MAX_ENTRIES = 2000 + 3  # what an export takes, the tool requirements and the two files it adds
STAGING = ".sb-import-"
ASK_AGAIN = "Ask the sender to share it again."
BINDINGS = ".wafersmith/local/tool-bindings.json"


def suite_name(root):
    """The file with the tool requirements; an old project keeps the one that it has."""
    return earlier_name.kept_name(root, MANIFEST, earlier_name.SUITE)


def binding_path(root):
    """Never read executable bindings from a shared project, even a plain USB copy."""
    configured = os.environ.get("NANOMUCK_SETTINGS_DIR")
    base = (
        Path(configured)
        if configured
        else (Path(os.environ.get("LOCALAPPDATA", str(Path.home() / ".config"))) / "NanoMuck")
    )
    identity = hashlib.sha256(os.path.normcase(str(Path(root).resolve())).encode()).hexdigest()
    return base / "tool-bindings" / f"{identity}.json"


def runtime_generation(root):
    """The record of the last exact tool version that the program installed, or None.

    It describes the Linux environment, which NanoMuck takes over from Wafersmith: without a
    record of its own the one of that program counts, so that its builds stay current. Read only.
    """
    own = binding_path(root).parent.parent / "runtime-generation.json"
    if own.is_file() or os.environ.get("NANOMUCK_SETTINGS_DIR"):
        return own if own.is_file() else None
    earlier = own.parent.parent / "Wafersmith" / own.name
    return earlier if earlier.is_file() else None


def validate_bindings(bindings):
    if not isinstance(bindings, dict) or set(bindings) - TOOL_IDS:
        raise ProjectError("The saved places of the tools name a tool that NanoMuck does not know")
    for tool, value in bindings.items():
        if (
            not isinstance(value, str)
            or not value
            or len(value) > 512
            or any(ord(char) < 32 for char in value)
            or value.startswith("-")
            or (not value.startswith("/") and not re.fullmatch(r"[\w.+-]+", value))
        ):
            raise ProjectError(
                f"{tool_title(tool)}: write the place of the program inside Linux, for example "
                f"/usr/bin/{tool}, or leave the field empty."
            )
    return bindings


def tool_title(tool):
    return next((row[1] for row in CATALOGUE if row[0] == tool), tool)


def read_bindings(root):
    path = binding_path(root)
    return validate_bindings(json.loads(path.read_text())) if path.exists() else {}


CATALOGUE = [
    (
        "iverilog",
        "Icarus Verilog",
        "RTL",
        "Integrated compile/vvp simulation; SystemVerilog coverage depends on Icarus",
        "https://steveicarus.github.io/iverilog/",
    ),
    ("vvp", "Icarus vvp", "RTL", "Icarus simulation runtime; install with matching compiler",
     "https://steveicarus.github.io/iverilog/"),
    (
        "verilator",
        "Verilator",
        "RTL",
        "Integrated simulation and lint",
        "https://verilator.org/guide/latest/install.html",
    ),
    (
        "gtkwave",
        "GTKWave",
        "RTL",
        "External viewer; IDE has an internal VCD viewer",
        "https://gtkwave.github.io/gtkwave/",
    ),
    (
        "ngspice",
        "ngspice",
        "Analog",
        "Integrated transient/DC/AC and extraction benches",
        "https://ngspice.sourceforge.io/download.html",
    ),
    (
        "xschem",
        "Xschem",
        "Analog",
        "Integrated native schematic session",
        "https://xschem.sourceforge.io/stefan/index.html",
    ),
    (
        "yosys",
        "Yosys",
        "Formal / synthesis",
        "Integrated synthesis, bounded formal and equivalence; coverage limits apply",
        "https://yosyshq.readthedocs.io/projects/yosys/en/latest/getting_started/installation.html",
    ),
    (
        "sta",
        "OpenSTA",
        "Timing",
        "Flow reports and explicit standalone netlist/Liberty/SDC analysis",
        "https://github.com/The-OpenROAD-Project/OpenSTA",
    ),
    (
        "openroad",
        "OpenROAD",
        "Physical",
        "Integrated physical flow and native inspection",
        "https://openroad.readthedocs.io/en/latest/",
    ),
    (
        "librelane",
        "LibreLane / OpenLane 2",
        "Physical",
        "Integrated flow; use its matched dependency/PDK bundle",
        "https://librelane.readthedocs.io/en/latest/",
    ),
    (
        "openlane",
        "OpenLane",
        "Physical",
        "External legacy/alternative executable; not interchangeable with LibreLane",
        "https://openlane2.readthedocs.io/en/latest/",
    ),
    (
        "klayout",
        "KLayout",
        "GDS / verification",
        "Integrated native layout and rule checks",
        "https://www.klayout.de/build.html",
    ),
    (
        "magic",
        "Magic",
        "Layout / extraction",
        "Integrated DRC and extraction",
        "https://opencircuitdesign.com/magic/",
    ),
    ("netgen", "Netgen", "LVS", "Integrated LVS", "https://opencircuitdesign.com/netgen/"),
    (
        "cace",
        "CACE",
        "Characterization",
        "Integrated configured characterization",
        "https://cace.readthedocs.io/en/latest/",
    ),
    (
        "python3",
        "Python",
        "Analysis / RISC-V",
        "User analysis scripts; not automatically executed from bundles",
        "https://www.python.org/downloads/",
    ),
    (
        "riscv64-unknown-elf-gcc",
        "RISC-V GCC",
        "RISC-V",
        "Firmware toolchain requirement; board/ISA coverage is project-specific",
        "https://github.com/riscv-collab/riscv-gnu-toolchain",
    ),
]
TOOL_IDS = {row[0] for row in CATALOGUE}
PRESETS = {
    "rtl": ["verilator", "yosys"],
    "analog": ["ngspice", "xschem", "magic", "netgen", "klayout", "cace"],
    "formal": ["verilator", "yosys"],
    "riscv": ["verilator", "yosys", "riscv64-unknown-elf-gcc", "python3"],
    "mixed": [
        "verilator",
        "yosys",
        "librelane",
        "openroad",
        "ngspice",
        "xschem",
        "magic",
        "netgen",
        "klayout",
    ],
}


class Requirement(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool = True
    version: str = Field(default="auto", min_length=1, max_length=160)


class SuiteManifest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    schemaVersion: int = Field(default=1, ge=1, le=1)
    name: str = Field(default="Project toolchain", min_length=1, max_length=100)
    tools: dict[str, Requirement] = Field(default_factory=dict, max_length=32)


def digest(data):
    return hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()


def validate_manifest(data):
    tools = data.get("tools") if isinstance(data, dict) else None
    if isinstance(tools, dict):  # an emptied version field means the version that is there
        data = {**data, "tools": {
            name: {**row, "version": "auto"}
            if isinstance(row, dict) and row.get("version") == "" else row
            for name, row in tools.items()}}
    try:
        value = SuiteManifest.model_validate(data).model_dump()
    except ValidationError as error:
        place = error.errors()[0]["loc"]
        where = (f"{tool_title(place[1])}, field {place[-1]}" if len(place) > 2
                 else f"field {place[0]}" if place else "the file")
        raise ProjectError(
            f"The list of tools cannot be used: {where} has a wrong value."
        ) from error
    if set(value["tools"]) - TOOL_IDS:
        raise ProjectError("Unknown tool ID in suite manifest")
    return value


def safe_bundle_path(name):
    path = PurePosixPath(name)
    if (
        not name
        or "\\" in name
        or path.is_absolute()
        or ":" in name
        or any(ord(char) < 32 for char in name)
        or any(part in {"", ".", ".."} for part in name.split("/"))
    ):
        raise ProjectError(f"This name does not work on every computer: {shown(name)}")
    if any(
        part.endswith((" ", "."))
        or re.fullmatch(r"(?i)(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?", part)
        for part in path.parts
    ):
        raise ProjectError(f"This name does not work on every computer: {shown(name)}")
    ending = path.suffix.lower()
    if ending in {".pem", ".key", ".p12", ".pfx"} or path.name.lower() in {
        "credentials.json",
        "secrets.json",
        "token.json",
        "id_rsa",
        "id_ed25519",
        "id_ecdsa",
        "id_dsa",
    }:
        raise ProjectError("This looks like a key or a password file. It is never shared.")
    if any(part.startswith(".") for part in path.parts):
        raise ProjectError("Hidden files and folders are not shared.")
    if ending in {".exe", ".dll", ".so"}:
        raise ProjectError("Programs are not shared.")
    if ending == ".zip":
        raise ProjectError("A ZIP inside a ZIP is not shared.")
    return path


def selected_file(project, projects, name):
    safe_bundle_path(name)
    candidate = Path(project.root) / name
    root = Path(project.root)
    for part in (candidate, *candidate.parents):
        if part == root:
            break
        if part.is_symlink():
            raise ProjectError("Symbolic links cannot be shared or sent as AI context")
    path = projects._inside_root(project.root, name)
    if not path.is_file():
        raise ProjectError(f"There is no file {shown(name)} in this project")
    return path


def short_version(banner: str | None) -> str:
    """"5.020" out of "Verilator 5.020 2024-01-01 rev ..."; a banner without a number stays."""
    found = re.search(r"(?<![\w.])v?(\d+(?:\.\d+)+)", banner or "")
    return found[1] if found else (banner or "")


class DesignSuite:
    def __init__(self, projects, runtime):
        self.projects, self.runtime = projects, runtime
        self.lock = threading.Lock()

    def state(self, project):
        path = self.projects._inside_root(project.root, suite_name(project.root))
        manifest = (
            validate_manifest(json.loads(path.read_text()))
            if path.exists()
            else validate_manifest({})
        )
        bindings = read_bindings(project.root)
        return {
            "manifest": manifest,
            "sha256": digest({"manifest": manifest, "bindings": bindings}),
            "bindings": bindings,
            "catalogue": [
                dict(zip(("id", "name", "domain", "support", "url"), row, strict=True))
                for row in CATALOGUE
            ],
            "presets": PRESETS,
            "limits": "LibreLane brings its own versions of its tools; a choice here does not "
            "change those.",
        }

    def save(self, project, manifest, bindings, expected):
        manifest = validate_manifest(manifest)
        bindings = validate_bindings(bindings)
        with self.lock:
            if self.state(project)["sha256"] != expected:
                raise ProjectError("Toolchain changed; reload before saving")
            self.projects._atomic_write(
                self.projects._inside_root(project.root, suite_name(project.root)),
                json.dumps(manifest, indent=2) + "\n",
            )
            local = binding_path(project.root)
            local.parent.mkdir(parents=True, exist_ok=True)
            self.projects._atomic_write(local, json.dumps(bindings, indent=2) + "\n")
        return self.state(project)

    async def inspect(self, project):
        state = self.state(project)
        from nanomuckd import pdks
        from nanomuckd.runtime.suite import SuiteRuntime, suite_scope

        routed = SuiteRuntime(self.runtime)
        # GF180MCU can have a Magic of its own beside the one of the runtime.
        drawn = next((part["pdk"] for name in ("layout", "analog", "asic")
                      if (part := project.descriptor.get(name) or {}).get("pdk")), None)
        node = pdks.node(drawn) if drawn else None

        async def ask(tool):
            if tool == "magic" and node and node.newer_magic:
                magic = await pdks.magic_for(node.id, routed)
                if magic.version:
                    return ToolAnswer("ready", magic.version)
            return await routed.tool_answer(tool)

        async def probe(tool, requirement):
            try:
                with suite_scope(project):
                    answer = await asyncio.wait_for(ask(tool), timeout=12)
            except (OSError, ValueError, TimeoutError):
                answer = ToolAnswer("no_answer")
            version = short_version(answer.version)
            return {
                "id": tool,
                "state": answer.state,
                "available": answer.version is not None,
                "version": answer.version,
                "requested": requirement["version"],
                "matches": answer.state == "ready",
                "detail": {
                    "ready": f"Installed: {version}.",
                    "off": "Switched off.",
                    "missing": "Not installed.",
                    "other_version": f"{version} is installed. This project asks for "
                                     f"{answer.asked}.",
                    "no_answer": "It gave no answer. Try again.",
                }[answer.state],
            }

        tools = state["manifest"]["tools"]
        asked = {tool: wish for tool, wish in tools.items() if wish["enabled"]}
        needs_runner = "iverilog" in asked and "vvp" not in asked
        if needs_runner and "vvp" not in tools:  # a run takes it from this PC, so it is asked too
            asked["vvp"], needs_runner = {"version": "auto"}, False
        checks = list(await asyncio.gather(*(probe(*item) for item in asked.items())))
        if needs_runner:
            checks.append({"id": "vvp", "state": "off", "available": False, "version": None,
                           "requested": "auto", "matches": False,
                           "detail": "Icarus needs vvp too."})
        return {
            "checks": checks,
            # None: no tool is ticked, so nothing was compared.
            "requirementsMatched": all(row["matches"] for row in checks) if checks else None,
            "qualified": False,
            "runtime": self.runtime.status().model_dump(),
        }

    def export(self, project, selected, acknowledged):
        if not acknowledged:
            raise ProjectError("Review selected files and redistribution rights before sharing")
        names = list(dict.fromkeys(selected))
        if len({name.casefold() for name in names}) != len(names):
            raise ProjectError("Case-colliding filenames are not portable")
        if len(names) > 2000:
            raise ProjectError("A ZIP holds at most 2000 files. Untick some.")
        descriptor = Path(project.descriptorPath).relative_to(project.root).as_posix()
        if descriptor not in names:
            raise ProjectError("Include the project descriptor in the bundle")
        snapshots, total = {}, 0
        initial_suite = self.state(project)
        for name in names:
            safe_bundle_path(name)
            if name in {BUNDLE, "BUNDLE-README.md", MANIFEST,
                        *earlier_name.BUNDLE, *earlier_name.SUITE}:
                raise ProjectError(
                    "Reserved bundle filename; suite manifest is added automatically"
                )
            path = selected_file(project, self.projects, name)
            with path.open("rb") as handle:
                data = handle.read(64 * 1024 * 1024 - total + 1)
            total += len(data)
            if total > 64 * 1024 * 1024:
                raise ProjectError("A ZIP holds at most 64 MiB. Send large results separately.")
            snapshots[name] = data
        for name, data in snapshots.items():
            if (
                hashlib.sha256(self.projects._inside_root(project.root, name).read_bytes()).digest()
                != hashlib.sha256(data).digest()
            ):
                raise ProjectError("Inputs changed during export; save and retry")
        if self.state(project)["sha256"] != initial_suite["sha256"]:
            raise ProjectError("Toolchain changed during export; retry")
        suite = initial_suite["manifest"]
        snapshots[MANIFEST] = (json.dumps(suite, indent=2) + "\n").encode()
        manifest = {
            "schemaVersion": 1,
            "descriptor": descriptor,
            "sha256": {name: hashlib.sha256(data).hexdigest() for name, data in snapshots.items()},
            "readyForTapeout": False,
            "toolsBundled": False,
        }
        # Named after the project: the receiver's new folder takes its name from the ZIP.
        label = re.sub(r"[^A-Za-z0-9 _.-]+", "-", project.descriptor["name"])[:60].strip(" .-")
        relative = f".wafersmith/exports/{label or 'project'}-{uuid4().hex[:12]}.zip"
        target = self.projects._inside_root(project.root, relative)
        target.parent.mkdir(parents=True, exist_ok=True)
        with ZipFile(target, "x", ZIP_DEFLATED) as archive:
            for name, data in snapshots.items():
                archive.writestr(name, data)
            archive.writestr(BUNDLE, json.dumps(manifest, indent=2))
            archive.writestr(
                "BUNDLE-README.md",
                "# A project shared from NanoMuck\n\n"
                "## It is open in NanoMuck\n\n"
                "The import is done. Run the simulation first. The first run asks you, because it "
                "executes the project's own code: look at its scripts before you agree. Tools, "
                "PDKs, licenses and credentials are not included, so bind local paths and check "
                "the versions before you compare results. No fabrication acceptance is implied.\n\n"
                "## You only have the ZIP\n\n"
                "In NanoMuck, open the menu and choose **File**, then **Open a shared project "
                "(ZIP)**. It unpacks the ZIP into a new folder and opens the project there.\n",
            )
        return {
            "path": relative,
            "files": len(snapshots),
            "sha256": hashlib.sha256(target.read_bytes()).hexdigest(),
            "toolsBundled": False,
        }

    def import_bundle(self, archive_path, destination):
        """Unpack a shared ZIP into a new folder and open the project in it. Nothing of the ZIP
        runs, and one that is refused leaves nothing behind."""
        target = Path(destination).expanduser().absolute()
        parent = target.parent.resolve()
        target = parent / target.name
        if target.name in {"", ".", ".."} or target.exists():
            raise ProjectError(f"{target} exists already. Choose a new folder: an import never "
                               "writes into one that is there.")
        # The suggested projects folder is made here when it is missing, any other folder never.
        if not parent.is_dir() and os.path.normcase(parent) != os.path.normcase(
                default_projects_folder().resolve()):
            raise ProjectError(f"There is no folder {parent}. Choose a folder that exists.")
        refuse_inside_project(parent, default_projects_folder())
        source = Path(archive_path).expanduser()
        if not source.is_file():
            raise ProjectError(f"There is no file {source}. Choose the ZIP file you received.")
        made = temporary = None
        try:
            with open_bundle(source) as archive:
                manifest, names = checked_bundle(archive)
                # With the temporary name the project file is later saved through.
                refuse_long_paths(target, [*names, f".{manifest['descriptor']}.xxxxxxxx"])
                try:
                    if not parent.is_dir():
                        parent.mkdir()
                        made = parent
                    temporary = Path(tempfile.mkdtemp(prefix=STAGING, dir=parent))
                    for name in names:
                        data = read_entry(archive, name)
                        expected = manifest["sha256"].get(name)
                        if expected and hashlib.sha256(data).hexdigest() != expected:
                            raise ProjectError(f"{shown(name)} in this ZIP was changed or damaged "
                                               f"after it was shared. {ASK_AGAIN}")
                        output = temporary / name
                        output.parent.mkdir(parents=True, exist_ok=True)
                        output.write_bytes(data)
                    try:
                        self.projects.open(str(temporary / manifest["descriptor"]))
                    except ProjectError as error:  # its text repeats values of the ZIP
                        raise ProjectError(
                            f"The project file {shown(manifest['descriptor'])} in this ZIP "
                            "cannot be used by this version of NanoMuck. Ask the sender which "
                            "version they have, and to share it again.") from error
                    validate_manifest(json.loads((temporary / suite_name(temporary)).read_text()))
                    temporary.rename(target)
                except OSError as error:
                    raise ProjectError(
                        f"NanoMuck cannot write to {parent} ({error.strerror or error}). "
                        "Choose another folder, or free some disk space.") from error
            return self.projects.open(str(target / manifest["descriptor"]))
        except ProjectError:
            raise
        except (KeyError, ValueError, RuntimeError, TypeError, AttributeError) as error:
            raise ProjectError(
                f"This ZIP does not hold a NanoMuck project that can be read. {ASK_AGAIN}"
            ) from error
        finally:
            # Only the exact fresh staging directory created above, never the destination.
            if temporary and temporary.exists():
                shutil.rmtree(temporary)
            if made and not target.exists():
                with contextlib.suppress(OSError):
                    made.rmdir()


def shown(name):
    """A file name of somebody else's ZIP for a message: one line, no invisible characters."""
    text = "".join(char for char in name
                   if unicodedata.category(char)[0] != "C" and char not in "\u2028\u2029")
    return text if len(text) <= 120 else f"{text[:60]}…{text[-59:]}"


def open_bundle(source):
    try:
        return ZipFile(source)
    except BadZipFile as error:
        raise ProjectError(
            f"This is not a ZIP file, or it did not arrive whole. {ASK_AGAIN}") from error
    except OSError as error:
        raise ProjectError(
            f"NanoMuck cannot read {source} ({error.strerror or error}).") from error


def read_entry(archive, name):
    try:
        return archive.read(name)
    except (BadZipFile, zlib.error, EOFError) as error:
        raise ProjectError(f"{shown(name)} in this ZIP is damaged. {ASK_AGAIN}") from error
    except (RuntimeError, NotImplementedError) as error:
        raise ProjectError("This ZIP has a password or is packed in a way that NanoMuck does "
                           "not read. Ask the sender for the ZIP that Share project made."
                           ) from error
    except OSError as error:
        raise ProjectError(
            f"NanoMuck cannot read the ZIP file ({error.strerror or error}).") from error
    except Exception as error:  # noqa: BLE001 - lzma.LZMAError has no closer parent class
        raise ProjectError(f"{shown(name)} in this ZIP is damaged. {ASK_AGAIN}") from error


def checked_bundle(archive):
    """The manifest and the file names of a shared ZIP, after every check that unpacks nothing."""
    entries = archive.infolist()
    names = [entry.filename for entry in entries]
    # A ZIP from the program under its earlier name holds the same two lists under other names.
    pairs = zip((BUNDLE, *earlier_name.BUNDLE), (MANIFEST, *earlier_name.SUITE), strict=True)
    bundle, suite = next((pair for pair in pairs if pair[0] in names), (BUNDLE, MANIFEST))
    if bundle not in names:
        inside = min((name for name in names if is_project_file(name) and name[-1] != "/"),
                     key=len, default=None)
        if inside is None:
            raise ProjectError("There is no NanoMuck project in this ZIP. Ask the sender to use "
                               "Share project.")
        raise ProjectError(
            "This ZIP was not made with Share project in NanoMuck. Extract it to a folder and "
            f"open {shown(inside)} in it, or ask the sender to use Share project.")
    if len(names) > MAX_ENTRIES or sum(entry.file_size for entry in entries) > 65 * 1024 * 1024:
        raise ProjectError("This ZIP is too large to import: at most 2000 files and 64 MiB. Ask "
                           "the sender to leave large results out.")
    seen = set()
    for entry in entries:
        name = entry.filename
        if name.casefold() in seen:
            raise ProjectError(f"This ZIP holds {shown(name)} twice: Windows does not tell capital "
                               f"letters apart. {ASK_AGAIN}")
        seen.add(name.casefold())
        try:
            safe_bundle_path(name)
        except ProjectError as error:
            raise ProjectError(
                f"This ZIP holds {shown(name)}, which may not be unpacked: it is a hidden file, a "
                "program or a key, or its name is not safe.") from error
        if entry.is_dir() or stat.S_ISLNK(entry.external_attr >> 16):
            raise ProjectError(f"{shown(name)} in this ZIP is a link or a folder, not a file. "
                               f"{ASK_AGAIN}")
    manifest = json.loads(read_entry(archive, bundle))
    if not isinstance(manifest, dict) or manifest.get("schemaVersion") != 1:
        raise ProjectError("This ZIP was made by another version of NanoMuck, or its list of "
                           "files is damaged. Update NanoMuck, then try again.")
    hashes = manifest.get("sha256")
    descriptor = manifest.get("descriptor")
    if (
        not isinstance(hashes, dict)
        or not isinstance(descriptor, str)
        or not is_project_file(descriptor)
        or descriptor not in hashes
        or suite not in hashes
        or any(
            not isinstance(value, str) or not re.fullmatch(r"[0-9a-f]{64}", value)
            for value in hashes.values()
        )
    ):
        raise ProjectError(f"The list of files in this ZIP is damaged. {ASK_AGAIN}")
    for name in sorted(set(names) ^ (set(hashes) | {bundle, "BUNDLE-README.md"})):
        change = "added to" if name in names else "removed from"
        raise ProjectError(f"{shown(name)} was {change} this ZIP after it was shared. {ASK_AGAIN}")
    return manifest, names


def refuse_long_paths(target, names):
    """Before anything is written, as when a project is created: Windows tools fail on a longer
    path with a misleading "file not found"."""
    folder = target.parent / max(target.name, f"{STAGING}xxxxxxxx", key=len)
    longest = max(len(str(folder / name)) for name in names)
    if service.IS_WINDOWS and longest >= service.WINDOWS_MAX_PATH:
        raise ProjectError(
            f"The project path would be too long for Windows: a file in it needs {longest} "
            f"characters, and Windows allows {service.WINDOWS_MAX_PATH - 1}. Choose a shorter "
            "folder, for example C:\\chips.")
