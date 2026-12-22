#!/usr/bin/env python3
# =============================================================================
# randgen.py -- constrained-random RV32IM program generator for OoO co-sim.
#
# Emits a .S file (deterministic from --seed) that assembles to a flat binary
# at 0x1000_0000 with:
#   riscv64-unknown-elf-gcc -march=rv32im_zicsr -mabi=ilp32 -nostdlib \
#       -Wl,-Ttext=0x10000000 -o prog.elf prog.S
#   riscv64-unknown-elf-objcopy -O binary prog.elf prog.bin
#
# ONLY real (non-pseudo) instructions are emitted, exactly one per line, so
# the PC of every emitted instruction is known at generation time
# (pc = 0x1000_0000 + 4*index). PCs of mcycle/cycle CSR reads (whose values
# are implementation-defined and must be excluded from co-sim diff -- see
# README_TRACE.md) are listed in <out>.pcs.
#
# Stress mix (weighted): dependent ALU chains, independent interleaved chains
# (renaming), mul/div bursts with independent work (CDB contention), load/store
# sequences over a 256-byte window with SAME/DIFFERENT address patterns
# (store-load forwarding + aliasing), nested loops with data-dependent branches
# (predictor training + mispredicts), CSR reads, JAL/JALR calls (nesting <= 2),
# one mid-program ecall (trap recovery via mtvec handler that bumps mepc and
# mrets), and a terminating sequence that writes "DONE\n" to the UART and
# jumps to 0x0.
#
# Constraints: no self-modifying code (stores only touch the data window at
# 0x1000_C000..0x1000_C0FF, code is asserted smaller), branches only to known
# labels within the program, naturally-aligned accesses only, no illegal
# instructions, deterministic from seed.
#
# Register roles: x1 = outer link, x26 = inner link, x27 = trap-handler
# scratch (never used elsewhere), x28 = window base, x29 = UART base,
# x30/x31 = loop counters, x5..x25 = random-op pool.
# =============================================================================
import argparse
import random

RAM_BASE = 0x10000000
WIN_OFF = 0xC000               # data window = RAM_BASE+0xC000, 256 bytes
WIN_SIZE = 256
UART_HI = 0x40000              # lui value for 0x4000_0000

POOL = list(range(5, 26))      # x5..x25
ALU_R = ["add", "sub", "xor", "or", "and", "sll", "srl", "sra", "slt", "sltu"]
ALU_I = ["addi", "xori", "ori", "andi", "slli", "srli", "srai", "slti", "sltiu"]
MD_OPS = ["mul", "mulh", "mulhsu", "mulhu", "div", "divu", "rem", "remu"]
LOADS = ["lb", "lh", "lw", "lbu", "lhu"]
STORES = ["sb", "sh", "sw"]
BRANCHES = ["beq", "bne", "blt", "bge", "bltu", "bgeu"]


def _const(val):
    """Return (hi20, lo12signed) for lui+addi materialization of a u32."""
    val &= 0xFFFFFFFF
    hi = ((val + 0x800) >> 12) & 0xFFFFF
    lo = val - ((hi << 12) & 0xFFFFFFFF)
    if lo >= 0x80000000:
        lo -= 0x100000000
    return hi, lo


