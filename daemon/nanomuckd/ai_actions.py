"""One-file proposals with explicit approval, stale checks and recovery evidence."""

import difflib
import hashlib
import json
import threading
import time
from pathlib import Path
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field

from nanomuckd.design_suite import selected_file
from nanomuckd.projects import ProjectError


class FileProposal(BaseModel):
    model_config = ConfigDict(extra="forbid")
    descriptorPath: str
    path: str
    content: str = Field(max_length=65536)


class ActionApproval(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str
    approved: bool = False


class AiActions:
    def __init__(self, projects, busy):
        self.projects, self.busy = projects, busy
        self.pending = {}
        self.lock = threading.Lock()

    def prepare(self, request):
        project = self.projects.open(request.descriptorPath)
        path = selected_file(project, self.projects, request.path)
        if path.suffix.lower() not in {
            ".sv",
            ".v",
            ".vh",
            ".svh",
            ".cir",
            ".spice",
            ".py",
            ".c",
            ".h",
            ".md",
            ".sdc",
        }:
            raise ProjectError(
                "AI approvals support existing source/text files, not descriptors or binaries"
            )
        if len(request.content.encode()) > 65536 or "\x00" in request.content:
            raise ProjectError("Proposal must be UTF-8 text up to 64 KiB")
        with path.open("rb") as handle:
            before = handle.read(65537)
        if len(before) > 65536:
            raise ProjectError("Source exceeds 64 KiB")
        try:
            original = before.decode("utf-8")
        except UnicodeError as error:
            raise ProjectError("Source must be UTF-8 text") from error
        identity = uuid4().hex
        record = {
            "id": identity,
            "project": project,
            "descriptorSha256": hashlib.sha256(
                Path(project.descriptorPath).read_bytes()
            ).hexdigest(),
            "path": request.path,
            "before": original,
            "sha256": hashlib.sha256(before).hexdigest(),
            "content": request.content,
            "expires": time.monotonic() + 900,
        }
        with self.lock:
            self.pending = {
                key: value
                for key, value in self.pending.items()
                if value["expires"] > time.monotonic()
            }
            if len(self.pending) >= 64:
                raise ProjectError("Too many pending proposals; reject or wait for expiry")
            self.pending[identity] = record
        return {
            "id": identity,
            "path": request.path,
            "sha256": record["sha256"],
            "diff": "".join(
                difflib.unified_diff(
                    original.splitlines(True),
                    request.content.splitlines(True),
                    fromfile=request.path,
                    tofile=request.path,
                )
            ),
            "expiresInSeconds": 900,
            "warning": "Changes are unverified. Source may execute code when you later run tools.",
        }

    def approve(self, approval):
        if not approval.approved:
            raise ProjectError("Explicit approval is required")
        with self.lock:
            record = self.pending.get(approval.id)
            if not record or record["expires"] <= time.monotonic():
                raise ProjectError("Proposal expired or already consumed")
            project = record["project"]
            fresh = self.projects.open(project.descriptorPath)
            if (
                fresh.root != project.root
                or hashlib.sha256(Path(project.descriptorPath).read_bytes()).hexdigest()
                != record["descriptorSha256"]
            ):
                raise ProjectError("Project configuration changed; prepare a new proposal")
            project = fresh
            if self.busy(project.root):
                raise ProjectError("Stop project runs before applying changes")
            target = selected_file(project, self.projects, record["path"])
            if self.projects.file_sha256(project.root, record["path"]) != record["sha256"]:
                raise ProjectError("Source changed; prepare and review a new proposal")
            recovery = self.projects._inside_root(
                project.root, f".wafersmith/ai-actions/{approval.id}.json"
            )
            recovery.parent.mkdir(parents=True, exist_ok=True)
            evidence = {
                "id": approval.id,
                "path": record["path"],
                "before": record["before"],
                "beforeSha256": record["sha256"],
                "afterSha256": hashlib.sha256(record["content"].encode()).hexdigest(),
                "state": "prepared",
            }
            self.projects._atomic_write(recovery, json.dumps(evidence, indent=2))
            self.projects._atomic_write(target, record["content"])
            del self.pending[approval.id]
            evidence["state"] = "applied"
            self.projects._atomic_write(recovery, json.dumps(evidence, indent=2))
            return {
                "filesChanged": [record["path"]],
                "toolsExecuted": False,
                "recovery": recovery.relative_to(project.root).as_posix(),
            }

    def reject(self, identity):
        with self.lock:
            self.pending.pop(identity, None)
        return {"rejected": True}
