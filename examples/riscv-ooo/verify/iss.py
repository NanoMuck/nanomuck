#!/usr/bin/env python3
# =============================================================================
# iss.py -- Golden reference instruction-set simulator for the kv260-rv32-ooo
#           out-of-order RV32IM core verification (co-sim diff target).
#
# ISA:  RV32I + M extension + Zicsr subset (mstatus/mtvec/mepc/mcause/
#       mcycle/minstret + high halves + user mirrors), ECALL/EBREAK/MRET,
#       FENCE = nop. CSR/trap semantics mirror rtl/inorder/rv32_csr.sv.
#
# Memory map (from SPEC.md):
#   RAM  64KB @ 0x1000_0000  (flat binary loaded here, entry pc = 0x1000_0000)
#   UART      @ 0x4000_0000  (+0 TXDATA W, +4 RXDATA R, +8 STATUS R, +12 BAUDDIV)
#   All other reads -> 0xDEADBEEF; other writes ignored.
#
# Trace format (see sim_ooo/README_TRACE.md -- the binding contract):
#   "C %08x %02d %08x"  pc, rd (decimal, 32 = no rd write), value written
#   "S %08x %08x %x"    byte addr, lane-shifted dmem_wdata, wstrb  (RAM stores
#                       only; UART-region stores are consumed as output and
#                       produce NO S line -- RTL must suppress them likewise)
#   "T %08x"            trap taken, target = mtvec (after the trapping
#                       instruction's C line)
#
# Termination: pc == 0x00000000 (jump back to boot), or --max-instr, or
# 1000 consecutive fetches of the same pc (spin). On exit: register dump
# "R xN=%08x" (x1..x31) to <out>.reg and UART transcript to <out>.uart.
#
# CLI: iss.py program.bin --out trace.txt [--max-instr N] [--rx-file f]
#      iss.py --self-test
# =============================================================================
import argparse
import sys

RAM_BASE = 0x10000000
RAM_SIZE = 0x10000            # 64 KiB
RAM_END = RAM_BASE + RAM_SIZE
UART_BASE = 0x40000000
UART_END = 0x40000100
UART_TXDATA = 0x00
UART_RXDATA = 0x04
UART_STATUS = 0x08
UART_BAUDDIV = 0x0C
UNMAPPED_READ = 0xDEADBEEF
MASK32 = 0xFFFFFFFF

# CSR addresses
CSR_MSTATUS = 0x300
CSR_MTVEC = 0x305
CSR_MEPC = 0x341
CSR_MCAUSE = 0x342
CSR_MCYCLE = 0xB00
CSR_MINSTRET = 0xB02
CSR_MCYCLEH = 0xB80
CSR_MINSTRETH = 0xB82
CSR_CYCLE = 0xC00
CSR_INSTRET = 0xC02
CSR_CYCLEH = 0xC80
CSR_INSTRETH = 0xC82

# mcause values
CAUSE_ILLEGAL = 2
CAUSE_EBREAK = 3
CAUSE_ECALL = 11


def s32(x):
    """Interpret a 32-bit unsigned value as signed."""
    x &= MASK32
    return x - (1 << 32) if x & 0x80000000 else x


def sext(x, bits):
    """Sign-extend the low `bits` of x to 32 bits (returned unsigned)."""
    x &= (1 << bits) - 1
    if x & (1 << (bits - 1)):
        x -= 1 << bits
    return x & MASK32