class Gen:
    def __init__(self, seed, n_instrs, use_mcycle=True):
        self.rng = random.Random(seed)
        self.target = n_instrs
        self.use_mcycle = use_mcycle
        self.lines = []          # ('i', text) | ('l', label)
        self.pc_idx = 0          # instructions emitted so far
        self.lbl = 0
        self.mcycle_pcs = []
        self.funcs = []          # deferred function bodies (list of line lists)
        self.ecall_done = False
        self.recent_stores = []  # recent (offset, size) for SAME-addr reuse

    # -- emission helpers ----------------------------------------------------
    def i(self, text):
        self.lines.append(("i", text))
        self.pc_idx += 1

    def l(self, name):
        self.lines.append(("l", name))

    def new_lbl(self):
        self.lbl += 1
        return "L%d" % self.lbl

    def load_const(self, r, val):
        hi, lo = _const(val)
        if hi == 0:
            self.i("addi x%d, x0, %d" % (r, lo))
        else:
            self.i("lui x%d, 0x%x" % (r, hi))
            if lo != 0:
                self.i("addi x%d, x%d, %d" % (r, r, lo))

    def rnd_reg(self, exclude=()):
        return self.rng.choice([r for r in POOL if r not in exclude])

    # -- block generators ----------------------------------------------------
    def blk_dep_chain(self):
        """Long dependent ALU chain on one register (RAW pressure)."""
        r = self.rnd_reg()
        for _ in range(self.rng.randint(5, 10)):
            if self.rng.random() < 0.5:
                op = self.rng.choice(ALU_R)
                self.i("%s x%d, x%d, x%d" % (op, r, r, self.rnd_reg()))
            else:
                op = self.rng.choice(ALU_I)
                if op in ("slli", "srli", "srai"):
                    self.i("%s x%d, x%d, %d" % (op, r, r,
                                                self.rng.randint(0, 31)))
                else:
                    self.i("%s x%d, x%d, %d" % (op, r, r,
                                                self.rng.randint(-2048, 2047)))

    def blk_indep_chains(self):
        """Several independent short chains, interleaved (rename test)."""
        regs = self.rng.sample(POOL, self.rng.randint(3, 4))
        for _ in range(self.rng.randint(2, 4)):
            for r in regs:
                if self.rng.random() < 0.5:
                    op = self.rng.choice(ALU_R)
                    self.i("%s x%d, x%d, x%d"
                           % (op, r, r, self.rnd_reg(exclude=regs)))
                else:
                    op = self.rng.choice(ALU_I)
                    if op in ("slli", "srli", "srai"):
                        self.i("%s x%d, x%d, %d"
                               % (op, r, r, self.rng.randint(0, 31)))
                    else:
                        self.i("%s x%d, x%d, %d"
                               % (op, r, r, self.rng.randint(-2048, 2047)))

    def blk_muldiv(self):
        """Mul/div burst with independent work interleaved (CDB contention)."""
        md_regs = self.rng.sample(POOL, 2)
        other = [r for r in POOL if r not in md_regs]
        for _ in range(self.rng.randint(2, 4)):
            op = self.rng.choice(MD_OPS)
            self.i("%s x%d, x%d, x%d"
                   % (op, md_regs[0], self.rnd_reg(), self.rnd_reg()))
            # independent work between MD ops
            for _ in range(self.rng.randint(2, 5)):
                r = self.rng.choice(other)
                if self.rng.random() < 0.5:
                    self.i("%s x%d, x%d, x%d"
                           % (self.rng.choice(ALU_R), r, r,
                              self.rng.choice(other)))
                else:
                    self.i("addi x%d, x%d, %d"
                           % (r, r, self.rng.randint(-2048, 2047)))

    def _rnd_off(self, size):
        lim = WIN_SIZE - size
        if size == 4:
            return 4 * self.rng.randint(0, lim // 4)
        if size == 2:
            return 2 * self.rng.randint(0, lim // 2)
        return self.rng.randint(0, lim)

    def _mem_off(self, size, want_same):
        """Pick an offset: SAME as a recent compatible store, or random."""
        compat = [o for (o, s) in self.recent_stores
                  if o % size == 0 and o + size <= WIN_SIZE]
        if want_same and compat:
            return self.rng.choice(compat)
        return self._rnd_off(size)

    def blk_mem(self):
        """Load/store sequence over the 256B window (forwarding + aliasing)."""
        self.recent_stores = []
        for _ in range(self.rng.randint(5, 10)):
            if self.rng.random() < 0.45 or not self.recent_stores:
                op = self.rng.choice(STORES)
                size = {"sb": 1, "sh": 2, "sw": 4}[op]
                off = self._rnd_off(size) if self.rng.random() < 0.5 else \
                    self._mem_off(size, want_same=True)
                self.i("%s x%d, %d(x28)"
                       % (op, self.rnd_reg(), off))
                self.recent_stores.append((off, size))
                self.recent_stores = self.recent_stores[-4:]
            else:
                op = self.rng.choice(LOADS)
                size = {"lb": 1, "lbu": 1, "lh": 2, "lhu": 2, "lw": 4}[op]
                off = self._mem_off(size, want_same=self.rng.random() < 0.6)
                self.i("%s x%d, %d(x28)" % (op, self.rnd_reg(), off))

    def blk_loop(self):
        """Nested counted loops with a data-dependent branch inside."""
        k1 = self.rng.randint(2, 5)
        k2 = self.rng.randint(3, 8)
        lo, li, lskip = self.new_lbl(), self.new_lbl(), self.new_lbl()
        t = self.rnd_reg()
        t2 = self.rnd_reg(exclude=(t,))
        self.i("addi x30, x0, %d" % k1)
        self.l(lo)
        self.i("addi x31, x0, %d" % k2)
        self.l(li)
        for _ in range(self.rng.randint(1, 3)):
            self.i("%s x%d, x%d, x%d"
                   % (self.rng.choice(ALU_R), self.rnd_reg(),
                      self.rnd_reg(), self.rnd_reg()))
        # data-dependent branch: value loaded from the window
        self.i("lw x%d, %d(x28)" % (t, self._rnd_off(4)))
        self.i("andi x%d, x%d, 1" % (t2, t))
        self.i("beq x%d, x0, %s" % (t2, lskip))
        self.i("addi x%d, x%d, %d" % (t, t, self.rng.randint(1, 97)))
        self.i("sw x%d, %d(x28)" % (t, self._rnd_off(4)))
        self.l(lskip)
        self.i("addi x31, x31, -1")
        self.i("bne x31, x0, %s" % li)
        self.i("addi x30, x30, -1")
        self.i("bne x30, x0, %s" % lo)

    def blk_csr(self):
        """CSR reads (minstret always diffable; mcycle excluded via .pcs)."""
        choices = ["minstret", "minstreth", "mcause", "mstatus"]
        if self.use_mcycle:
            choices += ["mcycle", "mcycleh"]
        csr = self.rng.choice(choices)
        volatile_csr = csr in ("mcycle", "mcycleh")
        if volatile_csr:
            # impl-defined value: record the read PC for trace_diff
            # --skip-pcs (mcycleh too: it is the high half of the same
            # impl-defined counter), and read into the DEAD scratch x27
            # (trap-handler register, never used in the body): the value
            # must not flow into any later instruction or it would make
            # exact co-sim diffing impossible -- the skip-pcs contract
            # only tolerates the read line itself.
            self.mcycle_pcs.append(RAM_BASE + 4 * self.pc_idx)
            self.i("csrrs x27, %s, x0" % csr)
            return
        r = self.rnd_reg()
        self.i("csrrs x%d, %s, x0" % (r, csr))
        if self.rng.random() < 0.5:
            self.i("%s x%d, x%d, x%d"
                   % (self.rng.choice(ALU_R), r, r, self.rnd_reg()))

    def blk_call(self):
        """JAL call to a generated function (JALR return); may nest a leaf."""
        f = self.new_lbl()
        body = []
        save_lines, save_pc = self.lines, self.pc_idx
        self.lines, self.pc_idx = body, 0   # emit into deferred buffer
        for _ in range(self.rng.randint(3, 7)):
            op = self.rng.choice(ALU_R + MD_OPS)
            self.i("%s x%d, x%d, x%d"
                   % (op, self.rnd_reg(), self.rnd_reg(), self.rnd_reg()))
        nest = self.rng.random() < 0.35
        leaf = None
        if nest:
            leaf = self.new_lbl()
            self.i("jal x26, %s" % leaf)
            self.i("addi x%d, x%d, 1" % (self.rnd_reg(), self.rnd_reg()))
        self.i("jalr x0, 0(x1)")
        self.lines, self.pc_idx = save_lines, save_pc
        self.funcs.append((f, body))
        self.i("jal x1, %s" % f)
        if nest:
            leaf_body = []
            save_lines, save_pc = self.lines, self.pc_idx
            self.lines, self.pc_idx = leaf_body, 0
            for _ in range(self.rng.randint(2, 4)):
                self.i("addi x%d, x%d, %d"
                       % (self.rnd_reg(), self.rnd_reg(),
                          self.rng.randint(-100, 100)))
            self.i("jalr x0, 0(x26)")
            self.lines, self.pc_idx = save_lines, save_pc
            self.funcs.append((leaf, leaf_body))

    def blk_fwd_branch(self):
        """Data-dependent forward branch over a small block (mispredicts)."""
        lskip = self.new_lbl()
        op = self.rng.choice(BRANCHES)
        self.i("%s x%d, x%d, %s" % (op, self.rnd_reg(), self.rnd_reg(), lskip))
        for _ in range(self.rng.randint(2, 5)):
            if self.rng.random() < 0.6:
                self.i("%s x%d, x%d, x%d"
                       % (self.rng.choice(ALU_R), self.rnd_reg(),
                          self.rnd_reg(), self.rnd_reg()))
            else:
                self.i("addi x%d, x%d, %d"
                       % (self.rnd_reg(), self.rnd_reg(),
                          self.rng.randint(-2048, 2047)))
        self.l(lskip)

    # -- whole program --------------------------------------------------------
    def generate(self):
        blocks = [(self.blk_dep_chain, 25), (self.blk_indep_chains, 20),
                  (self.blk_muldiv, 15), (self.blk_mem, 15),
                  (self.blk_loop, 10), (self.blk_csr, 5),
                  (self.blk_call, 8), (self.blk_fwd_branch, 7)]
        fns = [b for b, _ in blocks]
        wts = [w for _, w in blocks]

        # ---- prologue ----
        self.l("_start")
        self.i("lui x28, 0x%x" % ((RAM_BASE + WIN_OFF) >> 12))  # window base
        self.i("lui x29, 0x%x" % UART_HI)                       # UART base
        # mtvec materialization: EXACTLY two instruction slots (substituted
        # in pass 2 once the handler address is known; addi may be imm 0)
        self.i("@MTVEC0@")
        self.i("@MTVEC1@")
        self.i("csrrw x0, mtvec, x30")
        for r in POOL:                                           # init pool
            self.load_const(r, self.rng.getrandbits(32))

        # ---- body ----
        while self.pc_idx < self.target:
            if not self.ecall_done and self.pc_idx >= self.target // 2:
                self.i("ecall")
                self.ecall_done = True
                continue
            self.rng.choices(fns, weights=wts)[0]()

        # ---- exit: write "DONE\n" to UART, jump to 0 ----
        for ch in b"DONE\n":
            self.i("addi x5, x0, %d" % ch)
            self.i("sb x5, 0(x29)")
        self.i("jalr x0, 0(x0)")

        # ---- deferred functions (never fallen into: exit jump precedes) ----
        for name, body in self.funcs:
            self.l(name)
            for kind, text in body:
                if kind == "i":
                    self.i(text)
                else:
                    self.l(text)

        # ---- trap handler (mtvec): bump mepc past ecall, mret ----
        self.l("trap_handler")
        handler_idx = self.pc_idx
        self.i("csrrs x27, mepc, x0")
        self.i("addi x27, x27, 4")
        self.i("csrrw x0, mepc, x27")
        self.i("mret")

        # ---- assemble text, substitute mtvec constant ----
        mtvec = RAM_BASE + 4 * handler_idx
        hi, lo = _const(mtvec)
        out = []
        subst = 0
        for kind, text in self.lines:
            if kind == "l":
                out.append("%s:" % text)
                if text == "_start":
                    out.insert(0, "    .section .text\n    .globl _start")
            elif text == "@MTVEC0@":
                out.append("    lui x30, 0x%x" % hi)
                subst += 1
            elif text == "@MTVEC1@":
                out.append("    addi x30, x30, %d" % lo)
                subst += 1
            else:
                out.append("    " + text)
        assert subst == 2
        # safety: code must not overlap the data window
        assert 4 * self.pc_idx < WIN_OFF, \
            "program too large: %d bytes" % (4 * self.pc_idx)
        return "\n".join(out) + "\n"


def main(argv=None):
    ap = argparse.ArgumentParser(description="Constrained-random RV32IM "
                                 "program generator (OoO co-sim)")
    ap.add_argument("--seed", type=int, required=True)
    ap.add_argument("--instrs", type=int, default=1500,
                    help="approximate number of body instructions")
    ap.add_argument("--out", required=True, help="output .S file "
                    "(also writes <out>.pcs with mcycle-read PCs)")
    ap.add_argument("--no-mcycle", action="store_true",
                    help="never read mcycle (traces then need no .pcs "
                    "exclusions)")
    args = ap.parse_args(argv)

    g = Gen(args.seed, args.instrs, use_mcycle=not args.no_mcycle)
    text = g.generate()
    with open(args.out, "w") as f:
        f.write(text)
    with open(args.out + ".pcs", "w") as f:
        for pc in g.mcycle_pcs:
            f.write("%08x\n" % pc)
    print("randgen: seed=%d instrs=%d (body target %d) mcycle_reads=%d -> %s"
          % (args.seed, g.pc_idx, args.instrs, len(g.mcycle_pcs), args.out))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
