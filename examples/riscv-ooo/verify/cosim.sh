#!/bin/sh
# ============================================================================
# cosim.sh — golden-model co-simulation driver (verify/README_TRACE.md).
#
# For each seed: randgen -> assemble flat @0x1000_0000 -> objcopy -> bin2hex
# -> ISS golden trace -> RTL trace (tb_core_trace.sv, rtl/ooo with -DOOO_TRACE)
# -> trace_diff (exact; --skip-pcs for mcycle reads) -> .reg diff -> UART
# transcript must end with "DONE\n".
#
# Usage (from the project folder, in NanoMuck's terminal):
#   sh verify/cosim.sh SEEDLIST [INSTRS] [--no-mcycle]
# e.g.
#   sh verify/cosim.sh "1 2 3" 1500
#   sh verify/cosim.sh "11 12" 2000 --no-mcycle
#
# NanoMuck: assembles with the pinned Clang/LLD (like sw/build.sh) instead of a GCC
# cross toolchain, and follows this project's folders. The check itself is unchanged.
#
# Env: WORK (build dir, default /tmp/cosim), IVERILOG, VVP.
# Exit 0 iff every seed MATCHes. Per-seed artifacts in $WORK/seed<N>/.
# ============================================================================
set -e

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)
cd "$ROOT"

NIXPKGS=github:NixOS/nixpkgs/b3aad468604d3e488d627c0b43984eb60e75e782
if ! command -v clang >/dev/null || ! command -v ld.lld >/dev/null; then
    . /nix/var/nix/profiles/default/etc/profile.d/nix-daemon.sh 2>/dev/null || true
    exec nix shell --quiet "$NIXPKGS#llvmPackages.clang-unwrapped" "$NIXPKGS#llvmPackages.lld" \
        "$NIXPKGS#llvmPackages.llvm" "$NIXPKGS#python3" --command sh "$0" "$@"
fi

IVERILOG=${IVERILOG:-iverilog}
VVP=${VVP:-vvp}
WORK=${WORK:-/tmp/cosim}

SEEDS=${1:-"1"}
INSTRS=${2:-1500}
MCFLAG=${3:-}

mkdir -p "$WORK"

# --- compile the RTL trace bench once ---------------------------------------
$IVERILOG -g2012 -DOOO_TRACE -o "$WORK/core_trace.vvp" \
    -Irtl/ooo verify/tb_core_trace.sv rtl/ooo/*.sv

fail=0
total_instr=0
for seed in $SEEDS; do
    d="$WORK/seed$seed"
    rm -rf "$d"; mkdir -p "$d"
    # 1. generate
    python3 verify/randgen.py --seed "$seed" --instrs "$INSTRS" \
        $MCFLAG --out "$d/prog.S" > "$d/randgen.log"
    # 2. assemble flat @ 0x1000_0000
    clang --target=riscv32-unknown-elf -march=rv32im_zicsr -mabi=ilp32 -nostdlib \
        -c -o "$d/prog.o" "$d/prog.S"
    ld.lld -Ttext=0x10000000 -o "$d/prog.elf" "$d/prog.o"
    llvm-objcopy -O binary "$d/prog.elf" "$d/prog.bin"
    python3 scripts/bin2hex.py "$d/prog.bin" "$d/prog.hex" > /dev/null
    # 3. golden trace
    python3 verify/iss.py "$d/prog.bin" --out "$d/iss_trace.txt" \
        > "$d/iss.log"
    lines=$(wc -l < "$d/iss_trace.txt")
    # 4. RTL trace
    ( cd "$d" && $VVP "$WORK/core_trace.vvp" +HEX="$d/prog.hex" \
        +EXPECT="$lines" +TIMEOUT=4000000 \
        +UART="$d/rtl.uart" +REG="$d/rtl.reg" \
        | grep -E '^[CST] ' > "$d/rtl_trace.txt" ) || true
    # 5. diff (exact; skip mcycle-read PCs when present)
    if [ -s "$d/prog.S.pcs" ]; then SKIP="--skip-pcs $d/prog.S.pcs"; else SKIP=""; fi
    if python3 verify/trace_diff.py "$d/rtl_trace.txt" "$d/iss_trace.txt" \
            $SKIP > "$d/diff.log" 2>&1; then
        status=$(head -1 "$d/diff.log")
    else
        status="DIVERGENCE (see $d/diff.log)"
        fail=1
    fi
    # 6. register dump + UART transcript
    #    (x27 is the dead scratch for impl-defined mcycle reads: exclude it
    #    from the reg diff whenever mcycle reads are present in this program)
    reg="reg:SKIP"
    if [ -f "$d/rtl.reg" ]; then
        if [ -s "$d/prog.S.pcs" ]; then
            grep -v '^R x27=' "$d/rtl.reg"          > "$d/rtl.reg.f"
            grep -v '^R x27=' "$d/iss_trace.txt.reg" > "$d/iss.reg.f"
        else
            cp "$d/rtl.reg" "$d/rtl.reg.f"; cp "$d/iss_trace.txt.reg" "$d/iss.reg.f"
        fi
        if diff -q "$d/rtl.reg.f" "$d/iss.reg.f" > /dev/null 2>&1; then
            reg="reg:MATCH"
        else
            reg="reg:DIFF"; fail=1
        fi
    fi
    uart="uart:BAD"
    if [ -f "$d/rtl.uart" ] && [ "$(tail -c 5 "$d/rtl.uart")" = "DONE" ]; then
        uart="uart:DONE"
    else
        fail=1
    fi
    instr=$(grep -c '^C ' "$d/iss_trace.txt" || true)
    total_instr=$((total_instr + instr))
    echo "seed $seed: $status | $instr instrs | $reg | $uart"
done

echo "cosim: total $total_instr instructions compared"
if [ "$fail" -eq 0 ]; then echo "cosim: ALL MATCH"; else echo "cosim: FAILURES"; exit 1; fi