class ISS:
    def __init__(self, program, rx_bytes=b"", max_instr=200000,
                 spin_limit=1000, trace_file=None):
        # Architectural state
        self.reg = [0] * 32
        self.pc = RAM_BASE
        # RAM: flat window, program preloaded at offset 0
        self.ram = bytearray(RAM_SIZE)
        self.ram[0:len(program)] = program
        # CSR state (mirrors rtl/inorder/rv32_csr.sv reset values)
        self.mie = 0
        self.mpie = 0
        self.mpp = 3
        self.mtvec = 0
        self.mepc = 0
        self.mcause = 0
        # NOTE: in the ISS, mcycle advances once per simulated instruction
        # (the ISS has no cycle concept). This is DETERMINISTIC but will NOT
        # match RTL mcycle. minstret = retired non-trapping instructions and
        # IS bit-comparable with RTL. See README_TRACE.md.
        self.mcycle = 0
        self.minstret = 0
        # UART
        self.rx = bytearray(rx_bytes)
        self.uart_out = bytearray()
        self.bauddiv = 868
        # Control
        self.max_instr = max_instr
        self.spin_limit = spin_limit
        self.trace = trace_file
        self.stop_reason = None
        self.steps = 0

    # ------------------------------------------------------------------ trace
    def _trace_c(self, pc, rd, val):
        self.trace.write("C %08x %02d %08x\n" % (pc, rd, val & MASK32))

    def _trace_s(self, addr, wdata, wstrb):
        self.trace.write("S %08x %08x %x\n" % (addr, wdata & MASK32, wstrb))

    def _trace_t(self, target):
        self.trace.write("T %08x\n" % target)

    # ---------------------------------------------------------------- memory
    def _ram_read(self, addr, size):
        off = addr - RAM_BASE
        v = 0
        for i in range(size):
            v |= self.ram[off + i] << (8 * i)
        return v

    def load(self, addr, size):
        """Raw little-endian load of `size` bytes; returns 32-bit unsigned."""
        addr &= MASK32
        if RAM_BASE <= addr and addr + size <= RAM_END:
            return self._ram_read(addr, size)
        if UART_BASE <= addr < UART_END and size == 4:
            return self._uart_read(addr - UART_BASE)
        return UNMAPPED_READ

    def _uart_read(self, off):
        if off == UART_RXDATA:
            if self.rx:
                return self.rx.pop(0)
            return 0
        if off == UART_STATUS:
            # bit0 rx_valid, bit1 tx_busy (never busy in ISS)
            return 1 if self.rx else 0
        if off == UART_BAUDDIV:
            return self.bauddiv
        return UNMAPPED_READ

    def store(self, addr, val, size):
        """Store low `size` bytes of val. Emits S trace for RAM stores.
        UART TXDATA stores are consumed as program output (no S line)."""
        addr &= MASK32
        val &= MASK32
        if UART_BASE <= addr < UART_END:
            off = addr - UART_BASE
            if off == UART_TXDATA:
                self.uart_out.append(val & 0xFF)
            elif off == UART_BAUDDIV:
                self.bauddiv = val
            # other UART offsets: write ignored
            return
        if RAM_BASE <= addr and addr + size <= RAM_END:
            off = addr - RAM_BASE
            for i in range(size):
                self.ram[off + i] = (val >> (8 * i)) & 0xFF
            # Trace the bus view: lane-shifted wdata + wstrb, byte address.
            lane = addr & 3
            wdata = (val & ((1 << (8 * size)) - 1)) << (8 * lane)
            wstrb = ((1 << size) - 1) << lane
            self._trace_s(addr, wdata, wstrb)
        # unmapped store: dropped silently (no trace)

    def fetch(self, addr):
        if RAM_BASE <= addr <= RAM_END - 4:
            return self._ram_read(addr, 4), True
        return 0, False

    # ------------------------------------------------------------------- CSR
    def csr_read(self, addr):
        if addr == CSR_MSTATUS:
            return (self.mpp << 11) | (self.mpie << 7) | (self.mie << 3)
        if addr == CSR_MTVEC:
            return self.mtvec
        if addr == CSR_MEPC:
            return self.mepc
        if addr == CSR_MCAUSE:
            return self.mcause
        if addr in (CSR_MCYCLE, CSR_CYCLE):
            return self.mcycle & MASK32
        if addr in (CSR_MCYCLEH, CSR_CYCLEH):
            return (self.mcycle >> 32) & MASK32
        if addr in (CSR_MINSTRET, CSR_INSTRET):
            return self.minstret & MASK32
        if addr in (CSR_MINSTRETH, CSR_INSTRETH):
            return (self.minstret >> 32) & MASK32
        return 0

    def csr_writable(self, addr):
        return addr in (CSR_MSTATUS, CSR_MTVEC, CSR_MEPC, CSR_MCAUSE,
                        CSR_MCYCLE, CSR_MINSTRET)

    def csr_write(self, addr, val):
        val &= MASK32
        if addr == CSR_MSTATUS:
            self.mie = (val >> 3) & 1
            self.mpie = (val >> 7) & 1
            self.mpp = (val >> 11) & 3
        elif addr == CSR_MTVEC:
            self.mtvec = val & ~3
        elif addr == CSR_MEPC:
            self.mepc = val & ~3
        elif addr == CSR_MCAUSE:
            self.mcause = val
        elif addr == CSR_MCYCLE:
            self.mcycle = (self.mcycle & (MASK32 << 32)) | val
        elif addr == CSR_MINSTRET:
            self.minstret = (self.minstret & (MASK32 << 32)) | val

    # ------------------------------------------------------------------ trap
    def take_trap(self, pc, cause):
        self.mepc = pc
        self.mcause = cause
        self.mpie = self.mie
        self.mie = 0
        self.mpp = 3
        # T line is emitted AFTER the trapping instruction's C line (contract)
        self._trap_target = self.mtvec
        self.pc = self.mtvec

    # ------------------------------------------------------------ M extension
    @staticmethod
    def _mul(op, a, b):
        if op == 0:                        # MUL
            return (a * b) & MASK32
        if op == 1:                        # MULH (signed x signed)
            return ((s32(a) * s32(b)) >> 32) & MASK32
        if op == 2:                        # MULHSU (signed x unsigned)
            return ((s32(a) * b) >> 32) & MASK32
        return (a * b) >> 32               # MULHU (unsigned x unsigned)

    @staticmethod
    def _div(op, a, b):
        # RISC-V semantics: div-by-zero -> quotient all-ones / remainder =
        # dividend; signed overflow (0x80000000 / -1) -> quotient 0x80000000,
        # remainder 0.
        sa, sb = s32(a), s32(b)
        if op == 4:                        # DIV
            if b == 0:
                return MASK32
            if a == 0x80000000 and b == 0xFFFFFFFF:
                return 0x80000000
            q = abs(sa) // abs(sb)
            if (sa < 0) != (sb < 0):
                q = -q
            return q & MASK32
        if op == 5:                        # DIVU
            if b == 0:
                return MASK32
            return a // b
        if op == 6:                        # REM
            if b == 0:
                return a
            if a == 0x80000000 and b == 0xFFFFFFFF:
                return 0
            r = abs(sa) % abs(sb)
            if sa < 0:
                r = -r
            return r & MASK32
        # REMU
        if b == 0:
            return a
        return a % b

    # ------------------------------------------------------------ one step
    def step(self):
        pc = self.pc
        insn, ok = self.fetch(pc)
        rd_num = 32           # 32 = this instruction writes no rd
        rd_val = 0
        next_pc = (pc + 4) & MASK32
        trapped = False
        self._trap_target = None

        if not ok:
            # Fetch outside RAM (and pc != 0): illegal instruction trap.
            self.take_trap(pc, CAUSE_ILLEGAL)
            trapped = True
        else:
            op = insn & 0x7F
            f3 = (insn >> 12) & 7
            rd = (insn >> 7) & 0x1F
            rs1 = (insn >> 15) & 0x1F
            rs2 = (insn >> 20) & 0x1F
            f7 = (insn >> 25) & 0x7F
            a = self.reg[rs1]
            b = self.reg[rs2]

            if op == 0x37:                       # LUI
                rd_num, rd_val = rd, insn & 0xFFFFF000
            elif op == 0x17:                     # AUIPC
                rd_num, rd_val = rd, (pc + (insn & 0xFFFFF000)) & MASK32
            elif op == 0x6F:                     # JAL
                imm = sext(((insn >> 31) << 20) | (((insn >> 12) & 0xFF) << 12)
                           | (((insn >> 20) & 1) << 11)
                           | (((insn >> 21) & 0x3FF) << 1), 21)
                rd_num, rd_val = rd, next_pc
                next_pc = (pc + imm) & MASK32
            elif op == 0x67:                     # JALR
                imm = sext(insn >> 20, 12)
                rd_num, rd_val = rd, next_pc
                next_pc = (a + imm) & ~1 & MASK32
            elif op == 0x63:                     # Branches
                imm = sext(((insn >> 31) << 12) | (((insn >> 7) & 1) << 11)
                           | (((insn >> 25) & 0x3F) << 5)
                           | (((insn >> 8) & 0xF) << 1), 13)
                if f3 == 0:
                    t = a == b
                elif f3 == 1:
                    t = a != b
                elif f3 == 4:
                    t = s32(a) < s32(b)
                elif f3 == 5:
                    t = s32(a) >= s32(b)
                elif f3 == 6:
                    t = a < b
                elif f3 == 7:
                    t = a >= b
                else:
                    t = None
                if t is None:
                    self.take_trap(pc, CAUSE_ILLEGAL)
                    trapped = True
                elif t:
                    next_pc = (pc + imm) & MASK32
            elif op == 0x03:                     # Loads
                addr = (a + sext(insn >> 20, 12)) & MASK32
                if f3 == 0:                      # LB
                    rd_num, rd_val = rd, sext(self.load(addr, 1), 8)
                elif f3 == 1:                    # LH
                    rd_num, rd_val = rd, sext(self.load(addr, 2), 16)
                elif f3 == 2:                    # LW
                    rd_num, rd_val = rd, self.load(addr, 4)
                elif f3 == 4:                    # LBU
                    rd_num, rd_val = rd, self.load(addr, 1)
                elif f3 == 5:                    # LHU
                    rd_num, rd_val = rd, self.load(addr, 2)
                else:
                    self.take_trap(pc, CAUSE_ILLEGAL)
                    trapped = True
            elif op == 0x23:                     # Stores
                imm = sext(((insn >> 25) << 5) | ((insn >> 7) & 0x1F), 12)
                addr = (a + imm) & MASK32
                if f3 == 0:                      # SB
                    self.store(addr, b, 1)
                elif f3 == 1:                    # SH
                    self.store(addr, b, 2)
                elif f3 == 2:                    # SW
                    self.store(addr, b, 4)
                else:
                    self.take_trap(pc, CAUSE_ILLEGAL)
                    trapped = True
            elif op == 0x13:                     # OP-IMM
                imm = sext(insn >> 20, 12)
                shamt = (insn >> 20) & 0x1F
                if f3 == 0:                      # ADDI
                    rd_val = (a + imm) & MASK32
                elif f3 == 1 and f7 == 0x00:     # SLLI
                    rd_val = (a << shamt) & MASK32
                elif f3 == 2:                    # SLTI
                    rd_val = 1 if s32(a) < s32(imm) else 0
                elif f3 == 3:                    # SLTIU
                    rd_val = 1 if a < imm else 0
                elif f3 == 4:                    # XORI
                    rd_val = a ^ imm
                elif f3 == 5 and f7 == 0x00:     # SRLI
                    rd_val = a >> shamt
                elif f3 == 5 and f7 == 0x20:     # SRAI
                    rd_val = (s32(a) >> shamt) & MASK32
                elif f3 == 6:                    # ORI
                    rd_val = a | imm
                elif f3 == 7:                    # ANDI
                    rd_val = a & imm
                else:
                    self.take_trap(pc, CAUSE_ILLEGAL)
                    trapped = True
                if not trapped:
                    rd_num = rd
            elif op == 0x33:                     # OP
                if f7 == 0x01 and f3 <= 7:       # M extension
                    if f3 <= 3:
                        rd_val = self._mul(f3, a, b)
                    else:
                        rd_val = self._div(f3, a, b)
                elif f7 == 0x00:
                    if f3 == 0:
                        rd_val = (a + b) & MASK32
                    elif f3 == 1:
                        rd_val = (a << (b & 0x1F)) & MASK32
                    elif f3 == 2:
                        rd_val = 1 if s32(a) < s32(b) else 0
                    elif f3 == 3:
                        rd_val = 1 if a < b else 0
                    elif f3 == 4:
                        rd_val = a ^ b
                    elif f3 == 5:
                        rd_val = a >> (b & 0x1F)
                    elif f3 == 6:
                        rd_val = a | b
                    elif f3 == 7:
                        rd_val = a & b
                elif f7 == 0x20 and f3 == 0:     # SUB
                    rd_val = (a - b) & MASK32
                elif f7 == 0x20 and f3 == 5:     # SRA
                    rd_val = (s32(a) >> (b & 0x1F)) & MASK32
                else:
                    self.take_trap(pc, CAUSE_ILLEGAL)
                    trapped = True
                if not trapped:
                    rd_num = rd
            elif op == 0x0F:                     # FENCE / FENCE.I = nop
                pass
            elif op == 0x73:                     # SYSTEM: CSR/ECALL/EBREAK/MRET
                csr = (insn >> 20) & 0xFFF
                if f3 == 0:
                    if insn == 0x00000073:       # ECALL
                        self.take_trap(pc, CAUSE_ECALL)
                        trapped = True
                    elif insn == 0x00100073:     # EBREAK
                        self.take_trap(pc, CAUSE_EBREAK)
                        trapped = True
                    elif insn == 0x30200073:     # MRET
                        next_pc = self.mepc
                        self.mie = self.mpie
                        self.mpie = 1
                        self.mpp = 3
                    else:
                        self.take_trap(pc, CAUSE_ILLEGAL)
                        trapped = True
                else:
                    kind = f3 & 3                # 1=RW 2=RS 3=RC
                    imm_form = f3 >> 2           # funct3 bit2: uimm form
                    src = rs1 if not imm_form else rs1  # rs1 field = uimm
                    wdata = a if not imm_form else rs1
                    will_write = (kind == 1) or (src != 0)
                    if kind == 0 or f3 == 4:
                        self.take_trap(pc, CAUSE_ILLEGAL)
                        trapped = True
                    elif will_write and not self.csr_writable(csr):
                        # write attempt to read-only/unknown CSR
                        self.take_trap(pc, CAUSE_ILLEGAL)
                        trapped = True
                    else:
                        old = self.csr_read(csr)
                        rd_num, rd_val = rd, old
                        if will_write:
                            if kind == 1:
                                self.csr_write(csr, wdata)
                            elif kind == 2:
                                self.csr_write(csr, old | wdata)
                            else:
                                self.csr_write(csr, old & ~wdata & MASK32)
            else:
                self.take_trap(pc, CAUSE_ILLEGAL)
                trapped = True

        # Commit: x0 is never written; trace; counters.
        if rd_num != 32 and rd_num != 0:
            self.reg[rd_num] = rd_val & MASK32
        self._trace_c(pc, rd_num, rd_val)
        if self._trap_target is not None:
            self._trace_t(self._trap_target)
        if not trapped:
            self.minstret += 1
        self.mcycle += 1
        if not trapped:
            self.pc = next_pc
        self.steps += 1

    # -------------------------------------------------------------- run loop
    def run(self):
        last_pc = -1
        spin = 0
        while True:
            if self.pc == 0:
                self.stop_reason = "exit: pc==0 (return to boot)"
                break
            if self.steps >= self.max_instr:
                self.stop_reason = "exit: --max-instr=%d reached" % self.max_instr
                break
            if self.pc == last_pc:
                spin += 1
                if spin >= self.spin_limit:
                    self.stop_reason = ("exit: spin detected "
                                        "(pc=0x%08x for %d instrs)"
                                        % (self.pc, spin))
                    break
            else:
                spin = 0
            last_pc = self.pc
            self.step()

    def reg_dump(self):
        return ["R x%d=%08x" % (i, self.reg[i]) for i in range(1, 32)]


