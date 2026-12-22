# Co-sim trace format contract — kv260-rv32-ooo

This document is the **binding contract** between the RTL `ifdef OOO_TRACE`
output (SPEC_OOO.md §10) and the golden ISS (`sim_ooo/iss.py`). Both sides
must match **byte for byte**; `trace_diff.py` tolerates nothing except the
explicitly-listed mcycle PCs (see "mcycle exclusion" below).

## Line types

The trace is a sequence of text lines, one event per line, in **retirement
(commit) order**. Four line types exist:

### `C` — committed instruction
```
C <pc:8hex> <rd:2dec> <value:8hex>
```
- Printed for **every** retired instruction (including stores, branches,
  `ecall`, `mret`, `fence`), exactly once, in commit order.
- `pc`    — PC of the retired instruction, lowercase `%08x`.
- `rd`    — destination register number, **decimal**, `%02d` (so `x5` → `05`,
  `x31` → `31`). **`32` means the instruction has no rd write**
  (stores, branches, `fence`, `ecall`, `ebreak`, `mret`).
  Instructions whose rd is `x0` print `00`, **not** `32`.
- `value` — the value the instruction computed for rd, `%08x`.
  - For rd=`x0` instructions: the computed value is still printed (e.g.
    `jalr x0, 0(x1)` prints the link value); x0 itself is never updated.
  - For loads: the value after lane extraction and sign/zero extension.
  - For no-rd instructions (`32`): `00000000`.

### `S` — committed store (RAM only)
```
S <addr:8hex> <wdata:8hex> <wstrb:1hex>
```
- Printed for every retired store **whose address is in RAM**
  (`0x1000_0000..0x1000_FFFF`), exactly once.
- **The `S` line is printed BEFORE the store instruction's own `C` line**
  (the dmem write is presented as the store retires).
- `addr`  — full **byte** address as presented on `dmem_addr`, `%08x`.
- `wdata` — the 32-bit value as presented on `dmem_wdata`, i.e. the store
  data **already shifted into its byte lane(s)**: `sb 0xAB, 3(x)` →
  `AB000000`... no: lane 3 → `AB` in bits [31:24] → `wdata=ab000000`,
  `wstrb=8`. `sh` to lane offset 2 → data in bits [31:16], `wstrb=c`.
  `sw` → full data, `wstrb=f`.
- `wstrb` — the 4-bit byte-enable mask, `%x` (one hex digit, `1`..`f`).
- **UART stores are NOT traced**: a store to the UART region
  (`0x4000_0000..0x4000_00FF`, incl. TXDATA) produces **no `S` line** on
  either side; it is program output. RTL must suppress `S` for
  `dmem_addr[31:8] == 24'h4000_00`. Stores to any other unmapped address
  are dropped and also untraced.

### `T` — trap taken
```
T <target:8hex>
```
- Printed when a trap (`ecall`→mcause 11, `ebreak`→3, illegal→2) is taken
  at commit, **immediately AFTER the trapping instruction's `C` line**
  (which has rd=`32`, value `00000000`).
- `target` = `mtvec` (the redirect PC). `trap_taken` pulses with this.
- `mret` is **not** a trap: it prints only its `C` line (rd=`32`).

### `R` — final register dump (files, not the trace stream)
On exit the ISS writes `<out>.reg` with 31 lines `R x<n>=<8hex>` for
x1..x31, and the UART transcript to `<out>.uart`. These are **not** part
of the diffed trace; the verification flow may diff `.reg` files directly
(`diff` is sufficient) and check that `.uart` ends with `DONE\n`.

## Termination

The ISS stops when: `pc == 0x00000000` (program jumped back to boot — the
normal exit), `--max-instr` is hit (default 200000), or the same PC is
fetched 1000 times in a row (spin). The RTL side should end the co-sim
when the trace line count reaches the ISS trace length or on `$finish`
from the testbench timeout; a correct RTL produces a trace whose length
exactly equals the ISS trace length.

## mcycle exclusion (the ONLY tolerated difference)

`minstret`/`minstreth` (= retired non-trapping instruction count) **are
bit-comparable** and must match. `mcycle`/`mcycleh` are **not** comparable:
RTL counts clock cycles (microarchitecture-dependent), the ISS advances
mcycle once per retired instruction. Therefore:

- `randgen.py` records the PC of every `csrrs ..., mcycle/cycle` read it
  emits into `<prog>.S.pcs`.
- `trace_diff.py --skip-pcs <prog>.S.pcs` ignores exactly those `C` lines
  on both sides. Everything else must match exactly.
- Alternatively generate programs with `randgen.py --no-mcycle` and diff
  with no exclusions at all.
- CSR read-value convention (both sides): a read of `minstret` returns the
  count of instructions retired **before** this one (it excludes itself).
  A trapping instruction (`ecall`/`ebreak`/illegal) does **not** increment
  `minstret`; `mret` does.

## Example

```
C 10000000 28 1000c000        # lui  x28, 0x1000c
C 10000004 29 40000000        # lui  x29, 0x40000
S 1000c040 ffffffff f         # sw   x6, 0x40(x28)   <- store: S BEFORE C
C 10000008 32 00000000
C 1000000c 07 ffffffff        # lb   x7, 0x41(x28)   <- sign-extended
C 10000010 32 00000000        # ecall (no rd)
T 10000400                    # trap taken, mtvec = 0x10000400
C 10000400 32 00000000        # mret (handler bumped mepc)
C 10000014 00 10000018        # jalr x0, ...: rd=00, computed value shown
```

## Invocation cheatsheet

```sh
# 1. generate
python3 sim_ooo/randgen.py --seed 1 --instrs 1500 --out prog.S
# 2. assemble flat @ 0x1000_0000
riscv64-unknown-elf-gcc -march=rv32im_zicsr -mabi=ilp32 -nostdlib \
    -Wl,-Ttext=0x10000000 -o prog.elf prog.S
riscv64-unknown-elf-objcopy -O binary prog.elf prog.bin
# 3. golden trace
python3 sim_ooo/iss.py prog.bin --out iss_trace.txt
#    -> iss_trace.txt (+ .reg register dump, + .uart transcript w/ "DONE\n")
# 4. RTL trace: run the OoO testbench compiled with -DOOO_TRACE, capture
#    $display output into rtl_trace.txt (same C/S/T lines, nothing else)
# 5. diff
python3 sim_ooo/trace_diff.py rtl_trace.txt iss_trace.txt \
    --skip-pcs prog.S.pcs
```
