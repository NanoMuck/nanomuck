"""How a project file is recognised: by its ending, and nowhere else in the service.

New projects get the first ending (except templates.KEEPS_OLD_ENDING); projects of older versions
keep the second, also when they are saved. The window has the same list in
app/src/ide/projectFile.ts and the shell in src-tauri/src/instance.rs."""

from __future__ import annotations

from pathlib import Path

PROJECT_ENDING = ".nanomuck"
OLD_ENDING = ".sbproj"
ENDINGS = (PROJECT_ENDING, OLD_ENDING)


def is_project_file(path: str | Path) -> bool:
    return Path(path).suffix.lower() in ENDINGS


def project_files(folder: str | Path) -> list[Path]:
    """The project files directly in a folder, by name; none when there is no such folder. A folder
    may be called x.nanomuck too."""
    return sorted(path for path in Path(folder).glob("*") if is_project_file(path)
                  and path.is_file())
