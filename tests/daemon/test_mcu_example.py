"""The programs, the reference model and the texts of examples/ttihp-mcu, without any chip tool.

The model is checked from outside in two ways, because the same person wrote the model, the
assembler and the self test: with words that Clang made (riscv-ooo/sw/images) and with the
simulator of another project (riscv-ooo/verify/iss.py). The hardware is compared with the model by
verify/run_checks.py and tb/mcu_tb.sv, which need Icarus or Verilator.
"""

from __future__ import annotations

import importlib.util
import io
import json
import re
import subprocess
import sys
from collections import Counter
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
MCU = ROOT / "examples" / "ttihp-mcu"
OOO = ROOT / "examples" / "riscv-ooo"
ALL = set("""lui auipc jal jalr beq bne blt bge bltu bgeu lb lh lw lbu lhu sb sh sw addi slti sltiu
xori ori andi slli srli srai add sub sll slt sltu xor srl sra or and fence fence.i ecall ebreak mret
wfi csrrw csrrs csrrc csrrwi csrrsi csrrci""".split())
TRAP = 0xF000_0000


def load(path: Path):
    spec = importlib.util.spec_from_file_location(f"mcu_{path.stem}", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


checks = load(MCU / "verify" / "run_checks.py")
asm, model, random_program = checks.asm, checks.model, checks.random_program
iss = load(OOO / "verify" / "iss.py")


def words(code: bytes) -> list[int]:
    return [int.from_bytes(code[at:at + 4], "little") for at in range(0, len(code) - 3, 4)]


def image(name: str) -> bytes:
    return (MCU / "sw" / "images" / f"{name}.bin").read_bytes()


def assemble(text: str) -> bytes:
    return asm.assemble_text(text).code


def mistake(text: str) -> str:
    with pytest.raises(asm.AsmError) as error:
        asm.assemble_text(text, name="x.s")
    return str(error.value)


# ---- assembler ---------------------------------------------------------------------------------

def test_every_stored_image_is_what_its_program_gives():
    assert checks.check_images().startswith("6 images")
    stored = {path.name for path in (MCU / "sw" / "images").iterdir()}
    assert stored == {name for image_name in checks.IMAGES
                      for name in checks.image_files(image_name)}


def test_hex_holds_one_byte_per_line_and_the_listing_shows_the_same_words():
    for name in checks.IMAGES:
        code = image(name)
        text = (MCU / "sw" / "images" / f"{name}.hex").read_text(encoding="ascii")
        assert bytes(int(line, 16) for line in text.split()) == code
        assert all(len(line) == 2 for line in text.split())
        listing = (MCU / "sw" / "images" / f"{name}.lst").read_text(encoding="utf-8")
        rows = re.findall(r"^([0-9a-f]{8})  ([0-9a-f]{8})(?: |$)", listing, re.M)
        assert len(rows) > 30
        for address, word in rows:
            at = int(address, 16)
            assert code[at:at + 4] == int(word, 16).to_bytes(4, "little")


@pytest.mark.parametrize(("line", "word"), [
    # worked out by hand from the tables of the unprivileged and the privileged manual
    ("addi x1, x2, -1", 0xFFF10093), ("add a0, a1, a2", 0x00C58533), ("sub t0, t1, t2", 0x407302B3),
    ("srai a0, a0, 31", 0x41F55513), ("lui x5, 0xFFFFF", 0xFFFFF2B7), ("auipc x5, 1", 0x00001297),
    ("lw ra, -4(sp)", 0xFFC12083), ("lbu a5, (s0)", 0x00044783), ("sw a0, 28(sp)", 0x00A12E23),
    ("sb x1, -1(x2)", 0xFE110FA3), ("beq x1, x2, .", 0x00208063), ("bne x1, x2, . - 4", 0xFE209EE3),
    ("jal x1, . - 8", 0xFF9FF0EF), ("jalr x0, 0(x1)", 0x00008067),
    ("csrrw x0, mepc, x4", 0x34121073), ("csrrsi x0, mstatus, 8", 0x30046073),
    ("csrr a0, mcause", 0x34202573), ("ecall", 0x00000073), ("ebreak", 0x00100073),
    ("mret", 0x30200073), ("wfi", 0x10500073), ("fence", 0x0FF0000F), ("fence.i", 0x0000100F),
    ("nop", 0x00000013), ("ret", 0x00008067), ("not a0, a1", 0xFFF5C513),
    ("neg a0, a1", 0x40B00533), ("seqz a0, a1", 0x0015B513), ("snez a0, a1", 0x00B03533)])
def test_known_words(line: str, word: int):
    assert words(assemble(line)) == [word]


@pytest.mark.parametrize("value", [0, 1, -1, 2047, -2048, 2048, -2049, 0x7FF, 0x800, 0xFFF, 0x1000,
                                   0x12345678, 0x7FFFFFFF, 0x80000000, 0xFFFFF800, 0xFFFFFFFF])
def test_li_loads_every_kind_of_number(value: int):
    machine = model.Machine(assemble(f"li a0, {value}"))
    while machine.pc < len(machine.flash):
        machine.step()
    assert machine.x[10] == value & 0xFFFFFFFF


def test_data_labels_constants_and_sums():
    code = assemble("""
        .equ BASE, 0x100            # a comment, with "text" in it
        .equ SUM, (BASE | 3) + 2*(4 - 1) << 1 & 0xFFF
        .word SUM, %hi(0x12345FFF), %lo(0x12345FFF), end, 1b, 1f
        1: .byte 'A', '\\n', 0b11, -1
        .ascii "a,b # c"
        .align 2
        .half 0x1234
        .org 0x40
        1: .asciz "end // \\"x\\""
        end:
    """.replace("1b, 1f", "1f, 1f"))
    # | binds weaker than &, & weaker than <<, << weaker than + (as in C)
    total = (0x103 + 6) << 1 & 0xFFF
    assert words(code)[:6] == [total, 0x12346, 0xFFFFFFFF, 0x4B, 0x18, 0x18]
    assert code[0x18:0x23] == b'A\n\x03\xffa,b # c'
    assert code[0x24:0x26] == b"\x34\x12"
    assert code[0x40:] == b'end // "x"\0'
    assert len(code) == 0x4B


@pytest.mark.parametrize(("text", "message"), [
    ("add x17, x0, x0", "`x17` does not exist in RV32E, use x0 to x15"),
    ("mv a7, a0", "`a7` does not exist in RV32E, use x0 to x15"),
    ("mv s2, a0", "`s2` does not exist in RV32E, use x0 to x15"),
    ("mv r5, a0", "`r5` is not a register, use x0 to x15"),
    ("mul a0, a1, a2", "`mul` is not an instruction of this chip (RV32E has no mul"),
    ("beq a0, a1, far\n.org 0x1004\nfar: nop",
     "`far` is 4100 bytes away, `beq` reaches -4096 to 4092 bytes. Turn the condition around"),
    ("near: nop\n.org 0x1008\nbnez a0, near", "`near` is -4104 bytes away, `bne` reaches"),
    ("j far\n.org 0x100004\nfar: nop", "`far` is 1048580 bytes away, `jal` reaches"),
    ("addi a0, a0, 2048", "2048 does not fit into `addi`: allowed are -2048 to 2047"),
    ("lw a0, 4000(sp)", "4000 does not fit into `lw`: allowed are -2048 to 2047"),
    ("slli a0, a0, 32", "32 does not fit into `slli`: allowed are 0 to 31"),
    ("lui a0, 0x100000", "1048576 does not fit into `lui`: allowed are 0 to 1048575"),
    ("csrrwi a0, mstatus, 32", "32 does not fit into `csrrwi`: allowed are 0 to 31"),
    ("li a0, 0x100000000", "4294967296 does not fit into `li`"),
    (".byte 256", "256 does not fit into `.byte`: allowed are -128 to 255"),
    ("csrr a0, mscratch", "`mscratch` is not a control register of this chip, use one of: mstatus"),
    ("add a0, a1", "write add rd, rs1, rs2"), ("lw a0, sp", "`sp`: write offset(register)"),
    ("ret a0", "write ret"), ("j nowhere", "`nowhere` is not known"),
    ("j 1f\n1 : nop\nj 2b", "there is no label `2:` before this line"),
    ("j x.s", "`x.s` is not known"), ("a: nop\na: nop", "`a` exists already"),
    ("t0: nop", "`t0` is the name of a register"), ("j . + 2", "jumps need a multiple of 4"),
    (".byte 1\nnop", "an instruction stands at address 0x1: put .align 2 before it"),
    (".byte 1\n.word 1", ".word stands at address 0x1: put .align 2 before it"),
    ("nop\n.org 0", ".org 0x0 goes back: the program is at 0x4 already"),
    (".space 4", "`.space` is not known, use one of: .equ .org"),
    ('.include "mcu.inc"', 'write .include "file", alone on its line'),
    (".ascii hello", "`hello` is not a text: write it in double quotes"),
    (".word 1 +", "`1 +` is not complete"), (".word (1", "a closing bracket is missing"),
    (".word 1 2", "`2` was not expected here"), (".word 1 / 2", "is not a number, a name or a sum"),
    ("add a0,, a1", "a value is missing beside a comma"),
])
def test_a_wrong_program_gets_a_clear_message(text: str, message: str):
    assert message in mistake(text)


def test_a_message_names_file_line_and_text_and_all_mistakes_are_listed():
    found = mistake("nop\n  add x17, x0, x0   # here\nnop\nmul a0, a1, a2\nj nowhere")
    assert found.startswith("x.s:2: `x17`")
    assert "\n    add x17, x0, x0   # here\n" in found
    assert "x.s:4: `mul`" in found and "x.s:5: `nowhere`" in found


def run_asm(*arguments: str, folder: Path) -> subprocess.CompletedProcess:
    """As the window starts it: python3 -I -B."""
    return subprocess.run([sys.executable, "-I", "-B", str(MCU / "sw" / "asm.py"), *arguments],
                          cwd=folder, capture_output=True, text=True, timeout=60, check=False)


def test_the_command_writes_three_files_or_stops_with_exit_code_1(tmp_path: Path):
    (tmp_path / "part.inc").write_text(".equ N, 5\n", encoding="utf-8")
    (tmp_path / "good.s").write_text('.include "part.inc"\n.equ M, 1\nli a0, N + M\n',
                                     encoding="utf-8")
    done = run_asm("good.s", "-D", "M=2", folder=tmp_path)
    assert (done.returncode, done.stderr) == (0, "")
    assert done.stdout == "good: 4 bytes, sum 00000088\n"
    assert (tmp_path / "images" / "good.bin").read_bytes() == assemble("li a0, 7")
    assert {path.name for path in (tmp_path / "images").iterdir()} == {
        "good.bin", "good.hex", "good.lst"}

    (tmp_path / "part.inc").write_text("add x17, x0, x0\n", encoding="utf-8")
    (tmp_path / "bad.s").write_text('nop\n.include "part.inc"\n', encoding="utf-8")
    (tmp_path / "gone.s").write_text('nop\n.include "gone.inc"\n', encoding="utf-8")
    bad, gone = run_asm("bad.s", folder=tmp_path), run_asm("gone.s", folder=tmp_path)
    assert bad.returncode == gone.returncode == 1
    assert bad.stderr.startswith("part.inc:1: `x17` does not exist in RV32E, use x0 to x15")
    assert bad.stdout == "" and "Traceback" not in bad.stderr + gone.stderr
    assert gone.stderr.startswith("gone.s:2: cannot read gone.inc: No such file")
    assert not (tmp_path / "images" / "bad.bin").exists()


def test_embed_replaces_only_the_marked_block(tmp_path: Path):
    source = tmp_path / "p.s"
    source.write_text("nop\n" * 20, encoding="utf-8")
    test = tmp_path / "test.py"
    test.write_bytes(b"# a\r\n# BEGIN PROGRAM\r\nPROGRAM_HEX = \"\"\r\n# END PROGRAM\r\nb = 1\r\n")
    for _ in range(2):                       # doing it twice changes nothing
        done = run_asm("p.s", "--embed", "test.py", folder=tmp_path)
        assert done.returncode == 0, done.stderr
        text = test.read_bytes().decode()
        assert text.startswith("# a\r\n# BEGIN PROGRAM\r\nPROGRAM_HEX = (\r\n")
        assert text.endswith(")\r\n# END PROGRAM\r\nb = 1\r\n")
        values: dict = {}
        exec(text, values)
        assert bytes.fromhex(values["PROGRAM_HEX"]) == assemble("nop\n" * 20)
    test.write_text("no block", encoding="utf-8")
    done = run_asm("p.s", "--embed", "test.py", folder=tmp_path)
    assert done.returncode == 1
    assert "test.py needs the lines `# BEGIN PROGRAM` and `# END PROGRAM`" in done.stderr


# ---- the model, checked from outside -----------------------------------------------------------

def test_words_made_by_clang_survive_the_model_and_the_assembler():
    """Decoded to text by the model and assembled again, each word must be the same."""
    count, names = Counter(), set()
    files = sorted((OOO / "sw" / "images").glob("*.bin"))
    assert len(files) == 6
    for path in files:
        lines = []
        for word in words(path.read_bytes()):
            found, text = model.decode(word), model.to_text(word)
            jump = found and (found.name == "jal" or found.name in model.BRANCHES.values())
            if found is None:
                count["not in RV32E"] += 1
            elif jump and found.imm % 4 or found.name == "fence" and word != 0x0FF0000F:
                count["data that looks like a jump or a fence"] += 1
            else:
                count["compared"] += 1
                names.add(found.name)
                lines.append(text)
                continue
            lines.append(f".word {word:#x}")
        assert assemble("\n".join(lines)) == path.read_bytes()[:4 * len(lines)], path.name
    assert count["compared"] >= 1700
    assert count["data that looks like a jump or a fence"] <= 10
    assert names >= {"add", "addi", "andi", "auipc", "beq", "bgeu", "blt", "bltu", "bne", "csrrci",
                     "csrrs", "csrrw", "jal", "jalr", "lbu", "lhu", "lui", "lw", "mret", "or", "sb",
                     "slli", "srli", "sub", "sw", "xor", "xori"}


def other_trace(text: str) -> list[tuple[int, int, int, int, int]]:
    """The trace of the other simulator in our five words."""
    out, store = [], None
    for line in text.splitlines():
        kind, *rest = line.split()
        if kind == "S":
            address, data, lanes = int(rest[0], 16), int(rest[1], 16), int(rest[2], 16)
            lane = address & 3
            store = (0x1000_0000 | {1: 0, 3: 1, 15: 2}[lanes >> lane], 0, address, data >> 8 * lane)
        elif kind == "C":
            pc, register = int(rest[0], 16), int(rest[1])
            written = register not in (0, 32)
            out.append((pc, *(store or ((register, int(rest[2], 16), 0, 0) if written
                                        else (0, 0, 0, 0)))))
            store = None
        else:
            assert kind == "T"
            out[-1] = (out[-1][0], TRAP, 0, 0, 0)
    return out


def both(code: bytes):
    """Run a program for address 0x1000_0000 on our model and on the other simulator."""
    text = io.StringIO()
    other = iss.ISS(code, trace_file=text, max_instr=20000)
    other.run()
    assert other.stop_reason.startswith("exit: pc==0"), other.stop_reason
    ours = model.Machine(b"", ram_base=0x1000_0000, ram=code, start=0x1000_0000,
                         pc_mask=0xFFFF_FFFC)
    trace = []
    while ours.pc and len(trace) < 20000:
        trace.append(ours.step())
        if trace[-1][1] == TRAP:
            break
    return ours, trace, other, other_trace(text.getvalue())


def test_random_programs_do_the_same_on_a_simulator_of_another_project():
    names, steps = set(), 0
    for seed in range(40):
        code = assemble(random_program.program(seed, chip=False))
        ours, trace, other, expected = both(code)
        assert trace == expected, seed
        assert ours.x == other.reg[:16]
        assert all(other.ram[at] == byte for at, byte in ours.ram.items())
        steps += len(trace)
        names |= {model.decode(ours.read(line[0], 4)).name for line in trace}
    assert steps > 15000
    assert names == {name for name in ALL if not name.startswith(("csr", "fence"))} - {
        "ecall", "ebreak", "mret", "wfi"}


@pytest.mark.parametrize(("last", "cause"), [("ecall", 11), ("ebreak", 3), (".word 0", 2)])
def test_control_registers_do_the_same_on_a_simulator_of_another_project(last: str, cause: int):
    ours, trace, other, expected = both(assemble(f"""
        li a0, 0x1234
        csrrw a1, mepc, a0
        csrrs a2, mepc, x0
        li a3, 0x30
        csrrc a4, mepc, a3
        csrrsi a5, mepc, 12
        csrrci t0, mepc, 4
        csrrwi t1, mcause, 9
        csrrs t2, mcause, a3
        csrrsi x0, mstatus, 8
        fence
        csrr s0, mepc
        csrr s1, mstatus
        {last}
    """))
    assert trace[:-1] == expected[:-1] and len(trace) == len(expected) == 15
    assert trace[-1][1:3] == (TRAP, cause) and expected[-1][1] == TRAP
    assert ours.x == other.reg[:16]
    assert (ours.mepc, ours.mcause) == (other.mepc, other.mcause) == (0x1000_0038, cause)
    assert (ours.irq_on, ours.irq_on_before) == (other.mie, other.mpie) == (0, 1)


# ---- self test and trace -----------------------------------------------------------------------

def test_the_self_test_does_every_instruction_and_every_trap():
    machine = model.Machine(image("selftest"))
    trace = model.run(machine, 5000)
    assert machine.devices.exit_code == 0
    stored = (MCU / "sw" / "images" / "selftest.trace").read_text(encoding="ascii")
    assert model.trace_text(trace) == stored
    assert 800 < len(trace) <= model.MAX_TRACE_LINES
    assert re.fullmatch(r"([0-9a-f]{40}\n)+", stored)
    done = set()
    for pc, kind, _, _, _ in trace:
        if kind != TRAP:
            done.add(model.decode(machine.read(pc, 4)).name)
    causes = {value for _, kind, value, _, _ in trace if kind == TRAP}
    assert done == ALL - {"ecall", "ebreak"}                # these two only ever trap
    assert causes == {0, 2, 3, 4, 6, 11}
    assert {kind & 0xF for _, kind, _, _, _ in trace if kind >> 28 == 1} == {0, 1, 2}
    # the last line is the store that ends the simulation
    assert trace[-1][1:] == (0x1000_0002, 0, 0x0200_00FC, 0)


def broken(name: str, change):
    class Broken(model.Machine):
        @staticmethod
        def calculate(operation: str, a: int, b: int) -> int:
            result = model.Machine.calculate(operation, a, b)
            return change(a, b, result) if operation == name else result
    return Broken


@pytest.mark.parametrize(("name", "change", "group"), [
    ("xor", lambda a, b, y: a | b, 4), ("and", lambda a, b, y: a, 4),
    ("sra", lambda a, b, y: a >> (b & 31), 5), ("sll", lambda a, b, y: a << (b & 63), 5),
    ("slt", lambda a, b, y: int(a < b), 3), ("sltu", lambda a, b, y: int(a <= b), 3),
    ("sub", lambda a, b, y: y + 1, 2)])
def test_the_self_test_itself_finds_a_wrong_processor(name: str, change, group: int):
    """It ends with the number of the group, also without the golden trace."""
    machine = broken(name, change)(image("selftest"))
    model.run(machine, 5000)
    assert machine.devices.exit_code == group


def test_illegal_words_and_random_programs_reach_every_trap():
    for text, word in random_program.ILLEGAL.items():
        machine = model.Machine(word.to_bytes(4, "little"))
        assert machine.step()[1:3] == (TRAP, 2), text
    causes, steps, far = Counter(), 0, set()
    for seed in checks.SEEDS:
        program = assemble(random_program.program(seed))
        assert program == assemble(random_program.program(seed))
        trace = model.golden_trace(random_program.flash_content(program)).splitlines()
        far |= {int(line[:8], 16) >> 12 for line in trace}
        steps += len(trace)
        causes.update(line[16:24] for line in trace if line[8:16] == "f0000000")
    assert set(causes) == {f"{cause:08x}" for cause in (0, 2, 3, 4, 6, 11)}
    assert steps > 20 * 400
    assert max(far) > 600 and len(far) > 100        # jumps over long distances


def test_the_model_stops_where_a_real_chip_has_no_known_answer():
    for text, message in (("lw a0, 0x100(x0)", "reads flash at 0x00000100, behind the program"),
                          ("li a0, 0x01000000\nlw a0, 0(a0)", "that was never written"),
                          ("1: j 1b", "does not end within 4096 lines"),
                          ("li a0, 0x02000000\nsw a0, 0xFC(a0)", "SIM_EXIT 33554432")):
        with pytest.raises(model.ModelError, match=re.escape(message)):
            model.golden_trace(assemble(text))


# ---- what the programs do ----------------------------------------------------------------------

def test_hello_says_hello_and_blinks():
    machine = model.Machine(image("hello_sim"))
    out, changes = 0, 0
    while changes < 6:
        machine.step()
        if machine.devices.out != out:
            out, changes = machine.devices.out, changes + 1
            assert out == changes % 2
    assert machine.devices.sent == b"Hello from my chip!\r\n....."
    assert machine.devices.ram_commands == [] and machine.ram == {}
    real = model.Machine(image("hello"))
    model.run(real, 3000)
    assert real.devices.sent == b"Hello from my chip!\r\n" and real.devices.divider == 217


def test_interrupts_echoes_counts_and_blinks_without_touching_the_main_program():
    machine = model.Machine(image("interrupts_sim"))
    devices = machine.devices
    changes, last, interrupts = 0, 0, 0
    for step in range(6000):
        if step in (1000, 2000, 3000):
            devices.receive(b"AbC"[step // 1000 - 1])
        if step in (1200, 2000, 2600, 4000, 4500):
            devices.set_pins(0x09)
        if step in (1300, 2100, 2700, 4100, 4600):
            devices.set_pins(0x08)
        interrupts += machine.step()[1] == TRAP
        changes, last = changes + (devices.out & 1 != last), devices.out & 1
        assert devices.exit_code is None and devices.out < 0x10
    assert devices.sent == b"Ready\r\nAbC" and not devices.lost
    assert devices.out >> 1 == 5
    assert 40 < changes < 65                                # every 10,000 of 600,000 clocks
    assert interrupts >= changes + 7
    assert devices.ram_commands == [0x66, 0x99]
    assert machine.x[2] in (0x0100_1000, 0x0100_0FF0)
    assert min(machine.ram) >= 0xFF0 and max(machine.ram) < 0x1000


def test_interrupts_reports_a_register_that_was_changed():
    machine = model.Machine(image("interrupts_sim"))
    model.run(machine, 800)
    machine.x[6] ^= 1
    model.run(machine, 100)
    assert machine.devices.exit_code == 1 and machine.devices.out == 0x80


def test_gl_smoke_is_short_and_shows_every_part_at_the_pins():
    machine = model.Machine(image("gl_smoke"))
    steps = 0
    while not machine.devices.sent.endswith(b"\n"):
        machine.step()
        steps += 1
    assert machine.devices.sent == b"SBM1 OK\r\n" and machine.devices.divider == 16
    assert steps <= 300
    for pins in (0x08, 0xFD, 0x5A):
        machine.devices.set_pins(pins)
        model.run(machine, 10)
        assert machine.devices.out == ~pins & 0xEF
    assert machine.devices.exit_code is None


# ---- one truth in several files ----------------------------------------------------------------

def read(name: str) -> str:
    return (MCU / name).read_text(encoding="utf-8")


def test_the_export_test_holds_the_program_gl_smoke():
    """If this fails: python3 sw/asm.py sw/gl_smoke.s --embed test/test.py"""
    block = re.search(r"^# BEGIN PROGRAM\n(.*?)^# END PROGRAM$", read("test/test.py"), re.M | re.S)
    assert block, "test/test.py has no program block"
    assert bytes.fromhex("".join(re.findall(r'"([0-9a-f]*)"', block[1]))) == image("gl_smoke")


def test_the_clock_of_the_timing_file_is_the_clock_of_the_project():
    project = json.loads(read("ttihp-mcu.sbproj"))
    period = re.search(r"^create_clock .*-period ([0-9.]+) ", read("constraints/mcu.sdc"), re.M)
    assert float(period[1]) == project["asic"]["clock"]["periodNs"]
    assert project["asic"]["sdc"] == "constraints/mcu.sdc"
    clock = f"{float(period[1]):g} ns ({1000 / float(period[1]):g} MHz)"
    assert f"built for a clock of {clock}" in read("README.md")
    assert f"| Clock for the build | {clock} |" in read("GUIDE.md")


def test_the_register_table_of_the_readme_is_the_one_of_the_programs():
    table = dict(re.findall(r"^\| `(0x[0-9A-F]{2})` \| `(\w+)` \|", read("README.md"), re.M))
    names = dict(re.findall(r"^\s*\.equ (\w+),\s+(0x[0-9A-F]{2})\s", read("sw/mcu.inc"), re.M))
    assert len(table) == 14
    assert {name: offset for offset, name in table.items()} == names


def test_the_pin_table_of_the_readme_is_the_one_of_the_project():
    pins = json.loads(read("ttihp-mcu.sbproj"))["target"]["info"]["pinout"]
    table = dict(re.findall(r"^\| `(u(?:i|o|io)\[\d\])` \| ([^|]+) \|", read("README.md"), re.M))
    assert set(table) == {f"{bank}[{bit}]" for bank in ("ui", "uo", "uio") for bit in range(8)}
    assert table == {pin: text for pin, text in pins.items()}


def test_the_numbers_of_the_guide_are_the_real_ones():
    guide = read("GUIDE.md")
    lines = read("sw/images/selftest.trace").count("\n")
    assert f"{lines} steps" in guide and f"`{lines} instructions were right`" in guide
    assert read("src/mcu_alu.sv").count(checks.ALU_RIGHT) == 1
    assert f"`{checks.ALU_RIGHT}`" in guide and f"`{checks.ALU_WRONG}`" in guide
    modules = {path.stem for path in (MCU / "src").glob("*.sv")}
    assert len(modules) == 13 and "12 modules below" in guide


def test_lesson_6_shows_the_right_lines():
    """`a | b_in` breaks xor and the test for equal. The model with this mistake shows the step."""
    class Wrong(broken("xor", lambda a, b, y: a | b)):
        def step(self):
            found, pc = model.decode(self.read(self.pc, 4)), self.pc
            line = super().step()
            if found.name in ("beq", "bne"):
                equal = not ~self.x[found.rs1] & self.x[found.rs2]
                taken = equal == (found.name == "beq")
                self.pc = pc + (found.imm if taken else 4)
            return line

    golden = model.golden_trace(image("selftest")).splitlines()
    chip = model.trace_text(model.run(Wrong(image("selftest")), 100)).splitlines()
    step, (right, wrong) = next((number, pair) for number, pair in
                                enumerate(zip(golden, chip, strict=False), 1) if pair[0] != pair[1])
    word = int.from_bytes(image("selftest")[int(wrong[:8], 16):][:4], "little")

    def shown(line: str) -> str:
        return f"at {line[:8]}: x{int(line[8:16], 16)} = {line[16:24]}"
    guide = read("GUIDE.md")
    assert (f"TRACE FAIL: instruction {step} of {len(golden)} is wrong (word {word:08x})\n"
            f"  should be:  {shown(right)}\n  the chip:   {shown(wrong)}\n") in guide
    listing = read("sw/images/hello.lst") + read("sw/images/selftest.lst")
    rows = re.findall(r"^0000.*$", guide, re.M)
    assert len(rows) == 4 and all(f"{row}\n" in listing for row in rows[1:])
    assert rows[0] in listing


def test_the_testbench_prints_what_the_guide_promises():
    bench = read("tb/mcu_tb.sv")
    for text in ("MCU PASS", "Hello from my chip!", "instructions were right", "the UART sent",
                 "The chip sent", "hello_text"):
        assert text in bench and text in read("GUIDE.md")
    assert 'string hello_text = "Hello from my chip!";' in bench
    messages = "".join(read(f"tb/{name}.sv") for name in ("spi_ram_model", "uart_probe"))
    for text in ("FAIL: RAM: the program has to send 66h and 99h first",
                 "FAIL: RAM: selected for longer than 8 us"):
        assert text in messages and text in read("GUIDE.md")


def test_no_place_is_left_open():
    for name in ("README.md", "GUIDE.md"):
        assert not re.search(r"\b(TODO|FIXME|TBD|XXX)\b", read(name))


def test_every_assembler_command_in_the_texts_works(tmp_path: Path):
    texts = read("GUIDE.md") + read("README.md")
    commands = set(re.findall(r"python3 sw/asm\.py ([^`\n]+)", texts))
    assert len(commands) >= 3
    for command in commands:
        arguments = command.split()
        (tmp_path / "test").mkdir(exist_ok=True)
        (tmp_path / "test" / "test.py").write_text("# BEGIN PROGRAM\n# END PROGRAM\n",
                                                   encoding="utf-8")
        if arguments[0] != "--help":
            arguments[0] = str(MCU / arguments[0])
            arguments += ["-o", "out"] if "-o" not in arguments else []
        done = run_asm(*arguments, folder=tmp_path)
        assert done.returncode == 0, (command, done.stderr)


def test_the_trace_command_of_the_guide_writes_the_stored_trace(tmp_path: Path):
    command = "python3 verify/rv32e_model.py sw/images/selftest.bin --trace"
    assert f"`{command} sw/images/selftest.trace`" in read("GUIDE.md")
    done = subprocess.run([sys.executable, "-I", "-B", str(MCU / "verify" / "rv32e_model.py"),
                           str(MCU / "sw" / "images" / "selftest.bin"), "--trace", "new.trace"],
                          cwd=tmp_path, capture_output=True, text=True, timeout=60, check=False)
    assert done.returncode == 0, done.stderr
    assert (tmp_path / "new.trace").read_text(encoding="ascii") == read("sw/images/selftest.trace")


def test_the_buttons_that_the_guide_names_exist_in_the_window():
    guide = read("GUIDE.md")
    window = "\n".join(path.read_text(encoding="utf-8")
                       for path in (ROOT / "app/src").rglob("*.tsx") if ".test." not in path.name)
    for button in ("Create project", "Run lint", "Run review", "Digital checks", "Save details",
                   "Build tile", "Export repository", "Run repository checks",
                   "Check GitHub results", "Explore timing paths", "View layout",
                   "Open in native KLayout", "Validate & apply"):
        assert f"**{button}**" in guide, button
        assert re.search(rf'[>"]\s*{button.replace("&", "&(?:amp;)?")}[<"]', window), button
