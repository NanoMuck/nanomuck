"""Keep the bundled learning paths usable after creating a project copy."""

import json
import re
from pathlib import Path

import pytest
from nanomuckd.projects import ProjectService
from nanomuckd.projects.templates import KEEPS_OLD_ENDING

EXAMPLES = Path(__file__).resolve().parents[2] / "examples"
DESCRIPTORS = sorted(EXAMPLES.rglob("*.sbproj"))
HEADINGS = (
    "Before you start",
    "File map",
    "Step-by-step workflow",
    "Expected observations",
    "Parameters and safe experiments",
    "Troubleshooting",
    "Completion checklist and limits",
)


def declared_inputs(descriptor):
    design = descriptor.get("design", {})
    yield from design.get("sources", [])
    yield from design.get("testbenches", [])
    if descriptor.get("asic", {}).get("sdc"):
        yield descriptor["asic"]["sdc"]
    verification = descriptor.get("digitalVerification", {})
    yield from verification.get("formal", {}).get("sources", [])
    equivalence = verification.get("equivalence", {})
    for key in ("referenceSources", "candidateSources", "cellModels"):
        yield from equivalence.get(key, [])
    for block in descriptor.get("blocks", {}).values():
        yield from block.get("sources", [])
    analog = descriptor.get("analog", {})
    for key in ("netlist", "schematic"):
        if analog.get(key):
            yield analog[key]
    layout = descriptor.get("layout", {})
    if layout:
        yield layout["source"]
        if layout["reference"].get("spice"):
            yield layout["reference"]["spice"]
        if layout.get("postLayout"):
            yield layout["postLayout"]["bench"]
    if descriptor.get("characterization"):
        yield descriptor["characterization"]["datasheet"]
    micro = descriptor.get("microfabrication", {})
    for key in ("profile", "device", "coupon"):
        if micro.get(key):
            yield micro[key]


@pytest.mark.parametrize("source", DESCRIPTORS, ids=lambda path: path.parent.name)
def test_template_guides_survive_creation_and_have_real_inputs(tmp_path, source):
    project = ProjectService().create(str(tmp_path), "Guided Lab", source.parent.name)
    root = Path(project.root)
    guide = (root / "GUIDE.md").read_text(encoding="utf-8")
    readme = (root / "README.md").read_text(encoding="utf-8")
    assert "[GUIDE.md](GUIDE.md)" in readme
    for heading in HEADINGS:
        assert f"## {heading}" in guide
    assert "not tapeout-ready certification" in guide
    assert not (root / ".wafersmith").exists()
    ending = "sbproj" if source.parent.name in KEEPS_OLD_ENDING else "nanomuck"
    assert Path(project.descriptorPath).name == f"Guided Lab.{ending}"
    for relative in declared_inputs(project.descriptor):
        assert (root / relative).is_file(), relative
        assert f"]({relative})" in guide, relative
    for relative in re.findall(r"\[[^\]]+\]\(([^)]+)\)", guide):
        assert not relative.startswith(("http:", "https:"))
        destination = (root / relative).resolve()
        assert destination.is_relative_to(root.resolve()), relative
        assert destination.is_file(), relative


def test_catalogue_covers_every_bundled_template():
    catalogue = (EXAMPLES / "README.md").read_text(encoding="utf-8")
    assert len(DESCRIPTORS) == 37
    for descriptor in DESCRIPTORS:
        guide = (descriptor.parent / "GUIDE.md").relative_to(EXAMPLES).as_posix()
        assert f"]({guide})" in catalogue
        assert json.loads(descriptor.read_text(encoding="utf-8"))["name"] in catalogue
