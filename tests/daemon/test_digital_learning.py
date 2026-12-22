import asyncio
import os
from pathlib import Path
from zipfile import ZipFile

import pytest
from nanomuckd.adapters.digital import DigitalAdapter
from nanomuckd.adapters.verilator import SimulationFailed, VerilatorAdapter
from nanomuckd.interop import export_handoff
from nanomuckd.models import Job
from nanomuckd.projects import ProjectService
from nanomuckd.runtime import detect_runtime

EXAMPLES = [
    "counter",
    "digital-verification",
    "digital-mux",
    "digital-pwm",
    "digital-alu",
    "digital-traffic",
    "tiny8-processor",
    "digital-fifo",
    "digital-uart",
    "inference-mac",
]


@pytest.mark.parametrize("template", EXAMPLES)
def test_learning_template_creates_portable_project(tmp_path, template):
    project = ProjectService().create(str(tmp_path), "Learning Project", template)
    assert Path(project.root, "README.md").is_file()
    assert project.descriptor["simulation"]["trace"]
    assert project.descriptor["design"]["testbenches"]
    assert not Path(project.root, ".wafersmith").exists()


@pytest.mark.skipif(
    os.environ.get("NANOMUCK_NATIVE_TESTS") != "1", reason="Requires native tools"
)
@pytest.mark.parametrize("template", EXAMPLES)
@pytest.mark.asyncio
async def test_learning_native_simulation_and_elaboration(tmp_path, template):
    service = ProjectService()
    project = service.create(str(tmp_path), "Native Learning", template)
    runtime = detect_runtime()
    job = Job(
        id="learning-simulation",
        kind="simulation",
        projectRoot=project.root,
        projectName=project.descriptor["name"],
    )
    logs = []

    async def stage(*args):
        pass

    async def log(line):
        logs.append(line)

    try:
        artifacts = await VerilatorAdapter(runtime, service).run(
            job, project, asyncio.Event(), stage, log
        )
    except SimulationFailed as error:
        pytest.fail("\n".join([str(error), *logs[-60:]]))
    assert any(artifact.name.endswith(".vcd") for artifact in artifacts), logs
    if template == "inference-mac":
        # Verify that the exported portable inputs really run after relocation.
        handoff = export_handoff(project, service)
        relocated = tmp_path / "Relocated handoff"
        relocated.mkdir()
        with ZipFile(Path(project.root) / handoff["path"]) as archive:
            archive.extractall(relocated)
        restored = service.open(str(relocated / "Native Learning.sbproj"))
        restored_job = Job(
            id="relocated-simulation",
            kind="simulation",
            projectRoot=restored.root,
            projectName=restored.descriptor["name"],
        )
        artifacts = await VerilatorAdapter(runtime, service).run(
            restored_job, restored, asyncio.Event(), stage, log
        )
        assert any(artifact.name.endswith(".vcd") for artifact in artifacts), logs
    check = Job(
        id="learning-elaboration",
        kind="digital_verification",
        projectRoot=project.root,
        projectName=project.descriptor["name"],
    )
    await DigitalAdapter(runtime, service, "cdc").run(check, project, asyncio.Event(), stage, log)
