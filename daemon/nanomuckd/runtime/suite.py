"""Task-local routing for direct adapter commands, never shell-script rewriting."""

from __future__ import annotations

import asyncio
import json
import re
import tempfile
from contextlib import contextmanager
from contextvars import ContextVar
from functools import wraps
from pathlib import Path

from nanomuckd.design_suite import (
    TOOL_IDS,
    binding_path,
    digest,
    read_bindings,
    suite_name,
    validate_manifest,
)
from nanomuckd.projects import ProjectError
from nanomuckd.runtime.base import (
    PROBE_TIME_LIMIT,
    Runtime,
    RuntimeUnavailable,
    ToolAnswer,
    a_person_started,
    asked_again,
    read_only_probe,
    version_command,
    version_line,
)

_selection = ContextVar("nanomuck_suite", default=None)
PROBE_TIMEOUT = 10


@contextmanager
def suite_scope(project):
    """``project``: the project, or its folder as text."""
    root = Path(project if isinstance(project, str) else project.root)
    manifest_path, local_path = root / suite_name(root), binding_path(root)
    for path in (manifest_path,):
        if path.exists() and not path.resolve().is_relative_to(root.resolve()):
            raise ProjectError("Toolchain configuration escapes the project")
    manifest = (
        validate_manifest(json.loads(manifest_path.read_text()))
        if manifest_path.exists()
        else validate_manifest({})
    )
    bindings = read_bindings(root)
    token = _selection.set(
        (root, manifest, bindings) if manifest_path.exists() or local_path.exists() else None
    )
    try:
        yield digest({"manifest": manifest, "bindings": bindings})
    finally:
        _selection.reset(token)


def project_suite(method):
    @wraps(method)
    async def scoped(self, project, *args, **kwargs):
        # asyncio.create_task inherits this context, isolated from concurrent projects.
        with suite_scope(project), a_person_started():
            return await method(self, project, *args, **kwargs)

    return scoped


class SuiteRuntime(Runtime):
    def __init__(self, delegate):
        self.delegate = delegate

    def status(self):
        return self.delegate.status()

    def known_status(self):
        return self.delegate.known_status()

    async def answered_status(self, limit=None, stop=lambda: False):
        return await self.delegate.answered_status(limit, stop)

    def on_change(self, changed):
        self.delegate.on_change(changed)

    def default_pdk_root(self):
        return self.delegate.default_pdk_root()

    def questions_ended(self, since):
        return self.delegate.questions_ended(since)

    async def own_answer(self, executable):
        return await self.delegate.own_answer(executable)

    def project_wish(self, executable):
        selected = _selection.get()
        if not selected:
            return None
        _, manifest, bindings = selected
        asked = manifest["tools"].get(executable) or {}
        if not asked.get("enabled", True):
            return "off"
        if executable in bindings:
            return "own program"
        version = asked.get("version") or "auto"
        return None if version == "auto" else version

    def project_program(self, executable):
        selected = _selection.get()
        return selected[2].get(executable, executable) if selected else executable

    async def path_is_file(self, path):
        return await self.delegate.path_is_file(path)

    async def path_is_dir(self, path):
        return await self.delegate.path_is_dir(path)

    async def look(self, files, folders, texts):
        return await self.delegate.look(files, folders, texts)

    async def read_text(self, path, limit=65536):
        return await self.delegate.read_text(path, limit)

    def command(self, command):
        selected = _selection.get()
        if not selected or not command:
            return command
        _, manifest, bindings = selected
        executable = command[0]
        if executable not in TOOL_IDS:
            return command
        if not manifest["tools"].get(executable, {}).get("enabled", True):
            raise ProjectError(f"{executable} is disabled in the project tool suite")
        return [bindings.get(executable, executable), *command[1:]]

    def _named(self, executable):
        """Whether the project says anything about this tool."""
        selected = _selection.get()
        return bool(selected) and (selected[1]["tools"].get(executable) is not None
                                   or executable in selected[2])

    async def tool_is_there(self, executable):
        return await self.delegate.tool_is_there(self.project_program(executable))

    async def tool_version(self, executable):
        if not self._named(executable):
            return await self.delegate.tool_version(executable)
        answer = await self._ask(executable)
        return answer.version if answer.state == "ready" else None

    async def tool_answer(self, executable):
        if not self._named(executable):
            return await self.delegate.tool_answer(executable)
        return await asked_again(self, lambda: self._named_answer(executable),
                                 lambda answer: answer.state == "no_answer")

    async def _named_answer(self, executable):
        try:
            answer = await self._ask(executable)
            if answer.state == "no_answer" and await self.tool_is_there(executable) is False:
                return ToolAnswer("missing")
        except (OSError, RuntimeUnavailable):  # also the time limit
            return ToolAnswer("no_answer")
        return answer

    async def _ask(self, executable):
        """The version question to the program the project names. "no_answer" stands for every
        failure; only ``tool_answer`` asks further whether the program is there at all."""
        status = await asyncio.to_thread(self.delegate.status)
        if status.status == "unknown":
            status = await self.delegate.answered_status()
        if status.type == "unsupported" or (status.type == "wsl" and status.status != "available"):
            return ToolAnswer("no_answer")
        requirement = _selection.get()[1]["tools"].get(executable) or {}
        if not requirement.get("enabled", True):
            return ToolAnswer("off")
        probe = self.command(version_command(executable))
        # Started in an empty folder of the service's own, not in the project: a tool, or the
        # wrapper around it, may read start-up files from the folder it starts in.
        with tempfile.TemporaryDirectory(prefix="nanomuck-probe-",
                                         ignore_cleanup_errors=True) as folder:
            process = await self.delegate.spawn(read_only_probe(probe), Path(folder))

            async def capture():
                assert process.stdout is not None
                output = await process.stdout.read(65537)
                if len(output) > 65536:
                    raise ProjectError("Tool version output exceeds 64 KiB")
                await process.wait()
                return output

            try:
                data = await asyncio.wait_for(capture(), timeout=PROBE_TIMEOUT)
            finally:
                if process.returncode is None:
                    process.kill()
                    await asyncio.wait_for(process.wait(), timeout=2)
        if process.returncode != 0:
            return ToolAnswer("no_answer")
        version = version_line("\n".join(data.decode(errors="replace").splitlines()[:20]))
        if not version:
            return ToolAnswer("no_answer")
        requested = requirement.get("version", "auto")
        if requested != "auto" and not re.search(
                rf"(?<![\w.]){re.escape(requested)}(?![\w.])", version):
            return ToolAnswer("other_version", version, requested)
        return ToolAnswer("ready", version)

    async def run(self, command, cwd, on_output, cancel):
        return await self.delegate.run(self.command(command), cwd, on_output, cancel)

    async def run_read_only(self, command, cwd, on_output, cancel, limit=PROBE_TIME_LIMIT):
        # The bound executable first: once wrapped, a command no longer begins with its tool.
        return await self.delegate.run_read_only(
            self.command(command), cwd, on_output, cancel, limit)

    async def spawn(self, command, cwd):
        return await self.delegate.spawn(self.command(command), cwd)
