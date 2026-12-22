"""A nanomuckd that sees a ready EDA runtime and runs nothing. Browser tests only.

Some browser tests need what a ready installation shows: the stage bar offering Run, the ASIC flow
saying LibreLane is ready and the layout viewer naming the PDK's layers. Tests must never use the
managed Linux distribution of the person's own NanoMuck, so app/playwright.config.ts starts
this beside the ordinary service. It is the shipped service with the runtime and the setup record
replaced before it starts; nothing in daemon/ knows about it.

The stand-in answers from recorded values: the tools have versions, a complete SKY130A is there
and its layer names come from fixtures/sky130A.lyp. Running or spawning a tool raises, and no
wsl.exe process can be started at all. Its profile is a folder of its own. A test that needs a
tool that fails writes what it says, when and its exit code into .wafersmith/stand-in.json of
its project: that is told instead of raising, and still nothing runs.
"""

from __future__ import annotations

import asyncio
import json
import os
import subprocess
import tempfile
from datetime import UTC, datetime
from pathlib import Path

REFUSAL = "The browser-test stand-in runs no tools."
PDK_ROOT = "/opt/siliconbench-stand-in/pdks"
SKY130A = f"{PDK_ROOT}/sky130A"
LAYER_FILE = Path(__file__).resolve().parent / "fixtures" / "sky130A.lyp"
VERSIONS = {"librelane": "LibreLane 3.0.14", "verilator": "Verilator 5.040"}


def use_a_private_profile() -> None:
    """Never the person's own settings or setup record, whatever the caller's environment says."""
    base = os.environ.get("NANOMUCK_SETTINGS_DIR") or tempfile.mkdtemp(prefix="sb-e2e-")
    profile = Path(base).resolve() / "stand-in"
    os.environ["LOCALAPPDATA"] = str(profile / "local")
    os.environ["NANOMUCK_SETTINGS_DIR"] = str(profile / "settings")
    os.environ["NANOMUCK_WSL_DISTRO"] = "NanoMuck-e2e-not-installed"
    for name in ("NANOMUCK_PDK_ROOT", "PDK_ROOT"):
        os.environ.pop(name, None)


def forbid_wsl() -> None:
    """Every process the service starts goes through Popen: refuse wsl there, as if absent."""
    start = subprocess.Popen.__init__

    def guarded(self, args, *rest, **options):  # type: ignore[no-untyped-def]
        words = args.split() if isinstance(args, str) else args
        program = os.fsdecode(words if isinstance(words, (bytes, os.PathLike)) else words[0])
        for name in (program, os.fsdecode(options.get("executable") or program)):
            if name.replace("\\", "/").rsplit("/", 1)[-1].lower() in {"wsl", "wsl.exe"}:
                self._child_created = False  # no child: Popen's finaliser has nothing to reap
                raise FileNotFoundError(REFUSAL)
        start(self, args, *rest, **options)

    subprocess.Popen.__init__ = guarded  # type: ignore[method-assign]


def replace_the_runtime() -> None:
    """Must run before nanomuckd.app is imported: it builds its objects at import time."""
    import nanomuckd.readiness as readiness
    import nanomuckd.runtime as package
    from nanomuckd.models import RuntimeSetupState, RuntimeStatus
    from nanomuckd.pdks import node
    from nanomuckd.toolchain import OOM_POLICY_FILE, SWAP_FILE

    recorded = {
        f"{SKY130A}/SOURCES": f"open_pdks {node('sky130A').librelane_pin}\n",
        f"{SKY130A}/libs.tech/klayout/tech/sky130A.lyp": LAYER_FILE.read_text(encoding="utf-8"),
        OOM_POLICY_FILE: "[Manager]\nDefaultOOMPolicy=continue\n",
        "/proc/swaps": f"{SWAP_FILE} file 8388604 0 -2\n",
    }

    class StandInRuntime(package.Runtime):
        def status(self) -> RuntimeStatus:
            return RuntimeStatus(type="wsl", status="available",
                                 detail="Browser-test stand-in: no tool can run.")

        def default_pdk_root(self) -> str:
            return PDK_ROOT

        async def tool_version(self, executable: str) -> str | None:
            return VERSIONS.get(executable, f"{executable} (stand-in)")

        async def path_is_file(self, path: str) -> bool:
            return path.startswith(f"{SKY130A}/")

        async def path_is_dir(self, path: str) -> bool:
            return path == SKY130A or path.startswith(f"{SKY130A}/")

        async def read_text(self, path: str, limit: int = 65536) -> str | None:
            text = recorded.get(path)
            return None if text is None else text[:limit]

        async def run(self, _command, cwd, on_output, *_args, **_options):  # type: ignore[no-untyped-def]
            answer = Path(cwd) / ".wafersmith" / "stand-in.json"
            if not answer.is_file():
                raise package.RuntimeUnavailable(REFUSAL)
            told = json.loads(answer.read_text(encoding="utf-8"))
            await asyncio.sleep(told["seconds"])
            for line in told["lines"]:
                await on_output(line)
            return package.ProcessResult(told["exit"])

        async def spawn(self, *_args, **_options):  # type: ignore[no-untyped-def]
            raise package.RuntimeUnavailable(REFUSAL)

    class StandInSetup(package.WslSetupManager):
        def status(self) -> RuntimeSetupState:
            return RuntimeSetupState(
                platform="windows", supported=True, wslInstalled=True, distributionInstalled=True,
                distributionName="NanoMuck-e2e-stand-in", status="ready", progress=1,
                detail="Browser-test stand-in: ready.", updatedAt=datetime.now(UTC))

        def record_verified(self, detail: str) -> RuntimeSetupState:
            return self.status()

        def plan(self, *_args, **_options):  # type: ignore[no-untyped-def]
            raise package.RuntimeSetupError(REFUSAL)

        async def start(self, *_args, **_options):  # type: ignore[no-untyped-def]
            raise package.RuntimeSetupError(REFUSAL)

    package.detect_runtime = StandInRuntime
    package.WslSetupManager = StandInSetup
    # Facts about this PC that the preflight would otherwise ask Windows for with a process.
    readiness.SystemHost.wsl = lambda self: (True, "2.0.0")
    readiness.SystemHost.virtualization = lambda self: (True, "a hypervisor is running")


def main() -> None:
    use_a_private_profile()
    forbid_wsl()
    replace_the_runtime()
    from nanomuckd.__main__ import main as serve

    serve()  # reads --port from the command line


if __name__ == "__main__":
    main()
