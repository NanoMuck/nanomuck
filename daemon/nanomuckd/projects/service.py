from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import tempfile
import threading
import time
import uuid
from collections.abc import Collection
from datetime import UTC, datetime
from itertools import count
from pathlib import Path, PurePosixPath
from typing import Any

from jsonschema import Draft202012Validator

from nanomuckd import project_tests
from nanomuckd.default_folder import default_projects_folder
from nanomuckd.earlier_name import RUN_FOLDER
from nanomuckd.freshness import RULES, Fingerprint
from nanomuckd.job_records import may_be_this_folders
from nanomuckd.models import ProjectFile, ProjectInfo
from nanomuckd.projects.parent_folder import (
    MissingFolderError,
    ProjectError,
    not_usable,
    parent_folder,
    refuse_inside_project,
)
from nanomuckd.projects.plain_errors import json_fault, unreadable
from nanomuckd.projects.project_file import OLD_ENDING, PROJECT_ENDING, is_project_file
from nanomuckd.projects.refusal import refusal
from nanomuckd.projects.templates import KEEPS_OLD_ENDING, TEMPLATES
from nanomuckd.resource_files import shipped_file

WINDOWS_MAX_PATH = 260  # MAX_PATH, including the terminating NUL
IS_WINDOWS = os.name == "nt"
# The settings as they were last read and were good, one record for each project file.
LAST_GOOD = Path(".wafersmith", "last-good")
UNSURE = "layout:unclear part"  # in a fingerprint while Magic could take a wrong file


def project_path_length(root: Path, name: str, template: Path) -> int:
    """The longest path a new project needs: every template file, and the temporary file
    the descriptor is written through (".<name>.nanomuck.<8 random characters>")."""
    files = [len(str(root / path.relative_to(template)))
             for path in template.rglob("*")
             if ".wafersmith" not in path.parts and RUN_FOLDER not in path.parts]
    return max([len(str(root / f".{name}{PROJECT_ENDING}.xxxxxxxx")), *files])


class FileChangedError(ProjectError):
    """The file holds newer text than the one the caller would replace."""


def walk_project(root: Path, skipped: Collection[str]) -> list[tuple[Path, bool]]:
    """Everything below ``root``, sorted, each with "is it a folder". The same entries as
    ``rglob("*")``, but a skipped folder is never entered: the runs of one chip hold more files than
    the rest of the project, and reading them all made opening a project slow."""
    found: list[tuple[Path, bool]] = []
    waiting = [root]
    while waiting:
        folder = waiting.pop()
        try:
            with os.scandir(folder) as entries:
                here = [entry for entry in entries if entry.name not in skipped]
        except OSError:  # gone since, or not readable: rglob leaves it out as well
            continue
        for entry in here:
            path = folder / entry.name
            try:
                found.append((path, entry.is_dir()))
                # A link to a folder is listed as a folder and not entered: it could lead back here.
                if entry.is_dir(follow_symlinks=False) and not entry.is_symlink():
                    waiting.append(path)
            except OSError:
                found.append((path, False))
    return sorted(found)


