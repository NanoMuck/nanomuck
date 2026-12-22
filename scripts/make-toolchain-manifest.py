#!/usr/bin/env python3
"""Build a DRAFT toolchain manifest from the managed runtime and the repository's pins (TC-1).

    .venv\\Scripts\\python.exe scripts\\make-toolchain-manifest.py --id lts-2026.1-candidate \\
        --output runtime/toolchains/lts-candidate.json

It probes the runtime through the daemon's Runtime abstraction (the same read-only probes the
adapters use), reads the PDK pins of daemon/nanomuckd/pdks.py and the pins of
runtime/windows/provision-eda.sh, and links docs/evidence/rtl-to-gds-counter.json by SHA-256 as
the verification evidence. It never invents a value: whatever it cannot read is written as null,
the manifest is then not valid, and the exact missing fields are printed (exit status 2). A valid
result is written with status "candidate"; a maintainer promotes it. Nothing is installed or
changed in the runtime.

    --check FILE        validate an existing manifest (and its evidence hashes); no probing
    --facts-out FILE    keep what was read from the runtime (for review or an offline rerun)
    --facts-in FILE     build from a saved facts file instead of probing the runtime
    --stdout            print the manifest instead of writing a file
    --require-valid     write nothing unless the manifest is valid
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "daemon"))

from nanomuckd.toolchains import draft  # noqa: E402
from nanomuckd.toolchains.manifest import (  # noqa: E402
    InvalidManifest,
    load_manifest_file,
    verify_evidence,
)

DEFAULT_OUTPUT = "runtime/toolchains/draft.json"


def parse_args(argv: list[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--id", default="lts-draft", help="bundle id (for example lts-2026.1)")
    parser.add_argument("--channel", choices=("lts", "preview", "custom"), default="lts")
    parser.add_argument("--output", default=DEFAULT_OUTPUT, help="manifest file to write")
    parser.add_argument("--evidence", default=draft.EVIDENCE_PATH,
                        help="verification output to link (repository-relative)")
    parser.add_argument("--tools", default=",".join(draft.DEFAULT_TOOLS),
                        help="comma-separated tool ids")
    parser.add_argument("--pdk", action="append", dest="pdks", help="PDK node (default sky130A)")
    parser.add_argument("--title")
    parser.add_argument("--supersedes")
    parser.add_argument("--facts-in")
    parser.add_argument("--facts-out")
    parser.add_argument("--check")
    parser.add_argument("--stdout", action="store_true")
    parser.add_argument("--require-valid", action="store_true")
    return parser.parse_args(argv)


def print_problems(problems: list, out=sys.stdout) -> None:
    for item in problems:
        print(f"  {item.path or '/'}: {item.message}", file=out)


def check(path: Path) -> int:
    loaded = load_manifest_file(path)
    if isinstance(loaded, InvalidManifest):
        print(f"{path}: NOT VALID")
        print_problems(loaded.problems)
        return 2
    problems = verify_evidence(loaded.data, ROOT)
    if problems:
        print(f"{path}: valid, but its evidence does not match the repository")
        print_problems(problems)
        return 2
    print(f"{path}: valid (bundle {loaded.id}, status {loaded.status}, sha256 {loaded.sha256})")
    return 0


async def build(args: argparse.Namespace) -> int:
    tools = tuple(item.strip() for item in args.tools.split(",") if item.strip())
    pdks = tuple(args.pdks or ("sky130A",))
    if args.facts_in:
        facts = json.loads(Path(args.facts_in).read_text(encoding="utf-8"))
    else:
        from nanomuckd.runtime import detect_runtime

        runtime = detect_runtime()
        facts = await draft.collect_facts(runtime, ROOT, tool_ids=tools, pdk_names=pdks)
        if not facts["runtime"]["available"]:
            print(f"The runtime is not available: {facts['runtime']['reason']}")
    if args.facts_out:
        Path(args.facts_out).write_text(json.dumps(facts, indent=2) + "\n", encoding="utf-8",
                                        newline="\n")
    manifest, problems, warnings = draft.build_draft(
        facts, ROOT, bundle_id=args.id, channel=args.channel, evidence_path=args.evidence,
        tool_ids=tools, pdk_names=pdks, title=args.title, supersedes=args.supersedes)
    for warning in warnings:
        print(f"warning: {warning}")
    text = draft.manifest_text(manifest)
    if args.stdout:
        sys.stdout.write(text)
    elif problems and args.require_valid:
        print("Not written (--require-valid).")
    else:
        target = (ROOT / args.output) if not Path(args.output).is_absolute() else Path(args.output)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8", newline="\n")
        print(f"Wrote {args.output}: status {manifest['status']}")
    if problems:
        print(f"The manifest is a draft: {len(problems)} problem(s). A value that could not be "
              "read is null; nothing was invented.")
        print_problems(problems)
        return 2
    print("Valid: every tool and PDK has an immutable pin and linked evidence, and the manifest "
          "equals what the verification run recorded. A maintainer promotes the candidate.")
    return 0


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if args.check:
        return check(Path(args.check))
    return asyncio.run(build(args))


if __name__ == "__main__":
    raise SystemExit(main())
