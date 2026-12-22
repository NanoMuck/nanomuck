"""Finish the evidence review once the already-running native PVT batch terminates."""

import asyncio
import json
import os
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
OUTPUT = REPO / "examples/pwm-analog-chip/layout/combined"


async def main():
    while True:
        try:
            matrix = json.loads((OUTPUT / "fullchip-pvt.json").read_text())
        except (OSError, ValueError):
            matrix = {}
        if (
            matrix.get("status") in {"passed", "failed"}
            and not (OUTPUT / "pvt/runner.lock").exists()
        ):
            break
        await asyncio.sleep(30)
    process = await asyncio.create_subprocess_exec(
        sys.executable,
        "scripts/review-chip-reliability.py",
        cwd=REPO,
        creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
    )
    code = await process.wait()
    if code:
        raise SystemExit(code)
    print(f"Native PVT batch: {matrix['status']}; reliability review updated", flush=True)


if __name__ == "__main__":
    asyncio.run(main())