# =============================================================================
# CLI
# =============================================================================
def main(argv=None):
    ap = argparse.ArgumentParser(description="Golden RV32IM+Zicsr ISS "
                                 "(co-sim reference for kv260-rv32-ooo)")
    ap.add_argument("program", nargs="?", help="flat binary loaded at "
                    "0x%08x" % RAM_BASE)
    ap.add_argument("--out", help="trace output file "
                    "(<out>.reg and <out>.uart are also written)")
    ap.add_argument("--max-instr", type=int, default=200000)
    ap.add_argument("--rx-file", help="bytes fed to UART RXDATA")
    ap.add_argument("--self-test", action="store_true",
                    help="run built-in unit checks and exit")
    args = ap.parse_args(argv)

    if args.self_test:
        self_test()
        return 0
    if not args.program or not args.out:
        ap.error("program and --out are required (or use --self-test)")

    with open(args.program, "rb") as f:
        prog = f.read()
    if len(prog) > RAM_SIZE:
        ap.error("program (%d bytes) exceeds 64KB RAM" % len(prog))
    rx = b""
    if args.rx_file:
        with open(args.rx_file, "rb") as f:
            rx = f.read()

    with open(args.out, "w") as tf:
        cpu = ISS(prog, rx_bytes=rx, max_instr=args.max_instr, trace_file=tf)
        cpu.run()

    with open(args.out + ".reg", "w") as f:
        f.write("\n".join(cpu.reg_dump()) + "\n")
    with open(args.out + ".uart", "wb") as f:
        f.write(cpu.uart_out)

    sys.stdout.write("%s\n" % cpu.stop_reason)
    sys.stdout.write("instrs=%d minstret=%d uart_bytes=%d trace=%s\n"
                     % (cpu.steps, cpu.minstret, len(cpu.uart_out), args.out))
    if cpu.uart_out:
        sys.stdout.write("uart: %r\n" % bytes(cpu.uart_out))
    return 0