class ProjectService:
    def __init__(self) -> None:
        schema_path = shipped_file("project.schema.json", "schemas/project.schema.json")
        self._validator = Draft202012Validator(json.loads(schema_path.read_text(encoding="utf-8")))
        self._settings_lock = threading.Lock()
        self._last_good: dict[Path, str] = {}

    def settings_schema(self) -> dict[str, Any]:
        return self._validator.schema

    def save_settings(self, path: str, expected: dict, descriptor: dict) -> ProjectInfo:
        # Serialize IDE updates and reject stale dialogs instead of silently losing edits.
        with self._settings_lock:
            current = self.open(path)
            if current.descriptor != expected:
                raise ProjectError("Project settings changed on disk. Reload before applying.")
            self._validate(descriptor)
            self._check_limits(descriptor)
            return self._save(current.descriptorPath, descriptor)

    @staticmethod
    def _safe_relative(path: str) -> Path:
        normalized = path.replace("\\", "/")
        candidate = PurePosixPath(normalized)
        if candidate.is_absolute() or not candidate.parts or ".." in candidate.parts:
            raise ProjectError("Path must be a non-empty project-relative path")
        if any(part in {"", "."} for part in candidate.parts):
            raise ProjectError("Path contains an unsupported segment")
        return Path(*candidate.parts)

    @classmethod
    def _inside_root(cls, root: str, relative_path: str) -> Path:
        root_path = Path(root).expanduser().resolve(strict=True)
        if not root_path.is_dir():
            raise ProjectError("Project root is not a directory")
        target = (root_path / cls._safe_relative(relative_path)).resolve(strict=False)
        if target != root_path and root_path not in target.parents:
            raise ProjectError("Path escapes the project root")
        return target

    def _validate(self, descriptor: dict[str, Any]) -> None:
        errors = sorted(self._validator.iter_errors(descriptor), key=lambda error: list(error.path))
        if errors:
            raise ProjectError(
                f"Invalid project descriptor at {refusal(errors[0], descriptor)}")
        if "design" in descriptor:
            for group in ("sources", "testbenches", "includeDirs", "dependencies"):
                for path in descriptor["design"].get(group, []):
                    self._safe_relative(path)
        for test in project_tests.tests_of(descriptor):
            for path in test.files or ():
                self._safe_relative(path)
        if said := project_tests.problem(descriptor):
            raise ProjectError(said)
        verification = descriptor.get("digitalVerification", {})
        for path in (
            verification.get("formal", {}).get("sources", [])
            + verification.get("equivalence", {}).get("referenceSources", [])
            + verification.get("equivalence", {}).get("candidateSources", [])
            + verification.get("equivalence", {}).get("cellModels", [])
        ):
            self._safe_relative(path)
        if descriptor.get("asic", {}).get("sdc"):
            self._safe_relative(descriptor["asic"]["sdc"])
        area = descriptor.get("asic", {}).get("dieArea")
        if area and (area[2] <= area[0] or area[3] <= area[1]):
            raise ProjectError("Die area must have positive width and height")
        for port, budget in verification.get("constraints", {}).get("ioDelays", {}).items():
            if budget["minNs"] > budget["maxNs"]:
                raise ProjectError(f"The times outside the chip for {port}: min is larger than "
                                   "max.")
        if "analog" in descriptor:
            if descriptor["analog"].get("netlist"):
                self._safe_relative(descriptor["analog"]["netlist"])
            if descriptor["analog"].get("schematic"):
                self._safe_relative(descriptor["analog"]["schematic"])
        if "layout" in descriptor:
            self._safe_relative(descriptor["layout"]["source"])
            if descriptor["layout"]["reference"].get("spice"):
                self._safe_relative(descriptor["layout"]["reference"]["spice"])
            if descriptor["layout"].get("postLayout"):
                self._safe_relative(descriptor["layout"]["postLayout"]["bench"])
        if "characterization" in descriptor:
            self._safe_relative(descriptor["characterization"]["datasheet"])
        if "microfabrication" in descriptor:
            self._safe_relative(descriptor["microfabrication"]["profile"])
            for key in ("device", "coupon"):
                if descriptor["microfabrication"].get(key):
                    self._safe_relative(descriptor["microfabrication"][key])
        if "monteCarlo" in descriptor:
            config = descriptor["monteCarlo"]
            analog = descriptor.get("analog", {})
            if not (analog.get("netlist") or analog.get("schematic")):
                raise ProjectError("Monte Carlo requires analog.schematic or analog.netlist")
            if config.get("variation", "tolerance") == "tolerance" and not config.get("parameters"):
                raise ProjectError(
                    "Tolerance Monte Carlo requires at least one parameter distribution"
                )
            names = [measurement["name"] for measurement in config["measurements"]]
            if len(set(names)) != len(names):
                raise ProjectError("Monte Carlo measurement names must be unique")
            for specification in [*config.get("parameters", {}).values(), *config["measurements"]]:
                if (
                    "minimum" in specification
                    and "maximum" in specification
                    and specification["maximum"] <= specification["minimum"]
                ):
                    raise ProjectError("Monte Carlo maximum must be greater than minimum")
        if "signoff" in descriptor:
            config = descriptor["signoff"]
            for path in config.get("inputs", []):
                self._safe_relative(path)
            checks = config.get("checks", [])
            if checks:
                if not config.get("requiredChecks"):
                    raise ProjectError("Signoff automation needs requiredChecks")
                ids = [check["id"] for check in checks]
                if len(ids) != len(set(ids)):
                    raise ProjectError("Signoff check IDs must be unique")
                for check in checks:
                    if check.get("report"):
                        self._safe_relative(check["report"])
                    for path in check.get("artifacts", []):
                        self._safe_relative(path)
                    try:
                        re.compile(check["passPattern"])
                    except re.error as error:
                        raise ProjectError(f"Invalid signoff passPattern: {error}") from error

    @staticmethod
    def _check_limits(descriptor: dict[str, Any]) -> None:
        """Only before a person's settings are written: a project that already holds such a limit
        still opens, so that it can be corrected."""
        from nanomuckd.adapters.waveform_checks import impossible

        analog = descriptor.get("analog", {}).get("checks")
        bench = descriptor.get("layout", {}).get("postLayout", {}).get("checks")
        problem = impossible(analog) or impossible(bench)
        if problem:
            raise ProjectError(problem)

    def check_new(self, parent_path: str, name: str, template: str = "empty") -> Path:
        """Where ``create`` would put this project, or its refusal. Nothing of it is left behind."""
        parent, root, _ = self._new_place(parent_path, name, template)
        there = parent if parent.exists() else parent.parent
        # Only trying tells whether Windows allows it: os.access does not know its permissions,
        # and a folder may allow new folders in it but no files, as C:\ does.
        probe = there / f".nanomuck-{uuid.uuid4().hex}"
        try:
            probe.mkdir()
            probe.rmdir()
        except OSError as error:
            raise not_usable(there, error) from error
        return root

    def _new_place(self, parent_path: str, name: str, template: str) -> tuple[Path, Path, Path]:
        """The parent folder, the folder of the new project, and the example that is copied. The
        parent must exist, except the one NanoMuck suggests itself: ``create`` makes that one."""
        try:
            parent = parent_folder(parent_path)
        except MissingFolderError as error:
            if error.folder != default_projects_folder():
                raise
            parent = error.folder.resolve(strict=False)
        refuse_inside_project(parent, default_projects_folder())
        root = (parent / name).resolve(strict=False)
        if root != parent and parent not in root.parents:
            raise ProjectError("Project path escapes the selected parent")
        if root.exists():
            raise ProjectError(f"{root} already exists. Choose another project name, "
                               "or another parent folder.")
        if template not in TEMPLATES:
            raise ProjectError("Unknown project template")

        template_directory = TEMPLATES[template][0]
        source = shipped_file(template_directory, f"examples/{template_directory}")
        if not source.is_dir():
            raise ProjectError("This example is not part of this version. It is in the source of "
                               "NanoMuck.")
        longest = project_path_length(root, name, source)
        if IS_WINDOWS and longest >= WINDOWS_MAX_PATH:
            # Windows tools fail on longer paths with a misleading "file not found".
            raise ProjectError(
                f"The project path would be too long for Windows: a file inside it needs "
                f"{longest} characters, and Windows allows {WINDOWS_MAX_PATH - 1}. Choose a "
                f"folder closer to the drive root (for example C:\\chips) or a shorter name.")
        return parent, root, source

    def create(self, parent_path: str, name: str, template: str) -> ProjectInfo:
        parent, root, source = self._new_place(parent_path, name, template)
        descriptor_name = TEMPLATES[template][1]
        refused: list[OSError] = []

        def copy(file: str, target: str) -> None:
            try:
                shutil.copy2(file, target)
            except OSError as error:  # copytree goes on, and at the end raises one without a reason
                refused.append(error)
                raise

        made = False
        try:
            parent.mkdir(exist_ok=True)
            root.mkdir()
            made = True
            shutil.copytree(source, root, ignore=shutil.ignore_patterns(".wafersmith", RUN_FOLDER),
                            copy_function=copy, dirs_exist_ok=True)
            descriptor_path = root / descriptor_name
            descriptor = json.loads(descriptor_path.read_text(encoding="utf-8"))
            descriptor["name"] = name
            ending = OLD_ENDING if template in KEEPS_OLD_ENDING else PROJECT_ENDING
            target_descriptor = root / f"{name}{ending}"
            if target_descriptor != descriptor_path:
                descriptor_path.unlink()
            self._validate(descriptor)
            self._atomic_write(target_descriptor, json.dumps(descriptor, indent=2) + "\n")
        except OSError as error:
            if made:  # by this call: a half-made project would refuse the next try
                shutil.rmtree(root, ignore_errors=True)
            raise not_usable(parent, refused[0] if refused else error) from error
        return self.open(str(target_descriptor))

    def open(self, descriptor_path: str) -> ProjectInfo:
        try:
            path = Path(descriptor_path).expanduser().resolve(strict=True)
        except (FileNotFoundError, NotADirectoryError) as error:
            raise ProjectError(f"{descriptor_path} is not there any more. It was moved, renamed or "
                               "deleted. Press Open project and choose it again.") from error
        if not is_project_file(path) or not path.is_file():
            raise ProjectError("Choose a NanoMuck project: a file that ends in .nanomuck, or in "
                               ".sbproj from an older version.")
        _, descriptor = self._settings_in(path)
        return ProjectInfo(root=str(path.parent), descriptorPath=str(path), descriptor=descriptor)

    def _settings_in(self, path: Path) -> tuple[str, dict]:
        """The text of a project file and its settings, when both are good."""
        try:
            text = path.read_text(encoding="utf-8-sig")
            descriptor = json.loads(text)
        except (OSError, UnicodeError, json.JSONDecodeError) as error:
            raise ProjectError(unreadable(path.name, error)) from error
        self._validate(descriptor)
        return text, descriptor

    def keep_good(self, project: ProjectInfo) -> None:
        """Copy the settings that a run begins with. Opening never does: a project that is only
        looked at stays as it is."""
        path = Path(project.descriptorPath)
        try:
            text, _ = self._settings_in(path)
        except ProjectError:
            return
        self._keep_last_good(path, text)

    def _keep_last_good(self, path: Path, text: str) -> None:
        """Copy good settings into the state folder, for the day when another program damages the
        project file: the window offers them then. Only where something is written anyway, for a
        saved change or a run. A copy that cannot be written stops nothing."""
        name = LAST_GOOD / f"{path.name}.json"
        if ".wafersmith" in path.parts or (self._last_good.get(path) == text
                                           and (path.parent / name).is_file()):
            return
        try:
            target = self._inside_root(str(path.parent), name.as_posix())
            target.parent.mkdir(parents=True, exist_ok=True)
            self._atomic_write(target, json.dumps({
                "savedAt": datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"), "text": text}))
        except (ProjectError, OSError):
            return
        self._last_good[path] = text

    def _keep_damaged(self, target: Path) -> None:
        """A project file that cannot be opened stays beside the project, under a name that is not
        one of a project, before other settings take its place."""
        try:
            self._settings_in(target)
        except ProjectError:
            damaged = target.read_bytes()
        else:
            return
        for number in count(1):
            other = f"{target.stem} damaged{f' {number}' if number > 1 else ''}.txt"
            try:
                with target.with_name(other).open("xb") as handle:
                    handle.write(damaged)
                return
            except FileExistsError:
                continue

    def replace_descriptor(self, project: ProjectInfo, descriptor: dict) -> ProjectInfo:
        """Validate and write a changed descriptor (used for records such as waivers that do
        not go through the settings editor)."""
        self._validate(descriptor)
        return self._save(project.descriptorPath, descriptor)

    def _save(self, path: str, descriptor: dict) -> ProjectInfo:
        text = json.dumps(descriptor, indent=2) + "\n"
        self._atomic_write(Path(path), text)
        saved = self.open(path)
        self._keep_last_good(Path(saved.descriptorPath), text)
        return saved

    def input_fingerprint(self, project: ProjectInfo) -> Fingerprint:
        """The digest of every file that a run of this project can read. ``groups`` says which part
        of the project names each, so that a run is compared with its own files (freshness.READS);
        a file in no group counts for every run."""
        descriptor = project.descriptor
        groups: dict[str, set[str]] = {}
        result = Fingerprint(project.root, groups)
        result["descriptor"] = RULES + hashlib.sha256(
            json.dumps(descriptor, sort_keys=True).encode()
        ).hexdigest()
        paths = set()
        # Shared requirements and private executable bindings affect reproducibility.
        # These files contain tool intent/paths only, never AI credentials.
        from nanomuckd.design_suite import binding_path, digest, read_bindings, suite_name
        suite_file = suite_name(project.root)
        if self._inside_root(project.root, suite_file).is_file():
            paths.add(suite_file)
        if suite_file in paths or binding_path(project.root).exists():
            result["toolBindings"] = digest(read_bindings(project.root))
        if descriptor.get("microfabrication"):
            paths.add(descriptor["microfabrication"]["profile"])
            for key in ("device", "coupon"):
                if descriptor["microfabrication"].get(key):
                    paths.add(descriptor["microfabrication"][key])
            groups["process"] = set(paths) - {suite_file}
        from nanomuckd.declared_files import (
            drawing_parts,
            mnt_inputs,
            schematic_parts,
            spice_includes,
            words,
        )

        design = {*descriptor.get("design", {}).get("sources", []),
                  *descriptor.get("design", {}).get("dependencies", [])}
        # Hardened blocks: a changed block makes the assembled top stale too.
        for block in (descriptor.get("blocks") or {}).values():
            design.update(block["sources"])
        tests = set(descriptor.get("design", {}).get("testbenches", []))
        # Of several tests also what each one reads, so that it makes no other result old.
        from nanomuckd.project_tests import files_of_tests

        of_tests = {f"tests:{name}": set(files)
                    for name, files in files_of_tests(descriptor).items()}
        verification = descriptor.get("digitalVerification", {})
        checks = {*verification.get("formal", {}).get("sources", []),
                  *verification.get("equivalence", {}).get("referenceSources", []),
                  *verification.get("equivalence", {}).get("candidateSources", []),
                  *verification.get("equivalence", {}).get("cellModels", [])}
        build = set()
        if descriptor.get("asic", {}).get("sdc"):
            build.add(descriptor["asic"]["sdc"])
        # The own hard blocks of a wafer.space chip (layout, outline, black box, netlist).
        for block in (descriptor.get("target") or {}).get("blocks") or []:
            build.update(block[key] for key in ("gds", "lef", "verilog", "spice")
                         if isinstance(block, dict) and isinstance(block.get(key), str)
                         and block[key])
        paths |= design | tests | checks | build
        if descriptor.get("design"):
            from nanomuckd.hdl import dependencies

            named = set(paths)
            paths, missing = dependencies(project, self, paths)
            result.update({name: "missing" for name in missing})
            # What the files bring in themselves. Only when there is such a file is it asked again
            # which of them the design brings in; the others belong to a test or to a check.
            if paths - named or of_tests:   # one test can include a file of another one
                reached = dependencies(project, self, design)[0]
                design |= reached
                for part in (tests, checks, build, *of_tests.values()):
                    if part:
                        part |= dependencies(project, self, part)[0] - reached
        groups.update(design=design, tests=tests, checks=checks, build=build)
        groups.update(of_tests)
        analog = {descriptor["analog"][key] for key in ("schematic", "netlist")
                  if descriptor.get("analog", {}).get(key)}
        # What only the rules since 0.6.0 find, for each part.
        new: dict[str, set[str]] = {"analog": set(), "layout": set(), "bench": set()}
        groups["analog"] = (analog | schematic_parts(project, later=new["analog"])
                            | spice_includes(project, ("analog.netlist",)))
        layout = descriptor.get("layout", {})
        drawn = {name for name in (layout.get("source"), layout.get("reference", {}).get("spice"))
                 if name}
        unsure: set[str] = set()
        groups["layout"] = (drawn | drawing_parts(project, unsure)
                            | spice_includes(project, ("layout.reference.spice",))
                            | schematic_parts(project, "layout.reference.spice", new["layout"]))
        bench = layout.get("postLayout", {}).get("bench")
        groups["bench"] = (({bench} if bench else set())
                           | spice_includes(project, ("layout.postLayout.bench",))
                           | schematic_parts(project, "layout.postLayout.bench", new["bench"]))
        paths |= groups["analog"] | groups["layout"] | groups["bench"]
        if descriptor.get("characterization"):
            datasheet = descriptor["characterization"]["datasheet"]
            groups["characterization"] = {datasheet}
            directory = self._inside_root(project.root, datasheet).parent
            for path in directory.rglob("*"):
                if path.is_file() and (
                    path.suffix in {".sch", ".sym", ".tcl", ".yaml", ".yml", ".py", ".spice"}
                    or path.name == "xschemrc"
                ):
                    groups["characterization"].add(path.relative_to(project.root).as_posix())
            from nanomuckd.run_reads import circuit_of_datasheet

            new["characterization"] = circuit_of_datasheet(project)
            paths |= groups["characterization"]
        groups["signoff"] = set(descriptor.get("signoff", {}).get("inputs", []))
        paths |= groups["signoff"]
        for name in mnt_inputs(project):
            paths.add(name)
            groups.setdefault("masks" if name.lower().endswith("masks.json") else "process",
                              set()).add(name)
        # A record of an earlier version is silent about these files, and about no other one: what
        # an older rule finds for any part of the project was in it.
        result.later |= set().union(*new.values()) - paths
        for part, names in new.items():
            groups[part] |= names
        paths |= result.later
        # A setting of the chip build can name any file, also one of another part.
        build |= {text.removeprefix("dir::") for part in ("asic", "chip", "target")
                  for text in words(descriptor.get(part))} & paths
        from nanomuckd.design_suite import runtime_generation

        generation = runtime_generation(project.root)
        if generation is not None:
            result["runtimeGeneration"] = hashlib.sha256(generation.read_bytes()).hexdigest()
        for relative in sorted(paths):
            path = self._inside_root(project.root, relative)
            if not path.is_file():
                result[relative] = "missing"
                continue
            digest = hashlib.sha256()
            with path.open("rb") as handle:
                for chunk in iter(lambda: handle.read(1024 * 1024), b""):
                    digest.update(chunk)
            result[relative] = digest.hexdigest()
        # No name of a file. It is of the layout also when it is gone again, so that it makes no
        # other run old then.
        groups["layout"].add(UNSURE)
        if unsure:
            result[UNSURE] = ", ".join(sorted(unsure))
        return result

    def list_files(self, root: str) -> list[ProjectFile]:
        root_path = Path(root).expanduser().resolve(strict=True)
        if not root_path.is_dir():
            raise ProjectError("Project root is not a directory")
        ignored = {".git", ".wafersmith", RUN_FOLDER, "node_modules", "target", "__pycache__"}
        return [
            ProjectFile(path=path.relative_to(root_path).as_posix(),
                        kind="directory" if folder else "file")
            for path, folder in walk_project(root_path, ignored)
        ]

    def latest_synthesis(self, root: str) -> ProjectFile | None:
        """The newest synthesis netlist, by file time, under this project's run folders. Never
        one beside a record that is not this folder's: a run that came with a copied or moved
        project is shown as history only (earlier_runs.py)."""
        root_path = Path(root).expanduser().resolve(strict=True)
        if not root_path.is_dir():
            raise ProjectError("Project root is not a directory")
        runs = root_path / ".wafersmith" / "runs"
        candidates = [
            path
            for pattern in (
                "*/design/runs/*/06-yosys-synthesis/*.nl.v",
                "*/design/runs/*/final/nl/*.nl.v",
            )
            for path in runs.glob(pattern)
            if path.is_file() and path.resolve().is_relative_to(root_path)
        ]
        for path in sorted(candidates, key=lambda path: path.stat().st_mtime_ns, reverse=True):
            run = runs / path.relative_to(runs).parts[0]
            if may_be_this_folders(run, str(root_path)):
                return ProjectFile(path=path.relative_to(root_path).as_posix(), kind="file")
        return None

    def read_file(self, root: str, path: str) -> str:
        target = self._inside_root(root, path)
        if not target.is_file():
            raise ProjectError("Project file does not exist")
        try:
            return target.read_text(encoding="utf-8")
        except UnicodeError as error:
            raise ProjectError(
                "This file is not plain text in UTF-8, so the editor cannot show it. "
                "If it is a text, save it as UTF-8 in the program it comes from."
            ) from error

    def file_sha256(self, root: str, path: str) -> str:
        """SHA-256 of a project file's bytes, the same digest input_fingerprint records.
        Hashing decoded text instead would differ for CRLF files and make every
        "unchanged since you loaded it" comparison fail."""
        return hashlib.sha256(self._inside_root(root, path).read_bytes()).hexdigest()

    def _still_holds(self, root: str, path: str, expected: str) -> bool:
        """Whether a file still has the text a window read or wrote. Line ends and a byte order mark
        do not count: no editor here shows them. Nor does the layout of a project file, which the
        settings forms write in their own."""
        target = self._inside_root(root, path)
        if not target.is_file():
            return True  # nothing is there that the write could take away
        try:
            now = self.read_file(root, path)
        except ProjectError:
            return False  # no longer text
        plain = [re.sub(r"\r\n?", "\n", text).lstrip("\ufeff") for text in (now, expected)]
        if plain[0] == plain[1]:
            return True
        try:
            return is_project_file(target) and json.loads(plain[0]) == json.loads(plain[1])
        except json.JSONDecodeError:
            return False

    def write_file(self, root: str, path: str, content: str, expected: str | None = None) -> None:
        target = self._inside_root(root, path)
        if is_project_file(target):
            try:
                descriptor = json.loads(content)
            except json.JSONDecodeError as error:
                raise ProjectError(f"Not saved. Project file, {json_fault(error)}.") from error
            self._validate(descriptor)
            self._check_limits(descriptor)
        with self._settings_lock:
            if expected is not None and not self._still_holds(root, path, expected):
                raise FileChangedError(
                    f"{path} was changed by another program or window after it was read here. "
                    "Nothing was written.")
            target.parent.mkdir(parents=True, exist_ok=True)
            if expected is None and is_project_file(target) and target.is_file():
                self._keep_damaged(target)
            self._atomic_write(target, self._with_its_line_ends(target, content))
            if is_project_file(target):
                self._keep_last_good(target, content.removeprefix("\ufeff"))

    @staticmethod
    def _with_its_line_ends(target: Path, content: str) -> str:
        """The text with the line ends that the file has on disk: a change that is taken back leaves
        the same bytes, so a result made with the file still belongs to it. A new file, and one
        without a line end yet, gets plain ones, because the Linux tools read it. An editor here
        shows and sends plain ones, too, except for a file that was empty on a Windows PC."""
        before = target.read_bytes() if target.is_file() else b""
        windows, plain = before.count(b"\r\n"), content.replace("\r\n", "\n")
        if not windows:
            return plain
        return plain.replace("\n", "\r\n") if windows == before.count(b"\n") else content

    @staticmethod
    def _atomic_write(target: Path, content: str) -> None:
        descriptor, temp_name = tempfile.mkstemp(prefix=f".{target.name}.", dir=target.parent)
        try:
            with os.fdopen(descriptor, "w", encoding="utf-8", newline="") as handle:
                handle.write(content)
                handle.flush()
                os.fsync(handle.fileno())
            ProjectService._into_place(temp_name, target)
        except BaseException:
            try:
                os.unlink(temp_name)
            except FileNotFoundError:
                pass
            raise

    @staticmethod
    def _into_place(finished: str | Path, target: Path) -> None:
        """A finished file of the same disk under its name, in one step."""
        for attempt in range(7):
            try:
                os.replace(finished, target)
                break
            except OSError as error:
                # Windows readers/scanners can briefly deny atomic replacement.
                # Never fall back to truncating the destination or mask permanent errors.
                if getattr(error, "winerror", None) not in {5, 32, 33} or attempt == 6:
                    raise
                time.sleep(0.02 * (2 ** attempt))
