#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""All checks that run with Icarus Verilog in the terminal. They take less than a minute.

    python3 verify/run_checks.py                 everything
    python3 verify/run_checks.py spi_tb random   only these

    images      the files in sw/images fit to the programs in sw/
    core_tb, spi_tb, periph_tb    the small benches in tb/unit, one part of the chip each
    mcu_tb      the whole chip, the same bench as Simulate RTL
    random      20 random programs on the processor, every instruction compared with the model
    broken      the same with a mistake put into a copy of the ALU: the comparison must find it

Each bench works in .wafersmith/checks/<name>/. The exit code is 0 only if all checks passed.
"""

from __future__ import annotations

import importlib.util
import re
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WORK = ROOT / ".wafersmith" / "checks"
IMAGES = {"hello": ("hello.s", {}), "hello_sim": ("hello.s", {"FAST": 1}),
          "interrupts": ("interrupts.s", {}), "interrupts_sim": ("interrupts.s", {"FAST": 1}),
          "selftest": ("selftest.s", {}), "gl_smoke": ("gl_smoke.s", {})}
SEEDS = range(1, 21)
ALU_RIGHT, ALU_WRONG = "a ^ b_in", "a | b_in"


class CheckFailed(Exception):
    """One check did not pass; the text says why."""


def load(path: Path):
    spec = importlib.util.spec_from_file_location(path.stem, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


asm = load(ROOT / "sw" / "asm.py")
model = load(ROOT / "verify" / "rv32e_model.py")
random_program = load(ROOT / "verify" / "random_program.py")


def image_files(name: str) -> dict[str, bytes]:
    """The files that belong into sw/images for one program, freshly built."""
    source, defines = IMAGES[name]
    program = asm.assemble(asm.read_source(ROOT / "sw" / source, f"sw/{source}"), defines)
    files = {f"{name}.{ending}": data for ending, data in asm.image_files(program).items()}
    if name == "selftest":
        files["selftest.trace"] = model.golden_trace(program.code).encode("ascii")
    return files


def build_command(name: str) -> str:
    source, defines = IMAGES[name]
    extra = "".join(f" -D {key}={value}" for key, value in defines.items())
    return f"python3 sw/asm.py sw/{source}" + (f"{extra} -o sw/images/{name}" if extra else "")


def check_images() -> str:
    for name in IMAGES:
        for file, data in image_files(name).items():
            path = ROOT / "sw" / "images" / file
            if not path.is_file() or path.read_bytes().replace(b"\r\n", b"\n") != \
                    data.replace(b"\r\n", b"\n"):
                command = build_command(name)
                if file.endswith(".trace"):
                    command = ("python3 verify/rv32e_model.py sw/images/selftest.bin --trace "
                               "sw/images/selftest.trace")
                raise CheckFailed(f"sw/images/{file} does not fit to the program. Run: {command}")
    return f"{len(IMAGES)} images fit to their programs"


def run(command: list[str], folder: Path, limit: int = 900) -> tuple[int, str]:
    try:
        done = subprocess.run(command, cwd=folder, stdout=subprocess.PIPE,
                              stderr=subprocess.STDOUT, text=True, errors="replace",
                              timeout=limit, check=False)
    except subprocess.TimeoutExpired:
        return 1, f"stopped after {limit} s"
    return done.returncode, done.stdout


def compile_bench(top: str, files: list[Path], folder: Path) -> Path:
    for file in files:
        if not file.is_file():
            raise CheckFailed(f"{file.relative_to(ROOT).as_posix()} is missing")
    folder.mkdir(parents=True, exist_ok=True)
    binary = folder / f"{top}.vvp"
    code, text = run(["iverilog", "-g2012", "-s", top, "-o", str(binary), *map(str, files)], folder)
    if text.strip():
        print(text.rstrip())
    if code:
        raise CheckFailed("Icarus could not read the sources, see above")
    return binary


def simulate(binary: Path, folder: Path) -> str:
    """Run a bench. It passed when it says PASS, says nowhere FAIL or ERROR and ends with 0."""
    code, text = run(["vvp", "-n", str(binary)], folder)
    if code or "PASS" not in text or re.search(r"\b(FAIL|ERROR)", text):
        raise CheckFailed(text.rstrip() or f"no output, exit code {code}")
    return text


def sources() -> list[Path]:
    return sorted((ROOT / "src").glob("*.sv"))


def check_bench(name: str) -> str:
    folder = WORK / name
    helpers = [path for path in sorted((ROOT / "tb").glob("*.sv")) if path.name != "mcu_tb.sv"]
    bench = ROOT / "tb" / ("mcu_tb.sv" if name == "mcu_tb" else f"unit/{name}.sv")
    text = simulate(compile_bench(name, [*helpers, bench, *sources()], folder), folder)
    return next(line.strip() for line in text.splitlines() if "PASS" in line)


def random_bench(name: str, design: list[Path]) -> Path:
    files = [ROOT / "verify" / "random_tb.sv", ROOT / "tb" / "trace_check.sv", *design]
    return compile_bench("random_tb", files, WORK / name)


def random_run(binary: Path, seed: int) -> int:
    """One random program on the simulated processor; the number of compared steps."""
    folder = binary.parent / f"program{seed:02d}"
    folder.mkdir(exist_ok=True)
    text = random_program.program(seed)
    program = asm.assemble_text(text, name="program.s")
    (folder / "program.s").write_text(text, encoding="utf-8")
    (folder / "program.lst").write_text(program.listing, encoding="utf-8")
    flash = random_program.flash_content(program.code)
    trace = model.golden_trace(flash)
    (folder / "program.trace").write_text(trace, encoding="ascii")
    (folder / "program.hex").write_text(
        "".join(f"{byte:02x}\n" for byte in flash[:random_program.FLASH]), encoding="ascii")
    simulate(binary, folder)
    return trace.count("\n")


def check_random() -> str:
    binary = random_bench("random", sources())
    steps = 0
    for seed in SEEDS:
        try:
            steps += random_run(binary, seed)
        except CheckFailed as error:
            raise CheckFailed(f"random program {seed} (.wafersmith/checks/random/program"
                              f"{seed:02d}):\n{error}") from None
    return f"{len(SEEDS)} programs, {steps} instructions and traps compared"


def check_broken() -> str:
    alu = ROOT / "src" / "mcu_alu.sv"
    text = alu.read_text(encoding="utf-8")
    if text.count(ALU_RIGHT) != 1:
        raise CheckFailed(f"src/mcu_alu.sv must contain `{ALU_RIGHT}` exactly once for this check")
    folder = WORK / "broken"
    folder.mkdir(parents=True, exist_ok=True)
    broken = folder / "mcu_alu.sv"
    broken.write_text(text.replace(ALU_RIGHT, ALU_WRONG), encoding="utf-8")
    binary = random_bench("broken", [broken, *(path for path in sources() if path != alu)])
    for seed in SEEDS:
        try:
            random_run(binary, seed)
        except CheckFailed as error:
            if "TRACE FAIL" not in str(error):
                raise
            return f"`{ALU_WRONG}` instead of `{ALU_RIGHT}` was found by random program {seed}"
    raise CheckFailed("a broken ALU was NOT found by any random program")


CHECKS = {"images": check_images, "core_tb": check_bench, "spi_tb": check_bench,
          "periph_tb": check_bench, "mcu_tb": check_bench, "random": check_random,
          "broken": check_broken}


def main(names: list[str]) -> int:
    wrong = [name for name in names if name not in CHECKS]
    if wrong:
        print(f"{wrong[0]} is not a check, use: " + " ".join(CHECKS), file=sys.stderr)
        return 2
    if not shutil.which("iverilog") or not shutil.which("vvp"):
        print("Icarus Verilog was not found. Run this in the terminal of NanoMuck.",
              file=sys.stderr)
        return 2
    failed = []
    for name in names or CHECKS:
        check = CHECKS[name]
        try:
            detail = check(name) if check is check_bench else check()
            print(f"PASS  {name}: {detail}", flush=True)
        except (CheckFailed, asm.AsmError, model.ModelError, OSError) as error:
            failed.append(name)
            print(f"FAIL  {name}: {error}", flush=True)
    print("Failed: " + " ".join(failed) if failed else "All checks passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
