import json
from pathlib import Path

import pytest
from nanomuckd.ai_actions import ActionApproval, AiActions, FileProposal
from nanomuckd.projects import ProjectError, ProjectService


def setup(tmp_path):
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Approvals", "counter")
    return project, AiActions(projects, lambda _: False)


@pytest.mark.parametrize("newline", [b"\n", b"\r\n"])
def test_proposal_requires_exact_approval_and_has_recovery(tmp_path, newline):
    project, actions = setup(tmp_path)
    target = Path(project.root, "src/counter.sv")
    target.write_bytes(target.read_bytes().replace(b"\r\n", b"\n").replace(b"\n", newline))
    original = target.read_bytes()
    before = target.read_text()
    proposal = actions.prepare(
        FileProposal(
            descriptorPath=project.descriptorPath,
            path="src/counter.sv",
            content=before + "\n// reviewed\n",
        )
    )
    assert target.read_text() == before and "+// reviewed" in proposal["diff"]
    with pytest.raises(ProjectError, match="approval"):
        actions.approve(ActionApproval(id=proposal["id"]))
    result = actions.approve(ActionApproval(id=proposal["id"], approved=True))
    assert "// reviewed" in target.read_text() and not result["toolsExecuted"]
    saved = json.loads(Path(project.root, result["recovery"]).read_text())
    assert saved["before"].encode("utf-8") == original and saved["state"] == "applied"
    with pytest.raises(ProjectError, match="consumed"):
        actions.approve(ActionApproval(id=proposal["id"], approved=True))


def test_stale_busy_and_rejected_changes_never_apply(tmp_path):
    project, actions = setup(tmp_path)
    request = FileProposal(
        descriptorPath=project.descriptorPath, path="src/counter.sv", content="replacement"
    )
    proposal = actions.prepare(request)
    actions.busy = lambda _: True
    with pytest.raises(ProjectError, match="Stop"):
        actions.approve(ActionApproval(id=proposal["id"], approved=True))
    actions.busy = lambda _: False
    target = Path(project.root, request.path)
    target.write_text("external edit")
    with pytest.raises(ProjectError, match="changed"):
        actions.approve(ActionApproval(id=proposal["id"], approved=True))
    actions.reject(proposal["id"])
    with pytest.raises(ProjectError, match="consumed"):
        actions.approve(ActionApproval(id=proposal["id"], approved=True))
    assert target.read_text() == "external edit"


def test_expired_proposal_cannot_apply(tmp_path):
    project, actions = setup(tmp_path)
    target = Path(project.root, "src/counter.sv")
    before = target.read_text()
    proposal = actions.prepare(
        FileProposal(
            descriptorPath=project.descriptorPath, path="src/counter.sv", content="replacement"
        )
    )
    actions.pending[proposal["id"]]["expires"] = 0
    with pytest.raises(ProjectError, match="expired"):
        actions.approve(ActionApproval(id=proposal["id"], approved=True))
    assert target.read_text() == before


def test_changed_project_configuration_invalidates_approval(tmp_path):
    project, actions = setup(tmp_path)
    proposal = actions.prepare(
        FileProposal(
            descriptorPath=project.descriptorPath, path="src/counter.sv", content="replacement"
        )
    )
    descriptor = Path(project.descriptorPath)
    content = json.loads(descriptor.read_text())
    content["name"] = "Changed configuration"
    descriptor.write_text(json.dumps(content))
    with pytest.raises(ProjectError, match="configuration changed"):
        actions.approve(ActionApproval(id=proposal["id"], approved=True))


@pytest.mark.parametrize("path", ["../escape.sv", ".env", "missing.sv"])
def test_unsafe_or_unsupported_proposals_rejected(tmp_path, path):
    project, actions = setup(tmp_path)
    with pytest.raises((ProjectError, OSError)):
        actions.prepare(FileProposal(descriptorPath=project.descriptorPath, path=path, content="x"))


def test_the_project_file_itself_takes_no_proposal(tmp_path):
    project, actions = setup(tmp_path)
    with pytest.raises(ProjectError, match="not descriptors"):
        actions.prepare(FileProposal(descriptorPath=project.descriptorPath, content="x",
                                     path=Path(project.descriptorPath).name))
