#!/usr/bin/env bash
# Official RISC-V architectural tests (riscv-arch-test 2.7.4, rv32i_m I and M) on the
# KRV32 out-of-order core: an independent check, with reference signatures from the
# RISC-V International test suite rather than from this project's own ISS.
#
#   bash verify/arch-test.sh            # all 46 tests
#   bash verify/arch-test.sh add-01     # tests whose name contains "add-01"
#
# Each test is assembled with the pinned Clang/LLD, run on the core in Icarus Verilog
# (verify/arch/tb_arch.sv), and its signature compared word for word with the official
# reference output. The suite is fetched once into ~/.cache/nanomuck.
set -uo pipefail
cd "$(dirname "$0")/.."
NIXPKGS=github:NixOS/nixpkgs/b3aad468604d3e488d627c0b43984eb60e75e782
if ! command -v clang >/dev/null || ! command -v ld.lld >/dev/null; then
  source /nix/var/nix/profiles/default/etc/profile.d/nix-daemon.sh 2>/dev/null || true
  exec nix shell --quiet "$NIXPKGS#llvmPackages.clang-unwrapped" "$NIXPKGS#llvmPackages.lld" \
    "$NIXPKGS#llvmPackages.llvm" "$NIXPKGS#python3" --command bash "$0" "$@"
fi
REV=2.7.4
SUITE="$HOME/.cache/nanomuck/riscv-arch-test-$REV"
if [[ ! -f "$SUITE/riscv-test-suite/env/arch_test.h" ]]; then
  echo "Fetching riscv-arch-test $REV (one time)"
  rm -rf "$SUITE"
  git clone -q --depth 1 --branch "$REV" --filter=blob:none --sparse \
    https://github.com/riscv-non-isa/riscv-arch-test.git "$SUITE"
  git -C "$SUITE" sparse-checkout set riscv-test-suite/env riscv-test-suite/rv32i_m/I \
    riscv-test-suite/rv32i_m/M
fi
WORK="${WORK:-/tmp/krv32-arch}"
mkdir -p "$WORK"
iverilog -g2012 -Irtl/ooo -o "$WORK/tb_arch.vvp" verify/arch/tb_arch.sv rtl/ooo/*.sv || exit 1

FILTER="${1:-}"
pass=0; fail=0; failed=()
for ext in I M; do
  march=rv32i; [[ $ext == M ]] && march=rv32im
  for src in "$SUITE"/riscv-test-suite/rv32i_m/$ext/src/*.S; do
    name="$(basename "$src" .S)"
    [[ -n "$FILTER" && "$name" != *"$FILTER"* ]] && continue
    d="$WORK/$ext-$name"; mkdir -p "$d"
    ref="$SUITE/riscv-test-suite/rv32i_m/$ext/references/$name.reference_output"
    if ! clang --target=riscv32-unknown-elf -march=$march -mabi=ilp32 -nostdlib -c \
          -DXLEN=32 -I verify/arch -I "$SUITE/riscv-test-suite/env" \
          -o "$d/test.o" "$src" > "$d/build.log" 2>&1 ||
       ! ld.lld -T verify/arch/link_arch.ld -o "$d/test.elf" "$d/test.o" >> "$d/build.log" 2>&1; then
      echo "$ext/$name: BUILD FAILED (see $d/build.log)"; fail=$((fail+1)); failed+=("$name"); continue
    fi
    llvm-objcopy -O binary "$d/test.elf" "$d/test.bin"
    python3 scripts/bin2hex.py "$d/test.bin" "$d/test.hex" > /dev/null
    begin=$(llvm-nm "$d/test.elf" | awk '$3=="begin_signature"{print $1}')
    end=$(llvm-nm "$d/test.elf" | awk '$3=="end_signature"{print $1}')
    vvp -n "$WORK/tb_arch.vvp" +HEX="$d/test.hex" +SIG="$d/signature" +BEGIN="$begin" \
      +END="$end" > "$d/sim.log" 2>&1
    if [[ -f "$d/signature" ]] && diff -q -i "$d/signature" "$ref" > /dev/null; then
      pass=$((pass+1))
      echo "$ext/$name: PASS ($(grep -o 'halt after [0-9]* cycles' "$d/sim.log"))"
    else
      fail=$((fail+1)); failed+=("$name")
      echo "$ext/$name: FAIL ($(tail -1 "$d/sim.log"); diff: $d/signature vs reference)"
    fi
  done
done
echo "arch-test: $pass passed, $fail failed"
[[ $fail -eq 0 ]] || { echo "failed: ${failed[*]}"; exit 1; }
