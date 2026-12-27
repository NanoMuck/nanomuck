"""The names and colours of the layers of one layout file, and in words where they come from.

A GDS file knows its layers only as numbers. What a number means depends on the process that made
the file: a mask set of the lab has its names beside it, a build and a layout check know their
process, and any other file of a project gets the process of the project settings.
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

from nanomuckd import gds_view, pdks
from nanomuckd.models import ProjectInfo
from nanomuckd.runtime import Runtime
from nanomuckd.runtime.base import NoAnswer

Layers = dict[str, dict[str, Any]]
LAB_RUNS = "micro"  # what the runs of the lab begin with: its files belong to no chip process
ANSWER_S = 8.0  # how long a drawing waits for the names; one that is slower has them the next time
_kept: dict[str, Layers] = {}


def _mask_layers(path: Path) -> Layers | None:
    if path.stem != "maskset":
        return None
    try:
        manifest = json.loads((path.parent / "maskset.json").read_text(encoding="utf-8"))
        return {
            f"{layer['gdsLayer']}/{layer.get('datatype', 0)}": {
                "name": str(layer.get("name") or layer["id"]), "visible": True,
                "color": gds_view.fallback_color(layer["gdsLayer"], layer.get("datatype", 0))}
            for layer in manifest["maskset"]["layers"]}
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return None


def _process(project: ProjectInfo, path: Path, run: str) -> str | None:
    """The process that made the file, else the one of the project settings."""
    if made := pdks.node_of_output(path, Path(project.root)):
        return made.id
    sections = ["asic", "layout", "analog"]
    if run.startswith(("layout-", "rc-", "postlayout-")):
        sections = ["layout", "asic", "analog"]
    return next((pdk for name in sections
                 if (pdk := (project.descriptor.get(name) or {}).get("pdk"))), None)


async def _text_of(source: str, runtime: Runtime) -> str:
    """The layer file of the kit; "" only when Linux says that it is not there."""
    text = await runtime.read_text(source, limit=4_000_000)
    if not text and await runtime.path_is_file(source):
        raise NoAnswer
    return text or ""


async def palette(project: ProjectInfo, path: Path, runtime: Runtime) -> tuple[Layers | None, str]:
    """The layers by ``layer/datatype``, or None, and the sentence for the viewer."""
    root = Path(project.root).resolve()
    folders = path.parts[len(root.parts):] if path.is_relative_to(root) else ()
    run = folders[2] if len(folders) > 3 and folders[1] == "runs" else ""
    if masks := _mask_layers(path):
        return masks, "Layer names: your mask set (maskset.json)"
    if run.startswith(LAB_RUNS):
        return None, "Generated colours: this layout belongs to no chip process"
    pdk = _process(project, path, run)
    if not pdk:
        return None, "Generated colours: no process is chosen in the project settings"
    node = pdks.node(pdk)
    if node is None or node.physical is None or not node.physical.klayout_layers:
        return None, ("Generated colours: NanoMuck has no layer names for "
                      f"{node.title if node else pdk}")
    source = pdks.physical_files(node.id, runtime)["KLayout layer names"]
    if source not in _kept:
        try:
            layers = gds_view.parse_lyp(
                await asyncio.wait_for(_text_of(source, runtime), ANSWER_S))
        except TimeoutError:  # NoAnswer, too
            return None, ("Generated colours: Linux gave no answer, so the layers have no names. "
                          "Close the file and open it again to try once more.")
        except gds_view.GdsError:
            layers = {}
        if not layers:  # not kept: the kit can be installed at any time
            return None, (f"Generated colours: the layer names of {node.title} were not found. "
                          f"{pdks.install_hint(node)}")
        _kept[source] = layers
    return _kept[source], f"Layer names and colours: {node.title}, from its process kit"
