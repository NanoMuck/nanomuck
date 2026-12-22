"""Check the samples inside a packaged Windows service (nanomuckd.exe).

    .venv\\Scripts\\python.exe scripts\\check-packaged-evidence.py <folder>\\nanomuckd.exe

Run it in the tree that built the program. The program must hold exactly the samples that New
project offers (RELEASE in daemon/nanomuckd/projects/templates.py): every file that Git
tracks in their folders, byte for byte as this tree has it, no other example and no local run
folder. The build copies the files, so their line ends are those of the checkout.

Up to 0.5.0-rc.2 this script checked the evidence of the PWM chip in the program. That example is
not packed any more; tests/daemon/test_personal_data.py checks its evidence in the source.
"""

from __future__ import annotations

import argparse
import runpy
import subprocess
import sys
from collections.abc import Callable, Iterable
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PREFIX = "nanomuckd/resources/"
Samples = dict[str, tuple[str, str]]  # id -> (folder below examples/, project file in it)


def tracked_files(root: Path, samples: Samples) -> dict[str, Path]:
    """``<folder>/<file>`` of every tracked file of these samples."""
    listed = subprocess.run(
        ["git", "-C", str(root), "ls-files", "-z", "--",
         *(f"examples/{folder}" for folder, _ in samples.values())],
        capture_output=True, check=True).stdout.decode("utf-8")
    return {name.removeprefix("examples/"): root / name for name in listed.split("\0") if name}


def wrong(names: Iterable[str], read: Callable[[str], bytes], offered: Samples,
          source_only: Samples, sources: dict[str, Path]) -> list[str]:
    """What is wrong with the samples among the packaged files ``names`` (with forward slashes)."""
    names = set(names)
    found = [f"a local run folder is packaged: {name}" for name in sorted(names)
             if {".wafersmith", ".siliconbench"} & set(name.split("/"))]
    packed = {name.removeprefix(PREFIX) for name in names if name.startswith(PREFIX)}
    projects = {f"{folder}/{project}" for folder, project in offered.values()}
    others = tuple(f"{folder}/" for folder, _ in source_only.values())
    endings = (".nanomuck", ".sbproj")
    found += [f"not a sample of New project, but packaged: {name}" for name in sorted(packed)
              if name.startswith(others) or (name.endswith(endings) and name not in projects)]
    folders = tuple(f"{folder}/" for folder, _ in offered.values())
    inside = {name for name in packed if name.startswith(folders)}
    found += [f"missing in the program: {name}" for name in sorted({*sources, *projects} - inside)]
    found += [f"packaged, but not tracked in the source: {name}"
              for name in sorted(inside - sources.keys())]
    for name in sorted(inside & sources.keys()):
        here, there = sources[name].read_bytes(), read(PREFIX + name)
        if here != there:
            same_text = here.replace(b"\r\n", b"\n") == there.replace(b"\r\n", b"\n")
            found.append(f"differs from the source{' in its line ends' if same_text else ''}: "
                         f"{name}")
    return found


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("executable")
    args = parser.parse_args()
    from PyInstaller.archive.readers import CArchiveReader

    archive = CArchiveReader(args.executable)
    names = {name.replace("\\", "/"): name for name in archive.toc}
    lists = runpy.run_path(str(ROOT / "daemon/nanomuckd/projects/templates.py"))
    offered, sources = lists["RELEASE"], tracked_files(ROOT, lists["RELEASE"])
    found = wrong(names, lambda name: archive.extract(names[name]), offered,
                  lists["SOURCE_ONLY"], sources)
    for line in found:
        print(f"WRONG  {line}")
    if found:
        print(f"{len(found)} problems with the packaged samples", file=sys.stderr)
        return 1
    print(f"{len(sources)} files of {len(offered)} samples equal this source tree; "
          "no other example and no local run folder is packaged")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