# =============================================================================
# Self-test: hand-computed corner cases. No external tools required.
# =============================================================================
def _enc_r(op, f3, f7, rd, rs1, rs2):
    return (f7 << 25) | (rs2 << 20) | (rs1 << 15) | (f3 << 12) | (rd << 7) | op


def _enc_i(op, f3, rd, rs1, imm):
    return ((imm & 0xFFF) << 20) | (rs1 << 15) | (f3 << 12) | (rd << 7) | op


def _enc_s(op, f3, rs1, rs2, imm):
    return (((imm >> 5) & 0x7F) << 25) | (rs2 << 20) | (rs1 << 15) | \
           (f3 << 12) | ((imm & 0x1F) << 7) | op


def _enc_u(op, rd, imm20):
    return ((imm20 & 0xFFFFF) << 12) | (rd << 7) | op


def _prog_to_ram(words):
    b = bytearray()
    for w in words:
        b += w.to_bytes(4, "little")
    return bytes(b)


def self_test():
    import io

    # --- M extension corner cases (hand-computed) ---------------------------
    assert ISS._div(4, 5, 0) == 0xFFFFFFFF, "DIV by zero"
    assert ISS._div(5, 7, 0) == 0xFFFFFFFF, "DIVU by zero"
    assert ISS._div(6, 5, 0) == 5, "REM by zero -> dividend"
    assert ISS._div(7, 7, 0) == 7, "REMU by zero -> dividend"
    assert ISS._div(4, 0x80000000, 0xFFFFFFFF) == 0x80000000, "DIV overflow"
    assert ISS._div(6, 0x80000000, 0xFFFFFFFF) == 0, "REM overflow"
    assert ISS._div(4, 0xFFFFFFF9, 2) == 0xFFFFFFFD, "DIV -7/2 trunc -> -3"
    assert ISS._div(6, 0xFFFFFFF9, 2) == 0xFFFFFFFF, "REM -7%2 -> -1"
    assert ISS._div(4, 7, 0xFFFFFFFE) == 0xFFFFFFFD, "DIV 7/-2 -> -3"
    assert ISS._div(5, 0x80000000, 3) == 0x2AAAAAAA, "DIVU"
    assert ISS._mul(0, 0xFFFFFFFF, 0xFFFFFFFF) == 1, "MUL -1*-1"
    assert ISS._mul(1, 0x80000000, 0x80000000) == 0x40000000, "MULH corner"
    assert ISS._mul(1, 0xFFFFFFFF, 0xFFFFFFFF) == 0, "MULH -1*-1 high"
    assert ISS._mul(2, 0xFFFFFFFF, 0xFFFFFFFF) == 0xFFFFFFFF, "MULHSU -1*max"
    assert ISS._mul(3, 0xFFFFFFFF, 0xFFFFFFFF) == 0xFFFFFFFE, "MULHU max*max"
    assert ISS._mul(3, 0x80000000, 2) == 1, "MULHU"
    assert sext(0x80, 8) == 0xFFFFFF80
    assert sext(0x7F, 8) == 0x7F
    assert sext(0x8000, 16) == 0xFFFF8000

    # --- end-to-end micro program: loads/stores, SRA, trace format ----------
    P = RAM_BASE
    words = [
        _enc_u(0x37, 5, 0x10000),              # 0x00 lui  x5, 0x10000
        _enc_i(0x13, 0, 6, 0, -1),             # 0x04 addi x6, x0, -1
        _enc_s(0x23, 2, 5, 6, 0x40),           # 0x08 sw   x6, 0x40(x5)
        _enc_i(0x03, 0, 7, 5, 0x41),           # 0x0C lb   x7, 0x41(x5)
        _enc_i(0x03, 4, 8, 5, 0x41),           # 0x10 lbu  x8, 0x41(x5)
        _enc_i(0x13, 5, 9, 6, 0x404),          # 0x14 srai x9, x6, 4 (f7=0x20)
        _enc_s(0x23, 0, 5, 6, 0x43),           # 0x18 sb   x6, 0x43(x5)
        _enc_i(0x03, 1, 10, 5, 0x42),          # 0x1C lh   x10, 0x42(x5)
        _enc_i(0x67, 0, 0, 0, 0),              # 0x20 jalr x0, 0(x0) -> exit
    ]
    tr = io.StringIO()
    cpu = ISS(_prog_to_ram(words), trace_file=tr)
    cpu.run()
    assert cpu.stop_reason.startswith("exit: pc==0"), cpu.stop_reason
    assert cpu.reg[7] == 0xFFFFFFFF, "LB sign ext: %08x" % cpu.reg[7]
    assert cpu.reg[8] == 0xFF, "LBU"
    assert cpu.reg[9] == 0xFFFFFFFF, "SRAI -1 >> 4"
    assert cpu.reg[10] == 0xFFFFFFFF, "LH byte merge: %08x" % cpu.reg[10]
    lines = tr.getvalue().splitlines()
    assert lines[0] == "C %08x %02d %08x" % (P, 5, 0x10000000), lines[0]
    # store: S line (bus view) is emitted BEFORE the store's C line
    assert lines[2] == "S %08x %08x %x" % (P + 0x40, 0xFFFFFFFF, 0xF), lines[2]
    assert lines[3] == "C %08x %02d %08x" % (P + 8, 32, 0), lines[3]
    # sb to byte lane 3: shifted wdata + wstrb
    assert lines[7] == "S %08x %08x %x" % (P + 0x43, 0xFF000000, 0x8), lines[7]
    # jalr x0: rd field 00, value = computed link value (x0 never updated)
    assert lines[-1] == "C %08x %02d %08x" % (P + 0x20, 0, P + 0x24), lines[-1]

    # --- trap / CSR / mret ---------------------------------------------------
    H = 0x40
    words = [
        _enc_u(0x37, 5, 0x10000),              # 0x00 lui  x5, 0x10000
        _enc_i(0x13, 0, 6, 5, H),              # 0x04 addi x6, x5, 0x40
        _enc_i(0x73, 1, 0, 6, 0x305),          # 0x08 csrrw x0, mtvec, x6
        0x00000073,                            # 0x0C ecall
        _enc_i(0x73, 2, 8, 0, 0x341),          # 0x10 csrrs x8, mepc, x0
        _enc_i(0x73, 2, 9, 0, 0xB02),          # 0x14 csrrs x9, minstret, x0
        _enc_i(0x67, 0, 0, 0, 0),              # 0x18 jalr x0, 0(x0)
    ]
    while len(words) < H // 4:
        words.append(0x00000013)               # nop padding
    words += [
        _enc_i(0x73, 2, 7, 0, 0x342),          # 0x40 csrrs x7, mcause, x0
        _enc_i(0x73, 2, 11, 0, 0x341),         # 0x44 csrrs x11, mepc, x0
        _enc_i(0x13, 0, 11, 11, 4),            # 0x48 addi  x11, x11, 4
        _enc_i(0x73, 1, 0, 11, 0x341),         # 0x4C csrrw x0, mepc, x11
        0x30200073,                            # 0x50 mret
    ]
    tr = io.StringIO()
    cpu = ISS(_prog_to_ram(words), trace_file=tr)
    cpu.run()
    assert cpu.stop_reason.startswith("exit: pc==0"), cpu.stop_reason
    assert cpu.reg[7] == 11, "mcause after ecall"
    assert cpu.reg[8] == P + 0x10, "mepc bumped past ecall"
    assert cpu.reg[9] == 9, "minstret excludes ecall: %d" % cpu.reg[9]
    assert cpu.minstret == 11, cpu.minstret
    lines = tr.getvalue().splitlines()
    assert lines[3] == "C %08x %02d %08x" % (P + 0x0C, 32, 0), lines[3]
    assert lines[4] == "T %08x" % (P + H), lines[4]

    # --- UART + unmapped read ------------------------------------------------
    words = [
        _enc_u(0x37, 5, 0x40000),              # lui  x5, 0x40000 (UART)
        _enc_i(0x13, 0, 6, 0, 0x44),           # addi x6, x0, 'D'
        _enc_s(0x23, 0, 5, 6, 0),              # sb   x6, 0(x5)  -> TX
        _enc_i(0x03, 2, 7, 5, 8),              # lw   x7, 8(x5)  -> STATUS=0
        _enc_u(0x37, 8, 0xDEAD0),              # himm placeholder
        _enc_i(0x03, 2, 8, 0, 0x700),          # lw   x8, 0x700(x0) unmapped
        _enc_i(0x67, 0, 0, 0, 0),              # jalr x0, 0(x0)
    ]
    tr = io.StringIO()
    cpu = ISS(_prog_to_ram(words), trace_file=tr)
    cpu.run()
    assert cpu.uart_out == b"D", cpu.uart_out
    assert cpu.reg[7] == 0, "STATUS empty rx, tx not busy"
    assert cpu.reg[8] == 0xDEADBEEF, "unmapped read: %08x" % cpu.reg[8]
    # UART store produced no S line:
    assert not any(l.startswith("S") for l in tr.getvalue().splitlines())

    sys.stdout.write("iss.py self-test: ALL PASS\n")


if __name__ == "__main__":
    sys.exit(main())
